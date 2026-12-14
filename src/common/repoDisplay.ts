/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

export interface RepoDisplayConfig {
	label?: string;
	icon?: string;
	color?: string;
}

export type RepoDisplayMap = Record<string, RepoDisplayConfig>;

export interface ResolvedRepoDisplay {
	key: string;
	label: string;
	icon: string;
	color?: string;
}

export function resolveRepoDisplay(
	repoKey: string,
	configMap: RepoDisplayMap | undefined,
): ResolvedRepoDisplay {
	if (!configMap) {
		return { key: repoKey, label: repoKey, icon: 'repo' };
	}
	const direct = configMap[repoKey];
	const lowerKey = repoKey.toLowerCase();
	const matched =
		direct ??
		Object.entries(configMap).find(([k]) => k.toLowerCase() === lowerKey)?.[1];

	return {
		key: repoKey,
		label: matched?.label?.trim() || repoKey,
		icon: matched?.icon?.trim() || 'repo',
		color: matched?.color?.trim() || undefined,
	};
}
