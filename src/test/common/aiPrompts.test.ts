/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { strict as assert } from 'assert';
import { DEFAULT_FIX_PROMPT, DEFAULT_REVIEW_PROMPT, renderAiPrompt } from '../../lm/aiPrompts';

describe('aiPrompts', () => {
	const sampleContext = {
		prId: 2041,
		title: 'Add token revocation {v2}',
		repository: 'api-service',
		sourceBranch: 'feat/token-revocation-2041',
		targetBranch: 'main',
		url: 'https://dev.azure.com/your-organization/your-project/_git/api-service/pullrequest/2041',
	};

	it('substitutes all placeholders in a single pass without re-expanding values', () => {
		const out = renderAiPrompt(
			'PR !{prId} "{title}" in {repository} ({sourceBranch} -> {targetBranch}) {url}',
			sampleContext,
		);
		assert.equal(
			out,
			'PR !2041 "Add token revocation {v2}" in api-service (feat/token-revocation-2041 -> main) https://dev.azure.com/your-organization/your-project/_git/api-service/pullrequest/2041',
		);
	});

	it('renders default review and fix prompts with tool references and zero unexpanded tokens', () => {
		const review = renderAiPrompt(DEFAULT_REVIEW_PROMPT, sampleContext);
		assert.ok(review.includes('!2041'));
		assert.ok(review.includes('#ado_get_pull_request'));
		assert.ok(review.includes('#ado_attach_review_report'));
		assert.ok(!review.includes('{prId}'));

		const fix = renderAiPrompt(DEFAULT_FIX_PROMPT, sampleContext);
		assert.ok(fix.includes('!2041'));
		assert.ok(fix.includes('#ado_get_pr_threads'));
		assert.ok(fix.includes('#ado_resolve_pr_thread'));
		assert.ok(!fix.includes('{sourceBranch}'));
	});
});
