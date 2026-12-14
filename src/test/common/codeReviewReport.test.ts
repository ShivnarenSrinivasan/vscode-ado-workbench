/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { strict as assert } from 'assert';
import {
	applySingleHunkPatch,
	extractReviewAttachmentNamesFromContent,
	isLowSignalSuggestion,
	isReviewAttachmentFileName,
	parseCodeReviewReport,
	sortFilesByCriticality,
} from '../../common/codeReviewReport';

function sampleReport() {
	return {
		schema_version: '1.0.0',
		verdict: 'blockers',
		summary: 'One token-storage blocker and one tenant-isolation warning found.',
		repository: 'api-service',
		branch: 'feat/token-revocation-2041',
		scope: 'full-diff',
		base_sha: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
		head_sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
		reviewed_at: '2026-12-13T20:00:00Z',
		round: 2,
		axes: [
			{
				name: 'Standards',
				verdict: 'blockers',
				counts: { blockers: 1, warnings: 1, suggestions: 1, files: 2 },
			},
			{
				name: 'Spec',
				verdict: 'clean',
				counts: { blockers: 0, warnings: 0, suggestions: 0, files: 0 },
			},
		],
		findings: [
			{
				id: 'token-storage-boundary',
				axis: 'Standards',
				path: 'src/auth/tokenStore.ts',
				start_line: 31,
				end_line: 31,
				severity: 'blocker',
				title: 'Persistent access token',
				description: 'Writes bearer token to localStorage.',
				reasoning: 'Violates memory-only token rule.',
				confidence: 0.96,
				likelihood: 0.9,
				criticality: 'critical',
			},
		],
		walkthrough: {
			summary: 'Adds token revocation endpoint and storage helpers.',
			files: [
				{ path: 'docs/tokens.md', description: 'API docs.', criticality: 'low' as const },
				{ path: 'src/auth/tokenStore.ts', description: 'Token store.', criticality: 'critical' as const },
				{ path: 'src/middleware/guard.ts', description: 'Route guard.', criticality: 'high' as const },
			],
		},
	};
}

describe('codeReviewReport', () => {
	it('parses a valid v1 report and rejects malformed payloads', () => {
		const parsed = parseCodeReviewReport(sampleReport());
		assert.ok(parsed);
		assert.equal(parsed.repository, 'api-service');
		assert.equal(parsed.findings.length, 1);

		assert.equal(parseCodeReviewReport(null), undefined);
		assert.equal(parseCodeReviewReport({ ...sampleReport(), schema_version: '2.0.0' }), undefined);
		assert.equal(
			parseCodeReviewReport({
				...sampleReport(),
				findings: [{ ...sampleReport().findings[0], end_line: 10, start_line: 20 }],
			}),
			undefined,
		);
	});

	it('detects review attachment filenames and extracts links from thread markdown', () => {
		assert.equal(isReviewAttachmentFileName('code-review-20261213-a8f3c1d.json'), true);
		assert.equal(isReviewAttachmentFileName('code-review-20261213-a8f3c1d.json.txt'), true);
		assert.equal(isReviewAttachmentFileName('screenshot.png'), false);

		const md =
			'See [Structured report (JSON)](https://dev.azure.com/your-org/proj/_apis/git/repositories/api-service/pullRequests/2041/attachments/code-review-20261213-a8f3c1d.json.txt) for details.';
		assert.deepEqual(extractReviewAttachmentNamesFromContent(md), ['code-review-20261213-a8f3c1d.json.txt']);
	});

	it('folds only low-signal suggestions and sorts files by criticality', () => {
		assert.equal(isLowSignalSuggestion({ severity: 'suggestion', confidence: 0.4, likelihood: 0.4 }), true);
		assert.equal(isLowSignalSuggestion({ severity: 'suggestion', confidence: 0.8, likelihood: 0.6 }), false);
		assert.equal(isLowSignalSuggestion({ severity: 'blocker', confidence: 0.1, likelihood: 0.1 }), false);

		const sorted = sortFilesByCriticality(sampleReport().walkthrough.files);
		assert.deepEqual(
			sorted.map(f => f.path),
			['src/auth/tokenStore.ts', 'src/middleware/guard.ts', 'docs/tokens.md'],
		);
	});

	it('applies a valid single-hunk patch and rejects mismatches or multi-hunk diffs', () => {
		const original = [
			'export function persistToken(token: string): void {',
			"\tlocalStorage.setItem('auth.accessToken', token);",
			'}',
			'',
		].join('\n');
		const patch = [
			'@@ -1,3 +1,3 @@',
			' export function persistToken(token: string): void {',
			"-\tlocalStorage.setItem('auth.accessToken', token);",
			"+\tmemoryTokenCache.set('auth.accessToken', token);",
			' }',
		].join('\n');

		const res = applySingleHunkPatch(original, patch);
		assert.equal(res.ok, true);
		if (res.ok) {
			assert.ok(res.content.includes("memoryTokenCache.set('auth.accessToken', token);"));
			assert.ok(!res.content.includes('localStorage'));
		}

		const mismatch = applySingleHunkPatch(original.replace('localStorage', 'sessionStorage'), patch);
		assert.equal(mismatch.ok, false);

		const multiHunk = `${patch}\n@@ -1,1 +1,1 @@\n-a\n+b`;
		assert.equal(applySingleHunkPatch(original, multiHunk).ok, false);
	});
});
