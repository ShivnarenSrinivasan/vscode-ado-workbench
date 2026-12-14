/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { Layout, Node as NvlNode, Relationship as NvlRelationship } from '@neo4j-nvl/base';
import { InteractiveNvlWrapper } from '@neo4j-nvl/react';
import * as React from 'react';
import { useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { WorkGraphNode, WorkGraphNodeKind, WorkGraphPayload } from '../../src/boards/workGraphService';
import { getMessageHandler, MessageHandler } from '../common/message';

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

function WorkGraphApp() {
	const [payload, setPayload] = useState<WorkGraphPayload | undefined>(undefined);
	const [error, setError] = useState<string | undefined>(undefined);
	const [layout, setLayout] = useState<Layout>('hierarchical');
	const [projectFilter, setProjectFilter] = useState<string>('all');
	const [typeFilter, setTypeFilter] = useState<string>('all');
	const [stateFilter, setStateFilter] = useState<string>('all');
	const [search, setSearch] = useState<string>('');
	const [selectedId, setSelectedId] = useState<string | undefined>(undefined);

	const [handler] = useState<MessageHandler>(() =>
		getMessageHandler(message => {
			if (message?.command === 'graph.update' && message.payload) {
				setPayload(message.payload as WorkGraphPayload);
				setError(undefined);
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
			return { nodes: [] as WorkGraphNode[], nvlNodes: [] as NvlNode[], nvlRels: [] as NvlRelationship[] };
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
		const nvlNodes: NvlNode[] = kept.map(n => ({
			id: n.id,
			caption: n.label,
			color: KIND_COLOR[n.kind],
			size: KIND_SIZE[n.kind],
			selected: n.id === selectedId,
		}));
		const nvlRels: NvlRelationship[] = payload.edges
			.filter(e => keptIds.has(e.from) && keptIds.has(e.to))
			.map(e => ({
				id: e.id,
				from: e.from,
				to: e.to,
				caption: e.label,
			}));
		return { nodes: kept, nvlNodes, nvlRels };
	}, [payload, projectFilter, typeFilter, stateFilter, search, selectedId]);

	const nodeMap = useMemo(() => new Map(filtered.nodes.map(n => [n.id, n])), [filtered.nodes]);

	if (!payload) {
		return <div className="wg-loading">{error ?? 'Building Work Graph…'}</div>;
	}

	const selectedNode = selectedId ? nodeMap.get(selectedId) : undefined;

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
				>
					Refresh
				</button>
				<span className="wg-count">
					{filtered.nvlNodes.length} nodes · {filtered.nvlRels.length} links
				</span>
			</header>

			{error ? <div className="wg-error">{error}</div> : null}

			<div className="wg-body">
				<div className="wg-canvas">
					{filtered.nvlNodes.length === 0 ? (
						<div className="wg-empty">No matching nodes in scope.</div>
					) : (
						<InteractiveNvlWrapper
							nodes={filtered.nvlNodes}
							rels={filtered.nvlRels}
							nvlOptions={{ layout, initialZoom: 1, renderer: 'canvas', allowDynamicMinZoom: true }}
							mouseEventCallbacks={{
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
					)}
				</div>

				{selectedNode ? (
					<aside className="wg-inspector">
						<div className="wg-inspector-kind" style={{ backgroundColor: KIND_COLOR[selectedNode.kind] }}>
							{selectedNode.workItemType ?? 'Pull Request'}
						</div>
						<h2>{selectedNode.title}</h2>
						<dl className="wg-inspector-meta">
							<dt>Project</dt>
							<dd>{selectedNode.project || '—'}</dd>
							{selectedNode.state ? (
								<>
									<dt>State</dt>
									<dd>{selectedNode.state}</dd>
								</>
							) : null}
							{selectedNode.assignedTo ? (
								<>
									<dt>Assigned To</dt>
									<dd>{selectedNode.assignedTo}</dd>
								</>
							) : null}
						</dl>
						<div className="wg-inspector-actions">
							<button type="button" onClick={() => openNode(selectedNode)}>
								Open Detail
							</button>
							{selectedNode.workItemId ? (
								<button
									type="button"
									className="secondary"
									onClick={() =>
										void handler.postMessage({
											command: 'graph.focusWorkItem',
											args: { id: selectedNode.workItemId },
										})
									}
								>
									Focus Neighborhood
								</button>
							) : null}
						</div>
					</aside>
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
