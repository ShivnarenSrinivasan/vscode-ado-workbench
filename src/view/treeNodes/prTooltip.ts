/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { PullRequestAsyncStatus } from 'azure-devops-node-api/interfaces/GitInterfaces';
import * as vscode from 'vscode';
import { getCachedPrWorkItems } from '../../azdo/prWorkItemEnrichment';
import { PullRequestModel } from '../../azdo/pullRequestModel';

const DESCRIPTION_EXCERPT_LIMIT = 200;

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

function stripMarkdownLinks(input: string): string {
	let out = '';
	let i = 0;
	while (i < input.length) {
		const isImage = input[i] === '!' && input[i + 1] === '[';
		if (isImage || input[i] === '[') {
			const labelStart = i + (isImage ? 2 : 1);
			const labelEnd = input.indexOf(']', labelStart);
			if (labelEnd !== -1 && input[labelEnd + 1] === '(') {
				const urlEnd = input.indexOf(')', labelEnd + 2);
				if (urlEnd !== -1) {
					out += input.slice(labelStart, labelEnd);
					i = urlEnd + 1;
					continue;
				}
			}
		}
		out += input[i];
		i++;
	}
	return out;
}

// Flattens Markdown (headings, lists, blockquotes, links, images, emphasis, code fences) into clean
// plain text so a PR body starting with `## Summary\n...` never renders the entire excerpt as an H2.
function flattenMarkdownToPlainText(input: string): string {
	const lines = stripHtmlTags(input)
		.replaceAll('\r\n', '\n')
		.split('\n')
		.map(line =>
			line
				.trim()
				.replace(/^#{1,6}\s+/, '')
				.replace(/^>\s*/, '')
				.replace(/^[-*+]\s+/, '')
				.replace(/^\d+\.\s+/, '')
				.replace(/^```.*$/, ''),
		)
		.filter(line => line.length > 0 && !/^[-*_]{3,}$/.test(line));

	return stripMarkdownLinks(lines.join(' '))
		.replaceAll(/[*_~`]+/g, '')
		.replaceAll(/\s+/g, ' ')
		.trim();
}

function escapeMarkdownText(text: string): string {
	return text.replaceAll(/([\\`*_{}[\]()#+\-.!|>])/g, String.raw`\$1`);
}

function linkifyWorkItemRefs(escapedText: string, workItemBaseUrl: string | undefined): string {
	if (!workItemBaseUrl) {
		return escapedText;
	}
	// Match `AB\#12345` or standalone `\#12345` (escaped by escapeMarkdownText) and turn them into clickable ADO work item links.
	return escapedText.replaceAll(/(^|\s)(?:AB)?\\#(\d+)\b/g, (_match, prefix: string, id: string) => {
		return `${prefix}[#${id}](${workItemBaseUrl}/${id})`;
	});
}

function summarizeDescription(description: string | undefined, workItemBaseUrl: string | undefined): string {
	if (!description) {
		return '';
	}
	const plain = flattenMarkdownToPlainText(description);
	const truncated =
		plain.length <= DESCRIPTION_EXCERPT_LIMIT ? plain : `${plain.slice(0, DESCRIPTION_EXCERPT_LIMIT).trimEnd()}...`;
	return linkifyWorkItemRefs(escapeMarkdownText(truncated), workItemBaseUrl);
}

function deriveRepoWebUrl(pr: PullRequestModel): string | undefined {
	if (pr.item.repository?.webUrl) {
		return pr.item.repository.webUrl;
	}
	if (pr.url) {
		const idx = pr.url.indexOf('/pullrequest/');
		if (idx > 0) {
			return pr.url.slice(0, idx);
		}
	}
	return undefined;
}

function deriveWorkItemBaseUrl(repoWebUrl: string | undefined): string | undefined {
	if (!repoWebUrl) {
		return undefined;
	}
	const gitIdx = repoWebUrl.indexOf('/_git/');
	if (gitIdx > 0) {
		return `${repoWebUrl.slice(0, gitIdx)}/_workitems/edit`;
	}
	return undefined;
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

function formatWorkItemFooter(prUrl: string, workItemBaseUrl: string | undefined): string | undefined {
	const cachedWorkItems = getCachedPrWorkItems(prUrl);
	if (!cachedWorkItems || cachedWorkItems.length === 0) {
		return undefined;
	}
	const wiLinks = cachedWorkItems.slice(0, 5).map(wi => {
		const priorityBadge = wi.priority === undefined ? '' : ` P${wi.priority}`;
		const label = `${wi.type} #${wi.id}${priorityBadge}`;
		return workItemBaseUrl ? `[${label}](${workItemBaseUrl}/${wi.id})` : `\`${label}\``;
	});
	return `\n\n$(issues) ${wiLinks.join(' • ')}`;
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
	const repoWebUrl = deriveRepoWebUrl(pr);
	const workItemBaseUrl = deriveWorkItemBaseUrl(repoWebUrl);
	const prWebUrl = pr.url;
	const author = pr.item.createdBy?.displayName || pr.item.createdBy?.uniqueName || 'Unknown';
	const created = formatCreatedDate(pr.item.creationDate);

	let linkedRepoHeader: string | undefined;
	if (repoHeader && repoWebUrl) {
		linkedRepoHeader = `[${repoHeader}](${repoWebUrl})`;
	} else if (repoHeader) {
		linkedRepoHeader = `**${repoHeader}**`;
	}
	const headerParts = [linkedRepoHeader, author, created ? `on ${created}` : undefined].filter((part): part is string =>
		Boolean(part),
	);
	if (isCurrentBranch) {
		headerParts.unshift('$(check) Current Branch');
	}

	const draftPrefix = pr.isDraft ? '**[DRAFT]** ' : '';
	const title = escapeMarkdownText(pr.item.title ?? '');
	const prNumberLink = prWebUrl ? `[#${prId}](${prWebUrl})` : `#${prId}`;
	const excerpt = summarizeDescription(pr.item.description, workItemBaseUrl);
	const statusSummary = summarizeReviewStatus(pr);
	const labels = (pr.item.labels ?? [])
		.filter(l => l.active !== false && l.name)
		.map(l => `\`${l.name}\``);

	const md = new vscode.MarkdownString(undefined, true);
	md.supportHtml = true;
	md.isTrusted = false;
	md.appendMarkdown(`${headerParts.join(' • ')}\n\n`);
	md.appendMarkdown(`$(git-pull-request) ${draftPrefix}**${title}** ${prNumberLink}\n\n`);
	if (excerpt) {
		md.appendMarkdown(`${excerpt}\n\n`);
	}
	md.appendMarkdown(`*${statusSummary}*`);
	const wiFooter = formatWorkItemFooter(pr.url, workItemBaseUrl);
	if (wiFooter) {
		md.appendMarkdown(wiFooter);
	}
	if (labels.length > 0) {
		md.appendMarkdown(`\n\n$(tag) ${labels.join(' ')}`);
	}

	tooltipCache.set(cacheKey, { fingerprint, tooltip: md });
	return md;
}
