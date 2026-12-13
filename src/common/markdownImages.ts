/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Pure helpers for normalizing and validating markdown images in Azure DevOps PR descriptions and
// comments. Intentionally free of `vscode` and Node-only imports so it can be shared between the
// extension host, webworker host, and React webviews.

const SIZE_MARKER = '__azdo_size=';
const SIZE_SUFFIX_REGEX = /[#;]__azdo_size=(\d*)x(\d*)$/;

// Split markdown into fenced code blocks, inline code spans, and plain prose so image normalization
// never mutates code examples.
const CODE_OR_TEXT_REGEX = /(```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]+`)/g;

// Azure DevOps Flavored Markdown image resize syntax: `![alt](https://... =400x300)`, `=400x`, `=x300`, `=400`.
const ADO_RESIZED_IMAGE_REGEX = /!\[([^\]]*)\]\((\S+?)\s+=(\d*)(?:x(\d*))?\)/g;

// HTML <img> tags (single-line or multiline). Attributes are parsed individually below.
const HTML_IMG_TAG_REGEX = /<img\b([^>]*)>/gi;

// Attribute parser for double-quoted, single-quoted, or unquoted HTML attributes.
const HTML_ATTR_REGEX = /\b([a-zA-Z][\w-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`/]+))/g;

const SAFE_IMAGE_URL_REGEX = /^(?:https?:\/\/|data:image\/)/i;

const EXTENSION_TO_MIME: Record<string, string> = {
	'.png': 'image/png',
	'.jpg': 'image/jpeg',
	'.jpeg': 'image/jpeg',
	'.gif': 'image/gif',
	'.webp': 'image/webp',
	'.bmp': 'image/bmp',
	'.svg': 'image/svg+xml',
	'.ico': 'image/x-icon',
};

function appendSizeMarker(url: string, width?: string, height?: string): string {
	const w = width && /^\d+$/.test(width) ? width : '';
	const h = height && /^\d+$/.test(height) ? height : '';
	if (!w && !h) {
		return url;
	}
	const separator = url.includes('#') ? ';' : '#';
	return `${url}${separator}${SIZE_MARKER}${w}x${h}`;
}

function escapeMarkdownAlt(alt: string): string {
	return alt.replaceAll('[', String.raw`\[`).replaceAll(']', String.raw`\]`);
}

function normalizeProseImages(prose: string): string {
	const withAdoResized = prose.replaceAll(
		ADO_RESIZED_IMAGE_REGEX,
		(_full: string, alt: string, url: string, width: string, height: string | undefined) => {
			if (!width && !height) {
				return _full;
			}
			return `![${alt}](${appendSizeMarker(url, width, height)})`;
		},
	);

	return withAdoResized.replaceAll(HTML_IMG_TAG_REGEX, (full: string, rawAttrs: string) => {
		const attrs = new Map<string, string>();
		for (const match of rawAttrs.matchAll(HTML_ATTR_REGEX)) {
			const name = match[1].toLowerCase();
			const value = match[2] ?? match[3] ?? match[4] ?? '';
			attrs.set(name, value);
		}
		const src = attrs.get('src')?.trim();
		if (!src || !SAFE_IMAGE_URL_REGEX.test(src)) {
			return full;
		}
		const alt = escapeMarkdownAlt(attrs.get('alt') ?? '');
		const title = attrs.get('title');
		const urlWithSize = appendSizeMarker(src, attrs.get('width')?.trim(), attrs.get('height')?.trim());
		return title ? `![${alt}](${urlWithSize} "${title.replaceAll('"', "'")}")` : `![${alt}](${urlWithSize})`;
	});
}

/**
 * Normalize Azure DevOps image syntax (`![alt](url =WxH)`) and safe HTML `<img>` tags into standard
 * CommonMark image syntax that `react-markdown` can render, while leaving fenced and inline code
 * untouched.
 */
export function normalizeMarkdownImages(markdown: string): string {
	if (!markdown) {
		return markdown;
	}
	return markdown
		.split(CODE_OR_TEXT_REGEX)
		.map((segment, index) => (index % 2 === 1 ? segment : normalizeProseImages(segment)))
		.join('');
}

export interface DecodedImageSrc {
	src: string;
	width?: number;
	height?: number;
}

/**
 * Strip the internal size suffix appended by {@link normalizeMarkdownImages} and return the clean
 * image URL along with any parsed pixel dimensions.
 */
export function decodeImageSize(rawSrc: string): DecodedImageSrc {
	const match = SIZE_SUFFIX_REGEX.exec(rawSrc);
	if (!match) {
		return { src: rawSrc, width: undefined, height: undefined };
	}
	const width = match[1] ? Number(match[1]) : undefined;
	const height = match[2] ? Number(match[2]) : undefined;
	return {
		src: rawSrc.slice(0, match.index),
		width: width && width > 0 ? width : undefined,
		height: height && height > 0 ? height : undefined,
	};
}

/**
 * True when `url` is an HTTPS Azure DevOps URL that requires authenticated fetching (and is safe
 * to send the ADO Bearer token to). Never matches non-HTTPS URLs or spoofed domains.
 */
export function isAzdoImageUrl(url: string | undefined, serverUrl?: string): boolean {
	if (!url) {
		return false;
	}
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		return false;
	}
	if (parsed.protocol !== 'https:') {
		return false;
	}
	const host = parsed.hostname.toLowerCase();
	if (host === 'dev.azure.com' || host.endsWith('.dev.azure.com') || host.endsWith('.visualstudio.com')) {
		return true;
	}
	if (serverUrl) {
		try {
			const serverParsed = new URL(serverUrl);
			if (serverParsed.protocol === 'https:' && serverParsed.hostname.toLowerCase() === host) {
				return true;
			}
		} catch {
			// Ignore malformed serverUrl.
		}
	}
	return false;
}

function decodeAsciiPrefix(bytes: Uint8Array, maxLen: number): string {
	const len = Math.min(bytes.length, maxLen);
	let out = '';
	for (let i = 0; i < len; i++) {
		out += String.fromCodePoint(bytes[i]);
	}
	return out;
}

function sniffBinaryImageMagic(bytes: Uint8Array): string | undefined {
	if (bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
		return 'image/png';
	}
	if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
		return 'image/jpeg';
	}
	if (bytes.length >= 4 && decodeAsciiPrefix(bytes, 4) === 'GIF8') {
		return 'image/gif';
	}
	if (
		bytes.length >= 12 &&
		decodeAsciiPrefix(bytes.subarray(0, 4), 4) === 'RIFF' &&
		decodeAsciiPrefix(bytes.subarray(8, 12), 4) === 'WEBP'
	) {
		return 'image/webp';
	}
	if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
		return 'image/bmp';
	}
	return undefined;
}

function mimeFromUrlExtension(url: string | undefined): string | undefined {
	if (!url) {
		return undefined;
	}
	try {
		const pathname = new URL(url).pathname.toLowerCase();
		for (const [ext, mime] of Object.entries(EXTENSION_TO_MIME)) {
			if (pathname.endsWith(ext)) {
				return mime;
			}
		}
	} catch {
		// Ignore malformed URL.
	}
	return undefined;
}

/**
 * Sniff an image MIME type from raw response bytes (with URL-extension fallback). Rejects HTML
 * responses so an unauthenticated sign-in redirect is never turned into a broken `data:` image URI.
 */
export function sniffImageMimeType(bytes: Uint8Array, url?: string): string | undefined {
	const binaryMime = sniffBinaryImageMagic(bytes);
	if (binaryMime) {
		return binaryMime;
	}

	const head = decodeAsciiPrefix(bytes, 512).trimStart().toLowerCase();
	if (head.startsWith('<!doctype html') || head.startsWith('<html')) {
		return undefined;
	}
	if (head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg'))) {
		return 'image/svg+xml';
	}

	return mimeFromUrlExtension(url);
}
