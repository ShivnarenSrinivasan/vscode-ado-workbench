/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { PullRequestAsyncStatus } from 'azure-devops-node-api/interfaces/GitInterfaces';
import * as vscode from 'vscode';
import { PullRequestModel } from '../../azdo/pullRequestModel';

const DESCRIPTION_EXCERPT_LIMIT = 220;

interface CachedTooltipEntry {
	fingerprint: string;
	tooltip: vscode.MarkdownString;
}

const tooltipCache = new Map<string, CachedTooltipEntry>();

export function clearPullRequestTooltipCache(): void {
	tooltipCache.clear();
}

function stripHtmlTags(input: string): string {
	let out = '';
	let inTag = false;
	for (const ch of input) {
		if (ch === '<') {
			inTag = true;
			out += ' ';
		} else if (ch === '>') {
			inTag = false;
		} else if (!inTag) {
			out += ch;
		}
	}
	return out;
}

function summarizeDescription(description: string | undefined): string {
	if (!description) {
		return '';
	}
	const plain = stripHtmlTags(description).replaceAll(/\s+/g, ' ').trim();
	if (plain.length <= DESCRIPTION_EXCERPT_LIMIT) {
		return plain;
	}
	return `${plain.slice(0, DESCRIPTION_EXCERPT_LIMIT).trimEnd()}...`;
}

function summarizeReviewStatus(pr: PullRequestModel): string {
	const reviewers = pr.item.reviewers ?? [];
	const votes = new Set(reviewers.map(r => r.vote ?? 0));
	const parts: string[] = [];

	if (votes.has(-10)) {
		parts.push('Rejected');
	} else if (votes.has(-5)) {
		parts.push('Waiting for author');
	} else if (votes.has(10)) {
		parts.push('Approved');
	} else if (votes.has(5)) {
		parts.push('Approved with suggestions');
	} else {
		parts.push('Review required');
	}

	if (pr.item.mergeStatus === PullRequestAsyncStatus.Conflicts) {
		parts.push('Merge conflicts');
	} else if (pr.item.mergeStatus === PullRequestAsyncStatus.RejectedByPolicy) {
		parts.push('Blocked by policy');
	}

	if (pr.item.autoCompleteSetBy) {
		parts.push('Auto-complete enabled');
	}

	return parts.join(' • ');
}

function formatCreatedDate(date: Date | string | undefined): string | undefined {
	if (!date) {
		return undefined;
	}
	const parsed = date instanceof Date ? date : new Date(date);
	if (Number.isNaN(parsed.getTime())) {
		return undefined;
	}
	return parsed.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

function buildFingerprint(pr: PullRequestModel, repoLabel?: string): string {
	const reviewers = (pr.item.reviewers ?? [])
		.map(r => `${r.id ?? r.uniqueName ?? ''}:${r.vote ?? 0}`)
		.join(',');
	const labels = (pr.item.labels ?? [])
		.filter(l => l.active !== false && l.name)
		.map(l => l.name)
		.join(',');
	return JSON.stringify([
		repoLabel ?? '',
		pr.item.title ?? '',
		pr.item.description ?? '',
		pr.isDraft,
		pr.item.mergeStatus ?? '',
		Boolean(pr.item.autoCompleteSetBy),
		reviewers,
		labels,
	]);
}

export function buildPullRequestTooltip(
	pr: PullRequestModel,
	repoLabel?: string,
	isCurrentBranch: boolean = false,
): vscode.MarkdownString {
	const prId = pr.getPullRequestId();
	const cacheKey = `${pr.url}#${repoLabel ?? ''}#${isCurrentBranch ? '1' : '0'}`;
	const fingerprint = buildFingerprint(pr, repoLabel);
	const cached = tooltipCache.get(cacheKey);
	if (cached && cached.fingerprint === fingerprint) {
		return cached.tooltip;
	}

	const project = pr.item.repository?.project?.name;
	const repoName = repoLabel ?? pr.item.repository?.name ?? pr.remote.repositoryName;
	const repoHeader = project && repoName ? `${project}/${repoName}` : repoName;
	const author = pr.item.createdBy?.displayName || pr.item.createdBy?.uniqueName || 'Unknown';
	const created = formatCreatedDate(pr.item.creationDate);

	const headerParts = [repoHeader ? `**${repoHeader}**` : undefined, author, created ? `on ${created}` : undefined].filter(
		(part): part is string => Boolean(part),
	);
	if (isCurrentBranch) {
		headerParts.unshift('$(check) Current Branch');
	}

	const draftPrefix = pr.isDraft ? '**[DRAFT]** ' : '';
	const title = pr.item.title ?? '';
	const excerpt = summarizeDescription(pr.item.description);
	const statusSummary = summarizeReviewStatus(pr);
	const labels = (pr.item.labels ?? [])
		.filter(l => l.active !== false && l.name)
		.map(l => `\`${l.name}\``);

	const md = new vscode.MarkdownString(undefined, true);
	md.isTrusted = false;
	md.appendMarkdown(`${headerParts.join(' • ')}\n\n`);
	md.appendMarkdown(`$(git-pull-request) ${draftPrefix}**${title}** #${prId}\n\n`);
	if (excerpt) {
		md.appendMarkdown(`${excerpt}\n\n`);
	}
	md.appendMarkdown(`*${statusSummary}*`);
	if (labels.length > 0) {
		md.appendMarkdown(`\n\n$(tag) ${labels.join(' ')}`);
	}

	tooltipCache.set(cacheKey, { fingerprint, tooltip: md });
	return md;
}
