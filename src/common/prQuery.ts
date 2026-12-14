/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

export type PrGroupBy = 'flat' | 'repo' | 'author' | 'status';
export type PrSortBy = 'activity' | 'created' | 'title' | 'priority';
export type PrSortDirection = 'desc' | 'asc';
export type PrVoteFilter = 'any' | 'approved' | 'waiting' | 'rejected' | 'needsReview';

export type PrStatusBucket = 'Draft' | 'Conflicts / Blocked' | 'Waiting / Rejected' | 'Needs Review' | 'Approved';

export interface LinkedWorkItemSummary {
	id: number;
	type: string;
	title: string;
	priority?: number;
	tags: string[];
}

export interface PrQueryFilter {
	label?: string;
	search?: string;
	repos?: string[];
	authors?: string[];
	tags?: string[];
	reviewers?: string[];
	vote?: PrVoteFilter;
	votes?: PrVoteFilter[];
	isDraft?: boolean;
	targetBranch?: string;
	workItemTypes?: string[];
	workItemPriorities?: number[];
	workItemTags?: string[];
	sortBy?: PrSortBy;
	sortDirection?: PrSortDirection;
	groupBy?: PrGroupBy;
}

export interface PrQueryCandidate {
	repoLabel: string;
	number: number;
	title: string;
	authorName?: string;
	authorLogin?: string;
	sourceBranch?: string;
	targetBranch?: string;
	isDraft: boolean;
	tags: string[];
	reviewerNames: string[];
	votes: number[];
	blocker?: 'conflicts' | 'blocked by policy';
	createdAtMs: number;
	activityAtMs: number;
	workItems?: LinkedWorkItemSummary[];
}

const STATUS_BUCKET_ORDER: PrStatusBucket[] = [
	'Conflicts / Blocked',
	'Waiting / Rejected',
	'Needs Review',
	'Draft',
	'Approved',
];

function norm(value: string | undefined): string {
	return (value ?? '').trim().toLowerCase();
}

function matchesAnyString(values: (string | undefined)[], allowed: string[] | undefined): boolean {
	if (!allowed || allowed.length === 0) {
		return true;
	}
	const allowedNorm = new Set(allowed.map(item => norm(item)).filter(Boolean));
	if (allowedNorm.size === 0) {
		return true;
	}
	return values.some(v => {
		const n = norm(v);
		return n.length > 0 && allowedNorm.has(n);
	});
}

export function getPrStatusBucket(candidate: PrQueryCandidate): PrStatusBucket {
	if (candidate.blocker) {
		return 'Conflicts / Blocked';
	}
	const votes = new Set(candidate.votes);
	if (votes.has(-10) || votes.has(-5)) {
		return 'Waiting / Rejected';
	}
	if (candidate.isDraft) {
		return 'Draft';
	}
	if (votes.has(10) || votes.has(5)) {
		return 'Approved';
	}
	return 'Needs Review';
}

export function queryNeedsWorkItems(filter: PrQueryFilter): boolean {
	return (
		(filter.workItemTypes !== undefined && filter.workItemTypes.length > 0) ||
		(filter.workItemPriorities !== undefined && filter.workItemPriorities.length > 0) ||
		(filter.workItemTags !== undefined && filter.workItemTags.length > 0) ||
		filter.sortBy === 'priority'
	);
}

function matchesSingleVote(voteSet: Set<number>, voteFilter: PrVoteFilter): boolean {
	switch (voteFilter) {
		case 'any':
			return true;
		case 'approved':
			return voteSet.has(10) || voteSet.has(5);
		case 'waiting':
			return voteSet.has(-5);
		case 'rejected':
			return voteSet.has(-10);
		case 'needsReview':
			return !voteSet.has(10) && !voteSet.has(5) && !voteSet.has(-5) && !voteSet.has(-10);
	}
}

function matchesVotes(votes: number[], filter: PrQueryFilter): boolean {
	let activeVotes: PrVoteFilter[] = [];
	if (filter.votes && filter.votes.length > 0) {
		activeVotes = filter.votes.filter(v => v !== 'any');
	} else if (filter.vote && filter.vote !== 'any') {
		activeVotes = [filter.vote];
	}
	if (activeVotes.length === 0) {
		return true;
	}
	const voteSet = new Set(votes);
	return activeVotes.some(v => matchesSingleVote(voteSet, v));
}

function matchesSearch(candidate: PrQueryCandidate, search: string | undefined): boolean {
	const needle = norm(search);
	if (!needle) {
		return true;
	}
	const haystack = [
		candidate.title,
		`#${candidate.number}`,
		candidate.repoLabel,
		candidate.authorName,
		candidate.authorLogin,
		candidate.sourceBranch,
		candidate.targetBranch,
		...candidate.tags,
	]
		.filter(Boolean)
		.join(' ')
		.toLowerCase();
	return haystack.includes(needle);
}

function matchesWorkItems(candidate: PrQueryCandidate, filter: PrQueryFilter): boolean {
	const hasTypeFilter = Boolean(filter.workItemTypes && filter.workItemTypes.length > 0);
	const hasPriorityFilter = Boolean(filter.workItemPriorities && filter.workItemPriorities.length > 0);
	const hasTagFilter = Boolean(filter.workItemTags && filter.workItemTags.length > 0);
	if (!hasTypeFilter && !hasPriorityFilter && !hasTagFilter) {
		return true;
	}
	const workItems = candidate.workItems ?? [];
	if (workItems.length === 0) {
		return false;
	}
	if (hasTypeFilter && !matchesAnyString(workItems.map(w => w.type), filter.workItemTypes)) {
		return false;
	}
	if (hasPriorityFilter) {
		const allowed = new Set(filter.workItemPriorities);
		if (workItems.every(w => w.priority === undefined || !allowed.has(w.priority))) {
			return false;
		}
	}
	if (hasTagFilter) {
		const allTags = workItems.flatMap(w => w.tags);
		if (!matchesAnyString(allTags, filter.workItemTags)) {
			return false;
		}
	}
	return true;
}

export function matchesPrQuery(candidate: PrQueryCandidate, filter: PrQueryFilter): boolean {
	if (!matchesSearch(candidate, filter.search)) {
		return false;
	}
	if (!matchesAnyString([candidate.repoLabel], filter.repos)) {
		return false;
	}
	if (!matchesAnyString([candidate.authorName, candidate.authorLogin], filter.authors)) {
		return false;
	}
	if (!matchesAnyString(candidate.tags, filter.tags)) {
		return false;
	}
	if (!matchesAnyString(candidate.reviewerNames, filter.reviewers)) {
		return false;
	}
	if (!matchesVotes(candidate.votes, filter)) {
		return false;
	}
	if (filter.isDraft !== undefined && candidate.isDraft !== filter.isDraft) {
		return false;
	}
	if (filter.targetBranch && norm(candidate.targetBranch) !== norm(filter.targetBranch)) {
		return false;
	}
	return matchesWorkItems(candidate, filter);
}

export function getBestWorkItemPriority(workItems: LinkedWorkItemSummary[] | undefined): number {
	if (!workItems || workItems.length === 0) {
		return Infinity;
	}
	let best = Infinity;
	for (const wi of workItems) {
		if (wi.priority !== undefined && wi.priority < best) {
			best = wi.priority;
		}
	}
	return best;
}

export function sortPrCandidates<T>(
	items: T[],
	getCandidate: (item: T) => PrQueryCandidate,
	sortBy: PrSortBy = 'activity',
	direction: PrSortDirection = 'desc',
): T[] {
	const factor = direction === 'asc' ? 1 : -1;
	return items.toSorted((a, b) => {
		const ca = getCandidate(a);
		const cb = getCandidate(b);
		switch (sortBy) {
			case 'created':
				return (ca.createdAtMs - cb.createdAtMs) * factor;
			case 'title':
				return ca.title.localeCompare(cb.title) * factor;
			case 'priority': {
				const pa = getBestWorkItemPriority(ca.workItems);
				const pb = getBestWorkItemPriority(cb.workItems);
				if (pa === pb) {
					return cb.activityAtMs - ca.activityAtMs;
				}
				// Lower numeric priority (P1) is higher urgency: desc = P1 first, asc = P4 first.
				return direction === 'desc' ? pa - pb : pb - pa;
			}
			default:
				return ((ca.activityAtMs || ca.createdAtMs) - (cb.activityAtMs || cb.createdAtMs)) * factor;
		}
	});
}

export interface PrGroup<T> {
	key: string;
	label: string;
	items: T[];
}

function resolveGroupLabel(candidate: PrQueryCandidate, groupBy: Exclude<PrGroupBy, 'flat'>): string {
	switch (groupBy) {
		case 'repo':
			return candidate.repoLabel || 'Unknown Repository';
		case 'author':
			return candidate.authorName || candidate.authorLogin || 'Unknown Author';
		case 'status':
			return getPrStatusBucket(candidate);
	}
}

export function groupPrCandidates<T>(
	items: T[],
	getCandidate: (item: T) => PrQueryCandidate,
	groupBy: PrGroupBy,
): PrGroup<T>[] {
	if (groupBy === 'flat') {
		return [{ key: 'all', label: 'All', items }];
	}

	const map = new Map<string, T[]>();
	for (const item of items) {
		const label = resolveGroupLabel(getCandidate(item), groupBy);
		const bucket = map.get(label) ?? [];
		bucket.push(item);
		map.set(label, bucket);
	}

	const groups: PrGroup<T>[] = [...map].map(([label, bucket]) => ({
		key: `${groupBy}:${label}`,
		label,
		items: bucket,
	}));

	if (groupBy === 'status') {
		groups.sort(
			(a, b) =>
				STATUS_BUCKET_ORDER.indexOf(a.label as PrStatusBucket) -
				STATUS_BUCKET_ORDER.indexOf(b.label as PrStatusBucket),
		);
	} else {
		groups.sort((a, b) => a.label.localeCompare(b.label));
	}

	return groups;
}
