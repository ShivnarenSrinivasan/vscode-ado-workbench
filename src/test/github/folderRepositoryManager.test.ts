import { strict as assert } from 'assert';
import { GitPullRequest } from 'azure-devops-node-api/interfaces/GitInterfaces';
import { createSandbox, SinonSandbox, SinonStubbedInstance } from 'sinon';
import { createMock } from 'ts-auto-mock';
import * as vscode from 'vscode';

import { GitApiImpl } from '../../api/api1';
import { AzdoRepository } from '../../azdo/azdoRepository';
import { CredentialStore } from '../../azdo/credentials';
import { FileReviewedStatusService } from '../../azdo/fileReviewedStatusService';
import { FolderRepositoryManager, ReposManagerState, titleAndBodyFrom } from '../../azdo/folderRepositoryManager';
import { PullRequestModel } from '../../azdo/pullRequestModel';
import { RepositoriesManager } from '../../azdo/repositoriesManager';
import { convertAzdoPullRequestToRawPullRequest } from '../../azdo/utils';
import { Protocol } from '../../common/protocol';
import { Remote } from '../../common/remote';
import { MockGitProvider } from '../../gitProviders/mockGitProvider';
import { MockCommandRegistry } from '../mocks/mockCommandRegistry';
import { createFakeSecretStorage } from '../mocks/mockExtensionContext';
import { MockRepository } from '../mocks/mockRepository';
import { MockTelemetry } from '../mocks/mockTelemetry';
import { asReal } from '../mocks/stub';

describe('PullRequestManager', function () {
	let sinon: SinonSandbox;
	let manager: FolderRepositoryManager;
	let telemetry: MockTelemetry;
	let fileReviewedStatusService: SinonStubbedInstance<FileReviewedStatusService>;

	beforeEach(function () {
		sinon = createSandbox();
		MockCommandRegistry.install(sinon);

		telemetry = new MockTelemetry();
		const repository = new MockRepository();
		repository.addRemote('origin', 'git@dev.azure.com.com:aaa/aaa/bbb/_git/bbb');
		const secretStorage = createFakeSecretStorage();

		const gitImpl = new GitApiImpl();
		const mockGitProvider = new MockGitProvider(repository);
		gitImpl.registerGitProvider(mockGitProvider);
		const credentialStore = new CredentialStore(telemetry, secretStorage, gitImpl);
		fileReviewedStatusService = sinon.createStubInstance(FileReviewedStatusService);
		manager = new FolderRepositoryManager(repository, telemetry, new GitApiImpl(), credentialStore, asReal(fileReviewedStatusService));
	});

	afterEach(function () {
		sinon.restore();
	});

	describe('activePullRequest', function () {
		it('gets and sets the active pull request', async function () {
			assert.strictEqual(manager.activePullRequest, undefined);

			const changeFired = sinon.spy();
			manager.onDidChangeActivePullRequest(changeFired);

			const url = 'https://dev.azure.com.com/aaa/bbb/_git/bbb';
			const protocol = new Protocol(url);
			const remote = new Remote('origin', url, protocol);
			const repository = new AzdoRepository(remote, manager.credentialStore, asReal(fileReviewedStatusService), telemetry);
			// convertAzdoPullRequestToRawPullRequest resolves head/base via a real getBranchRef() call
			// against the repo's remote - dev.azure.com.com isn't a real host, so unstubbed this hangs
			// on a socket-level timeout (~9.5 minutes observed in CI) instead of failing fast. This test
			// only cares about activePullRequest assignment/event firing, not real branch data.
			sinon.stub(AzdoRepository.prototype, 'getBranchRef').resolves(undefined);
			const prItem = await convertAzdoPullRequestToRawPullRequest(createMock<GitPullRequest>(), repository);
			const pr = new PullRequestModel(telemetry, repository, remote, prItem);

			manager.activePullRequest = pr;
			assert.ok(changeFired.called);
			assert.deepStrictEqual(manager.activePullRequest, pr);
		});
	});
});

describe('titleAndBodyFrom', function () {
	it('separates title and body', function () {
		const message = 'title\n\ndescription 1\n\ndescription 2\n';

		const { title, body } = titleAndBodyFrom(message);
		assert.strictEqual(title, 'title');
		assert.strictEqual(body, 'description 1\n\ndescription 2');
	});

	it('returns only title with no body', function () {
		const message = 'title';

		const { title, body } = titleAndBodyFrom(message);
		assert.strictEqual(title, 'title');
		assert.strictEqual(body, '');
	});

	it('returns only title when body contains only whitespace', function () {
		const message = 'title\n\n';

		const { title, body } = titleAndBodyFrom(message);
		assert.strictEqual(title, 'title');
		assert.strictEqual(body, '');
	});
});

describe('RepositoriesManager multi-root aggregation', function () {
	let sinon: SinonSandbox;

	beforeEach(function () {
		sinon = createSandbox();
		MockCommandRegistry.install(sinon);
	});

	afterEach(function () {
		sinon.restore();
	});

	function createMixedManagers(authenticated: boolean) {
		const telemetry = new MockTelemetry();
		const gitImpl = new GitApiImpl();
		const adoRepo = new MockRepository();
		sinon.stub(adoRepo, 'rootUri').get(() => vscode.Uri.file('/workspace/ado-repo'));
		adoRepo.addRemote('origin', 'https://org@dev.azure.com/org/proj/_git/ado-repo');

		const githubRepo = new MockRepository();
		sinon.stub(githubRepo, 'rootUri').get(() => vscode.Uri.file('/workspace/github-repo'));
		githubRepo.addRemote('origin', 'https://github.com/owner/github-repo.git');

		const credentialStore = new CredentialStore(telemetry, createFakeSecretStorage(), gitImpl);
		sinon.stub(credentialStore, 'isAuthenticated').returns(authenticated);
		const fileReviewedStatusService = sinon.createStubInstance(FileReviewedStatusService);

		const adoFolder = new FolderRepositoryManager(
			adoRepo,
			telemetry,
			gitImpl,
			credentialStore,
			asReal(fileReviewedStatusService),
		);
		const githubFolder = new FolderRepositoryManager(
			githubRepo,
			telemetry,
			gitImpl,
			credentialStore,
			asReal(fileReviewedStatusService),
		);
		const reposManager = new RepositoriesManager([adoFolder, githubFolder], credentialStore, telemetry);
		return { adoRepo, githubRepo, adoFolder, githubFolder, reposManager };
	}

	it('keeps adoWorkbench:hasAzdoRemotes true when a non-ADO folder finishes after an ADO folder', async function () {
		const executeCommand = sinon.spy(vscode.commands, 'executeCommand');
		const { adoFolder, githubFolder, reposManager } = createMixedManagers(true);

		try {
			await adoFolder.updateRepositories();
			await githubFolder.updateRepositories();

			const hasAzdoCalls = executeCommand.getCalls().filter(c => c.args[0] === 'setContext' && c.args[1] === 'adoWorkbench:hasAzdoRemotes');
			assert.ok(hasAzdoCalls.length > 0);
			assert.strictEqual(hasAzdoCalls.at(-1)?.args[2], true);
		} finally {
			reposManager.dispose();
			adoFolder.dispose();
			githubFolder.dispose();
		}
	});

	it('keeps NeedsAuthentication when a non-ADO folder loads after an unauthenticated ADO folder', async function () {
		const { adoFolder, githubFolder, reposManager } = createMixedManagers(false);

		try {
			await adoFolder.updateRepositories();
			assert.strictEqual(reposManager.state, ReposManagerState.NeedsAuthentication);

			await githubFolder.updateRepositories();
			assert.strictEqual(reposManager.state, ReposManagerState.NeedsAuthentication);
		} finally {
			reposManager.dispose();
			adoFolder.dispose();
			githubFolder.dispose();
		}
	});

	it('removes only the closed repository and recomputes adoWorkbench:hasAzdoRemotes', async function () {
		const executeCommand = sinon.spy(vscode.commands, 'executeCommand');
		const { adoRepo, adoFolder, githubFolder, reposManager } = createMixedManagers(true);

		try {
			await adoFolder.updateRepositories();
			await githubFolder.updateRepositories();

			reposManager.removeRepo(adoRepo);
			assert.strictEqual(reposManager.folderManagers.length, 1);
			assert.strictEqual(reposManager.folderManagers[0], githubFolder);

			const hasAzdoCalls = executeCommand.getCalls().filter(c => c.args[0] === 'setContext' && c.args[1] === 'adoWorkbench:hasAzdoRemotes');
			assert.strictEqual(hasAzdoCalls.at(-1)?.args[2], false);
		} finally {
			reposManager.dispose();
			githubFolder.dispose();
		}
	});
});
