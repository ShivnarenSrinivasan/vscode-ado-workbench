/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { strict as assert } from 'assert';
import { TimelineRecord } from 'azure-devops-node-api/interfaces/BuildInterfaces';
import { parsePrArtifactUrl } from '../boards/boardsService';
import { formatBranchNameFromPattern, slugifyWorkItemTitle } from '../boards/startWorking';
import { buildTimelineHierarchy, stripAnsi } from '../pipelines/pipelinesService';
import { parseYamlHeaderMetadata } from '../pipelines/yamlMetadata';

describe('Boards & Pipelines core helpers', function () {
	it('parses ADO pull request ArtifactLink URLs', function () {
		const parsed = parsePrArtifactUrl('vstfs:///Git/PullRequestId/proj-guid%2Frepo-guid%2F2042');
		assert.deepEqual(parsed, { projectId: 'proj-guid', repoId: 'repo-guid', prId: 2042 });
		assert.equal(parsePrArtifactUrl('vstfs:///Git/Commit/proj%2Frepo%2Fabc'), undefined);
		assert.equal(parsePrArtifactUrl(undefined), undefined);
	});

	it('formats branch names from pattern tokens and slugifies titles cleanly', function () {
		assert.equal(slugifyWorkItemTitle('Fix OAuth / Token Refresh (v2)!'), 'fix-oauth-token-refresh-v2');
		const branch = formatBranchNameFromPattern('{type}/{id}-{slug}', {
			id: 1001,
			title: 'Add multi-project Boards view',
			workItemType: 'User Story',
		});
		assert.equal(branch, 'user-story/1001-add-multi-project-boards-view');
	});

	it('extracts leading YAML comment metadata and ignores comments after YAML starts', function () {
		const yaml = [
			'# description: Builds and tests the api-service container',
			'# owner: Platform Team',
			'',
			'trigger:',
			'  - main',
			'# description: Should be ignored',
		].join('\n');
		assert.deepEqual(parseYamlHeaderMetadata(yaml), {
			description: 'Builds and tests the api-service container',
			owner: 'Platform Team',
		});
	});

	it('strips ANSI escape codes from pipeline step logs', function () {
		const raw = '\u{1B}[32mPASS\u{1B}[0m test suite completed in \u{1B}[1;33m1.2s\u{1B}[0m';
		assert.equal(stripAnsi(raw), 'PASS test suite completed in 1.2s');
	});

	it('builds an ordered Stage -> Job -> Step timeline hierarchy', function () {
		const records: TimelineRecord[] = [
			{ id: 'step-2', parentId: 'job-1', name: 'Test', type: 'Task', order: 2 },
			{ id: 'job-1', parentId: 'stage-1', name: 'Build Job', type: 'Job', order: 1 },
			{ id: 'step-1', parentId: 'job-1', name: 'Compile', type: 'Task', order: 1 },
			{ id: 'stage-1', name: 'CI', type: 'Stage', order: 1 },
		];
		const tree = buildTimelineHierarchy(records);
		assert.equal(tree.length, 1);
		assert.equal(tree[0].name, 'CI');
		const [firstJob] = tree[0].children;
		assert.equal(firstJob.name, 'Build Job');
		assert.deepEqual(
			firstJob.children.map(s => s.name),
			['Compile', 'Test'],
		);
	});
});
