/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { FolderRepositoryManager } from './folderRepositoryManager';
import { PullRequestModel } from './pullRequestModel';
import Logger from '../common/logger';
import { formatError } from '../common/utils';

export interface NavigateReferenceRequest {
	kind: 'file' | 'symbol';
	/** File path (repo-relative or basename) or symbol identifier. */
	target: string;
	/** Optional 1-based line number for file references. */
	line?: number;
	/** Optional hint file path when clicking a symbol inside a specific finding/file card. */
	contextPath?: string;
}

export interface NavigateReferenceResult {
	ok: boolean;
	reason?: string;
}

const LOG_ID = 'ReviewNavigation';

function normalizePath(p: string): string {
	return p.replace(/^\/+/, '');
}

function escapeRegExp(str: string): string {
	return str.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
}

function findSymbolLineInText(text: string, symbolName: string): number | undefined {
	const clean = symbolName.replace(/\(\)$/, '').trim();
	if (!clean) {
		return undefined;
	}
	const escaped = escapeRegExp(clean);
	// Match common definition forms across TS/JS, Python, Go, Rust, Java, C#, Bash.
	const defRe = new RegExp(
		String.raw`^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function|def|class|interface|type|enum|const|let|var|struct|trait|fn)\s+${escaped}\b|^\s*${escaped}\s*\([^)]*\)\s*\{|^\s*${escaped}\s*=\s*`,
	);
	const lines = text.split('\n');
	for (const [idx, line] of lines.entries()) {
		if (defRe.test(line)) {
			return idx + 1;
		}
	}
	// Secondary fallback: first word-boundary occurrence.
	const refRe = new RegExp(String.raw`\b${escaped}\b`);
	for (const [idx, line] of lines.entries()) {
		if (refRe.test(line)) {
			return idx + 1;
		}
	}
	return undefined;
}

async function openWorkspaceFileAtLine(rootUri: vscode.Uri, relPath: string, line?: number): Promise<boolean> {
	try {
		const fileUri = vscode.Uri.joinPath(rootUri, normalizePath(relPath));
		const doc = await vscode.workspace.openTextDocument(fileUri);
		const targetLine = Math.max(1, line ?? 1);
		const pos = new vscode.Position(Math.min(targetLine - 1, Math.max(0, doc.lineCount - 1)), 0);
		await vscode.window.showTextDocument(doc, {
			selection: new vscode.Range(pos, pos),
			preview: true,
		});
		return true;
	} catch {
		return false;
	}
}

async function resolvePrFilePath(
	pr: PullRequestModel,
	rawTarget: string,
	prFilePaths: readonly string[],
): Promise<{ path: string; inPr: boolean } | undefined> {
	const norm = normalizePath(rawTarget);
	const exact = prFilePaths.find(p => normalizePath(p).toLowerCase() === norm.toLowerCase());
	if (exact) {
		return { path: normalizePath(exact), inPr: true };
	}
	// Suffix match (e.g. `references/report-format.md` or basename `report-format.md`).
	const suffixMatches = prFilePaths.filter(p => {
		const np = normalizePath(p).toLowerCase();
		return np.endsWith(`/${norm.toLowerCase()}`) || np === norm.toLowerCase();
	});
	if (suffixMatches.length === 1) {
		return { path: normalizePath(suffixMatches[0]), inPr: true };
	}
	if (suffixMatches.length > 1) {
		const picked = await vscode.window.showQuickPick(
			suffixMatches.map(p => normalizePath(p)),
			{ placeHolder: `Multiple PR files match "${rawTarget}"` },
		);
		return picked ? { path: picked, inPr: true } : undefined;
	}
	// Fallback: search workspace files outside the PR (e.g. docs/README.md).
	const found = await vscode.workspace.findFiles(`**/${norm}`, '**/node_modules/**', 10);
	if (found.length === 1) {
		return { path: vscode.workspace.asRelativePath(found[0], false), inPr: false };
	}
	if (found.length > 1) {
		const items = found.map(u => vscode.workspace.asRelativePath(u, false));
		const picked = await vscode.window.showQuickPick(items, {
			placeHolder: `Multiple workspace files match "${rawTarget}"`,
		});
		return picked ? { path: picked, inPr: false } : undefined;
	}
	Logger.appendLine(`PR #${pr.getPullRequestId()}: could not resolve file reference "${rawTarget}".`, LOG_ID);
	return undefined;
}

async function openResolvedFile(
	folderManager: FolderRepositoryManager,
	pr: PullRequestModel,
	resolved: { path: string; inPr: boolean },
	line?: number,
): Promise<NavigateReferenceResult> {
	const isCheckedOut = pr.equals(folderManager.activePullRequest);
	const rootUri = folderManager.repository.rootUri;
	// If the file is part of this PR and the PR branch is NOT checked out locally, open the PR
	// diff directly so the reviewer sees the PR's actual head version rather than a stale local branch.
	if (!isCheckedOut && resolved.inPr) {
		try {
			await PullRequestModel.openDiffForFile(folderManager, pr, resolved.path, line);
			return { ok: true };
		} catch (e) {
			Logger.appendLine(
				`openDiffForFile failed for "${resolved.path}" (PR #${pr.getPullRequestId()}, checkedOut=false): ${formatError(e)}`,
				LOG_ID,
			);
			// Best-effort fallback to local file if it exists on disk.
			if (await openWorkspaceFileAtLine(rootUri, resolved.path, line)) {
				return { ok: true };
			}
			const msg = `Could not open "${resolved.path}" from PR #${pr.getPullRequestId()}: ${formatError(e)}`;
			vscode.window.showWarningMessage(msg);
			return { ok: false, reason: msg };
		}
	}

	if (await openWorkspaceFileAtLine(rootUri, resolved.path, line)) {
		return { ok: true };
	}
	if (resolved.inPr) {
		try {
			await PullRequestModel.openDiffForFile(folderManager, pr, resolved.path, line);
			return { ok: true };
		} catch (e) {
			const msg = `Could not open "${resolved.path}": ${formatError(e)}`;
			Logger.appendLine(msg, LOG_ID);
			vscode.window.showWarningMessage(msg);
			return { ok: false, reason: msg };
		}
	}
	const msg = `File not found in workspace or PR: "${resolved.path}"`;
	Logger.appendLine(msg, LOG_ID);
	vscode.window.showWarningMessage(msg);
	return { ok: false, reason: msg };
}

async function navigateToSymbol(
	folderManager: FolderRepositoryManager,
	pr: PullRequestModel,
	symbolName: string,
	prFilePaths: readonly string[],
	contextPath?: string,
): Promise<NavigateReferenceResult> {
	const clean = symbolName.replace(/\(\)$/, '').trim();
	const isCheckedOut = pr.equals(folderManager.activePullRequest);
	const rootUri = folderManager.repository.rootUri;

	// 1. Prioritize PR files (contextPath first) so symbols introduced in the PR or in non-LSP
	//    files (like bash scripts) resolve accurately even when the PR branch isn't checked out.
	const orderedPrFiles = contextPath
		? [
				...prFilePaths.filter(p => normalizePath(p) === normalizePath(contextPath)),
				...prFilePaths.filter(p => normalizePath(p) !== normalizePath(contextPath)),
			]
		: [...prFilePaths];

	for (const p of orderedPrFiles) {
		const norm = normalizePath(p);
		try {
			let text: string;
			if (isCheckedOut) {
				const doc = await vscode.workspace.openTextDocument(vscode.Uri.joinPath(rootUri, norm));
				text = doc.getText();
			} else {
				text = await pr.getFile(`/${norm}`);
			}
			const line = findSymbolLineInText(text, clean);
			if (line !== undefined) {
				return await openResolvedFile(folderManager, pr, { path: norm, inPr: true }, line);
			}
		} catch {
			// Continue searching remaining PR files.
		}
	}

	// 2. Fall back to VS Code's workspace symbol provider (TypeScript, Pylance, etc.).
	try {
		const symbols =
			(await vscode.commands.executeCommand<vscode.SymbolInformation[]>(
				'vscode.executeWorkspaceSymbolProvider',
				clean,
			)) ?? [];
		const exact = symbols.filter(s => s.name === clean || s.name.endsWith(`.${clean}`));
		const matches = exact.length > 0 ? exact : symbols.slice(0, 15);
		if (matches.length === 1) {
			const loc = matches[0].location;
			const doc = await vscode.workspace.openTextDocument(loc.uri);
			await vscode.window.showTextDocument(doc, { selection: loc.range, preview: true });
			return { ok: true };
		}
		if (matches.length > 1) {
			const items = matches.map(m => ({
				label: m.name,
				description: vscode.workspace.asRelativePath(m.location.uri, false),
				location: m.location,
			}));
			const picked = await vscode.window.showQuickPick(items, {
				placeHolder: `Select definition for "${clean}"`,
			});
			if (picked) {
				const doc = await vscode.workspace.openTextDocument(picked.location.uri);
				await vscode.window.showTextDocument(doc, { selection: picked.location.range, preview: true });
			}
			return { ok: true };
		}
	} catch (e) {
		Logger.appendLine(`Workspace symbol lookup failed for "${clean}": ${formatError(e)}`, LOG_ID);
	}

	const msg = `Could not locate symbol "${clean}" in PR #${pr.getPullRequestId()} or workspace.`;
	Logger.appendLine(msg, LOG_ID);
	vscode.window.showInformationMessage(msg);
	return { ok: false, reason: msg };
}

/**
 * Resolves and opens a clickable file/line or symbol reference from any PR Overview tab
 * (`Code review`, `Files changed`, or `Conversation`).
 */
export async function navigateReviewReference(
	folderManager: FolderRepositoryManager,
	pr: PullRequestModel,
	req: NavigateReferenceRequest,
	prFilePaths: readonly string[],
): Promise<NavigateReferenceResult> {
	const target = (req.target ?? '').trim();
	if (!target) {
		return { ok: false, reason: 'Empty navigation target.' };
	}
	try {
		if (req.kind === 'file') {
			const resolved = await resolvePrFilePath(pr, target, prFilePaths);
			if (!resolved) {
				const msg = `Could not find file "${target}" in PR #${pr.getPullRequestId()} or workspace.`;
				vscode.window.showWarningMessage(msg);
				return { ok: false, reason: msg };
			}
			return await openResolvedFile(folderManager, pr, resolved, req.line);
		}
		return await navigateToSymbol(folderManager, pr, target, prFilePaths, req.contextPath);
	} catch (e) {
		const msg = `Navigation failed for "${target}": ${formatError(e)}`;
		Logger.appendLine(msg, LOG_ID);
		vscode.window.showWarningMessage(msg);
		return { ok: false, reason: msg };
	}
}
