/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import path from 'path';
import { Comment, GitPullRequestCommentThread, PullRequestAsyncStatus } from 'azure-devops-node-api/interfaces/GitInterfaces';
import * as vscode from 'vscode';
import { DirectoryTreeNode } from './directoryTreeNode';
import { GitFileChangeNode, InMemFileChangeNode, RemoteFileChangeNode } from './fileChangeNode';
import { buildPullRequestTooltip } from './prTooltip';
import { TreeNode, TreeNodeParent } from './treeNode';
import {
	composeAvatarWithStatusBadge,
	fetchAvatarAsDataUri,
	generateInitialsAvatarDataUri,
	getCachedAvatar,
} from '../../azdo/avatarCache';
import { FolderRepositoryManager } from '../../azdo/folderRepositoryManager';
import { CommentPermissions, CommentWithPermissions, IFileChangeNode } from '../../azdo/interface';
import { formatDiagnosticsSummaryLine, getPrDiagnostics } from '../../azdo/prDiagnosticsService';
import { PullRequestModel } from '../../azdo/pullRequestModel';
import { getPositionFromThread, removeLeadingSlash } from '../../azdo/utils';
import { mapThreadsToBase, mapThreadsToModified } from '../../common/commentingRanges';
import { getZeroBased } from '../../common/diffPositionMapping';
import { GitChangeType, SlimFileChange } from '../../common/file';
import Logger from '../../common/logger';
import { PrAvatarBadgeKind, resolvePrAvatarBadge } from '../../common/statusMeta';
import { fromPRUri, toPRUriAzdo } from '../../common/uri';
import { formatError } from '../../common/utils';
import { SETTINGS_NAMESPACE } from '../../constants';
import { getInMemPRContentProvider, provideDocumentContentForChangeModel } from '../inMemPRContentProvider';
import { PrDiagnosticsDecorationProvider } from '../prDiagnosticsDecorationProvider';
import { PullRequestCommentingRangeProvider } from '../pullRequestCommentingRangeProvider';

/**
 * Thread data is raw data. It should be transformed to GHPRCommentThreads
 * before being sent to VSCode.
 */
export interface ThreadData {
	threadId: number;
	uri: vscode.Uri;
	range: vscode.Range;
	comments: CommentWithPermissions[];
	collapsibleState: vscode.CommentThreadCollapsibleState;
	rawThread: GitPullRequestCommentThread;
}

export function getDocumentThreadDatas(
	uri: vscode.Uri,
	isBase: boolean,
	fileChange: RemoteFileChangeNode | InMemFileChangeNode | GitFileChangeNode,
	matchingComments: GitPullRequestCommentThread[],
	getCommentPermission: (comment: Comment) => CommentPermissions,
): ThreadData[] {
	if (!fileChange || fileChange instanceof RemoteFileChangeNode) {
		return [];
	}

	const threads: ThreadData[] = [];

	const commentsPerBase = isBase ? mapThreadsToBase(matchingComments) : mapThreadsToModified(matchingComments);

	for (const azdoThread of commentsPerBase) {
		const commentAbsolutePosition = getPositionFromThread(azdoThread);

		if (!commentAbsolutePosition || commentAbsolutePosition < 0) {
			continue;
		}

		const pos = new vscode.Position(getZeroBased(commentAbsolutePosition), 0);
		const range = new vscode.Range(pos, pos);

		threads.push({
			threadId: azdoThread.id!,
			uri: uri,
			range,
			comments:
				azdoThread.comments?.map(c => {
					return { comment: c, commentPermissions: getCommentPermission(c) };
				}) ?? [],
			collapsibleState: vscode.CommentThreadCollapsibleState.Expanded,
			rawThread: azdoThread,
		});
	}

	return threads;
}

export class PRNode extends TreeNode {
	static readonly ID = 'PRNode';

	private _fileChanges: (RemoteFileChangeNode | InMemFileChangeNode)[] | undefined;
	private _commentController?: vscode.CommentController;

	private _disposables: vscode.Disposable[] = [];

	private _inMemPRContentProvider?: vscode.Disposable;
	private _avatarFetchTriggered = false;

	private _command!: vscode.Command;
	public commentingRangeProvider: vscode.CommentingRangeProvider;

	public get command(): vscode.Command {
		return this._command;
	}

	public set command(newCommand: vscode.Command) {
		this._command = newCommand;
	}

	constructor(
		public parent: TreeNodeParent,
		private _folderReposManager: FolderRepositoryManager,
		public pullRequestModel: PullRequestModel,
		private _isLocal: boolean,
	) {
		super();
		this.commentingRangeProvider = new PullRequestCommentingRangeProvider(
			pullRequestModel,
			_folderReposManager,
			async () => await this.getFileChanges(),
		);
	}

	// #region Tree
	async getChildren(): Promise<TreeNode[]> {
		Logger.debug(`Fetch children of PRNode #${this.pullRequestModel.getPullRequestId()}`, PRNode.ID);
		try {
			if (this.childrenDisposables && this.childrenDisposables.length) {
				this.childrenDisposables.forEach(dp => dp.dispose());
			}

			if (!this.pullRequestModel.isResolved()) {
				return [];
			}

			this._fileChanges = await this.resolveFileChanges();
			await this.pullRequestModel.getPullRequestFileViewState();

			if (!this._inMemPRContentProvider) {
				this._inMemPRContentProvider = getInMemPRContentProvider().registerTextDocumentContentProvider(
					this.pullRequestModel.getPullRequestId(),
					this.provideDocumentContent.bind(this),
				);
			}

			// Files opened from the tree always diff on the pr_azdo scheme (toPRUriAzdo in
			// resolveFileChanges), and only the PullRequestCommentController covers that scheme. The
			// review manager's ReviewCommentController (registered on checkout) only owns the
			// workspace-file (file:) and review_azdo editors, so a checked-out PR's tree-opened diff
			// showed no comments. Register the pr_azdo controller regardless of checkout state - it
			// filters to pr_azdo editors (getPREditors), so it never double-registers threads on the
			// file:/review_azdo editors the ReviewCommentController owns.
			if (!this._commentController) {
				await this.resolvePRCommentController();
			}

			const result: TreeNode[] = [];
			const layout = vscode.workspace.getConfiguration(SETTINGS_NAMESPACE).get<string>('fileListLayout');
			if (layout === 'tree') {
				// tree view
				const dirNode = new DirectoryTreeNode(this, '');
				this._fileChanges.forEach(f => dirNode.addFile(f));
				dirNode.finalize();
				if (dirNode.label === '') {
					// nothing on the root changed, pull children to parent
					result.push(...dirNode.children);
				} else {
					result.push(dirNode);
				}
			} else {
				// flat view
				result.push(...this._fileChanges);
			}

			this.childrenDisposables = result;
			return result;
		} catch (e) {
			Logger.appendLine(formatError(e));
			return [];
		}
	}

	private async resolvePRCommentController(): Promise<void> {
		await this.pullRequestModel.azdoRepository.ensureCommentsController();
		this._commentController = this.pullRequestModel.azdoRepository.commentsController!;

		this._disposables.push(
			this.pullRequestModel.azdoRepository.commentsHandler!.registerCommentingRangeProvider(
				this.pullRequestModel.getPullRequestId(),
				this.commentingRangeProvider,
			),
		);

		this._disposables.push(
			this.pullRequestModel.azdoRepository.commentsHandler!.registerCommentController(
				this.pullRequestModel.getPullRequestId(),
				this.pullRequestModel,
				this._folderReposManager,
				async () => await this.getFileChanges(),
			),
		);

		this.registerListeners();
	}

	private registerListeners(): void {}

	private async getFileChanges(): Promise<(RemoteFileChangeNode | InMemFileChangeNode)[]> {
		if (!this._fileChanges) {
			this._fileChanges = await this.resolveFileChanges();
		}

		return this._fileChanges;
	}

	private async resolveFileChanges(): Promise<(RemoteFileChangeNode | InMemFileChangeNode)[]> {
		const rawChanges = await this.pullRequestModel.getFileDiffChanges(this._folderReposManager.repository);
		if (rawChanges.length === 0) {
			return [];
		}

		const comments = (await this.pullRequestModel.getAllActiveThreadsBetweenAllIterations()) ?? [];

		return rawChanges.map(change => {
			const headCommit = this.pullRequestModel.head!.sha;
			let fileName = change.fileName;
			// Added files have no previousFileName; reuse the head-side name so the base URI stays
			// resolvable and the content provider can serve its empty base side (#109).
			let parentFileName = change.previousFileName || change.fileName;
			let sha = change.fileSHA;

			if (change.status === GitChangeType.DELETE) {
				fileName = change.previousFileName!; // filename is empty. Used as "label" in treenode
				parentFileName = change.previousFileName!;
				sha = change.previousFileSHA;
			}

			const headFilePath = path.resolve(this._folderReposManager.repository.rootUri.fsPath, removeLeadingSlash(fileName));
			const parentFilePath = path.resolve(
				this._folderReposManager.repository.rootUri.fsPath,
				removeLeadingSlash(parentFileName),
			);
			const headUri = toPRUriAzdo(
				vscode.Uri.file(headFilePath),
				this.pullRequestModel,
				change.baseCommit,
				headCommit,
				fileName,
				false,
				change.status,
			);
			const baseUri = toPRUriAzdo(
				vscode.Uri.file(parentFilePath),
				this.pullRequestModel,
				change.baseCommit,
				headCommit,
				parentFileName,
				true,
				change.status,
			);

			if (change instanceof SlimFileChange) {
				return new RemoteFileChangeNode(
					this,
					this.pullRequestModel,
					change.status,
					fileName,
					change.previousFileName,
					change.blobUrl,
					headUri,
					baseUri,
					sha,
					change.previousFileSHA,
				);
			}

			const changedItem = new InMemFileChangeNode(
				this,
				this.pullRequestModel,
				change.status,
				fileName,
				change.previousFileName,
				change.blobUrl,
				headUri,
				baseUri,
				change.isPartial,
				change.patch,
				change.diffHunks,
				comments.filter(comment => comment.threadContext?.filePath === fileName && !!getPositionFromThread(comment)),
				sha,
				change.previousFileSHA,
			);

			return changedItem;
		});
	}

	getCachedTooltip(repoLabel?: string): vscode.MarkdownString {
		const currentBranchIsForThisPR = this.pullRequestModel.equals(this._folderReposManager.activePullRequest);
		return buildPullRequestTooltip(this.pullRequestModel, repoLabel, currentBranchIsForThisPR);
	}

	private getStatusThemeIcon(badge: PrAvatarBadgeKind): vscode.ThemeIcon {
		switch (badge) {
			case 'draft':
				return new vscode.ThemeIcon('edit', new vscode.ThemeColor('descriptionForeground'));
			case 'approved':
			case 'approvedWithSuggestions':
				return new vscode.ThemeIcon('pass', new vscode.ThemeColor('testing.iconPassed'));
			case 'waiting':
				return new vscode.ThemeIcon('clock', new vscode.ThemeColor('editorWarning.foreground'));
			case 'rejected':
				return new vscode.ThemeIcon('error', new vscode.ThemeColor('testing.iconFailed'));
			default:
				return new vscode.ThemeIcon('git-pull-request');
		}
	}

	private getAuthorIconPath(badge: PrAvatarBadgeKind): vscode.Uri | vscode.ThemeIcon {
		if (!vscode.workspace.getConfiguration(SETTINGS_NAMESPACE).get<boolean>('showAvatars', true)) {
			return this.getStatusThemeIcon(badge);
		}
		const authorName =
			this.pullRequestModel.item.createdBy?.displayName || this.pullRequestModel.item.createdBy?.uniqueName;
		const rawAvatarUrl = this.pullRequestModel.item.createdBy?.imageUrl;
		const cachedAvatar = getCachedAvatar(rawAvatarUrl);
		if (rawAvatarUrl && !cachedAvatar && !this._avatarFetchTriggered) {
			this._avatarFetchTriggered = true;
			void fetchAvatarAsDataUri(rawAvatarUrl).then(dataUri => {
				if (dataUri) {
					this.refresh(this);
				}
			});
		}
		const baseAvatar = cachedAvatar ?? generateInitialsAvatarDataUri(authorName);
		if (badge === 'none') {
			return vscode.Uri.parse(baseAvatar);
		}
		return vscode.Uri.parse(composeAvatarWithStatusBadge(baseAvatar, badge));
	}

	private buildTooltipWithDiagnostics(
		showHoverCards: boolean,
		diag: ReturnType<typeof getPrDiagnostics>,
	): vscode.MarkdownString | undefined {
		if (!showHoverCards) {
			return undefined;
		}
		const base = this.getCachedTooltip();
		if (!diag.enriched) {
			return base;
		}
		const diagSummary = formatDiagnosticsSummaryLine(diag);
		if (!diagSummary) {
			return base;
		}
		if (base instanceof vscode.MarkdownString) {
			const combined = new vscode.MarkdownString(`${base.value}\n\n${diagSummary}`);
			combined.isTrusted = base.isTrusted;
			combined.supportThemeIcons = base.supportThemeIcons;
			return combined;
		}
		return new vscode.MarkdownString(diagSummary);
	}

	getTreeItem(): vscode.TreeItem {
		const currentBranchIsForThisPR = this.pullRequestModel.equals(this._folderReposManager.activePullRequest);

		const { isDraft } = this.pullRequestModel;
		const title = this.pullRequestModel.item.title ?? '';
		const number = this.pullRequestModel.getPullRequestId();
		const html_url = this.pullRequestModel.url;
		const authorName =
			this.pullRequestModel.item.createdBy?.displayName || this.pullRequestModel.item.createdBy?.uniqueName || '';

		const labelPrefix = currentBranchIsForThisPR ? '✓ ' : '';
		const formattedPRNumber = number.toString();
		const label = `${labelPrefix}${isDraft ? '[DRAFT] ' : ''}${title}`;
		// AC-02: zero extra API calls - autoCompleteSetBy is already on every fetched PR
		// (PullRequest extends GitPullRequest).
		const autoCompleteSuffix = this.pullRequestModel.item.autoCompleteSetBy ? ' • auto-complete' : '';
		// POL-08: mergeStatus is already in the PR list payload (zero extra API calls) - a lightweight
		// blocker signal beats the per-node policy-evaluation fetch (that would be an M-sized, throttled
		// addition; ship the free version first per ROADMAP Section 2.2).
		const mergeStatus = this.pullRequestModel.item.mergeStatus;
		let blockerSuffix = '';
		if (mergeStatus === PullRequestAsyncStatus.Conflicts) {
			blockerSuffix = ' • conflicts';
		} else if (mergeStatus === PullRequestAsyncStatus.RejectedByPolicy) {
			blockerSuffix = ' • blocked by policy';
		}
		const authorSuffix = authorName ? ` • ${authorName}` : '';
		const description = `#${formattedPRNumber}${authorSuffix}${blockerSuffix}${autoCompleteSuffix}`;

		const diag = getPrDiagnostics(this.pullRequestModel);
		const avatarBadge = resolvePrAvatarBadge(isDraft, diag.myVote);
		const iconPath = this.getAuthorIconPath(avatarBadge);
		const resourceUri = PrDiagnosticsDecorationProvider.track(this.pullRequestModel);

		const showHoverCards = vscode.workspace.getConfiguration(SETTINGS_NAMESPACE).get<boolean>('showHoverCards', true);
		const tooltip = this.buildTooltipWithDiagnostics(showHoverCards, diag);

		return {
			label,
			id: `${this.parent instanceof TreeNode ? this.parent.label : ''}${html_url}`, // unique id stable across checkout status
			resourceUri,
			tooltip,
			description,
			collapsibleState: vscode.TreeItemCollapsibleState.Collapsed,
			contextValue:
				'pullrequest' +
				(this._isLocal ? ':local' : '') +
				(currentBranchIsForThisPR ? ':active' : ':nonactive') +
				(isDraft ? ':draft' : ':ready'),
			iconPath,
			command: {
				title: 'Open Pull Request Overview',
				command: 'adoWorkbench.openDescription',
				arguments: [this.pullRequestModel],
			},
		};
	}

	// #endregion

	// #region Document Content Provider
	private async provideDocumentContent(uri: vscode.Uri): Promise<string> {
		const params = fromPRUri(uri);
		if (!params) {
			return '';
		}

		const allFileChanges = await this.getFileChanges();
		const fileChange = allFileChanges.find(contentChange => contentChange.fileName === params.fileName);
		if (!fileChange) {
			Logger.appendLine(`PR> can not find content for document ${uri.toString()}`);
			return '';
		}

		const isFileRemote = fileChange instanceof RemoteFileChangeNode || fileChange.isPartial;

		const content = await provideDocumentContentForChangeModel(
			params,
			this.pullRequestModel,
			this._folderReposManager,
			fileChange as IFileChangeNode,
			isFileRemote,
		);
		return content;
	}

	// #endregion

	dispose(): void {
		super.dispose();

		if (this._inMemPRContentProvider) {
			this._inMemPRContentProvider.dispose();
		}

		this._commentController = undefined;

		this._disposables.forEach(d => d.dispose());
	}
}
