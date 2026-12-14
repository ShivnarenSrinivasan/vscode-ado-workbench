/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { JsonPatchDocument, JsonPatchOperation, Operation } from 'azure-devops-node-api/interfaces/common/VSSInterfaces';
import { PullRequestStatus } from 'azure-devops-node-api/interfaces/GitInterfaces';
import {
	QueryExpand,
	QueryHierarchyItem,
	TreeStructureGroup,
	WorkItem,
	WorkItemClassificationNode,
	WorkItemExpand,
} from 'azure-devops-node-api/interfaces/WorkItemTrackingInterfaces';
import { IWorkItemTrackingApi } from 'azure-devops-node-api/WorkItemTrackingApi';
import * as vscode from 'vscode';
import { CredentialStore } from '../azdo/credentials';
import { ProjectTeamEntry } from '../azdo/projectScope';
import { LocalCache } from '../common/localCache';
import Logger from '../common/logger';
import { getPrStatusMeta } from '../common/statusMeta';
import { errorMessage } from '../common/utils';
import { SETTINGS_NAMESPACE } from '../constants';

const SUMMARY_FIELDS = [
	'System.Id',
	'System.Title',
	'System.WorkItemType',
	'System.State',
	'System.AssignedTo',
	'System.TeamProject',
	'System.AreaPath',
	'System.IterationPath',
	'Microsoft.VSTS.Common.Priority',
	'System.Tags',
	'System.ChangedDate',
];

const BATCH_SIZE = 200;

export interface CustomBoardsQuery {
	label: string;
	wiql: string;
	project?: string;
}

export interface WorkItemSummary {
	id: number;
	title: string;
	workItemType: string;
	state: string;
	project: string;
	assignedTo?: string;
	areaPath?: string;
	iterationPath?: string;
	priority?: number;
	tags: string[];
	changedDate?: string;
	url: string;
}

export interface WorkItemRelationSummary {
	kind: 'parent' | 'child' | 'related' | 'pullRequest' | 'other';
	title: string;
	targetId?: number;
	workItemType?: string;
	state?: string;
	prProject?: string;
	prRepoId?: string;
	prId?: number;
	prStatus?: PullRequestStatus;
	url: string;
}

export interface WorkItemCommentSummary {
	id: number;
	text: string;
	createdBy: string;
	createdDate: string;
	format?: string;
}

export interface WorkItemDetailPayload {
	id: number;
	rev: number;
	project: string;
	workItemType: string;
	title: string;
	state: string;
	validStates: string[];
	assignedTo?: { displayName: string; uniqueName?: string };
	areaPath: string;
	iterationPath: string;
	areaPaths: string[];
	iterationPaths: string[];
	priority?: number;
	tags: string[];
	description: string;
	descriptionFormat: 'html' | 'markdown';
	acceptanceCriteria?: string;
	acceptanceCriteriaFormat: 'html' | 'markdown';
	hasAcceptanceCriteria: boolean;
	customFields: { referenceName: string; label: string; value: string }[];
	relations: WorkItemRelationSummary[];
	comments: WorkItemCommentSummary[];
	webUrl: string;
}

export interface WorkItemFieldUpdate {
	title?: string;
	state?: string;
	assignedTo?: string;
	areaPath?: string;
	iterationPath?: string;
	priority?: number | null;
	tags?: string[];
	description?: string;
	acceptanceCriteria?: string;
}

const STANDARD_FIELD_PREFIXES = new Set([
	'System.Id',
	'System.Rev',
	'System.Title',
	'System.WorkItemType',
	'System.State',
	'System.Reason',
	'System.AssignedTo',
	'System.TeamProject',
	'System.AreaPath',
	'System.AreaId',
	'System.IterationPath',
	'System.IterationId',
	'System.NodeName',
	'System.Tags',
	'System.Description',
	'System.CreatedDate',
	'System.CreatedBy',
	'System.ChangedDate',
	'System.ChangedBy',
	'System.AuthorizedDate',
	'System.AuthorizedAs',
	'System.Watermark',
	'System.CommentCount',
	'System.BoardColumn',
	'System.BoardColumnDone',
	'System.BoardLane',
	'System.History',
	'Microsoft.VSTS.Common.Priority',
	'Microsoft.VSTS.Common.AcceptanceCriteria',
	'Microsoft.VSTS.Common.StateChangeDate',
	'Microsoft.VSTS.Common.ActivatedDate',
	'Microsoft.VSTS.Common.ActivatedBy',
	'Microsoft.VSTS.Common.ResolvedDate',
	'Microsoft.VSTS.Common.ResolvedBy',
	'Microsoft.VSTS.Common.ClosedDate',
	'Microsoft.VSTS.Common.ClosedBy',
	'Microsoft.VSTS.Common.ValueArea',
	'Microsoft.VSTS.Common.StackRank',
	'Microsoft.VSTS.Common.BacklogPriority',
]);

function extractIdentityName(raw: unknown): string | undefined {
	if (!raw) {
		return undefined;
	}
	if (typeof raw === 'string') {
		return raw;
	}
	if (typeof raw === 'object' && 'displayName' in raw && typeof (raw as { displayName?: unknown }).displayName === 'string') {
		return (raw as { displayName: string }).displayName;
	}
	return undefined;
}

function extractIdentityUniqueName(raw: unknown): string | undefined {
	if (raw && typeof raw === 'object' && 'uniqueName' in raw && typeof (raw as { uniqueName?: unknown }).uniqueName === 'string') {
		return (raw as { uniqueName: string }).uniqueName;
	}
	return undefined;
}

function parseTags(raw: unknown): string[] {
	if (typeof raw !== 'string' || !raw.trim()) {
		return [];
	}
	return raw
		.split(';')
		.map(t => t.trim())
		.filter(Boolean);
}

function stripTrailingSlashes(url: string): string {
	let end = url.length;
	while (end > 0 && url[end - 1] === '/') {
		end--;
	}
	return url.slice(0, end);
}

function fieldString(fields: Record<string, unknown>, key: string, fallback = ''): string {
	const val = fields[key];
	return typeof val === 'string' ? val : fallback;
}

function flattenClassificationPaths(node: WorkItemClassificationNode | undefined, prefix = ''): string[] {
	if (!node?.name) {
		return [];
	}
	const current = prefix ? `${prefix}\\${node.name}` : node.name;
	const paths = [current];
	const children = node.children ?? [];
	for (const child of children) {
		paths.push(...flattenClassificationPaths(child, current));
	}
	return paths;
}

/** Parse vstfs:///Git/PullRequestId/{projectId}%2F{repoId}%2F{prId} artifact URLs. */
export function parsePrArtifactUrl(url: string | undefined): { projectId: string; repoId: string; prId: number } | undefined {
	if (!url) {
		return undefined;
	}
	const match = /vstfs:\/\/\/Git\/PullRequestId\/([^/]+)/i.exec(url);
	if (!match) {
		return undefined;
	}
	const decoded = decodeURIComponent(match[1]);
	const parts = decoded.split('/');
	if (parts.length < 3) {
		return undefined;
	}
	const prId = Number(parts[2]);
	if (!Number.isSafeInteger(prId) || prId <= 0) {
		return undefined;
	}
	return { projectId: parts[0], repoId: parts[1], prId };
}

function parseWorkItemIdFromUrl(url: string | undefined): number | undefined {
	if (!url) {
		return undefined;
	}
	const match = /\/workItems\/(\d+)$/i.exec(url);
	return match ? Number(match[1]) : undefined;
}

function toFieldLabel(referenceName: string): string {
	const short = referenceName.includes('.') ? referenceName.slice(referenceName.lastIndexOf('.') + 1) : referenceName;
	return short.replaceAll(/([a-z])([A-Z])/g, '$1 $2');
}

function classifyRelation(rel: NonNullable<WorkItem['relations']>[number]): {
	summary?: WorkItemRelationSummary;
	linkedId?: number;
} {
	if (rel.rel === 'ArtifactLink' && rel.attributes?.name?.toLowerCase().includes('pull request')) {
		const parsed = parsePrArtifactUrl(rel.url);
		return {
			summary: {
				kind: 'pullRequest',
				title: parsed ? `PR #${parsed.prId}` : 'Pull Request',
				prProject: parsed?.projectId,
				prRepoId: parsed?.repoId,
				prId: parsed?.prId,
				url: rel.url ?? '',
			},
		};
	}
	const targetId = parseWorkItemIdFromUrl(rel.url);
	switch (rel.rel) {
		case 'System.LinkTypes.Hierarchy-Reverse':
			return {
				summary: { kind: 'parent', title: targetId ? `#${targetId}` : 'Parent', targetId, url: rel.url ?? '' },
				linkedId: targetId,
			};
		case 'System.LinkTypes.Hierarchy-Forward':
			return {
				summary: { kind: 'child', title: targetId ? `#${targetId}` : 'Child', targetId, url: rel.url ?? '' },
				linkedId: targetId,
			};
		case 'System.LinkTypes.Related':
			return {
				summary: { kind: 'related', title: targetId ? `#${targetId}` : 'Related', targetId, url: rel.url ?? '' },
				linkedId: targetId,
			};
		default:
			return {};
	}
}

function extractCustomFields(fields: Record<string, unknown>): { referenceName: string; label: string; value: string }[] {
	const customFields: { referenceName: string; label: string; value: string }[] = [];
	for (const [refName, val] of Object.entries(fields)) {
		if (val === undefined || val === null || val === '' || STANDARD_FIELD_PREFIXES.has(refName)) {
			continue;
		}
		const formatted =
			typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean'
				? String(val)
				: extractIdentityName(val);
		if (formatted) {
			customFields.push({ referenceName: refName, label: toFieldLabel(refName), value: formatted });
		}
	}
	return customFields;
}

export class BoardsService {
	static readonly ID = 'BoardsService';
	private _statesCache = new Map<string, string[]>();
	private _classificationCache = new Map<string, string[]>();

	constructor(
		private readonly _credentialStore: CredentialStore,
		private readonly _cache?: LocalCache,
	) {}

	public hasCachedData(): boolean {
		return this._cache?.hasPrefix('boards:') ?? false;
	}

	private async cached<T>(key: string, fetcher: () => Promise<T | undefined>, forceRefresh?: boolean): Promise<T | undefined> {
		if (!this._cache) {
			return fetcher();
		}
		const res = await this._cache.getOrFetch(key, fetcher, { forceRefresh });
		return res?.data;
	}

	private async getWitApi(): Promise<IWorkItemTrackingApi | undefined> {
		const hub = await this._credentialStore.getAuthenticatedHub();
		return hub?.getWorkItemTrackingApi();
	}

	public buildWebUrl(project: string, id: number): string {
		const orgUrl = stripTrailingSlashes(this._credentialStore.getHub()?.orgUrl ?? '');
		return orgUrl ? `${orgUrl}/${encodeURIComponent(project)}/_workitems/edit/${id}` : '';
	}

	private toSummary(wi: WorkItem): WorkItemSummary | undefined {
		if (!wi.id || !wi.fields) {
			return undefined;
		}
		const project = String(wi.fields['System.TeamProject'] ?? '');
		const rawPriority = wi.fields['Microsoft.VSTS.Common.Priority'];
		return {
			id: wi.id,
			title: String(wi.fields['System.Title'] ?? ''),
			workItemType: String(wi.fields['System.WorkItemType'] ?? 'Work Item'),
			state: String(wi.fields['System.State'] ?? ''),
			project,
			assignedTo: extractIdentityName(wi.fields['System.AssignedTo']),
			areaPath: typeof wi.fields['System.AreaPath'] === 'string' ? wi.fields['System.AreaPath'] : undefined,
			iterationPath: typeof wi.fields['System.IterationPath'] === 'string' ? wi.fields['System.IterationPath'] : undefined,
			priority: typeof rawPriority === 'number' ? rawPriority : undefined,
			tags: parseTags(wi.fields['System.Tags']),
			changedDate: typeof wi.fields['System.ChangedDate'] === 'string' ? wi.fields['System.ChangedDate'] : undefined,
			url: this.buildWebUrl(project, wi.id),
		};
	}

	private async fetchSummariesByIds(wit: IWorkItemTrackingApi, ids: number[]): Promise<WorkItemSummary[]> {
		if (ids.length === 0) {
			return [];
		}
		const byId = new Map<number, WorkItem>();
		for (let i = 0; i < ids.length; i += BATCH_SIZE) {
			const chunk = ids.slice(i, i + BATCH_SIZE);
			const items = (await wit.getWorkItems(chunk, SUMMARY_FIELDS)) ?? [];
			for (const item of items) {
				if (item.id) {
					byId.set(item.id, item);
				}
			}
		}
		return ids
			.map(id => byId.get(id))
			.filter((w): w is WorkItem => !!w)
			.map(w => this.toSummary(w))
			.filter((s): s is WorkItemSummary => !!s);
	}

	public async queryWiql(wiql: string, project?: string, top = 100, forceRefresh = false): Promise<WorkItemSummary[]> {
		const key = `boards:wiql:${project ?? '*'}:${top}:${wiql}`;
		const res = await this.cached(
			key,
			async () => {
				try {
					const wit = await this.getWitApi();
					if (!wit) {
						return;
					}
					const teamContext = project ? { project } : undefined;
					const result = await wit.queryByWiql({ query: wiql }, teamContext, false, top);
					const ids = (result?.workItems ?? [])
						.map(w => w.id)
						.filter((id): id is number => typeof id === 'number');
					return await this.fetchSummariesByIds(wit, ids);
				} catch (e) {
					Logger.appendLine(`WIQL query failed: ${errorMessage(e)}`, BoardsService.ID);
					return;
				}
			},
			forceRefresh,
		);
		return res ?? [];
	}

	public async getAssignedToMe(projects: string[], forceRefresh = false): Promise<WorkItemSummary[]> {
		const quotedProjects = projects.map(p => `'${p.replaceAll("'", "''")}'`).join(', ');
		const projectFilter = projects.length > 0 ? ` AND [System.TeamProject] IN (${quotedProjects})` : '';
		const wiql =
			`SELECT [System.Id] FROM WorkItems ` +
			`WHERE [System.AssignedTo] = @Me AND [System.State] <> 'Closed' AND [System.State] <> 'Done' AND [System.State] <> 'Removed'${projectFilter} ` +
			`ORDER BY [System.ChangedDate] DESC`;
		return this.queryWiql(wiql, undefined, 100, forceRefresh);
	}

	public async getRecentWorkItems(projects: string[], forceRefresh = false): Promise<WorkItemSummary[]> {
		const key = `boards:recent:${projects.join(',').toLowerCase()}`;
		const res = await this.cached(
			key,
			async () => {
				try {
					const wit = await this.getWitApi();
					if (!wit) {
						return;
					}
					const recent = (await wit.getRecentActivityData()) ?? [];
					const allowed = new Set(projects.map(p => p.toLowerCase()));
					return recent
						.filter(r => typeof r.id === 'number')
						.filter(r => allowed.size === 0 || (r.teamProject && allowed.has(r.teamProject.toLowerCase())))
						.slice(0, 50)
						.map(r => ({
							id: r.id!,
							title: r.title ?? '',
							workItemType: r.workItemType ?? 'Work Item',
							state: r.state ?? '',
							project: r.teamProject ?? '',
							assignedTo: extractIdentityName(r.assignedTo),
							tags: [],
							changedDate: r.changedDate ? String(r.changedDate) : undefined,
							url: this.buildWebUrl(r.teamProject ?? '', r.id!),
						}));
				} catch (e) {
					Logger.appendLine(`Failed to fetch recent work items: ${errorMessage(e)}`, BoardsService.ID);
					return;
				}
			},
			forceRefresh,
		);
		return res ?? [];
	}

	public async getCurrentSprintWorkItems(
		entry: ProjectTeamEntry,
		forceRefresh = false,
	): Promise<{ sprintName?: string; items: WorkItemSummary[] }> {
		const key = `boards:sprint:${entry.project.toLowerCase()}:${(entry.team ?? '').toLowerCase()}`;
		const res = await this.cached(
			key,
			async () => {
				try {
					const hub = await this._credentialStore.getAuthenticatedHub();
					const workApi = await hub?.getWorkApi();
					const wit = await hub?.getWorkItemTrackingApi();
					if (!workApi || !wit) {
						return;
					}
					const teamContext = { project: entry.project, team: entry.team };
					const iterations = (await workApi.getTeamIterations(teamContext, 'current')) ?? [];
					const current = iterations[0];
					if (!current?.id) {
						return { items: [] };
					}
					const iterItems = await workApi.getIterationWorkItems(teamContext, current.id);
					const relations = iterItems?.workItemRelations ?? [];
					const idSet = new Set<number>();
					for (const rel of relations) {
						if (rel.target?.id) {
							idSet.add(rel.target.id);
						}
					}
					const items = await this.fetchSummariesByIds(wit, [...idSet]);
					return { sprintName: current.name, items };
				} catch (e) {
					Logger.appendLine(`Failed to load current sprint for '${entry.project}': ${errorMessage(e)}`, BoardsService.ID);
					return;
				}
			},
			forceRefresh,
		);
		return res ?? { items: [] };
	}

	public async getSavedQueryFolders(project: string, forceRefresh = false): Promise<QueryHierarchyItem[]> {
		const key = `boards:savedFolders:${project.toLowerCase()}`;
		const res = await this.cached(
			key,
			async () => {
				try {
					const wit = await this.getWitApi();
					if (!wit) {
						return;
					}
					return (await wit.getQueries(project, QueryExpand.Minimal, 2)) ?? [];
				} catch (e) {
					Logger.appendLine(`Failed to load saved queries for '${project}': ${errorMessage(e)}`, BoardsService.ID);
					return;
				}
			},
			forceRefresh,
		);
		return res ?? [];
	}

	public async runSavedQuery(project: string, queryId: string, forceRefresh = false): Promise<WorkItemSummary[]> {
		const key = `boards:savedQuery:${project.toLowerCase()}:${queryId}`;
		const res = await this.cached(
			key,
			async () => {
				try {
					const wit = await this.getWitApi();
					if (!wit) {
						return;
					}
					const res = await wit.queryById(queryId, { project }, false, 100);
					const idSet = new Set<number>();
					const workItems = res?.workItems ?? [];
					for (const w of workItems) {
						if (w.id) {
							idSet.add(w.id);
						}
					}
					const rels = res?.workItemRelations ?? [];
					for (const rel of rels) {
						if (rel.target?.id) {
							idSet.add(rel.target.id);
						}
					}
					return await this.fetchSummariesByIds(wit, [...idSet]);
				} catch (e) {
					Logger.appendLine(`Failed to run saved query '${queryId}': ${errorMessage(e)}`, BoardsService.ID);
					return;
				}
			},
			forceRefresh,
		);
		return res ?? [];
	}

	public getCustomQueries(): CustomBoardsQuery[] {
		const raw = vscode.workspace.getConfiguration(SETTINGS_NAMESPACE).get<CustomBoardsQuery[]>('boards.queries');
		if (!Array.isArray(raw)) {
			return [];
		}
		return raw.filter(q => typeof q?.label === 'string' && typeof q?.wiql === 'string' && q.label.trim() && q.wiql.trim());
	}

	public async getWorkItemTypes(project: string): Promise<string[]> {
		try {
			const wit = await this.getWitApi();
			const types = (await wit?.getWorkItemTypes(project)) ?? [];
			return types
				.filter(t => !!t.name && !t.isDisabled)
				.map(t => t.name!)
				.toSorted((a, b) => a.localeCompare(b));
		} catch (e) {
			Logger.appendLine(`Failed to load work item types for '${project}': ${errorMessage(e)}`, BoardsService.ID);
			return [];
		}
	}

	public async getValidStates(project: string, workItemType: string): Promise<string[]> {
		const key = `${project.toLowerCase()}::${workItemType.toLowerCase()}`;
		const cached = this._statesCache.get(key);
		if (cached) {
			return cached;
		}
		try {
			const wit = await this.getWitApi();
			const states = (await wit?.getWorkItemTypeStates(project, workItemType)) ?? [];
			const names = states.map(s => s.name).filter((n): n is string => !!n);
			this._statesCache.set(key, names);
			return names;
		} catch (e) {
			Logger.appendLine(`Failed to load states for '${project}/${workItemType}': ${errorMessage(e)}`, BoardsService.ID);
			return [];
		}
	}

	public async getClassificationPaths(project: string, group: TreeStructureGroup): Promise<string[]> {
		const key = `${project.toLowerCase()}::${group}`;
		const cached = this._classificationCache.get(key);
		if (cached) {
			return cached;
		}
		try {
			const wit = await this.getWitApi();
			const root = await wit?.getClassificationNode(project, group, undefined, 6);
			const paths = flattenClassificationPaths(root);
			this._classificationCache.set(key, paths);
			return paths;
		} catch (e) {
			Logger.appendLine(`Failed to load classification paths for '${project}': ${errorMessage(e)}`, BoardsService.ID);
			return [];
		}
	}

	private async buildRelations(wit: IWorkItemTrackingApi, wi: WorkItem): Promise<WorkItemRelationSummary[]> {
		const relations: WorkItemRelationSummary[] = [];
		const relatedIds: number[] = [];
		const prRelations: WorkItemRelationSummary[] = [];
		const rawRelations = wi.relations ?? [];
		for (const rel of rawRelations) {
			const classified = classifyRelation(rel);
			if (classified.summary) {
				relations.push(classified.summary);
				if (classified.summary.kind === 'pullRequest' && classified.summary.prId) {
					prRelations.push(classified.summary);
				}
			}
			if (classified.linkedId) {
				relatedIds.push(classified.linkedId);
			}
		}

		await Promise.all([
			(async () => {
				if (relatedIds.length === 0) {
					return;
				}
				const linked = await this.fetchSummariesByIds(wit, [...new Set(relatedIds)]);
				const linkedMap = new Map(linked.map(item => [item.id, item]));
				for (const rel of relations) {
					if (!rel.targetId || !linkedMap.has(rel.targetId)) {
						continue;
					}
					const info = linkedMap.get(rel.targetId)!;
					rel.workItemType = info.workItemType;
					rel.state = info.state;
					rel.title = `#${info.id} ${info.title}`;
				}
			})(),
			(async () => {
				if (prRelations.length === 0) {
					return;
				}
				try {
					const hub = await this._credentialStore.getAuthenticatedHub();
					const gitApi = await hub?.getGitApi();
					if (!gitApi) {
						return;
					}
					await Promise.all(
						prRelations.map(async rel => {
							if (!rel.prId) {
								return;
							}
							const pr = await gitApi.getPullRequestById(rel.prId).catch(() => {});
							if (pr) {
								rel.title = pr.title ?? rel.title;
								rel.prStatus = pr.status;
							}
						}),
					);
				} catch (e) {
					Logger.appendLine(`Failed to enrich linked PRs: ${errorMessage(e)}`, BoardsService.ID);
				}
			})(),
		]);

		// Keep non-PR relations first in their original order, then PR relations ordered Active -> Completed -> Abandoned.
		const nonPr = relations.filter(r => r.kind !== 'pullRequest');
		const sortedPr = relations
			.filter(r => r.kind === 'pullRequest')
			.toSorted((a, b) => getPrStatusMeta(a.prStatus).sortRank - getPrStatusMeta(b.prStatus).sortRank);
		return [...nonPr, ...sortedPr];
	}

	public async getWorkItemDetail(id: number, forceRefresh = false): Promise<WorkItemDetailPayload | undefined> {
		return this.cached(`boards:detail:${id}`, () => this.fetchWorkItemDetailFromServer(id), forceRefresh);
	}

	private async fetchWorkItemDetailFromServer(id: number): Promise<WorkItemDetailPayload | undefined> {
		const wit = await this.getWitApi();
		if (!wit) {
			return undefined;
		}
		const wi = await wit.getWorkItem(id, undefined, undefined, WorkItemExpand.All);
		if (!wi?.id || !wi.fields) {
			return undefined;
		}

		const fields = wi.fields as Record<string, unknown>;
		const project = fieldString(fields, 'System.TeamProject');
		const workItemType = fieldString(fields, 'System.WorkItemType', 'Work Item');
		const state = fieldString(fields, 'System.State');
		const [validStates, areaPaths, iterationPaths, commentList, relations] = await Promise.all([
			this.getValidStates(project, workItemType),
			this.getClassificationPaths(project, TreeStructureGroup.Areas),
			this.getClassificationPaths(project, TreeStructureGroup.Iterations),
			wit.getComments(project, id, 100).catch(() => {}),
			this.buildRelations(wit, wi),
		]);

		const rawFormatMap = (wi as unknown as { multilineFieldsFormat?: Record<string, string> }).multilineFieldsFormat ?? {};
		const descriptionFormat = rawFormatMap['System.Description']?.toLowerCase() === 'markdown' ? 'markdown' : 'html';
		const acceptanceCriteriaFormat =
			rawFormatMap['Microsoft.VSTS.Common.AcceptanceCriteria']?.toLowerCase() === 'markdown' ? 'markdown' : 'html';

		const assignedName = extractIdentityName(fields['System.AssignedTo']);
		const comments: WorkItemCommentSummary[] = (commentList?.comments ?? []).map(c => ({
			id: c.id ?? 0,
			text: c.text ?? '',
			createdBy: c.createdBy?.displayName ?? 'Unknown',
			createdDate: c.createdDate ? String(c.createdDate) : '',
			format: (c as unknown as { format?: string }).format,
		}));

		const hasAcceptanceCriteria =
			'Microsoft.VSTS.Common.AcceptanceCriteria' in fields ||
			['User Story', 'Product Backlog Item', 'Feature'].includes(workItemType);

		return {
			id: wi.id,
			rev: wi.rev ?? 0,
			project,
			workItemType,
			title: fieldString(fields, 'System.Title'),
			state,
			validStates: validStates.length > 0 ? validStates : [state].filter(Boolean),
			assignedTo: assignedName
				? { displayName: assignedName, uniqueName: extractIdentityUniqueName(fields['System.AssignedTo']) }
				: undefined,
			areaPath: fieldString(fields, 'System.AreaPath', project),
			iterationPath: fieldString(fields, 'System.IterationPath', project),
			areaPaths,
			iterationPaths,
			priority:
				typeof fields['Microsoft.VSTS.Common.Priority'] === 'number'
					? (fields['Microsoft.VSTS.Common.Priority'] as number)
					: undefined,
			tags: parseTags(fields['System.Tags']),
			description: fieldString(fields, 'System.Description'),
			descriptionFormat,
			acceptanceCriteria: fieldString(fields, 'Microsoft.VSTS.Common.AcceptanceCriteria'),
			acceptanceCriteriaFormat,
			hasAcceptanceCriteria,
			customFields: extractCustomFields(fields),
			relations,
			comments,
			webUrl: this.buildWebUrl(project, wi.id),
		};
	}

	public async createWorkItem(project: string, type: string, title: string): Promise<WorkItem | undefined> {
		const wit = await this.getWitApi();
		if (!wit) {
			return undefined;
		}
		const doc: JsonPatchDocument = [
			{ op: Operation.Add, path: '/fields/System.Title', value: title },
		];
		const created = await wit.createWorkItem({}, doc, project, type, false, false, false, WorkItemExpand.All);
		await this._cache?.invalidatePrefix('boards:');
		return created;
	}

	public async updateWorkItemFields(id: number, updates: WorkItemFieldUpdate): Promise<WorkItem | undefined> {
		const wit = await this.getWitApi();
		if (!wit) {
			return undefined;
		}
		const ops: JsonPatchOperation[] = [];
		const addOrReplace = (path: string, value: unknown) => {
			ops.push({ op: Operation.Add, path, value });
		};
		if (updates.title !== undefined) {
			addOrReplace('/fields/System.Title', updates.title);
		}
		if (updates.state !== undefined) {
			addOrReplace('/fields/System.State', updates.state);
		}
		if (updates.assignedTo !== undefined) {
			addOrReplace('/fields/System.AssignedTo', updates.assignedTo);
		}
		if (updates.areaPath !== undefined) {
			addOrReplace('/fields/System.AreaPath', updates.areaPath);
		}
		if (updates.iterationPath !== undefined) {
			addOrReplace('/fields/System.IterationPath', updates.iterationPath);
		}
		if (updates.priority !== undefined) {
			if (updates.priority === null) {
				ops.push({ op: Operation.Remove, path: '/fields/Microsoft.VSTS.Common.Priority' });
			} else {
				addOrReplace('/fields/Microsoft.VSTS.Common.Priority', updates.priority);
			}
		}
		if (updates.tags !== undefined) {
			addOrReplace('/fields/System.Tags', updates.tags.join('; '));
		}
		if (updates.description !== undefined) {
			addOrReplace('/fields/System.Description', updates.description);
		}
		if (updates.acceptanceCriteria !== undefined) {
			addOrReplace('/fields/Microsoft.VSTS.Common.AcceptanceCriteria', updates.acceptanceCriteria);
		}
		if (ops.length === 0) {
			return undefined;
		}
		const updated = await wit.updateWorkItem({}, ops, id);
		await this._cache?.invalidate(`boards:detail:${id}`);
		return updated;
	}

	public async addComment(project: string, workItemId: number, text: string): Promise<WorkItemCommentSummary | undefined> {
		const wit = await this.getWitApi();
		if (!wit) {
			return undefined;
		}
		const created = await wit.addComment({ text }, project, workItemId);
		if (!created) {
			return undefined;
		}
		await this._cache?.invalidate(`boards:detail:${workItemId}`);
		return {
			id: created.id ?? 0,
			text: created.text ?? text,
			createdBy: created.createdBy?.displayName ?? 'You',
			createdDate: created.createdDate ? String(created.createdDate) : new Date().toISOString(),
		};
	}
}
