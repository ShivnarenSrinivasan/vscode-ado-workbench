/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import path from 'path';
import * as vscode from 'vscode';
import { DecorationProvider } from './treeDecorationProvider';
import { REMOTES_SETTING, ReposManagerState } from '../azdo/folderRepositoryManager';
import { PRType } from '../azdo/interface';
import { enrichPullRequestsWithWorkItems } from '../azdo/prWorkItemEnrichment';
import { PullRequestModel } from '../azdo/pullRequestModel';
import { RepositoriesManager } from '../azdo/repositoriesManager';
import { onDidUpdatePR } from '../commands';
import {
	groupPrCandidates,
	matchesPrQuery,
	PrGroupBy,
	PrQueryFilter,
	PrSortBy,
	queryNeedsWorkItems,
	sortPrCandidates,
} from '../common/prQuery';
import { ITelemetry } from '../common/telemetry';
import { SETTINGS_NAMESPACE } from '../constants';
import { fetchDashboardCategory } from './dashboardData';
import { FileViewedDecorationProvider } from './fileViewedDecorationProvider';
import { PrDiagnosticsDecorationProvider } from './prDiagnosticsDecorationProvider';
import { clearPrDiagnosticsCache, enrichPrDiagnostics, onDidChangePrDiagnostics } from '../azdo/prDiagnosticsService';
import { CategoryTreeNode, PRCategoryActionNode, PRCategoryActionType } from './treeNodes/categoryNode';
import { DashboardPRNode } from './treeNodes/dashboardPRNode';
import { PrGroupTreeNode, prToQueryCandidate } from './treeNodes/prGroupNode';
import { PRNode } from './treeNodes/pullRequestNode';
import { handleTreeCheckboxChange } from './treeNodes/treeCheckboxHandler';
import { BaseTreeNode, TreeNode } from './treeNodes/treeNode';

const SCOPE_STATE_KEY = 'adoWorkbench.prsScope';
const GROUP_BY_STATE_KEY = 'adoWorkbench.prsGroupBy';
const SORT_BY_STATE_KEY = 'adoWorkbench.prsSortBy';
const SIDEBAR_PAGE_SIZE = 25;

type BuiltinScope = 'allActive' | 'needsMyReview' | 'assignedToMe' | 'createdByMe' | 'local';
type PrScope = BuiltinScope | `query:${number}`;

const BUILTIN_SCOPES: { value: BuiltinScope; label: string; description: string; prType: PRType }[] = [
	{ value: 'allActive', label: 'All Active', description: 'All active pull requests', prType: PRType.AllActive },
	{
		value: 'needsMyReview',
		label: 'Waiting For My Review',
		description: 'Active PRs where your vote is pending',
		prType: PRType.NeedsMyReview,
	},
	{
		value: 'assignedToMe',
		label: 'Assigned To Me',
		description: 'Active PRs where you are a reviewer',
		prType: PRType.AssignedToMe,
	},
	{
		value: 'createdByMe',
		label: 'Created By Me',
		description: 'Active PRs you authored',
		prType: PRType.CreatedByMe,
	},
	{
		value: 'local',
		label: 'Local Branches',
		description: 'PRs linked to local git branches',
		prType: PRType.LocalPullRequest,
	},
];

const GROUP_BY_OPTIONS: { label: string; description: string; value: PrGroupBy }[] = [
	{ label: 'Flat', description: 'Direct flat list of pull requests', value: 'flat' },
	{ label: 'Repository', description: 'Group pull requests by repository', value: 'repo' },
	{ label: 'Author', description: 'Group pull requests by author', value: 'author' },
	{ label: 'Vote / Status', description: 'Group pull requests by review & merge status', value: 'status' },
];

const SORT_BY_OPTIONS: { label: string; description: string; value: PrSortBy }[] = [
	{ label: 'Recent Activity', description: 'Most recently updated first', value: 'activity' },
	{ label: 'Created Date', description: 'Newest created first', value: 'created' },
	{ label: 'Title', description: 'Alphabetical by PR title', value: 'title' },
	{ label: 'Work Item Priority', description: 'Highest linked work-item priority (P1) first', value: 'priority' },
];

export class PullRequestsTreeDataProvider implements vscode.TreeDataProvider<TreeNode>, BaseTreeNode, vscode.Disposable {
	private _onDidChangeTreeData = new vscode.EventEmitter<TreeNode | void>();
	readonly onDidChangeTreeData = this._onDidChangeTreeData.event;
	private _onDidChange = new vscode.EventEmitter<vscode.Uri>();
	get onDidChange(): vscode.Event<vscode.Uri> {
		return this._onDidChange.event;
	}
	private _disposables: vscode.Disposable[];
	private _childrenDisposables: vscode.Disposable[];
	private _view: vscode.TreeView<TreeNode>;
	private _reposManager: RepositoriesManager | undefined;
	private _initialized: boolean = false;
	private _scope: PrScope;
	private _groupBy: PrGroupBy;
	private _sortBy: PrSortBy;
	private _visibleLimit: number = SIDEBAR_PAGE_SIZE;
	private _cachedEntries:
		| {
				scope: PrScope;
				sortBy: PrSortBy;
				items: {
					folderManager: import('../azdo/folderRepositoryManager').FolderRepositoryManager;
					pr: PullRequestModel;
					repoLabel: string;
					candidate: import('../common/prQuery').PrQueryCandidate;
				}[];
		  }
		| undefined;
	// Syncs the extension's folder managers against the live git repo list. Run on every root render so
	// a repo the git extension opened late (nested repos race window/reload) appears without a reload -
	// clicking Refresh is enough. Set by extension.ts.
	private _reconcileRepositories?: () => void;

	setRepositoryReconciler(reconcile: () => void): void {
		this._reconcileRepositories = reconcile;
	}

	get view(): vscode.TreeView<TreeNode> {
		return this._view;
	}

	constructor(private _telemetry: ITelemetry, private _workspaceState?: vscode.Memento) {
		this._disposables = [];
		const defaultGroupBy = vscode.workspace
			.getConfiguration(SETTINGS_NAMESPACE)
			.get<PrGroupBy>('defaultGroupBy', 'flat');
		this._scope = this._workspaceState?.get<PrScope>(SCOPE_STATE_KEY) ?? 'allActive';
		this._groupBy = this._workspaceState?.get<PrGroupBy>(GROUP_BY_STATE_KEY) ?? defaultGroupBy;
		this._sortBy = this._workspaceState?.get<PrSortBy>(SORT_BY_STATE_KEY) ?? 'activity';

		this._disposables.push(vscode.window.registerFileDecorationProvider(DecorationProvider));
		this._disposables.push(vscode.window.registerFileDecorationProvider(FileViewedDecorationProvider));
		this._disposables.push(vscode.window.registerFileDecorationProvider(PrDiagnosticsDecorationProvider));
		this._disposables.push(
			onDidChangePrDiagnostics(() => {
				// Re-render tree items so avatar status overlays pick up newly enriched readiness.
				this._onDidChangeTreeData.fire();
			}),
		);
		this._disposables.push(
			vscode.commands.registerCommand('adoWorkbench.refreshList', _ => {
				this._visibleLimit = SIDEBAR_PAGE_SIZE;
				this._cachedEntries = undefined;
				clearPrDiagnosticsCache();
				this._onDidChangeTreeData.fire();
			}),
		);

		this._disposables.push(
			vscode.commands.registerCommand('adoWorkbench.showMorePRs', () => {
				this._visibleLimit += SIDEBAR_PAGE_SIZE;
				this._onDidChangeTreeData.fire();
			}),
		);

		this._disposables.push(
			vscode.commands.registerCommand('adoWorkbench.loadMore', (node: CategoryTreeNode) => {
				node.fetchNextPage = true;
				this._onDidChangeTreeData.fire(node);
			}),
		);

		this._disposables.push(
			vscode.commands.registerCommand('adoWorkbench.selectFilter', async () => {
				const customQueries = this.getCustomQueries();
				const items: { label: string; description: string; value: PrScope }[] = [
					...BUILTIN_SCOPES.map(s => ({
						label: s.label,
						description: s.value === this._scope ? `${s.description} (current)` : s.description,
						value: s.value as PrScope,
					})),
					...customQueries.map((q, index) => {
						const val: PrScope = `query:${index}`;
						return {
							label: `$(filter) ${q.label}`,
							description: val === this._scope ? 'Saved query (current)' : 'Saved query',
							value: val,
						};
					}),
				];
				const picked = await vscode.window.showQuickPick(items, {
					placeHolder: 'Filter pull requests in sidebar...',
				});
				if (!picked || picked.value === this._scope) {
					return;
				}
				this._scope = picked.value;
				this._visibleLimit = SIDEBAR_PAGE_SIZE;
				this._cachedEntries = undefined;
				await this._workspaceState?.update(SCOPE_STATE_KEY, picked.value);
				this.updateViewDescription();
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
					{ placeHolder: 'Group pull requests by...' },
				);
				if (!picked || picked.value === this._groupBy) {
					return;
				}
				this._groupBy = picked.value;
				await this._workspaceState?.update(GROUP_BY_STATE_KEY, picked.value);
				this.updateViewDescription();
				this._onDidChangeTreeData.fire();
			}),
		);

		this._disposables.push(
			vscode.commands.registerCommand('adoWorkbench.selectSortBy', async () => {
				const picked = await vscode.window.showQuickPick(
					SORT_BY_OPTIONS.map(opt => ({
						...opt,
						picked: opt.value === this._sortBy,
						description: opt.value === this._sortBy ? `${opt.description} (current)` : opt.description,
					})),
					{ placeHolder: 'Sort pull requests by...' },
				);
				if (!picked || picked.value === this._sortBy) {
					return;
				}
				this._sortBy = picked.value;
				this._visibleLimit = SIDEBAR_PAGE_SIZE;
				this._cachedEntries = undefined;
				await this._workspaceState?.update(SORT_BY_STATE_KEY, picked.value);
				this.updateViewDescription();
				this._onDidChangeTreeData.fire();
			}),
		);

		this._disposables.push(
			onDidUpdatePR(() => {
				this._cachedEntries = undefined;
				this._onDidChangeTreeData.fire();
			}),
		);

		this._disposables.push(
			vscode.commands.registerCommand('adoWorkbench.revealPullRequestInTree', (pr: PullRequestModel) =>
				this.revealPullRequestInTree(pr),
			),
		);

		this._view = vscode.window.createTreeView('adoWorkbench.pullRequests', {
			treeDataProvider: this,
			showCollapseAll: true,
			manageCheckboxStateManually: true,
		});

		this._disposables.push(this._view);
		this.updateViewDescription();
		this._disposables.push(
			this._view.onDidChangeCheckboxState(e => {
				void handleTreeCheckboxChange(e, node => this.refresh(node));
			}),
		);
		this._childrenDisposables = [];

		this._disposables.push(
			vscode.commands.registerCommand('adoWorkbench.configurePRViewlet', async () => {
				const isLoggedIn = this._reposManager?.state === ReposManagerState.RepositoriesLoaded;
				const configuration = await vscode.window.showQuickPick([
					'Configure Project Name...',
					'Configure Organization URL...',
					...(isLoggedIn ? ['Sign out of Azure Devops...'] : []),
				]);

				const { name, publisher } = require('../../package.json') as { name: string; publisher: string };
				const extensionId = `${publisher}.${name}`;

				switch (configuration) {
					case 'Configure Project Name...':
						return vscode.commands.executeCommand(
							'workbench.action.openSettings',
							`@ext:${extensionId} projectName`,
						);
					case 'Configure Organization URL...':
						return vscode.commands.executeCommand('workbench.action.openSettings', `@ext:${extensionId} orgUrl`);
					case 'Sign out of Azure Devops...':
						return vscode.commands.executeCommand('adoWorkbench.signout');
					default:
						return;
				}
			}),
		);

		this._disposables.push(
			vscode.workspace.onDidChangeConfiguration(e => {
				const relevant =
					e.affectsConfiguration(`${SETTINGS_NAMESPACE}.fileListLayout`) ||
					e.affectsConfiguration(`${SETTINGS_NAMESPACE}.showAvatars`) ||
					e.affectsConfiguration(`${SETTINGS_NAMESPACE}.showHoverCards`) ||
					e.affectsConfiguration(`${SETTINGS_NAMESPACE}.queries`) ||
					e.affectsConfiguration(`${SETTINGS_NAMESPACE}.defaultGroupBy`) ||
					e.affectsConfiguration(`${SETTINGS_NAMESPACE}.repositories`);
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
				this.updateViewDescription();
				this._onDidChangeTreeData.fire();
			}),
		);
	}

	private getCustomQueries(): PrQueryFilter[] {
		const queries = vscode.workspace.getConfiguration(SETTINGS_NAMESPACE).get<PrQueryFilter[]>('queries', []);
		return Array.isArray(queries) ? queries.filter(q => q && typeof q === 'object' && Boolean(q.label)) : [];
	}

	private resolveActiveQuery(): { label: string; prType: PRType; customQuery?: PrQueryFilter } {
		if (this._scope.startsWith('query:')) {
			const index = Number(this._scope.slice('query:'.length));
			const custom = this.getCustomQueries()[index];
			if (custom) {
				return { label: custom.label ?? 'Custom Query', prType: PRType.AllActive, customQuery: custom };
			}
		}
		const builtin = BUILTIN_SCOPES.find(s => s.value === this._scope) ?? BUILTIN_SCOPES[0];
		return { label: builtin.label, prType: builtin.prType };
	}

	private updateViewDescription(): void {
		const { label, customQuery } = this.resolveActiveQuery();
		const effectiveGroup = customQuery?.groupBy ?? this._groupBy;
		const groupLabel = GROUP_BY_OPTIONS.find(g => g.value === effectiveGroup)?.label;
		const parts = [label];
		if (effectiveGroup !== 'flat' && groupLabel) {
			parts.push(`by ${groupLabel}`);
		}
		if (this._sortBy !== 'activity') {
			const sortLabel = SORT_BY_OPTIONS.find(s => s.value === this._sortBy)?.label;
			if (sortLabel) {
				parts.push(sortLabel);
			}
		}
		this._view.description = parts.join(' • ');
	}

	async reveal(element: TreeNode, options?: { select?: boolean; focus?: boolean; expand?: boolean }): Promise<void> {
		return this._view.reveal(element, options);
	}

	// Selects the pull request in the tree that matches the given model, so the node highlights when its
	// overview tab is focused (parity with the GitHub PR extension). Best-effort: a collapsed view
	// container, an unloaded tree, or a PR that is not in the active filter simply does nothing.
	async revealPullRequestInTree(pullRequestModel: PullRequestModel): Promise<void> {
		if (!this._view.visible) {
			return;
		}
		try {
			const roots = await this.getChildren();
			for (const node of roots) {
				if (node instanceof PRNode && node.pullRequestModel.equals(pullRequestModel)) {
					await this._view.reveal(node, { select: true, focus: false, expand: true });
					return;
				}
				if (node instanceof PrGroupTreeNode) {
					const children = await node.getChildren();
					const match = children.find(
						(child): child is PRNode => child instanceof PRNode && child.pullRequestModel.equals(pullRequestModel),
					);
					if (match) {
						await this._view.reveal(match, { select: true, focus: false, expand: true });
						return;
					}
				}
			}
		} catch {
			// Reveal is a convenience; never let it throw into a panel focus/open handler.
		}
	}

	initialize(reposManager: RepositoriesManager) {
		if (this._initialized) {
			throw new Error('Tree has already been initialized!');
		}

		this._initialized = true;
		this._reposManager = reposManager;
		this._disposables.push(
			this._reposManager.onDidChangeState(() => {
				this._onDidChangeTreeData.fire();
			}),
		);
		this._disposables.push(
			...this._reposManager.folderManagers.map(manager => {
				return manager.onDidChangeRepositories(() => {
					this._onDidChangeTreeData.fire();
				});
			}),
		);

		this.refresh();
	}

	refresh(node?: TreeNode) {
		return node ? this._onDidChangeTreeData.fire(node) : this._onDidChangeTreeData.fire();
	}

	getTreeItem(element: TreeNode): vscode.TreeItem {
		return element.getTreeItem();
	}

	private needsRemotes() {
		if (this._reposManager?.state === ReposManagerState.NeedsAuthentication) {
			return Promise.resolve([]);
		}

		const remotesSetting = vscode.workspace.getConfiguration(SETTINGS_NAMESPACE).get<string[]>(REMOTES_SETTING);
		if (remotesSetting) {
			return Promise.resolve([
				new PRCategoryActionNode(this, PRCategoryActionType.NoMatchingRemotes),
				new PRCategoryActionNode(this, PRCategoryActionType.ConfigureRemotes),
			]);
		}

		return Promise.resolve([new PRCategoryActionNode(this, PRCategoryActionType.NoRemotes)]);
	}

	async getChildren(element?: TreeNode): Promise<TreeNode[]> {
		// Reconcile against the live git repo list before building the root, so a late-opened repo shows
		// up on the next render / Refresh instead of waiting for another reload.
		if (!element) {
			this._reconcileRepositories?.();
		}

		if (!this._reposManager) {
			return !vscode.workspace.workspaceFolders
				? Promise.resolve([new PRCategoryActionNode(this, PRCategoryActionType.NoOpenFolder)])
				: Promise.resolve([new PRCategoryActionNode(this, PRCategoryActionType.NoGitRepositories)]);
		}

		if (this._reposManager.state === ReposManagerState.Initializing) {
			return [new PRCategoryActionNode(this, PRCategoryActionType.Initializing)];
		}

		if (this._reposManager.folderManagers.filter(manager => manager.getGitHubRemotes().length > 0).length === 0) {
			return this.needsRemotes();
		}

		if (!element) {
			if (this._childrenDisposables && this._childrenDisposables.length) {
				this._childrenDisposables.forEach(dispose => dispose.dispose());
			}
			const result = await this.buildRootNodes();
			this._childrenDisposables = result;
			return result;
		}

		if (this._reposManager.folderManagers.filter(manager => manager.repository.state.remotes.length > 0).length === 0) {
			return [new PRCategoryActionNode(this, PRCategoryActionType.Empty)];
		}

		return element.getChildren();
	}

	private async loadSortedEntries(
		prType: PRType,
		customQuery: PrQueryFilter | undefined,
		effectiveSortBy: PrSortBy,
		effectiveSortDir: 'asc' | 'desc',
	): Promise<{
		needLogin: boolean;
		items: {
			folderManager: import('../azdo/folderRepositoryManager').FolderRepositoryManager;
			pr: PullRequestModel;
			repoLabel: string;
			candidate: import('../common/prQuery').PrQueryCandidate;
		}[];
	}> {
		if (
			this._cachedEntries &&
			this._cachedEntries.scope === this._scope &&
			this._cachedEntries.sortBy === effectiveSortBy
		) {
			return { needLogin: false, items: this._cachedEntries.items };
		}

		const fetched = await fetchDashboardCategory(this._reposManager!.folderManagers, prType, false);
		if (fetched.entries.length === 0) {
			return { needLogin: fetched.needLogin, items: [] };
		}

		const needsWorkItems =
			effectiveSortBy === 'priority' || (customQuery !== undefined && queryNeedsWorkItems(customQuery));
		const workItemsMap = needsWorkItems
			? await enrichPullRequestsWithWorkItems(fetched.entries.map(e => e.pr))
			: undefined;

		const annotated = fetched.entries.map(entry => {
			const repoLabel = path.basename(entry.folderManager.repository.rootUri.fsPath);
			const candidate = prToQueryCandidate(entry.pr, repoLabel, workItemsMap?.get(entry.pr.url));
			return { ...entry, repoLabel, candidate };
		});

		const filtered = customQuery ? annotated.filter(item => matchesPrQuery(item.candidate, customQuery)) : annotated;
		const sorted = sortPrCandidates(filtered, item => item.candidate, effectiveSortBy, effectiveSortDir);
		this._cachedEntries = { scope: this._scope, sortBy: effectiveSortBy, items: sorted };
		// Progressive background diagnostics enrichment (bounded concurrency + fingerprint/TTL cache).
		void enrichPrDiagnostics(sorted.slice(0, this._visibleLimit).map(item => item.pr));
		return { needLogin: false, items: sorted };
	}

	private async buildRootNodes(): Promise<TreeNode[]> {
		const { prType, customQuery } = this.resolveActiveQuery();
		const effectiveSortBy = customQuery?.sortBy ?? this._sortBy;
		const effectiveSortDir = customQuery?.sortDirection ?? (effectiveSortBy === 'title' ? 'asc' : 'desc');

		const { needLogin, items: sorted } = await this.loadSortedEntries(
			prType,
			customQuery,
			effectiveSortBy,
			effectiveSortDir,
		);
		if (sorted.length === 0) {
			return [new PRCategoryActionNode(this, needLogin ? PRCategoryActionType.Login : PRCategoryActionType.Empty)];
		}

		const visible = sorted.slice(0, this._visibleLimit);
		const remaining = sorted.length - visible.length;
		const effectiveGroupBy = customQuery?.groupBy ?? this._groupBy;
		const multiRepo = this._reposManager!.folderManagers.length > 1;

		let nodes: TreeNode[];
		if (effectiveGroupBy === 'flat') {
			nodes = visible.map(
				({ folderManager, pr, repoLabel }) => new DashboardPRNode(this, folderManager, pr, repoLabel, multiRepo),
			);
		} else {
			const groups = groupPrCandidates(visible, item => item.candidate, effectiveGroupBy);
			nodes = groups.map(group => {
				const prNodes: TreeNode[] = [];
				const groupNode = new PrGroupTreeNode(this, group.label, prNodes, `prs#${this._scope}`, effectiveGroupBy);
				for (const { folderManager, pr, repoLabel } of group.items) {
					prNodes.push(
						new DashboardPRNode(groupNode, folderManager, pr, repoLabel, multiRepo && effectiveGroupBy !== 'repo'),
					);
				}
				return groupNode;
			});
		}

		if (remaining > 0) {
			const showMoreNode = new PRCategoryActionNode(this, PRCategoryActionType.More, undefined, 'adoWorkbench.showMorePRs');
			showMoreNode.label = `Show more (${remaining} remaining)`;
			nodes.push(showMoreNode);
		}

		return nodes;
	}

	async getParent(element: TreeNode): Promise<TreeNode | undefined> {
		return element.getParent();
	}

	dispose() {
		this._disposables.forEach(dispose => dispose.dispose());
	}
}
