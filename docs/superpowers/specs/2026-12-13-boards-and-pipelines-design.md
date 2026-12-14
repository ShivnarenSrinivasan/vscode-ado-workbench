# Boards & Pipelines — Design Specification

**Date:** 2026-12-13  
**Status:** Draft (pending approval)  
**Canonical Terminology:** See [GLOSSARY.md](../../../GLOSSARY.md)  
**Related ADRs:** [0001-org-scoped-activation-and-per-hub-clients.md](../../adr/0001-org-scoped-activation-and-per-hub-clients.md), [0002-build-api-for-pipelines-v1.md](../../adr/0002-build-api-for-pipelines-v1.md)

---

## 1. Intent & Why

Turn `vscode-ado-workbench` from a Pull Request extension into a unified Azure DevOps workbench inside VS Code covering **Pull Requests**, **Boards (Work Items & Sprints)**, and **Pipelines (Runs & Logs)**. Developers should be able to triage and update Work Items, start work on a branch, review PRs, and inspect Pipeline Runs/logs without context-switching to the browser—with first-class cross-links connecting all three pillars.

### Delivery Order
Both pillars are designed together to share one Activity Bar container, Project/Team discovery layer, and domain glossary, then implemented as sequential vertical slices:
1. **Slice 1 — Boards v1** (`src/boards/`, `webviews/workItemWebview/`, `webviews/components/richHtml.tsx`) — Work Items tree, Work Item Detail webview, and Start Working flow.
2. **Slice 2 — Pipelines v1** (`src/pipelines/`, `webviews/pipelineRunWebview/`) — Pipelines tree, Starred Pipelines, Run timeline webview, and virtual-document step logs.
3. **Slice 3 — Work Graph (Spike → View)** (`webviews/workGraphWebview/`) — Interactive cross-project relationship graph (Epic → Feature → Work Item ↔ Pull Request ↔ Pipeline Run) using `@neo4j-nvl/base` or `d3-force`, replacing a redundant Kanban board clone.

---

## 2. Goals, Non-Goals & Anti-Goals

### Goals
- **Unified workbench UX:** One Activity Bar container (`azdo-pull-requests`, titled *Azure DevOps Workbench*) hosting **Pull Requests**, **Work Items**, and **Pipelines** views.
- **Multi-project awareness:** Support workspaces where Work Items span multiple Projects (e.g., a central portfolio project holding Epics/Features alongside one or more delivery projects holding User Stories, Bugs, and Tasks) and where Boards Projects differ from open code-repo Projects.
- **Git-repo-independent operation:** Both Boards and Pipelines work even in empty windows or non-Git folders once signed in (enabled by [ADR 0001](../../adr/0001-org-scoped-activation-and-per-hub-clients.md)).
- **Cross-pillar workflows:**
  - *Start Working on Work Item* (branch creation + optional assign + optional state transition).
  - In-extension Work Item ↔ PR navigation.
  - Clicking a PR's build-validation policy check opens that Pipeline Run inside VS Code.
- **Extensible rich-content rendering:** Safely render HTML Work Item descriptions/comments with authenticated ADO images via a dedicated DOM-based component prepared for richer structured HTML over time.
- **Git/PR-governed Pipeline definitions:** Never mutate YAML pipeline definitions directly via ADO REST; direct users to edit the pipeline's YAML file and raise a PR, while syncing per-user starred pipelines to ADO.

### Non-Goals (Deferred to v1.1 / v2)
- Full Kanban / Sprint Taskboard clone (ADO web already covers this well; our visual view focuses on the cross-project **Work Graph** in Slice 3 instead).
- Backlog hierarchy drag-reordering and team capacity planning (Boards v2).
- Arbitrary process-custom field editors (Boards v1 shows non-empty custom fields read-only).
- Classic Releases (`ReleaseApi`), YAML `templateParameters` / `resources` queue prompts, in-place stage/job retry (`PATCH ...?retry=true`), and environment approval gates (`/_apis/pipelines/approvals`) (Pipelines v1.1).
- Direct `BuildApi.updateDefinition` writes to ADO pipeline definitions.

### Anti-Goals
- **No hardcoded process states or private org conventions:** Never hardcode Agile/Scrum/CMMI state names (e.g., `Active` vs `In Progress`) or employer-specific project/branch policies; derive states from ADO process metadata and keep workflow rules 100% config-driven.
- **No GitHub terminology in UI or code:** Use Azure DevOps terms per [GLOSSARY.md](../../../GLOSSARY.md) (*Work Item*, *Sprint*, *Board*, *Pipeline*, *Run*).
- **No monolithic file bloat:** Do not add Boards or Pipelines code into `src/commands.ts`, `src/azdo/folderRepositoryManager.ts`, or `webviews/common/context.tsx` (`PRContext`).

---

## 3. Shared Foundation

### 3.1 Activity Bar Views
Keep the existing Activity Bar container ID `azdo-pull-requests` (**Azure DevOps Workbench**) so existing user layouts do not reset. Add two tree views alongside the existing PR views:
- `azdo:workItems` (**Work Items**), `when: "ReposManagerStateContext != NeedsAuthentication && !azdo:focusedReview"`
- `azdo:pipelines` (**Pipelines**), `when: "ReposManagerStateContext != NeedsAuthentication && !azdo:focusedReview"`

### 3.2 Project & Team Discovery (`src/azdo/projectScope.ts`)
A shared lightweight service backed by `hub.getCoreApi()`:
- Discovers default Projects from unique projects inferred from open Git remotes (`parseAzdoRemoteUrl`), falling back to `adoWorkbench.projectName` when no Git repo is open.
- Lists org Projects (`getProjects`) and Project Teams (`getTeams`) on demand for pickers.
- **Independent pillar scopes:**
  - **Boards scope:** Array of `{ project: string; team?: string }` entries configured via `adoWorkbench.boards.projects`. Defaults to workspace-inferred projects (using each project's default team when `team` is omitted). *(Author's call)* The view-title Project/Team picker persists an active workspace override in `workspaceState` (taking precedence over settings for that workspace without dirtying `settings.json`) and includes a **"Reset to Settings / Auto-Detected"** option.
  - **Pipelines scope:** Defaults to open workspace repo projects (filterable to *Workspace Repos* vs *All Project Pipelines*, with a workspace-persisted Project override picker for non-Git windows).

### 3.3 Module Boundaries & Webview Stack
- **Extension host:**
  - `src/boards/` — `boardsService.ts`, `boardsTreeDataProvider.ts`, `workItemPanel.ts`, `startWorking.ts`, `commands.ts` (`registerBoardsCommands`).
  - `src/pipelines/` — `pipelinesService.ts`, `favoritesApi.ts`, `yamlMetadata.ts`, `pipelinesTreeDataProvider.ts`, `pipelineRunPanel.ts`, `pipelineLogContentProvider.ts`, `commands.ts` (`registerPipelinesCommands`).
- **Webviews (React, reusing `WebviewBase` + `MessageHandler` + `common.css`, NOT `PRContext`):**
  - `webviews/components/richHtml.tsx` — shared DOM-based `RichHtmlRenderer` component.
  - `webviews/workItemWebview/` (`webview-work-item` bundle).
  - `webviews/pipelineRunWebview/` (`webview-pipeline-run` bundle).
  - *(Slice 3)* `webviews/workGraphWebview/` (`webview-work-graph` bundle).

---

## 4. Slice 1: Boards v1

### 4.1 Work Items Sidebar Tree (`azdo:workItems`)
Top-level categories:
1. **Assigned to Me** — aggregated across all configured Boards projects (WIQL `[System.AssignedTo] = @Me` excluding closed/removed states, or filterable). Shows a subtle project badge when >1 project is active.
2. **Current Sprint** — per configured `{ project, team }` (grouped by Project when >1 project is active), querying the team's current iteration via `WorkApi.getTeamIterations(teamContext, 'current')` + `getIterationWorkItems`.
3. **Recent** — aggregated recent activity via `WorkItemTrackingApi.getRecentActivityData()`, filtered to configured projects when set.
4. **Saved Queries** — per configured Project, exposing the user's real Azure DevOps **My Queries** and **Shared Queries** folder tree (`getQueries` / `queryById`).
5. **Custom Queries** — config-driven WIQL presets from `adoWorkbench.boards.queries` (`{ label, wiql, project? }[]`), mirroring `adoWorkbench.queries` for PRs.

View title actions: **Create Work Item**, **Select Projects / Teams**, **Refresh** *(plus **Open Work Graph** in Slice 3)*.

### 4.2 Work Item Detail Webview (`webview-work-item`)
- **Multiple tabs:** One panel per Work Item ID (following `PullRequestOverviewPanel`'s multi-panel map pattern).
- **Create & Edit:**
  - *(Author's call)* **Create Work Item** uses a lightweight VS Code QuickPick/InputBox wizard (Project if >1 → Work Item Type → Title → create via API) and immediately opens the created Work Item in `webview-work-item` for full field editing—avoiding a dual unsaved-draft state machine in the webview.
  - Inline edit core standard fields: Title, State (constrained to valid states for that Work Item Type from `getWorkItemTypeStates`), Assignee (reusing `AzdoUserManager`), Area Path, Iteration Path, Priority, Tags, Description, Acceptance Criteria (when applicable to the type), and Parent link.
  - Display non-empty process-custom fields read-only.
- **Rich HTML & Comments:**
  - Read mode uses `RichHtmlRenderer` (`webviews/components/richHtml.tsx`): DOM-based sanitizer with an allowlist of safe tags/attributes (headings, paragraphs, lists, tables, `details`/`summary`, code/pre, links, inline formatting) and automatic `<img>` rewriting through the existing host-side authenticated image proxy (`fetchAuthenticatedImageAsDataUri`).
  - Discussion comments: list existing comments rendered via `RichHtmlRenderer`; author new comments in Markdown (`addComment` with Markdown format where supported, or clean HTML conversion).
  - Description / Acceptance Criteria editing: format-aware—Markdown-backed fields (`multilineFieldsFormat`) edit directly in Markdown, while HTML-backed fields use a **lightweight sanitized WYSIWYG rich-text editor** (basic bold/italic/lists/links/code toolbar over sanitized HTML) so existing HTML is preserved cleanly without lossy HTML→Markdown round-trips.
- **Relations / Cross-links:**
  - Linked PRs section: clicking a linked PR opens `PullRequestOverviewPanel` inside VS Code if its repo is in the workspace (falling back to opening the ADO web URL).
  - Linked Parent / Child / Related Work Items: clicking opens the target Work Item Detail webview.
  - Conversely, clicking a linked Work Item in `PullRequestOverviewPanel` opens the Work Item Detail webview inside VS Code.

### 4.3 Start Working on Work Item
Triggered from a Work Item tree node or Work Item Detail:
1. If >1 Git repo is open in the workspace, prompt to pick the target repo (if 0 repos open, inform the user to open a Git repo first).
2. Default to branching from the repository's **default branch** (fetching remote default branch when clean), with a quick option to choose current `HEAD` or another local/remote branch so users never accidentally stack branches.
3. Generate default branch name from `adoWorkbench.boards.branchPattern` (default: `feature/{id}-{slug}`, supporting `{type}`, `{id}`, `{slug}` tokens) and present it in an editable input box.
4. Create and checkout the branch in the selected repository.
5. If `adoWorkbench.boards.assignOnStartWorking` is `true` (default), assign the Work Item to the signed-in user.
6. If `adoWorkbench.boards.startWorkingState` is non-empty, transition `System.State` to that configured value (empty by default so no process template state is assumed).

---

## 5. Slice 2: Pipelines v1

### 5.1 Pipelines Sidebar Tree (`azdo:pipelines`)
Top-level sections:
1. **Starred** — per-user starred Pipelines synced to Azure DevOps via a small `ClientApiBase` wrapper around `/_apis/favorite/favorites?api-version=7.1-preview.1` (`artifactType: "Microsoft.TeamFoundation.Build.Definition"`), with `globalState` caching and graceful fallback if the endpoint is unavailable. Inline star/unstar toggle on every Pipeline node.
2. **My Recent Runs** — recent Runs queued/requested by the signed-in user across active scope projects.
3. **Pipelines** — Pipeline definitions (`BuildApi.getDefinitions`), defaulting to definitions backed by open workspace Git repos with a view-title toggle for *All Project Pipelines*.
   - Expanding a **Pipeline** lists recent **Runs** (default 10, configurable via `adoWorkbench.pipelines.runsPerPipeline`).
   - Expanding a **Run** lists its **Stages → Jobs** (via `BuildApi.getBuildTimeline`); clicking a failed/completed Job or Step opens its log.

**Polling:** Targeted polling runs *only* while an expanded tree Run or open Pipeline Run webview is `notStarted` or `inProgress`, and stops automatically upon completion or disposal.

### 5.2 Pipeline Metadata & YAML-First Governance
- Never call `BuildApi.updateDefinition` in v1.
- Pipeline descriptions/metadata are resolved read-only in priority order:
  1. Structured leading comment header in the pipeline's `YamlProcess.yamlFilename` (e.g., `# description: ...`, `# owner: ...`) when the repository is open in the workspace.
  2. ADO's `BuildDefinition.description`.
  3. *(Author's call)* Lowest-priority fallback in `adoWorkbench.pipelines.metadata`, keyed by `project/pipelineName` (with bare `pipelineName` accepted as a fallback when unique).
- Displayed in Pipeline tree hover tooltips and the Pipeline Run webview header.
- **"Open Pipeline YAML"** action (inline/context on YAML pipelines when the repo is open locally) opens `yamlFilename` directly in VS Code so edits go through normal branch + PR review.

### 5.3 Pipeline Run Webview (`webview-pipeline-run`) & Step Logs
- **Pipeline Run webview:** Opens on clicking a Run in the Pipelines tree OR clicking a build-validation policy check in `PullRequestOverviewPanel`.
  - Header: Pipeline name, metadata/description, Run number, status/result badge, trigger branch & commit, requested by, duration.
  - Actions: **Queue New Run** (via `BuildApi.queueBuild`, pre-filled with the Run's branch; *(Author's call)* in-place retry of failed stages/jobs is deferred to v1.1 per ADR 0002), **Cancel Run** (when in progress), **Open Pipeline YAML** (when local), **Open in Browser**.
  - Body: Interactive **Stage → Job → Step** timeline with failure/warning highlights and **Artifacts** download/open links (`BuildApi.getArtifacts`).
- **Step Logs (`pipeline_azdo://` virtual document):** Clicking any Step (in the tree or Run webview) opens its log via a read-only `TextDocumentContentProvider` (`BuildApi.getBuildLogLines`), stripping ANSI escape sequences cleanly so users get native VS Code search (`Cmd+F`), word wrap, selection, and copy.

---

## 6. Slice 3: Work Graph (Spike → View)

Instead of rebuilding ADO's built-in Kanban board, Slice 3 introduces an interactive **Work Graph** webview (`webview-work-graph`) that visualizes relationships ADO web obscures—particularly across multi-project hierarchies:
- **Nodes & Edges:** Epics → Features → User Stories / Bugs → Tasks ↔ linked Pull Requests ↔ linked Pipeline Runs.
- **Interactions:** Click any node to open its in-extension view (Work Item Detail, PR Overview, or Pipeline Run); filter by Project, Sprint, Work Item Type, or State.
- **Technical note (React 16 constraint):** Because our webviews currently use React 16.12, `@neo4j-nvl/react` (React 18/19) cannot be used directly without a React upgrade. Spike framework-agnostic `@neo4j-nvl/base` (mounted via `useRef`, verifying Webview CSP / layout-worker compatibility) vs. `d3-force` before committing to the graph engine.

---

## 7. Configuration Schema Additions (`adoWorkbench.*`)

All settings are generic, optional, and config-driven:
- `adoWorkbench.boards.projects`: `Array<{ project: string; team?: string }>` (default `[]` → infer from open Git remotes)
- `adoWorkbench.boards.queries`: `Array<{ label: string; wiql: string; project?: string }>` (default `[]`)
- `adoWorkbench.boards.branchPattern`: `string` (default `"feature/{id}-{slug}"`)
- `adoWorkbench.boards.assignOnStartWorking`: `boolean` (default `true`)
- `adoWorkbench.boards.startWorkingState`: `string` (default `""`)
- `adoWorkbench.pipelines.runsPerPipeline`: `number` (default `10`)
- `adoWorkbench.pipelines.pollIntervalSeconds`: `number` (default `10`)
- `adoWorkbench.pipelines.metadata`: `Record<string, { description?: string; owner?: string }>` (default `{}`)

---

## 8. Left to the Builder

- Exact HTML sanitizer and lightweight WYSIWYG editor implementation choices (CSP-safe, minimal bundle impact, strips scripts/event handlers/`javascript:` URLs, rewrites ADO `<img>` sources through the authenticated host proxy).
- Exact CSS layout/visual styling of Work Item Detail and Pipeline Run timeline (consistent with existing VS Code theme variables in `webviews/common/common.css`).
- Exact WIQL pagination/batch sizes (respecting ADO's 200-item `getWorkItems` batch limit) and cache TTLs.
- Exact comment-header parser details for `yamlFilename` (e.g., leading `# key: value` lines before the first non-comment YAML line).
