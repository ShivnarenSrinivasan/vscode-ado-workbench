/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { SETTINGS_NAMESPACE } from '../constants';

export interface PipelineMetadata {
	description?: string;
	owner?: string;
	source?: 'yaml' | 'ado' | 'settings';
}

/**
 * Parse leading `# key: value` comment lines at the top of a pipeline YAML file
 * (stopping at the first non-comment, non-blank line).
 */
export function parseYamlHeaderMetadata(content: string): { description?: string; owner?: string } {
	const result: { description?: string; owner?: string } = {};
	for (const rawLine of content.split(/\r?\n/)) {
		const line = rawLine.trim();
		if (!line) {
			continue;
		}
		if (!line.startsWith('#')) {
			break;
		}
		const body = line.slice(1).trim();
		const colonIdx = body.indexOf(':');
		if (colonIdx <= 0) {
			continue;
		}
		const key = body.slice(0, colonIdx).trim().toLowerCase();
		const value = body.slice(colonIdx + 1).trim();
		if (!value) {
			continue;
		}
		if (key === 'description' && !result.description) {
			result.description = value;
		} else if (key === 'owner' && !result.owner) {
			result.owner = value;
		}
	}
	return result;
}

/**
 * Resolve read-only Pipeline metadata in strict priority order:
 * 1. Leading comment header in local `yamlFilename` (when repo is open in workspace)
 * 2. ADO `BuildDefinition.description`
 * 3. Lowest-priority fallback in `adoWorkbench.pipelines.metadata` (`project/name` or `name`)
 */
export async function resolvePipelineMetadata(
	project: string,
	pipelineName: string,
	adoDescription: string | undefined,
	localYamlUri: vscode.Uri | undefined,
): Promise<PipelineMetadata> {
	if (localYamlUri) {
		try {
			const bytes = await vscode.workspace.fs.readFile(localYamlUri);
			const text = new TextDecoder('utf-8').decode(bytes);
			const parsed = parseYamlHeaderMetadata(text);
			if (parsed.description || parsed.owner) {
				return { ...parsed, source: 'yaml' };
			}
		} catch {
			// Local file unreadable or missing; fall through to ADO description / settings.
		}
	}

	if (adoDescription?.trim()) {
		return { description: adoDescription.trim(), source: 'ado' };
	}

	const settingsMap =
		vscode.workspace
			.getConfiguration(SETTINGS_NAMESPACE)
			.get<Record<string, { description?: string; owner?: string }>>('pipelines.metadata') ?? {};
	const entry = settingsMap[`${project}/${pipelineName}`] ?? settingsMap[pipelineName];
	if (entry && (entry.description || entry.owner)) {
		return { description: entry.description, owner: entry.owner, source: 'settings' };
	}

	return {};
}
