import * as vscode from 'vscode';
import { CredentialStore } from './credentials';
import { IUserEntitlementApi, User } from './entitlementApi';
import Logger from '../common/logger';
import { ITelemetry } from '../common/telemetry';
import { errorMessage } from '../common/utils';

export class AzdoUserManager implements vscode.Disposable {
	static readonly ID = 'UserManager';
	private _toDispose: vscode.Disposable[] = [];
	private _identityCache: User[];

	constructor(private readonly _credentialStore: CredentialStore, private readonly _telemetry: ITelemetry) {
		this._identityCache = [];
		this._toDispose.push(
			this._credentialStore.onDidChangeCredentials(() => {
				this._identityCache = [];
			}),
		);
	}

	private async getEntitlementApi(): Promise<IUserEntitlementApi | undefined> {
		const hub = await this._credentialStore.getAuthenticatedHub();
		return hub?.getEntitlementApi();
	}

	async ensure(): Promise<AzdoUserManager> {
		await this.getEntitlementApi();
		return this;
	}

	async searchIdentities(filter: string): Promise<User[]> {
		try {
			this._telemetry.sendTelemetryEvent('user.search');
			Logger.debug(`Searching for Identities filter: ${filter} - started.`, AzdoUserManager.ID);
			const users = this._identityCache.filter(
				i => i.user.displayName.includes(filter) || i.user.mailAddress.includes(filter),
			);
			if (users.length > 0) {
				Logger.debug(`Searching for Identities filter: ${filter} - cache hit.`, AzdoUserManager.ID);
				return users;
			}

			const entitlementApi = await this.getEntitlementApi();
			const searchResult = await entitlementApi?.searchUserEntitlement(`name eq '${filter}'`);
			const members = searchResult?.members ?? [];

			this._identityCache = [
				...this._identityCache,
				...members.filter(m => this._identityCache.every(i => i.id !== m.id)),
			];
			Logger.debug(`Searching for Identities filter: ${filter} - finished.`, AzdoUserManager.ID);

			return members;
		} catch (error) {
			Logger.appendLine(
				`Searching for Identities filter: ${filter} - failed. Error: ${errorMessage(error)}`,
				AzdoUserManager.ID,
			);
			return [];
		}
	}

	dispose() {
		this._toDispose.forEach(d => d.dispose());
	}
}
