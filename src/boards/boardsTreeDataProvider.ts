/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { QueryHierarchyItem } from 'azure-devops-node-api/interfaces/WorkItemTrackingInterfaces';
import * as vscode from 'vscode';
import { BoardsService, CustomBoardsQuery, WorkItemSummary } from './boardsService';
import { CredentialStore } from '../azdo/credentials';
import { ProjectScopeService, ProjectTeamEntry } from '../azdo/projectScope';

export type BoardsTreeElement =
	| BoardsCategoryNode
	| BoardsSprintProjectNode
	| BoardsSavedQueryProjectNode
	| BoardsSavedQueryNode
	| BoardsCustomQueryNode
	| WorkItemTreeNode
	| BoardsMessageNode;

class BoardsCategoryNode {
	constructor(
		public readonly kind: 'assignedToMe' | 'currentSprint' | 'recent' | 'savedQueries' | 'customQueries',
		public readonly label: string,
		public readonly icon: string,
	) {}
}

class BoardsSprintProjectNode {
	constructor(public readonly entry: ProjectTeamEntry, public readonly sprintName?: string) {}
}

class BoardsSavedQueryProjectNode {
	constructor(public readonly project: string) {}
}

class BoardsSavedQueryNode {
	constructor(public readonly project: string, public readonly item: QueryHierarchyItem) {}
}

class BoardsCustomQueryNode {
	constructor(public readonly query: CustomBoardsQuery) {}
}

export class WorkItemTreeNode {
	constructor(public readonly item: WorkItemSummary, public readonly showProjectBadge: boolean) {}
}

class BoardsMessageNode {
	constructor(public readonly message: string, public readonly command?: vscode.Command) {}
}

function workItemIcon(type: string): vscode.ThemeIcon {
	const lower = type.toLowerCase();
	if (lower.includes('bug')) {
		return new vscode.ThemeIcon('bug', new vscode.ThemeColor('testing.iconFailed'));
	}
	if (lower.includes('epic')) {
		return new vscode.ThemeIcon('flame', new vscode.ThemeColor('charts.orange'));
	}
	if (lower.includes('feature')) {
		return new vscode.ThemeIcon('trophy', new vscode.ThemeColor('charts.purple'));
	}
	if (lower.includes('task')) {
		return new vscode.ThemeIcon('checklist', new vscode.ThemeColor('charts.yellow'));
	}
	return new vscode.ThemeIcon('book', new vscode.ThemeColor('charts.blue'));
}

export class BoardsTreeDataProvider implements vscode.TreeDataProvider<BoardsTreeElement>, vscode.Disposable {
	private _onDidChangeTreeData = new vscode.EventEmitter<BoardsTreeElement | undefined | void>();
	public readonly onDidChangeTreeData = this._onDidChangeTreeData.event;
	private _view: vscode.TreeView<BoardsTreeElement>;
	private _forceNextRefresh = false;
	private _disposables: vscode.Disposable[] = [];

	constructor(
		private readonly _boardsService: BoardsService,
		private readonly _projectScope: ProjectScopeService,
		private readonly _credentialStore: CredentialStore,
	) {
		this._view = vscode.window.createTreeView('adoWorkbench.workItems', {
			treeDataProvider: this,
			showCollapseAll: true,
		});
		this._disposables.push(
			this._view,
			this._onDidChangeTreeData,
			this._projectScope.onDidChangeBoardsScope(() => this.refresh()),
			this._credentialStore.onDidChangeCredentials(() => this.refresh()),
		);
		this.updateDescription();
	}

	private updateDescription(): void {
		const scope = this._projectScope.getBoardsScope();
		if (scope.length === 0) {
			this._view.description = 'No project selected';
		} else if (scope.length === 1) {
			this._view.description = scope[0].team ? `${scope[0].project} · ${scope[0].team}` : scope[0].project;
		} else {
			this._view.description = `${scope.length} projects`;
		}
	}

	public refresh(element?: BoardsTreeElement, force = true): void {
		if (force) {
			this._forceNextRefresh = true;
		}
		this.updateDescription();
		this._onDidChangeTreeData.fire(element);
	}

	private buildWorkItemTreeItem(element: WorkItemTreeNode): vscode.TreeItem {
		const wi = element.item;
		const item = new vscode.TreeItem(`#${wi.id} ${wi.title}`, vscode.TreeItemCollapsibleState.None);
		const parts = [wi.state];
		if (element.showProjectBadge && wi.project) {
			parts.push(wi.project);
		}
		item.description = parts.filter(Boolean).join(' · ');
		item.iconPath = workItemIcon(wi.workItemType);
		item.contextValue = 'workItem';
		item.tooltip = new vscode.MarkdownString(
			`**#${wi.id}** ${wi.title}\n\n` +
				`- **Type:** ${wi.workItemType}\n` +
				`- **State:** ${wi.state}\n` +
				(wi.project ? `- **Project:** ${wi.project}\n` : '') +
				(wi.assignedTo ? `- **Assigned To:** ${wi.assignedTo}\n` : '') +
				(wi.priority !== undefined ? `- **Priority:** ${wi.priority}\n` : '') +
				(wi.tags.length > 0 ? `- **Tags:** ${wi.tags.join(', ')}\n` : ''),
		);
		item.command = {
			command: 'adoWorkbench.boards.openWorkItem',
			title: 'Open Work Item',
			arguments: [wi.id],
		};
		return item;
	}

	public getTreeItem(element: BoardsTreeElement): vscode.TreeItem {
		if (element instanceof WorkItemTreeNode) {
			return this.buildWorkItemTreeItem(element);
		}
		if (element instanceof BoardsCategoryNode) {
			const item = new vscode.TreeItem(element.label, vscode.TreeItemCollapsibleState.Collapsed);
			item.iconPath = new vscode.ThemeIcon(element.icon);
			item.contextValue = `boardsCategory:${element.kind}`;
			return item;
		}
		if (element instanceof BoardsSprintProjectNode) {
			const title = element.entry.team ? `${element.entry.project} (${element.entry.team})` : element.entry.project;
			const item = new vscode.TreeItem(title, vscode.TreeItemCollapsibleState.Collapsed);
			item.description = element.sprintName;
			item.iconPath = new vscode.ThemeIcon('milestone');
			return item;
		}
		if (element instanceof BoardsSavedQueryProjectNode) {
			const item = new vscode.TreeItem(element.project, vscode.TreeItemCollapsibleState.Collapsed);
			item.iconPath = new vscode.ThemeIcon('folder');
			return item;
		}
		if (element instanceof BoardsSavedQueryNode) {
			const item = new vscode.TreeItem(element.item.name ?? 'Query', vscode.TreeItemCollapsibleState.Collapsed);
			item.iconPath = new vscode.ThemeIcon(element.item.isFolder ? 'folder' : 'search');
			item.contextValue = element.item.isFolder ? 'boardsQueryFolder' : 'boardsSavedQuery';
			return item;
		}
		if (element instanceof BoardsCustomQueryNode) {
			const item = new vscode.TreeItem(element.query.label, vscode.TreeItemCollapsibleState.Collapsed);
			item.iconPath = new vscode.ThemeIcon('filter');
			item.contextValue = 'boardsCustomQuery';
			return item;
		}
		const msg = new vscode.TreeItem(element.message, vscode.TreeItemCollapsibleState.None);
		msg.command = element.command;
		return msg;
	}

	private getRootChildren(scope: ProjectTeamEntry[]): BoardsTreeElement[] {
		if (scope.length === 0) {
			return [
				new BoardsMessageNode('Select an Azure Boards project...', {
					command: 'adoWorkbench.boards.selectProjects',
					title: 'Select Projects',
				}),
			];
		}
		const categories: BoardsTreeElement[] = [
			new BoardsCategoryNode('assignedToMe', 'Assigned to Me', 'account'),
			new BoardsCategoryNode('currentSprint', 'Current Sprint', 'milestone'),
			new BoardsCategoryNode('recent', 'Recent', 'history'),
			new BoardsCategoryNode('savedQueries', 'Saved Queries', 'folder-library'),
		];
		if (this._boardsService.getCustomQueries().length > 0) {
			categories.push(new BoardsCategoryNode('customQueries', 'Custom Queries', 'filter'));
		}
		return categories;
	}

	private async getSavedQueryChildren(
		element: BoardsSavedQueryNode,
		multiProject: boolean,
		force: boolean,
	): Promise<BoardsTreeElement[]> {
		if (element.item.isFolder) {
			const children = element.item.children ?? [];
			return children.length > 0
				? children.map(c => new BoardsSavedQueryNode(element.project, c))
				: [new BoardsMessageNode('Empty folder')];
		}
		if (!element.item.id) {
			return [];
		}
		const items = await this._boardsService.runSavedQuery(element.project, element.item.id, force);
		return items.length > 0
			? items.map(wi => new WorkItemTreeNode(wi, multiProject))
			: [new BoardsMessageNode('No matching work items')];
	}

	public async getChildren(element?: BoardsTreeElement): Promise<BoardsTreeElement[]> {
		const isAuth = this._credentialStore.isAuthenticated();
		if (!isAuth && !this._boardsService.hasCachedData()) {
			return [
				new BoardsMessageNode('Sign in to Azure DevOps to view Work Items', {
					command: 'adoWorkbench.signin',
					title: 'Sign in',
				}),
			];
		}

		const scope = this._projectScope.getBoardsScope();
		if (!element) {
			const roots = this.getRootChildren(scope);
			if (!isAuth) {
				return [
					new BoardsMessageNode('Offline — showing cached Work Items (click to sign in)', {
						command: 'adoWorkbench.signin',
						title: 'Sign in',
					}),
					...roots,
				];
			}
			return roots;
		}

		const force = this._forceNextRefresh;
		this._forceNextRefresh = false;
		const multiProject = scope.length > 1;
		if (element instanceof BoardsCategoryNode) {
			return this.getCategoryChildren(element.kind, scope, multiProject, force);
		}
		if (element instanceof BoardsSprintProjectNode) {
			const { items } = await this._boardsService.getCurrentSprintWorkItems(element.entry, force);
			return this.toWorkItemNodes(items, false, 'No work items in current sprint');
		}
		if (element instanceof BoardsSavedQueryProjectNode) {
			const folders = await this._boardsService.getSavedQueryFolders(element.project, force);
			return folders.length > 0
				? folders.map(f => new BoardsSavedQueryNode(element.project, f))
				: [new BoardsMessageNode('No saved queries')];
		}
		if (element instanceof BoardsSavedQueryNode) {
			return this.getSavedQueryChildren(element, multiProject, force);
		}
		if (element instanceof BoardsCustomQueryNode) {
			const items = await this._boardsService.queryWiql(element.query.wiql, element.query.project, 100, force);
			return this.toWorkItemNodes(items, multiProject, 'No matching work items');
		}
		return [];
	}

	private toWorkItemNodes(items: WorkItemSummary[], showProject: boolean, emptyMsg: string): BoardsTreeElement[] {
		return items.length > 0 ? items.map(wi => new WorkItemTreeNode(wi, showProject)) : [new BoardsMessageNode(emptyMsg)];
	}

	private async getCategoryChildren(
		kind: BoardsCategoryNode['kind'],
		scope: ProjectTeamEntry[],
		multiProject: boolean,
		force: boolean,
	): Promise<BoardsTreeElement[]> {
		const projectNames = scope.map(s => s.project);
		switch (kind) {
			case 'assignedToMe':
				return this.toWorkItemNodes(
					await this._boardsService.getAssignedToMe(projectNames, force),
					multiProject,
					'No active work items assigned to you',
				);
			case 'recent':
				return this.toWorkItemNodes(
					await this._boardsService.getRecentWorkItems(projectNames, force),
					multiProject,
					'No recent work items',
				);
			case 'currentSprint':
				return this.getSprintCategoryChildren(scope, force);
			case 'savedQueries':
				return this.getSavedQueriesCategoryChildren(projectNames, force);
			case 'customQueries':
				return this._boardsService.getCustomQueries().map(q => new BoardsCustomQueryNode(q));
		}
	}

	private async getSprintCategoryChildren(scope: ProjectTeamEntry[], force: boolean): Promise<BoardsTreeElement[]> {
		if (scope.length === 1) {
			const { items } = await this._boardsService.getCurrentSprintWorkItems(scope[0], force);
			return this.toWorkItemNodes(items, false, 'No work items in current sprint');
		}
		return scope.map(entry => new BoardsSprintProjectNode(entry));
	}

	private async getSavedQueriesCategoryChildren(projectNames: string[], force: boolean): Promise<BoardsTreeElement[]> {
		if (projectNames.length === 1) {
			const folders = await this._boardsService.getSavedQueryFolders(projectNames[0], force);
			return folders.length > 0
				? folders.map(f => new BoardsSavedQueryNode(projectNames[0], f))
				: [new BoardsMessageNode('No saved queries')];
		}
		return projectNames.map(project => new BoardsSavedQueryProjectNode(project));
	}

	dispose(): void {
		this._disposables.forEach(d => d.dispose());
	}
}
