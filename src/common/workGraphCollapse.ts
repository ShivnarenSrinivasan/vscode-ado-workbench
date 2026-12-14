/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

export interface CollapsibleGraphNode {
	id: string;
}

export interface CollapsibleGraphEdge {
	id: string;
	from: string;
	to: string;
	label: string;
}

export interface CollapseResult<N extends CollapsibleGraphNode, E extends CollapsibleGraphEdge> {
	visibleNodes: N[];
	visibleEdges: E[];
	/** Map from collapsed node ID -> number of hidden descendants under it. */
	hiddenCounts: Map<string, number>;
	/** Map from any node ID -> number of direct children along PARENT_OF edges. */
	childCounts: Map<string, number>;
}

function buildParentChildAdjacency<E extends CollapsibleGraphEdge>(
	edges: E[],
): { childrenOf: Map<string, string[]>; parentsOf: Map<string, string[]> } {
	const childrenOf = new Map<string, string[]>();
	const parentsOf = new Map<string, string[]>();
	for (const edge of edges) {
		if (edge.label !== 'PARENT_OF') {
			continue;
		}
		const kids = childrenOf.get(edge.from) ?? [];
		kids.push(edge.to);
		childrenOf.set(edge.from, kids);

		const parents = parentsOf.get(edge.to) ?? [];
		parents.push(edge.from);
		parentsOf.set(edge.to, parents);
	}
	return { childrenOf, parentsOf };
}

function collectDescendants(rootId: string, childrenOf: Map<string, string[]>): Set<string> {
	const visited = new Set<string>();
	const queue = [...(childrenOf.get(rootId) ?? [])];
	while (queue.length > 0) {
		const curr = queue.shift()!;
		if (curr === rootId || visited.has(curr)) {
			continue;
		}
		visited.add(curr);
		const kids = childrenOf.get(curr) ?? [];
		for (const next of kids) {
			if (!visited.has(next)) {
				queue.push(next);
			}
		}
	}
	return visited;
}

function computeVisibleNodeIds(
	rootIds: string[],
	nodeIds: Set<string>,
	childrenOf: Map<string, string[]>,
	collapsedIds: Set<string>,
): Set<string> {
	const visibleIds = new Set<string>();
	const queue = [...rootIds];
	while (queue.length > 0) {
		const curr = queue.shift()!;
		if (visibleIds.has(curr) || !nodeIds.has(curr)) {
			continue;
		}
		visibleIds.add(curr);
		if (collapsedIds.has(curr)) {
			continue;
		}
		const kids = childrenOf.get(curr) ?? [];
		for (const child of kids) {
			if (!visibleIds.has(child)) {
				queue.push(child);
			}
		}
	}
	return visibleIds;
}

function computeHiddenCounts(
	collapsedIds: Set<string>,
	visibleIds: Set<string>,
	nodeIds: Set<string>,
	childrenOf: Map<string, string[]>,
): Map<string, number> {
	const hiddenCounts = new Map<string, number>();
	for (const id of collapsedIds) {
		if (!visibleIds.has(id)) {
			continue;
		}
		const desc = collectDescendants(id, childrenOf);
		const hidden = [...desc].filter(d => nodeIds.has(d) && !visibleIds.has(d)).length;
		if (hidden > 0) {
			hiddenCounts.set(id, hidden);
		}
	}
	return hiddenCounts;
}

/**
 * Computes visible nodes and edges given a set of collapsed parent node IDs.
 * A node is visible if it is a root (has no PARENT_OF parent) OR is reachable from any root
 * without traversing out of a collapsed node.
 */
export function applyCollapseState<N extends CollapsibleGraphNode, E extends CollapsibleGraphEdge>(
	nodes: N[],
	edges: E[],
	collapsedIds: Set<string>,
): CollapseResult<N, E> {
	const nodeIds = new Set(nodes.map(n => n.id));
	const { childrenOf, parentsOf } = buildParentChildAdjacency(edges);

	const childCounts = new Map<string, number>();
	for (const [parentId, kids] of childrenOf) {
		const count = kids.filter(k => nodeIds.has(k)).length;
		if (count > 0) {
			childCounts.set(parentId, count);
		}
	}

	if (collapsedIds.size === 0) {
		return { visibleNodes: nodes, visibleEdges: edges, hiddenCounts: new Map(), childCounts };
	}

	const rootIds = nodes
		.filter(n => (parentsOf.get(n.id) ?? []).every(p => !nodeIds.has(p)))
		.map(r => r.id);
	const visibleIds = computeVisibleNodeIds(rootIds, nodeIds, childrenOf, collapsedIds);
	const hiddenCounts = computeHiddenCounts(collapsedIds, visibleIds, nodeIds, childrenOf);

	return {
		visibleNodes: nodes.filter(n => visibleIds.has(n.id)),
		visibleEdges: edges.filter(e => visibleIds.has(e.from) && visibleIds.has(e.to)),
		hiddenCounts,
		childCounts,
	};
}
