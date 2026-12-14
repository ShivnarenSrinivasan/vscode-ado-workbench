# Releasing Azure DevOps Workbench

Releases are automated via GitHub Actions ([release.yml](../.github/workflows/release.yml)) using **VS Code Marketplace OIDC Trusted Publishing** (no long-lived PAT required).

## Pre-Release Checklist

1. **Public-repository hygiene audit:** Verify `git diff` and untracked files contain zero private organization URLs, internal project/repo/branch names, colleague names/emails, or internal PR/work-item IDs (see [AGENTS.md](../AGENTS.md)).
2. **Local verification:**
   ```bash
   npx tsc --noEmit -p tsconfig.json
   npx tsc --noEmit -p tsconfig.webviews.json
   pnpm run lint:ci
   pnpm run bundle
   ```
3. **Update version & changelog:**
   - Bump `"version"` in [package.json](../package.json) following SemVer (`MAJOR.MINOR.PATCH`). Note that VS Code Marketplace versions cannot be downgraded once published.
   - Add a matching version section at the top of [CHANGELOG.md](../CHANGELOG.md).
   - If new runtime dependencies were added, update [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md) / [ThirdPartyNotices.txt](../ThirdPartyNotices.txt).
4. **Optional local `.vsix` smoke test:**
   ```bash
   pnpm run package
   code --install-extension vscode-ado-workbench-<version>.vsix --force
   ```
   Reload VS Code and verify the packaged extension before tagging.

## Publishing a Release

1. Commit the version bump and changelog update to `main` (via PR or direct commit).
2. Create and push an annotated `v*` tag matching `package.json`:
   ```bash
   git tag -a v0.1.4 -m "v0.1.4"
   git push origin main v0.1.4
   ```
3. Pushing `v*` automatically triggers [release.yml](../.github/workflows/release.yml), which:
   - Installs dependencies with `pnpm@10.3.0` on Node 26 LTS
   - Runs `tsc --noEmit`, `pnpm run lint:ci`, and `pnpm run bundle`
   - Packages the `.vsix` with `npx vsce package --no-dependencies`
   - Publishes to the VS Code Marketplace (`ShivnarenSrinivasan.vscode-ado-workbench`) via `npx vsce publish --oidc`
   - Creates the GitHub Release with generated release notes and attaches the `.vsix`
4. Monitor the run with `gh run watch` (or in GitHub Actions) until all steps succeed.

## Manual Fallback (if needed)

- **Workflow dispatch:** Trigger **Release & Publish** manually in GitHub Actions (`publish_marketplace: true`).
- **Manual Marketplace upload:** Run `pnpm run package` and upload the `.vsix` at [Visual Studio Marketplace Management](https://marketplace.visualstudio.com/manage/publishers/ShivnarenSrinivasan).
