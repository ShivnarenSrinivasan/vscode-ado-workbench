/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { WebApi } from 'azure-devops-node-api';
import * as basem from 'azure-devops-node-api/ClientApiBases';
import * as VsoBaseInterfaces from 'azure-devops-node-api/interfaces/common/VsoBaseInterfaces';
import * as vscode from 'vscode';
import Logger from '../common/logger';
import { errorMessage } from '../common/utils';

const FAVORITE_ARTIFACT_TYPE = 'Microsoft.TeamFoundation.Build.Definition';
const FALLBACK_STATE_KEY = 'adoWorkbench.pipelines.starredFallback';

interface AdoFavorite {
	id?: string;
	artifactId?: string;
	artifactName?: string;
	artifactType?: string;
	artifactScope?: { id?: string; name?: string; type?: string };
}

interface WrappedCollection<T> {
	count: number;
	value: T[];
}

class FavoritesRestClient extends basem.ClientApiBase {
	constructor(baseUrl: string, handlers: VsoBaseInterfaces.IRequestHandler[], options?: VsoBaseInterfaces.IRequestOptions) {
		super(baseUrl, handlers, 'node-Favorites-api', options);
	}

	public async listBuildFavorites(): Promise<AdoFavorite[]> {
		const url =
			`${this.baseUrl}/_apis/favorite/favorites` +
			`?artifactType=${encodeURIComponent(FAVORITE_ARTIFACT_TYPE)}&api-version=7.1-preview.1`;
		const res = await this.rest.get<WrappedCollection<AdoFavorite>>(url, this.createRequestOptions('application/json'));
		return res.result?.value ?? [];
	}

	public async createBuildFavorite(
		definitionId: number,
		definitionName: string,
		projectId: string,
		projectName: string,
	): Promise<AdoFavorite | undefined> {
		const url = `${this.baseUrl}/_apis/favorite/favorites?api-version=7.1-preview.1`;
		const body = {
			artifactId: String(definitionId),
			artifactName: definitionName,
			artifactType: FAVORITE_ARTIFACT_TYPE,
			artifactScope: { id: projectId, name: projectName, type: 'Project' },
		};
		const res = await this.rest.create<AdoFavorite>(url, body, this.createRequestOptions('application/json'));
		return res.result ?? undefined;
	}

	public async deleteBuildFavorite(favoriteId: string, projectId: string): Promise<void> {
		const url =
			`${this.baseUrl}/_apis/favorite/favorites/${encodeURIComponent(favoriteId)}` +
			`?artifactType=${encodeURIComponent(FAVORITE_ARTIFACT_TYPE)}` +
			`&artifactScope.type=Project&artifactScope.id=${encodeURIComponent(projectId)}` +
			`&api-version=7.1-preview.1`;
		await this.rest.del(url, this.createRequestOptions('application/json'));
	}
}

export interface StarredPipelineKey {
	project: string;
	definitionId: number;
	favoriteId?: string;
}

function stripTrailingSlashes(url: string): string {
	let end = url.length;
	while (end > 0 && url[end - 1] === '/') {
		end--;
	}
	return url.slice(0, end);
}

function makeKey(orgUrl: string, project: string, definitionId: number): string {
	return `${stripTrailingSlashes(orgUrl).toLowerCase()}|${project.toLowerCase()}|${definitionId}`;
}

/**
 * Per-user starred Pipelines backed by Azure DevOps's Favorites REST API (syncing with the ADO web UI),
 * with an automatic globalState fallback if an org disables or rejects the preview Favorites endpoint.
 */
export class PipelineFavoritesStore {
	static readonly ID = 'PipelineFavorites';
	private _favoriteIds = new Map<string, string>();
	private _loadedOrg: string | undefined;

	constructor(private readonly _globalState: vscode.Memento) {}

	private getLocalSet(): Set<string> {
		return new Set(this._globalState.get<string[]>(FALLBACK_STATE_KEY, []));
	}

	private async saveLocalSet(keys: Set<string>): Promise<void> {
		await this._globalState.update(FALLBACK_STATE_KEY, [...keys]);
	}

	public async syncFromServer(webApi: WebApi, orgUrl: string): Promise<Set<string>> {
		const local = this.getLocalSet();
		try {
			const client = new FavoritesRestClient(stripTrailingSlashes(webApi.serverUrl), [webApi.authHandler], webApi.options);
			const favs = await client.listBuildFavorites();
			this._favoriteIds.clear();
			const merged = new Set<string>();
			for (const fav of favs) {
				const defId = Number(fav.artifactId);
				const projName = fav.artifactScope?.name;
				if (projName && Number.isSafeInteger(defId)) {
					const k = makeKey(orgUrl, projName, defId);
					merged.add(k);
					if (fav.id) {
						this._favoriteIds.set(k, fav.id);
					}
				}
			}
			this._loadedOrg = orgUrl;
			await this.saveLocalSet(merged);
			return merged;
		} catch (e) {
			Logger.appendLine(`ADO Favorites sync unavailable, using local starred cache: ${errorMessage(e)}`, PipelineFavoritesStore.ID);
			return local;
		}
	}

	public isStarred(orgUrl: string, project: string, definitionId: number): boolean {
		return this.getLocalSet().has(makeKey(orgUrl, project, definitionId));
	}

	private async syncServerToggle(
		webApi: WebApi,
		orgUrl: string,
		project: string,
		projectId: string,
		definitionId: number,
		definitionName: string,
		key: string,
		currentlyStarred: boolean,
	): Promise<void> {
		if (this._loadedOrg !== orgUrl) {
			await this.syncFromServer(webApi, orgUrl);
		}
		const client = new FavoritesRestClient(stripTrailingSlashes(webApi.serverUrl), [webApi.authHandler], webApi.options);
		if (currentlyStarred) {
			const favId = this._favoriteIds.get(key);
			if (favId) {
				await client.deleteBuildFavorite(favId, projectId);
				this._favoriteIds.delete(key);
			}
			return;
		}
		const created = await client.createBuildFavorite(definitionId, definitionName, projectId, project);
		if (created?.id) {
			this._favoriteIds.set(key, created.id);
		}
	}

	public async toggleStar(
		webApi: WebApi | undefined,
		orgUrl: string,
		project: string,
		projectId: string | undefined,
		definitionId: number,
		definitionName: string,
	): Promise<boolean> {
		const key = makeKey(orgUrl, project, definitionId);
		const local = this.getLocalSet();
		const currentlyStarred = local.has(key);

		if (webApi && projectId) {
			try {
				await this.syncServerToggle(webApi, orgUrl, project, projectId, definitionId, definitionName, key, currentlyStarred);
			} catch (e) {
				Logger.appendLine(`ADO Favorites write failed, saving locally: ${errorMessage(e)}`, PipelineFavoritesStore.ID);
			}
		}

		if (currentlyStarred) {
			local.delete(key);
		} else {
			local.add(key);
		}
		await this.saveLocalSet(local);
		return !currentlyStarred;
	}
}
