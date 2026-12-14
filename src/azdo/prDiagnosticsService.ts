/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import {
	CommentThreadStatus,
	GitPullRequestCommentThread,
	PullRequestAsyncStatus,
	PullRequestStatus,
} from 'azure-devops-node-api/interfaces/GitInterfaces';
import { PolicyEvaluationStatus } from 'azure-devops-node-api/interfaces/PolicyInterfaces';
import * as vscode from 'vscode';
import { PullRequestPolicyEvaluation } from './interface';
import { PullRequestModel } from './pullRequestModel';
import { AttachedCodeReviewReport, isLowSignalSuggestion, ReviewVerdict } from '../common/codeReviewReport';
import Logger from '../common/logger';
import { isSystemThread } from '../common/timelineEvent';
import { formatError, mapWithConcurrency } from '../common/utils';
import { SETTINGS_NAMESPACE } from '../constants';

const LOG_ID = 'PrDiagnostics';
const ENRICH_CONCURRENCY = 4;

export type PrReadiness = 'ok' | 'warn' | 'fail';

export interface PrChecksSummary {
	passed: number;
	pending: number;
	failed: number;
	total: number;
}

export interface PrReviewSummary {
	verdict: ReviewVerdict;
	openIssues: number;
	reviewedHeadSha?: string;
}

export interface PrDiagnostics {
	readiness: PrReadiness;
	/** The signed-in user's own reviewer vote on this PR (10, 5, 0, -5, -10). */
	myVote: number;
	/** True when PR health outside of the signed-in user's vote is failing (checks, conflicts, policy, blockers, or another reviewer rejecting). */
	externalFailure: boolean;
	unresolvedComments: number;
	totalComments: number;
	/** True when new commits were pushed after the user last viewed this PR or after the latest code review. */
	newPush: boolean;
	/** Count of new comment threads posted since the user last viewed this PR. */
	newComments: number;
	checks: PrChecksSummary;
	review?: PrReviewSummary;
	/**
	 * TODO(pr-importance): Reserved placeholder for upcoming PR-level importance/severity metadata
	 * tags (sortable and filterable in the sidebar and Pull Request Dashboard once the metadata
	 * source is defined).
	 */
	importance?: 'critical' | 'high' | 'medium' | 'low';
	/** True once background or overview enrichment has populated threads/checks/review data. */
	enriched: boolean;
}

interface LastSeenPrState {
	headSha: string;
	totalComments: number;
	seenAt: number;
}

interface CacheRecord {
	fingerprint: string;
	fetchedAt: number;
	diagnostics: PrDiagnostics;
}

const LAST_SEEN_STORAGE_KEY = 'adoWorkbench.prLastSeen.v1';
const cache = new Map<string, CacheRecord>();
const inFlight = new Set<string>();
const storageRef: { memento?: vscode.Memento; lastSeen: Record<string, LastSeenPrState> } = {
	lastSeen: {},
};
const didChangeEmitter = new vscode.EventEmitter<string[]>();

export const onDidChangePrDiagnostics: vscode.Event<string[]> = didChangeEmitter.event;

export function initPrDiagnosticsStorage(memento: vscode.Memento): void {
	storageRef.memento = memento;
	storageRef.lastSeen = memento.get<Record<string, LastSeenPrState>>(LAST_SEEN_STORAGE_KEY, {});
}

function recordLastSeen(prUrl: string, headSha: string, totalComments: number): void {
	if (!headSha) {
		return;
	}
	storageRef.lastSeen = {
		...storageRef.lastSeen,
		[prUrl]: { headSha, totalComments, seenAt: Date.now() },
	};
	void storageRef.memento?.update(LAST_SEEN_STORAGE_KEY, storageRef.lastSeen);
}

function computeActivityDelta(
	pr: PullRequestModel,
	totalComments: number,
	review?: PrReviewSummary,
): { newPush: boolean; newComments: number } {
	const curHeadSha = pr.head?.sha ?? pr.item.lastMergeSourceCommit?.commitId ?? '';
	const seen = storageRef.lastSeen[pr.url];
	const pushSinceSeen = Boolean(seen && curHeadSha && seen.headSha && seen.headSha !== curHeadSha);
	const pushSinceReview = Boolean(
		curHeadSha &&
			review?.reviewedHeadSha &&
			!curHeadSha.startsWith(review.reviewedHeadSha) &&
			!review.reviewedHeadSha.startsWith(curHeadSha),
	);
	const newComments = seen && totalComments > seen.totalComments ? totalComments - seen.totalComments : 0;
	return { newPush: pushSinceSeen || pushSinceReview, newComments };
}

export function clearPrDiagnosticsCache(): void {
	cache.clear();
}

export function computePrFingerprint(pr: PullRequestModel): string {
	const headSha = pr.head?.sha ?? pr.item.lastMergeSourceCommit?.commitId ?? '';
	const mergeStatus = pr.item.mergeStatus ?? 0;
	const votes = (pr.item.reviewers ?? [])
		.map(r => `${r.id ?? r.displayName ?? ''}:${r.vote ?? 0}`)
		.toSorted((a, b) => a.localeCompare(b))
		.join(',');
	return `${headSha}|${mergeStatus}|${votes}`;
}

function getDiagnosticsConfig(): { enabled: boolean; ttlMs: number } {
	const cfg = vscode.workspace.getConfiguration(SETTINGS_NAMESPACE);
	const enabled = cfg.get<boolean>('diagnostics.enabled', true);
	const ttlMinutes = Math.max(0, cfg.get<number>('diagnostics.cacheTtlMinutes', 5));
	return { enabled, ttlMs: ttlMinutes * 60 * 1000 };
}

function computeReadiness(
	pr: PullRequestModel,
	unresolvedComments: number,
	checks: PrChecksSummary,
	review?: PrReviewSummary,
): PrReadiness {
	const mergeStatus = pr.item.mergeStatus;
	const reviewers = pr.item.reviewers ?? [];
	const hasRejected = reviewers.some(r => (r.vote ?? 0) <= -10);

	// Strict priority: Red (fail) > Yellow (warn) > Green (ok)
	if (
		hasRejected ||
		checks.failed > 0 ||
		review?.verdict === 'blockers' ||
		mergeStatus === PullRequestAsyncStatus.Conflicts ||
		mergeStatus === PullRequestAsyncStatus.RejectedByPolicy
	) {
		return 'fail';
	}
	const hasWaiting = reviewers.some(r => r.vote === -5);
	const hasRequiredPending = reviewers.some(r => r.isRequired && (r.vote ?? 0) <= 0);
	if (
		hasWaiting ||
		hasRequiredPending ||
		pr.isDraft ||
		checks.pending > 0 ||
		unresolvedComments > 0 ||
		review?.verdict === 'warnings'
	) {
		return 'warn';
	}
	return 'ok';
}

function summarizeThreads(threads: readonly GitPullRequestCommentThread[]): {
	unresolved: number;
	total: number;
} {
	let unresolved = 0;
	let total = 0;
	for (const t of threads) {
		if (t.isDeleted || isSystemThread(t)) {
			continue;
		}
		const hasUserComment = (t.comments ?? []).some(c => !c.isDeleted && Boolean(c.content?.trim()));
		if (!hasUserComment) {
			continue;
		}
		total++;
		if (t.status === CommentThreadStatus.Active || t.status === CommentThreadStatus.Pending) {
			unresolved++;
		}
	}
	return { unresolved, total };
}

function classifyPolicyStatus(status: PolicyEvaluationStatus | undefined): 'passed' | 'failed' | 'pending' | undefined {
	if (status === PolicyEvaluationStatus.Approved) {
		return 'passed';
	}
	if (status === PolicyEvaluationStatus.Rejected || status === PolicyEvaluationStatus.Broken) {
		return 'failed';
	}
	if (status === PolicyEvaluationStatus.Queued || status === PolicyEvaluationStatus.Running) {
		return 'pending';
	}
	return undefined;
}

function summarizePolicies(policies: readonly PullRequestPolicyEvaluation[] | undefined): PrChecksSummary {
	const counts = { passed: 0, pending: 0, failed: 0 };
	const items = policies ?? [];
	for (const p of items) {
		const bucket = classifyPolicyStatus(p.status);
		if (bucket) {
			counts[bucket]++;
		}
	}
	return { ...counts, total: counts.passed + counts.pending + counts.failed };
}

function summarizeReview(reports: readonly AttachedCodeReviewReport[] | undefined): PrReviewSummary | undefined {
	if (!reports || reports.length === 0) {
		return undefined;
	}
	const latest = reports[0].report;
	const openIssues = latest.findings.filter(f => !isLowSignalSuggestion(f)).length;
	return { verdict: latest.verdict, openIssues, reviewedHeadSha: latest.head_sha };
}

function getMyVote(pr: PullRequestModel): number {
	const currentUserId = pr.azdoRepository.azdo?.authenticatedUser?.id?.toLowerCase();
	if (!currentUserId) {
		return 0;
	}
	const match = (pr.item.reviewers ?? []).find(r => r.id?.toLowerCase() === currentUserId);
	return match?.vote ?? 0;
}

function computeExternalFailure(
	pr: PullRequestModel,
	checks: PrChecksSummary,
	review?: PrReviewSummary,
): boolean {
	const mergeStatus = pr.item.mergeStatus;
	if (
		checks.failed > 0 ||
		review?.verdict === 'blockers' ||
		mergeStatus === PullRequestAsyncStatus.Conflicts ||
		mergeStatus === PullRequestAsyncStatus.RejectedByPolicy
	) {
		return true;
	}
	const currentUserId = pr.azdoRepository.azdo?.authenticatedUser?.id?.toLowerCase();
	return (pr.item.reviewers ?? []).some(
		r => (r.vote ?? 0) <= -10 && (!currentUserId || r.id?.toLowerCase() !== currentUserId),
	);
}

/**
 * Computes free, zero-API-call baseline diagnostics directly from the PR list payload.
 */
export function computeBasePrDiagnostics(pr: PullRequestModel): PrDiagnostics {
	const checks: PrChecksSummary = { passed: 0, pending: 0, failed: 0, total: 0 };
	const { newPush } = computeActivityDelta(pr, 0);
	return {
		readiness: computeReadiness(pr, 0, checks),
		myVote: getMyVote(pr),
		externalFailure: computeExternalFailure(pr, checks),
		unresolvedComments: 0,
		totalComments: 0,
		newPush,
		newComments: 0,
		checks,
		enriched: false,
	};
}

/**
 * Returns the latest cached enriched diagnostics for `pr` if still valid for its fingerprint,
 * otherwise returns the free baseline diagnostics from the PR list payload.
 */
export function getPrDiagnostics(pr: PullRequestModel): PrDiagnostics {
	const rec = cache.get(pr.url);
	if (rec && rec.fingerprint === computePrFingerprint(pr)) {
		return rec.diagnostics;
	}
	return computeBasePrDiagnostics(pr);
}

/**
 * Free write-through called by PullRequestOverviewPanel whenever a PR is opened/refreshed,
 * reusing the threads, policies, and structured review reports it already fetched.
 */
export function seedPrDiagnosticsFromOverview(
	pr: PullRequestModel,
	threads: readonly GitPullRequestCommentThread[],
	policies: readonly PullRequestPolicyEvaluation[] | undefined,
	reviewReports: readonly AttachedCodeReviewReport[] | undefined,
): PrDiagnostics {
	const commentStats = summarizeThreads(threads);
	const checks = summarizePolicies(policies);
	const review = summarizeReview(reviewReports);
	const curHeadSha = pr.head?.sha ?? pr.item.lastMergeSourceCommit?.commitId ?? '';
	// Opening the PR marks the current head SHA and comment count as seen.
	recordLastSeen(pr.url, curHeadSha, commentStats.total);
	const activity = computeActivityDelta(pr, commentStats.total, review);
	const diagnostics: PrDiagnostics = {
		readiness: computeReadiness(pr, commentStats.unresolved, checks, review),
		myVote: getMyVote(pr),
		externalFailure: computeExternalFailure(pr, checks, review),
		unresolvedComments: commentStats.unresolved,
		totalComments: commentStats.total,
		newPush: activity.newPush,
		newComments: 0,
		checks,
		review,
		enriched: true,
	};
	cache.set(pr.url, {
		fingerprint: computePrFingerprint(pr),
		fetchedAt: Date.now(),
		diagnostics,
	});
	didChangeEmitter.fire([pr.url]);
	return diagnostics;
}

function needsFetch(pr: PullRequestModel, ttlMs: number, force: boolean): boolean {
	if (pr.item.status !== PullRequestStatus.Active) {
		return false;
	}
	if (inFlight.has(pr.url)) {
		return false;
	}
	if (force) {
		return true;
	}
	const rec = cache.get(pr.url);
	if (!rec) {
		return true;
	}
	if (rec.fingerprint !== computePrFingerprint(pr)) {
		return true;
	}
	// ttlMs === 0 means manual/change-only invalidation (no periodic expiry).
	if (ttlMs > 0 && Date.now() - rec.fetchedAt > ttlMs) {
		return true;
	}
	return false;
}

async function fetchOnePrDiagnostics(pr: PullRequestModel): Promise<boolean> {
	inFlight.add(pr.url);
	try {
		const [rawThreads, rawPolicies] = await Promise.all([
			pr.getAllActiveThreadsBetweenAllIterations().catch(() => [] as GitPullRequestCommentThread[]),
			pr.getPolicyEvaluations().catch((): PullRequestPolicyEvaluation[] | undefined => undefined),
		]);
		const threads = rawThreads ?? [];
		const reviewReports = await pr.getCodeReviewReports(threads).catch(() => []);
		const commentStats = summarizeThreads(threads);
		const checks = summarizePolicies(rawPolicies);
		const review = summarizeReview(reviewReports);
		const activity = computeActivityDelta(pr, commentStats.total, review);
		const diagnostics: PrDiagnostics = {
			readiness: computeReadiness(pr, commentStats.unresolved, checks, review),
			myVote: getMyVote(pr),
			externalFailure: computeExternalFailure(pr, checks, review),
			unresolvedComments: commentStats.unresolved,
			totalComments: commentStats.total,
			newPush: activity.newPush,
			newComments: activity.newComments,
			checks,
			review,
			enriched: true,
		};
		cache.set(pr.url, {
			fingerprint: computePrFingerprint(pr),
			fetchedAt: Date.now(),
			diagnostics,
		});
		return true;
	} catch (e) {
		Logger.debug(`Diagnostics fetch failed for PR #${pr.getPullRequestId()}: ${formatError(e)}`, LOG_ID);
		return false;
	} finally {
		inFlight.delete(pr.url);
	}
}

/**
 * Progressively enriches active PRs with bounded concurrency (4) and fires `onDidChangePrDiagnostics`
 * once completed so sidebar decorations, avatar overlays, and Dashboard pills update smoothly.
 */
export async function enrichPrDiagnostics(
	prs: readonly PullRequestModel[],
	options?: { force?: boolean },
): Promise<void> {
	const { enabled, ttlMs } = getDiagnosticsConfig();
	if (!enabled) {
		return;
	}
	const force = Boolean(options?.force);
	const targets = prs.filter(pr => needsFetch(pr, ttlMs, force));
	if (targets.length === 0) {
		return;
	}
	const updatedUrls: string[] = [];
	await mapWithConcurrency(targets, ENRICH_CONCURRENCY, async pr => {
		const ok = await fetchOnePrDiagnostics(pr);
		if (ok) {
			updatedUrls.push(pr.url);
		}
	});
	if (updatedUrls.length > 0) {
		didChangeEmitter.fire(updatedUrls);
	}
}

export function formatDiagnosticsSummaryLine(diag: PrDiagnostics): string {
	const bits: string[] = [];
	if (diag.checks.total > 0) {
		if (diag.checks.failed > 0) {
			bits.push(`Checks: ${diag.checks.failed} failed (${diag.checks.passed}/${diag.checks.total} passed)`);
		} else if (diag.checks.pending > 0) {
			bits.push(`Checks: ${diag.checks.pending} pending (${diag.checks.passed}/${diag.checks.total} passed)`);
		} else {
			bits.push(`Checks: ${diag.checks.passed}/${diag.checks.total} passed`);
		}
	}
	if (diag.totalComments > 0) {
		bits.push(
			diag.unresolvedComments > 0
				? `Comments: ${diag.unresolvedComments} open (${diag.totalComments} total)`
				: `Comments: all ${diag.totalComments} resolved`,
		);
	}
	if (diag.newPush) {
		bits.push('New push since last viewed/reviewed');
	}
	if (diag.newComments > 0) {
		bits.push(`+${diag.newComments} new comment thread(s)`);
	}
	if (diag.review) {
		bits.push(
			diag.review.openIssues > 0
				? `Code review: ${diag.review.verdict} (${diag.review.openIssues} open)`
				: `Code review: ${diag.review.verdict}`,
		);
	}
	return bits.join(' · ');
}
