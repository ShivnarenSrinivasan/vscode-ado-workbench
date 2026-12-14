/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { strict as assert } from 'assert';
import { PullRequestStatus } from 'azure-devops-node-api/interfaces/GitInterfaces';
import {
	classifyWorkItemState,
	getPrStatusMeta,
	resolvePrAvatarBadge,
	sortRelatedPullRequests,
} from '../../common/statusMeta';

describe('statusMeta', () => {
	it('maps Azure DevOps PR statuses and flags abandoned PRs', () => {
		const active = getPrStatusMeta(PullRequestStatus.Active);
		assert.equal(active.tone, 'active');
		assert.equal(active.label, 'Active');
		assert.equal(active.isAbandoned, false);

		const completed = getPrStatusMeta(PullRequestStatus.Completed);
		assert.equal(completed.tone, 'completed');
		assert.equal(completed.label, 'Completed');
		assert.equal(completed.isAbandoned, false);

		const abandoned = getPrStatusMeta(PullRequestStatus.Abandoned);
		assert.equal(abandoned.tone, 'abandoned');
		assert.equal(abandoned.label, 'Abandoned');
		assert.equal(abandoned.isAbandoned, true);

		const unknown = getPrStatusMeta();
		assert.equal(unknown.tone, 'unknown');
		assert.equal(unknown.isAbandoned, false);
	});

	it('sorts related PRs Active -> Completed -> Abandoned while preserving relative order', () => {
		const input = [
			{ id: 1001, status: PullRequestStatus.Abandoned },
			{ id: 1002, status: PullRequestStatus.Completed },
			{ id: 1003, status: PullRequestStatus.Active },
			{ id: 1004, status: PullRequestStatus.Abandoned },
			{ id: 1005, status: PullRequestStatus.Active },
		];
		const sorted = sortRelatedPullRequests(input);
		assert.deepEqual(
			sorted.map(p => p.id),
			[1003, 1005, 1002, 1001, 1004],
		);
	});

	it('classifies standard Azure Boards work-item states into tones', () => {
		assert.equal(classifyWorkItemState('In Progress'), 'inProgress');
		assert.equal(classifyWorkItemState('Active'), 'inProgress');
		assert.equal(classifyWorkItemState('Resolved'), 'inProgress');
		assert.equal(classifyWorkItemState('Done'), 'done');
		assert.equal(classifyWorkItemState('Closed'), 'done');
		assert.equal(classifyWorkItemState('Blocked'), 'blocked');
		assert.equal(classifyWorkItemState('Removed'), 'removed');
		assert.equal(classifyWorkItemState('New'), 'new');
		assert.equal(classifyWorkItemState(), 'new');
	});

	it('resolves avatar badge from draft status and the signed-in user vote', () => {
		// Draft always takes precedence over vote.
		assert.equal(resolvePrAvatarBadge(true, 10), 'draft');
		assert.equal(resolvePrAvatarBadge(true, -10), 'draft');
		assert.equal(resolvePrAvatarBadge(true, 0), 'draft');

		assert.equal(resolvePrAvatarBadge(false, 10), 'approved');
		assert.equal(resolvePrAvatarBadge(false, 5), 'approvedWithSuggestions');
		assert.equal(resolvePrAvatarBadge(false, -5), 'waiting');
		assert.equal(resolvePrAvatarBadge(false, -10), 'rejected');
		assert.equal(resolvePrAvatarBadge(false, 0), 'none');
		assert.equal(resolvePrAvatarBadge(false), 'none');
	});
});
