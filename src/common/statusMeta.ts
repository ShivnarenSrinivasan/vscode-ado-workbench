/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { PullRequestStatus } from 'azure-devops-node-api/interfaces/GitInterfaces';

export type PrStatusTone = 'active' | 'completed' | 'abandoned' | 'unknown';

export interface PrStatusMeta {
	readonly tone: PrStatusTone;
	readonly label: string;
	readonly isAbandoned: boolean;
	readonly sortRank: number;
}

export function getPrStatusMeta(status?: PullRequestStatus | number): PrStatusMeta {
	switch (status) {
		case PullRequestStatus.Active:
			return { tone: 'active', label: 'Active', isAbandoned: false, sortRank: 0 };
		case PullRequestStatus.Completed:
			return { tone: 'completed', label: 'Completed', isAbandoned: false, sortRank: 1 };
		case PullRequestStatus.Abandoned:
			return { tone: 'abandoned', label: 'Abandoned', isAbandoned: true, sortRank: 2 };
		default:
			return { tone: 'unknown', label: 'Unknown', isAbandoned: false, sortRank: 3 };
	}
}

/**
 * Orders related pull requests so live and completed work surfaces ahead of abandoned PRs,
 * preserving relative order within the same status bucket.
 */
export function sortRelatedPullRequests<T extends { status?: PullRequestStatus | number }>(prs: readonly T[]): T[] {
	return prs.toSorted((a, b) => getPrStatusMeta(a.status).sortRank - getPrStatusMeta(b.status).sortRank);
}

export type PrAvatarBadgeKind =
	| 'draft'
	| 'approved'
	| 'approvedWithSuggestions'
	| 'waiting'
	| 'rejected'
	| 'none';

export const PR_AVATAR_BADGE_LABEL: Record<Exclude<PrAvatarBadgeKind, 'none'>, string> = {
	draft: 'Draft',
	approved: 'Approved by you',
	approvedWithSuggestions: 'Approved with suggestions by you',
	waiting: 'Waiting for author (your vote)',
	rejected: 'Rejected by you',
};

/**
 * Resolves the avatar overlay badge from the PR's draft flag and the signed-in user's own vote.
 * Draft takes precedence; an unvoted active PR returns `'none'` so the avatar stays clean.
 */
export function resolvePrAvatarBadge(isDraft?: boolean, myVote?: number): PrAvatarBadgeKind {
	if (isDraft) {
		return 'draft';
	}
	if (myVote === undefined || myVote === 0) {
		return 'none';
	}
	if (myVote >= 10) {
		return 'approved';
	}
	if (myVote >= 5) {
		return 'approvedWithSuggestions';
	}
	if (myVote <= -10) {
		return 'rejected';
	}
	if (myVote <= -5) {
		return 'waiting';
	}
	return 'none';
}

export type WorkItemStateTone = 'new' | 'inProgress' | 'blocked' | 'done' | 'removed';

const DONE_STATES = new Set(['done', 'closed', 'completed', 'verified', 'released']);
const IN_PROGRESS_STATES = new Set([
	'active',
	'in progress',
	'committed',
	'doing',
	'in review',
	'code review',
	'testing',
	'in testing',
	'resolved',
	'ready for review',
	'ready for qa',
]);
const BLOCKED_STATES = new Set(['blocked', 'on hold', 'waiting', 'impeded']);
const REMOVED_STATES = new Set(['removed', 'cut', 'rejected', 'abandoned', 'cancelled', 'canceled']);

export function classifyWorkItemState(state?: string): WorkItemStateTone {
	const normalized = (state ?? '').trim().toLowerCase();
	if (!normalized) {
		return 'new';
	}
	if (DONE_STATES.has(normalized)) {
		return 'done';
	}
	if (REMOVED_STATES.has(normalized)) {
		return 'removed';
	}
	if (BLOCKED_STATES.has(normalized)) {
		return 'blocked';
	}
	if (IN_PROGRESS_STATES.has(normalized)) {
		return 'inProgress';
	}
	return 'new';
}
