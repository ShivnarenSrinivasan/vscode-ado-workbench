/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import {
	Build,
	BuildDefinition,
	BuildQueryOrder,
	BuildResult,
	BuildStatus,
	DefinitionQueryOrder,
	TimelineRecord,
	YamlProcess,
} from 'azure-devops-node-api/interfaces/BuildInterfaces';
import * as vscode from 'vscode';
import { PipelineFavoritesStore } from './favoritesApi';
import { PipelineMetadata, resolvePipelineMetadata } from './yamlMetadata';
import { CredentialStore } from '../azdo/credentials';
import { ProjectScopeService } from '../azdo/projectScope';
import { LocalCache } from '../common/localCache';
import Logger from '../common/logger';
import { errorMessage } from '../common/utils';
import { SETTINGS_NAMESPACE } from '../constants';

export interface PipelineSummary {
	id: number;
	name: string;
	path: string;
	project: string;
	repoName?: string;
	yamlFilename?: string;
	localYamlUri?: vscode.Uri;
	adoDescription?: string;
	metadata: PipelineMetadata;
	starred: boolean;
	webUrl: string;
}

export interface PipelineRunSummary {
	id: number;
	runNumber: string;
	pipelineId: number;
	pipelineName: string;
	project: string;
	status: BuildStatus;
	result?: BuildResult;
	sourceBranch?: string;
	sourceVersion?: string;
	requestedFor?: string;
	queueTime?: string;
	startTime?: string;
	finishTime?: string;
	webUrl: string;
}

export interface PipelineStepNode {
	id: string;
	name: string;
	type: string;
	state?: number;
	result?: number;
	logId?: number;
	errorCount: number;
	warningCount: number;
	startTime?: string;
	finishTime?: string;
	children: PipelineStepNode[];
}

export interface PipelineArtifactSummary {
	id: number;
	name: string;
	downloadUrl?: string;
}

export interface PipelineRunDetailPayload {
	run: PipelineRunSummary;
	metadata: PipelineMetadata;
	yamlFilename?: string;
	hasLocalYaml: boolean;
	stages: PipelineStepNode[];
	artifacts: PipelineArtifactSummary[];
}

function stripTrailingSlashes(url: string): string {
	let end = url.length;
	while (end > 0 && url[end - 1] === '/') {
		end--;
	}
	return url.slice(0, end);
}

// Strip CSI/OSC ANSI escape sequences from ADO step logs so virtual documents stay clean and searchable.
export function stripAnsi(text: string): string {
	const esc = String.fromCodePoint(0x1b);
	const ansiRegex = new RegExp(esc + String.raw`(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])`, 'g');
	return text.replaceAll(ansiRegex, '');
}

const ACTIVE_RUN_STATUSES = new Set<BuildStatus>([
	BuildStatus.InProgress,
	BuildStatus.NotStarted,
	BuildStatus.Postponed,
	BuildStatus.Cancelling,
]);

export function isRunActive(status: BuildStatus | undefined): boolean {
	return status !== undefined && ACTIVE_RUN_STATUSES.has(status);
}

function formatBranchShort(ref: string | undefined): string | undefined {
	return ref?.replace(/^refs\/heads\//, '');
}

export function buildTimelineHierarchy(records: TimelineRecord[]): PipelineStepNode[] {
	const map = new Map<string, PipelineStepNode>();
	for (const rec of records) {
		if (!rec.id) {
			continue;
		}
		map.set(rec.id, {
			id: rec.id,
			name: rec.name ?? rec.type ?? 'Step',
			type: rec.type ?? 'Task',
			state: rec.state,
			result: rec.result,
			logId: rec.log?.id,
			errorCount: rec.errorCount ?? 0,
			warningCount: rec.warningCount ?? 0,
			startTime: rec.startTime ? String(rec.startTime) : undefined,
			finishTime: rec.finishTime ? String(rec.finishTime) : undefined,
			children: [],
		});
	}

	const roots: PipelineStepNode[] = [];
	for (const rec of records) {
		if (!rec.id) {
			continue;
		}
		const node = map.get(rec.id)!;
		if (rec.parentId && map.has(rec.parentId)) {
			map.get(rec.parentId)!.children.push(node);
		} else {
			roots.push(node);
		}
	}

	const orderMap = new Map(records.filter(r => r.id).map(r => [r.id!, r.order ?? 9999]));
	const sortNodes = (nodes: PipelineStepNode[]) => {
		nodes.sort((a, b) => (orderMap.get(a.id) ?? 9999) - (orderMap.get(b.id) ?? 9999));
		nodes.forEach(n => sortNodes(n.children));
	};
	sortNodes(roots);
	return roots;
}

export class PipelinesService {
	static readonly ID = 'PipelinesService';
	private _favorites: PipelineFavoritesStore;

	constructor(
		private readonly _credentialStore: CredentialStore,
		private readonly _projectScope: ProjectScopeService,
		globalState: vscode.Memento,
		private readonly _cache?: LocalCache,
	) {
		this._favorites = new PipelineFavoritesStore(globalState);
	}

	public hasCachedData(): boolean {
		return this._cache?.hasPrefix('pipelines:') ?? false;
	}

	private async cached<T>(key: string, fetcher: () => Promise<T | undefined>, forceRefresh?: boolean): Promise<T | undefined> {
		if (!this._cache) {
			return fetcher();
		}
		const res = await this._cache.getOrFetch(key, fetcher, { forceRefresh });
		return res?.data;
	}

	private buildRunWebUrl(project: string, runId: number, rawUrl?: string): string {
		if (rawUrl) {
			return rawUrl;
		}
		const orgUrl = stripTrailingSlashes(this._credentialStore.getHub()?.orgUrl ?? '');
		return orgUrl ? `${orgUrl}/${encodeURIComponent(project)}/_build/results?buildId=${runId}` : '';
	}

	private buildDefinitionWebUrl(project: string, defId: number, rawUrl?: string): string {
		if (rawUrl) {
			return rawUrl;
		}
		const orgUrl = stripTrailingSlashes(this._credentialStore.getHub()?.orgUrl ?? '');
		return orgUrl ? `${orgUrl}/${encodeURIComponent(project)}/_build?definitionId=${defId}` : '';
	}

	private toRunSummary(b: Build, fallbackProject: string): PipelineRunSummary | undefined {
		if (!b.id) {
			return undefined;
		}
		const project = b.project?.name ?? fallbackProject;
		return {
			id: b.id,
			runNumber: b.buildNumber ?? `#${b.id}`,
			pipelineId: b.definition?.id ?? 0,
			pipelineName: b.definition?.name ?? 'Pipeline',
			project,
			status: b.status ?? BuildStatus.None,
			result: b.result,
			sourceBranch: formatBranchShort(b.sourceBranch),
			sourceVersion: b.sourceVersion,
			requestedFor: b.requestedFor?.displayName,
			queueTime: b.queueTime ? String(b.queueTime) : undefined,
			startTime: b.startTime ? String(b.startTime) : undefined,
			finishTime: b.finishTime ? String(b.finishTime) : undefined,
			webUrl: this.buildRunWebUrl(project, b.id, b._links?.web?.href),
		};
	}

	private findLocalYamlUri(project: string, repoName: string | undefined, yamlFilename: string | undefined): vscode.Uri | undefined {
		if (!repoName || !yamlFilename) {
			return undefined;
		}
		const cleanYaml = yamlFilename.replace(/^\/+/, '');
		const match = this._projectScope
			.getWorkspaceRepos()
			.find(
				r =>
					r.project.toLowerCase() === project.toLowerCase() &&
					r.repoName.toLowerCase() === repoName.toLowerCase(),
			);
		return match ? vscode.Uri.joinPath(match.rootUri, cleanYaml) : undefined;
	}

	private async mapProjectDefinitions(
		project: string,
		orgUrl: string,
		defs: BuildDefinition[],
		workspaceReposOnly: boolean,
		repoSet: Set<string>,
	): Promise<PipelineSummary[]> {
		const summaries: PipelineSummary[] = [];
		for (const full of defs) {
			if (!full.id || !full.name) {
				continue;
			}
			const repoName = full.repository?.name;
			const repoMatches = !!repoName && repoSet.has(`${project.toLowerCase()}/${repoName.toLowerCase()}`);
			if (workspaceReposOnly && !repoMatches && repoSet.size > 0) {
				continue;
			}
			const yamlFilename = (full.process as YamlProcess | undefined)?.yamlFilename;
			const localYamlUri = this.findLocalYamlUri(project, repoName, yamlFilename);
			const metadata = await resolvePipelineMetadata(project, full.name, full.description, localYamlUri);
			summaries.push({
				id: full.id,
				name: full.name,
				path: full.path ?? '\\',
				project,
				repoName,
				yamlFilename,
				localYamlUri,
				adoDescription: full.description,
				metadata,
				starred: this._favorites.isStarred(orgUrl, project, full.id),
				webUrl: this.buildDefinitionWebUrl(project, full.id, full._links?.web?.href),
			});
		}
		return summaries;
	}

	public async listPipelines(
		projects: string[],
		workspaceReposOnly: boolean,
		forceRefresh = false,
	): Promise<PipelineSummary[]> {
		if (projects.length === 0) {
			return [];
		}
		const key = `pipelines:list:${workspaceReposOnly ? 'ws' : 'all'}:${projects.join(',').toLowerCase()}`;
		const items = await this.cached(
			key,
			async () => {
				const hub = await this._credentialStore.getAuthenticatedHub();
				const buildApi = await hub?.getBuildApi();
				if (!hub || !buildApi) {
					return;
				}
				await this._favorites.syncFromServer(hub.connection, hub.orgUrl);
				const workspaceRepos = this._projectScope.getWorkspaceRepos();
				const repoSet = new Set(workspaceRepos.map(r => `${r.project.toLowerCase()}/${r.repoName.toLowerCase()}`));

				const summaries: PipelineSummary[] = [];
				for (const project of projects) {
					try {
						const defs =
							(await buildApi.getDefinitions(
								project,
								undefined,
								undefined,
								undefined,
								DefinitionQueryOrder.DefinitionNameAscending,
								200,
								undefined,
								undefined,
								undefined,
								undefined,
								undefined,
								undefined,
								true,
							)) ?? [];
						const mapped = await this.mapProjectDefinitions(
							project,
							hub.orgUrl,
							defs as BuildDefinition[],
							workspaceReposOnly,
							repoSet,
						);
						summaries.push(...mapped);
					} catch (e) {
						Logger.appendLine(`Failed to list pipelines for '${project}': ${errorMessage(e)}`, PipelinesService.ID);
					}
				}
				return summaries;
			},
			forceRefresh,
		);
		// Re-hydrate localYamlUri from current workspace repos so cached entries have live vscode.Uri instances.
		return (items ?? []).map(p => ({
			...p,
			localYamlUri: this.findLocalYamlUri(p.project, p.repoName, p.yamlFilename),
		}));
	}

	public async listRunsForPipeline(
		project: string,
		definitionId: number,
		forceRefresh = false,
	): Promise<PipelineRunSummary[]> {
		const top = vscode.workspace.getConfiguration(SETTINGS_NAMESPACE).get<number>('pipelines.runsPerPipeline', 10);
		const key = `pipelines:runs:${project.toLowerCase()}:${definitionId}:${top}`;
		const res = await this.cached(
			key,
			async () => {
				try {
					const hub = await this._credentialStore.getAuthenticatedHub();
					const buildApi = await hub?.getBuildApi();
					if (!buildApi) {
						return;
					}
					const builds =
						(await buildApi.getBuilds(
							project,
							[definitionId],
							undefined,
							undefined,
							undefined,
							undefined,
							undefined,
							undefined,
							undefined,
							undefined,
							undefined,
							undefined,
							top,
							undefined,
							undefined,
							undefined,
							BuildQueryOrder.QueueTimeDescending,
						)) ?? [];
					return builds.map(b => this.toRunSummary(b, project)).filter((r): r is PipelineRunSummary => !!r);
				} catch (e) {
					Logger.appendLine(`Failed to list runs for pipeline ${definitionId}: ${errorMessage(e)}`, PipelinesService.ID);
					return;
				}
			},
			forceRefresh,
		);
		return res ?? [];
	}

	public async listMyRecentRuns(projects: string[], forceRefresh = false): Promise<PipelineRunSummary[]> {
		const key = `pipelines:myRuns:${projects.join(',').toLowerCase()}`;
		const res = await this.cached(
			key,
			async () => {
				const hub = await this._credentialStore.getAuthenticatedHub();
				const buildApi = await hub?.getBuildApi();
				const user = this._credentialStore.getAuthenticatedUser();
				const requestedFor = user?.providerDisplayName ?? user?.customDisplayName;
				if (!buildApi || !requestedFor) {
					return;
				}
				const all: PipelineRunSummary[] = [];
				for (const project of projects) {
					try {
						const builds =
							(await buildApi.getBuilds(
								project,
								undefined,
								undefined,
								undefined,
								undefined,
								undefined,
								requestedFor,
								undefined,
								undefined,
								undefined,
								undefined,
								undefined,
								10,
								undefined,
								undefined,
								undefined,
								BuildQueryOrder.QueueTimeDescending,
							)) ?? [];
						all.push(...builds.map(b => this.toRunSummary(b, project)).filter((r): r is PipelineRunSummary => !!r));
					} catch (e) {
						Logger.appendLine(`Failed to list my recent runs for '${project}': ${errorMessage(e)}`, PipelinesService.ID);
					}
				}
				return all.toSorted((a, b) => (b.queueTime ?? '').localeCompare(a.queueTime ?? '')).slice(0, 15);
			},
			forceRefresh,
		);
		return res ?? [];
	}

	public async getRunTimeline(project: string, runId: number, forceRefresh = false): Promise<PipelineStepNode[]> {
		const key = `pipelines:timeline:${project.toLowerCase()}:${runId}`;
		const res = await this.cached(
			key,
			async () => {
				try {
					const hub = await this._credentialStore.getAuthenticatedHub();
					const buildApi = await hub?.getBuildApi();
					if (!buildApi) {
						return;
					}
					const timeline = await buildApi.getBuildTimeline(project, runId);
					return buildTimelineHierarchy(timeline?.records ?? []);
				} catch (e) {
					Logger.appendLine(`Failed to load timeline for run #${runId}: ${errorMessage(e)}`, PipelinesService.ID);
					return;
				}
			},
			forceRefresh,
		);
		return res ?? [];
	}

	public async getRunDetail(
		project: string,
		runId: number,
		forceRefresh = false,
	): Promise<PipelineRunDetailPayload | undefined> {
		const key = `pipelines:detail:${project.toLowerCase()}:${runId}`;
		return this.cached(
			key,
			async () => {
				const hub = await this._credentialStore.getAuthenticatedHub();
				const buildApi = await hub?.getBuildApi();
				if (!buildApi) {
					return;
				}
				const build = await buildApi.getBuild(project, runId);
				const run = build ? this.toRunSummary(build, project) : undefined;
				if (!run) {
					return;
				}

				const [stages, rawArtifacts, def] = await Promise.all([
					this.getRunTimeline(project, runId, true),
					buildApi.getArtifacts(project, runId).catch(() => []),
					run.pipelineId ? buildApi.getDefinition(project, run.pipelineId).catch(() => {}) : Promise.resolve(undefined),
				]);

				const yamlFilename = (def?.process as YamlProcess | undefined)?.yamlFilename;
				const localYamlUri = this.findLocalYamlUri(project, def?.repository?.name, yamlFilename);
				const metadata = await resolvePipelineMetadata(project, run.pipelineName, def?.description, localYamlUri);

				const artifacts: PipelineArtifactSummary[] = (rawArtifacts ?? [])
					.filter(a => typeof a.id === 'number' && !!a.name)
					.map(a => ({
						id: a.id!,
						name: a.name!,
						downloadUrl: a.resource?.downloadUrl,
					}));

				return {
					run,
					metadata,
					yamlFilename,
					hasLocalYaml: !!localYamlUri,
					stages,
					artifacts,
				};
			},
			forceRefresh,
		);
	}

	public async getStepLogText(project: string, runId: number, logId: number, forceRefresh = false): Promise<string> {
		const key = `pipelines:log:${project.toLowerCase()}:${runId}:${logId}`;
		const res = await this.cached(
			key,
			async () => {
				const hub = await this._credentialStore.getAuthenticatedHub();
				const buildApi = await hub?.getBuildApi();
				if (!buildApi) {
					return;
				}
				const lines = (await buildApi.getBuildLogLines(project, runId, logId)) ?? [];
				return stripAnsi(lines.join('\n'));
			},
			forceRefresh,
		);
		return res ?? '';
	}

	public async queueNewRun(project: string, definitionId: number, sourceBranch?: string): Promise<PipelineRunSummary | undefined> {
		const hub = await this._credentialStore.getAuthenticatedHub();
		const buildApi = await hub?.getBuildApi();
		if (!buildApi) {
			return undefined;
		}
		let fullBranch: string | undefined;
		if (sourceBranch) {
			fullBranch = sourceBranch.startsWith('refs/') ? sourceBranch : `refs/heads/${sourceBranch}`;
		}
		const queued = await buildApi.queueBuild(
			{ definition: { id: definitionId }, sourceBranch: fullBranch },
			project,
		);
		await this._cache?.invalidatePrefix(`pipelines:runs:${project.toLowerCase()}:${definitionId}`);
		await this._cache?.invalidatePrefix('pipelines:myRuns:');
		return queued ? this.toRunSummary(queued, project) : undefined;
	}

	public async cancelRun(project: string, runId: number): Promise<void> {
		const hub = await this._credentialStore.getAuthenticatedHub();
		const buildApi = await hub?.getBuildApi();
		if (!buildApi) {
			return;
		}
		await buildApi.updateBuild({ status: BuildStatus.Cancelling }, project, runId);
		await this._cache?.invalidate(`pipelines:detail:${project.toLowerCase()}:${runId}`);
	}

	public async toggleStar(pipeline: PipelineSummary): Promise<boolean> {
		const hub = await this._credentialStore.getAuthenticatedHub();
		if (!hub) {
			return pipeline.starred;
		}
		const projectId = await this._projectScope.getProjectId(pipeline.project);
		const next = await this._favorites.toggleStar(
			hub.connection,
			hub.orgUrl,
			pipeline.project,
			projectId,
			pipeline.id,
			pipeline.name,
		);
		await this._cache?.invalidatePrefix('pipelines:list:');
		return next;
	}

	public async openPipelineYaml(project: string, definitionId: number): Promise<boolean> {
		const hub = await this._credentialStore.getAuthenticatedHub();
		const buildApi = await hub?.getBuildApi();
		const def = await buildApi?.getDefinition(project, definitionId);
		const yamlFilename = (def?.process as YamlProcess | undefined)?.yamlFilename;
		const localUri = this.findLocalYamlUri(project, def?.repository?.name, yamlFilename);
		if (!localUri) {
			return false;
		}
		const doc = await vscode.workspace.openTextDocument(localUri);
		await vscode.window.showTextDocument(doc);
		return true;
	}
}
