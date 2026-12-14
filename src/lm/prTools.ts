/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Readable } from 'stream';
import {
	CommentThreadStatus,
	PullRequestAsyncStatus,
	PullRequestStatus,
} from 'azure-devops-node-api/interfaces/GitInterfaces';
import { PolicyEvaluationStatus } from 'azure-devops-node-api/interfaces/PolicyInterfaces';
import { WorkItem } from 'azure-devops-node-api/interfaces/WorkItemTrackingInterfaces';
import * as vscode from 'vscode';
import { DEFAULT_FIX_PROMPT, DEFAULT_REVIEW_PROMPT, PrPromptContext, renderAiPrompt } from './aiPrompts';
import { PullRequestVote } from '../azdo/interface';
import { PullRequestModel } from '../azdo/pullRequestModel';
import { PullRequestOverviewPanel } from '../azdo/pullRequestOverview';
import { RepositoriesManager } from '../azdo/repositoriesManager';
import { AzdoWorkItem } from '../azdo/workItem';
import { parseCodeReviewReport } from '../common/codeReviewReport';
import { parseSingleDiffAzdo } from '../common/diffHunk';
import { InMemFileChange } from '../common/file';
import Logger from '../common/logger';
import { isSystemThread } from '../common/timelineEvent';
import { formatError } from '../common/utils';
import { SETTINGS_NAMESPACE } from '../constants';

const LOG_ID = 'PrLanguageModelTools';
const MAX_DIFF_CHARS = 60_000;

interface PrTargetInput {
	pullRequestId?: number;
	repository?: string;
}

interface GetPrDiffInput extends PrTargetInput {
	filePath?: string;
	maxFiles?: number;
}

interface GetPrThreadsInput extends PrTargetInput {
	onlyUnresolved?: boolean;
}

interface PostPrCommentInput extends PrTargetInput {
	content: string;
	threadId?: number;
	filePath?: string;
	line?: number;
	endLine?: number;
	side?: 'right' | 'left';
}

interface ResolvePrThreadInput extends PrTargetInput {
	threadId: number;
	status: 'fixed' | 'active' | 'wontFix' | 'closed' | 'byDesign';
}

interface VotePrInput extends PrTargetInput {
	vote: 'approve' | 'approveWithSuggestions' | 'waitForAuthor' | 'reject' | 'reset';
}

interface AttachReviewReportInput extends PrTargetInput {
	reportJson: string;
	fileName?: string;
	summaryComment?: string;
	resolveIfClean?: boolean;
}

function jsonResult(data: unknown): vscode.LanguageModelToolResult {
	return new vscode.LanguageModelToolResult([new vscode.LanguageModelTextPart(JSON.stringify(data, null, 2))]);
}

function prStatusLabel(status?: PullRequestStatus): string {
	switch (status) {
		case PullRequestStatus.Active:
			return 'Active';
		case PullRequestStatus.Completed:
			return 'Completed';
		case PullRequestStatus.Abandoned:
			return 'Abandoned';
		default:
			return 'Unknown';
	}
}

function threadStatusLabel(status?: CommentThreadStatus): string {
	switch (status) {
		case CommentThreadStatus.Active:
			return 'Active';
		case CommentThreadStatus.Fixed:
			return 'Resolved';
		case CommentThreadStatus.WontFix:
			return "Won't Fix";
		case CommentThreadStatus.Closed:
			return 'Closed';
		case CommentThreadStatus.ByDesign:
			return 'By Design';
		case CommentThreadStatus.Pending:
			return 'Pending';
		default:
			return 'Unknown';
	}
}

function mapThreadStatusInput(status: ResolvePrThreadInput['status']): CommentThreadStatus {
	switch (status) {
		case 'fixed':
			return CommentThreadStatus.Fixed;
		case 'active':
			return CommentThreadStatus.Active;
		case 'wontFix':
			return CommentThreadStatus.WontFix;
		case 'closed':
			return CommentThreadStatus.Closed;
		case 'byDesign':
			return CommentThreadStatus.ByDesign;
	}
}

function mapVoteInput(vote: VotePrInput['vote']): { value: PullRequestVote; label: string } {
	switch (vote) {
		case 'approve':
			return { value: PullRequestVote.APPROVED, label: 'Approve (+10)' };
		case 'approveWithSuggestions':
			return { value: PullRequestVote.APPROVED_WITH_SUGGESTION, label: 'Approve with suggestions (+5)' };
		case 'waitForAuthor':
			return { value: PullRequestVote.WAITING_FOR_AUTHOR, label: 'Wait for author (-5)' };
		case 'reject':
			return { value: PullRequestVote.REJECTED, label: 'Reject (-10)' };
		case 'reset':
			return { value: PullRequestVote.NO_VOTE, label: 'Reset vote (0)' };
	}
}

function matchesRepoFilter(pr: PullRequestModel, repoFilter: string | undefined): boolean {
	return !repoFilter || pr.remote.repositoryName.toLowerCase().includes(repoFilter);
}

async function resolvePullRequestById(
	reposManager: RepositoriesManager,
	pullRequestId: number,
	repoFilter: string | undefined,
): Promise<PullRequestModel | undefined> {
	const openPanel = PullRequestOverviewPanel.panels.get(pullRequestId);
	if (openPanel && matchesRepoFilter(openPanel.getPullRequest(), repoFilter)) {
		return openPanel.getPullRequest();
	}
	for (const fm of reposManager.folderManagers) {
		const matchingRepos = fm.azdoRepositories.filter(
			r => !repoFilter || r.remote.repositoryName.toLowerCase().includes(repoFilter),
		);
		for (const azdoRepo of matchingRepos) {
			const resolved = await fm
				.resolvePullRequest(azdoRepo.remote.owner, azdoRepo.remote.repositoryName, pullRequestId)
				.catch((): PullRequestModel | undefined => undefined);
			if (resolved) {
				return resolved;
			}
		}
	}
	return undefined;
}

async function resolveTargetPullRequest(
	reposManager: RepositoriesManager,
	input: PrTargetInput,
): Promise<PullRequestModel> {
	const repoFilter = input.repository?.trim().toLowerCase();
	if (typeof input.pullRequestId === 'number' && Number.isSafeInteger(input.pullRequestId) && input.pullRequestId > 0) {
		const found = await resolvePullRequestById(reposManager, input.pullRequestId, repoFilter);
		if (found) {
			return found;
		}
		throw new Error(`Could not find Azure DevOps Pull Request !${input.pullRequestId} in this workspace.`);
	}

	const activeOverviewPr = PullRequestOverviewPanel.getActivePullRequest();
	if (activeOverviewPr && matchesRepoFilter(activeOverviewPr, repoFilter)) {
		return activeOverviewPr;
	}

	const checkedOut = reposManager.folderManagers
		.map(fm => fm.activePullRequest)
		.find((pr): pr is PullRequestModel => Boolean(pr && matchesRepoFilter(pr, repoFilter)));
	if (checkedOut) {
		return checkedOut;
	}

	throw new Error(
		'No active or open Azure DevOps Pull Request found. Pass `pullRequestId` explicitly or open a PR in Azure DevOps Workbench.',
	);
}

export async function launchPullRequestAiChat(pr: PullRequestModel, action: 'review' | 'fix'): Promise<void> {
	const cfg = vscode.workspace.getConfiguration(SETTINGS_NAMESPACE);
	const settingKey = action === 'review' ? 'ai.reviewPrompt' : 'ai.fixPrompt';
	const fallback = action === 'review' ? DEFAULT_REVIEW_PROMPT : DEFAULT_FIX_PROMPT;
	const rawTemplate = cfg.get<string>(settingKey, '').trim() || fallback;

	const ctx: PrPromptContext = {
		prId: pr.getPullRequestId(),
		title: pr.item.title ?? `Pull Request #${pr.getPullRequestId()}`,
		repository: pr.remote.repositoryName,
		sourceBranch: pr.head?.ref ?? pr.item.sourceRefName?.replace(/^refs\/heads\//, '') ?? '',
		targetBranch: pr.base?.ref ?? pr.item.targetRefName?.replace(/^refs\/heads\//, '') ?? '',
		url: pr.url,
	};

	const query = renderAiPrompt(rawTemplate, ctx);
	try {
		await vscode.commands.executeCommand('workbench.action.chat.open', {
			query,
			mode: 'agent',
		});
	} catch (e) {
		Logger.appendLine(`Failed to open Copilot Chat for PR !${ctx.prId}: ${formatError(e)}`, LOG_ID);
		void vscode.window.showWarningMessage(
			'Could not open Copilot Chat. Make sure GitHub Copilot Chat is installed and enabled.',
		);
	}
}

export function registerPullRequestLanguageModelTools(
	context: vscode.ExtensionContext,
	reposManager: RepositoriesManager,
	workItemService: AzdoWorkItem,
): void {
	if (typeof vscode.lm?.registerTool !== 'function') {
		Logger.appendLine('vscode.lm.registerTool is unavailable in this host; skipping LM tools registration.', LOG_ID);
		return;
	}

	// 1. Read PR metadata & changed file list
	context.subscriptions.push(
		vscode.lm.registerTool<PrTargetInput>('adoWorkbench_getPullRequest', {
			async invoke(options) {
				const pr = await resolveTargetPullRequest(reposManager, options.input ?? {});
				const files = (await pr.getFileChangesInfo().catch(() => [])) ?? [];
				return jsonResult({
					id: pr.getPullRequestId(),
					title: pr.item.title,
					description: pr.item.description ?? '',
					status: prStatusLabel(pr.item.status),
					isDraft: Boolean(pr.isDraft),
					mergeStatus: PullRequestAsyncStatus[pr.item.mergeStatus ?? PullRequestAsyncStatus.NotSet],
					repository: pr.remote.repositoryName,
					project: pr.item.repository?.project?.name ?? pr.remote.owner,
					sourceBranch: pr.head?.ref ?? pr.item.sourceRefName?.replace(/^refs\/heads\//, ''),
					targetBranch: pr.base?.ref ?? pr.item.targetRefName?.replace(/^refs\/heads\//, ''),
					headSha: pr.head?.sha ?? pr.item.lastMergeSourceCommit?.commitId,
					baseSha: pr.base?.sha ?? pr.item.lastMergeTargetCommit?.commitId,
					author: pr.item.createdBy?.displayName,
					url: pr.url,
					reviewers: (pr.item.reviewers ?? []).map(r => ({
						name: r.displayName,
						vote: r.vote ?? 0,
						isRequired: Boolean(r.isRequired),
					})),
					changedFiles: files.map(f => ({
						path: f.filename || f.previous_filename || '',
						previousPath: f.previous_filename,
						status: f.status,
					})),
				});
			},
		}),
	);

	// 2. Read PR diff (full or filtered to a single filePath)
	context.subscriptions.push(
		vscode.lm.registerTool<GetPrDiffInput>('adoWorkbench_getPrDiff', {
			async invoke(options) {
				const input = options.input ?? {};
				const pr = await resolveTargetPullRequest(reposManager, input);
				const files = (await pr.getFileChangesInfo().catch(() => [])) ?? [];
				const targetPath = input.filePath?.replace(/^\/+/, '');
				const filtered = targetPath
					? files.filter(f => (f.filename || f.previous_filename || '').replace(/^\/+/, '') === targetPath)
					: files.slice(0, Math.max(1, Math.min(input.maxFiles ?? 25, 50)));

				const fm = reposManager.folderManagers.find(f =>
					f.azdoRepositories.some(r => r.remote.repositoryName === pr.remote.repositoryName),
				);
				const repo = fm?.repository;
				const baseSha = pr.mergeBase ?? pr.base?.sha ?? pr.item.lastMergeTargetCommit?.commitId ?? '';

				const diffs: { path: string; status: string; diff: string }[] = [];
				let totalChars = 0;
				let truncated = false;

				for (const f of filtered) {
					if (totalChars >= MAX_DIFF_CHARS) {
						truncated = true;
						break;
					}
					const filePath = f.filename || f.previous_filename || '';
					if (!repo) {
						diffs.push({ path: filePath, status: String(f.status), diff: '(no local repository available for diff)' });
						continue;
					}
					try {
						const parsed = await parseSingleDiffAzdo(f, repo, baseSha);
						const text =
							parsed instanceof InMemFileChange
								? parsed.diffHunks.map(h => h.diffLines.map(l => l.raw).join('\n')).join('\n')
								: '(binary or slim file change)';
						const remaining = MAX_DIFF_CHARS - totalChars;
						const clipped = text.length > remaining ? `${text.slice(0, remaining)}\n... (truncated)` : text;
						totalChars += clipped.length;
						diffs.push({ path: filePath, status: String(f.status), diff: clipped });
					} catch (e) {
						diffs.push({ path: filePath, status: String(f.status), diff: `(failed to load diff: ${formatError(e)})` });
					}
				}

				return jsonResult({
					pullRequestId: pr.getPullRequestId(),
					totalChangedFiles: files.length,
					returnedFiles: diffs.length,
					truncated,
					diffs,
				});
			},
		}),
	);

	// 3. Read PR comment threads
	context.subscriptions.push(
		vscode.lm.registerTool<GetPrThreadsInput>('adoWorkbench_getPrThreads', {
			async invoke(options) {
				const input = options.input ?? {};
				const pr = await resolveTargetPullRequest(reposManager, input);
				const raw = (await pr.getAllActiveThreadsBetweenAllIterations().catch(() => [])) ?? [];
				const threads = raw
					.filter(t => !t.isDeleted && !isSystemThread(t))
					.filter(
						t =>
							!input.onlyUnresolved ||
							t.status === CommentThreadStatus.Active ||
							t.status === CommentThreadStatus.Pending,
					)
					.map(t => ({
						threadId: t.id,
						status: threadStatusLabel(t.status),
						filePath: t.threadContext?.filePath,
						line: t.threadContext?.rightFileStart?.line ?? t.threadContext?.leftFileStart?.line,
						comments: (t.comments ?? [])
							.filter(c => !c.isDeleted)
							.map(c => ({
								id: c.id,
								author: c.author?.displayName,
								publishedDate: c.publishedDate,
								content: c.content ?? '',
							})),
					}));
				return jsonResult({ pullRequestId: pr.getPullRequestId(), count: threads.length, threads });
			},
		}),
	);

	// 4. Read PR branch policies & status checks
	context.subscriptions.push(
		vscode.lm.registerTool<PrTargetInput>('adoWorkbench_getPrPolicies', {
			async invoke(options) {
				const pr = await resolveTargetPullRequest(reposManager, options.input ?? {});
				const [policies, checks] = await Promise.all([
					pr.getPolicyEvaluations().catch(() => []),
					pr.getStatusChecks().catch(() => ({ state: 'pending', statuses: [] })),
				]);
				return jsonResult({
					pullRequestId: pr.getPullRequestId(),
					mergeStatus: PullRequestAsyncStatus[pr.item.mergeStatus ?? PullRequestAsyncStatus.NotSet],
					policies: policies.map(p => ({
						displayName: p.displayName,
						isBlocking: p.isBlocking,
						status: PolicyEvaluationStatus[p.status ?? PolicyEvaluationStatus.NotApplicable],
						detail: p.detail,
					})),
					statusChecks: checks,
				});
			},
		}),
	);

	// 5. Read linked work items
	context.subscriptions.push(
		vscode.lm.registerTool<PrTargetInput>('adoWorkbench_getPrWorkItems', {
			async invoke(options) {
				const pr = await resolveTargetPullRequest(reposManager, options.input ?? {});
				const refs = (await pr.getWorkItemRefs().catch(() => [])) ?? [];
				const ids = refs.map(r => Number(r.id)).filter(id => Number.isSafeInteger(id) && id > 0);
				const items = await Promise.all(
					ids.map(id => workItemService.getWorkItemById(id).catch((): WorkItem | undefined => undefined)),
				);
				const workItems = items
					.filter((w): w is WorkItem => Boolean(w?.id))
					.map(w => ({
						id: w.id,
						type: w.fields?.['System.WorkItemType'],
						title: w.fields?.['System.Title'],
						state: w.fields?.['System.State'],
						assignedTo: (w.fields?.['System.AssignedTo'] as { displayName?: string } | undefined)?.displayName,
						description: w.fields?.['System.Description'],
						acceptanceCriteria: w.fields?.['Microsoft.VSTS.Common.AcceptanceCriteria'],
						url: w._links?.['html']?.['href'],
					}));
				return jsonResult({ pullRequestId: pr.getPullRequestId(), count: workItems.length, workItems });
			},
		}),
	);

	// 6. Write: Post PR comment or reply to an existing thread
	context.subscriptions.push(
		vscode.lm.registerTool<PostPrCommentInput>('adoWorkbench_postPrComment', {
			prepareInvocation(options) {
				const { threadId, filePath, line, pullRequestId } = options.input;
				let target = pullRequestId ? `PR !${pullRequestId}` : 'active PR';
				if (threadId) {
					target = `thread #${threadId} on ${target}`;
				} else if (filePath) {
					const lineSuffix = line ? `:${line}` : '';
					target = `${filePath}${lineSuffix} on ${target}`;
				}
				return {
					invocationMessage: `Posting comment to ${target}`,
					confirmationMessages: {
						title: 'Post Azure DevOps PR Comment',
						message: new vscode.MarkdownString(
							`Post a comment to **${target}**?\n\n> ${options.input.content.slice(0, 240)}`,
						),
					},
				};
			},
			async invoke(options) {
				const input = options.input;
				const pr = await resolveTargetPullRequest(reposManager, input);
				if (input.threadId) {
					const reply = await pr.createCommentOnThread(input.threadId, input.content);
					return jsonResult({ action: 'replied', threadId: input.threadId, commentId: reply?.id });
				}
				if (input.filePath) {
					const normalizedPath = input.filePath.startsWith('/') ? input.filePath : `/${input.filePath}`;
					const thread = await pr.createThread(input.content, {
						filePath: normalizedPath,
						line: input.line ?? 1,
						endLine: input.endLine ?? input.line ?? 1,
						startOffset: 1,
						endOffset: 1,
						isLeft: input.side === 'left',
					});
					return jsonResult({ action: 'created_inline_thread', threadId: thread?.id, filePath: normalizedPath });
				}
				const thread = await pr.createThread(input.content);
				return jsonResult({ action: 'created_pr_thread', threadId: thread?.id });
			},
		}),
	);

	// 7. Write: Resolve / update PR thread status
	context.subscriptions.push(
		vscode.lm.registerTool<ResolvePrThreadInput>('adoWorkbench_resolvePrThread', {
			prepareInvocation(options) {
				return {
					invocationMessage: `Updating thread #${options.input.threadId} to ${options.input.status}`,
					confirmationMessages: {
						title: 'Update PR Thread Status',
						message: new vscode.MarkdownString(
							`Set PR comment thread **#${options.input.threadId}** to **${options.input.status}**?`,
						),
					},
				};
			},
			async invoke(options) {
				const pr = await resolveTargetPullRequest(reposManager, options.input);
				const status = mapThreadStatusInput(options.input.status);
				const updated = await pr.updateThreadStatus(options.input.threadId, status);
				return jsonResult({
					pullRequestId: pr.getPullRequestId(),
					threadId: options.input.threadId,
					status: threadStatusLabel(updated?.status ?? status),
				});
			},
		}),
	);

	// 8. Write: Cast reviewer vote
	context.subscriptions.push(
		vscode.lm.registerTool<VotePrInput>('adoWorkbench_votePr', {
			prepareInvocation(options) {
				const { label } = mapVoteInput(options.input.vote);
				return {
					invocationMessage: `Casting vote: ${label}`,
					confirmationMessages: {
						title: 'Cast Pull Request Vote',
						message: new vscode.MarkdownString(`Cast reviewer vote **${label}** on the pull request?`),
					},
				};
			},
			async invoke(options) {
				const pr = await resolveTargetPullRequest(reposManager, options.input);
				const { value, label } = mapVoteInput(options.input.vote);
				await pr.submitVote(value);
				return jsonResult({ pullRequestId: pr.getPullRequestId(), vote: label });
			},
		}),
	);

	// 9. Write: Validate and attach a structured code-review-report v1 (.json.txt)
	context.subscriptions.push(
		vscode.lm.registerTool<AttachReviewReportInput>('adoWorkbench_attachReviewReport', {
			prepareInvocation(options) {
				const target = options.input.pullRequestId ? `PR !${options.input.pullRequestId}` : 'active PR';
				return {
					invocationMessage: `Attaching code review report to ${target}`,
					confirmationMessages: {
						title: 'Attach Code Review Report',
						message: new vscode.MarkdownString(
							`Upload a structured \`code-review-report\` attachment to **${target}**${
								options.input.summaryComment ? ' and post the summary comment' : ''
							}?`,
						),
					},
				};
			},
			async invoke(options) {
				const input = options.input;
				let parsedJson: unknown;
				try {
					parsedJson = JSON.parse(input.reportJson);
				} catch (e) {
					throw new Error(`Invalid JSON in reportJson: ${formatError(e)}`, { cause: e });
				}
				const validated = parseCodeReviewReport(parsedJson);
				if (!validated) {
					throw new Error('reportJson does not conform to code-review-report v1 schema.');
				}

				const pr = await resolveTargetPullRequest(reposManager, input);
				const azdoRepo = await pr.azdoRepository.ensure();
				const repoId = await azdoRepo.getRepositoryId();
				const git = await azdoRepo.azdo?.connection.getGitApi();
				if (!repoId || !git) {
					throw new Error('Azure DevOps Git API is unavailable.');
				}
				const project = pr.item.repository?.project?.name ?? pr.remote.owner;
				const head7 = (validated.head_sha || 'head').slice(0, 7);
				const stamp = new Date().toISOString().replaceAll(/[:.]/g, '-');
				const rawName = input.fileName?.trim() || `code-review-${stamp}-${head7}.json.txt`;
				// Azure DevOps PR attachments allowlist rejects bare `.json`; always ensure `.json.txt`.
				const fileName = rawName.toLowerCase().endsWith('.json.txt')
					? rawName
					: `${rawName.replace(/\.json$/i, '')}.json.txt`;

				const stream = Readable.from(Buffer.from(JSON.stringify(validated, null, 2), 'utf8'));
				const attachment = await git.createAttachment({}, stream, fileName, repoId, pr.getPullRequestId(), project);

				let threadId: number | undefined;
				if (input.summaryComment?.trim()) {
					const linkLine = attachment?.url
						? `\n\n[Structured review report (${fileName})](${attachment.url})`
						: `\n\nStructured review report: \`${fileName}\``;
					const thread = await pr.createThread(`${input.summaryComment.trim()}${linkLine}`);
					threadId = thread?.id;
					if (threadId && input.resolveIfClean && validated.verdict === 'clean') {
						await pr.updateThreadStatus(threadId, CommentThreadStatus.Fixed);
					}
				}

				return jsonResult({
					pullRequestId: pr.getPullRequestId(),
					fileName,
					attachmentUrl: attachment?.url,
					verdict: validated.verdict,
					threadId,
				});
			},
		}),
	);
}
