/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { FileChangeSummary } from './cache';
import { CRITICALITY_ORDER, FileCriticality, WalkthroughFile } from '../../src/common/codeReviewReport';

export interface FileIssueCounts {
	blockers: number;
	warnings: number;
	suggestions: number;
}

export interface EnrichedChangedFile {
	file: FileChangeSummary;
	normalizedPath: string;
	fileName: string;
	walkthrough?: WalkthroughFile;
	issues?: FileIssueCounts;
}

export interface ChangedFilesTreeNode {
	/** Compact folder display label (e.g. `src/services/auth/handlers`). */
	label: string;
	/** Unique path key for collapse state. */
	pathKey: string;
	children: ChangedFilesTreeNode[];
	files: EnrichedChangedFile[];
	fileCount: number;
	additions: number;
	deletions: number;
	maxCriticality?: FileCriticality;
	blockers: number;
	warnings: number;
}

export function normalizeChangedPath(p: string): string {
	return p.replace(/^\/+/, '');
}

function higherCriticality(a?: FileCriticality, b?: FileCriticality): FileCriticality | undefined {
	if (!a) {
		return b;
	}
	if (!b) {
		return a;
	}
	return (CRITICALITY_ORDER[a] ?? 99) <= (CRITICALITY_ORDER[b] ?? 99) ? a : b;
}

interface MutableDir {
	name: string;
	dirs: Map<string, MutableDir>;
	files: EnrichedChangedFile[];
}

function insertIntoDir(root: MutableDir, entry: EnrichedChangedFile): void {
	const segments = entry.normalizedPath.split('/').filter(Boolean);
	const dirParts = segments.slice(0, -1);
	let cur = root;
	for (const part of dirParts) {
		let next = cur.dirs.get(part);
		if (!next) {
			next = { name: part, dirs: new Map(), files: [] };
			cur.dirs.set(part, next);
		}
		cur = next;
	}
	cur.files.push(entry);
}

function compactAndRollup(
	dir: MutableDir,
	parentPath: string,
	sortBy: 'criticality' | 'path',
): ChangedFilesTreeNode {
	let label = dir.name;
	let cur = dir;
	// Collapse single-child directory chains (VS Code Explorer compactFolders style).
	while (cur.files.length === 0 && cur.dirs.size === 1) {
		const onlyChild = [...cur.dirs.values()][0];
		label = label ? `${label}/${onlyChild.name}` : onlyChild.name;
		cur = onlyChild;
	}
	const pathKey = parentPath ? `${parentPath}/${label}` : label;

	const childNodes = [...cur.dirs.values()].map(d => compactAndRollup(d, pathKey, sortBy));
	const sortedFiles =
		sortBy === 'criticality'
			? cur.files.toSorted((a, b) => {
					const ra = a.walkthrough ? (CRITICALITY_ORDER[a.walkthrough.criticality] ?? 99) : 99;
					const rb = b.walkthrough ? (CRITICALITY_ORDER[b.walkthrough.criticality] ?? 99) : 99;
					return ra !== rb ? ra - rb : a.fileName.localeCompare(b.fileName);
				})
			: cur.files.toSorted((a, b) => a.fileName.localeCompare(b.fileName));

	const sortedChildren =
		sortBy === 'criticality'
			? childNodes.toSorted((a, b) => {
					const ra = a.maxCriticality ? (CRITICALITY_ORDER[a.maxCriticality] ?? 99) : 99;
					const rb = b.maxCriticality ? (CRITICALITY_ORDER[b.maxCriticality] ?? 99) : 99;
					return ra !== rb ? ra - rb : a.label.localeCompare(b.label);
				})
			: childNodes.toSorted((a, b) => a.label.localeCompare(b.label));

	let fileCount = sortedFiles.length;
	let additions = 0;
	let deletions = 0;
	let maxCriticality: FileCriticality | undefined;
	let blockers = 0;
	let warnings = 0;

	for (const f of sortedFiles) {
		additions += f.file.additions;
		deletions += f.file.deletions;
		maxCriticality = higherCriticality(maxCriticality, f.walkthrough?.criticality);
		blockers += f.issues?.blockers ?? 0;
		warnings += f.issues?.warnings ?? 0;
	}
	for (const c of sortedChildren) {
		fileCount += c.fileCount;
		additions += c.additions;
		deletions += c.deletions;
		maxCriticality = higherCriticality(maxCriticality, c.maxCriticality);
		blockers += c.blockers;
		warnings += c.warnings;
	}

	return {
		label,
		pathKey,
		children: sortedChildren,
		files: sortedFiles,
		fileCount,
		additions,
		deletions,
		maxCriticality,
		blockers,
		warnings,
	};
}

/**
 * Builds a compact directory tree of changed files with rolled-up file counts, +/- numstat,
 * highest criticality, and open issue counts per folder.
 */
export function buildChangedFilesTree(
	entries: readonly EnrichedChangedFile[],
	sortBy: 'criticality' | 'path',
): { rootFiles: EnrichedChangedFile[]; folders: ChangedFilesTreeNode[] } {
	const root: MutableDir = { name: '', dirs: new Map(), files: [] };
	for (const entry of entries) {
		insertIntoDir(root, entry);
	}
	const rolled = compactAndRollup(root, '', sortBy);
	if (rolled.label) {
		// Entire PR lives under one shared prefix; keep it as a single top-level folder node.
		return { rootFiles: [], folders: [rolled] };
	}
	return { rootFiles: rolled.files, folders: rolled.children };
}
