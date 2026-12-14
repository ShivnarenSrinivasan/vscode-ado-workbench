/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { buildPipelineLogUri } from './pipelineLogContentProvider';
import { PipelineRunPanel } from './pipelineRunPanel';
import { PipelinesService } from './pipelinesService';
import {
	PipelineRunTreeNode,
	PipelineStepTreeNode,
	PipelinesTreeDataProvider,
	PipelineTreeNode,
} from './pipelinesTreeDataProvider';
import { ProjectScopeService } from '../azdo/projectScope';
import { errorMessage } from '../common/utils';

export function registerPipelinesCommands(
	context: vscode.ExtensionContext,
	pipelinesService: PipelinesService,
	pipelinesTree: PipelinesTreeDataProvider,
	projectScope: ProjectScopeService,
): void {
	context.subscriptions.push(
		vscode.commands.registerCommand('adoWorkbench.pipelines.refresh', () => {
			pipelinesTree.refresh();
		}),

		vscode.commands.registerCommand('adoWorkbench.pipelines.selectProjects', async () => {
			await projectScope.pickPipelinesProjects();
		}),

		vscode.commands.registerCommand('adoWorkbench.pipelines.toggleScope', () => {
			pipelinesTree.toggleScopeFilter();
		}),

		vscode.commands.registerCommand(
			'adoWorkbench.pipelines.openRun',
			async (projectOrNode?: string | PipelineRunTreeNode, runId?: number) => {
				let project: string | undefined;
				let id: number | undefined;
				if (projectOrNode instanceof PipelineRunTreeNode) {
					project = projectOrNode.run.project;
					id = projectOrNode.run.id;
				} else if (typeof projectOrNode === 'string' && typeof runId === 'number') {
					project = projectOrNode;
					id = runId;
				}
				if (!project || !id) {
					return;
				}
				await PipelineRunPanel.createOrShow(context.extensionPath, project, id, pipelinesService, () =>
					pipelinesTree.refresh(),
				);
			},
		),

		vscode.commands.registerCommand(
			'adoWorkbench.pipelines.openStepLog',
			async (
				projectOrNode?: string | PipelineStepTreeNode,
				runId?: number,
				logId?: number,
				stepName?: string,
			) => {
				let project: string | undefined;
				let rId: number | undefined;
				let lId: number | undefined;
				let name = 'step';
				if (projectOrNode instanceof PipelineStepTreeNode) {
					project = projectOrNode.project;
					rId = projectOrNode.runId;
					lId = projectOrNode.step.logId;
					name = projectOrNode.step.name;
				} else if (typeof projectOrNode === 'string') {
					project = projectOrNode;
					rId = runId;
					lId = logId;
					name = stepName ?? name;
				}
				if (!project || !rId || !lId) {
					return;
				}
				const uri = buildPipelineLogUri(project, rId, lId, name);
				const doc = await vscode.workspace.openTextDocument(uri);
				await vscode.window.showTextDocument(doc, { preview: true });
			},
		),

		vscode.commands.registerCommand('adoWorkbench.pipelines.queueRun', async (node?: PipelineTreeNode) => {
			if (!node?.pipeline) {
				return;
			}
			const branch = await vscode.window.showInputBox({
				title: `Queue Run — ${node.pipeline.name}`,
				prompt: 'Source branch (leave blank for default branch)',
			});
			if (branch === undefined) {
				return;
			}
			try {
				const queued = await pipelinesService.queueNewRun(
					node.pipeline.project,
					node.pipeline.id,
					branch.trim() || undefined,
				);
				pipelinesTree.refresh();
				if (queued) {
					await PipelineRunPanel.createOrShow(
						context.extensionPath,
						queued.project,
						queued.id,
						pipelinesService,
						() => pipelinesTree.refresh(),
					);
				}
			} catch (e) {
				vscode.window.showErrorMessage(`Failed to queue run: ${errorMessage(e)}`);
			}
		}),

		vscode.commands.registerCommand('adoWorkbench.pipelines.cancelRun', async (node?: PipelineRunTreeNode) => {
			if (!node?.run) {
				return;
			}
			try {
				await pipelinesService.cancelRun(node.run.project, node.run.id);
				pipelinesTree.refresh();
			} catch (e) {
				vscode.window.showErrorMessage(`Failed to cancel run: ${errorMessage(e)}`);
			}
		}),

		vscode.commands.registerCommand('adoWorkbench.pipelines.toggleStar', async (node?: PipelineTreeNode) => {
			if (!node?.pipeline) {
				return;
			}
			await pipelinesService.toggleStar(node.pipeline);
			pipelinesTree.refresh();
		}),

		vscode.commands.registerCommand('adoWorkbench.pipelines.openYaml', async (node?: PipelineTreeNode) => {
			if (!node?.pipeline) {
				return;
			}
			const opened = await pipelinesService.openPipelineYaml(node.pipeline.project, node.pipeline.id);
			if (!opened) {
				vscode.window.showInformationMessage('Pipeline YAML file was not found in the open workspace.');
			}
		}),

		vscode.commands.registerCommand(
			'adoWorkbench.pipelines.openInBrowser',
			async (node?: PipelineTreeNode | PipelineRunTreeNode) => {
				const url = node instanceof PipelineTreeNode ? node.pipeline.webUrl : node?.run.webUrl;
				if (url) {
					await vscode.env.openExternal(vscode.Uri.parse(url));
				}
			},
		),
	);
}
