/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

export interface PrPromptContext {
	readonly prId: number;
	readonly title: string;
	readonly repository: string;
	readonly sourceBranch: string;
	readonly targetBranch: string;
	readonly url: string;
}

export const DEFAULT_REVIEW_PROMPT =
	'Review Azure DevOps Pull Request !{prId} ("{title}") in repository `{repository}` (`{sourceBranch}` -> `{targetBranch}`). ' +
	'Use #ado_get_pull_request, #ado_get_pr_diff, #ado_get_pr_threads, and #ado_get_pr_work_items to inspect the changes, ' +
	'existing discussion, and linked work items. Summarize blockers, warnings, and suggestions clearly, and ask before posting ' +
	'comments (#ado_post_pr_comment), casting a vote (#ado_vote_pr), or attaching a structured review report (#ado_attach_review_report).';

export const DEFAULT_FIX_PROMPT =
	'Address feedback and failing checks on Azure DevOps Pull Request !{prId} ("{title}") in repository `{repository}` (`{sourceBranch}` -> `{targetBranch}`). ' +
	'Use #ado_get_pull_request, #ado_get_pr_threads (with onlyUnresolved=true), #ado_get_pr_policies, and #ado_get_pr_diff to inspect ' +
	'unresolved review comments and failing branch policies. Propose and implement fixes locally, run verification, and ask before ' +
	'replying (#ado_post_pr_comment) or resolving threads (#ado_resolve_pr_thread).';

const PLACEHOLDER_RE = /\{(prId|title|repository|sourceBranch|targetBranch|url)\}/g;

/**
 * Renders an AI prompt template by substituting supported `{placeholder}` tokens in a single pass
 * so values containing braces are never re-expanded.
 */
export function renderAiPrompt(template: string, ctx: PrPromptContext): string {
	const values: Record<string, string> = {
		prId: String(ctx.prId),
		title: ctx.title,
		repository: ctx.repository,
		sourceBranch: ctx.sourceBranch,
		targetBranch: ctx.targetBranch,
		url: ctx.url,
	};
	return template.replaceAll(PLACEHOLDER_RE, (_, key: string) => values[key] ?? '');
}
