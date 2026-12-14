/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { Layout, NVL, Node as NvlNode, Relationship as NvlRelationship } from '@neo4j-nvl/base';
import { InteractiveNvlWrapper } from '@neo4j-nvl/react';
import * as React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { WorkGraphNode, WorkGraphNodeKind, WorkGraphPayload } from '../../src/boards/workGraphService';
import { applyCollapseState } from '../../src/common/workGraphCollapse';
import { getMessageHandler, MessageHandler, vscode } from '../common/message';

export function main() {
	const root = document.querySelector('#app');
	if (root) {
		createRoot(root).render(<WorkGraphApp />);
	}
}

const KIND_COLOR: Record<WorkGraphNodeKind, string> = {
	epic: '#f97316',
	feature: '#a855f7',
	story: '#3b82f6',
	bug: '#ef4444',
	task: '#eab308',
	workItem: '#64748b',
	pullRequest: '#22c55e',
};

const KIND_SIZE: Record<WorkGraphNodeKind, number> = {
	epic: 32,
	feature: 28,
	story: 24,
	bug: 24,
	task: 20,
	workItem: 22,
	pullRequest: 22,
};

const PAN_STEP = 120;

function formatCachedLabel(cachedAt: number | undefined, offline: boolean | undefined): string | undefined {
	if (!cachedAt) {
		return offline ? 'Offline (cached)' : undefined;
	}
	const time = new Date(cachedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
	return offline ? `Offline · cached ${time}` : `Cached ${time}`;
}

function ViewportControls({
	onZoom,
	onFit,
	onReset,
	onPan,
}: {
	readonly onZoom: (factor: number) => void;
	readonly onFit: () => void;
	readonly onReset: () => void;
	readonly onPan: (dx: number, dy: number) => void;
}) {
	return (
		<div className="wg-viewport-controls" aria-label="Graph navigation controls">
			<button type="button" title="Zoom in (+)" onClick={() => onZoom(1.25)}>
				+
			</button>
			<button type="button" title="Zoom out (-)" onClick={() => onZoom(0.8)}>
				−
			</button>
			<button type="button" title="Fit graph to view" onClick={onFit}>
				Fit
			</button>
			<button type="button" title="Reset zoom" onClick={onReset}>
				Reset
			</button>
			<div className="wg-pan-pad">
				<button type="button" title="Pan up" onClick={() => onPan(0, PAN_STEP)}>
					↑
				</button>
				<div className="wg-pan-mid">
					<button type="button" title="Pan left" onClick={() => onPan(PAN_STEP, 0)}>
						←
					</button>
					<button type="button" title="Pan right" onClick={() => onPan(-PAN_STEP, 0)}>
						→
					</button>
				</div>
				<button type="button" title="Pan down" onClick={() => onPan(0, -PAN_STEP)}>
					↓
				</button>
			</div>
		</div>
	);
}

function NodeInspector({
	node,
	childCount,
	isCollapsed,
	hiddenCount,
	expanding,
	onOpen,
	onToggleCollapse,
	onExpandRemote,
	onFocus,
}: {
	readonly node: WorkGraphNode;
	readonly childCount: number;
	readonly isCollapsed: boolean;
	readonly hiddenCount: number;
	readonly expanding: boolean;
	readonly onOpen: () => void;
	readonly onToggleCollapse: () => void;
	readonly onExpandRemote: () => void;
	readonly onFocus: () => void;
}) {
	return (
		<aside className="wg-inspector">
			<div className="wg-inspector-kind" style={{ backgroundColor: KIND_COLOR[node.kind] }}>
				{node.workItemType ?? 'Pull Request'}
			</div>
			<h2>{node.title}</h2>
			<dl className="wg-inspector-meta">
				<dt>Project</dt>
				<dd>{node.project || '—'}</dd>
				{node.state ? (
					<>
						<dt>State</dt>
						<dd>{node.state}</dd>
					</>
				) : null}
				{node.assignedTo ? (
					<>
						<dt>Assigned To</dt>
						<dd>{node.assignedTo}</dd>
					</>
				) : null}
			</dl>
			<div className="wg-inspector-actions">
				<button type="button" onClick={onOpen}>
					Open Detail
				</button>
				{childCount > 0 ? (
					<button type="button" className="secondary" onClick={onToggleCollapse}>
						{isCollapsed ? `Expand Children (+${hiddenCount})` : `Collapse Children (${childCount})`}
					</button>
				) : null}
				{node.workItemId ? (
					<>
						<button type="button" className="secondary" disabled={expanding} onClick={onExpandRemote}>
							{expanding ? 'Loading Links…' : 'Load Linked Neighbors'}
						</button>
						<button type="button" className="secondary" onClick={onFocus}>
							Focus Neighborhood
						</button>
					</>
				) : null}
			</div>
		</aside>
	);
}

const KEY_PAN_DELTA: Record<string, [number, number]> = {
	ArrowLeft: [PAN_STEP, 0],
	ArrowRight: [-PAN_STEP, 0],
	ArrowUp: [0, PAN_STEP],
	ArrowDown: [0, -PAN_STEP],
};

function WorkGraphApp() {
	const nvlRef = useRef<NVL | null>(null);
	const [payload, setPayload] = useState<WorkGraphPayload | undefined>(undefined);
	const [error, setError] = useState<string | undefined>(undefined);
	const [layout, setLayout] = useState<Layout>('hierarchical');
	const [projectFilter, setProjectFilter] = useState<string>('all');
	const [typeFilter, setTypeFilter] = useState<string>('all');
	const [stateFilter, setStateFilter] = useState<string>('all');
	const [search, setSearch] = useState<string>('');
	const [selectedId, setSelectedId] = useState<string | undefined>(undefined);
	const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => new Set());
	const [expanding, setExpanding] = useState(false);

	const [handler] = useState<MessageHandler>(() =>
		getMessageHandler(message => {
			if (message?.command === 'graph.update' && message.payload) {
				const next = message.payload as WorkGraphPayload;
				setPayload(next);
				setError(undefined);
				vscode.setState({ focusWorkItemId: next.focusWorkItemId });
			} else if (message?.command === 'graph.error') {
				setError(String(message.message ?? 'Failed to load work graph'));
			}
		}),
	);

	useEffect(() => {
		void handler.postMessage({ command: 'ready' });
	}, [handler]);

	const filtered = useMemo(() => {
		if (!payload) {
			return {
				nodes: [] as WorkGraphNode[],
				nvlNodes: [] as NvlNode[],
				nvlRels: [] as NvlRelationship[],
				hiddenCounts: new Map<string, number>(),
				childCounts: new Map<string, number>(),
			};
		}
		const needle = search.trim().toLowerCase();
		const kept = payload.nodes.filter(n => {
			if (projectFilter !== 'all' && n.project !== projectFilter) {
				return false;
			}
			if (typeFilter !== 'all' && n.kind !== 'pullRequest' && n.workItemType !== typeFilter) {
				return false;
			}
			if (stateFilter !== 'all' && n.kind !== 'pullRequest' && n.state !== stateFilter) {
				return false;
			}
			if (needle && !n.title.toLowerCase().includes(needle) && !n.label.toLowerCase().includes(needle)) {
				return false;
			}
			return true;
		});
		const keptIds = new Set(kept.map(n => n.id));
		const keptEdges = payload.edges.filter(e => keptIds.has(e.from) && keptIds.has(e.to));
		const { visibleNodes, visibleEdges, hiddenCounts, childCounts } = applyCollapseState(
			kept,
			keptEdges,
			collapsedIds,
		);

		const nvlNodes: NvlNode[] = visibleNodes.map(n => {
			const hidden = hiddenCounts.get(n.id) ?? 0;
			const caption = hidden > 0 ? `${n.label} (+${hidden})` : n.label;
			return {
				id: n.id,
				caption,
				color: KIND_COLOR[n.kind],
				size: hidden > 0 ? KIND_SIZE[n.kind] + 4 : KIND_SIZE[n.kind],
				selected: n.id === selectedId,
			};
		});
		const nvlRels: NvlRelationship[] = visibleEdges.map(e => ({
			id: e.id,
			from: e.from,
			to: e.to,
			caption: e.label,
		}));
		return { nodes: visibleNodes, nvlNodes, nvlRels, hiddenCounts, childCounts };
	}, [payload, projectFilter, typeFilter, stateFilter, search, selectedId, collapsedIds]);

	const nodeMap = useMemo(() => new Map(filtered.nodes.map(n => [n.id, n])), [filtered.nodes]);

	const toggleCollapse = useCallback((nodeId: string) => {
		setCollapsedIds(prev => {
			const next = new Set(prev);
			if (next.has(nodeId)) {
				next.delete(nodeId);
			} else {
				next.add(nodeId);
			}
			return next;
		});
	}, []);

	const panBy = useCallback((dx: number, dy: number) => {
		const nvl = nvlRef.current;
		if (!nvl) {
			return;
		}
		const { x, y } = nvl.getPan();
		nvl.setPan(x + dx, y + dy);
	}, []);

	const zoomBy = useCallback((factor: number) => {
		const nvl = nvlRef.current;
		if (!nvl) {
			return;
		}
		const target = nvl.getScale() * factor;
		const clamped = Math.max(0.15, Math.min(4, target));
		nvl.setZoom(clamped);
	}, []);

	const fitGraph = useCallback(() => {
		const nvl = nvlRef.current;
		if (!nvl || filtered.nvlNodes.length === 0) {
			return;
		}
		const ids = filtered.nvlNodes.map(n => n.id);
		nvl.fit(ids);
	}, [filtered.nvlNodes]);

	if (!payload) {
		return <div className="wg-loading">{error ?? 'Building Work Graph…'}</div>;
	}

	const selectedNode = selectedId ? nodeMap.get(selectedId) : undefined;
	const selectedChildCount = selectedNode ? (filtered.childCounts.get(selectedNode.id) ?? 0) : 0;
	const selectedIsCollapsed = selectedNode ? collapsedIds.has(selectedNode.id) : false;
	const selectedHiddenCount = selectedNode ? (filtered.hiddenCounts.get(selectedNode.id) ?? 0) : 0;
	const cacheLabel = formatCachedLabel(payload.cachedAt, payload.offline);

	const openNode = (node: WorkGraphNode) => {
		if (node.kind === 'pullRequest' && node.prId) {
			void handler.postMessage({
				command: 'graph.openPullRequest',
				args: { prId: node.prId, repoId: node.prRepoId, projectId: node.prProject },
			});
		} else if (node.workItemId) {
			void handler.postMessage({ command: 'graph.openWorkItem', args: { id: node.workItemId } });
		}
	};

	const collapseAllParents = () => {
		setCollapsedIds(new Set(filtered.childCounts.keys()));
	};

	const expandAllParents = () => {
		setCollapsedIds(new Set());
	};

	const handleCanvasKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
		const pan = KEY_PAN_DELTA[e.key];
		if (pan) {
			e.preventDefault();
			panBy(pan[0], pan[1]);
			return;
		}
		if (e.key === '+' || e.key === '=') {
			e.preventDefault();
			zoomBy(1.2);
		} else if (e.key === '-') {
			e.preventDefault();
			zoomBy(0.82);
		}
	};

	const expandSelectedRemote = async (workItemId: number) => {
		setExpanding(true);
		try {
			await handler.postMessage({ command: 'graph.expandNode', args: { id: workItemId } });
		} finally {
			setExpanding(false);
		}
	};

	return (
		<div className="wg-root">
			<header className="wg-toolbar">
				<input
					type="search"
					placeholder="Filter nodes…"
					value={search}
					onChange={e => setSearch(e.target.value)}
				/>
				<select value={projectFilter} onChange={e => setProjectFilter(e.target.value)} title="Project">
					<option value="all">All Projects ({payload.projects.length})</option>
					{payload.projects.map(p => (
						<option key={p} value={p}>
							{p}
						</option>
					))}
				</select>
				<select value={typeFilter} onChange={e => setTypeFilter(e.target.value)} title="Work Item Type">
					<option value="all">All Types</option>
					{payload.workItemTypes.map(t => (
						<option key={t} value={t}>
							{t}
						</option>
					))}
				</select>
				<select value={stateFilter} onChange={e => setStateFilter(e.target.value)} title="State">
					<option value="all">All States</option>
					{payload.states.map(s => (
						<option key={s} value={s}>
							{s}
						</option>
					))}
				</select>
				<select value={layout} onChange={e => setLayout(e.target.value as Layout)} title="Graph Layout">
					<option value="hierarchical">Hierarchical</option>
					<option value="d3Force">Force-Directed</option>
				</select>
				<button type="button" className="secondary" onClick={collapseAllParents} title="Collapse all parent nodes">
					Collapse All
				</button>
				<button
					type="button"
					className="secondary"
					disabled={collapsedIds.size === 0}
					onClick={expandAllParents}
					title="Expand all collapsed nodes"
				>
					Expand All
				</button>
				{payload.focusWorkItemId ? (
					<button
						type="button"
						className="secondary"
						onClick={() => void handler.postMessage({ command: 'graph.refresh', args: { clearFocus: true } })}
					>
						Show Full Scope
					</button>
				) : null}
				<button
					type="button"
					className="secondary"
					onClick={() => void handler.postMessage({ command: 'graph.refresh' })}
					title="Invalidate cache and fetch latest from Azure DevOps"
				>
					Refresh
				</button>
				{cacheLabel ? (
					<span className={`wg-cache-pill ${payload.offline ? 'wg-cache-offline' : ''}`}>{cacheLabel}</span>
				) : null}
				<span className="wg-count">
					{filtered.nvlNodes.length} nodes · {filtered.nvlRels.length} links
				</span>
			</header>

			{error ? <div className="wg-error">{error}</div> : null}

			<div className="wg-body">
				<div className="wg-canvas" tabIndex={0} onKeyDown={handleCanvasKeyDown}>
					{filtered.nvlNodes.length === 0 ? (
						<div className="wg-empty">No matching nodes in scope.</div>
					) : (
						<>
							<InteractiveNvlWrapper
								ref={nvlRef}
								nodes={filtered.nvlNodes}
								rels={filtered.nvlRels}
								nvlOptions={{ layout, initialZoom: 1, renderer: 'canvas', allowDynamicMinZoom: true }}
								mouseEventCallbacks={{
									onPan: true,
									onZoomAndPan: true,
									onDrag: true,
									onNodeClick: n => setSelectedId(n.id),
									onNodeDoubleClick: n => {
										const target = nodeMap.get(n.id);
										if (target) {
											openNode(target);
										}
									},
									onCanvasClick: () => setSelectedId(undefined),
								}}
							/>
							<ViewportControls
								onZoom={zoomBy}
								onFit={fitGraph}
								onReset={() => nvlRef.current?.resetZoom()}
								onPan={panBy}
							/>
						</>
					)}
				</div>

				{selectedNode ? (
					<NodeInspector
						node={selectedNode}
						childCount={selectedChildCount}
						isCollapsed={selectedIsCollapsed}
						hiddenCount={selectedHiddenCount}
						expanding={expanding}
						onOpen={() => openNode(selectedNode)}
						onToggleCollapse={() => toggleCollapse(selectedNode.id)}
						onExpandRemote={() => {
							if (selectedNode.workItemId) {
								void expandSelectedRemote(selectedNode.workItemId);
							}
						}}
						onFocus={() =>
							void handler.postMessage({
								command: 'graph.focusWorkItem',
								args: { id: selectedNode.workItemId },
							})
						}
					/>
				) : null}
			</div>

			<footer className="wg-legend">
				{(['epic', 'feature', 'story', 'bug', 'task', 'pullRequest'] as WorkGraphNodeKind[]).map(kind => (
					<span key={kind} className="wg-legend-item">
						<span className="wg-dot" style={{ backgroundColor: KIND_COLOR[kind] }} />
						{kind === 'pullRequest' ? 'Pull Request' : kind.charAt(0).toUpperCase() + kind.slice(1)}
					</span>
				))}
			</footer>
		</div>
	);
}
