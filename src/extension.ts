/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import * as vscode from 'vscode';
import TelemetryReporter from 'vscode-extension-telemetry';
import { LiveShare } from 'vsls/vscode.js';
import { Repository } from './api/api';
import { GitApiImpl } from './api/api1';
import { CredentialStore } from './azdo/credentials';
import { FileReviewedStatusService } from './azdo/fileReviewedStatusService';
import { FolderRepositoryManager, ReposManagerState, ReposManagerStateContext } from './azdo/folderRepositoryManager';
import { initPrDiagnosticsStorage } from './azdo/prDiagnosticsService';
import { ProjectScopeService } from './azdo/projectScope';
import { PullRequestOverviewPanel } from './azdo/pullRequestOverview';
import { RepositoriesManager } from './azdo/repositoriesManager';
import { AzdoUserManager } from './azdo/userManager';
import { AzdoWorkItem } from './azdo/workItem';
import { BoardsService } from './boards/boardsService';
import { BoardsTreeDataProvider } from './boards/boardsTreeDataProvider';
import { registerBoardsCommands } from './boards/commands';
import { WorkGraphPanel } from './boards/workGraphPanel';
import { WorkGraphService } from './boards/workGraphService';
import { WorkItemDetailPanel } from './boards/workItemPanel';
import { registerCommands } from './commands';
import { parsePullRequestDeepLink, PullRequestDeepLinkParams } from './common/deepLink';
import { LocalCache } from './common/localCache';
import { LocalStorageService } from './common/localStorageService';
import Logger from './common/logger';
import * as PersistentState from './common/persistentState';
import { Resource } from './common/resources';
import { handler as uriHandler } from './common/uri';
import { onceEvent } from './common/utils';
import { EXTENSION_ID, SETTINGS_NAMESPACE, URI_SCHEME_PR } from './constants';
import { findDeepLinkTarget, handleDeepLinkUri } from './deepLinkHandler';
import { registerBuiltinGitProvider, registerJjGitProvider, registerLiveShareGitProvider } from './gitProviders/api';
import { MockGitProvider } from './gitProviders/mockGitProvider';
import { MockRepository } from './gitProviders/mockRepository';
import { registerPullRequestLanguageModelTools } from './lm/prTools';
import { registerPipelinesCommands } from './pipelines/commands';
import { PipelineLogContentProvider, URI_SCHEME_PIPELINE_LOG } from './pipelines/pipelineLogContentProvider';
import { PipelineRunPanel } from './pipelines/pipelineRunPanel';
import { PipelinesService } from './pipelines/pipelinesService';
import { PipelinesTreeDataProvider } from './pipelines/pipelinesTreeDataProvider';
import { FileTypeDecorationProvider } from './view/fileTypeDecorationProvider';
import { getInMemPRContentProvider } from './view/inMemPRContentProvider';
import { PullRequestChangesTreeDataProvider } from './view/prChangesTreeDataProvider';
import { PullRequestDashboardPanel } from './view/prDashboardPanel';
import { PullRequestsTreeDataProvider } from './view/prsTreeDataProvider';
import { ReviewManager } from './view/reviewManager';
import { ReviewsManager } from './view/reviewsManager';

const aiKey: string = '00000000-0000-0000-0000-000000000000';

const fetch = require('node-fetch');

// The built-in Promise replaces the old es6-promise polyfill.
fetch.Promise = Promise;

// Mutable module state lives in an object so functions mutate properties, not top-level bindings.
// telemetry: created in activate(), read by deactivate().
// deepLinkProcessor: deep links can arrive before init() has built the repositories manager
// (activation is still running, or no repository is open yet). Buffer them and drain once the
// processor is wired up.
const extensionState: {
	telemetry: TelemetryReporter | undefined;
	deepLinkProcessor: ((uri: vscode.Uri) => void) | undefined;
	reposManager: RepositoriesManager | undefined;
	reposManagerWaiters: ((rm: RepositoriesManager) => void)[];
} = { telemetry: undefined, deepLinkProcessor: undefined, reposManager: undefined, reposManagerWaiters: [] };

function waitForReposManager(timeoutMs = 25_000): Promise<RepositoriesManager | undefined> {
	if (extensionState.reposManager) {
		return Promise.resolve(extensionState.reposManager);
	}
	return new Promise(resolve => {
		const timer = setTimeout(() => resolve(extensionState.reposManager), timeoutMs);
		extensionState.reposManagerWaiters.push(rm => {
			clearTimeout(timer);
			resolve(rm);
		});
	});
}

async function resolveDeepLinkTargetWithRetry(
	reposManager: RepositoriesManager,
	params: PullRequestDeepLinkParams,
) {
	await waitForRepositoriesLoaded(reposManager);
	for (const delay of [0, 1500, 3500, 7000]) {
		if (delay > 0) {
			await new Promise(resolve => setTimeout(resolve, delay));
		}
		const target = findDeepLinkTarget(reposManager, params);
		if (target) {
			return target;
		}
	}
}

const pendingDeepLinkUris: vscode.Uri[] = [];

// Resolves once repositories have finished loading (so a PR can be resolved), or after a cap so a stuck
// or unauthenticated load never blocks webview restore forever.
function waitForRepositoriesLoaded(reposManager: RepositoriesManager): Promise<void> {
	if (reposManager.state === ReposManagerState.RepositoriesLoaded) {
		return Promise.resolve();
	}
	return new Promise<void>(resolve => {
		const timer = setTimeout(() => {
			listener.dispose();
			resolve();
		}, 20_000);
		const listener = reposManager.onDidChangeState(() => {
			if (reposManager.state !== ReposManagerState.RepositoriesLoaded) {
				return;
			}
			clearTimeout(timer);
			listener.dispose();
			resolve();
		});
	});
}

async function initGitFeatures(
	context: vscode.ExtensionContext,
	git: GitApiImpl,
	credentialStore: CredentialStore,
	workItem: AzdoWorkItem,
	userManager: AzdoUserManager,
	repositories: Repository[],
	tree: PullRequestsTreeDataProvider,
	liveshareApiPromise: Promise<LiveShare | undefined>,
	telemetry: TelemetryReporter,
): Promise<void> {
	Logger.appendLine('Git repository found, initializing review manager and pr tree view.');

	const localStorageService = new LocalStorageService(context.workspaceState);
	const fileReviewedStatusService = new FileReviewedStatusService(localStorageService);

	context.subscriptions.push(new FileTypeDecorationProvider());
	// Sort the repositories to match folders in a multiroot workspace (if possible).
	const workspaceFolders = vscode.workspace.workspaceFolders;
	if (workspaceFolders) {
		repositories = repositories.toSorted((a, b) => {
			let indexA = workspaceFolders.length;
			let indexB = workspaceFolders.length;
			for (let i = 0; i < workspaceFolders.length; i++) {
				if (workspaceFolders[i].uri.toString() === a.rootUri.toString()) {
					indexA = i;
				} else if (workspaceFolders[i].uri.toString() === b.rootUri.toString()) {
					indexB = i;
				}
				if (indexA !== workspaceFolders.length && indexB !== workspaceFolders.length) {
					break;
				}
			}
			return indexA - indexB;
		});
	}

	const folderManagers = repositories.map(
		repository => new FolderRepositoryManager(repository, telemetry, git, credentialStore, fileReviewedStatusService),
	);
	context.subscriptions.push(...folderManagers);
	const reposManager = new RepositoriesManager(folderManagers, credentialStore, telemetry);
	extensionState.reposManager = reposManager;
	context.subscriptions.push(reposManager);

	liveshareApiPromise.then(api => {
		if (api) {
			// register the pull request provider to suggest PR contacts
			// TODO used by VLSS.
			// api.registerContactServiceProvider('github-pr', new GitHubContactServiceProvider(reposManager));
		}
	});
	const changesTree = new PullRequestChangesTreeDataProvider(context);
	context.subscriptions.push(changesTree);
	const reviewManagers = folderManagers.map(
		folderManager => new ReviewManager(context, folderManager.repository, folderManager, telemetry, changesTree),
	);
	const reviewsManager = new ReviewsManager(context, reposManager, reviewManagers, tree, changesTree, telemetry, git);
	context.subscriptions.push(reviewsManager);
	tree.initialize(reposManager);
	registerCommands(context, reposManager, reviewManagers, workItem, userManager, telemetry, tree);
	registerPullRequestLanguageModelTools(context, reposManager, workItem);

	// React to CredentialStore updates directly instead of registering a second
	// vscode.authentication.onDidChangeSessions listener that races CredentialStore.initialize().
	let handlingCredentialsChange = false;
	const refreshCredentials = async () => {
		handlingCredentialsChange = true;
		try {
			await reposManager.clearCredentialCache();
		} finally {
			handlingCredentialsChange = false;
		}
		reviewManagers.forEach(reviewManager => reviewManager.updateState());
	};
	context.subscriptions.push(
		credentialStore.onDidChangeCredentials(() => {
			if (handlingCredentialsChange) {
				return;
			}
			reposManager.resetFolderStates();
			reviewManagers.forEach(reviewManager => reviewManager.updateState());
		}),
		credentialStore.onDidFindSession(refreshCredentials),
	);

	const deepLinkProcessor = (uri: vscode.Uri) => {
		handleDeepLinkUri(uri, reposManager, context.extensionPath, workItem, userManager).catch(e => {
			Logger.appendLine(`Handling vscode:// deep link failed: ${e}`);
		});
	};
	extensionState.deepLinkProcessor = deepLinkProcessor;
	const bufferedDeepLinkUris = [...pendingDeepLinkUris];
	pendingDeepLinkUris.length = 0;
	bufferedDeepLinkUris.forEach(uri => deepLinkProcessor(uri));

	const layout = vscode.workspace.getConfiguration(SETTINGS_NAMESPACE).get<string>('fileListLayout');
	await vscode.commands.executeCommand('setContext', 'fileListLayout:flat', layout === 'flat');

	// A git repo only becomes a PR-tree node once it has a FolderRepositoryManager. With several nested
	// git repos in one workspace, the git extension opens them in an order that raced the old
	// onDidOpenRepository handler - it waited for a post-open `repo.state.onDidChange` that frequently
	// never fired on reload (the repo opened already settled), so repos like "ECS API" silently dropped
	// out of the tree after every reload. ensureManagerForRepo is idempotent (dedupes by root uri) and
	// the ReviewManager it creates drives the repo's initial load, so we can create eagerly and just
	// reconcile against the full git.repositories list whenever it might have changed.
	const ensureManagerForRepo = (repo: Repository): boolean => {
		const rootUri = repo.rootUri.toString();
		if (reposManager.folderManagers.some(manager => manager.repository.rootUri.toString() === rootUri)) {
			return false;
		}
		const folderManager = new FolderRepositoryManager(repo, telemetry, git, credentialStore, fileReviewedStatusService);
		reposManager.insertFolderManager(folderManager);
		reviewManagers.push(new ReviewManager(context, folderManager.repository, folderManager, telemetry, changesTree));
		// Remotes/PRs may load after the repo opens; refresh the tree when this manager finishes loading
		// so the node appears (and fills in) without another reload.
		context.subscriptions.push(folderManager.onDidChangeRepositories(() => tree.refresh()));
		return true;
	};

	// Sync folder managers to the live git repo list. Each repo is isolated in its own try/catch so one
	// repo that fails to construct a manager (e.g. an odd branch state) cannot abort the whole sweep and
	// silently drop every repo after it. `refresh` is false when called from the tree's own render path
	// to avoid a refresh->getChildren->reconcile loop.
	const reconcileRepositories = (refresh: boolean = true): void => {
		let added = false;
		for (const repo of git.repositories) {
			try {
				if (ensureManagerForRepo(repo)) {
					added = true;
				}
			} catch (e) {
				Logger.appendLine(`Reconcile: failed to add repo ${repo.rootUri.toString()}: ${e}`);
			}
		}
		Logger.appendLine(
			`Reconcile: git.repositories=${git.repositories.length}, tracked=${reposManager.folderManagers.length}${
				added ? ' (added new)' : ''
			}`,
		);
		if (added && refresh) {
			tree.refresh();
		}
	};

	// The tree reconciles on every root render, so clicking Refresh (or any auto-refresh) picks up a
	// repo the git extension opened late - no reload required.
	tree.setRepositoryReconciler(() => reconcileRepositories(false));

	context.subscriptions.push(
		git.onDidChangeState(() => {
			reconcileRepositories();
			reviewManagers.forEach(reviewManager => reviewManager.updateState());
		}),
		git.onDidOpenRepository(repo => {
			try {
				if (ensureManagerForRepo(repo)) {
					tree.refresh();
				}
			} catch (e) {
				Logger.appendLine(`onDidOpenRepository: failed to add repo ${repo.rootUri.toString()}: ${e}`);
			}
		}),
	);

	// Sweep the full repo list now and a few times shortly after activation: the git extension opens
	// nested repos slightly after we initialize, and this catches the stragglers automatically (the
	// reload race) instead of the user having to reload again. All idempotent.
	reconcileRepositories();
	const waiters = [...extensionState.reposManagerWaiters];
	extensionState.reposManagerWaiters.length = 0;
	for (const waiter of waiters) {
		waiter(reposManager);
	}
	for (const delay of [1500, 5000, 15_000, 30_000]) {
		const handle = setTimeout(() => reconcileRepositories(), delay);
		context.subscriptions.push(new vscode.Disposable(() => clearTimeout(handle)));
	}

	context.subscriptions.push(
		git.onDidCloseRepository(repo => {
			reposManager.removeRepo(repo);

			const reviewManagerIndex = reviewManagers.findIndex(
				manager => manager.repository.rootUri.toString() === repo.rootUri.toString(),
			);
			if (reviewManagerIndex !== -1) {
				const manager = reviewManagers[reviewManagerIndex];
				reviewManagers.splice(reviewManagerIndex, 1);
				manager.dispose();
			}

			tree.refresh();
		}),
	);

	await vscode.commands.executeCommand('setContext', 'adoWorkbench:initialized', true);
	// TODO Investigate what is intialized in issues
	// const issuesFeatures = new IssueFeatureRegistrar(git, reposManager, reviewManagers, context, telemetry);
	// context.subscriptions.push(issuesFeatures);
	// await issuesFeatures.initialize();

	/* __GDPR__
		"startup" : {}
	*/
	telemetry.sendTelemetryEvent('startup');
}

export async function activate(context: vscode.ExtensionContext): Promise<GitApiImpl> {
	// initialize resources
	Resource.initialize(context);
	const apiImpl = new GitApiImpl();

	const version = vscode.extensions.getExtension(EXTENSION_ID)!.packageJSON.version;
	Logger.appendLine(`AzDO Pull Requests extension v${version} activating`);
	const telemetry = new TelemetryReporter(EXTENSION_ID, version, aiKey);
	extensionState.telemetry = telemetry;
	context.subscriptions.push(telemetry);

	// A Marketplace auto-update swaps the on-disk manifest/code without restarting this extension
	// host, so a newly contributed view (or any other manifest-level change) silently does nothing
	// until the window reloads - `onDidChange` still fires here even though this old host is the one
	// running it, letting it notice its own version has drifted from what's now installed on disk.
	let notifiedOfUpdate = false;
	context.subscriptions.push(
		vscode.extensions.onDidChange(() => {
			const installedVersion = vscode.extensions.getExtension(EXTENSION_ID)?.packageJSON.version;
			if (notifiedOfUpdate || !installedVersion || installedVersion === version) {
				return;
			}
			notifiedOfUpdate = true;
			vscode.window
				.showInformationMessage(
					`AzDO Pull Requests was updated to v${installedVersion}. Reload the window to finish updating - new views and fixes won't take effect until then.`,
					'Reload Window',
				)
				.then(selection => {
					if (selection === 'Reload Window') {
						vscode.commands.executeCommand('workbench.action.reloadWindow');
					}
				});
		}),
	);

	PersistentState.init(context);

	// The URI handler must be registered during activation (not init) so vscode:// deep links are
	// captured even while repositories are still being discovered.
	context.subscriptions.push(vscode.window.registerUriHandler(uriHandler));
	context.subscriptions.push(
		uriHandler.event(uri => {
			if (extensionState.deepLinkProcessor) {
				extensionState.deepLinkProcessor(uri);
				return;
			}
			pendingDeepLinkUris.push(uri);
			if (apiImpl.repositories.length === 0) {
				// Nothing will drain the queue until a repository opens; tell the user what to do.
				const params = parsePullRequestDeepLink(uri);
				vscode.window.showErrorMessage(
					params
						? `No workspace folder with a clone of '${params.repo}' is open. Open the folder containing ${params.repo} first, then follow the link again.`
						: 'Open a workspace folder containing an Azure DevOps repository first, then follow the link again.',
				);
			}
		}),
	);

	// const session = await registerGithubExtension();

	const builtInGitProvider = await registerBuiltinGitProvider(apiImpl);
	if (builtInGitProvider) {
		context.subscriptions.push(builtInGitProvider);
	} else {
		// Seed the remote here; doing it inside the MockGitProvider constructor made it an async constructor.
		const mockRepository = new MockRepository();
		void mockRepository.addRemote('origin', 'https://anksinha@dev.azure.com/anksinha/test/_git/test');
		const mockGitProvider = new MockGitProvider(mockRepository);
		context.subscriptions.push(apiImpl.registerGitProvider(mockGitProvider));
	}

	// Jujutsu workspaces created with `jj workspace add` have no .git, so the git extension never
	// reports them; this provider fills that gap by talking to jj and the shared git store directly.
	const jjGitProvider = await registerJjGitProvider(apiImpl);
	if (jjGitProvider) {
		context.subscriptions.push(jjGitProvider);
	}

	const credentialStore = new CredentialStore(telemetry, context.secrets, apiImpl);
	context.subscriptions.push(credentialStore);
	if (context.extensionMode === vscode.ExtensionMode.Test) {
		// Under the test harness (vscode-test, --extensionTestsPath) there's no user present to
		// respond to an interactive sign-in - login()'s default createIfNone: true would otherwise
		// block activation on a real OAuth prompt that can never resolve headless, hanging the whole
		// CI job. Individual test files build their own isolated CredentialStore/mocks (see
		// azdoRepository.test.ts) - they never depend on this extension instance's own credential
		// store - so it's safe to fire-and-forget rather than block activation on it here.
		void credentialStore.initialize();
	} else {
		await credentialStore.initialize();
	}

	// Org-level services and auth commands run regardless of whether a Git repository is open,
	// so org/project-scoped features (Boards, Pipelines) do not depend on Git discovery.
	context.subscriptions.push(Logger);

	const workItem = new AzdoWorkItem(credentialStore, telemetry);
	context.subscriptions.push(workItem);

	const userManager = new AzdoUserManager(credentialStore, telemetry);
	context.subscriptions.push(userManager);

	const localCache = new LocalCache(context.workspaceState);

	const projectScope = new ProjectScopeService(credentialStore, apiImpl, context.workspaceState);
	context.subscriptions.push(projectScope);

	const boardsService = new BoardsService(credentialStore, localCache);
	const boardsTree = new BoardsTreeDataProvider(boardsService, projectScope, credentialStore);
	context.subscriptions.push(boardsTree);

	const tryOpenPrInFolder = async (
		fm: FolderRepositoryManager,
		prId: number,
		repoId?: string,
	): Promise<boolean> => {
		for (const azdoRepo of fm.azdoRepositories) {
			if (repoId) {
				const id = await azdoRepo.getRepositoryId();
				if (id && id.toLowerCase() !== repoId.toLowerCase()) {
					continue;
				}
			}
			const pr = await azdoRepo.getPullRequest(prId);
			if (pr) {
				await PullRequestOverviewPanel.createOrShow(context.extensionPath, fm, pr, workItem, userManager);
				return true;
			}
		}
		return false;
	};

	const openLinkedPullRequest = async (prId: number, repoId?: string): Promise<boolean> => {
		const rm = extensionState.reposManager;
		if (!rm) {
			return false;
		}
		for (const fm of rm.folderManagers) {
			if (await tryOpenPrInFolder(fm, prId, repoId)) {
				return true;
			}
		}
		return false;
	};
	registerBoardsCommands(
		context,
		boardsService,
		boardsTree,
		projectScope,
		credentialStore,
		userManager,
		apiImpl,
		openLinkedPullRequest,
		localCache,
	);

	const pipelinesService = new PipelinesService(credentialStore, projectScope, context.globalState, localCache);
	const pipelineLogProvider = new PipelineLogContentProvider(pipelinesService);
	context.subscriptions.push(
		vscode.workspace.registerTextDocumentContentProvider(URI_SCHEME_PIPELINE_LOG, pipelineLogProvider),
	);
	const pipelinesTree = new PipelinesTreeDataProvider(pipelinesService, projectScope, credentialStore);
	context.subscriptions.push(pipelinesTree);
	registerPipelinesCommands(context, pipelinesService, pipelinesTree, projectScope);

	// Register WebviewPanelSerializers for all 5 extension tab types during activate() so VS Code
	// can restore open PRs, the Dashboard, Work Items, Work Graph, and Pipeline Runs across reloads.
	const workGraphService = new WorkGraphService(credentialStore, boardsService, localCache);
	const openWorkItemFromRestoredPanel = async (id: number) => {
		await vscode.commands.executeCommand('adoWorkbench.boards.openWorkItem', id);
	};
	context.subscriptions.push(
		vscode.window.registerWebviewPanelSerializer(PullRequestOverviewPanel.viewType, {
			async deserializeWebviewPanel(panel: vscode.WebviewPanel, state: { restore?: PullRequestDeepLinkParams }) {
				const params = state?.restore;
				if (!params) {
					panel.dispose();
					return;
				}
				const rm = await waitForReposManager();
				if (!rm) {
					panel.dispose();
					return;
				}
				const target = await resolveDeepLinkTargetWithRetry(rm, params);
				if (!target) {
					panel.dispose();
					return;
				}
				const pr = await target.azdoRepository.getPullRequest(params.prNumber);
				if (!pr) {
					panel.dispose();
					return;
				}
				PullRequestOverviewPanel.revive(panel, context.extensionPath, target.folderManager, pr, workItem, userManager);
			},
		}),
		vscode.window.registerWebviewPanelSerializer(PullRequestDashboardPanel.viewType, {
			async deserializeWebviewPanel(panel: vscode.WebviewPanel) {
				const rm = await waitForReposManager();
				if (!rm) {
					panel.dispose();
					return;
				}
				PullRequestDashboardPanel.revive(panel, context.extensionPath, rm, telemetry, workItem, userManager);
			},
		}),
		vscode.window.registerWebviewPanelSerializer(WorkItemDetailPanel.viewType, {
			async deserializeWebviewPanel(panel: vscode.WebviewPanel, state: { workItemId?: number }) {
				if (!state?.workItemId) {
					panel.dispose();
					return;
				}
				await WorkItemDetailPanel.revive(panel, context.extensionPath, state.workItemId, boardsService, userManager, {
					onDidMutateWorkItem: () => boardsTree.refresh(),
					onOpenPullRequest: openLinkedPullRequest,
				});
			},
		}),
		vscode.window.registerWebviewPanelSerializer(WorkGraphPanel.viewType, {
			async deserializeWebviewPanel(panel: vscode.WebviewPanel, state: { focusWorkItemId?: number }) {
				await WorkGraphPanel.revive(
					panel,
					context.extensionPath,
					workGraphService,
					projectScope,
					{
						onOpenWorkItem: openWorkItemFromRestoredPanel,
						onOpenPullRequest: openLinkedPullRequest,
					},
					state?.focusWorkItemId,
				);
			},
		}),
		vscode.window.registerWebviewPanelSerializer(PipelineRunPanel.viewType, {
			async deserializeWebviewPanel(panel: vscode.WebviewPanel, state: { project?: string; runId?: number }) {
				if (!state?.project || !state?.runId) {
					panel.dispose();
					return;
				}
				await PipelineRunPanel.revive(
					panel,
					context.extensionPath,
					state.project,
					state.runId,
					pipelinesService,
					() => pipelinesTree.refresh(),
				);
			},
		}),
	);

	context.subscriptions.push(
		vscode.commands.registerCommand('adoWorkbench.signin', async () => {
			await credentialStore.forceAuthentication();
		}),
		vscode.commands.registerCommand('adoWorkbench.signout', async () => {
			await localCache.clear();
			await credentialStore.logout();
		}),
	);

	let gitFeaturesInitialized = false;
	const syncOrgAuthState = () => {
		if (!gitFeaturesInitialized) {
			void vscode.commands.executeCommand(
				'setContext',
				ReposManagerStateContext,
				credentialStore.isAuthenticated()
					? ReposManagerState.RepositoriesLoaded
					: ReposManagerState.NeedsAuthentication,
			);
		}
	};
	syncOrgAuthState();
	context.subscriptions.push(credentialStore.onDidChangeCredentials(syncOrgAuthState));

	const liveshareGitProvider = registerLiveShareGitProvider(apiImpl);
	context.subscriptions.push(liveshareGitProvider);
	const liveshareApiPromise = liveshareGitProvider.initialize();

	context.subscriptions.push(apiImpl);

	Logger.appendLine('Looking for git repository');

	initPrDiagnosticsStorage(context.workspaceState);
	const prTree = new PullRequestsTreeDataProvider(telemetry, context.workspaceState);
	context.subscriptions.push(prTree);

	context.subscriptions.push(
		vscode.workspace.registerTextDocumentContentProvider(URI_SCHEME_PR, getInMemPRContentProvider()),
	);

	const bootGitFeatures = (repositories: Repository[]) => {
		gitFeaturesInitialized = true;
		return initGitFeatures(
			context,
			apiImpl,
			credentialStore,
			workItem,
			userManager,
			repositories,
			prTree,
			liveshareApiPromise,
			telemetry,
		);
	};

	if (apiImpl.repositories.length > 0) {
		await bootGitFeatures(apiImpl.repositories);
	} else {
		onceEvent(apiImpl.onDidOpenRepository)(r => bootGitFeatures([r]));
	}

	return apiImpl;
}

export async function deactivate() {
	if (extensionState.telemetry) {
		extensionState.telemetry.dispose();
	}
}
