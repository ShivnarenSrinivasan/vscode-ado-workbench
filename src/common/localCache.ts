/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';

const STORAGE_KEY = 'adoWorkbench.localCache.v1';
const MAX_ENTRIES = 150;

export interface CacheEntry<T> {
	data: T;
	cachedAt: number;
}

export interface CacheFetchResult<T> {
	data: T;
	cachedAt: number;
	fromCache: boolean;
	offline: boolean;
}

/**
 * Persistent cache backed by VS Code's Memento (workspaceState) with in-memory mirroring.
 * - Normal reads are cache-first so previously loaded data remains browsable offline and across reloads.
 * - Explicit refreshes pass `forceRefresh: true`: fresh network data overwrites the cache, while a
 *   failed/offline refresh preserves and returns the last cached snapshot with `offline: true`.
 */
export class LocalCache {
	private _entries = new Map<string, CacheEntry<unknown>>();
	private _loaded = false;

	constructor(private readonly _memento: vscode.Memento) {}

	private ensureLoaded(): void {
		if (this._loaded) {
			return;
		}
		this._loaded = true;
		const stored = this._memento.get<Record<string, CacheEntry<unknown>>>(STORAGE_KEY);
		if (!stored || typeof stored !== 'object') {
			return;
		}
		for (const [key, entry] of Object.entries(stored)) {
			if (entry && typeof entry.cachedAt === 'number' && 'data' in entry) {
				this._entries.set(key, entry);
			}
		}
	}

	private async persist(): Promise<void> {
		while (this._entries.size > MAX_ENTRIES) {
			const oldestKey = this._entries.keys().next().value;
			if (!oldestKey) {
				break;
			}
			this._entries.delete(oldestKey);
		}
		await this._memento.update(STORAGE_KEY, Object.fromEntries(this._entries));
	}

	public get<T>(key: string): CacheEntry<T> | undefined {
		this.ensureLoaded();
		const entry = this._entries.get(key) as CacheEntry<T> | undefined;
		if (!entry) {
			return undefined;
		}
		// Refresh LRU position on read.
		this._entries.delete(key);
		this._entries.set(key, entry);
		return entry;
	}

	public hasPrefix(prefix: string): boolean {
		this.ensureLoaded();
		for (const key of this._entries.keys()) {
			if (key.startsWith(prefix)) {
				return true;
			}
		}
		return false;
	}

	public async set<T>(key: string, data: T): Promise<CacheEntry<T>> {
		this.ensureLoaded();
		const entry: CacheEntry<T> = { data, cachedAt: Date.now() };
		this._entries.delete(key);
		this._entries.set(key, entry);
		await this.persist();
		return entry;
	}

	public async invalidate(key: string): Promise<void> {
		this.ensureLoaded();
		if (this._entries.delete(key)) {
			await this.persist();
		}
	}

	public async invalidatePrefix(prefix: string): Promise<void> {
		this.ensureLoaded();
		let removed = false;
		for (const key of this._entries.keys()) {
			if (!key.startsWith(prefix)) {
				continue;
			}
			this._entries.delete(key);
			removed = true;
		}
		if (removed) {
			await this.persist();
		}
	}

	public async clear(): Promise<void> {
		this.ensureLoaded();
		if (this._entries.size === 0) {
			return;
		}
		this._entries.clear();
		await this._memento.update(STORAGE_KEY, undefined);
	}

	public async getOrFetch<T>(
		key: string,
		fetcher: () => Promise<T | undefined>,
		options?: { forceRefresh?: boolean },
	): Promise<CacheFetchResult<T> | undefined> {
		const existing = this.get<T>(key);
		if (existing && !options?.forceRefresh) {
			return {
				data: existing.data,
				cachedAt: existing.cachedAt,
				fromCache: true,
				offline: false,
			};
		}

		try {
			const fresh = await fetcher();
			if (fresh !== undefined) {
				const saved = await this.set(key, fresh);
				return {
					data: saved.data,
					cachedAt: saved.cachedAt,
					fromCache: false,
					offline: false,
				};
			}
		} catch {
			// Fall through to cached snapshot when offline or unreachable.
		}

		if (existing) {
			return {
				data: existing.data,
				cachedAt: existing.cachedAt,
				fromCache: true,
				offline: true,
			};
		}
		return undefined;
	}
}
