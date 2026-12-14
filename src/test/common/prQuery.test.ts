import { strict as assert } from 'assert';
import { extractInitials, generateInitialsAvatarDataUri } from '../../azdo/avatarCache';
import { parseWorkItemTags } from '../../azdo/prWorkItemEnrichment';
import {
	getPrStatusBucket,
	groupPrCandidates,
	matchesPrQuery,
	PrQueryCandidate,
	queryNeedsWorkItems,
	sortPrCandidates,
} from '../../common/prQuery';
import { resolveRepoDisplay } from '../../common/repoDisplay';

function makeCandidate(overrides: Partial<PrQueryCandidate> = {}): PrQueryCandidate {
	return {
		repoLabel: 'docs-site',
		number: 100,
		title: 'Fix docs',
		authorName: 'Jane Doe',
		authorLogin: 'jane@example.com',
		sourceBranch: 'fix/docs',
		targetBranch: 'develop',
		isDraft: false,
		tags: ['docs'],
		reviewerNames: ['Bob Smith'],
		votes: [0],
		createdAtMs: 1000,
		activityAtMs: 2000,
		...overrides,
	};
}

describe('prQuery shared filter, sort, and group engine', function () {
	it('matches PR filters across search, repo, author, tags, vote, draft, branch, and work items', function () {
		const pr = makeCandidate({
			number: 1042,
			title: 'Harden batch ingestion pipeline',
			repoLabel: 'worker-service',
			authorName: 'Alice',
			tags: ['reliability', 'backend'],
			votes: [10],
			workItems: [{ id: 2048, type: 'Bug', title: 'Timeout', priority: 1, tags: ['sev1', 'ingestion'] }],
		});

		assert.strictEqual(matchesPrQuery(pr, { search: 'ingestion' }), true);
		assert.strictEqual(matchesPrQuery(pr, { search: '#1042' }), true);
		assert.strictEqual(matchesPrQuery(pr, { repos: ['worker-service'], authors: ['alice'] }), true);
		assert.strictEqual(matchesPrQuery(pr, { tags: ['backend'], vote: 'approved', isDraft: false }), true);
		assert.strictEqual(matchesPrQuery(pr, { workItemTypes: ['Bug'], workItemPriorities: [1], workItemTags: ['sev1'] }), true);
		assert.strictEqual(matchesPrQuery(pr, { workItemPriorities: [2] }), false);
		assert.strictEqual(matchesPrQuery(pr, { vote: 'rejected' }), false);
		assert.strictEqual(matchesPrQuery(pr, { isDraft: true }), false);
	});

	it('detects when a query requires lazy work-item enrichment', function () {
		assert.strictEqual(queryNeedsWorkItems({ repos: ['docs-site'], tags: ['ux'] }), false);
		assert.strictEqual(queryNeedsWorkItems({ workItemTypes: ['Bug'] }), true);
		assert.strictEqual(queryNeedsWorkItems({ workItemPriorities: [1] }), true);
		assert.strictEqual(queryNeedsWorkItems({ workItemTags: ['hotfix'] }), true);
		assert.strictEqual(queryNeedsWorkItems({ sortBy: 'priority' }), true);
	});

	it('sorts by priority (P1 first in desc) and by activity/title', function () {
		const p3 = makeCandidate({ number: 1, title: 'Beta', workItems: [{ id: 1, type: 'Task', title: 't', priority: 3, tags: [] }] });
		const p1 = makeCandidate({ number: 2, title: 'Alpha', workItems: [{ id: 2, type: 'Bug', title: 'b', priority: 1, tags: [] }] });
		const unlinked = makeCandidate({ number: 3, title: 'Gamma', workItems: [] });

		const byPriorityDesc = sortPrCandidates([p3, unlinked, p1], c => c, 'priority', 'desc');
		assert.deepStrictEqual(
			byPriorityDesc.map(c => c.number),
			[2, 1, 3],
		);

		const byTitleAsc = sortPrCandidates([p3, unlinked, p1], c => c, 'title', 'asc');
		assert.deepStrictEqual(
			byTitleAsc.map(c => c.title),
			['Alpha', 'Beta', 'Gamma'],
		);
	});

	it('groups PRs by repo, author, and status bucket order', function () {
		const approved = makeCandidate({ number: 1, repoLabel: 'web-app', authorName: 'Bob', votes: [10] });
		const conflict = makeCandidate({ number: 2, repoLabel: 'api-service', authorName: 'Alice', blocker: 'conflicts' });
		const draft = makeCandidate({ number: 3, repoLabel: 'api-service', authorName: 'Alice', isDraft: true });

		assert.strictEqual(getPrStatusBucket(conflict), 'Conflicts / Blocked');
		assert.strictEqual(getPrStatusBucket(draft), 'Draft');
		assert.strictEqual(getPrStatusBucket(approved), 'Approved');

		const byStatus = groupPrCandidates([approved, draft, conflict], c => c, 'status');
		assert.deepStrictEqual(
			byStatus.map(g => g.label),
			['Conflicts / Blocked', 'Draft', 'Approved'],
		);

		const byRepo = groupPrCandidates([approved, draft, conflict], c => c, 'repo');
		assert.deepStrictEqual(
			byRepo.map(g => [g.label, g.items.length]),
			[
				['api-service', 2],
				['web-app', 1],
			],
		);
	});

	it('parses semicolon-delimited ADO work item tags', function () {
		assert.deepStrictEqual(parseWorkItemTags('sev1; backend ; ; ingestion'), ['sev1', 'backend', 'ingestion']);
		assert.deepStrictEqual(parseWorkItemTags(undefined), []);
	});

	it('supports multi-select vote filters, repo display overrides, and initials SVG avatars', function () {
		const waiting = makeCandidate({ votes: [-5] });
		const approved = makeCandidate({ votes: [10] });
		assert.strictEqual(matchesPrQuery(waiting, { votes: ['waiting', 'rejected'] }), true);
		assert.strictEqual(matchesPrQuery(approved, { votes: ['waiting', 'rejected'] }), false);

		const display = resolveRepoDisplay('api-service', {
			'API-SERVICE': { label: 'API', icon: 'server', color: '#3b82f6' },
		});
		assert.deepStrictEqual(display, { key: 'api-service', label: 'API', icon: 'server', color: '#3b82f6' });

		assert.strictEqual(extractInitials('Alex Morgan Rivera'), 'AR');
		assert.strictEqual(extractInitials('jane.doe@example.com'), 'JD');
		const dataUri = generateInitialsAvatarDataUri('Jane Doe');
		assert.ok(dataUri.startsWith('data:image/svg+xml;base64,'));
	});
});
