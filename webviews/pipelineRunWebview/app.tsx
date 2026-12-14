/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { BuildResult, BuildStatus } from 'azure-devops-node-api/interfaces/BuildInterfaces';
import * as React from 'react';
import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { PipelineRunDetailPayload, PipelineStepNode } from '../../src/pipelines/pipelinesService';
import { getMessageHandler, MessageHandler, vscode } from '../common/message';

export function main() {
	const root = document.querySelector('#app');
	if (root) {
		createRoot(root).render(<PipelineRunApp />);
	}
}

const ACTIVE_STATUSES = new Set<BuildStatus>([
	BuildStatus.InProgress,
	BuildStatus.NotStarted,
	BuildStatus.Postponed,
	BuildStatus.Cancelling,
]);

function isActiveStatus(status: BuildStatus): boolean {
	return ACTIVE_STATUSES.has(status);
}

function statusBadge(status: BuildStatus, result?: BuildResult): { label: string; cls: string } {
	if (isActiveStatus(status)) {
		return { label: status === BuildStatus.Cancelling ? 'Cancelling' : 'In Progress', cls: 'badge-running' };
	}
	if (result === BuildResult.Succeeded) {
		return { label: 'Succeeded', cls: 'badge-success' };
	}
	if (result === BuildResult.PartiallySucceeded) {
		return { label: 'Partially Succeeded', cls: 'badge-warn' };
	}
	if (result === BuildResult.Failed) {
		return { label: 'Failed', cls: 'badge-failed' };
	}
	if (result === BuildResult.Canceled) {
		return { label: 'Canceled', cls: 'badge-muted' };
	}
	return { label: 'Unknown', cls: 'badge-muted' };
}

function stepBadge(state?: number, result?: number): { icon: string; cls: string } {
	if (state === 1) {
		return { icon: '●', cls: 'step-running' };
	}
	if (result === 0) {
		return { icon: '✓', cls: 'step-success' };
	}
	if (result === 1) {
		return { icon: '⚠', cls: 'step-warn' };
	}
	if (result === 2) {
		return { icon: '✕', cls: 'step-failed' };
	}
	if (result === 3 || result === 4) {
		return { icon: '⊘', cls: 'step-muted' };
	}
	return { icon: '○', cls: 'step-muted' };
}

function formatDuration(start?: string, finish?: string): string {
	if (!start) {
		return '';
	}
	const s = new Date(start).getTime();
	const f = finish ? new Date(finish).getTime() : Date.now();
	if (Number.isNaN(s) || Number.isNaN(f) || f < s) {
		return '';
	}
	const sec = Math.floor((f - s) / 1000);
	const mins = Math.floor(sec / 60);
	const rem = sec % 60;
	return mins > 0 ? `${mins}m ${rem}s` : `${rem}s`;
}

function TimelineNode({
	node,
	depth,
	onOpenLog,
}: {
	readonly node: PipelineStepNode;
	readonly depth: number;
	readonly onOpenLog: (logId: number, stepName: string) => void;
}) {
	const [expanded, setExpanded] = useState(depth < 2 || node.result === 2 || node.errorCount > 0);
	const hasChildren = node.children.length > 0;
	const badge = stepBadge(node.state, node.result);
	const duration = formatDuration(node.startTime, node.finishTime);

	return (
		<div className="prun-node" style={{ paddingLeft: `${depth * 14}px` }}>
			<div className="prun-node-row">
				{hasChildren ? (
					<button
						type="button"
						className="prun-toggle"
						onClick={() => setExpanded(prev => !prev)}
						aria-label={expanded ? 'Collapse' : 'Expand'}
					>
						{expanded ? '▾' : '▸'}
					</button>
				) : (
					<span className="prun-toggle-spacer" />
				)}
				<span className={`prun-step-icon ${badge.cls}`}>{badge.icon}</span>
				<span className="prun-step-name">{node.name}</span>
				<span className="prun-step-type">{node.type}</span>
				{node.errorCount > 0 ? <span className="prun-count prun-errors">{node.errorCount} err</span> : null}
				{node.warningCount > 0 ? <span className="prun-count prun-warnings">{node.warningCount} warn</span> : null}
				{duration ? <span className="prun-duration">{duration}</span> : null}
				{node.logId ? (
					<button
						type="button"
						className="secondary prun-log-btn"
						onClick={() => onOpenLog(node.logId!, node.name)}
					>
						View Log
					</button>
				) : null}
			</div>
			{hasChildren && expanded ? (
				<div className="prun-children">
					{node.children.map(child => (
						<TimelineNode key={child.id} node={child} depth={depth + 1} onOpenLog={onOpenLog} />
					))}
				</div>
			) : null}
		</div>
	);
}

function PipelineRunApp() {
	const [detail, setDetail] = useState<PipelineRunDetailPayload | undefined>(undefined);
	const [error, setError] = useState<string | undefined>(undefined);
	const [busy, setBusy] = useState(false);

	const [handler] = useState<MessageHandler>(() =>
		getMessageHandler(message => {
			if (message?.command === 'run.update' && message.detail) {
				const next = message.detail as PipelineRunDetailPayload;
				setDetail(next);
				setError(undefined);
				vscode.setState({ project: next.run.project, runId: next.run.id });
			} else if (message?.command === 'run.error') {
				setError(String(message.message ?? 'Failed to load pipeline run'));
			}
		}),
	);

	useEffect(() => {
		void handler.postMessage({ command: 'ready' });
	}, [handler]);

	if (!detail) {
		return <div className="prun-loading">{error ?? 'Loading Pipeline Run…'}</div>;
	}

	const { run, metadata, yamlFilename, hasLocalYaml, stages, artifacts } = detail;
	const badge = statusBadge(run.status, run.result);
	const active = isActiveStatus(run.status);
	const duration = formatDuration(run.startTime, run.finishTime);

	const openLog = (logId: number, stepName: string) => {
		void handler.postMessage({ command: 'run.openStepLog', args: { logId, stepName } });
	};

	return (
		<div className="prun-page">
			{error ? <div className="prun-error">{error}</div> : null}

			<header className="prun-header">
				<div className="prun-header-top">
					<span className={`prun-badge ${badge.cls}`}>{badge.label}</span>
					<h1>
						{run.pipelineName} <span className="prun-num">{run.runNumber}</span>
					</h1>
					<div className="prun-actions">
						<button
							type="button"
							disabled={busy}
							onClick={async () => {
								setBusy(true);
								try {
									await handler.postMessage({ command: 'run.queueNew' });
								} finally {
									setBusy(false);
								}
							}}
						>
							Queue New Run
						</button>
						{active ? (
							<button
								type="button"
								className="secondary"
								disabled={busy}
								onClick={async () => {
									setBusy(true);
									try {
										await handler.postMessage({ command: 'run.cancel' });
									} finally {
										setBusy(false);
									}
								}}
							>
								Cancel Run
							</button>
						) : null}
						{hasLocalYaml ? (
							<button
								type="button"
								className="secondary"
								onClick={() => void handler.postMessage({ command: 'run.openYaml' })}
							>
								Open Pipeline YAML
							</button>
						) : null}
						<button
							type="button"
							className="secondary"
							onClick={() => void handler.postMessage({ command: 'run.refresh' })}
						>
							Refresh
						</button>
						<button
							type="button"
							className="secondary"
							onClick={() => void handler.postMessage({ command: 'run.openExternal' })}
						>
							Open in Browser
						</button>
					</div>
				</div>

				{metadata.description ? <p className="prun-desc">{metadata.description}</p> : null}

				<div className="prun-meta">
					<span>
						<strong>Project:</strong> {run.project}
					</span>
					{run.sourceBranch ? (
						<span>
							<strong>Branch:</strong> {run.sourceBranch}
						</span>
					) : null}
					{run.sourceVersion ? (
						<span>
							<strong>Commit:</strong> {run.sourceVersion.slice(0, 8)}
						</span>
					) : null}
					{run.requestedFor ? (
						<span>
							<strong>Requested by:</strong> {run.requestedFor}
						</span>
					) : null}
					{duration ? (
						<span>
							<strong>Duration:</strong> {duration}
						</span>
					) : null}
					{metadata.owner ? (
						<span>
							<strong>Owner:</strong> {metadata.owner}
						</span>
					) : null}
					{yamlFilename ? (
						<span>
							<strong>YAML:</strong> <code>{yamlFilename}</code>
						</span>
					) : null}
				</div>
			</header>

			<section className="prun-section">
				<h2>Stages &amp; Steps</h2>
				{stages.length === 0 ? (
					<div className="text-muted">No timeline records available yet.</div>
				) : (
					<div className="prun-timeline">
						{stages.map(stage => (
							<TimelineNode key={stage.id} node={stage} depth={0} onOpenLog={openLog} />
						))}
					</div>
				)}
			</section>

			{artifacts.length > 0 ? (
				<section className="prun-section">
					<h2>Artifacts ({artifacts.length})</h2>
					<ul className="prun-artifacts">
						{artifacts.map(art => (
							<li key={art.id}>
								<span>{art.name}</span>
								{art.downloadUrl ? (
									<button
										type="button"
										className="secondary"
										onClick={() =>
											void handler.postMessage({
												command: 'run.openExternal',
												args: { url: art.downloadUrl },
											})
										}
									>
										Download
									</button>
								) : null}
							</li>
						))}
					</ul>
				</section>
			) : null}
		</div>
	);
}
