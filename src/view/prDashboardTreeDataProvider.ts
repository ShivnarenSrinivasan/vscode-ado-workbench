/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { ReposManagerState } from '../azdo/folderRepositoryManager';
import { PRType } from '../azdo/interface';
import { RepositoriesManager } from '../azdo/repositoriesManager';
import { onDidUpdatePR } from '../commands';
import { PrGroupBy, PrQueryFilter } from '../common/prQuery';
import { ITelemetry } from '../common/telemetry';
import { SETTINGS_NAMESPACE } from '../constants';
import { PRCategoryActionNode, PRCategoryActionType } from './treeNodes/categoryNode';
import { CustomQueryCategoryTreeNode } from './treeNodes/customQueryCategoryNode';
import { DashboardCategoryTreeNode } from './treeNodes/dashboardCategoryNode';
import { handleTreeCheckboxChange } from './treeNodes/treeCheckboxHandler';
import { BaseTreeNode, TreeNode } from './treeNodes/treeNode';

const GROUP_BY_STATE_KEY = 'adoWorkbench.dashboardGroupBy';
const GROUP_BY_OPTIONS: { label: string; description: string; value: PrGroupBy }[] = [
	{ label: 'Flat', description: 'No extra grouping inside categories', value: 'flat' },
	{ label: 'Repository', description: 'Group pull requests by repository', value: 'repo' },
	{ label: 'Author', description: 'Group pull requests by author', value: 'author' },
	{ label: 'Vote / Status', description: 'Group pull requests by review & merge status', value: 'status' },
];

// Single cross-repo view: one category list (Waiting For My Review / Assigned To Me / Created By Me /
// All Active) merged across every FolderRepositoryManager in the workspace, instead of the main
// Pull Requests view's one-subtree-per-repo layout.
export class PullRequestDashboardTreeDataProvider
	implements vscode.TreeDataProvider<TreeNode>, BaseTreeNode, vscode.Disposable
{
	private _onDidChangeTreeData = new vscode.EventEmitter<TreeNode | void>();
	readonly onDidChangeTreeData = this._onDidChangeTreeData.event;
	private _disposables: vscode.Disposable[];
	private _childrenDisposables: vscode.Disposable[];
	private _view: vscode.TreeView<TreeNode>;
	private _reposManager: RepositoriesManager | undefined;
	private _initialized = false;
	private _groupBy: PrGroupBy;

	get view(): vscode.TreeView<TreeNode> {
		return this._view;
	}

	get groupBy(): PrGroupBy {
		return this._groupBy;
	}

	constructor(private _telemetry: ITelemetry, private _workspaceState?: vscode.Memento) {
		this._disposables = [];
		const defaultGroupBy = vscode.workspace
			.getConfiguration(SETTINGS_NAMESPACE)
			.get<PrGroupBy>('defaultGroupBy', 'flat');
		this._groupBy = this._workspaceState?.get<PrGroupBy>(GROUP_BY_STATE_KEY) ?? defaultGroupBy;

		this._disposables.push(
			vscode.commands.registerCommand('adoWorkbench.refreshDashboard', () => {
				this._onDidChangeTreeData.fire();
			}),
		);

		this._disposables.push(
			vscode.commands.registerCommand('adoWorkbench.selectGroupBy', async () => {
				const picked = await vscode.window.showQuickPick(
					GROUP_BY_OPTIONS.map(opt => ({
						...opt,
						picked: opt.value === this._groupBy,
						description: opt.value === this._groupBy ? `${opt.description} (current)` : opt.description,
					})),
					{ placeHolder: 'Group pull requests in the Dashboard sidebar by...' },
				);
				if (!picked || picked.value === this._groupBy) {
					return;
				}
				this._groupBy = picked.value;
				await this._workspaceState?.update(GROUP_BY_STATE_KEY, picked.value);
				this._onDidChangeTreeData.fire();
			}),
		);

		this._disposables.push(
			vscode.commands.registerCommand('adoWorkbench.dashboardLoadMore', (node: DashboardCategoryTreeNode) => {
				node.fetchNextPage = true;
				this._onDidChangeTreeData.fire(node);
			}),
		);

		this._view = vscode.window.createTreeView('azdoprDashboard:azdo', {
			treeDataProvider: this,
			showCollapseAll: true,
			manageCheckboxStateManually: true,
		});
		this._disposables.push(this._view);
		this._disposables.push(
			this._view.onDidChangeCheckboxState(e => {
				void handleTreeCheckboxChange(e, node => this.refresh(node));
			}),
		);
		this._childrenDisposables = [];

		// Merging/closing/etc. a PR (from its overview panel, the main tree, or here) fires this same
		// event everywhere - without it, this view only ever updated on an explicit Refresh click, so
		// a just-merged PR stuck around in "All Active" until you remembered to hit refresh yourself.
		this._disposables.push(onDidUpdatePR(() => this._onDidChangeTreeData.fire()));
		this._disposables.push(
			vscode.workspace.onDidChangeConfiguration(e => {
				const relevant =
					e.affectsConfiguration(`${SETTINGS_NAMESPACE}.fileListLayout`) ||
					e.affectsConfiguration(`${SETTINGS_NAMESPACE}.showAvatars`) ||
					e.affectsConfiguration(`${SETTINGS_NAMESPACE}.showHoverCards`) ||
					e.affectsConfiguration(`${SETTINGS_NAMESPACE}.queries`) ||
					e.affectsConfiguration(`${SETTINGS_NAMESPACE}.defaultGroupBy`);
				if (!relevant) {
					return;
				}
				if (
					e.affectsConfiguration(`${SETTINGS_NAMESPACE}.defaultGroupBy`) &&
					!this._workspaceState?.get<PrGroupBy>(GROUP_BY_STATE_KEY)
				) {
					this._groupBy = vscode.workspace
						.getConfiguration(SETTINGS_NAMESPACE)
						.get<PrGroupBy>('defaultGroupBy', 'flat');
				}
				this._onDidChangeTreeData.fire();
			}),
		);
	}

	async reveal(element: TreeNode, options?: { select?: boolean; focus?: boolean; expand?: boolean }): Promise<void> {
		return this._view.reveal(element, options);
	}

	initialize(reposManager: RepositoriesManager) {
		if (this._initialized) {
			throw new Error('Dashboard tree has already been initialized!');
		}

		this._initialized = true;
		this._reposManager = reposManager;
		this._disposables.push(this._reposManager.onDidChangeState(() => this._onDidChangeTreeData.fire()));
		this._disposables.push(
			...this._reposManager.folderManagers.map(manager =>
				manager.onDidChangeRepositories(() => this._onDidChangeTreeData.fire()),
			),
		);

		this.refresh();
	}

	refresh(node?: TreeNode) {
		return node ? this._onDidChangeTreeData.fire(node) : this._onDidChangeTreeData.fire();
	}

	getTreeItem(element: TreeNode): vscode.TreeItem {
		return element.getTreeItem();
	}

	async getChildren(element?: TreeNode): Promise<TreeNode[]> {
		if (!this._reposManager) {
			return [];
		}

		if (this._reposManager.state === ReposManagerState.Initializing) {
			return [new PRCategoryActionNode(this, PRCategoryActionType.Initializing)];
		}

		if (this._reposManager.folderManagers.length === 0) {
			return [new PRCategoryActionNode(this, PRCategoryActionType.NoGitRepositories)];
		}

		if (!element) {
			if (this._childrenDisposables && this._childrenDisposables.length) {
				this._childrenDisposables.forEach(dispose => dispose.dispose());
			}

			const getGroupBy = () => this._groupBy;
			const result: TreeNode[] = [
				new DashboardCategoryTreeNode(this, this._reposManager, this._telemetry, PRType.NeedsMyReview, getGroupBy),
				new DashboardCategoryTreeNode(this, this._reposManager, this._telemetry, PRType.AssignedToMe, getGroupBy),
				new DashboardCategoryTreeNode(this, this._reposManager, this._telemetry, PRType.CreatedByMe, getGroupBy),
				new DashboardCategoryTreeNode(this, this._reposManager, this._telemetry, PRType.AllActive, getGroupBy),
			];
			const customQueries = vscode.workspace
				.getConfiguration(SETTINGS_NAMESPACE)
				.get<PrQueryFilter[]>('queries', []);
			if (Array.isArray(customQueries)) {
				customQueries.forEach((query, index) => {
					if (query && typeof query === 'object' && query.label) {
						result.push(new CustomQueryCategoryTreeNode(this, this._reposManager!, query, getGroupBy, index));
					}
				});
			}
			this._childrenDisposables = result;
			return result;
		}

		return element.getChildren();
	}

	async getParent(element: TreeNode): Promise<TreeNode | undefined> {
		return element.getParent();
	}

	dispose() {
		this._disposables.forEach(dispose => dispose.dispose());
	}
}
