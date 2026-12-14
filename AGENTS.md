# Agent Guidelines — Azure DevOps Workbench (`vscode-ado-workbench`)

## Strict Public-Repository Hygiene (NON-NEGOTIABLE)

This is a **public open-source repository** (`ShivnarenSrinivasan/vscode-ado-workbench`). Even when opened in a multi-root workspace alongside private or employer repositories, **NEVER** commit, copy, or reference any non-public or employer-specific information anywhere in source code, tests, settings schemas, docs, commit messages, or PR descriptions.

Specifically, **NEVER** include:
- Private Azure DevOps organization URLs, project names, area/iteration paths, or repository names.
- Internal branch naming conventions (e.g., team-specific dev/release branch names) or proprietary workflow policies.
- Real colleague names, email addresses, usernames, or internal PR / work-item IDs and titles.
- Screenshots, logs, or tokens from private repositories.

Always:
- Use **generic, clearly synthetic placeholders** in code, tests, docs, and `package.json` descriptions (e.g., `https://dev.azure.com/your-organization`, `api-service`, `web-app`, `docs-site`, `main`, `develop`, `Jane Doe`, `jane@example.com`, `#1001`, `#2001`).
- Keep any opinionated workflow behavior (repository badges, custom PR queries, branch/template/reviewer rules) **100% config-driven** via `adoWorkbench.*` settings.
- Audit `git diff` and untracked files before every commit to verify zero private data leaked into the diff.

---

## Development & Verification Commands

- **Typecheck (extension):** `npx tsc --noEmit -p tsconfig.json`
- **Typecheck (webviews):** `npx tsc --noEmit -p tsconfig.webviews.json`
- **Lint:** `pnpm run lint:ci` (or `npx eslint --max-warnings 0 <files>`)
- **Production bundle:** `pnpm run bundle`
- **Package `.vsix`:** `pnpm run package`
- **Conventions:** Use standard Azure DevOps terminology (`Active`, `Completed`, `Abandoned`, `Work Items`, `Boards`, `Pipelines`) rather than GitHub-specific terms (`Open`, `Merged`, `Closed`).
- **Module size:** Keep new modules cohesive and focused (~400–500 lines max); split along real responsibility boundaries rather than artificially splitting existing files.
- **Documentation:** Update extension documentation (`README.md`, `CHANGELOG.md`, settings descriptions in `package.json`, and relevant `docs/` files) alongside every user-facing feature, UI change, or setting change — keep docs in sync as part of the same change, not as an afterthought.
