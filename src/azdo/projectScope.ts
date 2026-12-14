/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { TeamProjectReference, WebApiTeam } from 'azure-devops-node-api/interfaces/CoreInterfaces';
import * as vscode from 'vscode';
import { CredentialStore } from './credentials';
import { parseAzdoRemoteUrl } from './remoteUrlParser';
import { IGit } from '../api/api';
import Logger from '../common/logger';
import { parseRepositoryRemotes } from '../common/remote';
import { errorMessage } from '../common/utils';
import { SETTINGS_NAMESPACE } from '../constants';

export interface ProjectTeamEntry {
	project: string;
	team?: string;
}

const BOARDS_SCOPE_KEY = 'adoWorkbench.boards.scopeOverride';
const PIPELINES_SCOPE_KEY = 'adoWorkbench.pipelines.scopeOverride';

export class ProjectScopeService implements vscode.Disposable {
	static readonly ID = 'ProjectScope';
	private _onDidChangeBoardsScope = new vscode.EventEmitter<void>();
	public readonly onDidChangeBoardsScope = this._onDidChangeBoardsScope.event;

	private _onDidChangePipelinesScope = new vscode.EventEmitter<void>();
	public readonly onDidChangePipelinesScope = this._onDidChangePipelinesScope.event;

	private _projectsCache: TeamProjectReference[] | undefined;
	private _teamsCache = new Map<string, WebApiTeam[]>();
	private _disposables: vscode.Disposable[] = [];

	constructor(
		private readonly _credentialStore: CredentialStore,
		private readonly _gitApi: IGit,
		private readonly _workspaceState: vscode.Memento,
	) {
		this._disposables.push(
			this._onDidChangeBoardsScope,
			this._onDidChangePipelinesScope,
			this._credentialStore.onDidChangeCredentials(() => {
				this._projectsCache = undefined;
				this._teamsCache.clear();
				this._onDidChangeBoardsScope.fire();
				this._onDidChangePipelinesScope.fire();
			}),
			vscode.workspace.onDidChangeConfiguration(e => {
				if (e.affectsConfiguration(`${SETTINGS_NAMESPACE}.boards.projects`) || e.affectsConfiguration(`${SETTINGS_NAMESPACE}.projectName`)) {
					this._onDidChangeBoardsScope.fire();
				}
				if (e.affectsConfiguration(`${SETTINGS_NAMESPACE}.projectName`)) {
					this._onDidChangePipelinesScope.fire();
				}
			}),
		);
	}

	/** Unique ADO project names inferred from open Git remotes, falling back to adoWorkbench.projectName. */
	public getWorkspaceProjects(): string[] {
		const seen = new Map<string, string>();
		for (const repo of this._gitApi.repositories) {
			for (const remote of parseRepositoryRemotes(repo)) {
				const parsed = parseAzdoRemoteUrl(remote.url);
				if (parsed?.projectName) {
					const key = parsed.projectName.toLowerCase();
					if (!seen.has(key)) {
						seen.set(key, parsed.projectName);
					}
				}
			}
		}
		if (seen.size > 0) {
			return [...seen.values()];
		}
		const configured = vscode.workspace.getConfiguration(SETTINGS_NAMESPACE).get<string>('projectName')?.trim();
		return configured ? [configured] : [];
	}

	/** Open workspace ADO repo identifiers (project + repoName + local rootUri) for Pipelines matching. */
	public getWorkspaceRepos(): { project: string; repoName: string; rootUri: vscode.Uri }[] {
		const results: { project: string; repoName: string; rootUri: vscode.Uri }[] = [];
		const seen = new Set<string>();
		for (const repo of this._gitApi.repositories) {
			const parsed = this.findFirstAzdoRemote(repo);
			if (!parsed) {
				continue;
			}
			const key = `${parsed.projectName.toLowerCase()}/${parsed.repositoryName.toLowerCase()}`;
			if (!seen.has(key)) {
				seen.add(key);
				results.push({
					project: parsed.projectName,
					repoName: parsed.repositoryName,
					rootUri: repo.rootUri,
				});
			}
		}
		return results;
	}

	private findFirstAzdoRemote(repo: IGit['repositories'][number]): { projectName: string; repositoryName: string } | undefined {
		for (const remote of parseRepositoryRemotes(repo)) {
			const parsed = parseAzdoRemoteUrl(remote.url);
			if (parsed?.projectName && parsed.repositoryName) {
				return { projectName: parsed.projectName, repositoryName: parsed.repositoryName };
			}
		}
		return undefined;
	}

	/** Active Boards scope: workspaceState override → adoWorkbench.boards.projects → workspace-inferred projects. */
	public getBoardsScope(): ProjectTeamEntry[] {
		const override = this._workspaceState.get<ProjectTeamEntry[]>(BOARDS_SCOPE_KEY);
		if (override && override.length > 0) {
			return override;
		}
		const configured = vscode.workspace
			.getConfiguration(SETTINGS_NAMESPACE)
			.get<ProjectTeamEntry[]>('boards.projects');
		if (Array.isArray(configured) && configured.length > 0) {
			return configured.filter(e => typeof e?.project === 'string' && e.project.trim().length > 0);
		}
		return this.getWorkspaceProjects().map(project => ({ project }));
	}

	public async setBoardsScopeOverride(entries: ProjectTeamEntry[] | undefined): Promise<void> {
		await this._workspaceState.update(BOARDS_SCOPE_KEY, entries && entries.length > 0 ? entries : undefined);
		this._onDidChangeBoardsScope.fire();
	}

	/** Active Pipelines project names: workspaceState override → workspace-inferred projects. */
	public getPipelinesProjects(): string[] {
		const override = this._workspaceState.get<string[]>(PIPELINES_SCOPE_KEY);
		if (override && override.length > 0) {
			return override;
		}
		return this.getWorkspaceProjects();
	}

	public async setPipelinesProjectsOverride(projects: string[] | undefined): Promise<void> {
		await this._workspaceState.update(PIPELINES_SCOPE_KEY, projects && projects.length > 0 ? projects : undefined);
		this._onDidChangePipelinesScope.fire();
	}

	public async listOrgProjects(): Promise<TeamProjectReference[]> {
		if (this._projectsCache) {
			return this._projectsCache;
		}
		try {
			const hub = await this._credentialStore.getAuthenticatedHub();
			const coreApi = await hub?.getCoreApi();
			const projects = (await coreApi?.getProjects(undefined, 200)) ?? [];
			this._projectsCache = projects
				.filter(p => !!p.name)
				.toSorted((a, b) => (a.name ?? '').localeCompare(b.name ?? ''));
			return this._projectsCache;
		} catch (e) {
			Logger.appendLine(`Failed to list org projects: ${errorMessage(e)}`, ProjectScopeService.ID);
			return [];
		}
	}

	public async listProjectTeams(project: string): Promise<WebApiTeam[]> {
		const key = project.toLowerCase();
		const cached = this._teamsCache.get(key);
		if (cached) {
			return cached;
		}
		try {
			const hub = await this._credentialStore.getAuthenticatedHub();
			const coreApi = await hub?.getCoreApi();
			const teams = (await coreApi?.getTeams(project, undefined, 100)) ?? [];
			const sorted = teams.filter(t => !!t.name).toSorted((a, b) => (a.name ?? '').localeCompare(b.name ?? ''));
			this._teamsCache.set(key, sorted);
			return sorted;
		} catch (e) {
			Logger.appendLine(`Failed to list teams for '${project}': ${errorMessage(e)}`, ProjectScopeService.ID);
			return [];
		}
	}

	public async getProjectId(projectName: string): Promise<string | undefined> {
		const projects = await this.listOrgProjects();
		return projects.find(p => p.name?.toLowerCase() === projectName.toLowerCase())?.id;
	}

	public async pickBoardsScope(): Promise<void> {
		const orgProjects = await this.listOrgProjects();
		if (orgProjects.length === 0) {
			vscode.window.showWarningMessage('No Azure DevOps projects found. Make sure you are signed in.');
			return;
		}

		const current = new Set(this.getBoardsScope().map(e => e.project.toLowerCase()));
		const resetItem: vscode.QuickPickItem & { isReset?: boolean } = {
			label: '$(discard) Reset to Settings / Auto-Detected',
			description: 'Clear workspace override',
			isReset: true,
		};
		const projectItems: (vscode.QuickPickItem & { projectName?: string })[] = orgProjects.map(p => ({
			label: p.name!,
			description: p.description,
			picked: current.has(p.name!.toLowerCase()),
			projectName: p.name!,
		}));

		const picked = await vscode.window.showQuickPick([resetItem, ...projectItems], {
			canPickMany: true,
			title: 'Select Azure Boards Projects',
			placeHolder: 'Pick one or more projects for Work Items & Sprints',
		});
		if (!picked) {
			return;
		}
		if (picked.some(p => (p as { isReset?: boolean }).isReset)) {
			await this.setBoardsScopeOverride(undefined);
			return;
		}

		const chosenProjects = picked
			.map(p => (p as { projectName?: string }).projectName)
			.filter((name): name is string => !!name);
		if (chosenProjects.length === 0) {
			return;
		}

		const entries: ProjectTeamEntry[] = [];
		for (const project of chosenProjects) {
			const teams = await this.listProjectTeams(project);
			if (teams.length > 1) {
				const teamPick = await vscode.window.showQuickPick(
					[
						{ label: '$(organization) Default Team', teamName: undefined as string | undefined },
						...teams.map(t => ({ label: t.name!, description: t.description, teamName: t.name })),
					],
					{
						title: `Select Team for ${project}`,
						placeHolder: 'Choose the team used for Current Sprint',
					},
				);
				entries.push({ project, team: teamPick?.teamName });
			} else {
				entries.push({ project, team: teams[0]?.name });
			}
		}

		await this.setBoardsScopeOverride(entries);
	}

	public async pickPipelinesProjects(): Promise<void> {
		const orgProjects = await this.listOrgProjects();
		if (orgProjects.length === 0) {
			vscode.window.showWarningMessage('No Azure DevOps projects found. Make sure you are signed in.');
			return;
		}

		const current = new Set(this.getPipelinesProjects().map(p => p.toLowerCase()));
		const resetItem: vscode.QuickPickItem & { isReset?: boolean } = {
			label: '$(discard) Reset to Workspace Projects',
			description: 'Clear workspace override',
			isReset: true,
		};
		const projectItems: (vscode.QuickPickItem & { projectName?: string })[] = orgProjects.map(p => ({
			label: p.name!,
			description: p.description,
			picked: current.has(p.name!.toLowerCase()),
			projectName: p.name!,
		}));

		const picked = await vscode.window.showQuickPick([resetItem, ...projectItems], {
			canPickMany: true,
			title: 'Select Azure Pipelines Projects',
			placeHolder: 'Pick one or more projects to inspect Pipelines & Runs',
		});
		if (!picked) {
			return;
		}
		if (picked.some(p => (p as { isReset?: boolean }).isReset)) {
			await this.setPipelinesProjectsOverride(undefined);
			return;
		}
		const chosen = picked
			.map(p => (p as { projectName?: string }).projectName)
			.filter((name): name is string => !!name);
		if (chosen.length > 0) {
			await this.setPipelinesProjectsOverride(chosen);
		}
	}

	dispose(): void {
		this._disposables.forEach(d => d.dispose());
	}
}
