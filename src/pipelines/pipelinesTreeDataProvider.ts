/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { BuildResult, BuildStatus } from 'azure-devops-node-api/interfaces/BuildInterfaces';
import * as vscode from 'vscode';
import {
	isRunActive,
	PipelineRunSummary,
	PipelinesService,
	PipelineStepNode,
	PipelineSummary,
} from './pipelinesService';
import { CredentialStore } from '../azdo/credentials';
import { ProjectScopeService } from '../azdo/projectScope';
import { SETTINGS_NAMESPACE } from '../constants';

export type PipelinesTreeElement =
	| PipelinesCategoryNode
	| PipelineTreeNode
	| PipelineRunTreeNode
	| PipelineStepTreeNode
	| PipelinesMessageNode;

class PipelinesCategoryNode {
	constructor(
		public readonly kind: 'starred' | 'myRecentRuns' | 'pipelines',
		public readonly label: string,
		public readonly icon: string,
	) {}
}

export class PipelineTreeNode {
	constructor(public readonly pipeline: PipelineSummary, public readonly showProject: boolean) {}
}

export class PipelineRunTreeNode {
	constructor(public readonly run: PipelineRunSummary, public readonly showPipelineName: boolean) {}
}

export class PipelineStepTreeNode {
	constructor(
		public readonly project: string,
		public readonly runId: number,
		public readonly step: PipelineStepNode,
	) {}
}

class PipelinesMessageNode {
	constructor(public readonly message: string, public readonly command?: vscode.Command) {}
}

function runStatusIcon(status: BuildStatus, result?: BuildResult): vscode.ThemeIcon {
	if (isRunActive(status)) {
		return new vscode.ThemeIcon('sync~spin', new vscode.ThemeColor('charts.blue'));
	}
	if (result === BuildResult.Succeeded) {
		return new vscode.ThemeIcon('pass', new vscode.ThemeColor('testing.iconPassed'));
	}
	if (result === BuildResult.PartiallySucceeded) {
		return new vscode.ThemeIcon('warning', new vscode.ThemeColor('charts.yellow'));
	}
	if (result === BuildResult.Failed) {
		return new vscode.ThemeIcon('error', new vscode.ThemeColor('testing.iconFailed'));
	}
	if (result === BuildResult.Canceled) {
		return new vscode.ThemeIcon('circle-slash', new vscode.ThemeColor('descriptionForeground'));
	}
	return new vscode.ThemeIcon('circle-outline');
}

function stepResultIcon(state?: number, result?: number): vscode.ThemeIcon {
	// TimelineRecordState: 0=Pending, 1=InProgress, 2=Completed
	if (state === 1) {
		return new vscode.ThemeIcon('sync~spin', new vscode.ThemeColor('charts.blue'));
	}
	// TaskResult: 0=Succeeded, 1=SucceededWithIssues, 2=Failed, 3=Canceled, 4=Skipped
	if (result === 0) {
		return new vscode.ThemeIcon('pass', new vscode.ThemeColor('testing.iconPassed'));
	}
	if (result === 1) {
		return new vscode.ThemeIcon('warning', new vscode.ThemeColor('charts.yellow'));
	}
	if (result === 2) {
		return new vscode.ThemeIcon('error', new vscode.ThemeColor('testing.iconFailed'));
	}
	if (result === 3 || result === 4) {
		return new vscode.ThemeIcon('circle-slash', new vscode.ThemeColor('descriptionForeground'));
	}
	return new vscode.ThemeIcon('circle-outline');
}

export class PipelinesTreeDataProvider implements vscode.TreeDataProvider<PipelinesTreeElement>, vscode.Disposable {
	private _onDidChangeTreeData = new vscode.EventEmitter<PipelinesTreeElement | undefined | void>();
	public readonly onDidChangeTreeData = this._onDidChangeTreeData.event;
	private _view: vscode.TreeView<PipelinesTreeElement>;
	private _workspaceReposOnly = true;
	private _cachedPipelines: PipelineSummary[] | undefined;
	private _forceNextRefresh = false;
	private _activeRunPollTimer: ReturnType<typeof setTimeout> | undefined;
	private _hasExpandedActiveRun = false;
	private _disposables: vscode.Disposable[] = [];

	constructor(
		private readonly _pipelinesService: PipelinesService,
		private readonly _projectScope: ProjectScopeService,
		private readonly _credentialStore: CredentialStore,
	) {
		this._view = vscode.window.createTreeView('adoWorkbench.pipelines', {
			treeDataProvider: this,
			showCollapseAll: true,
		});
		this._disposables.push(
			this._view,
			this._onDidChangeTreeData,
			this._projectScope.onDidChangePipelinesScope(() => this.refresh()),
			this._credentialStore.onDidChangeCredentials(() => this.refresh()),
		);
		this.updateDescription();
	}

	public get workspaceReposOnly(): boolean {
		return this._workspaceReposOnly;
	}

	public toggleScopeFilter(): void {
		this._workspaceReposOnly = !this._workspaceReposOnly;
		this.refresh();
	}

	private updateDescription(): void {
		const projects = this._projectScope.getPipelinesProjects();
		const filterTag = this._workspaceReposOnly ? 'Workspace Repos' : 'All Pipelines';
		if (projects.length === 0) {
			this._view.description = 'No project selected';
		} else if (projects.length === 1) {
			this._view.description = `${projects[0]} · ${filterTag}`;
		} else {
			this._view.description = `${projects.length} projects · ${filterTag}`;
		}
	}

	private scheduleActiveRunPoll(): void {
		clearTimeout(this._activeRunPollTimer);
		if (!this._hasExpandedActiveRun) {
			return;
		}
		const seconds = vscode.workspace
			.getConfiguration(SETTINGS_NAMESPACE)
			.get<number>('pipelines.pollIntervalSeconds', 10);
		this._activeRunPollTimer = setTimeout(() => {
			this._hasExpandedActiveRun = false;
			this._forceNextRefresh = true;
			this._onDidChangeTreeData.fire();
		}, Math.max(5, seconds) * 1000);
	}

	public refresh(element?: PipelinesTreeElement, force = true): void {
		clearTimeout(this._activeRunPollTimer);
		this._hasExpandedActiveRun = false;
		if (force) {
			this._forceNextRefresh = true;
		}
		if (!element) {
			this._cachedPipelines = undefined;
		}
		this.updateDescription();
		this._onDidChangeTreeData.fire(element);
	}

	private buildPipelineItem(element: PipelineTreeNode): vscode.TreeItem {
		const p = element.pipeline;
		const item = new vscode.TreeItem(p.name, vscode.TreeItemCollapsibleState.Collapsed);
		item.description = element.showProject ? p.project : p.repoName;
		item.iconPath = new vscode.ThemeIcon(p.starred ? 'star-full' : 'rocket');
		const flags = [p.starred ? 'starred' : 'unstarred', p.localYamlUri ? 'hasYaml' : 'noYaml'].join(':');
		item.contextValue = `pipeline:${flags}`;
		const lines = [`**${p.name}** (${p.project})`];
		if (p.metadata.description) {
			lines.push('', p.metadata.description);
		}
		if (p.metadata.owner) {
			lines.push('', `**Owner:** ${p.metadata.owner}`);
		}
		if (p.yamlFilename) {
			lines.push('', `**YAML:** \`${p.yamlFilename}\``);
		}
		item.tooltip = new vscode.MarkdownString(lines.join('\n'));
		return item;
	}

	private buildStepItem(element: PipelineStepTreeNode): vscode.TreeItem {
		const s = element.step;
		const hasChildren = s.children.length > 0;
		const item = new vscode.TreeItem(
			s.name,
			hasChildren ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None,
		);
		item.iconPath = stepResultIcon(s.state, s.result);
		if (s.errorCount > 0) {
			item.description = `${s.errorCount} error${s.errorCount === 1 ? '' : 's'}`;
		}
		item.contextValue = s.logId ? 'pipelineStep:hasLog' : 'pipelineStep';
		if (s.logId) {
			item.command = {
				command: 'adoWorkbench.pipelines.openStepLog',
				title: 'Open Step Log',
				arguments: [element.project, element.runId, s.logId, s.name],
			};
		}
		return item;
	}

	public getTreeItem(element: PipelinesTreeElement): vscode.TreeItem {
		if (element instanceof PipelineTreeNode) {
			return this.buildPipelineItem(element);
		}
		if (element instanceof PipelineStepTreeNode) {
			return this.buildStepItem(element);
		}
		if (element instanceof PipelinesCategoryNode) {
			const item = new vscode.TreeItem(element.label, vscode.TreeItemCollapsibleState.Collapsed);
			item.iconPath = new vscode.ThemeIcon(element.icon);
			item.contextValue = `pipelinesCategory:${element.kind}`;
			return item;
		}
		if (element instanceof PipelineRunTreeNode) {
			const r = element.run;
			const label = element.showPipelineName ? `${r.pipelineName} ${r.runNumber}` : r.runNumber;
			const item = new vscode.TreeItem(label, vscode.TreeItemCollapsibleState.Collapsed);
			item.description = [r.sourceBranch, r.requestedFor].filter(Boolean).join(' · ');
			item.iconPath = runStatusIcon(r.status, r.result);
			item.contextValue = isRunActive(r.status) ? 'pipelineRun:active' : 'pipelineRun:done';
			item.command = {
				command: 'adoWorkbench.pipelines.openRun',
				title: 'Open Pipeline Run',
				arguments: [r.project, r.id],
			};
			return item;
		}
		const msg = new vscode.TreeItem(element.message, vscode.TreeItemCollapsibleState.None);
		msg.command = element.command;
		return msg;
	}

	private async loadPipelines(projects: string[], force: boolean): Promise<PipelineSummary[]> {
		if (force || !this._cachedPipelines) {
			this._cachedPipelines = await this._pipelinesService.listPipelines(projects, this._workspaceReposOnly, force);
		}
		return this._cachedPipelines;
	}

	private async getCategoryChildren(
		kind: PipelinesCategoryNode['kind'],
		projects: string[],
		multiProject: boolean,
		force: boolean,
	): Promise<PipelinesTreeElement[]> {
		if (kind === 'starred') {
			const all = await this._pipelinesService.listPipelines(projects, false, force);
			const starred = all.filter(p => p.starred);
			return starred.length > 0
				? starred.map(p => new PipelineTreeNode(p, multiProject))
				: [new PipelinesMessageNode('No starred pipelines yet')];
		}
		if (kind === 'myRecentRuns') {
			const runs = await this._pipelinesService.listMyRecentRuns(projects, force);
			this.trackActiveRuns(runs);
			return runs.length > 0
				? runs.map(r => new PipelineRunTreeNode(r, true))
				: [new PipelinesMessageNode('No recent runs requested by you')];
		}
		const list = await this.loadPipelines(projects, force);
		return list.length > 0
			? list.map(p => new PipelineTreeNode(p, multiProject))
			: [new PipelinesMessageNode('No pipelines found (try toggling All Pipelines)')];
	}

	private trackActiveRuns(runs: PipelineRunSummary[]): void {
		if (runs.every(r => !isRunActive(r.status))) {
			return;
		}
		this._hasExpandedActiveRun = true;
		this.scheduleActiveRunPoll();
	}

	public async getChildren(element?: PipelinesTreeElement): Promise<PipelinesTreeElement[]> {
		const isAuth = this._credentialStore.isAuthenticated();
		if (!isAuth && !this._pipelinesService.hasCachedData()) {
			return [
				new PipelinesMessageNode('Sign in to Azure DevOps to view Pipelines', {
					command: 'adoWorkbench.signin',
					title: 'Sign in',
				}),
			];
		}

		const projects = this._projectScope.getPipelinesProjects();
		if (!element) {
			if (projects.length === 0) {
				return [
					new PipelinesMessageNode('Select an Azure Pipelines project...', {
						command: 'adoWorkbench.pipelines.selectProjects',
						title: 'Select Projects',
					}),
				];
			}
			const categories: PipelinesTreeElement[] = [
				new PipelinesCategoryNode('starred', 'Starred', 'star-full'),
				new PipelinesCategoryNode('myRecentRuns', 'My Recent Runs', 'history'),
				new PipelinesCategoryNode('pipelines', 'Pipelines', 'rocket'),
			];
			if (!isAuth) {
				return [
					new PipelinesMessageNode('Offline — showing cached Pipelines (click to sign in)', {
						command: 'adoWorkbench.signin',
						title: 'Sign in',
					}),
					...categories,
				];
			}
			return categories;
		}

		const force = this._forceNextRefresh;
		this._forceNextRefresh = false;
		if (element instanceof PipelinesCategoryNode) {
			return this.getCategoryChildren(element.kind, projects, projects.length > 1, force);
		}
		if (element instanceof PipelineTreeNode) {
			const runs = await this._pipelinesService.listRunsForPipeline(
				element.pipeline.project,
				element.pipeline.id,
				force,
			);
			this.trackActiveRuns(runs);
			return runs.length > 0
				? runs.map(r => new PipelineRunTreeNode(r, false))
				: [new PipelinesMessageNode('No runs yet')];
		}
		if (element instanceof PipelineRunTreeNode) {
			this.trackActiveRuns([element.run]);
			const stages = await this._pipelinesService.getRunTimeline(
				element.run.project,
				element.run.id,
				force || isRunActive(element.run.status),
			);
			return stages.length > 0
				? stages.map(s => new PipelineStepTreeNode(element.run.project, element.run.id, s))
				: [new PipelinesMessageNode('No timeline records yet')];
		}
		if (element instanceof PipelineStepTreeNode) {
			return element.step.children.map(c => new PipelineStepTreeNode(element.project, element.runId, c));
		}
		return [];
	}

	dispose(): void {
		clearTimeout(this._activeRunPollTimer);
		this._disposables.forEach(d => d.dispose());
	}
}
