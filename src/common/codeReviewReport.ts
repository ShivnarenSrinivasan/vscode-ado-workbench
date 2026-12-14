/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

export type ReviewVerdict = 'clean' | 'warnings' | 'blockers' | 'error';
export type AxisVerdict = 'clean' | 'warnings' | 'blockers' | 'none';
export type ReviewScope = 'full-diff' | 'paths' | 'working-tree' | 'incomplete';
export type FindingSeverity = 'blocker' | 'warning' | 'suggestion';
export type FindingStatus = 'new' | 'persisting' | 'recurring' | 'contested';
export type FileCriticality = 'critical' | 'high' | 'medium' | 'low';
export type RuleCheckStatus = 'verified' | 'failed' | 'n/a' | 'unverified';
export type SpecCriterionStatus = 'met' | 'partial' | 'missing' | 'unverified';
export type ReviewerContext = 'fresh-session' | 'fresh-subagent' | 'inline';

export interface ReviewAxisCounts {
	blockers: number;
	warnings: number;
	suggestions: number;
	files: number;
}

export interface ReviewAxis {
	name: string;
	verdict: AxisVerdict;
	explanation?: string;
	confidence?: 'low' | 'medium' | 'high';
	counts: ReviewAxisCounts;
}

export interface ReviewFinding {
	id: string;
	axis: string;
	path: string;
	start_line: number;
	end_line: number;
	side?: 'RIGHT' | 'LEFT';
	severity: FindingSeverity;
	title: string;
	description: string;
	reasoning: string;
	recommendation?: string;
	patch?: string;
	confidence: number;
	likelihood: number;
	status?: FindingStatus;
	rebuttal?: string;
	rule?: string;
	code_url?: string;
	criticality?: FileCriticality;
	inline_thread_id?: number;
}

export interface SystemicProblem {
	id?: string;
	axis?: string;
	title: string;
	description: string;
	severity: FindingSeverity;
	reasoning: string;
	confidence: number;
	likelihood?: number;
	rebuttal?: string;
	finding_ids?: string[];
	paths?: string[];
}

export interface WalkthroughFile {
	path: string;
	description: string;
	details?: string[];
	criticality: FileCriticality;
	criticality_reason?: string;
	carried_from_round?: number;
	additions?: number;
	deletions?: number;
	status?: 'added' | 'modified' | 'deleted' | 'renamed';
}

export interface WalkthroughGroup {
	title: string;
	kind: 'mechanical' | 'generated' | 'rename' | 'logical';
	description?: string;
	command?: string;
	criticality: FileCriticality;
	paths: string[];
	additions?: number;
	deletions?: number;
}

export interface ReviewWalkthrough {
	summary: string;
	highlights?: string[];
	groups?: WalkthroughGroup[];
	files: WalkthroughFile[];
}

export interface ReviewerGuide {
	focus_areas?: string[];
	mechanical_notes?: string;
	tradeoffs?: string;
	verified_against_diff?: boolean;
}

export interface ConvergenceRound {
	round: number;
	score: number;
	sha?: string;
	ids?: Record<string, number>;
}

export interface ReviewConvergence {
	score: number;
	threshold: number;
	converged: boolean;
	rounds?: ConvergenceRound[];
}

export interface ScopeMetastasis {
	decision_prompt: string;
	recurring: Array<{
		id: string;
		consecutive_rounds: number;
		start_round: number;
	}>;
}

export interface RuleCheckEntry {
	rule: string;
	layer?: string;
	status: RuleCheckStatus;
	notes?: string;
	finding_ids?: string[];
}

export interface SpecCriterionEntry {
	criterion: string;
	status: SpecCriterionStatus;
	evidence?: string;
	finding_ids?: string[];
}

export interface ReviewVerification {
	rules?: RuleCheckEntry[];
	spec_criteria?: SpecCriterionEntry[];
	unfinished?: string[];
	limitations?: string;
}

export interface ReviewProvenance {
	reviewer: string;
	context: ReviewerContext;
	model?: string;
	tool?: string;
	tool_version?: string;
	layers?: string[];
	work_item?: {
		id: string;
		url?: string;
		revision?: string;
		source?: string;
	};
}

export interface CodeReviewReport {
	schema_version: string;
	verdict: ReviewVerdict;
	summary: string;
	repository: string;
	branch?: string;
	scope: ReviewScope;
	base_sha: string;
	head_sha: string;
	dirty?: boolean;
	reviewed_at: string;
	round?: number;
	prior_attachment?: string;
	axes: ReviewAxis[];
	findings: ReviewFinding[];
	systemic_problems?: SystemicProblem[];
	walkthrough?: ReviewWalkthrough;
	convergence?: ReviewConvergence;
	scope_metastasis?: ScopeMetastasis;
	verification?: ReviewVerification;
	provenance?: ReviewProvenance;
	reviewer_guide?: ReviewerGuide;
	metadata?: Record<string, unknown>;
}

/**
 * Envelope delivered from the extension host to the PR Overview webview for each loaded PR
 * review attachment.
 */
export interface AttachedCodeReviewReport {
	fileName: string;
	attachmentUrl?: string;
	createdDate?: string;
	/** Thread ID of the active summary thread that explicitly links to this attachment, if any. */
	threadId?: number;
	report: CodeReviewReport;
}

export const DEFAULT_SUGGESTION_VISIBILITY_FLOOR = 0.25;

export const CRITICALITY_ORDER: Record<FileCriticality, number> = {
	critical: 0,
	high: 1,
	medium: 2,
	low: 3,
};

const REVIEW_ATTACHMENT_NAME_RE = /^code-review-[a-z0-9._-]+\.json(?:\.txt)?$/i;
const REVIEW_ATTACHMENT_IN_TEXT_RE = /\b(code-review-[a-z0-9._-]+\.json(?:\.txt)?)\b/gi;
const SCHEMA_V1_RE = /^1\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const SHA_RE = /^[0-9a-f]{7,40}$/i;
const VALID_VERDICTS = new Set<string>(['clean', 'warnings', 'blockers', 'error']);
const VALID_AXIS_VERDICTS = new Set<string>(['clean', 'warnings', 'blockers', 'none']);
const VALID_SCOPES = new Set<string>(['full-diff', 'paths', 'working-tree', 'incomplete']);
const VALID_SEVERITIES = new Set<string>(['blocker', 'warning', 'suggestion']);
const VALID_CRITICALITIES = new Set<string>(['critical', 'high', 'medium', 'low']);

export function isReviewAttachmentFileName(fileName: string): boolean {
	return REVIEW_ATTACHMENT_NAME_RE.test(fileName.trim());
}

export function extractReviewAttachmentNamesFromContent(content: string): string[] {
	if (!content) {
		return [];
	}
	const found = new Set<string>();
	let match: RegExpExecArray | null;
	REVIEW_ATTACHMENT_IN_TEXT_RE.lastIndex = 0;
	while ((match = REVIEW_ATTACHMENT_IN_TEXT_RE.exec(content)) !== null) {
		found.add(match[1]);
	}
	return [...found];
}

export function computeFindingSignal(finding: Pick<ReviewFinding, 'confidence' | 'likelihood'>): number {
	return finding.confidence * finding.likelihood;
}

export function isLowSignalSuggestion(
	finding: Pick<ReviewFinding, 'severity' | 'confidence' | 'likelihood'>,
	floor: number = DEFAULT_SUGGESTION_VISIBILITY_FLOOR,
): boolean {
	return finding.severity === 'suggestion' && computeFindingSignal(finding) < floor;
}

export function sortFilesByCriticality<T extends { criticality: FileCriticality; path: string }>(files: readonly T[]): T[] {
	return files.toSorted((a, b) => {
		const diff = (CRITICALITY_ORDER[a.criticality] ?? 99) - (CRITICALITY_ORDER[b.criticality] ?? 99);
		return diff !== 0 ? diff : a.path.localeCompare(b.path);
	});
}

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
	return typeof value === 'string' && value.trim().length > 0;
}

function isUnitNumber(value: unknown): value is number {
	return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
}

function isPositiveInt(value: unknown): value is number {
	return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

function isNonNegativeInt(value: unknown): value is number {
	return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isValidAxis(axis: unknown): boolean {
	if (!isObject(axis) || !isNonEmptyString(axis.name)) {
		return false;
	}
	if (typeof axis.verdict !== 'string' || !VALID_AXIS_VERDICTS.has(axis.verdict)) {
		return false;
	}
	if (!isObject(axis.counts)) {
		return false;
	}
	return (
		isNonNegativeInt(axis.counts.blockers) &&
		isNonNegativeInt(axis.counts.warnings) &&
		isNonNegativeInt(axis.counts.suggestions) &&
		isNonNegativeInt(axis.counts.files)
	);
}

function isValidFinding(f: unknown): boolean {
	if (!isObject(f)) {
		return false;
	}
	const basicOk =
		isNonEmptyString(f.id) &&
		isNonEmptyString(f.axis) &&
		isNonEmptyString(f.path) &&
		isPositiveInt(f.start_line) &&
		isPositiveInt(f.end_line) &&
		f.end_line >= f.start_line &&
		typeof f.severity === 'string' &&
		VALID_SEVERITIES.has(f.severity) &&
		isNonEmptyString(f.title) &&
		isNonEmptyString(f.description) &&
		isNonEmptyString(f.reasoning) &&
		isUnitNumber(f.confidence) &&
		isUnitNumber(f.likelihood);
	if (!basicOk) {
		return false;
	}
	if (f.criticality !== undefined && (typeof f.criticality !== 'string' || !VALID_CRITICALITIES.has(f.criticality))) {
		return false;
	}
	return true;
}

function isValidWalkthrough(walkthrough: unknown): boolean {
	if (walkthrough === undefined) {
		return true;
	}
	if (!isObject(walkthrough) || typeof walkthrough.summary !== 'string' || !Array.isArray(walkthrough.files)) {
		return false;
	}
	return walkthrough.files.every(
		wf =>
			isObject(wf) &&
			typeof wf.path === 'string' &&
			typeof wf.description === 'string' &&
			typeof wf.criticality === 'string' &&
			VALID_CRITICALITIES.has(wf.criticality),
	);
}

/**
 * Runtime validator for open `code-review-report` v1 JSON documents. Returns `undefined` when
 * malformed so untrusted or unrelated PR attachments are ignored safely.
 */
export function parseCodeReviewReport(raw: unknown): CodeReviewReport | undefined {
	if (!isObject(raw)) {
		return undefined;
	}
	const headerOk =
		typeof raw.schema_version === 'string' &&
		SCHEMA_V1_RE.test(raw.schema_version) &&
		typeof raw.verdict === 'string' &&
		VALID_VERDICTS.has(raw.verdict) &&
		isNonEmptyString(raw.summary) &&
		isNonEmptyString(raw.repository) &&
		typeof raw.scope === 'string' &&
		VALID_SCOPES.has(raw.scope) &&
		typeof raw.base_sha === 'string' &&
		SHA_RE.test(raw.base_sha) &&
		typeof raw.head_sha === 'string' &&
		SHA_RE.test(raw.head_sha) &&
		isNonEmptyString(raw.reviewed_at);
	if (!headerOk) {
		return undefined;
	}
	if (!Array.isArray(raw.axes) || raw.axes.length === 0 || raw.axes.some(axis => !isValidAxis(axis))) {
		return undefined;
	}
	if (!Array.isArray(raw.findings) || raw.findings.some(finding => !isValidFinding(finding))) {
		return undefined;
	}
	if (!isValidWalkthrough(raw.walkthrough)) {
		return undefined;
	}
	return raw as unknown as CodeReviewReport;
}

export type PatchApplyResult =
	| { ok: true; content: string; startLine: number; endLine: number }
	| { ok: false; reason: string };

const HUNK_HEADER_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

interface ParsedHunk {
	oldStart: number;
	oldCount: number;
	expectedOld: string[];
	replacement: string[];
}

function parseHunkBody(bodyLines: string[]): { ok: true; expectedOld: string[]; replacement: string[] } | { ok: false; reason: string } {
	const expectedOld: string[] = [];
	const replacement: string[] = [];
	const noNewlineMarker = String.raw`\ No newline at end of file`;
	for (const line of bodyLines) {
		if (line.startsWith(noNewlineMarker)) {
			continue;
		}
		if (line.startsWith(' ')) {
			const text = line.slice(1);
			expectedOld.push(text);
			replacement.push(text);
		} else if (line.startsWith('-')) {
			expectedOld.push(line.slice(1));
		} else if (line.startsWith('+')) {
			replacement.push(line.slice(1));
		} else {
			return { ok: false, reason: `Unexpected line in unified diff hunk: "${line}".` };
		}
	}
	return { ok: true, expectedOld, replacement };
}

function parseSingleHunk(patch: string): { ok: true; hunk: ParsedHunk } | { ok: false; reason: string } {
	const patchLines = patch.replaceAll('\r\n', '\n').split('\n');
	if (patchLines.at(-1) === '') {
		patchLines.pop();
	}

	const hunkIndices: number[] = [];
	for (const [idx, line] of patchLines.entries()) {
		if (line.startsWith('@@ ')) {
			hunkIndices.push(idx);
		}
	}
	if (hunkIndices.length !== 1) {
		return { ok: false, reason: `Expected exactly one unified diff hunk, found ${hunkIndices.length}.` };
	}

	const hunkIdx = hunkIndices[0];
	const headerMatch = HUNK_HEADER_RE.exec(patchLines[hunkIdx]);
	if (!headerMatch) {
		return { ok: false, reason: 'Malformed unified diff hunk header.' };
	}
	const oldStart = Number(headerMatch[1]);
	const oldCount = headerMatch[2] !== undefined ? Number(headerMatch[2]) : 1;

	const body = parseHunkBody(patchLines.slice(hunkIdx + 1));
	if (!body.ok) {
		return body;
	}
	if (body.expectedOld.length !== oldCount) {
		return {
			ok: false,
			reason: `Hunk old-line count (${oldCount}) does not match body (${body.expectedOld.length}).`,
		};
	}
	return { ok: true, hunk: { oldStart, oldCount, expectedOld: body.expectedOld, replacement: body.replacement } };
}

/**
 * Deterministically applies a single-hunk unified diff to `fileContent`. Rejects multi-hunk diffs,
 * malformed headers, and any context or removed line that does not match the target file verbatim.
 */
export function applySingleHunkPatch(fileContent: string, patch: string): PatchApplyResult {
	const parsed = parseSingleHunk(patch);
	if (!parsed.ok) {
		return parsed;
	}
	const { oldStart, oldCount, expectedOld, replacement } = parsed.hunk;

	const eol = fileContent.includes('\r\n') ? '\r\n' : '\n';
	const hasTrailingNewline = fileContent.endsWith('\n');
	const fileLines = fileContent.replaceAll('\r\n', '\n').split('\n');
	if (hasTrailingNewline) {
		fileLines.pop();
	}

	const zeroStart = oldCount === 0 ? oldStart : oldStart - 1;
	if (zeroStart < 0 || zeroStart + expectedOld.length > fileLines.length) {
		return { ok: false, reason: 'Hunk line range is out of bounds for target file.' };
	}

	for (const [offset, expected] of expectedOld.entries()) {
		if (fileLines[zeroStart + offset] !== expected) {
			return {
				ok: false,
				reason: `Line ${zeroStart + offset + 1} does not match expected patch context.`,
			};
		}
	}

	const updatedLines = [
		...fileLines.slice(0, zeroStart),
		...replacement,
		...fileLines.slice(zeroStart + expectedOld.length),
	];
	const joined = updatedLines.join(eol) + (hasTrailingNewline ? eol : '');
	return {
		ok: true,
		content: joined,
		startLine: oldStart,
		endLine: Math.max(oldStart, oldStart + Math.max(replacement.length, 1) - 1),
	};
}
