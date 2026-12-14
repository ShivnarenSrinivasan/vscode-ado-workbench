/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

interface MdastNode {
	type: string;
	value?: string;
	children?: MdastNode[];
	data?: {
		hName?: string;
		hProperties?: Record<string, unknown>;
	};
}

const FONT_OPEN_RE = /^<font\s+color=["']([a-z]{3,24}|#[0-9a-f]{3,6})["']\s*>$/i;
const FONT_CLOSE_RE = /^<\/font\s*>$/i;
const FONT_INLINE_RE = /^<font\s+color=["']([a-z]{3,24}|#[0-9a-f]{3,6})["']\s*>([^<]*)<\/font\s*>$/i;
const DETAILS_OPEN_RE = /^<details(\s+open)?\s*>$/i;
const DETAILS_OPEN_WITH_SUMMARY_RE = /^<details(\s+open)?\s*>\s*<summary>([^<]*(?:<(?!\/summary>)[^<]*)*)<\/summary>$/is;
const SUMMARY_ONLY_RE = /^<summary>([^<]*(?:<(?!\/summary>)[^<]*)*)<\/summary>$/is;
const DETAILS_CLOSE_RE = /^<\/details\s*>$/i;
const BR_RE = /^<br\s*\/?>$/i;

function decodeBasicEntities(text: string): string {
	return text
		.replaceAll('&#9679;', '●')
		.replaceAll('&amp;', '&')
		.replaceAll('&lt;', '<')
		.replaceAll('&gt;', '>')
		.replaceAll('&quot;', '"');
}

function stripInlineTags(text: string): string {
	return decodeBasicEntities(text.replaceAll(/<\/?(?:strong|b|em|i|code)>/gi, ''));
}

function findFontCloseIndex(children: MdastNode[], startIdx: number): number {
	for (let j = startIdx + 1; j < children.length; j++) {
		const n = children[j];
		if (n.type === 'html' && typeof n.value === 'string' && FONT_CLOSE_RE.test(n.value.trim())) {
			return j;
		}
	}
	return -1;
}

function tryTransformInlineHtml(children: MdastNode[], idx: number): { node: MdastNode; nextIdx: number } | undefined {
	const raw = children[idx];
	if (raw.type !== 'html' || typeof raw.value !== 'string') {
		return undefined;
	}
	const val = raw.value.trim();
	const inlineFont = FONT_INLINE_RE.exec(val);
	if (inlineFont) {
		return {
			node: {
				type: 'adoColorSpan',
				data: { hName: 'span', hProperties: { style: `color: ${inlineFont[1]}` } },
				children: [{ type: 'text', value: decodeBasicEntities(inlineFont[2]) }],
			},
			nextIdx: idx + 1,
		};
	}
	const openFont = FONT_OPEN_RE.exec(val);
	if (openFont) {
		const closeIdx = findFontCloseIndex(children, idx);
		if (closeIdx !== -1) {
			return {
				node: {
					type: 'adoColorSpan',
					data: { hName: 'span', hProperties: { style: `color: ${openFont[1]}` } },
					children: transformInlineChildren(children.slice(idx + 1, closeIdx)),
				},
				nextIdx: closeIdx + 1,
			};
		}
	}
	if (BR_RE.test(val)) {
		return { node: { type: 'break' }, nextIdx: idx + 1 };
	}
	return undefined;
}

function transformInlineChildren(children: MdastNode[]): MdastNode[] {
	const out: MdastNode[] = [];
	let i = 0;
	while (i < children.length) {
		const transformed = tryTransformInlineHtml(children, i);
		if (transformed) {
			out.push(transformed.node);
			i = transformed.nextIdx;
			continue;
		}
		const node = children[i];
		if (node.children) {
			node.children = transformNodeChildren(node.children);
		}
		out.push(node);
		i++;
	}
	return out;
}

function parseDetailsOpen(val: string): { isOpen: boolean; summaryText: string } | undefined {
	const withSummary = DETAILS_OPEN_WITH_SUMMARY_RE.exec(val);
	if (withSummary) {
		return { isOpen: Boolean(withSummary[1]), summaryText: stripInlineTags(withSummary[2]) };
	}
	const bare = DETAILS_OPEN_RE.exec(val);
	if (bare) {
		return { isOpen: Boolean(bare[1]), summaryText: '' };
	}
	return undefined;
}

function findMatchingDetailsClose(children: MdastNode[], openIdx: number): number {
	let depth = 0;
	for (let j = openIdx + 1; j < children.length; j++) {
		const cur = children[j];
		if (cur.type !== 'html' || typeof cur.value !== 'string') {
			continue;
		}
		const trimmed = cur.value.trim();
		if (parseDetailsOpen(trimmed)) {
			depth++;
		} else if (DETAILS_CLOSE_RE.test(trimmed)) {
			if (depth === 0) {
				return j;
			}
			depth--;
		}
	}
	return -1;
}

function tryTransformDetailsBlock(children: MdastNode[], idx: number): { node: MdastNode; nextIdx: number } | undefined {
	const raw = children[idx];
	if (raw.type !== 'html' || typeof raw.value !== 'string') {
		return undefined;
	}
	const parsed = parseDetailsOpen(raw.value.trim());
	if (!parsed) {
		return undefined;
	}
	const closeIdx = findMatchingDetailsClose(children, idx);
	if (closeIdx === -1) {
		return undefined;
	}
	let { summaryText } = parsed;
	let bodyStart = idx + 1;
	if (!summaryText && bodyStart < closeIdx) {
		const next = children[bodyStart];
		if (next.type === 'html' && typeof next.value === 'string') {
			const sm = SUMMARY_ONLY_RE.exec(next.value.trim());
			if (sm) {
				summaryText = stripInlineTags(sm[1]);
				bodyStart++;
			}
		}
	}
	const detailsChildren: MdastNode[] = [];
	if (summaryText) {
		detailsChildren.push({
			type: 'adoSummary',
			data: { hName: 'summary' },
			children: [{ type: 'text', value: summaryText }],
		});
	}
	detailsChildren.push(...transformNodeChildren(children.slice(bodyStart, closeIdx)));
	return {
		node: {
			type: 'adoDetails',
			data: { hName: 'details', hProperties: parsed.isOpen ? { open: true } : {} },
			children: detailsChildren,
		},
		nextIdx: closeIdx + 1,
	};
}

function transformNodeChildren(children: MdastNode[]): MdastNode[] {
	const blockOut: MdastNode[] = [];
	let i = 0;
	while (i < children.length) {
		const details = tryTransformDetailsBlock(children, i);
		if (details) {
			blockOut.push(details.node);
			i = details.nextIdx;
			continue;
		}
		blockOut.push(children[i]);
		i++;
	}
	return transformInlineChildren(blockOut);
}

function applySafeAdoHtml(tree: MdastNode): void {
	if (tree.children) {
		tree.children = transformNodeChildren(tree.children);
	}
}

/**
 * Remark plugin that safely converts the narrow Azure DevOps PR Markdown HTML subset
 * (`<font color="...">`, `<details>`/`<summary>`, `<br>`) into native HAST nodes without
 * enabling arbitrary raw HTML or XSS.
 */
export function remarkSafeAdoHtml() {
	return applySafeAdoHtml;
}
