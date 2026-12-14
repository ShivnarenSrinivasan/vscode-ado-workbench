/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { WorkItem, WorkItemExpand } from 'azure-devops-node-api/interfaces/WorkItemTrackingInterfaces';
import { IWorkItemTrackingApi } from 'azure-devops-node-api/WorkItemTrackingApi';
import { BoardsService, parsePrArtifactUrl } from './boardsService';
import { CredentialStore } from '../azdo/credentials';
import { ProjectTeamEntry } from '../azdo/projectScope';
import { LocalCache } from '../common/localCache';

export type WorkGraphNodeKind = 'epic' | 'feature' | 'story' | 'bug' | 'task' | 'workItem' | 'pullRequest';

export interface WorkGraphNode {
	id: string;
	kind: WorkGraphNodeKind;
	label: string;
	title: string;
	project: string;
	workItemId?: number;
	workItemType?: string;
	state?: string;
	assignedTo?: string;
	prId?: number;
	prRepoId?: string;
	prProject?: string;
}

export interface WorkGraphEdge {
	id: string;
	from: string;
	to: string;
	label: 'PARENT_OF' | 'RELATED_TO' | 'LINKED_PR';
}

export interface WorkGraphPayload {
	nodes: WorkGraphNode[];
	edges: WorkGraphEdge[];
	projects: string[];
	workItemTypes: string[];
	states: string[];
	focusWorkItemId?: number;
	cachedAt?: number;
	offline?: boolean;
}

const BATCH_SIZE = 200;

function classifyWorkItemKind(type: string): WorkGraphNodeKind {
	const lower = type.toLowerCase();
	if (lower.includes('epic')) {
		return 'epic';
	}
	if (lower.includes('feature')) {
		return 'feature';
	}
	if (lower.includes('bug')) {
		return 'bug';
	}
	if (lower.includes('task')) {
		return 'task';
	}
	if (lower.includes('story') || lower.includes('backlog item')) {
		return 'story';
	}
	return 'workItem';
}

function parseWorkItemId(url: string | undefined): number | undefined {
	if (!url) {
		return undefined;
	}
	const match = /\/workItems\/(\d+)$/i.exec(url);
	return match ? Number(match[1]) : undefined;
}

function extractAssignedTo(raw: unknown): string | undefined {
	if (typeof raw === 'string') {
		return raw;
	}
	if (raw && typeof raw === 'object' && 'displayName' in raw && typeof (raw as { displayName?: unknown }).displayName === 'string') {
		return (raw as { displayName: string }).displayName;
	}
	return undefined;
}

function fieldStr(fields: Record<string, unknown>, key: string, fallback = ''): string {
	const val = fields[key];
	return typeof val === 'string' ? val : fallback;
}

function truncateLabel(id: string, title: string, maxLen = 28): string {
	const short = title.length > maxLen ? `${title.slice(0, maxLen - 1)}…` : title;
	return `${id} ${short}`;
}

function addPullRequestRelation(
	relUrl: string | undefined,
	nodeId: string,
	project: string,
	nodes: Map<string, WorkGraphNode>,
	edges: Map<string, WorkGraphEdge>,
): void {
	const parsed = parsePrArtifactUrl(relUrl);
	if (!parsed) {
		return;
	}
	const prNodeId = `pr:${parsed.prId}`;
	if (!nodes.has(prNodeId)) {
		nodes.set(prNodeId, {
			id: prNodeId,
			kind: 'pullRequest',
			label: `PR #${parsed.prId}`,
			title: `Pull Request #${parsed.prId}`,
			project,
			prId: parsed.prId,
			prRepoId: parsed.repoId,
			prProject: parsed.projectId,
		});
	}
	const edgeId = `${nodeId}->${prNodeId}:LINKED_PR`;
	edges.set(edgeId, { id: edgeId, from: nodeId, to: prNodeId, label: 'LINKED_PR' });
}

function addWorkItemRelationEdge(
	relType: string | undefined,
	nodeId: string,
	targetNodeId: string,
	edges: Map<string, WorkGraphEdge>,
): void {
	switch (relType) {
		case 'System.LinkTypes.Hierarchy-Forward': {
			const edgeId = `${nodeId}->${targetNodeId}:PARENT_OF`;
			edges.set(edgeId, { id: edgeId, from: nodeId, to: targetNodeId, label: 'PARENT_OF' });
			break;
		}
		case 'System.LinkTypes.Hierarchy-Reverse': {
			const edgeId = `${targetNodeId}->${nodeId}:PARENT_OF`;
			edges.set(edgeId, { id: edgeId, from: targetNodeId, to: nodeId, label: 'PARENT_OF' });
			break;
		}
		case 'System.LinkTypes.Related': {
			const [a, b] = nodeId < targetNodeId ? [nodeId, targetNodeId] : [targetNodeId, nodeId];
			const edgeId = `${a}->${b}:RELATED_TO`;
			edges.set(edgeId, { id: edgeId, from: a, to: b, label: 'RELATED_TO' });
			break;
		}
		default:
			break;
	}
}

function addRelationEdges(
	wi: WorkItem,
	nodeId: string,
	project: string,
	nodes: Map<string, WorkGraphNode>,
	edges: Map<string, WorkGraphEdge>,
): void {
	const rels = wi.relations ?? [];
	for (const rel of rels) {
		if (rel.rel === 'ArtifactLink' && rel.attributes?.name?.toLowerCase().includes('pull request')) {
			addPullRequestRelation(rel.url, nodeId, project, nodes, edges);
			continue;
		}
		const targetId = parseWorkItemId(rel.url);
		if (targetId) {
			addWorkItemRelationEdge(rel.rel, nodeId, `wi:${targetId}`, edges);
		}
	}
}

/** Pure graph builder converting ADO WorkItems (with relations) into deduplicated graph nodes and edges. */
export function buildWorkGraphFromWorkItems(items: WorkItem[], focusWorkItemId?: number): WorkGraphPayload {
	const nodes = new Map<string, WorkGraphNode>();
	const edges = new Map<string, WorkGraphEdge>();
	const projects = new Set<string>();
	const types = new Set<string>();
	const states = new Set<string>();

	for (const wi of items) {
		if (!wi.id || !wi.fields) {
			continue;
		}
		const fields = wi.fields as Record<string, unknown>;
		const project = fieldStr(fields, 'System.TeamProject');
		const workItemType = fieldStr(fields, 'System.WorkItemType', 'Work Item');
		const state = fieldStr(fields, 'System.State');
		const title = fieldStr(fields, 'System.Title');
		const nodeId = `wi:${wi.id}`;

		if (project) {
			projects.add(project);
		}
		if (workItemType) {
			types.add(workItemType);
		}
		if (state) {
			states.add(state);
		}

		nodes.set(nodeId, {
			id: nodeId,
			kind: classifyWorkItemKind(workItemType),
			label: truncateLabel(`#${wi.id}`, title),
			title,
			project,
			workItemId: wi.id,
			workItemType,
			state,
			assignedTo: extractAssignedTo(fields['System.AssignedTo']),
		});
	}

	for (const wi of items) {
		if (!wi.id || !wi.fields) {
			continue;
		}
		const fields = wi.fields as Record<string, unknown>;
		const project = fieldStr(fields, 'System.TeamProject');
		addRelationEdges(wi, `wi:${wi.id}`, project, nodes, edges);
	}

	// Keep only edges whose endpoints both exist in the graph.
	const validEdges = [...edges.values()].filter(e => nodes.has(e.from) && nodes.has(e.to));

	return {
		nodes: [...nodes.values()],
		edges: validEdges,
		projects: [...projects].toSorted((a, b) => a.localeCompare(b)),
		workItemTypes: [...types].toSorted((a, b) => a.localeCompare(b)),
		states: [...states].toSorted((a, b) => a.localeCompare(b)),
		focusWorkItemId,
	};
}

const WORK_ITEM_LINK_TYPES = new Set([
	'System.LinkTypes.Hierarchy-Reverse',
	'System.LinkTypes.Hierarchy-Forward',
	'System.LinkTypes.Related',
]);

function extractItemNeighborIds(wi: WorkItem, existingIds: Set<number>, out: Set<number>): void {
	const rels = wi.relations ?? [];
	for (const rel of rels) {
		if (!rel.rel || !WORK_ITEM_LINK_TYPES.has(rel.rel)) {
			continue;
		}
		const id = parseWorkItemId(rel.url);
		if (id && !existingIds.has(id)) {
			out.add(id);
		}
	}
}

function collectNeighborIds(items: WorkItem[], existingIds: Set<number>): number[] {
	const neighbors = new Set<number>();
	for (const wi of items) {
		extractItemNeighborIds(wi, existingIds, neighbors);
	}
	return [...neighbors];
}

export function mergeWorkGraphPayloads(base: WorkGraphPayload, addition: WorkGraphPayload): WorkGraphPayload {
	const nodeMap = new Map(base.nodes.map(n => [n.id, n]));
	for (const n of addition.nodes) {
		nodeMap.set(n.id, n);
	}
	const edgeMap = new Map(base.edges.map(e => [e.id, e]));
	for (const e of addition.edges) {
		edgeMap.set(e.id, e);
	}
	const nodes = [...nodeMap.values()];
	const edges = [...edgeMap.values()].filter(e => nodeMap.has(e.from) && nodeMap.has(e.to));
	const projects = [...new Set([...base.projects, ...addition.projects])].toSorted((a, b) => a.localeCompare(b));
	const workItemTypes = [...new Set([...base.workItemTypes, ...addition.workItemTypes])].toSorted((a, b) =>
		a.localeCompare(b),
	);
	const states = [...new Set([...base.states, ...addition.states])].toSorted((a, b) => a.localeCompare(b));
	return {
		nodes,
		edges,
		projects,
		workItemTypes,
		states,
		focusWorkItemId: base.focusWorkItemId,
		cachedAt: Date.now(),
		offline: false,
	};
}

export class WorkGraphService {
	constructor(
		private readonly _credentialStore: CredentialStore,
		private readonly _boardsService: BoardsService,
		private readonly _cache?: LocalCache,
	) {}

	private async fetchWorkItemsWithRelations(wit: IWorkItemTrackingApi, ids: number[]): Promise<WorkItem[]> {
		const results: WorkItem[] = [];
		for (let i = 0; i < ids.length; i += BATCH_SIZE) {
			const chunk = ids.slice(i, i + BATCH_SIZE);
			const batch = (await wit.getWorkItems(chunk, undefined, undefined, WorkItemExpand.Relations)) ?? [];
			results.push(...batch);
		}
		return results;
	}

	private buildCacheKey(scope: ProjectTeamEntry[], focusWorkItemId?: number): string {
		if (focusWorkItemId) {
			return `graph:focus:${focusWorkItemId}`;
		}
		const scopeSig = scope
			.map(s => `${s.project.toLowerCase()}:${(s.team ?? '').toLowerCase()}`)
			.toSorted((a, b) => a.localeCompare(b))
			.join('|');
		return `graph:scope:${scopeSig}`;
	}

	private async fetchGraphFromServer(
		scope: ProjectTeamEntry[],
		focusWorkItemId?: number,
		forceRefresh = false,
	): Promise<WorkGraphPayload | undefined> {
		const hub = await this._credentialStore.getAuthenticatedHub();
		const wit = await hub?.getWorkItemTrackingApi();
		if (!wit) {
			return undefined;
		}

		const seedIds = new Set<number>();
		if (focusWorkItemId) {
			seedIds.add(focusWorkItemId);
		} else {
			const projectNames = scope.map(s => s.project);
			const [assigned, ...sprints] = await Promise.all([
				this._boardsService.getAssignedToMe(projectNames, forceRefresh),
				...scope.map(entry => this._boardsService.getCurrentSprintWorkItems(entry, forceRefresh)),
			]);
			for (const item of assigned) {
				seedIds.add(item.id);
			}
			for (const sprint of sprints) {
				for (const item of sprint.items) {
					seedIds.add(item.id);
				}
			}
		}

		const limitedSeedIds = [...seedIds].slice(0, 80);
		if (limitedSeedIds.length === 0) {
			return { nodes: [], edges: [], projects: [], workItemTypes: [], states: [], focusWorkItemId };
		}

		const seedItems = await this.fetchWorkItemsWithRelations(wit, limitedSeedIds);
		const fetchedIds = new Set(limitedSeedIds);
		// Walk 1 hop to hydrate parent Epics/Features (including cross-project parents) and children.
		const hop1Ids = collectNeighborIds(seedItems, fetchedIds).slice(0, 80);
		const hop1Items = hop1Ids.length > 0 ? await this.fetchWorkItemsWithRelations(wit, hop1Ids) : [];

		return buildWorkGraphFromWorkItems([...seedItems, ...hop1Items], focusWorkItemId);
	}

	/** Build a cross-project Work Graph from active Boards scope (or centered on a specific Work Item), cache-first with offline fallback. */
	public async buildGraph(
		scope: ProjectTeamEntry[],
		focusWorkItemId?: number,
		forceRefresh = false,
	): Promise<WorkGraphPayload> {
		const empty: WorkGraphPayload = {
			nodes: [],
			edges: [],
			projects: [],
			workItemTypes: [],
			states: [],
			focusWorkItemId,
		};
		if (!this._cache) {
			return (await this.fetchGraphFromServer(scope, focusWorkItemId, forceRefresh)) ?? empty;
		}
		const key = this.buildCacheKey(scope, focusWorkItemId);
		const res = await this._cache.getOrFetch(key, () => this.fetchGraphFromServer(scope, focusWorkItemId, forceRefresh), {
			forceRefresh,
		});
		if (!res) {
			return empty;
		}
		return { ...res.data, cachedAt: res.cachedAt, offline: res.offline };
	}

	/** Fetch 1-hop linked neighbors for a Work Item and merge them into the current graph payload. */
	public async expandWorkItemNode(
		current: WorkGraphPayload,
		scope: ProjectTeamEntry[],
		workItemId: number,
	): Promise<WorkGraphPayload> {
		const addition = await this.fetchGraphFromServer(scope, workItemId, false);
		if (!addition || addition.nodes.length === 0) {
			return current;
		}
		const merged = mergeWorkGraphPayloads(current, addition);
		if (this._cache) {
			const key = this.buildCacheKey(scope, current.focusWorkItemId);
			await this._cache.set(key, merged);
		}
		return merged;
	}
}
