import * as vscode from 'vscode';
import { SETTINGS_NAMESPACE } from '../constants';

const AZDO_HOSTS = new Set(['dev.azure.com', 'ssh.dev.azure.com', 'vs-ssh.visualstudio.com']);

function extractHostname(authority: string): string {
	// Strip optional userinfo (`user@`) and port (`:443`) from a URI authority.
	const withoutUser = authority.includes('@') ? authority.slice(authority.lastIndexOf('@') + 1) : authority;
	const colonIndex = withoutUser.indexOf(':');
	return (colonIndex === -1 ? withoutUser : withoutUser.slice(0, colonIndex)).toLowerCase();
}

function getConfiguredOrgHostname(): string | undefined {
	const orgUrl = vscode.workspace.getConfiguration(SETTINGS_NAMESPACE).get<string>('orgUrl');
	if (!orgUrl) {
		return undefined;
	}
	try {
		return new URL(orgUrl).hostname.toLowerCase();
	} catch {
		return undefined;
	}
}

export class AzdoManager {
	public async isAzdo(host: vscode.Uri | undefined): Promise<boolean> {
		if (!host || !host.authority) {
			return false;
		}
		const hostname = extractHostname(host.authority);
		if (hostname === 'visualstudio.com' || AZDO_HOSTS.has(hostname) || hostname.endsWith('.visualstudio.com')) {
			return true;
		}
		const configuredHost = getConfiguredOrgHostname();
		return configuredHost !== undefined && hostname === configuredHost;
	}
}
