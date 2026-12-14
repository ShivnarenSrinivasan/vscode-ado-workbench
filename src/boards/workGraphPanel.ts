/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import path from 'path';
import * as vscode from 'vscode';
import { WorkGraphPayload, WorkGraphService } from './workGraphService';
import { ProjectScopeService } from '../azdo/projectScope';
import { formatError } from '../common/utils';
import { getNonce, IRequestMessage, WebviewBase } from '../common/webview';

export interface WorkGraphPanelCallbacks {
	onOpenWorkItem: (id: number) => Promise<void>;
	onOpenPullRequest?: (prId: number, repoId?: string, projectId?: string) => Promise<boolean>;
}

export class WorkGraphPanel extends WebviewBase {
	public static readonly viewType = 'adoWorkbench.WorkGraph';
	private static _currentPanel: WorkGraphPanel | undefined;

	private readonly _panel: vscode.WebviewPanel;
	private _focusWorkItemId: number | undefined;
	private _latestPayload: WorkGraphPayload | undefined;

	public static async createOrShow(
		extensionPath: string,
		workGraphService: WorkGraphService,
		projectScope: ProjectScopeService,
		callbacks: WorkGraphPanelCallbacks,
		focusWorkItemId?: number,
	): Promise<WorkGraphPanel> {
		if (this._currentPanel) {
			this._currentPanel._focusWorkItemId = focusWorkItemId;
			this._currentPanel._panel.reveal();
			await this._currentPanel.refresh();
			return this._currentPanel;
		}

		const panel = vscode.window.createWebviewPanel(
			this.viewType,
			focusWorkItemId ? `Work Graph (#${focusWorkItemId})` : 'Work Graph',
			vscode.ViewColumn.Active,
			{
				enableScripts: true,
				retainContextWhenHidden: true,
				localResourceRoots: [vscode.Uri.file(path.join(extensionPath, 'dist'))],
			},
		);

		this._currentPanel = new WorkGraphPanel(
			panel,
			extensionPath,
			workGraphService,
			projectScope,
			callbacks,
			focusWorkItemId,
		);
		await this._currentPanel.refresh();
		return this._currentPanel;
	}

	public static async revive(
		panel: vscode.WebviewPanel,
		extensionPath: string,
		workGraphService: WorkGraphService,
		projectScope: ProjectScopeService,
		callbacks: WorkGraphPanelCallbacks,
		focusWorkItemId?: number,
	): Promise<WorkGraphPanel> {
		if (this._currentPanel) {
			this._currentPanel._panel.dispose();
		}
		panel.webview.options = {
			enableScripts: true,
			localResourceRoots: [vscode.Uri.file(path.join(extensionPath, 'dist'))],
		};
		this._currentPanel = new WorkGraphPanel(
			panel,
			extensionPath,
			workGraphService,
			projectScope,
			callbacks,
			focusWorkItemId,
		);
		await this._currentPanel.refresh();
		return this._currentPanel;
	}

	private constructor(
		panel: vscode.WebviewPanel,
		private readonly _extensionPath: string,
		private readonly _workGraphService: WorkGraphService,
		private readonly _projectScope: ProjectScopeService,
		private readonly _callbacks: WorkGraphPanelCallbacks,
		focusWorkItemId?: number,
	) {
		super();
		this._panel = panel;
		this._webview = panel.webview;
		this._focusWorkItemId = focusWorkItemId;

		this._panel.webview.html = this.getHtmlForWebview();
		this.initialize();

		this._panel.onDidDispose(() => this.dispose(), null, this._disposables);
	}

	public async refresh(forceRefresh = false): Promise<void> {
		try {
			const scope = this._projectScope.getBoardsScope();
			this._panel.title = this._focusWorkItemId ? `Work Graph (#${this._focusWorkItemId})` : 'Work Graph';
			const payload = await this._workGraphService.buildGraph(scope, this._focusWorkItemId, forceRefresh);
			this._latestPayload = payload;
			await this._postMessage({ command: 'graph.update', payload });
		} catch (e) {
			await this._postMessage({ command: 'graph.error', message: formatError(e) });
		}
	}

	protected override async _onDidReceiveMessage(message: IRequestMessage<any>): Promise<any> {
		const handled = await super._onDidReceiveMessage(message);
		if (handled !== this.MESSAGE_UNHANDLED) {
			return;
		}

		const handlers: Record<string, (msg: IRequestMessage<any>) => Promise<any>> = {
			'graph.refresh': async msg => {
				if (msg.args?.clearFocus) {
					this._focusWorkItemId = undefined;
				}
				await this.refresh(true);
				return this._replyMessage(msg, { ok: true });
			},
			'graph.expandNode': async msg => {
				const id = Number(msg.args?.id);
				if (this._latestPayload && Number.isSafeInteger(id) && id > 0) {
					const scope = this._projectScope.getBoardsScope();
					const merged = await this._workGraphService.expandWorkItemNode(this._latestPayload, scope, id);
					this._latestPayload = merged;
					await this._postMessage({ command: 'graph.update', payload: merged });
				}
				return this._replyMessage(msg, { ok: true });
			},
			'graph.focusWorkItem': async msg => {
				const id = Number(msg.args?.id);
				this._focusWorkItemId = Number.isSafeInteger(id) && id > 0 ? id : undefined;
				await this.refresh(false);
				return this._replyMessage(msg, { ok: true });
			},
			'graph.openWorkItem': async msg => {
				const id = Number(msg.args?.id);
				if (Number.isSafeInteger(id) && id > 0) {
					await this._callbacks.onOpenWorkItem(id);
				}
				return this._replyMessage(msg, { ok: true });
			},
			'graph.openPullRequest': async msg => {
				const prId = Number(msg.args?.prId);
				const repoId = typeof msg.args?.repoId === 'string' ? msg.args.repoId : undefined;
				const projectId = typeof msg.args?.projectId === 'string' ? msg.args.projectId : undefined;
				if (Number.isSafeInteger(prId) && prId > 0 && this._callbacks.onOpenPullRequest) {
					await this._callbacks.onOpenPullRequest(prId, repoId, projectId);
				}
				return this._replyMessage(msg, { ok: true });
			},
		};
		const fn = handlers[message.command];
		if (fn) {
			return fn(message);
		}
	}

	private getHtmlForWebview(): string {
		const nonce = getNonce();
		const scriptUri = this._panel.webview.asWebviewUri(
			vscode.Uri.file(path.join(this._extensionPath, 'dist', 'webview-work-graph.js')),
		);
		const cspSource = this._panel.webview.cspSource;
		return `<!DOCTYPE html>
<html lang="en">
<head>
	<meta charset="UTF-8" />
	<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${cspSource} https: data:; style-src ${cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}' ${cspSource}; worker-src blob: ${cspSource};" />
	<meta name="viewport" content="width=device-width, initial-scale=1.0" />
	<title>Work Graph</title>
</head>
<body>
	<div id="app"></div>
	<script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
	}

	public dispose(): void {
		WorkGraphPanel._currentPanel = undefined;
		this._panel.dispose();
		while (this._disposables.length) {
			this._disposables.pop()?.dispose();
		}
	}
}
