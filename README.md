# Azure DevOps Workbench

All-in-one Azure DevOps extension for VS Code — pull requests, code reviews, branch policies, and boards.

> **Attribution**: Built on the MIT-licensed codebase of [zachristmas/vscode-pull-request-azdo](https://github.com/zachristmas/vscode-pull-request-azdo), [ankitbko/vscode-pull-request-azdo](https://github.com/ankitbko/vscode-pull-request-azdo), and [microsoft/vscode-pull-request-github](https://github.com/microsoft/vscode-pull-request-github), with boards/work-item workflow inspiration from [CompN3rd/ADOExt](https://github.com/CompN3rd/ADOExt). See [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md) and [LICENSE](./LICENSE). Bug reports and feature requests: [ShivnarenSrinivasan/vscode-ado-workbench/issues](https://github.com/ShivnarenSrinivasan/vscode-ado-workbench/issues).

Works with git repositories on Azure DevOps Services (dev.azure.com). TFVC is not supported.

![The pull request description page](documentation/images/v15/hero.png)

## What you can do

- Browse, check out, and review PRs from a streamlined **Pull Requests** sidebar view with **Filter**, **Group By** (`Flat`, `Repository`, `Author`, `Vote / Status`), **Sort By** (`Recent Activity`, `Created Date`, `Title`, `Work Item Priority`), and **Show more** pagination across **multiple Azure DevOps projects** in one workspace
- Track review progress with native folder- and file-level **Viewed** checkboxes persisted per PR and commit
- Inspect PRs quickly with interactive **hover cards** (description excerpt, review status, tags, and clickable repo/PR/work-item links), **Draft / your-vote avatar badges** (`Draft`, `Approved`, `Approved with suggestions`, `Waiting for author`, `Rejected`), and **right-side PR health badges** (`✕` for failing checks/conflicts/blockers, unresolved comment counts, or `●` for new pushes/comments since last viewed)
- Open the full-tab **Pull Request Dashboard** with a unified deduplicated Active PR list, scope & attention chips (`All active`, `Waiting for me`, `Created by me`, `Needs attention`), diagnostic pills (Checks, Comments, Code review, New push), multi-select faceted filters, and saved query presets
- Review structured **Code review** reports in a dedicated PR Overview tab, inspect rolled-up changed-file trees in **Files changed**, and navigate clickable file/line and symbol references without switching branches
- Launch **Review PR** or **Fix PR** directly from the PR Overview header or PR sidebar context menu to open Copilot Chat in Agent mode backed by 9 built-in deferred Language Model Tools (`#ado_get_pull_request`, `#ado_get_pr_diff`, `#ado_get_pr_threads`, `#ado_get_pr_policies`, `#ado_get_pr_work_items`, `#ado_post_pr_comment`, `#ado_resolve_pr_thread`, `#ado_vote_pr`, `#ado_attach_review_report`)
- Cast real ADO **reviewer votes** (Approve, Approve with suggestions, Wait for author, Reject) from the sidebar, the description page, or the command palette
- See exactly **which branch policies block completion**: minimum reviewers, comment resolution, required reviewers, work item linking, and build validation, with build click-through and re-queue
- **Set or cancel auto-complete** with merge strategy, merge commit message, delete-source-branch, and work item transition options; strategy choices respect the branch's "Limit merge types" policy
- Comment on code with **thread statuses** (Active, Resolved, Won't fix, Closed, Pending) that stay anchored to the right lines across new pushes
- **Create pull requests** and drafts from the current branch, with the target branch prefilled from the repository default and work items linked from the branch name
- Manage the whole lifecycle: publish drafts, convert back to draft, complete, and clean up branches afterward
- Reference **work items** with `#` / `AB#` autocomplete in comments and the description, link/view/remove them on a PR with type icons and colored state indicators, and open them from linkified `#id` references in comment text
- Reference other **pull requests** with `!` autocomplete, and see related PRs (in both PR Overview and Work Item views) with status icons (`Active`, `Completed`, `Abandoned`) and abandoned PRs explicitly called out
- Add and remove **labels** (Azure DevOps tags) on a PR from the sidebar
- Find PRs **waiting on your review** in a dedicated list: active PRs where you are a reviewer and have not voted yet
- **Review every changed file in one scrollable editor** (like the Files tab on Azure DevOps) with Open All Changes, with or without checking the PR out, optionally with test files listed last
- **Share a PR**: copy its web URL, a link to a file's diff, or a `vscode://` deep link that opens the PR (and a specific file and line) in a teammate's VS Code

## See why a PR can't complete

The description page shows every policy evaluation for the PR the way the ADO web UI does: what's approved, what's queued, what's rejected, and whether it blocks completion. Failing build validation links to the build and can be re-queued in place.

![Policy evaluations and auto-complete](documentation/images/v15/policy-panel.png)

When policies are still pending, arm **auto-complete** instead of waiting around. The banner shows who armed it and with which options, and it can be cancelled in one click.

## Review with real votes

Azure DevOps reviews are votes, not GitHub-style approvals, and the extension treats them that way. The "Your review" card in the sidebar shows your current vote and casts a new one with live feedback; required and optional reviewers are listed separately with per-reviewer vote icons.

![Your review card](documentation/images/v15/your-review-card.png)

Votes are also available from the command palette (`Azure DevOps Workbench: Approve`, `Approve with Suggestions`, `Wait for Author`, `Reject`, `Reset Vote`) and from the checked-out PR view in the activity bar.

## Comment threads that keep up

Review comments live where the code does: threads render inline in the diff editor at their tracked positions, with reply and status controls in place.

![Inline threads in the diff editor](documentation/images/v15/editor-threads.png)

On the description page the same threads appear as cards headed by the file path and the anchoring line number, with a status pill (Active, Resolved, Won't fix, ...) that collapses the card once the thread is resolved. Each card shows a short excerpt of the commented code, so a thread is triageable without opening the file, and the file chip jumps straight to that line in the diff. Thread positions are tracked server-side, so a force-push or follow-up commit moves your comments with the code instead of leaving them stranded.

![Comment threads with inline diff context](documentation/images/v15/thread-cards.png)

## A clear end state

Completed and abandoned PRs show a read-only outcome summary: final state, comment resolution, and your recorded vote. Editing affordances get out of the way, and the extension offers to delete the source branch (remote and local) after completion.

![Completed pull request](documentation/images/v15/merged-outcome.png)

## The PR list

One streamlined **Pull Requests** view across every repository in the workspace — switch scope with **Filter** (`All Active`, `Waiting For My Review`, `Assigned To Me`, `Created By Me`, `Local Branches`, or custom `adoWorkbench.queries`), organize with **Group By** (`Flat`, `Repository`, `Author`, `Vote / Status`), and order with **Sort By**. Click any PR row to open its overview directly, or expand `>` to inspect changed files with native Viewed checkboxes.

![Pull request tree](documentation/images/v15/pr-tree.png)

## Share a PR, or open one in VS Code

Copy a PR's web URL, a link straight to a file's diff, or a `vscode://` **deep link** that opens the PR in a teammate's VS Code. Every one of these is reachable from the PR list row, the description header, and the command palette.

![Copy a shareable link from the description header](documentation/images/v15/share-deeplink.png)

Opening a deep link (`vscode://.../open-pr?...&path=/src/file.ts&line=42`) finds the workspace folder that clones the repo, opens the PR description page, and, when the link carries a file and line, jumps to that exact spot in the diff. "Take a look at this" now lands the reviewer on the right line instead of a repo URL.

## Getting started

1. VS Code 1.97 or newer.
2. Install the extension and reload.
3. Open a repository whose git remote points at Azure DevOps. Org and project are auto-detected from the remote (HTTPS, SSH, and legacy visualstudio.com URLs all work); the `adoWorkbench.orgUrl` and `adoWorkbench.projectName` settings exist as a fallback.
4. Sign in with the same Microsoft account you use for Azure DevOps, or set a PAT via `adoWorkbench.patToken`.

### Jujutsu (jj) workspaces

Folders that are [Jujutsu](https://jj-vcs.github.io/jj/) workspaces without a `.git` directory (the secondary workspaces `jj workspace add` creates) are supported too, as long as `jj` is on your PATH. The extension reads the workspace's shared git store directly and drives it with jj: **Checkout Pull Request** runs `jj new <bookmark>` so your working copy becomes a new empty change on top of the PR head, the working-copy parent (`@-`) stands in for HEAD, and a bookmark on it (or its tracked remote bookmark) is treated as the current branch. If you commit on top of a checked-out PR without moving the bookmark, the bookmark below is still recognised as the branch until those commits are pushed. Deleting a branch from the extension untracks it first, so no remote bookmark is ever scheduled for deletion. Colocated jj repos (with a `.git`) are handled by VS Code's git extension exactly as before. jj workspaces are only picked up once the folder is trusted (Workspace Trust), because the extension runs `git` and `jj` against repo config the folder controls.

One jj-specific gotcha: jj snapshots every file that is not ignored, so personal files such as a `.vscode/*.code-workspace` end up in your working-copy commit, and **Checkout Pull Request** (`jj new <PR head>`) then removes them from disk - taking VS Code's own workspace file with it and reloading the window. Ignore such files in the shared git dir's `info/exclude` (for a secondary workspace that is the main workspace's `.git/info/exclude`) and, if jj already snapshotted them, run `jj file untrack <path>` once; ignored files are left alone when the working copy moves.

## Settings

All settings live under **`adoWorkbench.*`** (organized into **Connection & General**, **Pull Requests & Review**, and **Pull Request Creation** in the VS Code Settings UI).

### Connection & General
- `adoWorkbench.orgUrl` — Organization URL (e.g. `https://dev.azure.com/your-organization`). Only needed when auto-detection from git remotes fails.
- `adoWorkbench.projectName` — Optional project name override.
- `adoWorkbench.patToken` — Optional Personal Access Token (uses Microsoft OAuth sign-in when empty).
- `adoWorkbench.remotes` — Git remote names to scan (default: `["origin", "upstream"]`).
- `adoWorkbench.shareLinkBaseUrl` — Optional HTTPS redirect base URL for shareable PR links (empty copies the plain ADO web URL).
- `adoWorkbench.logLevel` — Output channel log level (`info`, `debug`, `off`).

### Pull Requests & Review
- `adoWorkbench.defaultGroupBy` — Default sidebar grouping (`flat`, `repo`, `author`, `status`).
- `adoWorkbench.queries` — Structured custom PR queries rendered as sidebar filters and Dashboard webview presets (supports `repos`, `authors`, `tags`, `reviewers`, `vote`/`votes`, `isDraft`, `targetBranch`, `workItemTypes`, `workItemPriorities`, `workItemTags`, `sortBy`, `sortDirection`, `groupBy`).
- `adoWorkbench.repositories` — Optional per-repository badge overrides (`{ label, icon, color }`) keyed by folder or repository name.
- `adoWorkbench.fileListLayout` — Changed files layout (`tree` or `flat`).
- `adoWorkbench.showAvatars` / `adoWorkbench.showHoverCards` — Toggle authenticated author avatars (with colored initials fallback and Draft/vote overlay badges) and rich Markdown PR hover cards.
- `adoWorkbench.diagnostics.enabled` / `adoWorkbench.diagnostics.cacheTtlMinutes` — Toggle background PR diagnostics (checks, unresolved comments, code review verdicts, new activity) and configure change-aware cache expiry (`0` = invalidate only on PR head/vote/merge-status change, PR open, or manual refresh).
- `adoWorkbench.ai.reviewPrompt` / `adoWorkbench.ai.fixPrompt` — Optional custom prompt templates for the **Review PR** and **Fix PR** actions (supports `{prId}`, `{title}`, `{repository}`, `{sourceBranch}`, `{targetBranch}`, `{url}` placeholders).
- `adoWorkbench.defaultMergeMethod` — Default merge strategy (`NoFastForward`, `Squash`, `Rebase`, `RebaseMerge`).
- `adoWorkbench.diffBase` — Diff base commit (`mergebase` or `head`).
- `adoWorkbench.openAllChanges.testFilesLast` / `testFilePatterns` — List test files last in **Open All Changes**.

### Pull Request Creation
- `adoWorkbench.pullRequestTitle` / `pullRequestDescription` / `pullRequestWorkItems` — Defaults when creating pull requests.

## Version highlights

- **0.1.3**: streamlined single-list **Pull Requests** sidebar with Filter / Group By / Sort By and Show More pagination; monochrome Azure DevOps Activity Bar icon; shared structured query engine (`adoWorkbench.queries`) + lazy cached work-item enrichment; multi-select faceted Dashboard filters & per-section pagination; per-repo badge config (`adoWorkbench.repositories`); colored initials SVG avatars when no custom photo exists; interactive clickable PR hover cards; standardized ADO terminology (`Active`, `Completed`, `Abandoned`). See [CHANGELOG.md](./CHANGELOG.md).
- **0.1.2**: PR overview header quick actions (Copy Link + Open All Changes next to `#id`), native folder & file Viewed checkboxes, direct-click PR rows with inline hover actions, authenticated author avatars, and `adoWorkbench.*` settings namespace.
- **0.1.1**: fixed `PullRequestOverview` webview serializer collision in mixed GitHub + ADO workspaces, multi-root remote/state aggregation, and strict ADO host validation.
- **0.1.0**: initial Azure DevOps Workbench release with authenticated PR description/comment image rendering, `adoWorkbench.*` command namespace, and OIDC Marketplace publishing.

## Known issues

None currently.

## Credits

Based on [ankitbko/vscode-pull-request-azdo](https://github.com/ankitbko/vscode-pull-request-azdo) by Ankit Sinha (see his [introductory blog post](https://ankitbko.github.io/blog/2021/01/azdo-pr-vscode-extension/)), which is itself derived from Microsoft's [GitHub Pull Requests](https://github.com/Microsoft/vscode-pull-request-github) extension. Not an official Microsoft product.
