/* eslint-disable import-x/no-named-as-default */
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { PullRequestStatus } from 'azure-devops-node-api/interfaces/GitInterfaces';
import * as React from 'react';
import { useEffect, useState } from 'react';
import { isLowSignalSuggestion } from '../../src/common/codeReviewReport';
import { PullRequest, updateState } from '../common/cache';

import { ChangedFiles } from '../components/changedFiles';
import { AddComment, CommentView } from '../components/comment';
import { Header } from '../components/header';
import StatusChecks from '../components/merge';
import { ReviewSummaryCard } from '../components/reviewSummaryCard';
import Sidebar from '../components/sidebar';
import Timeline from '../components/timeline';

export const Overview = (pr: PullRequest) => {
	// UX-02: a single read-only signal threaded to every surface that must lose its edit affordances
	// on a completed/abandoned PR (header buttons, title Edit, vote panel, reviewer/work-item add and
	// remove, the Close button).
	const isActive = pr.state === PullRequestStatus.Active;
	const [tab, setTabState] = useState<'conversation' | 'review' | 'files'>(
		pr.initialTab ?? pr.activeTab ?? 'conversation',
	);
	const [sidebarOpen, setSidebarOpenState] = useState(pr.sidebarOpen ?? true);
	const setTab = (next: 'conversation' | 'review' | 'files') => {
		setTabState(next);
		updateState({ activeTab: next });
	};
	const setSidebarOpen = (updater: boolean | ((prev: boolean) => boolean)) => {
		setSidebarOpenState(prev => {
			const next = typeof updater === 'function' ? updater(prev) : updater;
			updateState({ sidebarOpen: next });
			return next;
		});
	};
	useEffect(() => {
		if (!pr.initialTab) {
			return;
		}
		setTabState(pr.initialTab);
		updateState({ activeTab: pr.initialTab });
	}, [pr.initialTab]);
	const fileCount = pr.fileChanges?.length ?? 0;
	const reviewReports = pr.reviewReports ?? [];
	const hasReview = reviewReports.length > 0;
	const latestReview = hasReview ? reviewReports[0].report : undefined;
	const openIssueCount = latestReview
		? latestReview.findings.filter(f => !isLowSignalSuggestion(f)).length
		: 0;

	return (
		<>
			<div id="title" className="title">
				<div className="details">
					<Header {...pr} isActive={isActive} />
				</div>
			</div>
			{sidebarOpen && <Sidebar {...pr} isActive={isActive} />}
			<div id="main" className={sidebarOpen ? undefined : 'full-width'}>
				<div className="pr-tabs" role="tablist" aria-label="Pull request views">
					<button
						role="tab"
						aria-selected={tab === 'conversation'}
						className={`pr-tab${tab === 'conversation' ? ' selected' : ''}`}
						onClick={() => setTab('conversation')}
					>
						Conversation
					</button>
					{hasReview && latestReview && (
						<button
							role="tab"
							aria-selected={tab === 'review'}
							className={`pr-tab pr-tab-review${tab === 'review' ? ' selected' : ''}`}
							onClick={() => setTab('review')}
						>
							<span className={`rc-dot rc-tab-dot dot-${latestReview.verdict}`} />
							Code review{openIssueCount > 0 ? ` (${openIssueCount})` : ''}
						</button>
					)}
					<button
						role="tab"
						aria-selected={tab === 'files'}
						className={`pr-tab${tab === 'files' ? ' selected' : ''}`}
						onClick={() => setTab('files')}
					>
						Files changed{fileCount > 0 ? ` (${fileCount})` : ''}
					</button>
					<button
						type="button"
						className="pr-sidebar-toggle"
						aria-pressed={!sidebarOpen}
						title={sidebarOpen ? 'Hide right sidebar to widen main view' : 'Show right sidebar'}
						onClick={() => setSidebarOpen(prev => !prev)}
					>
						{sidebarOpen ? 'Hide sidebar ⇥' : '⇤ Show sidebar'}
					</button>
				</div>
				{tab === 'conversation' && (
					<>
						{/* The PR description belongs above the policy/merge box (as in the ADO web UI), and is
						    labelled so it does not read as just another comment. */}
						<div id="description">
							<div className="description-label">Description</div>
							<CommentView
								isPRDescription
								threadId={0}
								content={pr.body}
								author={{
									displayName: pr.author.name,
									profileUrl: pr.author.url,
									id: pr.author.id,
									uniqueName: pr.author.email,
									_links: { avatar: { href: pr.author.avatarUrl } },
								}}
								_links={{ self: { href: pr.url } }}
								publishedDate={new Date(pr.createdAt)}
								canEdit={pr.canEdit}
							/>
						</div>
						<StatusChecks pr={pr} isSimple={false} />
						<AddComment {...pr} isActive={isActive} />
						<Timeline
							threads={pr.threads ?? []}
							currentUser={pr.currentUser}
							reviewReports={reviewReports}
							onOpenCodeReview={() => setTab('review')}
						/>
					</>
				)}
				{tab === 'review' && hasReview && (
					<ReviewSummaryCard
						reports={reviewReports}
						isCurrentlyCheckedOut={pr.isCurrentlyCheckedOut}
						onOpenFilesChanged={() => setTab('files')}
					/>
				)}
				{tab === 'files' && <ChangedFiles files={pr.fileChanges} latestReview={latestReview} />}
			</div>
		</>
	);
};
