/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as React from 'react';
import { useContext, useState } from 'react';
import { NavigableText } from './navigableText';
import {
	CodeReviewReport,
	CRITICALITY_ORDER,
	isLowSignalSuggestion,
	WalkthroughFile,
	WalkthroughGroup,
} from '../../src/common/codeReviewReport';
import { FileChangeStatus, FileChangeSummary } from '../common/cache';
import {
	buildChangedFilesTree,
	ChangedFilesTreeNode,
	EnrichedChangedFile,
	FileIssueCounts,
	normalizeChangedPath,
} from '../common/changedFilesTree';
import PullRequestContext from '../common/context';

const STATUS_LABEL: Record<FileChangeStatus, string> = {
	A: 'Added',
	M: 'Modified',
	D: 'Deleted',
	R: 'Renamed',
	'?': 'Changed',
};

const AUTO_COLLAPSE_THRESHOLD = 25;

function buildFileFindingCounts(report?: CodeReviewReport): Map<string, FileIssueCounts> {
	const map = new Map<string, FileIssueCounts>();
	if (!report) {
		return map;
	}
	for (const f of report.findings) {
		if (isLowSignalSuggestion(f)) {
			continue;
		}
		const key = normalizeChangedPath(f.path);
		const cur = map.get(key) ?? { blockers: 0, warnings: 0, suggestions: 0 };
		if (f.severity === 'blocker') {
			cur.blockers++;
		} else if (f.severity === 'warning') {
			cur.warnings++;
		} else {
			cur.suggestions++;
		}
		map.set(key, cur);
	}
	return map;
}

const IssuePill = ({ blockers, warnings }: { blockers: number; warnings: number }) => {
	if (blockers === 0 && warnings === 0) {
		return null;
	}
	return (
		<span
			className={`cf-issue-pill${blockers > 0 ? ' has-blocker' : ' has-warning'}`}
			title="Open code review issues"
		>
			{blockers > 0 ? `${blockers}B` : ''}
			{blockers > 0 && warnings > 0 ? ' · ' : ''}
			{warnings > 0 ? `${warnings}W` : ''}
		</span>
	);
};

// A file row. The whole row opens the full diff in the editor (ADO's diff API returns changed line
// numbers, not text, so there is nothing to preview inline - the native diff editor fetches both blobs
// and renders the real content).
const FileRow = ({
	entry,
	showFullPath,
	depth = 0,
}: {
	entry: EnrichedChangedFile;
	showFullPath: boolean;
	depth?: number;
}) => {
	const { openFileDiff } = useContext(PullRequestContext);
	const { file, walkthrough, issues, fileName } = entry;
	const renamed = file.status === 'R' && file.previousFileName && file.previousFileName !== file.fileName;
	let displayLabel = fileName;
	if (showFullPath) {
		displayLabel = renamed ? `${file.previousFileName} -> ${file.fileName}` : file.fileName;
	}
	const indentStyle = depth > 0 ? { paddingLeft: `${12 + depth * 16}px` } : undefined;
	return (
		<button
			className={`changed-file-row${walkthrough ? ' enriched' : ''}`}
			style={indentStyle}
			onClick={() => openFileDiff(file.fileName)}
			title={file.fileName}
		>
			<div className="changed-file-top">
				<span className={`file-status status-${file.status}`} title={STATUS_LABEL[file.status]}>
					{file.status}
				</span>
				<span className="file-name">{displayLabel}</span>
				{walkthrough && (
					<span
						className={`cf-crit-pill rc-crit-${walkthrough.criticality}`}
						title={walkthrough.criticality_reason ?? walkthrough.criticality}
					>
						{walkthrough.criticality.toUpperCase()}
					</span>
				)}
				{issues && <IssuePill blockers={issues.blockers} warnings={issues.warnings} />}
				<span className="file-stats">
					{file.additions > 0 ? <span className="additions">+{file.additions}</span> : null}
					{file.deletions > 0 ? <span className="deletions">-{file.deletions}</span> : null}
				</span>
			</div>
			{walkthrough && (
				<div className="changed-file-desc">
					<span>
						<NavigableText text={walkthrough.description} contextPath={entry.normalizedPath} />
					</span>
					{walkthrough.carried_from_round !== undefined && (
						<span className="rc-carried-tag">Carried R{walkthrough.carried_from_round}</span>
					)}
					{walkthrough.details && walkthrough.details.length > 0 && (
						<ul className="changed-file-details">
							{walkthrough.details.map((item, idx) => (
								<li key={idx}>
									<NavigableText text={item} contextPath={entry.normalizedPath} />
								</li>
							))}
						</ul>
					)}
				</div>
			)}
		</button>
	);
};

const FolderNode = ({
	node,
	depth,
	autoCollapseLow,
}: {
	node: ChangedFilesTreeNode;
	depth: number;
	autoCollapseLow: boolean;
}) => {
	const defaultOpen = !(autoCollapseLow && node.maxCriticality === 'low' && node.blockers === 0 && node.warnings === 0);
	const [open, setOpen] = useState(defaultOpen);
	const indentStyle = depth > 0 ? { paddingLeft: `${12 + depth * 16}px` } : undefined;

	return (
		<div className="cf-folder-block">
			<button
				type="button"
				className="cf-folder-row"
				style={indentStyle}
				aria-expanded={open}
				onClick={() => setOpen(prev => !prev)}
			>
				<span className="cf-folder-chevron">{open ? '▾' : '▸'}</span>
				<span className="cf-folder-name">{node.label}</span>
				<span className="cf-folder-count">
					{node.fileCount} {node.fileCount === 1 ? 'file' : 'files'}
				</span>
				{node.maxCriticality && (
					<span className={`cf-crit-pill rc-crit-${node.maxCriticality}`}>
						{node.maxCriticality.toUpperCase()}
					</span>
				)}
				<IssuePill blockers={node.blockers} warnings={node.warnings} />
				<span className="file-stats">
					{node.additions > 0 ? <span className="additions">+{node.additions}</span> : null}
					{node.deletions > 0 ? <span className="deletions">-{node.deletions}</span> : null}
				</span>
			</button>
			{open && (
				<div className="cf-folder-children">
					{node.files.map(entry => (
						<FileRow key={entry.file.fileName} entry={entry} showFullPath={false} depth={depth + 1} />
					))}
					{node.children.map(child => (
						<FolderNode
							key={child.pathKey}
							node={child}
							depth={depth + 1}
							autoCollapseLow={autoCollapseLow}
						/>
					))}
				</div>
			)}
		</div>
	);
};

function collectGroupEntries(
	paths: readonly string[],
	entryByNormPath: Map<string, EnrichedChangedFile>,
	filterMode: FilterMode,
	searchQuery: string,
): { matchedEntries: EnrichedChangedFile[]; unmappedPaths: string[] } {
	const matchedEntries: EnrichedChangedFile[] = [];
	const unmappedPaths: string[] = [];
	const seen = new Set<string>();
	for (const p of paths) {
		const norm = normalizeChangedPath(p);
		if (seen.has(norm)) {
			continue;
		}
		seen.add(norm);
		const enriched = entryByNormPath.get(norm);
		if (enriched) {
			if (matchesFilter(enriched, filterMode, searchQuery)) {
				matchedEntries.push(enriched);
			}
		} else if (!searchQuery || norm.toLowerCase().includes(searchQuery)) {
			unmappedPaths.push(p);
		}
	}
	return { matchedEntries, unmappedPaths };
}

function computeGroupStats(
	group: WalkthroughGroup,
	fileByNormPath: Map<string, FileChangeSummary>,
): { adds: number; dels: number } {
	if (group.additions !== undefined || group.deletions !== undefined) {
		return { adds: group.additions ?? 0, dels: group.deletions ?? 0 };
	}
	let adds = 0;
	let dels = 0;
	for (const p of group.paths) {
		const f = fileByNormPath.get(normalizeChangedPath(p));
		if (f) {
			adds += f.additions;
			dels += f.deletions;
		}
	}
	return { adds, dels };
}

const MechanicalGroupCard = ({
	group,
	fileByNormPath,
	entryByNormPath,
	viewMode,
	sortBy,
	filterMode,
	searchQuery,
	hasWalkthrough,
	autoCollapseLow,
}: {
	group: WalkthroughGroup;
	fileByNormPath: Map<string, FileChangeSummary>;
	entryByNormPath: Map<string, EnrichedChangedFile>;
	viewMode: 'tree' | 'list';
	sortBy: 'criticality' | 'path';
	filterMode: FilterMode;
	searchQuery: string;
	hasWalkthrough: boolean;
	autoCollapseLow: boolean;
}) => {
	const { openFileDiff } = useContext(PullRequestContext);
	const { matchedEntries, unmappedPaths } = collectGroupEntries(group.paths, entryByNormPath, filterMode, searchQuery);
	const isFiltered = filterMode !== 'all' || Boolean(searchQuery);
	if (isFiltered && matchedEntries.length === 0 && unmappedPaths.length === 0) {
		return null;
	}

	const { adds, dels } = computeGroupStats(group, fileByNormPath);
	const groupTree = buildChangedFilesTree(matchedEntries, sortBy);
	const orderedGroupEntries = sortEntriesForList(matchedEntries, hasWalkthrough, sortBy);
	const visibleCount = matchedEntries.length + unmappedPaths.length;

	return (
		<details className="cf-group-card">
			<summary className="cf-group-summary">
				<span className="cf-group-title">{group.title}</span>
				<span className="cf-group-kind">{group.kind}</span>
				<span className="cf-folder-count">
					{visibleCount} {visibleCount === 1 ? 'file' : 'files'}
				</span>
				<span className={`cf-crit-pill rc-crit-${group.criticality}`}>{group.criticality.toUpperCase()}</span>
				<span className="file-stats">
					{adds > 0 ? <span className="additions">+{adds}</span> : null}
					{dels > 0 ? <span className="deletions">-{dels}</span> : null}
				</span>
			</summary>
			<div className="cf-group-body">
				{group.description && (
					<p className="cf-walkthrough-summary">
						<NavigableText text={group.description} />
					</p>
				)}
				{group.command && (
					<div className="rc-subnote">
						Command: <code>{group.command}</code>
					</div>
				)}
				<div className="cf-group-files">
					{matchedEntries.length > 0 && (
						<FilesListContent
							viewMode={viewMode}
							visibleEntries={matchedEntries}
							orderedListEntries={orderedGroupEntries}
							tree={groupTree}
							groupsCount={1}
							autoCollapseLow={autoCollapseLow}
						/>
					)}
					{unmappedPaths.map(p => (
						<button
							key={p}
							type="button"
							className="rc-link-btn cf-group-file-btn"
							onClick={() => openFileDiff(p)}
						>
							<code>{p}</code>
						</button>
					))}
				</div>
			</div>
		</details>
	);
};

type FilterMode = 'all' | 'high' | 'issues';

function matchesFilter(entry: EnrichedChangedFile, filterMode: FilterMode, query: string): boolean {
	if (query && !entry.normalizedPath.toLowerCase().includes(query)) {
		return false;
	}
	if (filterMode === 'high') {
		const c = entry.walkthrough?.criticality;
		return c === 'critical' || c === 'high';
	}
	if (filterMode === 'issues') {
		return Boolean(entry.issues && (entry.issues.blockers > 0 || entry.issues.warnings > 0));
	}
	return true;
}

function buildEnrichedEntries(
	files: readonly FileChangeSummary[],
	latestReview?: CodeReviewReport,
): {
	allEntries: EnrichedChangedFile[];
	fileByNormPath: Map<string, FileChangeSummary>;
	entryByNormPath: Map<string, EnrichedChangedFile>;
	groupedPaths: Set<string>;
} {
	const walkthroughByPath = new Map<string, WalkthroughFile>();
	const walkthroughFiles = latestReview?.walkthrough?.files ?? [];
	for (const wf of walkthroughFiles) {
		walkthroughByPath.set(normalizeChangedPath(wf.path), wf);
	}
	const findingsByPath = buildFileFindingCounts(latestReview);
	const fileByNormPath = new Map<string, FileChangeSummary>();
	const entryByNormPath = new Map<string, EnrichedChangedFile>();
	const groupedPaths = new Set<string>();
	const groups = latestReview?.walkthrough?.groups ?? [];
	for (const grp of groups) {
		for (const p of grp.paths) {
			groupedPaths.add(normalizeChangedPath(p));
		}
	}
	const allEntries: EnrichedChangedFile[] = files.map(file => {
		const effectivePath = file.fileName || file.previousFileName || '';
		const resolvedFile = effectivePath === file.fileName ? file : { ...file, fileName: effectivePath };
		const norm = normalizeChangedPath(effectivePath);
		fileByNormPath.set(norm, resolvedFile);
		const segments = norm.split('/');
		const entry: EnrichedChangedFile = {
			file: resolvedFile,
			normalizedPath: norm,
			fileName: segments.at(-1) ?? norm,
			walkthrough: walkthroughByPath.get(norm),
			issues: findingsByPath.get(norm),
		};
		entryByNormPath.set(norm, entry);
		return entry;
	});
	return { allEntries, fileByNormPath, entryByNormPath, groupedPaths };
}

function sortEntriesForList(
	entries: readonly EnrichedChangedFile[],
	hasWalkthrough: boolean,
	sortBy: 'criticality' | 'path',
): EnrichedChangedFile[] {
	if (hasWalkthrough && sortBy === 'criticality') {
		return entries.toSorted((a, b) => {
			const ra = a.walkthrough ? (CRITICALITY_ORDER[a.walkthrough.criticality] ?? 99) : 99;
			const rb = b.walkthrough ? (CRITICALITY_ORDER[b.walkthrough.criticality] ?? 99) : 99;
			return ra !== rb ? ra - rb : a.normalizedPath.localeCompare(b.normalizedPath);
		});
	}
	return entries.toSorted((a, b) => a.normalizedPath.localeCompare(b.normalizedPath));
}

const FilesListContent = ({
	viewMode,
	visibleEntries,
	orderedListEntries,
	tree,
	groupsCount,
	autoCollapseLow,
}: {
	viewMode: 'tree' | 'list';
	visibleEntries: EnrichedChangedFile[];
	orderedListEntries: EnrichedChangedFile[];
	tree: { rootFiles: EnrichedChangedFile[]; folders: ChangedFilesTreeNode[] };
	groupsCount: number;
	autoCollapseLow: boolean;
}) => {
	if (groupsCount === 0 && visibleEntries.length === 0) {
		return <div className="changed-files-empty">No files match the current filter.</div>;
	}
	if (viewMode === 'list') {
		return (
			<>
				{orderedListEntries.map(entry => (
					<FileRow key={entry.file.fileName} entry={entry} showFullPath={true} depth={0} />
				))}
			</>
		);
	}
	return (
		<>
			{tree.rootFiles.map(entry => (
				<FileRow key={entry.file.fileName} entry={entry} showFullPath={false} depth={0} />
			))}
			{tree.folders.map(folder => (
				<FolderNode key={folder.pathKey} node={folder} depth={0} autoCollapseLow={autoCollapseLow} />
			))}
		</>
	);
};

export const ChangedFiles = ({
	files,
	latestReview,
}: {
	files?: FileChangeSummary[];
	latestReview?: CodeReviewReport;
}) => {
	const { openAllDiffs } = useContext(PullRequestContext);
	const walkthrough = latestReview?.walkthrough;
	const reviewerGuide = latestReview?.reviewer_guide;
	const groups = walkthrough?.groups ?? [];
	const hasWalkthrough = Boolean(walkthrough && (groups.length > 0 || walkthrough.files.length > 0));
	const [viewMode, setViewMode] = useState<'tree' | 'list'>('tree');
	const [sortBy, setSortBy] = useState<'criticality' | 'path'>(hasWalkthrough ? 'criticality' : 'path');
	const [filterMode, setFilterMode] = useState<FilterMode>('all');
	const [searchQuery, setSearchQuery] = useState('');

	if (!files || files.length === 0) {
		return <div className="changed-files-empty">No file changes to show.</div>;
	}

	const { allEntries, fileByNormPath, entryByNormPath, groupedPaths } = buildEnrichedEntries(files, latestReview);
	const normalizedQuery = searchQuery.trim().toLowerCase();
	const visibleEntries = allEntries.filter(
		entry => !groupedPaths.has(entry.normalizedPath) && matchesFilter(entry, filterMode, normalizedQuery),
	);
	const orderedListEntries = sortEntriesForList(visibleEntries, hasWalkthrough, sortBy);
	const tree = buildChangedFilesTree(visibleEntries, sortBy);
	const totalAdditions = files.reduce((sum, file) => sum + file.additions, 0);
	const totalDeletions = files.reduce((sum, file) => sum + file.deletions, 0);
	const autoCollapseLow = files.length > AUTO_COLLAPSE_THRESHOLD;

	return (
		<div id="changed-files">
			<div className="changed-files-summary">
				<span>
					{files.length} {files.length === 1 ? 'file' : 'files'} changed
				</span>
				<span className="changed-files-actions">
					<span className="cf-sort-group" role="group" aria-label="View layout">
						<button
							type="button"
							className={`cf-sort-btn${viewMode === 'tree' ? ' active' : ''}`}
							onClick={() => setViewMode('tree')}
						>
							Tree
						</button>
						<button
							type="button"
							className={`cf-sort-btn${viewMode === 'list' ? ' active' : ''}`}
							onClick={() => setViewMode('list')}
						>
							List
						</button>
					</span>
					{hasWalkthrough && (
						<span className="cf-sort-group" role="group" aria-label="Sort changed files">
							<button
								type="button"
								className={`cf-sort-btn${sortBy === 'criticality' ? ' active' : ''}`}
								onClick={() => setSortBy('criticality')}
							>
								Criticality
							</button>
							<button
								type="button"
								className={`cf-sort-btn${sortBy === 'path' ? ' active' : ''}`}
								onClick={() => setSortBy('path')}
							>
								Path
							</button>
						</span>
					)}
					<span className="file-stats">
						<span className="additions">+{totalAdditions}</span>
						<span className="deletions">-{totalDeletions}</span>
					</span>
					<button
						className="secondary"
						onClick={() => openAllDiffs()}
						title="Open every changed file in one scrollable diff editor"
					>
						Open all changes
					</button>
				</span>
			</div>

			{walkthrough && (
				<details className="cf-walkthrough-banner" open>
					<summary>What changed in this PR</summary>
					<p className="cf-walkthrough-summary">
						<NavigableText text={walkthrough.summary} />
					</p>
					{walkthrough.highlights && walkthrough.highlights.length > 0 && (
						<ul className="cf-walkthrough-highlights">
							{walkthrough.highlights.map((h, i) => (
								<li key={i}>
									<NavigableText text={h} />
								</li>
							))}
						</ul>
					)}
					{reviewerGuide && (
						<div className="cf-reviewer-guide">
							<strong>
								Reviewer guide
								{reviewerGuide.verified_against_diff ? ' (verified against diff)' : ''}
							</strong>
							{reviewerGuide.focus_areas && reviewerGuide.focus_areas.length > 0 && (
								<div>Focus: {reviewerGuide.focus_areas.join(' · ')}</div>
							)}
							{reviewerGuide.mechanical_notes && <div>Mechanical: {reviewerGuide.mechanical_notes}</div>}
							{reviewerGuide.tradeoffs && <div>Tradeoffs: {reviewerGuide.tradeoffs}</div>}
						</div>
					)}
				</details>
			)}

			{(files.length > 5 || hasWalkthrough) && (
				<div className="cf-filter-bar">
					<input
						type="search"
						className="cf-filter-input"
						placeholder="Filter files by path..."
						value={searchQuery}
						onChange={e => setSearchQuery(e.target.value)}
					/>
					{hasWalkthrough && (
						<span className="cf-sort-group" role="group" aria-label="Filter files">
							<button
								type="button"
								className={`cf-sort-btn${filterMode === 'all' ? ' active' : ''}`}
								onClick={() => setFilterMode('all')}
							>
								All
							</button>
							<button
								type="button"
								className={`cf-sort-btn${filterMode === 'high' ? ' active' : ''}`}
								onClick={() => setFilterMode('high')}
							>
								Critical / High
							</button>
							<button
								type="button"
								className={`cf-sort-btn${filterMode === 'issues' ? ' active' : ''}`}
								onClick={() => setFilterMode('issues')}
							>
								With issues
							</button>
						</span>
					)}
				</div>
			)}

			{groups.length > 0 && (
				<div className="cf-groups-list">
					{groups.map((grp, idx) => (
						<MechanicalGroupCard
							key={`${grp.title}:${idx}`}
							group={grp}
							fileByNormPath={fileByNormPath}
							entryByNormPath={entryByNormPath}
							viewMode={viewMode}
							sortBy={sortBy}
							filterMode={filterMode}
							searchQuery={normalizedQuery}
							hasWalkthrough={hasWalkthrough}
							autoCollapseLow={autoCollapseLow}
						/>
					))}
				</div>
			)}

			<div className="changed-files-list">
				<FilesListContent
					viewMode={viewMode}
					visibleEntries={visibleEntries}
					orderedListEntries={orderedListEntries}
					tree={tree}
					groupsCount={groups.length}
					autoCollapseLow={autoCollapseLow}
				/>
			</div>
		</div>
	);
};
