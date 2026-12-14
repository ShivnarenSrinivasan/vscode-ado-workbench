# Org-scoped activation and per-hub ADO API clients

Extension activation is split into an org-level phase (running unconditionally once `CredentialStore` initializes) and a Git/PR phase (running only when one or more Git repositories are open), and all `azure-devops-node-api` clients are memoized on the `Azdo` hub instance rather than cached as long-lived fields on feature services.

## Considered Options

- **Keep activation gated on `apiImpl.repositories.length > 0`:** Rejected because Boards and Pipelines are org/project-scoped and must work in empty windows, non-Git folders, or workspaces whose backlog project differs from open code repos.
- **Manually refresh every feature service on `onDidChangeSessions`:** Rejected because it is fragile as new pillars are added; prior services (`AzdoWorkItem`, `AzdoUserManager`) already drifted into holding stale clients after token expiry or account switches.

## Consequences

- Every new org/project service (Boards, Pipelines) resolves clients on demand via `credentialStore.getAuthenticatedHub()`, so sign-out, token refresh, and account switches automatically invalidate all cached API clients.
- `adoWorkbench.signin` and `adoWorkbench.signout` are registered at org-level and work without an open Git repository.
