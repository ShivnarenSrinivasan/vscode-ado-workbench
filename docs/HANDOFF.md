# Azure DevOps Workbench — Engineering Handoff

Use this document as the starting context when working inside the `vscode-ado-workbench` workspace.

---

## 1. Product Direction & Architectural Decisions

- **Goal:** An all-in-one, opinionated Azure DevOps extension for VS Code covering **Pull Requests / Code Reviews** (primary), **Azure Boards / Work Items** (secondary, built up iteratively), and an **owned PR-raising workflow**.
- **Repository:** Standalone public GitHub repo (not a GitHub fork): `https://github.com/ShivnarenSrinivasan/vscode-ado-workbench` (default branch: `main`).
- **Spine:** Seeded from `zachristmas/vscode-pull-request-azdo` (commit `667a6269`, full git history preserved) because:
  - PR reviews are the primary value (branch policy evaluations, auto-complete, full ADO vote model, multi-diff "Open All Changes", PR tabs, cross-repo dashboard, multi-project support).
  - Webviews are **React**-based (matching our UI preference).
  - Toolchain is already modernized (`pnpm`, TypeScript 6 `strict`, ESLint 10 flat config).
- **Attribution:** MIT-licensed. Upstream credits are in [README.md](../README.md), [LICENSE](../LICENSE), and [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md) (`microsoft/vscode-pull-request-github`, `ankitbko/vscode-pull-request-azdo`, `zachristmas/vscode-pull-request-azdo`, and `CompN3rd/ADOExt` as Boards reference).
- **Public-repo rule for opinionated workflows:** Keep any team/org-specific PR-raising rules (branch naming, templates, required reviewers, work-item state transitions, changefiles) **config-driven** (e.g., workspace settings or a repo-level config file) — never hardcode private org URLs, project names, or internal policies.

---

## 2. Current Setup & Verified State

- **Extension ID:** `ShivnarenSrinivasan.vscode-ado-workbench` (`v0.1.0`)
- **Publisher:** `ShivnarenSrinivasan` (registered on VS Code Marketplace)
- **Commands:** All 55 contributed commands are namespaced to `adoWorkbench.*` under Command Palette category `Azure DevOps Workbench`.
- **Remotes:**
  - `origin` → `https://github.com/ShivnarenSrinivasan/vscode-ado-workbench.git`
  - `upstream-zach` → `https://github.com/zachristmas/vscode-pull-request-azdo.git` *(push disabled)*
  - `upstream-adoext` → `https://github.com/CompN3rd/ADOExt.git` *(push disabled; useful reference for ADO Boards/WIQL/Sprints REST calls)*
- **CI / Release Workflows:**
  - [buildandtest.yml](../.github/workflows/buildandtest.yml) — runs on `main` pushes/PRs (Node 26 LTS, `pnpm@10.3.0`, `tsc`, `lint:ci`, `bundle`, `vsce package`, non-blocking tests). Green on `main`.
  - [release.yml](../.github/workflows/release.yml) — runs on `v*` tags or manual `workflow_dispatch`; builds `.vsix`, publishes to Marketplace, and creates a GitHub Release.

---

## 3. Local Dev Commands

- **Debug (`F5`):** Use **`Launch Extension`** in [.vscode/launch.json](../.vscode/launch.json) (runs `pnpm: compile` first via [.vscode/tasks.json](../.vscode/tasks.json) — verified working).
- **Typecheck:** `npx tsc --noEmit -p tsconfig.json`
- **Dev build:** `pnpm run compile` (~2.4s)
- **Prod bundle:** `pnpm run bundle` (builds `extension:node`, `extension:webworker`, and `webviews`)
- **Package `.vsix`:** `pnpm run package` (verified on **Node 26.7.0 LTS** via `@vscode/vsce@^4.1.1` + `jsonwebtoken@9.0.3`; produces `vscode-ado-workbench-0.1.0.vsix`)
- **Lint note:** CI runs `pnpm run lint:ci` with `pnpm@10.3.0` and passes with 0 warnings. Locally, if `pnpm 11` prints `Ignored build scripts: unrs-resolver`, `import-x/order` may emit false-positive warnings unless `unrs-resolver` is built or Node 26 + pnpm 10 is used.

---

## 4. Key Codebase Entrypoints (for Boards & PR-Raising Work)

- **Auth & ADO client:** [src/azdo/credentials.ts](../src/azdo/credentials.ts) — Microsoft OAuth via VS Code's `microsoft` auth provider (`499b84ac-1321-427f-aa17-267ca6975798/.default`) + `azure-devops-node-api` connection.
- **Multi-project / repo discovery:** [src/azdo/repositoriesManager.ts](../src/azdo/repositoriesManager.ts), [src/azdo/folderRepositoryManager.ts](../src/azdo/folderRepositoryManager.ts), [src/azdo/remoteUrlParser.ts](../src/azdo/remoteUrlParser.ts).
- **Existing work-item helper:** [src/azdo/workItem.ts](../src/azdo/workItem.ts) — good starting point for expanding WIQL queries, iterations, boards, and state updates via `getWorkItemTrackingApi()` / `getWorkApi()`.
- **Commands:** [src/commands.ts](../src/commands.ts) — all `adoWorkbench.*` commands registered here.
- **Extension activation & views:** [src/extension.ts](../src/extension.ts) and [src/view/](../src/view/).
- **React webviews:** [webviews/](../webviews/) (`editorWebview`, `activityBarView`, `dashboardWebview`, shared `components/` and `common/`). Adding a new React webview (e.g. `boardWebview`) follows the same webpack entry pattern in [webpack.config.js](../webpack.config.js).

---

## 5. Publishing Notes (No PAT Required If You Prefer)

Visual Studio Marketplace accepts three publishing paths:
1. **Manual upload (zero setup):** Run `pnpm run package` and upload the `.vsix` at `https://marketplace.visualstudio.com/manage`.
2. **Entra ID / OIDC (`vsce publish --azure-credential`):** Supported by `@vscode/vsce` 4.x (`az login` locally or `azure/login@v2` in GitHub Actions once an Entra ID app is granted access to the `ShivnarenSrinivasan` publisher).
3. **Classic AzDO PAT:** Set `VSCE_PAT` in GitHub repo secrets for [release.yml](../.github/workflows/release.yml).

---

## 6. Recommended Next Steps

1. **Boards v1 vertical slice:**
   - Add a **Boards / Work Items** tree view in the Activity Bar (`My Work Items`, `Current Sprint`, `Backlog` — multi-project aware, reusing `CredentialStore`).
   - Add a **Work Item Detail** / **Sprint Board** React webview (state transitions, assignee, description/comments, linked PRs).
2. **Opinionated PR-raising workflow:**
   - Define a repo-level config schema (branch naming convention, default target branch, PR title/description template, required work-item link, default reviewers, auto-complete options).
   - Add **"Start Working on Work Item"** (creates branch + optionally transitions work item state) → **"Raise PR"** (pre-populates template, auto-links work item, applies configured defaults).
3. **Pre-Marketplace polish (before `v0.1.0` publish):**
   - Replace [resources/icons/azdo_logo.png](../resources/icons/azdo_logo.png) with a custom 128×128 icon.
   - Decide whether to rename `azdoPullRequests.*` settings/views to `adoWorkbench.*` before first public release.
