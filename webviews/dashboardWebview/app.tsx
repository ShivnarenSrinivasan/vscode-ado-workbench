/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as React from 'react';
import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Dashboard } from './dashboard';
import type { PrDiagnostics } from '../../src/azdo/prDiagnosticsService';
import { LinkedWorkItemSummary, PrQueryFilter } from '../../src/common/prQuery';
import { getMessageHandler, MessageHandler, vscode as vscodeApi } from '../common/message';

export interface DashboardEntry {
	key: string;
	repoLabel: string;
	repoDisplay?: { label: string; color?: string };
	number: number;
	title: string;
	url: string;
	createdAt?: string;
	activityAt?: string;
	sourceBranch?: string;
	targetBranch?: string;
	author: { name?: string; url?: string; avatarUrl?: string };
	isDraft: boolean;
	state?: number;
	blocker?: 'conflicts' | 'blocked by policy';
	autoComplete: boolean;
	tags: string[];
	workItems?: LinkedWorkItemSummary[];
	diagnostics?: PrDiagnostics;
	reviewers: { name?: string; url?: string; avatarUrl?: string; vote: number }[];
}

export interface DashboardCategory {
	type: number;
	label: string;
	entries: DashboardEntry[];
	hasMore: boolean;
}

export interface ClosedState {
	entries: DashboardEntry[];
	hasMore: boolean;
}

export function main() {
	const root = document.querySelector('#app');
	if (root) {
		createRoot(root).render(<Root />);
	}
}

interface PersistedDashboardState {
	categories?: DashboardCategory[];
	queries?: PrQueryFilter[];
	closed?: ClosedState;
}

function readPersistedState(): PersistedDashboardState {
	try {
		return (vscodeApi.getState?.() as PersistedDashboardState | undefined) ?? {};
	} catch {
		return {};
	}
}

function writePersistedState(patch: Partial<PersistedDashboardState>): void {
	try {
		const prev = readPersistedState();
		vscodeApi.setState?.({ ...prev, ...patch });
	} catch {
		/* noop */
	}
}

function Root() {
	const initial = readPersistedState();
	const [categories, setCategories] = useState<DashboardCategory[] | undefined>(initial.categories);
	const [queries, setQueries] = useState<PrQueryFilter[]>(initial.queries ?? []);
	const [workItemsLoading, setWorkItemsLoading] = useState(false);
	// undefined = never requested yet. The Closed tab only starts fetching once the user actually
	// clicks it (see the tab-switch effect in dashboard.tsx) - opening the dashboard, or hitting
	// Refresh, must not by itself trigger a closed-PR fetch.
	const [closed, setClosed] = useState<ClosedState | undefined>(initial.closed);
	const [handler] = useState<MessageHandler>(() =>
		getMessageHandler(message => {
			if (message?.command === 'dashboard.update') {
				setCategories(message.categories);
				const nextQueries = Array.isArray(message.queries) ? message.queries : undefined;
				if (nextQueries) {
					setQueries(nextQueries);
				}
				writePersistedState({
					categories: message.categories,
					...(nextQueries && { queries: nextQueries }),
				});
			} else if (message?.command === 'dashboard.closedUpdate') {
				const nextClosed = { entries: message.entries, hasMore: message.hasMore };
				setClosed(nextClosed);
				writePersistedState({ closed: nextClosed });
			}
		}),
	);

	useEffect(() => {
		void handler.postMessage({ command: 'ready' }).catch(() => {
			/* noop */
		});
	}, [handler]);

	if (!categories) {
		return <div className="loading-indicator">Loading...</div>;
	}

	return (
		<Dashboard
			categories={categories}
			closed={closed}
			queries={queries}
			workItemsLoading={workItemsLoading}
			onRefresh={() => {
				// The host resets its own closed-PR cursors on refresh (see refreshAll in
				// prDashboardPanel.ts) but does not re-fetch them; reset local state to match so a
				// still-open Closed tab re-requests page 1 instead of appending onto now-stale entries.
				setClosed(undefined);
				handler.postMessage({ command: 'dashboard.refresh' });
			}}
			onEnrichWorkItems={async () => {
				if (workItemsLoading) {
					return;
				}
				setWorkItemsLoading(true);
				try {
					await handler.postMessage({ command: 'dashboard.enrichWorkItems' });
				} finally {
					setWorkItemsLoading(false);
				}
			}}
			onLoadMore={(type: number) => handler.postMessage({ command: 'dashboard.loadMore', args: { type } })}
			onLoadMoreClosed={() => handler.postMessage({ command: 'dashboard.loadMoreClosed' })}
			onOpenPullRequest={(key: string, tab?: 'conversation' | 'review' | 'files') =>
				handler.postMessage({ command: 'dashboard.openPullRequest', args: { key, tab } })
			}
			onCopyLink={(key: string) => handler.postMessage({ command: 'dashboard.copyLink', args: { key } })}
		/>
	);
}
