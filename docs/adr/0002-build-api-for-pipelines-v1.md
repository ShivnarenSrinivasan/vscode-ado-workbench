# Use BuildApi for Pipelines v1

Pipelines v1 uses `azure-devops-node-api`'s `BuildApi` for listing pipelines and runs, inspecting stage/job/step timelines, reading step logs, queuing/rerunning, and cancelling runs—for both YAML and classic pipelines—and defers raw `/_apis/pipelines` REST wrappers (YAML `templateParameters`, `resources` overrides, and environment approval gates) to v1.1.

## Considered Options

- **Build raw `ClientApiBase` wrappers for `/_apis/pipelines/*` upfront:** Rejected for v1 because `azure-devops-node-api@10.x` does not ship `PipelinesApi`, whereas `BuildApi` already covers classic and YAML-backed runs, timelines, logs, artifacts, and queue/cancel with full TypeScript types.
- **Upgrade `azure-devops-node-api` major version first:** Rejected to avoid unrelated breaking changes across the existing PR codebase while shipping the first vertical slice.

## Consequences

- UI copy and domain types use **Pipeline** and **Run** (see `GLOSSARY.md`), even though the underlying v1 transport is `BuildApi`.
- Per-user starred pipelines use a small `ClientApiBase` wrapper over `/_apis/favorite/favorites` (with `globalState` fallback) since neither `BuildApi` nor `azure-devops-node-api@10.x` includes a Favorites client.
- v1.1 can layer raw REST clients for YAML parameter prompts and `/_apis/pipelines/approvals` without changing the sidebar tree or webview architecture.
