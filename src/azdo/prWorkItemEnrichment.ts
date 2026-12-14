/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { PullRequestModel } from './pullRequestModel';
import Logger from '../common/logger';
import { LinkedWorkItemSummary } from '../common/prQuery';
import { formatError, mapWithConcurrency } from '../common/utils';

const ID = 'PrWorkItemEnrichment';
const CACHE_TTL_MS = 5 * 60 * 1000;
const WORK_ITEM_BATCH_SIZE = 200;
const REF_FETCH_CONCURRENCY = 5;
const WORK_ITEM_FIELDS = [
	'System.Id',
	'System.WorkItemType',
	'System.Title',
	'Microsoft.VSTS.Common.Priority',
	'System.Tags',
];

interface CacheEntry {
	expiresAt: number;
	items: LinkedWorkItemSummary[];
}

const prWorkItemCache = new Map<string, CacheEntry>();

export function clearPrWorkItemEnrichmentCache(): void {
	prWorkItemCache.clear();
}

export function getCachedPrWorkItems(prUrl: string): LinkedWorkItemSummary[] | undefined {
	const entry = prWorkItemCache.get(prUrl);
	if (!entry) {
		return undefined;
	}
	if (Date.now() > entry.expiresAt) {
		prWorkItemCache.delete(prUrl);
		return undefined;
	}
	return entry.items;
}

export function parseWorkItemTags(rawTags: unknown): string[] {
	if (typeof rawTags !== 'string' || !rawTags.trim()) {
		return [];
	}
	return rawTags
		.split(';')
		.map(t => t.trim())
		.filter(Boolean);
}

async function fetchRefsForPr(
	pr: PullRequestModel,
	prToIds: Map<string, number[]>,
	idsByOrg: Map<string, { pr: PullRequestModel; ids: Set<number> }>,
): Promise<void> {
	try {
		const azdoRepo = await pr.azdoRepository.ensure();
		const repoId = await azdoRepo.getRepositoryId();
		const git = await azdoRepo.azdo?.connection.getGitApi();
		if (!repoId || !git) {
			prToIds.set(pr.url, []);
			return;
		}
		const refs = (await git.getPullRequestWorkItemRefs(repoId, pr.getPullRequestId())) ?? [];
		const ids = refs
			.map(ref => Number(ref.id))
			.filter(id => Number.isSafeInteger(id) && id > 0);
		prToIds.set(pr.url, ids);
		if (ids.length > 0) {
			const orgKey = azdoRepo.azdo?.orgUrl ?? 'default';
			const bucket = idsByOrg.get(orgKey) ?? { pr, ids: new Set<number>() };
			ids.forEach(id => bucket.ids.add(id));
			idsByOrg.set(orgKey, bucket);
		}
	} catch (e) {
		Logger.debug(`Failed to fetch work-item refs for PR #${pr.getPullRequestId()}: ${formatError(e)}`, ID);
		prToIds.set(pr.url, []);
	}
}

function toWorkItemSummary(wi: { id?: number; fields?: Record<string, unknown> }): LinkedWorkItemSummary | undefined {
	if (!wi.id || !wi.fields) {
		return undefined;
	}
	const rawPriority = wi.fields['Microsoft.VSTS.Common.Priority'];
	return {
		id: wi.id,
		type: typeof wi.fields['System.WorkItemType'] === 'string' ? wi.fields['System.WorkItemType'] : 'Work Item',
		title: typeof wi.fields['System.Title'] === 'string' ? wi.fields['System.Title'] : '',
		priority: typeof rawPriority === 'number' ? rawPriority : undefined,
		tags: parseWorkItemTags(wi.fields['System.Tags']),
	};
}

async function fetchWorkItemsForOrg(
	pr: PullRequestModel,
	ids: Set<number>,
	workItemsById: Map<number, LinkedWorkItemSummary>,
): Promise<void> {
	try {
		const azdoRepo = await pr.azdoRepository.ensure();
		const wit = await azdoRepo.azdo?.connection.getWorkItemTrackingApi();
		if (!wit) {
			return;
		}
		const allIds = [...ids];
		for (let offset = 0; offset < allIds.length; offset += WORK_ITEM_BATCH_SIZE) {
			const chunk = allIds.slice(offset, offset + WORK_ITEM_BATCH_SIZE);
			const fetched = (await wit.getWorkItemsBatch({ ids: chunk, fields: WORK_ITEM_FIELDS })) ?? [];
			for (const wi of fetched) {
				const summary = toWorkItemSummary(wi);
				if (summary) {
					workItemsById.set(summary.id, summary);
				}
			}
		}
	} catch (e) {
		Logger.debug(`Failed to batch-fetch work items: ${formatError(e)}`, ID);
	}
}

/**
 * Lazily enriches a list of PRs with their linked Azure Boards work items (type, title, priority,
 * tags) using concurrency-capped ref lookups + 200-ID batched work-item fetches and a 5-minute TTL
 * cache. Call only when a work-item filter, priority sort, or user toggle requests it.
 */
export async function enrichPullRequestsWithWorkItems(
	prs: PullRequestModel[],
): Promise<Map<string, LinkedWorkItemSummary[]>> {
	const result = new Map<string, LinkedWorkItemSummary[]>();
	const uncached: PullRequestModel[] = [];

	for (const pr of prs) {
		const cached = getCachedPrWorkItems(pr.url);
		if (cached === undefined) {
			uncached.push(pr);
		} else {
			result.set(pr.url, cached);
		}
	}

	if (uncached.length === 0) {
		return result;
	}

	const prToIds = new Map<string, number[]>();
	const idsByOrg = new Map<string, { pr: PullRequestModel; ids: Set<number> }>();
	await mapWithConcurrency(uncached, REF_FETCH_CONCURRENCY, pr => fetchRefsForPr(pr, prToIds, idsByOrg));

	const workItemsById = new Map<number, LinkedWorkItemSummary>();
	for (const { pr, ids } of idsByOrg.values()) {
		await fetchWorkItemsForOrg(pr, ids, workItemsById);
	}

	const expiresAt = Date.now() + CACHE_TTL_MS;
	for (const pr of uncached) {
		const ids = prToIds.get(pr.url) ?? [];
		const summaries = ids
			.map(id => workItemsById.get(id))
			.filter((w): w is LinkedWorkItemSummary => w !== undefined);
		prWorkItemCache.set(pr.url, { expiresAt, items: summaries });
		result.set(pr.url, summaries);
	}

	return result;
}
