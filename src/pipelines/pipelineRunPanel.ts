/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import path from 'path';
import * as vscode from 'vscode';
import { buildPipelineLogUri } from './pipelineLogContentProvider';
import { isRunActive, PipelineRunDetailPayload, PipelinesService } from './pipelinesService';
import { formatError } from '../common/utils';
import { getNonce, IRequestMessage, WebviewBase } from '../common/webview';
import { SETTINGS_NAMESPACE } from '../constants';

export class PipelineRunPanel extends WebviewBase {
	public static readonly viewType = 'adoWorkbench.PipelineRun';
	public static readonly panels = new Map<string, PipelineRunPanel>();

	private readonly _panel: vscode.WebviewPanel;
	private readonly _key: string;
	private _latest: PipelineRunDetailPayload | undefined;
	private _pollTimer: ReturnType<typeof setTimeout> | undefined;

	public static async createOrShow(
		extensionPath: string,
		project: string,
		runId: number,
		pipelinesService: PipelinesService,
		onDidMutate: () => void,
	): Promise<PipelineRunPanel> {
		const key = `${project.toLowerCase()}#${runId}`;
		const existing = this.panels.get(key);
		if (existing) {
			existing._panel.reveal();
			await existing.refresh();
			return existing;
		}

		const panel = vscode.window.createWebviewPanel(
			this.viewType,
			`Run #${runId}`,
			vscode.ViewColumn.Active,
			{
				enableScripts: true,
				retainContextWhenHidden: true,
				localResourceRoots: [vscode.Uri.file(path.join(extensionPath, 'dist'))],
			},
		);

		const instance = new PipelineRunPanel(panel, key, extensionPath, project, runId, pipelinesService, onDidMutate);
		this.panels.set(key, instance);
		await instance.refresh();
		return instance;
	}

	public static async revive(
		panel: vscode.WebviewPanel,
		extensionPath: string,
		project: string,
		runId: number,
		pipelinesService: PipelinesService,
		onDidMutate: () => void,
	): Promise<PipelineRunPanel> {
		const key = `${project.toLowerCase()}#${runId}`;
		panel.webview.options = {
			enableScripts: true,
			localResourceRoots: [vscode.Uri.file(path.join(extensionPath, 'dist'))],
		};
		const instance = new PipelineRunPanel(panel, key, extensionPath, project, runId, pipelinesService, onDidMutate);
		this.panels.set(key, instance);
		await instance.refresh();
		return instance;
	}

	private constructor(
		panel: vscode.WebviewPanel,
		key: string,
		private readonly _extensionPath: string,
		private readonly _project: string,
		private readonly _runId: number,
		private readonly _pipelinesService: PipelinesService,
		private readonly _onDidMutate: () => void,
	) {
		super();
		this._panel = panel;
		this._webview = panel.webview;
		this._key = key;

		this._panel.webview.html = this.getHtmlForWebview();
		this.initialize();

		this._panel.onDidDispose(() => this.dispose(), null, this._disposables);
	}

	private schedulePollIfActive(detail: PipelineRunDetailPayload): void {
		clearTimeout(this._pollTimer);
		if (!isRunActive(detail.run.status)) {
			return;
		}
		const seconds = vscode.workspace
			.getConfiguration(SETTINGS_NAMESPACE)
			.get<number>('pipelines.pollIntervalSeconds', 10);
		this._pollTimer = setTimeout(() => void this.refresh(true), Math.max(5, seconds) * 1000);
	}

	public async refresh(forceRefresh = false): Promise<void> {
		try {
			const detail = await this._pipelinesService.getRunDetail(this._project, this._runId, forceRefresh);
			if (!detail) {
				await this._postMessage({ command: 'run.error', message: `Pipeline Run #${this._runId} not found.` });
				return;
			}
			this._latest = detail;
			this._panel.title = `${detail.run.pipelineName} ${detail.run.runNumber}`;
			await this._postMessage({ command: 'run.update', detail });
			this.schedulePollIfActive(detail);
		} catch (e) {
			await this._postMessage({ command: 'run.error', message: formatError(e) });
		}
	}

	protected override async _onDidReceiveMessage(message: IRequestMessage<any>): Promise<any> {
		const handled = await super._onDidReceiveMessage(message);
		if (handled !== this.MESSAGE_UNHANDLED) {
			return;
		}

		const handlers: Record<string, (msg: IRequestMessage<any>) => Promise<any>> = {
			'run.refresh': async msg => {
				await this.refresh(true);
				return this._replyMessage(msg, { ok: true });
			},
			'run.openStepLog': msg => this.handleOpenStepLog(msg),
			'run.queueNew': msg => this.handleQueueNew(msg),
			'run.cancel': msg => this.handleCancel(msg),
			'run.openYaml': msg => this.handleOpenYaml(msg),
			'run.openExternal': msg => this.handleOpenExternal(msg),
		};
		const fn = handlers[message.command];
		if (fn) {
			return fn(message);
		}
	}

	private async handleOpenStepLog(message: IRequestMessage<any>): Promise<void> {
		const logId = Number(message.args?.logId);
		const stepName = String(message.args?.stepName ?? `step-${logId}`);
		if (Number.isSafeInteger(logId) && logId > 0) {
			const uri = buildPipelineLogUri(this._project, this._runId, logId, stepName);
			const doc = await vscode.workspace.openTextDocument(uri);
			await vscode.window.showTextDocument(doc, { preview: true });
		}
		await this._replyMessage(message, { ok: true });
	}

	private async handleQueueNew(message: IRequestMessage<any>): Promise<void> {
		if (!this._latest?.run.pipelineId) {
			await this._throwError(message, 'Pipeline definition ID is unavailable.');
			return;
		}
		const branch = await vscode.window.showInputBox({
			title: `Queue new run for ${this._latest.run.pipelineName}`,
			prompt: 'Source branch (leave blank for default branch)',
			value: this._latest.run.sourceBranch ?? '',
		});
		if (branch === undefined) {
			await this._replyMessage(message, { cancelled: true });
			return;
		}
		const queued = await this._pipelinesService.queueNewRun(
			this._project,
			this._latest.run.pipelineId,
			branch.trim() || undefined,
		);
		this._onDidMutate();
		if (queued) {
			await PipelineRunPanel.createOrShow(
				this._extensionPath,
				queued.project,
				queued.id,
				this._pipelinesService,
				this._onDidMutate,
			);
		}
		await this._replyMessage(message, { queued });
	}

	private async handleCancel(message: IRequestMessage<any>): Promise<void> {
		await this._pipelinesService.cancelRun(this._project, this._runId);
		this._onDidMutate();
		await this.refresh();
		await this._replyMessage(message, { ok: true });
	}

	private async handleOpenYaml(message: IRequestMessage<any>): Promise<void> {
		if (this._latest?.run.pipelineId) {
			const opened = await this._pipelinesService.openPipelineYaml(this._project, this._latest.run.pipelineId);
			if (!opened) {
				vscode.window.showInformationMessage('Pipeline YAML file was not found in the open workspace.');
			}
		}
		await this._replyMessage(message, { ok: true });
	}

	private async handleOpenExternal(message: IRequestMessage<any>): Promise<void> {
		const url = typeof message.args?.url === 'string' ? message.args.url : this._latest?.run.webUrl;
		if (url) {
			await vscode.env.openExternal(vscode.Uri.parse(url));
		}
		await this._replyMessage(message, { ok: true });
	}

	private getHtmlForWebview(): string {
		const nonce = getNonce();
		const scriptUri = this._panel.webview.asWebviewUri(
			vscode.Uri.file(path.join(this._extensionPath, 'dist', 'webview-pipeline-run.js')),
		);
		const cspSource = this._panel.webview.cspSource;
		return `<!DOCTYPE html>
<html lang="en">
<head>
	<meta charset="UTF-8" />
	<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${cspSource} https: data:; style-src ${cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';" />
	<meta name="viewport" content="width=device-width, initial-scale=1.0" />
	<title>Run #${this._runId}</title>
</head>
<body>
	<div id="app"></div>
	<script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
	}

	public dispose(): void {
		clearTimeout(this._pollTimer);
		PipelineRunPanel.panels.delete(this._key);
		this._panel.dispose();
		while (this._disposables.length) {
			this._disposables.pop()?.dispose();
		}
	}
}
