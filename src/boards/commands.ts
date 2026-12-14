/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { BoardsService } from './boardsService';
import { BoardsTreeDataProvider, WorkItemTreeNode } from './boardsTreeDataProvider';
import { startWorkingOnWorkItem } from './startWorking';
import { WorkGraphPanel } from './workGraphPanel';
import { WorkGraphService } from './workGraphService';
import { WorkItemDetailPanel, WorkItemPanelCallbacks } from './workItemPanel';
import { IGit } from '../api/api';
import { CredentialStore } from '../azdo/credentials';
import { ProjectScopeService } from '../azdo/projectScope';
import { AzdoUserManager } from '../azdo/userManager';
import { LocalCache } from '../common/localCache';
import { errorMessage } from '../common/utils';

export function registerBoardsCommands(
	context: vscode.ExtensionContext,
	boardsService: BoardsService,
	boardsTree: BoardsTreeDataProvider,
	projectScope: ProjectScopeService,
	credentialStore: CredentialStore,
	userManager: AzdoUserManager,
	gitApi: IGit,
	openPullRequest?: (prId: number, repoId?: string, projectId?: string) => Promise<boolean>,
	localCache?: LocalCache,
): void {
	const workGraphService = new WorkGraphService(credentialStore, boardsService, localCache);

	const panelCallbacks: WorkItemPanelCallbacks = {
		onDidMutateWorkItem: () => boardsTree.refresh(),
		onOpenPullRequest: openPullRequest,
		onStartWorking: async wi => {
			await startWorkingOnWorkItem(wi, gitApi, boardsService, credentialStore);
		},
	};

	context.subscriptions.push(
		vscode.commands.registerCommand('adoWorkbench.boards.refresh', () => {
			boardsTree.refresh();
		}),

		vscode.commands.registerCommand('adoWorkbench.boards.selectProjects', async () => {
			await projectScope.pickBoardsScope();
		}),

		vscode.commands.registerCommand('adoWorkbench.boards.openWorkItem', async (arg?: number | WorkItemTreeNode) => {
			let id: number | undefined;
			if (typeof arg === 'number') {
				id = arg;
			} else if (arg instanceof WorkItemTreeNode) {
				id = arg.item.id;
			} else {
				const raw = await vscode.window.showInputBox({
					title: 'Open Work Item by ID',
					prompt: 'Enter the Azure Boards Work Item ID',
					validateInput: val => (/^\d+$/.test(val.trim()) ? null : 'Enter a numeric Work Item ID'),
				});
				id = raw ? Number(raw.trim()) : undefined;
			}
			if (!id) {
				return;
			}
			await WorkItemDetailPanel.createOrShow(context.extensionPath, id, boardsService, userManager, panelCallbacks);
		}),

		vscode.commands.registerCommand('adoWorkbench.boards.createWorkItem', async () => {
			const scope = projectScope.getBoardsScope();
			if (scope.length === 0) {
				vscode.window.showWarningMessage('Select an Azure Boards project first.');
				await projectScope.pickBoardsScope();
				return;
			}
			let project = scope[0].project;
			if (scope.length > 1) {
				const pickedProject = await vscode.window.showQuickPick(
					scope.map(s => ({ label: s.project })),
					{ title: 'Create Work Item — Select Project' },
				);
				if (!pickedProject) {
					return;
				}
				project = pickedProject.label;
			}

			const types = await boardsService.getWorkItemTypes(project);
			const type = await vscode.window.showQuickPick(types, {
				title: `Create Work Item in ${project} — Select Type`,
			});
			if (!type) {
				return;
			}

			const title = await vscode.window.showInputBox({
				title: `New ${type} in ${project}`,
				prompt: 'Enter Work Item title',
				validateInput: v => (v.trim() ? null : 'Title is required'),
			});
			if (!title?.trim()) {
				return;
			}

			try {
				const created = await boardsService.createWorkItem(project, type, title.trim());
				boardsTree.refresh();
				if (created?.id) {
					await WorkItemDetailPanel.createOrShow(
						context.extensionPath,
						created.id,
						boardsService,
						userManager,
						panelCallbacks,
					);
				}
			} catch (e) {
				vscode.window.showErrorMessage(`Failed to create Work Item: ${errorMessage(e)}`);
			}
		}),

		vscode.commands.registerCommand('adoWorkbench.boards.startWorking', async (node?: WorkItemTreeNode) => {
			if (!node?.item) {
				return;
			}
			const ok = await startWorkingOnWorkItem(node.item, gitApi, boardsService, credentialStore);
			if (ok) {
				boardsTree.refresh();
			}
		}),

		vscode.commands.registerCommand('adoWorkbench.boards.openInBrowser', async (node?: WorkItemTreeNode) => {
			if (node?.item.url) {
				await vscode.env.openExternal(vscode.Uri.parse(node.item.url));
			}
		}),

		vscode.commands.registerCommand('adoWorkbench.boards.openWorkGraph', async (arg?: number | WorkItemTreeNode) => {
			let focusId: number | undefined;
			if (typeof arg === 'number') {
				focusId = arg;
			} else if (arg instanceof WorkItemTreeNode) {
				focusId = arg.item.id;
			}
			await WorkGraphPanel.createOrShow(
				context.extensionPath,
				workGraphService,
				projectScope,
				{
					onOpenWorkItem: async id => {
						await WorkItemDetailPanel.createOrShow(
							context.extensionPath,
							id,
							boardsService,
							userManager,
							panelCallbacks,
						);
					},
					onOpenPullRequest: openPullRequest,
				},
				focusId,
			);
		}),
	);
}
