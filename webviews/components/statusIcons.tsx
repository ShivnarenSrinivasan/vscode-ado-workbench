/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { PullRequestStatus } from 'azure-devops-node-api/interfaces/GitInterfaces';
import * as React from 'react';
import {
	classifyWorkItemState,
	getPrStatusMeta,
	PR_AVATAR_BADGE_LABEL,
	PrAvatarBadgeKind,
	PrStatusTone,
} from '../../src/common/statusMeta';

/** Compact git-pull-request glyph matching Azure DevOps linked PR rows. */
export const PrBranchIcon = ({ className = '' }: { readonly className?: string }) => (
	<svg
		className={`status-svg pr-branch-icon ${className}`}
		width="14"
		height="14"
		viewBox="0 0 16 16"
		fill="none"
		aria-hidden="true"
	>
		<circle cx="4.5" cy="3.5" r="1.75" stroke="currentColor" strokeWidth="1.3" />
		<circle cx="4.5" cy="12.5" r="1.75" stroke="currentColor" strokeWidth="1.3" />
		<circle cx="11.5" cy="12.5" r="1.75" stroke="currentColor" strokeWidth="1.3" />
		<path d="M4.5 5.25v5.5M11.5 10.75V6.5a2 2 0 0 0-2-2H8" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
		<path d="M9.25 3L7.5 4.5 9.25 6" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
	</svg>
);

function PrStatusGlyph({ tone }: { readonly tone: PrStatusTone }) {
	switch (tone) {
		case 'active':
			// Clock icon matching Azure DevOps "Active" PR status.
			return (
				<svg className="status-svg" width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
					<circle cx="8" cy="8" r="6.25" stroke="currentColor" strokeWidth="1.4" />
					<path d="M8 4.5V8l2.5 1.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
				</svg>
			);
		case 'completed':
			// Filled check circle matching Azure DevOps "Completed" PR status.
			return (
				<svg className="status-svg" width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
					<circle cx="8" cy="8" r="6.5" fill="currentColor" />
					<path
						d="M5.25 8.2L7.1 10.05 10.9 6"
						stroke="var(--vscode-editor-background, #1e1e1e)"
						strokeWidth="1.6"
						strokeLinecap="round"
						strokeLinejoin="round"
					/>
				</svg>
			);
		case 'abandoned':
			// Filled X circle matching Azure DevOps "Abandoned" PR status.
			return (
				<svg className="status-svg" width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
					<circle cx="8" cy="8" r="6.5" fill="currentColor" />
					<path
						d="M5.75 5.75l4.5 4.5M10.25 5.75l-4.5 4.5"
						stroke="var(--vscode-editor-background, #1e1e1e)"
						strokeWidth="1.6"
						strokeLinecap="round"
					/>
				</svg>
			);
		default:
			return (
				<svg className="status-svg" width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
					<circle cx="8" cy="8" r="4.5" fill="currentColor" opacity="0.6" />
				</svg>
			);
	}
}

export const PrStatusBadge = ({ status }: { readonly status?: PullRequestStatus | number }) => {
	if (status === undefined) {
		return null;
	}
	const meta = getPrStatusMeta(status);
	return (
		<span className={`pr-status-badge pr-status-${meta.tone}`} title={`Pull request status: ${meta.label}`}>
			<PrStatusGlyph tone={meta.tone} />
			<span>{meta.label}</span>
		</span>
	);
};

type WorkItemTypeKind = 'story' | 'bug' | 'task' | 'feature' | 'epic' | 'issue' | 'other';

const STORY_TYPES = new Set(['user story', 'product backlog item', 'requirement']);
const ISSUE_TYPES = new Set(['issue', 'impediment', 'risk']);

function classifyWorkItemType(type?: string): WorkItemTypeKind {
	const normalized = (type ?? '').trim().toLowerCase();
	if (STORY_TYPES.has(normalized)) {
		return 'story';
	}
	if (normalized === 'bug') {
		return 'bug';
	}
	if (normalized === 'task') {
		return 'task';
	}
	if (normalized === 'feature') {
		return 'feature';
	}
	if (normalized === 'epic') {
		return 'epic';
	}
	if (ISSUE_TYPES.has(normalized)) {
		return 'issue';
	}
	return 'other';
}

export const WorkItemTypeIcon = ({ type }: { readonly type?: string }) => {
	const kind = classifyWorkItemType(type);
	const label = type || 'Work Item';
	let glyph: React.ReactNode;

	switch (kind) {
		case 'story':
			// Open book (ADO User Story / PBI)
			glyph = (
				<svg className="status-svg" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
					<path
						d="M2 3.25C2 2.84 2.34 2.5 2.75 2.5h3.5c.97 0 1.75.78 1.75 1.75v9c0-.69-.56-1.25-1.25-1.25h-4a.75.75 0 0 1-.75-.75v-8zM14 3.25a.75.75 0 0 0-.75-.75h-3.5C8.78 2.5 8 3.28 8 4.25v9c0-.69.56-1.25 1.25-1.25h4a.75.75 0 0 0 .75-.75v-8z"
						fill="currentColor"
					/>
				</svg>
			);
			break;
		case 'bug':
			// Bug glyph (ADO Bug)
			glyph = (
				<svg className="status-svg" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
					<ellipse cx="8" cy="9.2" rx="3.5" ry="4.3" fill="currentColor" />
					<circle cx="8" cy="4.2" r="1.8" fill="currentColor" />
					<path
						d="M4.5 7.5H2.5M13.5 7.5h-2M4.5 10.5H2.5M13.5 10.5h-2M5.5 12.5l-1.5 1.3M10.5 12.5l1.5 1.3"
						stroke="currentColor"
						strokeWidth="1.2"
						strokeLinecap="round"
					/>
				</svg>
			);
			break;
		case 'task':
			// Clipboard check (ADO Task)
			glyph = (
				<svg className="status-svg" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
					<rect x="3" y="2.5" width="10" height="11.5" rx="1.5" stroke="currentColor" strokeWidth="1.4" />
					<path d="M5.75 8.5L7.3 10.1 10.5 6.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
				</svg>
			);
			break;
		case 'feature':
			// Trophy / ribbon (ADO Feature)
			glyph = (
				<svg className="status-svg" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
					<path d="M4.5 2.5h7v4a3.5 3.5 0 0 1-7 0v-4z" fill="currentColor" />
					<path d="M8 10v3M5.5 13.5h5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
				</svg>
			);
			break;
		case 'epic':
			// Crown (ADO Epic)
			glyph = (
				<svg className="status-svg" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
					<path d="M2.5 12V5l3 2.5L8 3.5l2.5 4 3-2.5v7h-11z" fill="currentColor" />
				</svg>
			);
			break;
		case 'issue':
			// Flag (ADO Issue / Impediment)
			glyph = (
				<svg className="status-svg" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
					<path d="M3.5 2.5v11" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
					<path d="M3.5 3h8.5l-1.5 3 1.5 3H3.5V3z" fill="currentColor" />
				</svg>
			);
			break;
		default:
			glyph = (
				<svg className="status-svg" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
					<rect x="3" y="2.5" width="10" height="11" rx="1.5" stroke="currentColor" strokeWidth="1.3" />
					<path d="M5.5 6h5M5.5 9h5" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
				</svg>
			);
	}

	return (
		<span className={`wi-type-icon wi-type-${kind}`} title={label}>
			{glyph}
		</span>
	);
};

export const WorkItemStateBadge = ({ state }: { readonly state?: string }) => {
	const trimmed = (state ?? '').trim();
	if (!trimmed) {
		return null;
	}
	const tone = classifyWorkItemState(trimmed);
	return (
		<span className={`wi-state-badge wi-state-${tone}`} title={`Work item state: ${trimmed}`}>
			<span className="wi-state-dot" aria-hidden="true" />
			<span>{trimmed}</span>
		</span>
	);
};

/** Small bottom-right avatar overlay badge mirroring the PR sidebar's Draft / your-vote indicator. */
export const PrAvatarBadge = ({ kind }: { readonly kind: PrAvatarBadgeKind }) => {
	if (kind === 'none') {
		return null;
	}
	const title = PR_AVATAR_BADGE_LABEL[kind];
	let glyph: React.ReactNode;
	switch (kind) {
		case 'draft':
			glyph = <path d="M4.2 11.8l1-3.3 4.8-4.8 2.3 2.3-4.8 4.8-3.3 1z" fill="#ffffff" />;
			break;
		case 'approved':
			glyph = (
				<path
					d="M4.5 8.2L7 10.7 11.7 5.5"
					fill="none"
					stroke="#ffffff"
					strokeWidth="2.1"
					strokeLinecap="round"
					strokeLinejoin="round"
				/>
			);
			break;
		case 'approvedWithSuggestions':
			glyph = (
				<>
					<path
						d="M3.8 8.4L6.1 10.6 10.1 6.1"
						fill="none"
						stroke="#ffffff"
						strokeWidth="2"
						strokeLinecap="round"
						strokeLinejoin="round"
					/>
					<circle cx="12.1" cy="11.2" r="1.8" fill="#fde047" />
				</>
			);
			break;
		case 'waiting':
			glyph = (
				<path
					d="M8 4.2V8.2l2.9 1.7"
					fill="none"
					stroke="#18181b"
					strokeWidth="2"
					strokeLinecap="round"
					strokeLinejoin="round"
				/>
			);
			break;
		case 'rejected':
			glyph = (
				<path
					d="M5 5l6 6M11 5l-6 6"
					fill="none"
					stroke="#ffffff"
					strokeWidth="2.1"
					strokeLinecap="round"
				/>
			);
			break;
	}
	return (
		<span className={`pr-avatar-badge pr-avatar-badge-${kind}`} title={title} aria-label={title}>
			<svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
				{glyph}
			</svg>
		</span>
	);
};
