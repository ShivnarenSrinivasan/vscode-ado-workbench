/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { PullRequestAsyncStatus } from 'azure-devops-node-api/interfaces/GitInterfaces';
import * as vscode from 'vscode';
import { TreeNode, TreeNodeParent } from './treeNode';
import { PullRequestModel } from '../../azdo/pullRequestModel';
import { LinkedWorkItemSummary, PrGroupBy, PrQueryCandidate } from '../../common/prQuery';
import { RepoDisplayMap, resolveRepoDisplay } from '../../common/repoDisplay';
import { SETTINGS_NAMESPACE } from '../../constants';
import { getActivityDate } from '../dashboardData';

export function prToQueryCandidate(
	pr: PullRequestModel,
	repoLabel: string,
	workItems?: LinkedWorkItemSummary[],
): PrQueryCandidate {
	let blocker: 'conflicts' | 'blocked by policy' | undefined;
	if (pr.item.mergeStatus === PullRequestAsyncStatus.Conflicts) {
		blocker = 'conflicts';
	} else if (pr.item.mergeStatus === PullRequestAsyncStatus.RejectedByPolicy) {
		blocker = 'blocked by policy';
	}

	const createdAt = pr.item.creationDate ? new Date(pr.item.creationDate).getTime() : 0;
	const activityAt = getActivityDate(pr)?.getTime() ?? createdAt;

	return {
		repoLabel,
		number: pr.getPullRequestId(),
		title: pr.item.title ?? '',
		authorName: pr.item.createdBy?.displayName,
		authorLogin: pr.item.createdBy?.uniqueName,
		sourceBranch: pr.head?.ref,
		targetBranch: pr.base?.ref,
		isDraft: Boolean(pr.isDraft),
		tags: (pr.item.labels ?? [])
			.filter(l => l.active !== false && l.name)
			.map(l => l.name!),
		reviewerNames: (pr.item.reviewers ?? [])
			.flatMap(r => [r.displayName, r.uniqueName])
			.filter((name): name is string => Boolean(name)),
		votes: (pr.item.reviewers ?? []).map(r => r.vote ?? 0),
		blocker,
		createdAtMs: Number.isNaN(createdAt) ? 0 : createdAt,
		activityAtMs: Number.isNaN(activityAt) ? 0 : activityAt,
		workItems,
	};
}

function iconForStatusBucket(label: string): vscode.ThemeIcon {
	switch (label) {
		case 'Conflicts / Blocked':
			return new vscode.ThemeIcon('error', new vscode.ThemeColor('list.errorForeground'));
		case 'Waiting / Rejected':
			return new vscode.ThemeIcon('warning', new vscode.ThemeColor('list.warningForeground'));
		case 'Needs Review':
			return new vscode.ThemeIcon('comment-discussion', new vscode.ThemeColor('charts.yellow'));
		case 'Draft':
			return new vscode.ThemeIcon('git-pull-request-draft', new vscode.ThemeColor('descriptionForeground'));
		case 'Approved':
			return new vscode.ThemeIcon('pass-filled', new vscode.ThemeColor('testing.iconPassed'));
		default:
			return new vscode.ThemeIcon('folder');
	}
}

export class PrGroupTreeNode extends TreeNode implements vscode.TreeItem {
	public collapsibleState = vscode.TreeItemCollapsibleState.Expanded;
	public description: string;
	public id: string;

	constructor(
		public parent: TreeNodeParent,
		public label: string,
		private _children: TreeNode[],
		idPrefix: string,
		private _groupBy: PrGroupBy = 'status',
	) {
		super();
		this.description = `(${_children.length})`;
		this.id = `${idPrefix}#group#${label}`;
		this.childrenDisposables = _children;
	}

	async getChildren(): Promise<TreeNode[]> {
		return this._children;
	}

	private resolveIconAndLabel(): { displayLabel: string; iconPath: vscode.ThemeIcon } {
		if (this._groupBy === 'status') {
			return { displayLabel: this.label, iconPath: iconForStatusBucket(this.label) };
		}
		if (this._groupBy === 'author') {
			return {
				displayLabel: this.label,
				iconPath: new vscode.ThemeIcon('account', new vscode.ThemeColor('charts.blue')),
			};
		}
		if (this._groupBy === 'repo') {
			const repoMap = vscode.workspace
				.getConfiguration(SETTINGS_NAMESPACE)
				.get<RepoDisplayMap>('repositories');
			const resolved = resolveRepoDisplay(this.label, repoMap);
			return {
				displayLabel: resolved.label,
				iconPath: new vscode.ThemeIcon(resolved.icon, new vscode.ThemeColor('charts.blue')),
			};
		}
		return { displayLabel: this.label, iconPath: new vscode.ThemeIcon('folder') };
	}

	getTreeItem(): vscode.TreeItem {
		const { displayLabel, iconPath } = this.resolveIconAndLabel();
		return {
			id: this.id,
			label: displayLabel,
			description: `(${this._children.length})`,
			collapsibleState: this.collapsibleState,
			iconPath,
		};
	}
}
