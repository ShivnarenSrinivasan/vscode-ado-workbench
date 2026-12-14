/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as React from 'react';
import { useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import ReactMarkdown from 'react-markdown';
import gfm from 'remark-gfm';
import {
	WorkItemDetailPayload,
	WorkItemFieldUpdate,
	WorkItemRelationSummary,
} from '../../src/boards/boardsService';
import { getPrStatusMeta } from '../../src/common/statusMeta';
import { getMessageHandler, MessageHandler, vscode } from '../common/message';
import { RichHtmlEditor, RichHtmlRenderer } from '../components/richHtml';
import { PrBranchIcon, PrStatusBadge, WorkItemStateBadge, WorkItemTypeIcon } from '../components/statusIcons';

export function main() {
	const root = document.querySelector('#app');
	if (root) {
		createRoot(root).render(<WorkItemApp />);
	}
}

function RichFieldSection({
	title,
	value,
	format,
	placeholder,
	busy,
	fetchImage,
	onSave,
}: {
	readonly title: string;
	readonly value: string;
	readonly format: 'html' | 'markdown';
	readonly placeholder: string;
	readonly busy: boolean;
	readonly fetchImage: (url: string) => Promise<{ dataUri?: string }>;
	readonly onSave: (nextValue: string) => Promise<void>;
}) {
	const [editing, setEditing] = useState(false);
	const [draft, setDraft] = useState(value);

	const renderBody = () => {
		if (editing) {
			if (format === 'markdown') {
				return (
					<div className="wi-md-editor">
						<textarea rows={7} value={draft} onChange={e => setDraft(e.target.value)} />
						<div className="wi-editor-actions">
							<button type="button" className="secondary" onClick={() => setEditing(false)}>
								Cancel
							</button>
							<button
								type="button"
								disabled={busy}
								onClick={async () => {
									await onSave(draft);
									setEditing(false);
								}}
							>
								Save
							</button>
						</div>
					</div>
				);
			}
			return (
				<RichHtmlEditor
					initialHtml={value}
					onCancel={() => setEditing(false)}
					onSave={async cleanHtml => {
						await onSave(cleanHtml);
						setEditing(false);
					}}
				/>
			);
		}
		if (format === 'markdown') {
			return (
				<div className="wi-markdown">
					{value ? <ReactMarkdown remarkPlugins={[gfm]}>{value}</ReactMarkdown> : <span className="text-muted">{placeholder}</span>}
				</div>
			);
		}
		return <RichHtmlRenderer html={value} fetchImage={fetchImage} placeholder={placeholder} />;
	};

	return (
		<section className="wi-section">
			<div className="wi-section-header">
				<h2>{title}</h2>
				{editing ? null : (
					<button
						type="button"
						className="secondary"
						onClick={() => {
							setDraft(value);
							setEditing(true);
						}}
					>
						Edit
					</button>
				)}
			</div>
			{renderBody()}
		</section>
	);
}

function RelationRow({
	rel,
	onOpenPullRequest,
	onOpenWorkItem,
}: {
	readonly rel: WorkItemRelationSummary;
	readonly onOpenPullRequest: (prId: number, repoId?: string, projectId?: string) => void;
	readonly onOpenWorkItem: (id: number) => void;
}) {
	if (rel.kind === 'pullRequest' && rel.prId) {
		const meta = getPrStatusMeta(rel.prStatus);
		const statusSuffix = rel.prStatus === undefined ? '' : ` (${meta.label})`;
		return (
			<li className={`wi-rel-item wi-rel-pr${meta.isAbandoned ? ' related-pr-abandoned' : ''}`}>
				<a
					className="related-pr-link"
					href="#"
					title={`!${rel.prId}${statusSuffix} — ${rel.title}`}
					onClick={e => {
						e.preventDefault();
						onOpenPullRequest(rel.prId!, rel.prRepoId, rel.prProject);
					}}
				>
					<div className="related-pr-top">
						<PrBranchIcon />
						<span className="related-pr-id">!{rel.prId}</span>
						<span className="related-pr-title">{rel.title}</span>
					</div>
					{rel.prStatus !== undefined ? (
						<div className="related-pr-meta">
							<PrStatusBadge status={rel.prStatus} />
						</div>
					) : null}
				</a>
			</li>
		);
	}
	if (rel.targetId) {
		return (
			<li className="wi-rel-item wi-rel-workitem">
				<a
					className="work-item-link"
					href="#"
					title={[rel.workItemType, rel.title, rel.state ? `(${rel.state})` : undefined].filter(Boolean).join(' ')}
					onClick={e => {
						e.preventDefault();
						onOpenWorkItem(rel.targetId!);
					}}
				>
					<div className="work-item-top">
						<WorkItemTypeIcon type={rel.workItemType} />
						<span className="work-item-title">{rel.title}</span>
					</div>
					<div className="work-item-meta">
						<span className="wi-rel-kind">{rel.kind}</span>
						<WorkItemStateBadge state={rel.state} />
					</div>
				</a>
			</li>
		);
	}
	return (
		<li className="wi-rel-item">
			<span className="wi-rel-kind">{rel.kind}</span> <span>{rel.title}</span>
		</li>
	);
}

function WorkItemApp() {
	const [wi, setWi] = useState<WorkItemDetailPayload | undefined>(undefined);
	const [error, setError] = useState<string | undefined>(undefined);
	const [editingTitle, setEditingTitle] = useState(false);
	const [titleDraft, setTitleDraft] = useState('');
	const [tagsDraft, setTagsDraft] = useState('');
	const [assigneeQuery, setAssigneeQuery] = useState('');
	const [userHits, setUserHits] = useState<{ displayName: string; uniqueName?: string }[]>([]);
	const [commentDraft, setCommentDraft] = useState('');
	const [busy, setBusy] = useState(false);

	const [handler] = useState<MessageHandler>(() =>
		getMessageHandler(message => {
			if (message?.command === 'workItem.update' && message.workItem) {
				const detail = message.workItem as WorkItemDetailPayload;
				setWi(detail);
				setTitleDraft(detail.title);
				setTagsDraft(detail.tags.join('; '));
				setError(undefined);
				vscode.setState({ workItemId: detail.id });
			} else if (message?.command === 'workItem.error') {
				setError(String(message.message ?? 'Failed to load work item'));
			}
		}),
	);

	useEffect(() => {
		void handler.postMessage({ command: 'ready' });
	}, [handler]);

	const fetchImage = useCallback(
		(url: string) => handler.postMessage({ command: 'workItem.fetchImage', args: { url } }) as Promise<{ dataUri?: string }>,
		[handler],
	);

	const saveFields = useCallback(
		async (updates: WorkItemFieldUpdate) => {
			setBusy(true);
			setError(undefined);
			try {
				await handler.postMessage({ command: 'workItem.updateFields', args: updates });
			} catch (e) {
				setError(String(e));
			} finally {
				setBusy(false);
			}
		},
		[handler],
	);

	const searchUsers = useCallback(
		async (query: string) => {
			setAssigneeQuery(query);
			if (query.trim().length < 2) {
				setUserHits([]);
				return;
			}
			const hits = (await handler.postMessage({
				command: 'workItem.searchUsers',
				args: { query: query.trim() },
			})) as { displayName: string; uniqueName?: string }[];
			setUserHits(hits ?? []);
		},
		[handler],
	);

	if (!wi) {
		return <div className="wi-loading">{error ?? 'Loading Work Item…'}</div>;
	}

	const submitComment = async (e: React.SubmitEvent<HTMLFormElement>) => {
		e.preventDefault();
		if (!commentDraft.trim()) {
			return;
		}
		setBusy(true);
		setError(undefined);
		try {
			await handler.postMessage({ command: 'workItem.addComment', args: { text: commentDraft.trim() } });
			setCommentDraft('');
		} catch (err) {
			setError(String(err));
		} finally {
			setBusy(false);
		}
	};

	return (
		<div className="wi-page">
			{error ? <div className="wi-error">{error}</div> : null}

			<header className="wi-header">
				<div className="wi-header-top">
					<span className="wi-type-badge">{wi.workItemType}</span>
					<span className="wi-id">#{wi.id}</span>
					<span className="wi-project">{wi.project}</span>
					<div className="wi-header-actions">
						<button type="button" onClick={() => void handler.postMessage({ command: 'workItem.startWorking' })}>
							Start Working
						</button>
						<button
							type="button"
							className="secondary"
							onClick={() => void handler.postMessage({ command: 'workItem.refresh' })}
						>
							Refresh
						</button>
						<button
							type="button"
							className="secondary"
							onClick={() => void handler.postMessage({ command: 'workItem.openInBrowser' })}
						>
							Open in Browser
						</button>
					</div>
				</div>

				{editingTitle ? (
					<div className="wi-title-edit">
						<input
							type="text"
							value={titleDraft}
							onChange={e => setTitleDraft(e.target.value)}
							onKeyDown={e => {
								if (e.key === 'Enter' && titleDraft.trim()) {
									setEditingTitle(false);
									void saveFields({ title: titleDraft.trim() });
								} else if (e.key === 'Escape') {
									setTitleDraft(wi.title);
									setEditingTitle(false);
								}
							}}
							autoFocus
						/>
						<button
							type="button"
							disabled={busy || !titleDraft.trim()}
							onClick={() => {
								setEditingTitle(false);
								void saveFields({ title: titleDraft.trim() });
							}}
						>
							Save
						</button>
						<button
							type="button"
							className="secondary"
							onClick={() => {
								setTitleDraft(wi.title);
								setEditingTitle(false);
							}}
						>
							Cancel
						</button>
					</div>
				) : (
					<h1 className="wi-title" title="Click to edit title" onClick={() => setEditingTitle(true)}>
						{wi.title}
					</h1>
				)}
			</header>

			<div className="wi-grid">
				<main className="wi-main">
					<RichFieldSection
						title="Description"
						value={wi.description}
						format={wi.descriptionFormat}
						placeholder="No description"
						busy={busy}
						fetchImage={fetchImage}
						onSave={val => saveFields({ description: val })}
					/>

					{wi.hasAcceptanceCriteria ? (
						<RichFieldSection
							title="Acceptance Criteria"
							value={wi.acceptanceCriteria ?? ''}
							format={wi.acceptanceCriteriaFormat}
							placeholder="No acceptance criteria"
							busy={busy}
							fetchImage={fetchImage}
							onSave={val => saveFields({ acceptanceCriteria: val })}
						/>
					) : null}

					<section className="wi-section">
						<h2>Discussion ({wi.comments.length})</h2>
						<div className="wi-comments">
							{wi.comments.map(c => (
								<div key={c.id} className="wi-comment">
									<div className="wi-comment-meta">
										<strong>{c.createdBy}</strong>
										<span className="text-muted">{c.createdDate ? new Date(c.createdDate).toLocaleString() : ''}</span>
									</div>
									{c.format?.toLowerCase() === 'markdown' ? (
										<div className="wi-markdown">
											<ReactMarkdown remarkPlugins={[gfm]}>{c.text}</ReactMarkdown>
										</div>
									) : (
										<RichHtmlRenderer html={c.text} fetchImage={fetchImage} />
									)}
								</div>
							))}
						</div>
						<form className="wi-comment-form" onSubmit={e => void submitComment(e)}>
							<textarea
								rows={3}
								placeholder="Add a comment (Markdown supported)…"
								value={commentDraft}
								onChange={e => setCommentDraft(e.target.value)}
							/>
							<div className="wi-editor-actions">
								<button type="submit" disabled={busy || !commentDraft.trim()}>
									Post Comment
								</button>
							</div>
						</form>
					</section>
				</main>

				<aside className="wi-sidebar">
					<div className="wi-field">
						<label>State</label>
						<select
							disabled={busy}
							value={wi.state}
							onChange={e => void saveFields({ state: e.target.value })}
						>
							{wi.validStates.map(st => (
								<option key={st} value={st}>
									{st}
								</option>
							))}
						</select>
					</div>

					<div className="wi-field">
						<label>Assigned To</label>
						<div className="wi-current-assignee">{wi.assignedTo?.displayName ?? 'Unassigned'}</div>
						<input
							type="text"
							placeholder="Search user to reassign…"
							value={assigneeQuery}
							onChange={e => void searchUsers(e.target.value)}
						/>
						{userHits.length > 0 ? (
							<ul className="wi-user-hits">
								{userHits.map(u => (
									<li
										key={u.uniqueName ?? u.displayName}
										onClick={() => {
											setAssigneeQuery('');
											setUserHits([]);
											void saveFields({ assignedTo: u.uniqueName ?? u.displayName });
										}}
									>
										{u.displayName} {u.uniqueName ? <span className="text-muted">({u.uniqueName})</span> : null}
									</li>
								))}
							</ul>
						) : null}
					</div>

					<div className="wi-field">
						<label>Priority</label>
						<select
							disabled={busy}
							value={wi.priority ?? ''}
							onChange={e =>
								void saveFields({ priority: e.target.value ? Number(e.target.value) : null })
							}
						>
							<option value="">None</option>
							<option value="1">1 — Critical</option>
							<option value="2">2 — High</option>
							<option value="3">3 — Medium</option>
							<option value="4">4 — Low</option>
						</select>
					</div>

					<div className="wi-field">
						<label>Area Path</label>
						<select
							disabled={busy}
							value={wi.areaPath}
							onChange={e => void saveFields({ areaPath: e.target.value })}
						>
							{wi.areaPaths.map(p => (
								<option key={p} value={p}>
									{p}
								</option>
							))}
						</select>
					</div>

					<div className="wi-field">
						<label>Iteration Path</label>
						<select
							disabled={busy}
							value={wi.iterationPath}
							onChange={e => void saveFields({ iterationPath: e.target.value })}
						>
							{wi.iterationPaths.map(p => (
								<option key={p} value={p}>
									{p}
								</option>
							))}
						</select>
					</div>

					<div className="wi-field">
						<label>Tags (semicolon-separated)</label>
						<div className="wi-tags-row">
							<input type="text" value={tagsDraft} onChange={e => setTagsDraft(e.target.value)} />
							<button
								type="button"
								className="secondary"
								disabled={busy}
								onClick={() =>
									void saveFields({
										tags: tagsDraft
											.split(';')
											.map(t => t.trim())
											.filter(Boolean),
									})
								}
							>
								Apply
							</button>
						</div>
					</div>

					{wi.relations.length > 0 ? (
						<div className="wi-field">
							<label>Related Work & Pull Requests</label>
							<ul className="wi-relations">
								{wi.relations.map((rel, idx) => (
									<RelationRow
										key={`${rel.kind}-${idx}`}
										rel={rel}
										onOpenPullRequest={(prId, repoId, projectId) =>
											void handler.postMessage({
												command: 'workItem.openPullRequest',
												args: { prId, repoId, projectId },
											})
										}
										onOpenWorkItem={id =>
											void handler.postMessage({ command: 'workItem.openWorkItem', args: { id } })
										}
									/>
								))}
							</ul>
						</div>
					) : null}

					{wi.customFields.length > 0 ? (
						<div className="wi-field">
							<label>Additional Fields (Read-Only)</label>
							<dl className="wi-custom-fields">
								{wi.customFields.map(cf => (
									<React.Fragment key={cf.referenceName}>
										<dt>{cf.label}</dt>
										<dd>{cf.value}</dd>
									</React.Fragment>
								))}
							</dl>
						</div>
					) : null}
				</aside>
			</div>
		</div>
	);
}
