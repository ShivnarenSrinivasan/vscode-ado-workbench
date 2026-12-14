/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { PRNode } from './pullRequestNode';
import { TreeNodeParent } from './treeNode';
import { FolderRepositoryManager } from '../../azdo/folderRepositoryManager';
import { PullRequestModel } from '../../azdo/pullRequestModel';
import { RepoDisplayMap, resolveRepoDisplay } from '../../common/repoDisplay';
import { SETTINGS_NAMESPACE } from '../../constants';

// Same node as the per-repo PRNode (same expand-to-files behavior), with optional configured repo
// badge label in its description when viewing PRs across multiple repos.
export class DashboardPRNode extends PRNode {
	constructor(
		parent: TreeNodeParent,
		folderReposManager: FolderRepositoryManager,
		pullRequestModel: PullRequestModel,
		private _repoLabel: string,
		private _showRepoBadge: boolean = true,
	) {
		super(parent, folderReposManager, pullRequestModel, false);
	}

	private getResolvedRepoLabel(): string {
		const repoMap = vscode.workspace
			.getConfiguration(SETTINGS_NAMESPACE)
			.get<RepoDisplayMap>('repositories');
		return resolveRepoDisplay(this._repoLabel, repoMap).label;
	}

	override getCachedTooltip(): vscode.MarkdownString {
		return super.getCachedTooltip(this.getResolvedRepoLabel());
	}

	getTreeItem(): vscode.TreeItem {
		const item = super.getTreeItem();
		if (this._showRepoBadge) {
			const badge = this.getResolvedRepoLabel();
			const existingDesc = typeof item.description === 'string' ? item.description : '';
			item.description = existingDesc ? `${badge} • ${existingDesc}` : badge;
		}
		item.id = `dashboard#${this._repoLabel}#${item.id}`;
		if (item.tooltip !== undefined) {
			item.tooltip = this.getCachedTooltip();
		}
		return item;
	}
}
