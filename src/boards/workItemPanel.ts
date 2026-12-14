/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import path from 'path';
import * as vscode from 'vscode';
import { BoardsService, WorkItemDetailPayload, WorkItemFieldUpdate } from './boardsService';
import { fetchAuthenticatedImageAsDataUri } from '../azdo/avatarCache';
import { AzdoUserManager } from '../azdo/userManager';
import { isAzdoImageUrl } from '../common/markdownImages';
import { formatError } from '../common/utils';
import { getNonce, IRequestMessage, WebviewBase } from '../common/webview';

export interface WorkItemPanelCallbacks {
	onDidMutateWorkItem: () => void;
	onOpenPullRequest?: (prId: number, repoId?: string, projectId?: string) => Promise<boolean>;
	onStartWorking?: (workItem: { id: number; title: string; workItemType: string }) => Promise<void>;
}

export class WorkItemDetailPanel extends WebviewBase {
	public static readonly viewType = 'adoWorkbench.WorkItemDetail';
	public static readonly panels = new Map<number, WorkItemDetailPanel>();

	private readonly _panel: vscode.WebviewPanel;
	private readonly _extensionPath: string;
	private readonly _workItemId: number;
	private _latestPayload: WorkItemDetailPayload | undefined;

	public static async createOrShow(
		extensionPath: string,
		workItemId: number,
		boardsService: BoardsService,
		userManager: AzdoUserManager,
		callbacks: WorkItemPanelCallbacks,
	): Promise<WorkItemDetailPanel> {
		const existing = this.panels.get(workItemId);
		if (existing) {
			existing._panel.reveal();
			await existing.refresh();
			return existing;
		}

		const panel = vscode.window.createWebviewPanel(
			this.viewType,
			`Work Item #${workItemId}`,
			vscode.ViewColumn.Active,
			{
				enableScripts: true,
				retainContextWhenHidden: true,
				localResourceRoots: [vscode.Uri.file(path.join(extensionPath, 'dist'))],
			},
		);

		const instance = new WorkItemDetailPanel(panel, extensionPath, workItemId, boardsService, userManager, callbacks);
		this.panels.set(workItemId, instance);
		await instance.refresh();
		return instance;
	}

	public static async revive(
		panel: vscode.WebviewPanel,
		extensionPath: string,
		workItemId: number,
		boardsService: BoardsService,
		userManager: AzdoUserManager,
		callbacks: WorkItemPanelCallbacks,
	): Promise<WorkItemDetailPanel> {
		panel.webview.options = {
			enableScripts: true,
			localResourceRoots: [vscode.Uri.file(path.join(extensionPath, 'dist'))],
		};
		const instance = new WorkItemDetailPanel(panel, extensionPath, workItemId, boardsService, userManager, callbacks);
		this.panels.set(workItemId, instance);
		await instance.refresh();
		return instance;
	}

	private constructor(
		panel: vscode.WebviewPanel,
		extensionPath: string,
		workItemId: number,
		private readonly _boardsService: BoardsService,
		private readonly _userManager: AzdoUserManager,
		private readonly _callbacks: WorkItemPanelCallbacks,
	) {
		super();
		this._panel = panel;
		this._webview = panel.webview;
		this._extensionPath = extensionPath;
		this._workItemId = workItemId;

		this._panel.webview.html = this.getHtmlForWebview();
		this.initialize();

		this._panel.onDidDispose(() => this.dispose(), null, this._disposables);
	}

	public async refresh(forceRefresh = false): Promise<void> {
		try {
			const detail = await this._boardsService.getWorkItemDetail(this._workItemId, forceRefresh);
			if (!detail) {
				await this._postMessage({ command: 'workItem.error', message: `Work Item #${this._workItemId} not found.` });
				return;
			}
			this._latestPayload = detail;
			this._panel.title = `#${detail.id} ${detail.title}`;
			await this._postMessage({ command: 'workItem.update', workItem: detail });
		} catch (e) {
			await this._postMessage({ command: 'workItem.error', message: formatError(e) });
		}
	}

	protected override async _onDidReceiveMessage(message: IRequestMessage<any>): Promise<any> {
		const handled = await super._onDidReceiveMessage(message);
		if (handled !== this.MESSAGE_UNHANDLED) {
			return;
		}

		const handlers: Record<string, (msg: IRequestMessage<any>) => Promise<any>> = {
			'workItem.refresh': async msg => {
				await this.refresh(true);
				return this._replyMessage(msg, { ok: true });
			},
			'workItem.updateFields': msg => this.handleUpdateFields(msg),
			'workItem.addComment': msg => this.handleAddComment(msg),
			'workItem.searchUsers': msg => this.handleSearchUsers(msg),
			'workItem.fetchImage': msg => this.handleFetchImage(msg),
			'workItem.openWorkItem': msg => this.handleOpenWorkItem(msg),
			'workItem.openPullRequest': msg => this.handleOpenPullRequest(msg),
			'workItem.startWorking': msg => this.handleStartWorking(msg),
			'workItem.openInBrowser': msg => this.handleOpenInBrowser(msg),
		};
		const fn = handlers[message.command];
		if (fn) {
			return fn(message);
		}
	}

	private async handleUpdateFields(message: IRequestMessage<any>): Promise<void> {
		const updates = message.args as WorkItemFieldUpdate;
		await this._boardsService.updateWorkItemFields(this._workItemId, updates);
		this._callbacks.onDidMutateWorkItem();
		await this.refresh();
		await this._replyMessage(message, { ok: true });
	}

	private async handleAddComment(message: IRequestMessage<any>): Promise<void> {
		const text = String(message.args?.text ?? '').trim();
		const project = this._latestPayload?.project;
		if (!text || !project) {
			await this._throwError(message, 'Comment text or project is missing.');
			return;
		}
		const created = await this._boardsService.addComment(project, this._workItemId, text);
		await this.refresh();
		await this._replyMessage(message, { comment: created });
	}

	private async handleSearchUsers(message: IRequestMessage<any>): Promise<void> {
		const query = String(message.args?.query ?? '').trim();
		const users = query ? await this._userManager.searchIdentities(query) : [];
		const results = users.slice(0, 10).map(u => ({
			displayName: u.user.displayName,
			uniqueName: u.user.mailAddress || u.user.principalName,
		}));
		await this._replyMessage(message, results);
	}

	private async handleFetchImage(message: IRequestMessage<any>): Promise<void> {
		const url = typeof message.args?.url === 'string' ? message.args.url : '';
		const dataUri =
			url && isAzdoImageUrl(url, this._latestPayload?.webUrl)
				? await fetchAuthenticatedImageAsDataUri(url)
				: undefined;
		await this._replyMessage(message, { dataUri });
	}

	private async handleOpenWorkItem(message: IRequestMessage<any>): Promise<void> {
		const targetId = Number(message.args?.id);
		if (Number.isSafeInteger(targetId) && targetId > 0) {
			await WorkItemDetailPanel.createOrShow(
				this._extensionPath,
				targetId,
				this._boardsService,
				this._userManager,
				this._callbacks,
			);
		}
		await this._replyMessage(message, { ok: true });
	}

	private async handleOpenPullRequest(message: IRequestMessage<any>): Promise<void> {
		const prId = Number(message.args?.prId);
		const repoId = typeof message.args?.repoId === 'string' ? message.args.repoId : undefined;
		const projectId = typeof message.args?.projectId === 'string' ? message.args.projectId : undefined;
		const opened =
			Number.isSafeInteger(prId) && prId > 0 && this._callbacks.onOpenPullRequest
				? await this._callbacks.onOpenPullRequest(prId, repoId, projectId)
				: false;
		if (!opened && this._latestPayload?.webUrl) {
			void vscode.env.openExternal(vscode.Uri.parse(this._latestPayload.webUrl));
		}
		await this._replyMessage(message, { opened });
	}

	private async handleStartWorking(message: IRequestMessage<any>): Promise<void> {
		if (this._latestPayload && this._callbacks.onStartWorking) {
			await this._callbacks.onStartWorking({
				id: this._latestPayload.id,
				title: this._latestPayload.title,
				workItemType: this._latestPayload.workItemType,
			});
			this._callbacks.onDidMutateWorkItem();
			await this.refresh();
		}
		await this._replyMessage(message, { ok: true });
	}

	private async handleOpenInBrowser(message: IRequestMessage<any>): Promise<void> {
		if (this._latestPayload?.webUrl) {
			await vscode.env.openExternal(vscode.Uri.parse(this._latestPayload.webUrl));
		}
		await this._replyMessage(message, { ok: true });
	}

	private getHtmlForWebview(): string {
		const nonce = getNonce();
		const scriptUri = this._panel.webview.asWebviewUri(
			vscode.Uri.file(path.join(this._extensionPath, 'dist', 'webview-work-item.js')),
		);
		const cspSource = this._panel.webview.cspSource;
		return `<!DOCTYPE html>
<html lang="en">
<head>
	<meta charset="UTF-8" />
	<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${cspSource} https: data:; style-src ${cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';" />
	<meta name="viewport" content="width=device-width, initial-scale=1.0" />
	<title>Work Item #${this._workItemId}</title>
</head>
<body>
	<div id="app"></div>
	<script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
	}

	public dispose(): void {
		WorkItemDetailPanel.panels.delete(this._workItemId);
		this._panel.dispose();
		while (this._disposables.length) {
			this._disposables.pop()?.dispose();
		}
	}
}
