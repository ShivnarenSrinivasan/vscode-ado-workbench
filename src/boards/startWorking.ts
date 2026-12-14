/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import path from 'path';
import * as vscode from 'vscode';
import { BoardsService, WorkItemSummary } from './boardsService';
import { IGit, Repository } from '../api/api';
import { CredentialStore } from '../azdo/credentials';
import Logger from '../common/logger';
import { errorMessage } from '../common/utils';
import { SETTINGS_NAMESPACE } from '../constants';

const ID = 'StartWorking';

function trimChar(value: string, ch: string): string {
	let start = 0;
	let end = value.length;
	while (start < end && value[start] === ch) {
		start++;
	}
	while (end > start && value[end - 1] === ch) {
		end--;
	}
	return value.slice(start, end);
}

export function slugifyWorkItemTitle(title: string, maxLength = 40): string {
	const collapsed = title.toLowerCase().replaceAll(/[^a-z0-9]+/g, '-');
	return trimChar(trimChar(collapsed, '-').slice(0, maxLength), '-');
}

export function formatBranchNameFromPattern(
	pattern: string,
	workItem: { id: number; title: string; workItemType: string },
): string {
	const typeSlug = slugifyWorkItemTitle(workItem.workItemType, 20) || 'work';
	const titleSlug = slugifyWorkItemTitle(workItem.title) || `item-${workItem.id}`;
	const replaced = pattern
		.replaceAll('{id}', () => String(workItem.id))
		.replaceAll('{type}', () => typeSlug)
		.replaceAll('{slug}', () => titleSlug)
		.replaceAll(/\/+/g, '/');
	return trimChar(replaced, '/');
}

async function pickTargetRepository(gitApi: IGit): Promise<Repository | undefined> {
	const repos = gitApi.repositories;
	if (repos.length === 0) {
		vscode.window.showWarningMessage('Open a folder containing a Git repository before starting work on a Work Item.');
		return undefined;
	}
	if (repos.length === 1) {
		return repos[0];
	}
	const picked = await vscode.window.showQuickPick(
		repos.map(repo => ({
			label: path.basename(repo.rootUri.fsPath),
			description: repo.state.HEAD?.name ? `on ${repo.state.HEAD.name}` : repo.rootUri.fsPath,
			repo,
		})),
		{
			title: 'Select Repository',
			placeHolder: 'Choose which repository to create the branch in',
		},
	);
	return picked?.repo;
}

async function resolveDefaultBaseBranch(repo: Repository): Promise<string | undefined> {
	try {
		const remoteHead = await repo.getBranch('origin/HEAD').catch(() => {});
		if (remoteHead?.name) {
			return remoteHead.name;
		}
	} catch {
		// Fall through to common default branch names.
	}
	for (const candidate of ['origin/main', 'origin/master', 'main', 'master']) {
		const found = await repo.getBranch(candidate).catch(() => {});
		if (found?.name) {
			return found.name;
		}
	}
	return repo.state.HEAD?.name;
}

async function pickBaseRef(
	repo: Repository,
	workItemId: number,
): Promise<{ cancelled: true } | { cancelled: false; baseRef?: string }> {
	const defaultBase = await resolveDefaultBaseBranch(repo);
	const currentHead = repo.state.HEAD?.name;

	const baseOptions: (vscode.QuickPickItem & { baseRef?: string; isCustom?: boolean })[] = [];
	if (defaultBase) {
		baseOptions.push({
			label: `$(git-branch) ${defaultBase}`,
			description: 'Default branch (recommended)',
			baseRef: defaultBase,
		});
	}
	if (currentHead && currentHead !== defaultBase) {
		baseOptions.push({
			label: `$(git-commit) Current HEAD (${currentHead})`,
			description: 'Branch from currently checked-out commit',
		});
	}
	baseOptions.push({
		label: '$(search) Other branch...',
		description: 'Enter a specific base branch or ref',
		isCustom: true,
	});

	const basePick =
		baseOptions.length === 1
			? baseOptions[0]
			: await vscode.window.showQuickPick(baseOptions, {
					title: `Base branch for #${workItemId}`,
					placeHolder: 'Choose which branch to create your new branch from',
				});
	if (!basePick) {
		return { cancelled: true };
	}
	if (!basePick.isCustom) {
		return { cancelled: false, baseRef: basePick.baseRef };
	}
	const entered = await vscode.window.showInputBox({
		title: `Base ref for #${workItemId}`,
		prompt: 'Enter the base branch or ref name (e.g. origin/develop)',
		value: defaultBase ?? currentHead ?? 'main',
	});
	return entered?.trim() ? { cancelled: false, baseRef: entered.trim() } : { cancelled: true };
}

async function applyWorkItemStartUpdates(
	workItemId: number,
	branchName: string,
	config: vscode.WorkspaceConfiguration,
	boardsService: BoardsService,
	credentialStore: CredentialStore,
): Promise<void> {
	const updates: { assignedTo?: string; state?: string } = {};
	if (config.get<boolean>('boards.assignOnStartWorking', true)) {
		const user = credentialStore.getAuthenticatedUser();
		const identity = user?.providerDisplayName ?? user?.customDisplayName;
		if (identity) {
			updates.assignedTo = identity;
		}
	}
	const targetState = config.get<string>('boards.startWorkingState', '').trim();
	if (targetState) {
		updates.state = targetState;
	}
	if (!updates.assignedTo && !updates.state) {
		return;
	}
	try {
		await boardsService.updateWorkItemFields(workItemId, updates);
	} catch (e) {
		Logger.appendLine(`Branch created, but updating work item #${workItemId} failed: ${errorMessage(e)}`, ID);
		vscode.window.showWarningMessage(
			`Created branch '${branchName}', but updating Work Item #${workItemId} failed: ${errorMessage(e)}`,
		);
	}
}

export async function startWorkingOnWorkItem(
	workItem: Pick<WorkItemSummary, 'id' | 'title' | 'workItemType'>,
	gitApi: IGit,
	boardsService: BoardsService,
	credentialStore: CredentialStore,
): Promise<boolean> {
	const repo = await pickTargetRepository(gitApi);
	if (!repo) {
		return false;
	}

	const config = vscode.workspace.getConfiguration(SETTINGS_NAMESPACE);
	const pattern = config.get<string>('boards.branchPattern') || 'feature/{id}-{slug}';
	const suggestedBranch = formatBranchNameFromPattern(pattern, workItem);

	const baseChoice = await pickBaseRef(repo, workItem.id);
	if (baseChoice.cancelled) {
		return false;
	}

	const branchName = await vscode.window.showInputBox({
		title: `Create branch for #${workItem.id}`,
		prompt: 'Edit branch name if needed',
		value: suggestedBranch,
		validateInput: value => (!value.trim() || /\s/.test(value.trim()) ? 'Enter a valid Git branch name without spaces' : null),
	});
	if (!branchName?.trim()) {
		return false;
	}

	try {
		if (baseChoice.baseRef) {
			const isClean = repo.state.workingTreeChanges.length === 0 && repo.state.indexChanges.length === 0;
			if (isClean && baseChoice.baseRef.startsWith('origin/')) {
				await repo.fetch('origin').catch(e => {
					Logger.appendLine(`Fetch before branch creation skipped: ${errorMessage(e)}`, ID);
				});
			}
			await repo.checkout(baseChoice.baseRef);
		}
		await repo.createBranch(branchName.trim(), true);
	} catch (e) {
		vscode.window.showErrorMessage(`Failed to create branch '${branchName.trim()}': ${errorMessage(e)}`);
		return false;
	}

	await applyWorkItemStartUpdates(workItem.id, branchName.trim(), config, boardsService, credentialStore);
	vscode.window.showInformationMessage(`Checked out '${branchName.trim()}' for Work Item #${workItem.id}.`);
	return true;
}
