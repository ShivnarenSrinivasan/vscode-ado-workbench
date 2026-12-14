/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import path from 'path';
import * as vscode from 'vscode';
import { PRCategoryActionNode, PRCategoryActionType } from './categoryNode';
import { DashboardPRNode } from './dashboardPRNode';
import { PrGroupTreeNode, prToQueryCandidate } from './prGroupNode';
import { TreeNode, TreeNodeParent } from './treeNode';
import { PRType } from '../../azdo/interface';
import { enrichPullRequestsWithWorkItems } from '../../azdo/prWorkItemEnrichment';
import { RepositoriesManager } from '../../azdo/repositoriesManager';
import {
	groupPrCandidates,
	matchesPrQuery,
	PrGroupBy,
	PrQueryFilter,
	queryNeedsWorkItems,
	sortPrCandidates,
} from '../../common/prQuery';
import { fetchDashboardCategory } from '../dashboardData';

export class CustomQueryCategoryTreeNode extends TreeNode implements vscode.TreeItem {
	public collapsibleState = vscode.TreeItemCollapsibleState.Collapsed;
	public id: string;
	public label: string;

	constructor(
		public parent: TreeNodeParent,
		private _reposManager: RepositoriesManager,
		private _query: PrQueryFilter,
		private _getGroupBy: () => PrGroupBy,
		index: number,
	) {
		super();
		this.label = _query.label || `Custom Query ${index + 1}`;
		this.id = `dashboard#customQuery#${index}#${this.label}`;
	}

	async getChildren(): Promise<TreeNode[]> {
		if (this.childrenDisposables && this.childrenDisposables.length) {
			this.childrenDisposables.forEach(dp => dp.dispose());
		}

		const result = await fetchDashboardCategory(this._reposManager.folderManagers, PRType.AllActive, false);
		if (result.entries.length === 0) {
			const category = result.needLogin ? PRCategoryActionType.Login : PRCategoryActionType.Empty;
			const empty = [new PRCategoryActionNode(this, category)];
			this.childrenDisposables = empty;
			return empty;
		}

		const workItemsMap = queryNeedsWorkItems(this._query)
			? await enrichPullRequestsWithWorkItems(result.entries.map(e => e.pr))
			: undefined;

		const annotated = result.entries.map(entry => {
			const repoLabel = path.basename(entry.folderManager.repository.rootUri.fsPath);
			const candidate = prToQueryCandidate(entry.pr, repoLabel, workItemsMap?.get(entry.pr.url));
			return { ...entry, repoLabel, candidate };
		});

		const filtered = annotated.filter(item => matchesPrQuery(item.candidate, this._query));
		if (filtered.length === 0) {
			const empty = [new PRCategoryActionNode(this, PRCategoryActionType.Empty)];
			this.childrenDisposables = empty;
			return empty;
		}

		const sorted = sortPrCandidates(
			filtered,
			item => item.candidate,
			this._query.sortBy ?? 'activity',
			this._query.sortDirection ?? 'desc',
		);

		const effectiveGroupBy = this._query.groupBy ?? this._getGroupBy();
		const multiRepo = this._reposManager.folderManagers.length > 1;
		if (effectiveGroupBy === 'flat') {
			const nodes: TreeNode[] = sorted.map(
				({ folderManager, pr, repoLabel }) => new DashboardPRNode(this, folderManager, pr, repoLabel, multiRepo),
			);
			this.childrenDisposables = nodes;
			return nodes;
		}

		const groups = groupPrCandidates(sorted, item => item.candidate, effectiveGroupBy);
		const groupNodes: TreeNode[] = groups.map(group => {
			const prNodes: TreeNode[] = [];
			const groupNode = new PrGroupTreeNode(this, group.label, prNodes, this.id, effectiveGroupBy);
			for (const { folderManager, pr, repoLabel } of group.items) {
				prNodes.push(
					new DashboardPRNode(groupNode, folderManager, pr, repoLabel, multiRepo && effectiveGroupBy !== 'repo'),
				);
			}
			return groupNode;
		});
		this.childrenDisposables = groupNodes;
		return groupNodes;
	}

	getTreeItem(): vscode.TreeItem {
		return {
			id: this.id,
			label: this.label,
			collapsibleState: this.collapsibleState,
			iconPath: new vscode.ThemeIcon('filter', new vscode.ThemeColor('charts.orange')),
		};
	}
}
