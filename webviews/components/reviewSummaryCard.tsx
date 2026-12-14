/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as React from 'react';
import { useContext, useRef, useState } from 'react';
import { NavigableText } from './navigableText';
import {
	AttachedCodeReviewReport,
	computeFindingSignal,
	DEFAULT_SUGGESTION_VISIBILITY_FLOOR,
	FindingSeverity,
	isLowSignalSuggestion,
	ReviewFinding,
} from '../../src/common/codeReviewReport';
import PullRequestContext from '../common/context';

const VERDICT_LABEL: Record<string, string> = {
	clean: 'Clean',
	warnings: 'Warnings found',
	blockers: 'Changes recommended',
	error: 'Review incomplete',
	none: 'Not reviewed',
};

function formatPct(val: number): string {
	return `${Math.round(val * 100)}%`;
}

function severityOrder(sev: FindingSeverity): number {
	if (sev === 'blocker') {
		return 0;
	}
	if (sev === 'warning') {
		return 1;
	}
	return 2;
}

function formatAxisCounts(counts: { blockers: number; warnings: number; suggestions: number }): string {
	const base = `${counts.blockers}B · ${counts.warnings}W`;
	return counts.suggestions ? ` (${base} · ${counts.suggestions}S)` : ` (${base})`;
}

function formatConvergenceLabel(score: number, prevScore: number | undefined): string {
	if (prevScore === undefined) {
		return String(score);
	}
	let arrow = '→';
	if (score < prevScore) {
		arrow = '↓';
	} else if (score > prevScore) {
		arrow = '↑';
	}
	return `${prevScore} → ${score} ${arrow}`;
}

function patchButtonLabel(status: 'idle' | 'applying' | 'applied' | 'error' | undefined): string {
	if (status === 'applying') {
		return 'Applying...';
	}
	if (status === 'applied') {
		return '✓ Applied';
	}
	return 'Apply fix';
}

function diffLineClass(line: string): string {
	if (line.startsWith('+')) {
		return 'rc-diff-add';
	}
	if (line.startsWith('-')) {
		return 'rc-diff-del';
	}
	return 'rc-diff-ctx';
}

type PatchUiState = { status: 'idle' | 'applying' | 'applied' | 'error'; msg?: string };

const FindingCard = ({
	finding,
	isCurrentlyCheckedOut,
	patchState,
	onOpenFile,
	onApplyPatch,
}: {
	finding: ReviewFinding;
	isCurrentlyCheckedOut: boolean;
	patchState?: PatchUiState;
	onOpenFile: (path: string, line: number) => void;
	onApplyPatch: () => void;
}) => {
	const loc =
		finding.start_line === finding.end_line
			? `${finding.path}:${finding.start_line}`
			: `${finding.path}:${finding.start_line}-${finding.end_line}`;
	return (
		<div className="rc-finding">
			<div className="rc-finding-top">
				<span className={`rc-pill pill-${finding.severity}`}>{finding.severity}</span>
				<span className="rc-pill pill-neutral">{finding.axis}</span>
				{finding.status && <span className={`rc-pill pill-status-${finding.status}`}>{finding.status}</span>}
				<span className="rc-finding-title">{finding.title}</span>
			</div>
			<div className="rc-finding-metrics">
				<button type="button" className="rc-link-btn" onClick={() => onOpenFile(finding.path, finding.start_line)}>
					{loc} ↗
				</button>
				{' · '}id: <code>{finding.id}</code>
				{' · '}conf {formatPct(finding.confidence)} · likely {formatPct(finding.likelihood)}
				{finding.criticality && (
					<>
						{' · '}
						<span className={`rc-crit-${finding.criticality}`}>{finding.criticality.toUpperCase()}</span>
					</>
				)}
			</div>
			<p className="rc-finding-desc">
				<NavigableText text={finding.description} contextPath={finding.path} />
			</p>
			{finding.rebuttal && (
				<div className="rc-rebuttal">
					<strong>Rebuttal:</strong> <NavigableText text={finding.rebuttal} contextPath={finding.path} />
				</div>
			)}
			{finding.recommendation && (
				<p className="rc-finding-rec">
					<strong>Recommended fix:</strong> <NavigableText text={finding.recommendation} contextPath={finding.path} />
				</p>
			)}
			{finding.patch && (
				<div className="rc-patch-box">
					<div className="rc-patch-bar">
						<span>Validated patch</span>
						<button
							type="button"
							className={`rc-apply-btn${patchState?.status === 'applied' ? ' applied' : ''}`}
							disabled={!isCurrentlyCheckedOut || patchState?.status === 'applying'}
							title={
								isCurrentlyCheckedOut
									? 'Apply this single-hunk fix to your local file'
									: 'Check out the PR branch to apply fixes locally'
							}
							onClick={onApplyPatch}
						>
							{patchButtonLabel(patchState?.status)}
						</button>
					</div>
					<pre className="rc-diff-pre">
						{finding.patch
							.replaceAll('\r\n', '\n')
							.split('\n')
							.map((line, li) => (
								<span key={li} className={diffLineClass(line)}>
									{line}
								</span>
							))}
					</pre>
					{patchState?.status === 'error' && patchState.msg && (
						<div className="rc-patch-err">{patchState.msg}</div>
					)}
				</div>
			)}
			<details className="rc-details">
				<summary>Reasoning{finding.rule ? ` · ${finding.rule}` : ''}</summary>
				<p>
					<NavigableText text={finding.reasoning} contextPath={finding.path} />
				</p>
			</details>
		</div>
	);
};

export const ReviewSummaryCard = ({
	reports,
	isCurrentlyCheckedOut,
	onOpenFilesChanged,
}: {
	reports: AttachedCodeReviewReport[];
	isCurrentlyCheckedOut: boolean;
	onOpenFilesChanged?: () => void;
}) => {
	const { openReviewFile, applyReviewPatch } = useContext(PullRequestContext);
	const [selectedIdx, setSelectedIdx] = useState(0);
	const [patchState, setPatchState] = useState<Record<string, PatchUiState>>({});
	const ledgerRef = useRef<HTMLDivElement | null>(null);

	if (!reports || reports.length === 0) {
		return null;
	}

	const active = reports[Math.min(selectedIdx, reports.length - 1)];
	const { report, fileName, attachmentUrl } = active;

	const visibleFindings: ReviewFinding[] = [];
	const foldedSuggestions: ReviewFinding[] = [];
	for (const f of report.findings) {
		if (isLowSignalSuggestion(f)) {
			foldedSuggestions.push(f);
		} else {
			visibleFindings.push(f);
		}
	}
	const orderedFindings = visibleFindings.toSorted((a, b) => severityOrder(a.severity) - severityOrder(b.severity));

	const rules = report.verification?.rules ?? [];
	const specCriteria = report.verification?.spec_criteria ?? [];
	const unfinished = report.verification?.unfinished ?? [];
	const verifiedRulesCount = rules.filter(r => r.status === 'verified').length;
	const failedRulesCount = rules.filter(r => r.status === 'failed').length;

	const conv = report.convergence;
	const convRounds = conv?.rounds ?? [];
	const prevConvScore = convRounds.length >= 2 ? convRounds.at(-2)?.score : undefined;

	const walkthroughFileCount = report.walkthrough?.files.length ?? 0;

	const handleApplyPatch = async (key: string, f: ReviewFinding) => {
		if (!f.patch) {
			return;
		}
		setPatchState(prev => ({ ...prev, [key]: { status: 'applying' } }));
		try {
			const res = await applyReviewPatch(f.path, f.patch);
			if (res.ok) {
				setPatchState(prev => ({ ...prev, [key]: { status: 'applied' } }));
			} else {
				setPatchState(prev => ({
					...prev,
					[key]: { status: 'error', msg: res.reason ?? 'Patch did not apply cleanly.' },
				}));
			}
		} catch (e) {
			setPatchState(prev => ({
				...prev,
				[key]: { status: 'error', msg: e instanceof Error ? e.message : String(e) },
			}));
		}
	};

	const scrollToLedger = () => {
		ledgerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
	};

	return (
		<section className="review-summary-card" aria-label="Structured code review summary">
			{/* Header */}
			<div className={`rc-header verdict-${report.verdict}`}>
				<div className="rc-top-row">
					<div className="rc-verdict-title">
						<span className={`rc-dot dot-${report.verdict}`} />
						<span>{VERDICT_LABEL[report.verdict] ?? report.verdict}</span>
					</div>
					{reports.length > 1 && (
						<div className="rc-round-switcher" role="group" aria-label="Review rounds">
							{reports.map((entry, idx) => (
								<button
									key={entry.fileName}
									type="button"
									className={`rc-round-btn${idx === selectedIdx ? ' active' : ''}`}
									onClick={() => setSelectedIdx(idx)}
								>
									R{entry.report.round ?? reports.length - idx} · {entry.report.head_sha.slice(0, 7)}
								</button>
							))}
						</div>
					)}
				</div>

				<div className="rc-substrip">
					{report.axes.map(axis => (
						<span key={axis.name} className={`rc-pill pill-${axis.verdict}`}>
							{axis.name}: {VERDICT_LABEL[axis.verdict] ?? axis.verdict}
							{axis.verdict !== 'none' && formatAxisCounts(axis.counts)}
						</span>
					))}
					{conv && (
						<span className="rc-pill pill-neutral" title={`Threshold: ${conv.threshold}`}>
							Convergence: {formatConvergenceLabel(conv.score, prevConvScore)}
						</span>
					)}
					{(rules.length > 0 || unfinished.length > 0) && (
						<button type="button" className="rc-trust-pill" onClick={scrollToLedger}>
							{rules.length > 0 && `✓ ${verifiedRulesCount}/${rules.length} rules verified`}
							{failedRulesCount > 0 && ` · ${failedRulesCount} failed`}
							{unfinished.length > 0 && ` · ⚠ ${unfinished.length} unfinished`}
							{' ↘'}
						</button>
					)}
				</div>

				<p className="rc-exec-summary">
					<NavigableText text={report.summary} />
				</p>
			</div>

			{/* Open issues */}
			<div className="rc-section">
				<div className="rc-sec-head">
					<h4>Open issues ({orderedFindings.length})</h4>
					{foldedSuggestions.length > 0 && (
						<span className="rc-sec-meta">{foldedSuggestions.length} low-signal suggestion(s) folded</span>
					)}
				</div>
				{orderedFindings.length === 0 ? (
					<div className="rc-empty">No open issues in this round.</div>
				) : (
					orderedFindings.map((f, idx) => {
						const key = `${active.fileName}:${f.id}:${f.path}:${f.start_line}:${idx}`;
						return (
							<FindingCard
								key={key}
								finding={f}
								isCurrentlyCheckedOut={isCurrentlyCheckedOut}
								patchState={patchState[key]}
								onOpenFile={(p, l) => void openReviewFile(p, l)}
								onApplyPatch={() => void handleApplyPatch(key, f)}
							/>
						);
					})
				)}
			</div>

			{/* Systemic problems & scope metastasis */}
			{((report.systemic_problems && report.systemic_problems.length > 0) || report.scope_metastasis) && (
				<div className="rc-section">
					<div className="rc-sec-head">
						<h4>Systemic problems ({report.systemic_problems?.length ?? 0})</h4>
					</div>
					{report.scope_metastasis && (
						<div className="rc-scope-prompt">
							<strong>Scope decision:</strong> <NavigableText text={report.scope_metastasis.decision_prompt} />
						</div>
					)}
					{(report.systemic_problems ?? []).map((sp, i) => (
						<div key={sp.id ?? i} className="rc-systemic-box">
							<div className="rc-finding-top">
								<span className={`rc-pill pill-${sp.severity}`}>{sp.severity}</span>
								<span className="rc-finding-title">{sp.title}</span>
							</div>
							{((sp.paths && sp.paths.length > 0) || (sp.finding_ids && sp.finding_ids.length > 0)) && (
								<div className="rc-finding-metrics">
									{sp.paths && sp.paths.length > 0 && (
										<span>
											Affects: <NavigableText text={sp.paths.join(', ')} />
										</span>
									)}
									{sp.finding_ids && sp.finding_ids.length > 0 && (
										<span> · Ties together: {sp.finding_ids.join(', ')}</span>
									)}
								</div>
							)}
							<p className="rc-finding-desc">
								<NavigableText text={sp.description} />
							</p>
							<details className="rc-details">
								<summary>Reasoning</summary>
								<p>
									<NavigableText text={sp.reasoning} />
								</p>
							</details>
						</div>
					))}
				</div>
			)}

			{/* Link to criticality-sorted walkthrough in the Files changed tab */}
			{walkthroughFileCount > 0 && onOpenFilesChanged && (
				<div className="rc-section rc-compact rc-walkthrough-link-row">
					<span>
						File-by-file walkthrough ({walkthroughFileCount} files, sorted by criticality with line counts)
					</span>
					<button type="button" className="rc-link-btn" onClick={onOpenFilesChanged}>
						View in Files changed →
					</button>
				</div>
			)}

			{/* Folded low-signal suggestions */}
			{foldedSuggestions.length > 0 && (
				<div className="rc-section rc-compact">
					<details className="rc-details">
						<summary>
							{foldedSuggestions.length} low-signal suggestion(s) folded (confidence × likelihood &lt;{' '}
							{DEFAULT_SUGGESTION_VISIBILITY_FLOOR})
						</summary>
						<ul className="rc-folded-list">
							{foldedSuggestions.map((f, i) => (
								<li key={`${f.id}:${i}`}>
									<button
										type="button"
										className="rc-link-btn"
										onClick={() => openReviewFile(f.path, f.start_line)}
									>
										<code>
											{f.path}:{f.start_line}
										</code>
									</button>{' '}
									— <strong>{f.title}</strong> (<code>{f.id}</code>, signal {computeFindingSignal(f).toFixed(2)})
								</li>
							))}
						</ul>
					</details>
				</div>
			)}

			{/* Closing: Verification & Rule Coverage ledger */}
			<div className="rc-section rc-ledger" ref={ledgerRef}>
				<div className="rc-sec-head">
					<h4>Verification &amp; Rule Coverage</h4>
					<span className="rc-sec-meta">Closing attestation</span>
				</div>

				{rules.length > 0 && (
					<div className="rc-table-wrap">
						<table className="rc-table">
							<thead>
								<tr>
									<th className="rc-col-primary">Rule / Layer</th>
									<th className="rc-col-badge">Status</th>
									<th className="rc-col-detail">Notes</th>
								</tr>
							</thead>
							<tbody>
								{rules.map((r, i) => (
									<tr key={i}>
										<td>
											{r.layer && <code>{r.layer}</code>}
											{r.layer ? ' · ' : ''}
											{r.rule}
										</td>
										<td>
											<span className={`rc-pill pill-rule-${r.status}`}>{r.status}</span>
										</td>
										<td>
											<NavigableText text={r.notes ?? ''} />
										</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
				)}

				{specCriteria.length > 0 && (
					<div className="rc-table-wrap">
						<table className="rc-table">
							<thead>
								<tr>
									<th className="rc-col-primary">Spec Criterion</th>
									<th className="rc-col-badge">Status</th>
									<th className="rc-col-detail">Evidence</th>
								</tr>
							</thead>
							<tbody>
								{specCriteria.map((c, i) => (
									<tr key={i}>
										<td>{c.criterion}</td>
										<td>
											<span className={`rc-pill pill-spec-${c.status}`}>{c.status}</span>
										</td>
										<td>
											<NavigableText text={c.evidence ?? ''} />
										</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
				)}

				{unfinished.length > 0 && (
					<div className="rc-unfinished">
						<strong>Unfinished checks ({unfinished.length}):</strong>
						<ul>
							{unfinished.map((u, i) => (
								<li key={i}>{u}</li>
							))}
						</ul>
					</div>
				)}

				{report.verification?.limitations && (
					<p className="rc-subnote">{report.verification.limitations}</p>
				)}

				<div className="rc-provenance">
					<span>
						Reviewed <code>{report.head_sha.slice(0, 7)}</code>
						{report.provenance && (
							<>
								{' · '}Context: <strong>{report.provenance.context}</strong>
								{report.provenance.model && ` · Model: ${report.provenance.model}`}
								{report.provenance.layers && report.provenance.layers.length > 0 && (
									<>
										{' · '}Layers: <code>{report.provenance.layers.join(',')}</code>
									</>
								)}
							</>
						)}
					</span>
					{attachmentUrl ? (
						<a href={attachmentUrl} className="rc-json-link">
							{fileName}
						</a>
					) : (
						<code>{fileName}</code>
					)}
				</div>
			</div>
		</section>
	);
};
