/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { PullRequestStatus } from 'azure-devops-node-api/interfaces/GitInterfaces';
import * as React from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ClosedState, DashboardCategory, DashboardEntry } from './app';
import { MultiSelectDropdown, MultiSelectOption } from './multiSelect';
import {
	matchesPrQuery,
	PrQueryCandidate,
	PrQueryFilter,
	PrSortBy,
	PrSortDirection,
	PrVoteFilter,
	queryNeedsWorkItems,
	sortPrCandidates,
} from '../../src/common/prQuery';
import { resolvePrAvatarBadge } from '../../src/common/statusMeta';
import { getStatus } from '../components/header';
import { copyIcon } from '../components/icon';
import { REVIEW_STATE_ICON, VOTE_STATE_TEXT } from '../components/reviewer';
import { PrAvatarBadge } from '../components/statusIcons';
import { Timestamp } from '../components/timestamp';
import { AuthorLink, Avatar } from '../components/user';

type Tab = 'open' | 'closed';

const VOTE_OPTIONS: MultiSelectOption[] = [
	{ value: 'approved', label: 'Approved' },
	{ value: 'needsReview', label: 'Needs review' },
	{ value: 'waiting', label: 'Waiting for author' },
	{ value: 'rejected', label: 'Rejected' },
];

const PRIORITY_OPTIONS: MultiSelectOption[] = [
	{ value: '1', label: 'P1' },
	{ value: '2', label: 'P2' },
	{ value: '3', label: 'P3' },
	{ value: '4', label: 'P4' },
];

function toCandidate(entry: DashboardEntry): PrQueryCandidate {
	const createdAtMs = entry.createdAt ? new Date(entry.createdAt).getTime() : 0;
	const activityAtMs = entry.activityAt ? new Date(entry.activityAt).getTime() : createdAtMs;
	return {
		repoLabel: entry.repoLabel,
		number: entry.number,
		title: entry.title,
		authorName: entry.author.name,
		sourceBranch: entry.sourceBranch,
		targetBranch: entry.targetBranch,
		isDraft: entry.isDraft,
		tags: entry.tags ?? [],
		reviewerNames: entry.reviewers.map(r => r.name).filter((n): n is string => Boolean(n)),
		votes: entry.reviewers.map(r => r.vote),
		blocker: entry.blocker,
		createdAtMs: Number.isNaN(createdAtMs) ? 0 : createdAtMs,
		activityAtMs: Number.isNaN(activityAtMs) ? 0 : activityAtMs,
		workItems: entry.workItems,
	};
}

function filterAndSortEntries(
	entries: DashboardEntry[],
	filter: PrQueryFilter,
	field: PrSortBy,
	direction: PrSortDirection,
): DashboardEntry[] {
	const filtered = entries.filter(entry => matchesPrQuery(toCandidate(entry), filter));
	return sortPrCandidates(filtered, toCandidate, field, direction);
}

type OverviewTab = 'conversation' | 'review' | 'files';

interface DashboardProps {
	categories: DashboardCategory[];
	closed: ClosedState | undefined;
	queries: PrQueryFilter[];
	workItemsLoading: boolean;
	onRefresh: () => void;
	onEnrichWorkItems: () => void;
	onLoadMore: (type: number) => void;
	onLoadMoreClosed: () => void;
	onOpenPullRequest: (key: string, tab?: OverviewTab) => void;
	onCopyLink: (key: string) => void;
}

function entryNeedsAttention(entry: DashboardEntry): boolean {
	if (entry.blocker) {
		return true;
	}
	const diag = entry.diagnostics;
	if (!diag) {
		return false;
	}
	return (
		diag.readiness === 'fail' ||
		diag.unresolvedComments > 0 ||
		diag.newPush ||
		diag.newComments > 0 ||
		diag.review?.verdict === 'blockers' ||
		diag.review?.verdict === 'warnings'
	);
}

function buildUnifiedActiveCategory(
	categories: readonly DashboardCategory[],
	scopeType: number | 'all',
	needsAttentionOnly: boolean,
): DashboardCategory {
	const sourceCategories = scopeType === 'all' ? categories : categories.filter(c => c.type === scopeType);
	const deduped = new Map<string, DashboardEntry>();
	for (const c of sourceCategories) {
		for (const e of c.entries) {
			if (!deduped.has(e.key)) {
				deduped.set(e.key, e);
			}
		}
	}
	const unifiedEntries = [...deduped.values()].filter(e => !needsAttentionOnly || entryNeedsAttention(e));
	const loadMoreCategory = sourceCategories.find(c => c.hasMore);
	const unifiedLabel =
		scopeType === 'all' ? 'Active Pull Requests' : sourceCategories[0]?.label ?? 'Active Pull Requests';
	return {
		type: loadMoreCategory?.type ?? sourceCategories[0]?.type ?? 0,
		label: unifiedLabel,
		entries: unifiedEntries,
		hasMore: Boolean(loadMoreCategory),
	};
}

function ScopeFilterBar({
	categories,
	scopeType,
	onSelectScope,
}: Readonly<{
	categories: readonly DashboardCategory[];
	scopeType: number | 'all';
	onSelectScope: (next: number | 'all') => void;
}>) {
	return (
		<span className="dashboard-scope-group" role="group" aria-label="PR scope">
			<button
				type="button"
				className={`dashboard-attention-chip${scopeType === 'all' ? ' active' : ''}`}
				aria-pressed={scopeType === 'all'}
				onClick={() => onSelectScope('all')}
			>
				All active
			</button>
			{categories
				.filter(c => c.label !== 'All Active')
				.map(c => (
					<button
						key={c.type}
						type="button"
						className={`dashboard-attention-chip${scopeType === c.type ? ' active' : ''}`}
						aria-pressed={scopeType === c.type}
						onClick={() => onSelectScope(scopeType === c.type ? 'all' : c.type)}
					>
						{c.label} ({c.entries.length})
					</button>
				))}
		</span>
	);
}

// TODO(pr-importance): Add importance/severity sort & filter support here once PR-level importance
// metadata tags are defined on PrDiagnostics.importance.

export function Dashboard({
	categories,
	closed,
	queries,
	workItemsLoading,
	onRefresh,
	onEnrichWorkItems,
	onLoadMore,
	onLoadMoreClosed,
	onOpenPullRequest,
	onCopyLink,
}: Readonly<DashboardProps>) {
	const [sortField, setSortField] = useState<PrSortBy>('activity');
	const [sortDirection, setSortDirection] = useState<PrSortDirection>('desc');
	const [tab, setTab] = useState<Tab>('open');
	const [search, setSearch] = useState('');
	const [repoFilter, setRepoFilter] = useState<string[]>([]);
	const [authorFilter, setAuthorFilter] = useState<string[]>([]);
	const [tagFilter, setTagFilter] = useState<string[]>([]);
	const [voteFilter, setVoteFilter] = useState<string[]>([]);
	const [draftFilter, setDraftFilter] = useState<'all' | 'ready' | 'draft'>('all');
	const [scopeType, setScopeType] = useState<number | 'all'>('all');
	const [needsAttentionOnly, setNeedsAttentionOnly] = useState(false);
	const [wiTypeFilter, setWiTypeFilter] = useState<string[]>([]);
	const [wiPriorityFilter, setWiPriorityFilter] = useState<string[]>([]);
	const [wiTagFilter, setWiTagFilter] = useState<string[]>([]);
	const [activePreset, setActivePreset] = useState<string | undefined>(undefined);

	// Completed & Abandoned PRs load only once that tab is actually visited.
	useEffect(() => {
		if (tab === 'closed' && closed === undefined) {
			onLoadMoreClosed();
		}
	}, [tab, closed, onLoadMoreClosed]);

	const allEntries = useMemo(() => {
		const list: DashboardEntry[] = [];
		for (const cat of categories) {
			list.push(...cat.entries);
		}
		if (closed) {
			list.push(...closed.entries);
		}
		return list;
	}, [categories, closed]);

	const hasWorkItemsLoaded = useMemo(() => allEntries.some(e => e.workItems !== undefined), [allEntries]);

	const facets = useMemo(() => {
		const repoLabels = new Map<string, string>();
		const authors = new Set<string>();
		const tags = new Set<string>();
		const wiTypes = new Set<string>();
		const wiTags = new Set<string>();
		for (const e of allEntries) {
			if (e.repoLabel) {
				repoLabels.set(e.repoLabel, e.repoDisplay?.label ?? e.repoLabel);
			}
			if (e.author.name) {
				authors.add(e.author.name);
			}
			const entryTags = e.tags ?? [];
			for (const t of entryTags) {
				tags.add(t);
			}
			const entryWorkItems = e.workItems ?? [];
			for (const wi of entryWorkItems) {
				wiTypes.add(wi.type);
				for (const wt of wi.tags) {
					wiTags.add(wt);
				}
			}
		}
		return {
			repos: [...repoLabels]
				.map(([value, label]) => ({ value, label }))
				.toSorted((a, b) => a.label.localeCompare(b.label)),
			authors: [...authors]
				.toSorted((a, b) => a.localeCompare(b))
				.map(a => ({ value: a, label: a })),
			tags: [...tags]
				.toSorted((a, b) => a.localeCompare(b))
				.map(t => ({ value: t, label: t })),
			wiTypes: [...wiTypes]
				.toSorted((a, b) => a.localeCompare(b))
				.map(t => ({ value: t, label: t })),
			wiTags: [...wiTags]
				.toSorted((a, b) => a.localeCompare(b))
				.map(t => ({ value: t, label: t })),
		};
	}, [allEntries]);

	const activeFilter: PrQueryFilter = useMemo(() => {
		let isDraft: boolean | undefined;
		if (draftFilter === 'draft') {
			isDraft = true;
		} else if (draftFilter === 'ready') {
			isDraft = false;
		}
		const priorities = wiPriorityFilter.map(Number).filter(n => Number.isSafeInteger(n) && n > 0);
		return {
			search: search || undefined,
			repos: repoFilter.length > 0 ? repoFilter : undefined,
			authors: authorFilter.length > 0 ? authorFilter : undefined,
			tags: tagFilter.length > 0 ? tagFilter : undefined,
			votes: voteFilter.length > 0 ? (voteFilter as PrVoteFilter[]) : undefined,
			isDraft,
			workItemTypes: wiTypeFilter.length > 0 ? wiTypeFilter : undefined,
			workItemPriorities: priorities.length > 0 ? priorities : undefined,
			workItemTags: wiTagFilter.length > 0 ? wiTagFilter : undefined,
		};
	}, [search, repoFilter, authorFilter, tagFilter, voteFilter, draftFilter, wiTypeFilter, wiPriorityFilter, wiTagFilter]);

	const hasActiveFilters = Boolean(
		search ||
			draftFilter !== 'all' ||
			repoFilter.length > 0 ||
			authorFilter.length > 0 ||
			tagFilter.length > 0 ||
			voteFilter.length > 0 ||
			wiTypeFilter.length > 0 ||
			wiPriorityFilter.length > 0 ||
			wiTagFilter.length > 0,
	);

	const clearFilters = () => {
		setSearch('');
		setRepoFilter([]);
		setAuthorFilter([]);
		setTagFilter([]);
		setVoteFilter([]);
		setDraftFilter('all');
		setWiTypeFilter([]);
		setWiPriorityFilter([]);
		setWiTagFilter([]);
		setActivePreset(undefined);
	};

	const applyPreset = (preset: PrQueryFilter) => {
		setSearch(preset.search ?? '');
		setRepoFilter(preset.repos ?? []);
		setAuthorFilter(preset.authors ?? []);
		setTagFilter(preset.tags ?? []);
		if (preset.votes && preset.votes.length > 0) {
			setVoteFilter(preset.votes.filter(v => v !== 'any'));
		} else if (preset.vote && preset.vote !== 'any') {
			setVoteFilter([preset.vote]);
		} else {
			setVoteFilter([]);
		}
		if (preset.isDraft === true) {
			setDraftFilter('draft');
		} else if (preset.isDraft === false) {
			setDraftFilter('ready');
		} else {
			setDraftFilter('all');
		}
		setWiTypeFilter(preset.workItemTypes ?? []);
		setWiPriorityFilter((preset.workItemPriorities ?? []).map(String));
		setWiTagFilter(preset.workItemTags ?? []);
		if (preset.sortBy) {
			setSortField(preset.sortBy);
		}
		if (preset.sortDirection) {
			setSortDirection(preset.sortDirection);
		}
		setActivePreset(preset.label);
		if (!hasWorkItemsLoaded && queryNeedsWorkItems(preset)) {
			onEnrichWorkItems();
		}
	};

	const handleSortFieldChange = (next: PrSortBy) => {
		setSortField(next);
		if (next === 'priority' && !hasWorkItemsLoaded) {
			onEnrichWorkItems();
		}
	};

	const total = categories.reduce((sum, category) => sum + category.entries.length, 0);
	return (
		<div id="dashboard">
			<div className="dashboard-header">
				<h1>Pull Request Dashboard</h1>
				<div className="dashboard-header-actions">
					<label className="dashboard-sort-label">
						Sort by
						<select value={sortField} onChange={e => handleSortFieldChange(e.target.value as PrSortBy)}>
							<option value="activity">Recent activity</option>
							<option value="created">Created date</option>
							<option value="title">Title</option>
							<option value="priority">Work item priority</option>
						</select>
					</label>
					<button
						className="secondary"
						onClick={() => setSortDirection(d => (d === 'desc' ? 'asc' : 'desc'))}
						title="Toggle sort direction"
					>
						{sortDirection === 'desc' ? '↓ Desc' : '↑ Asc'}
					</button>
					<button className="secondary" onClick={onRefresh}>
						Refresh
					</button>
				</div>
			</div>
			{queries.length > 0 ? (
				<div className="dashboard-presets">
					<span className="dashboard-presets-label">Saved queries:</span>
					{queries.map((preset, i) => (
						<button
							key={preset.label ?? String(i)}
							className={`dashboard-preset-chip${activePreset === preset.label ? ' active' : ''}`}
							onClick={() => applyPreset(preset)}
						>
							{preset.label}
						</button>
					))}
				</div>
			) : null}
			<div className="dashboard-filters">
				<input
					type="search"
					className="dashboard-search"
					placeholder="Filter by title, #id, repo, author, branch, tag..."
					value={search}
					onChange={e => {
						setSearch(e.target.value);
						setActivePreset(undefined);
					}}
				/>
				<MultiSelectDropdown
					label="Repos"
					options={facets.repos}
					selected={repoFilter}
					onChange={next => {
						setRepoFilter(next);
						setActivePreset(undefined);
					}}
				/>
				<MultiSelectDropdown
					label="Authors"
					options={facets.authors}
					selected={authorFilter}
					onChange={next => {
						setAuthorFilter(next);
						setActivePreset(undefined);
					}}
				/>
				{facets.tags.length > 0 ? (
					<MultiSelectDropdown
						label="PR Tags"
						options={facets.tags}
						selected={tagFilter}
						onChange={next => {
							setTagFilter(next);
							setActivePreset(undefined);
						}}
					/>
				) : null}
				<MultiSelectDropdown
					label="Votes"
					options={VOTE_OPTIONS}
					selected={voteFilter}
					onChange={next => {
						setVoteFilter(next);
						setActivePreset(undefined);
					}}
				/>
				<select
					aria-label="Filter by draft status"
					value={draftFilter}
					onChange={e => {
						setDraftFilter(e.target.value as 'all' | 'ready' | 'draft');
						setActivePreset(undefined);
					}}
				>
					<option value="all">Draft + Ready</option>
					<option value="ready">Ready only</option>
					<option value="draft">Drafts only</option>
				</select>
				<ScopeFilterBar categories={categories} scopeType={scopeType} onSelectScope={setScopeType} />
				<button
					type="button"
					className={`dashboard-attention-chip${needsAttentionOnly ? ' active' : ''}`}
					aria-pressed={needsAttentionOnly}
					title="Show only PRs with failed checks, blockers, review warnings, unresolved comments, or new activity"
					onClick={() => {
						setNeedsAttentionOnly(prev => !prev);
						setActivePreset(undefined);
					}}
				>
					Needs attention
				</button>
				{hasWorkItemsLoaded ? (
					<>
						<MultiSelectDropdown
							label="WI Types"
							options={facets.wiTypes}
							selected={wiTypeFilter}
							onChange={next => {
								setWiTypeFilter(next);
								setActivePreset(undefined);
							}}
						/>
						<MultiSelectDropdown
							label="Priority"
							options={PRIORITY_OPTIONS}
							selected={wiPriorityFilter}
							onChange={next => {
								setWiPriorityFilter(next);
								setActivePreset(undefined);
							}}
						/>
						{facets.wiTags.length > 0 ? (
							<MultiSelectDropdown
								label="WI Tags"
								options={facets.wiTags}
								selected={wiTagFilter}
								onChange={next => {
									setWiTagFilter(next);
									setActivePreset(undefined);
								}}
							/>
						) : null}
					</>
				) : (
					<button
						className="secondary"
						disabled={workItemsLoading}
						onClick={onEnrichWorkItems}
						title="Lazily fetch linked Azure Boards work items (type, priority, tags) for filtering and sorting"
					>
						{workItemsLoading ? 'Loading Work Items…' : 'Load Work Items'}
					</button>
				)}
				{hasActiveFilters ? (
					<button className="link-button" onClick={clearFilters}>
						Clear filters
					</button>
				) : null}
			</div>
			<div className="pr-tabs" role="tablist" aria-label="Dashboard views">
				<button
					role="tab"
					aria-selected={tab === 'open'}
					className={`pr-tab${tab === 'open' ? ' selected' : ''}`}
					onClick={() => setTab('open')}
				>
					Active
				</button>
				<button
					role="tab"
					aria-selected={tab === 'closed'}
					className={`pr-tab${tab === 'closed' ? ' selected' : ''}`}
					onClick={() => setTab('closed')}
				>
					Completed &amp; Abandoned
				</button>
			</div>
			{/* Unified, deduplicated Active PR list (no duplicated Waiting/Created/All sections). */}
			<div className={tab === 'open' ? '' : 'hidden'}>
				{total === 0 ? (
					<div className="dashboard-empty">No pull requests found across the repos in this workspace.</div>
				) : (
					<CategorySection
						key={String(scopeType)}
						category={buildUnifiedActiveCategory(categories, scopeType, needsAttentionOnly)}
						filter={activeFilter}
						sortField={sortField}
						sortDirection={sortDirection}
						onLoadMore={onLoadMore}
						onOpenPullRequest={onOpenPullRequest}
						onCopyLink={onCopyLink}
					/>
				)}
			</div>
			<div className={tab === 'closed' ? '' : 'hidden'}>
				<ClosedSection
					closed={closed}
					filter={activeFilter}
					sortField={sortField}
					sortDirection={sortDirection}
					onLoadMoreClosed={onLoadMoreClosed}
					onOpenPullRequest={onOpenPullRequest}
					onCopyLink={onCopyLink}
				/>
			</div>
		</div>
	);
}

function CategorySection({
	category,
	filter,
	sortField,
	sortDirection,
	onLoadMore,
	onOpenPullRequest,
	onCopyLink,
}: Readonly<{
	category: DashboardCategory;
	filter: PrQueryFilter;
	sortField: PrSortBy;
	sortDirection: PrSortDirection;
	onLoadMore: (type: number) => void;
	onOpenPullRequest: (key: string, tab?: OverviewTab) => void;
	onCopyLink: (key: string) => void;
}>) {
	const [page, setPage] = useState(1);
	const [pageSize, setPageSize] = useState(25);

	const entries = useMemo(
		() => filterAndSortEntries(category.entries, filter, sortField, sortDirection),
		[category.entries, filter, sortField, sortDirection],
	);

	const totalPages = pageSize === 0 ? 1 : Math.max(1, Math.ceil(entries.length / pageSize));
	const safePage = Math.min(page, totalPages);

	useEffect(() => {
		setPage(1);
	}, [filter, sortField, sortDirection, pageSize]);

	if (category.entries.length === 0 && !category.hasMore) {
		return null;
	}
	if (entries.length === 0 && !category.hasMore) {
		return null;
	}

	const pagedEntries =
		pageSize === 0 ? entries : entries.slice((safePage - 1) * pageSize, safePage * pageSize);

	return (
		<section className="dashboard-category">
			<div className="dashboard-category-header">
				<h2 className="dashboard-category-title">
					{category.label}
					<span className="dashboard-count">{entries.length}</span>
				</h2>
				{entries.length > 15 ? (
					<div className="dashboard-pagination">
						<label className="dashboard-page-size">
							Per page
							<select
								aria-label={`${category.label} items per page`}
								value={pageSize}
								onChange={e => setPageSize(Number(e.target.value))}
							>
								<option value={15}>15</option>
								<option value={25}>25</option>
								<option value={50}>50</option>
								<option value={0}>All</option>
							</select>
						</label>
						{totalPages > 1 ? (
							<>
								<button
									type="button"
									className="secondary dashboard-page-btn"
									disabled={safePage <= 1}
									onClick={() => setPage(p => Math.max(1, p - 1))}
								>
									← Prev
								</button>
								<span className="dashboard-page-info">
									Page {safePage} / {totalPages}
								</span>
								<button
									type="button"
									className="secondary dashboard-page-btn"
									disabled={safePage >= totalPages}
									onClick={() => setPage(p => Math.min(totalPages, p + 1))}
								>
									Next →
								</button>
							</>
						) : null}
					</div>
				) : null}
			</div>
			<div className="dashboard-rows">
				{pagedEntries.map(entry => (
					<PullRequestRow
						key={entry.key}
						entry={entry}
						sortField={sortField}
						onOpenPullRequest={onOpenPullRequest}
						onCopyLink={onCopyLink}
					/>
				))}
			</div>
			{category.hasMore ? (
				<button className="link-button dashboard-load-more" onClick={() => onLoadMore(category.type)}>
					Continue fetching from other remotes
				</button>
			) : null}
		</section>
	);
}

function ClosedSection({
	closed,
	filter,
	sortField,
	sortDirection,
	onLoadMoreClosed,
	onOpenPullRequest,
	onCopyLink,
}: Readonly<{
	closed: ClosedState | undefined;
	filter: PrQueryFilter;
	sortField: PrSortBy;
	sortDirection: PrSortDirection;
	onLoadMoreClosed: () => void;
	onOpenPullRequest: (key: string) => void;
	onCopyLink: (key: string) => void;
}>) {
	const sentinelRef = useRef<HTMLDivElement>(null);
	const hasMore = closed?.hasMore ?? false;

	useEffect(() => {
		if (!hasMore) {
			return;
		}
		const sentinel = sentinelRef.current;
		if (!sentinel) {
			return;
		}
		const observer = new IntersectionObserver(
			entries => {
				if (entries.some(e => e.isIntersecting)) {
					onLoadMoreClosed();
				}
			},
			{ rootMargin: '200px' },
		);
		observer.observe(sentinel);
		return () => observer.disconnect();
		// eslint-disable-next-line react-hooks/exhaustive-deps -- re-arm only when the sentinel could re-enter view (a page just landed)
	}, [closed?.entries.length, hasMore]);

	if (!closed) {
		return (
			<section className="dashboard-category">
				<div className="dashboard-empty">Loading…</div>
			</section>
		);
	}

	const entries = filterAndSortEntries(closed.entries, filter, sortField, sortDirection);
	let sentinelText: string | null = null;
	if (hasMore) {
		sentinelText = 'Loading more…';
	} else if (entries.length > 0) {
		sentinelText = 'No more completed or abandoned pull requests.';
	}
	return (
		<section className="dashboard-category">
			<div className="dashboard-rows">
				{entries.map(entry => (
					<PullRequestRow
						key={entry.key}
						entry={entry}
						sortField={sortField}
						onOpenPullRequest={onOpenPullRequest}
						onCopyLink={onCopyLink}
					/>
				))}
			</div>
			{!hasMore && entries.length === 0 ? (
				<div className="dashboard-empty">No completed or abandoned pull requests found.</div>
			) : null}
			<div ref={sentinelRef} className="dashboard-scroll-sentinel">
				{sentinelText}
			</div>
		</section>
	);
}

function formatChecksPill(checks: NonNullable<DashboardEntry['diagnostics']>['checks']): { cls: string; text: string } | undefined {
	if (checks.total <= 0) {
		return undefined;
	}
	if (checks.failed > 0) {
		return { cls: 'diag-fail', text: `✗ ${checks.failed} failed` };
	}
	if (checks.pending > 0) {
		return { cls: 'diag-warn', text: `⏳ ${checks.passed}/${checks.total}` };
	}
	return { cls: 'diag-ok', text: `✓ ${checks.passed}/${checks.total}` };
}

function formatReviewPill(review: NonNullable<DashboardEntry['diagnostics']>['review']): { cls: string; label: string } | undefined {
	if (!review) {
		return undefined;
	}
	if (review.verdict === 'blockers' || review.verdict === 'error') {
		return {
			cls: 'diag-fail',
			label: review.openIssues > 0 ? `Review: Blockers (${review.openIssues})` : 'Review: Blockers',
		};
	}
	if (review.verdict === 'warnings') {
		return {
			cls: 'diag-warn',
			label: review.openIssues > 0 ? `Review: Warnings (${review.openIssues})` : 'Review: Warnings',
		};
	}
	return { cls: 'diag-ok', label: 'Review: Clean' };
}

function RowDiagnosticPills({
	entry,
	onOpenCodeReview,
}: Readonly<{
	entry: DashboardEntry;
	onOpenCodeReview: () => void;
}>) {
	const diag = entry.diagnostics;
	if (!diag?.enriched) {
		return null;
	}
	const checksInfo = formatChecksPill(diag.checks);
	const reviewInfo = formatReviewPill(diag.review);
	const { unresolvedComments, totalComments, newPush, newComments } = diag;
	if (!checksInfo && !reviewInfo && !newPush && totalComments <= 0 && newComments <= 0) {
		return null;
	}
	return (
		<>
			{newPush ? (
				<span className="dashboard-diag-pill diag-activity" title="New commits pushed since last viewed or reviewed">
					↑ New push
				</span>
			) : null}
			{newComments > 0 ? (
				<span className="dashboard-diag-pill diag-activity" title={`${newComments} new comment thread(s) since last viewed`}>
					+{newComments} new
				</span>
			) : null}
			{checksInfo ? (
				<span
					className={`dashboard-diag-pill ${checksInfo.cls}`}
					title={`Checks: ${diag.checks.passed} passed, ${diag.checks.pending} pending, ${diag.checks.failed} failed`}
				>
					{checksInfo.text}
				</span>
			) : null}
			{totalComments > 0 ? (
				<span
					className={`dashboard-diag-pill ${unresolvedComments > 0 ? 'diag-warn' : 'diag-ok'}`}
					title={
						unresolvedComments > 0
							? `${unresolvedComments} unresolved of ${totalComments} thread(s)`
							: `All ${totalComments} thread(s) resolved`
					}
				>
					{unresolvedComments > 0 ? `💬 ${unresolvedComments} open` : `✓ ${totalComments}/${totalComments} resolved`}
				</span>
			) : null}
			{reviewInfo ? (
				<button
					type="button"
					className={`dashboard-diag-pill dashboard-diag-btn ${reviewInfo.cls}`}
					title="Open pull request directly on the Code review tab"
					onClick={e => {
						e.stopPropagation();
						onOpenCodeReview();
					}}
				>
					{reviewInfo.label}
				</button>
			) : null}
		</>
	);
}

function PullRequestRow({
	entry,
	sortField,
	onOpenPullRequest,
	onCopyLink,
}: Readonly<{
	entry: DashboardEntry;
	sortField: PrSortBy;
	onOpenPullRequest: (key: string, tab?: OverviewTab) => void;
	onCopyLink: (key: string) => void;
}>) {
	const status = getStatus((entry.state ?? PullRequestStatus.NotSet) as PullRequestStatus, entry.isDraft);
	const avatarBadge = resolvePrAvatarBadge(entry.isDraft, entry.diagnostics?.myVote);
	const open = () => onOpenPullRequest(entry.key);
	// Show whichever timestamp the current sort is ordering by, so the visible order and the visible
	// date agree - "Recent activity" falls back to createdAt for a PR with no push/close recorded.
	const timestampLabel = sortField === 'activity' ? 'Updated' : 'Created';
	const timestampValue = sortField === 'activity' ? entry.activityAt ?? entry.createdAt : entry.createdAt;
	return (
		<div
			className="dashboard-row"
			role="button"
			tabIndex={0}
			onClick={open}
			onKeyDown={e => {
				if (!(e.key === 'Enter' || e.key === ' ')) {
					return;
				}

				e.preventDefault();
				open();
			}}
		>
			<div className="dashboard-author-avatar">
				<Avatar url={entry.author.url ?? ''} avatarUrl={entry.author.avatarUrl ?? ''} />
				<PrAvatarBadge kind={avatarBadge} />
			</div>
			<div className="dashboard-row-main">
				<div className="dashboard-row-title">
					<span
						className="repo-chip"
						style={
							entry.repoDisplay?.color
								? { backgroundColor: entry.repoDisplay.color, color: '#ffffff', borderColor: 'transparent' }
								: undefined
						}
					>
						{entry.repoDisplay?.label ?? entry.repoLabel}
					</span>
					<span className="pr-title">
						#{entry.number}: {entry.isDraft ? '[DRAFT] ' : ''}
						{entry.title}
					</span>
				</div>
				{entry.sourceBranch && entry.targetBranch ? (
					<div className="dashboard-row-branches">
						<code>{entry.sourceBranch}</code> <span aria-hidden="true">→</span> <code>{entry.targetBranch}</code>
					</div>
				) : null}
				<div className="dashboard-row-subtitle">
					<span className={`status-badge status-${status.toLowerCase()}`}>{status}</span>
					<AuthorLink url={entry.author.url ?? ''} text={entry.author.name ?? 'Unknown'} />
					{timestampValue ? (
						<span>
							{timestampLabel} <Timestamp date={timestampValue} />
						</span>
					) : null}
					{entry.autoComplete ? <span className="auto-complete-badge">auto-complete</span> : null}
					{entry.blocker ? <span className="blocker-badge">{entry.blocker}</span> : null}
					<RowDiagnosticPills entry={entry} onOpenCodeReview={() => onOpenPullRequest(entry.key, 'review')} />
					{(entry.tags ?? []).map(tag => (
						<span key={tag} className="dashboard-tag-chip">
							{tag}
						</span>
					))}
					{(entry.workItems ?? []).map(wi => (
						<span key={wi.id} className="dashboard-wi-chip" title={wi.title}>
							{wi.type} #{wi.id}
							{wi.priority === undefined ? '' : ` P${wi.priority}`}
						</span>
					))}
				</div>
			</div>
			{entry.reviewers.length > 0 ? (
				<div className="dashboard-row-reviewers">
					{entry.reviewers.map((reviewer, i) => (
						<span
							className="dashboard-reviewer"
							key={i}
							title={`${reviewer.name ?? 'Unknown'}: ${VOTE_STATE_TEXT[reviewer.vote.toString()] ?? ''}`}
						>
							<Avatar url={reviewer.url ?? ''} avatarUrl={reviewer.avatarUrl ?? ''} />
							<span className="dashboard-reviewer-vote">{REVIEW_STATE_ICON[reviewer.vote.toString()]}</span>
						</span>
					))}
				</div>
			) : null}
			<button
				type="button"
				className="dashboard-copy-link"
				title="Copy shareable link"
				aria-label={`Copy link to PR #${entry.number}`}
				onClick={e => {
					e.stopPropagation();
					onCopyLink(entry.key);
				}}
			>
				{copyIcon}
			</button>
		</div>
	);
}
