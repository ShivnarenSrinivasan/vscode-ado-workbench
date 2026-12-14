/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as React from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';

const ALLOWED_TAGS = new Set([
	'a',
	'b',
	'blockquote',
	'br',
	'code',
	'del',
	'details',
	'div',
	'em',
	'h1',
	'h2',
	'h3',
	'h4',
	'h5',
	'h6',
	'hr',
	'i',
	'img',
	'li',
	'ol',
	'p',
	'pre',
	's',
	'span',
	'strong',
	'sub',
	'summary',
	'sup',
	'table',
	'tbody',
	'td',
	'th',
	'thead',
	'tr',
	'u',
	'ul',
]);

const ALLOWED_ATTRS: Record<string, Set<string>> = {
	a: new Set(['href', 'title']),
	img: new Set(['src', 'alt', 'title', 'width', 'height']),
	td: new Set(['colspan', 'rowspan']),
	th: new Set(['colspan', 'rowspan']),
	details: new Set(['open']),
};

function isSafeUrl(url: string, allowDataImage = false): boolean {
	const trimmed = url.trim().toLowerCase();
	if (!trimmed) {
		return false;
	}
	if (trimmed.startsWith('http://') || trimmed.startsWith('https://') || trimmed.startsWith('mailto:')) {
		return true;
	}
	if (allowDataImage && trimmed.startsWith('data:image/')) {
		return true;
	}
	return false;
}

const BLOCKED_TAGS = new Set(['script', 'style', 'iframe', 'object', 'embed']);

function isAllowedAttributeValue(name: string, value: string): boolean {
	if (name === 'href') {
		return isSafeUrl(value, false);
	}
	if (name === 'src') {
		return isSafeUrl(value, true);
	}
	return true;
}

function copyAllowedAttributes(srcEl: HTMLElement, dstEl: HTMLElement, tag: string): void {
	const allowed = ALLOWED_ATTRS[tag];
	if (allowed) {
		for (const attr of srcEl.attributes) {
			const name = attr.name.toLowerCase();
			if (allowed.has(name) && isAllowedAttributeValue(name, attr.value)) {
				dstEl.setAttribute(name, attr.value);
			}
		}
	}
	if (tag === 'a' && dstEl.getAttribute('href')) {
		dstEl.setAttribute('rel', 'noopener noreferrer');
	}
}

function cleanDomNode(doc: Document, node: ChildNode) {
	if (node.nodeType === Node.TEXT_NODE) {
		return doc.createTextNode(node.textContent ?? '');
	}
	if (node.nodeType !== Node.ELEMENT_NODE) {
		return null;
	}
	const el = node as HTMLElement;
	const tag = el.tagName.toLowerCase();
	if (BLOCKED_TAGS.has(tag)) {
		return null;
	}
	if (!ALLOWED_TAGS.has(tag)) {
		const frag = doc.createDocumentFragment();
		for (const child of el.childNodes) {
			const cleaned = cleanDomNode(doc, child);
			if (cleaned) {
				frag.append(cleaned);
			}
		}
		return frag;
	}
	const out = doc.createElement(tag);
	copyAllowedAttributes(el, out, tag);
	for (const child of el.childNodes) {
		const cleaned = cleanDomNode(doc, child);
		if (cleaned) {
			out.append(cleaned);
		}
	}
	return out;
}

/** DOM-based allowlist sanitizer that strips scripts, event handlers, and unsafe URLs. */
export function sanitizeHtml(rawHtml: string): string {
	if (!rawHtml) {
		return '';
	}
	const parser = new DOMParser();
	const doc = parser.parseFromString(rawHtml, 'text/html');
	const container = doc.createElement('div');
	for (const child of doc.body.childNodes) {
		const cleaned = cleanDomNode(doc, child);
		if (cleaned) {
			container.append(cleaned);
		}
	}
	return container.getHTML();
}

export interface RichHtmlRendererProps {
	readonly html: string;
	readonly fetchImage?: (url: string) => Promise<{ dataUri?: string }>;
	readonly placeholder?: string;
}

const imageCache = new Map<string, string>();

async function hydrateImageElement(
	img: HTMLImageElement,
	fetchImage: (url: string) => Promise<{ dataUri?: string }>,
	isCancelled: () => boolean,
): Promise<void> {
	const src = img.getAttribute('src') ?? '';
	if (!src || src.startsWith('data:')) {
		return;
	}
	const cached = imageCache.get(src);
	if (cached) {
		img.src = cached;
		return;
	}
	try {
		const res = await fetchImage(src);
		if (isCancelled() || !res?.dataUri) {
			return;
		}
		imageCache.set(src, res.dataUri);
		img.src = res.dataUri;
	} catch {
		// Keep original src if proxy fetch fails.
	}
}

export function RichHtmlRenderer({ html, fetchImage, placeholder }: RichHtmlRendererProps) {
	const containerRef = useRef<HTMLDivElement | null>(null);
	const sanitized = useMemo(() => sanitizeHtml(html), [html]);

	useEffect(() => {
		const root = containerRef.current;
		if (!root || !fetchImage) {
			return;
		}
		let cancelled = false;
		const isCancelled = () => cancelled;
		for (const img of root.querySelectorAll('img')) {
			void hydrateImageElement(img, fetchImage, isCancelled);
		}
		return () => {
			cancelled = true;
		};
	}, [sanitized, fetchImage]);

	if (!sanitized.trim()) {
		return <div className="rich-html-placeholder text-muted">{placeholder ?? 'None'}</div>;
	}
	return <div ref={containerRef} className="rich-html-content" dangerouslySetInnerHTML={{ __html: sanitized }} />;
}

export interface RichHtmlEditorProps {
	readonly initialHtml: string;
	readonly onSave: (sanitizedHtml: string) => Promise<void> | void;
	readonly onCancel: () => void;
}

/**
 * Lightweight sanitized WYSIWYG editor for HTML-backed ADO Work Item fields so existing HTML
 * (paragraphs, lists, links, inline formatting) is edited cleanly without lossy HTML->Markdown conversion.
 */
export function RichHtmlEditor({ initialHtml, onSave, onCancel }: RichHtmlEditorProps) {
	const editorRef = useRef<HTMLDivElement | null>(null);
	const [saving, setSaving] = useState(false);

	useEffect(() => {
		if (!editorRef.current) {
			return;
		}
		editorRef.current.innerHTML = sanitizeHtml(initialHtml);
		editorRef.current.focus();
	}, [initialHtml]);

	const exec = (cmd: string, value?: string) => {
		editorRef.current?.focus();
		document.execCommand(cmd, false, value);
	};

	const handleSave = async () => {
		setSaving(true);
		try {
			const clean = sanitizeHtml(editorRef.current?.getHTML() ?? '');
			await onSave(clean);
		} finally {
			setSaving(false);
		}
	};

	return (
		<div className="rich-html-editor">
			<div className="rich-html-toolbar">
				<button type="button" title="Bold" onClick={() => exec('bold')}>
					<strong>B</strong>
				</button>
				<button type="button" title="Italic" onClick={() => exec('italic')}>
					<em>I</em>
				</button>
				<button type="button" title="Bullet list" onClick={() => exec('insertUnorderedList')}>
					• List
				</button>
				<button type="button" title="Numbered list" onClick={() => exec('insertOrderedList')}>
					1. List
				</button>
				<button type="button" title="Inline code" onClick={() => exec('formatBlock', 'pre')}>
					&lt;/&gt;
				</button>
			</div>
			<div ref={editorRef} className="rich-html-editable" contentEditable suppressContentEditableWarning />
			<div className="rich-html-actions">
				<button type="button" className="secondary" disabled={saving} onClick={onCancel}>
					Cancel
				</button>
				<button type="button" disabled={saving} onClick={() => void handleSave()}>
					{saving ? 'Saving…' : 'Save'}
				</button>
			</div>
		</div>
	);
}
