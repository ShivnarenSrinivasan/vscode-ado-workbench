/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as React from 'react';
import { useContext } from 'react';
import PullRequestContext from '../common/context';

export interface ParsedInlineRef {
	kind: 'file' | 'symbol';
	target: string;
	line?: number;
}

const KNOWN_EXT =
	'ts|tsx|js|jsx|mjs|cjs|py|sh|bash|md|mdx|json|yaml|yml|css|scss|html|go|rs|java|cs|rb|php|sql|toml|txt|xml|tf';

const FILE_WITH_LINE_RE = new RegExp(
	String.raw`^([A-Za-z0-9_./-]+\.(?:${KNOWN_EXT}))(?::(\d+)(?:-\d+)?|\s+(?:\(lines?\s+|\bline\s+)(\d+)(?:-\d+)?\)?)$`,
	'i',
);
const FILE_ONLY_RE = new RegExp(String.raw`^[A-Za-z0-9_./-]+\.(?:${KNOWN_EXT})$`, 'i');
const SYMBOL_CALL_RE = /^([A-Za-z_]\w{2,})\(\)$/;
const SNAKE_RE = /^[a-z][a-z0-9]*_[a-z0-9_]+$/;
const UPPER_SNAKE_RE = /^[A-Z][A-Z0-9_]{2,}$/;
const CAMEL_RE = /^[a-z]+[A-Z][A-Za-z0-9]*$/;
const PASCAL_RE = /^[A-Z][a-z]+[A-Z][A-Za-z0-9]*$/;

function isCodeSymbol(token: string): boolean {
	return SNAKE_RE.test(token) || UPPER_SNAKE_RE.test(token) || CAMEL_RE.test(token) || PASCAL_RE.test(token);
}

// Matches backtick spans OR unquoted file/line refs OR function calls OR snake_case/camelCase/PascalCase symbols.
const TOKEN_RE = new RegExp(
	'`([^`\\n]+)`|' +
		String.raw`(\b[\w./-]+\.(?:${KNOWN_EXT})(?::\d+(?:-\d+)?|\s+(?:\(lines?\s+\d+(?:-\d+)?\)|line\s+\d+(?:-\d+)?))\b)|` +
		String.raw`(\b[\w./-]+\.(?:${KNOWN_EXT})\b)|` +
		String.raw`(\b[A-Za-z_]\w{2,}\(\))|` +
		String.raw`(\b(?:[a-z][a-z0-9]*_[a-z0-9_]+|[A-Z][A-Z0-9_]{3,}|[a-z]+[A-Z][A-Za-z0-9]{2,}|[A-Z][a-z]+[A-Z][A-Za-z0-9]+)\b)`,
	'g',
);

export function formatInlineRefTitle(ref: ParsedInlineRef): string {
	if (ref.kind === 'symbol') {
		return `Jump to symbol ${ref.target}`;
	}
	return ref.line ? `Open ${ref.target}:${ref.line}` : `Open ${ref.target}`;
}

/**
 * Classifies an inline code token or matched phrase as a navigable file reference or symbol.
 * Returns `undefined` for plain words, flags (`--emit-inline`), extensions (`.json`), or URLs.
 */
export function classifyInlineReference(raw: string): ParsedInlineRef | undefined {
	const trimmed = raw.trim();
	if (!trimmed || trimmed.startsWith('http://') || trimmed.startsWith('https://') || trimmed.startsWith('--')) {
		return undefined;
	}
	if (trimmed.startsWith('.') && !trimmed.includes('/')) {
		return undefined;
	}
	const fileLine = FILE_WITH_LINE_RE.exec(trimmed);
	if (fileLine) {
		const lineNum = Number(fileLine[2] ?? fileLine[3]);
		return { kind: 'file', target: fileLine[1], line: Number.isSafeInteger(lineNum) ? lineNum : undefined };
	}
	if (FILE_ONLY_RE.test(trimmed)) {
		return { kind: 'file', target: trimmed };
	}
	const call = SYMBOL_CALL_RE.exec(trimmed);
	if (call) {
		return { kind: 'symbol', target: call[1] };
	}
	if (isCodeSymbol(trimmed)) {
		return { kind: 'symbol', target: trimmed };
	}
	return undefined;
}

function renderMatchedToken(
	key: number,
	backtickInner: string | undefined,
	rawToken: string,
	onNavigate: (ref: ParsedInlineRef) => void,
): React.ReactElement {
	const ref = classifyInlineReference(rawToken);
	if (ref) {
		return (
			<button
				key={key}
				type="button"
				className={`nav-ref-btn${backtickInner ? ' is-code' : ''}`}
				title={formatInlineRefTitle(ref)}
				onClick={e => {
					e.stopPropagation();
					onNavigate(ref);
				}}
			>
				{backtickInner ? <code>{backtickInner}</code> : rawToken}
			</button>
		);
	}
	if (backtickInner) {
		return <code key={key}>{backtickInner}</code>;
	}
	return <React.Fragment key={key}>{rawToken}</React.Fragment>;
}

/**
 * Renders prose with inline backtick code formatting and clickable navigation for file paths,
 * `file:line` references, and code symbols (functions, constants, classes, modules).
 */
export const NavigableText = ({
	text,
	contextPath,
}: {
	text: string;
	contextPath?: string;
}) => {
	const { navigateReference } = useContext(PullRequestContext);
	if (!text) {
		return null;
	}

	const parts: React.ReactNode[] = [];
	let lastIdx = 0;
	TOKEN_RE.lastIndex = 0;
	let match: RegExpExecArray | null;
	let keyIdx = 0;

	while ((match = TOKEN_RE.exec(text)) !== null) {
		if (match.index > lastIdx) {
			parts.push(text.slice(lastIdx, match.index));
		}
		const backtickInner = match[1];
		const rawToken = backtickInner ?? match[0];
		parts.push(
			renderMatchedToken(keyIdx++, backtickInner, rawToken, ref => {
				void navigateReference({ ...ref, contextPath });
			}),
		);
		lastIdx = match.index + match[0].length;
	}

	if (lastIdx < text.length) {
		parts.push(text.slice(lastIdx));
	}
	return <>{parts}</>;
};
