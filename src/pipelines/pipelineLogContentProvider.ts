/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { PipelinesService } from './pipelinesService';
import { errorMessage } from '../common/utils';

export const URI_SCHEME_PIPELINE_LOG = 'adoWorkbench-pipeline-log';

export function buildPipelineLogUri(project: string, runId: number, logId: number, stepName: string): vscode.Uri {
	const safeName = stepName.replaceAll(/[/\\:*?"<>|]+/g, '_').slice(0, 60) || `log-${logId}`;
	return vscode.Uri.from({
		scheme: URI_SCHEME_PIPELINE_LOG,
		authority: encodeURIComponent(project),
		path: `/${runId}/${logId}/${safeName}.log`,
	});
}

export class PipelineLogContentProvider implements vscode.TextDocumentContentProvider {
	private _onDidChange = new vscode.EventEmitter<vscode.Uri>();
	public readonly onDidChange = this._onDidChange.event;

	constructor(private readonly _pipelinesService: PipelinesService) {}

	public refresh(uri: vscode.Uri): void {
		this._onDidChange.fire(uri);
	}

	public async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
		const project = decodeURIComponent(uri.authority);
		const parts = uri.path.split('/').filter(Boolean);
		const runId = Number(parts[0]);
		const logId = Number(parts[1]);
		if (!project || !Number.isSafeInteger(runId) || !Number.isSafeInteger(logId)) {
			return 'Invalid pipeline log URI.';
		}
		try {
			const text = await this._pipelinesService.getStepLogText(project, runId, logId);
			return text || '(Log is empty)';
		} catch (e) {
			return `Failed to load pipeline step log: ${errorMessage(e)}`;
		}
	}
}
