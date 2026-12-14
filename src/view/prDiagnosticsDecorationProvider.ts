/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { formatDiagnosticsSummaryLine, getPrDiagnostics, onDidChangePrDiagnostics } from '../azdo/prDiagnosticsService';
import { PullRequestModel } from '../azdo/pullRequestModel';

export const PR_DIAGNOSTICS_SCHEME = 'azdo-pr-diag';

export function buildPrDiagnosticsUri(pr: PullRequestModel): vscode.Uri {
	return vscode.Uri.from({
		scheme: PR_DIAGNOSTICS_SCHEME,
		authority: encodeURIComponent(pr.remote.repositoryName || 'repo'),
		path: `/${pr.getPullRequestId()}`,
		query: encodeURIComponent(pr.url),
	});
}

class PrDiagnosticsDecorationProviderImpl implements vscode.FileDecorationProvider {
	private readonly _onDidChange = new vscode.EventEmitter<vscode.Uri | vscode.Uri[] | undefined>();
	public readonly onDidChangeFileDecorations = this._onDidChange.event;
	private readonly _uriByPrUrl = new Map<string, vscode.Uri>();
	private readonly _prByUrl = new Map<string, PullRequestModel>();

	constructor() {
		onDidChangePrDiagnostics(urls => {
			const uris: vscode.Uri[] = [];
			for (const url of urls) {
				const uri = this._uriByPrUrl.get(url);
				if (uri) {
					uris.push(uri);
				}
			}
			if (uris.length > 0) {
				this._onDidChange.fire(uris);
			}
		});
	}

	public track(pr: PullRequestModel): vscode.Uri {
		const uri = buildPrDiagnosticsUri(pr);
		this._uriByPrUrl.set(pr.url, uri);
		this._prByUrl.set(pr.url, pr);
		return uri;
	}

	public provideFileDecoration(uri: vscode.Uri): vscode.FileDecoration | undefined {
		if (uri.scheme !== PR_DIAGNOSTICS_SCHEME) {
			return undefined;
		}
		const prUrl = decodeURIComponent(uri.query);
		const pr = this._prByUrl.get(prUrl);
		if (!pr) {
			return undefined;
		}
		const diag = getPrDiagnostics(pr);
		const summary = formatDiagnosticsSummaryLine(diag);
		if (diag.externalFailure) {
			return {
				badge: '✕',
				color: new vscode.ThemeColor('list.errorForeground'),
				tooltip: summary || 'Checks failing, merge conflict, policy rejection, or review blocker',
				propagate: false,
			};
		}
		if (diag.enriched && diag.unresolvedComments > 0) {
			const badge = diag.unresolvedComments > 9 ? '9+' : String(diag.unresolvedComments);
			return {
				badge,
				color: new vscode.ThemeColor('list.warningForeground'),
				tooltip: summary || `${diag.unresolvedComments} unresolved comment(s)`,
				propagate: false,
			};
		}
		if (diag.newPush || diag.newComments > 0) {
			return {
				badge: '●',
				color: new vscode.ThemeColor('list.highlightForeground'),
				tooltip: summary || 'New activity since last viewed/reviewed',
				propagate: false,
			};
		}
		return undefined;
	}
}

export const PrDiagnosticsDecorationProvider = new PrDiagnosticsDecorationProviderImpl();
