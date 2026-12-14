import { strict as assert } from 'assert';
import { PullRequestAsyncStatus } from 'azure-devops-node-api/interfaces/GitInterfaces';
import { createSandbox, SinonSandbox } from 'sinon';
import * as vscode from 'vscode';
import { PullRequestModel } from '../../azdo/pullRequestModel';
import { ViewedState } from '../../common/comment';
import { GitChangeType } from '../../common/file';
import { DirectoryTreeNode } from '../../view/treeNodes/directoryTreeNode';
import { RemoteFileChangeNode } from '../../view/treeNodes/fileChangeNode';
import { buildPullRequestTooltip, clearPullRequestTooltipCache } from '../../view/treeNodes/prTooltip';
import { handleTreeCheckboxChange } from '../../view/treeNodes/treeCheckboxHandler';
import { TreeNodeParent } from '../../view/treeNodes/treeNode';

function createFakePrModel(overrides: Record<string, unknown> = {}) {
	const fileChangeViewedState: Record<string, ViewedState> = {};
	const onDidChangeFileViewedState = new vscode.EventEmitter<{ changed: { fileName: string; viewed: ViewedState }[] }>();
	const setFilesViewedState = async (fileNames: string[], viewed: ViewedState) => {
		const changed = fileNames.map(fileName => {
			fileChangeViewedState[fileName] = viewed;
			return { fileName, viewed };
		});
		onDidChangeFileViewedState.fire({ changed });
	};

	const pr = ({
		url: 'https://dev.azure.com/org/proj/_git/repo/pullrequest/42',
		isDraft: false,
		remote: { repositoryName: 'repo' },
		item: {
			title: 'Add checkbox support',
			description: '## Summary\n<p>Detailed <b>PR</b> description fixing AB#2001 and #2002</p>\n- Item one',
			creationDate: new Date('2026-12-10T12:00:00Z'),
			createdBy: { displayName: 'Jane Doe', uniqueName: 'jane@example.com' },
			repository: { name: 'repo', project: { name: 'proj' } },
			reviewers: [{ id: '1', vote: 10 }],
			labels: [{ name: 'ux', active: true }],
			mergeStatus: PullRequestAsyncStatus.Succeeded,
		},
		fileChangeViewedState,
		onDidChangeFileViewedState: onDidChangeFileViewedState.event,
		setFilesViewedState,
		getPullRequestId: () => 42,
		...overrides,
	} as unknown) as PullRequestModel;

	return { pr, dispose: () => onDidChangeFileViewedState.dispose() };
}

describe('Phase 1 PR tooltip and Viewed checkboxes', function () {
	let sinon: SinonSandbox;

	beforeEach(function () {
		sinon = createSandbox();
		clearPullRequestTooltipCache();
	});

	afterEach(function () {
		sinon.restore();
	});

	it('builds and caches a rich Markdown PR tooltip and invalidates when PR state changes', function () {
		const { pr, dispose } = createFakePrModel();
		try {
			const first = buildPullRequestTooltip(pr, 'repo');
			const second = buildPullRequestTooltip(pr, 'repo');
			assert.strictEqual(first, second, 'expected cached MarkdownString instance');
			assert.ok(first.value.includes('[proj/repo](https://dev.azure.com/org/proj/_git/repo) • Jane Doe'));
			assert.ok(
				first.value.includes('**Add checkbox support** [#42](https://dev.azure.com/org/proj/_git/repo/pullrequest/42)'),
			);
			assert.ok(!first.value.includes('## '), 'heading markers must be stripped so excerpt does not render as H2');
			assert.ok(first.value.includes('Summary Detailed PR description fixing'));
			assert.ok(first.value.includes('[#2001](https://dev.azure.com/org/proj/_workitems/edit/2001)'));
			assert.ok(first.value.includes('[#2002](https://dev.azure.com/org/proj/_workitems/edit/2002)'));
			assert.ok(first.value.includes('*Approved*'));
			assert.ok(first.value.includes('`ux`'));

			pr.item.mergeStatus = PullRequestAsyncStatus.Conflicts;
			const updated = buildPullRequestTooltip(pr, 'repo');
			assert.notStrictEqual(updated, first);
			assert.ok(updated.value.includes('Merge conflicts'));
		} finally {
			dispose();
		}
	});

	it('toggles all descendant files when a DirectoryTreeNode checkbox is checked', async function () {
		const { pr, dispose } = createFakePrModel();
		const parent = ({ refresh: () => {} } as unknown) as TreeNodeParent;
		try {
			const dir = new DirectoryTreeNode(parent, 'src');
			const fileA = new RemoteFileChangeNode(
				dir,
				pr,
				GitChangeType.MODIFY,
				'src/a.ts',
				undefined,
				'https://dev.azure.com/org/proj/_git/repo?path=/src/a.ts',
				vscode.Uri.file('/src/a.ts'),
				vscode.Uri.file('/src/a.ts'),
			);
			const fileB = new RemoteFileChangeNode(
				dir,
				pr,
				GitChangeType.ADD,
				'src/b.ts',
				undefined,
				'https://dev.azure.com/org/proj/_git/repo?path=/src/b.ts',
				vscode.Uri.file('/src/b.ts'),
				vscode.Uri.file('/src/b.ts'),
			);
			dir.children.push(fileA, fileB);

			assert.strictEqual(
				(dir.getTreeItem().checkboxState as { state: vscode.TreeItemCheckboxState }).state,
				vscode.TreeItemCheckboxState.Unchecked,
			);

			const refreshed: unknown[] = [];
			await handleTreeCheckboxChange(
				{ items: [[dir, vscode.TreeItemCheckboxState.Checked]] },
				node => {
					refreshed.push(node);
				},
			);

			assert.strictEqual(fileA.viewedState, ViewedState.VIEWED);
			assert.strictEqual(fileB.viewedState, ViewedState.VIEWED);
			assert.strictEqual(
				(dir.getTreeItem().checkboxState as { state: vscode.TreeItemCheckboxState }).state,
				vscode.TreeItemCheckboxState.Checked,
			);
			assert.ok(refreshed.includes(dir));

			// Unchecking one file makes the directory unchecked again
			await handleTreeCheckboxChange(
				{ items: [[fileA, vscode.TreeItemCheckboxState.Unchecked]] },
				node => {
					refreshed.push(node);
				},
			);
			assert.strictEqual(fileA.viewedState, ViewedState.UNVIEWED);
			assert.strictEqual(fileB.viewedState, ViewedState.VIEWED);
			assert.strictEqual(
				(dir.getTreeItem().checkboxState as { state: vscode.TreeItemCheckboxState }).state,
				vscode.TreeItemCheckboxState.Unchecked,
			);
		} finally {
			dispose();
		}
	});
});
