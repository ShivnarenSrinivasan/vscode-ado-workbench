/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { DirectoryTreeNode } from './directoryTreeNode';
import { ViewedStateFileNode } from './fileChangeNode';
import { TreeNode } from './treeNode';
import { PullRequestModel } from '../../azdo/pullRequestModel';
import { ViewedState } from '../../common/comment';

function refreshAncestorDirectories(node: TreeNode, refresh: (element?: TreeNode) => void): void {
	let current = node.parent;
	while (current instanceof DirectoryTreeNode) {
		refresh(current);
		current = current.parent;
	}
}

export async function handleTreeCheckboxChange(
	e: vscode.TreeCheckboxChangeEvent<TreeNode>,
	refresh: (element?: TreeNode) => void,
): Promise<void> {
	const filesByPr = new Map<PullRequestModel, { viewed: ViewedState; fileNames: string[]; nodes: TreeNode[] }[]>();

	const enqueue = (pr: PullRequestModel, viewed: ViewedState, fileNames: string[], node: TreeNode) => {
		if (fileNames.length === 0) {
			return;
		}
		const list = filesByPr.get(pr) ?? [];
		const existing = list.find(entry => entry.viewed === viewed);
		if (existing) {
			existing.fileNames.push(...fileNames);
			existing.nodes.push(node);
		} else {
			list.push({ viewed, fileNames: [...fileNames], nodes: [node] });
		}
		filesByPr.set(pr, list);
	};

	for (const [node, checkboxState] of e.items) {
		const viewed =
			checkboxState === vscode.TreeItemCheckboxState.Checked ? ViewedState.VIEWED : ViewedState.UNVIEWED;
		if (node instanceof ViewedStateFileNode) {
			enqueue(node.pullRequest, viewed, [node.fileName], node);
		} else if (node instanceof DirectoryTreeNode) {
			const descendants = node.getAllFileNodes();
			if (descendants.length > 0) {
				enqueue(
					descendants[0].pullRequest,
					viewed,
					descendants.map(f => f.fileName),
					node,
				);
			}
		}
	}

	for (const [pr, batches] of filesByPr) {
		for (const batch of batches) {
			await pr.setFilesViewedState(batch.fileNames, batch.viewed);
			for (const node of batch.nodes) {
				refresh(node);
				refreshAncestorDirectories(node, refresh);
			}
		}
	}
}
