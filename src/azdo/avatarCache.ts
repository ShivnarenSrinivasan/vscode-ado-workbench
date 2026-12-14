import * as zlib from 'zlib';
import { WebApi } from 'azure-devops-node-api';
import * as vscode from 'vscode';
import Logger from '../common/logger';
import { isAzdoImageUrl, sniffImageMimeType } from '../common/markdownImages';

const ID = 'AvatarCache';
const MAX_IMAGE_CACHE_ENTRIES = 100;
const MAX_IMAGE_BYTES = 15 * 1024 * 1024;

// ADO avatar endpoints require authentication, but VS Code's comment UI and
// webviews fetch image URLs without credentials. We fetch avatars through the
// authenticated connection and hand out data: URIs instead.

// Module singleton kept in an object so functions mutate a property, not a top-level binding.
const state: { connection: WebApi | undefined } = { connection: undefined };
const cache = new Map<string, string>();
const rejectedUrls = new Set<string>();
const pending = new Map<string, Promise<string | undefined>>();
const imageCache = new Map<string, string>();
const imagePending = new Map<string, Promise<string | undefined>>();

export function initAvatarCache(conn: WebApi): void {
	state.connection = conn;
	cache.clear();
	rejectedUrls.clear();
	pending.clear();
	imageCache.clear();
	imagePending.clear();
}

const AVATAR_PALETTE = [
	'#2563eb',
	'#059669',
	'#7c3aed',
	'#d97706',
	'#dc2626',
	'#0891b2',
	'#4f46e5',
	'#be185d',
];

export function extractInitials(name: string | undefined): string {
	const cleaned = (name ?? '').trim();
	if (!cleaned) {
		return '?';
	}
	const base = cleaned.includes('@') ? cleaned.split('@', 1)[0] : cleaned;
	const parts = base.split(/[\s._-]+/).filter(Boolean);
	if (parts.length === 0) {
		return '?';
	}
	if (parts.length === 1) {
		return parts[0].slice(0, 2).toUpperCase();
	}
	return `${parts[0][0]}${parts.at(-1)![0]}`.toUpperCase();
}

function hashString(input: string): number {
	let hash = 0;
	for (const ch of input) {
		hash = (hash * 31 + ch.codePointAt(0)!) % 0x7f_ff_ff_ff;
	}
	return Math.abs(hash);
}

const initialsCache = new Map<string, string>();
const badgedAvatarCache = new Map<string, string>();

import { PrAvatarBadgeKind } from '../common/statusMeta';

export type AvatarStatusOverlay = Exclude<PrAvatarBadgeKind, 'none'>;

const OVERLAY_STYLE: Record<AvatarStatusOverlay, { bg: string; glyph: string }> = {
	draft: {
		bg: '#64748b',
		glyph:
			'<path d="M21.4 26.8l.7-2.5 3.6-3.6 1.8 1.8-3.6 3.6-2.5.7z" fill="#ffffff"/>',
	},
	approved: {
		bg: '#22c55e',
		glyph:
			'<path d="M21.2 24.4l2.1 2.1 4.1-4.3" fill="none" stroke="#ffffff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
	},
	approvedWithSuggestions: {
		bg: '#16a34a',
		glyph:
			'<path d="M20.6 24.6l1.7 1.7 3.3-3.5" fill="none" stroke="#ffffff" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>' +
			'<circle cx="27.3" cy="26.4" r="1.45" fill="#fde047"/>',
	},
	waiting: {
		bg: '#eab308',
		glyph:
			'<path d="M24.2 21.3v3.1l2.2 1.3" fill="none" stroke="#18181b" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>',
	},
	rejected: {
		bg: '#ef4444',
		glyph:
			'<path d="M21.8 21.8l4.8 4.8M26.6 21.8l-4.8 4.8" fill="none" stroke="#ffffff" stroke-width="2" stroke-linecap="round"/>',
	},
};

/**
 * Composites a crisp bottom-right circular Draft / reviewer-vote badge over any avatar `data:` URI
 * (photo or initials SVG) so TreeItem.iconPath carries both author identity and your review state.
 */
export function composeAvatarWithStatusBadge(avatarDataUri: string, status: AvatarStatusOverlay): string {
	const cacheKey = `${status}:${avatarDataUri}`;
	const hit = badgedAvatarCache.get(cacheKey);
	if (hit) {
		return hit;
	}
	const style = OVERLAY_STYLE[status];
	const svg =
		'<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">' +
		'<defs><clipPath id="av"><circle cx="15" cy="15" r="14"/></clipPath></defs>' +
		`<image href="${avatarDataUri}" x="1" y="1" width="28" height="28" preserveAspectRatio="xMidYMid slice" clip-path="url(#av)"/>` +
		`<circle cx="24.2" cy="24.2" r="7.2" fill="${style.bg}" stroke="#1e1e1e" stroke-width="1.8"/>` +
		style.glyph +
		'</svg>';
	const dataUri = `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
	if (badgedAvatarCache.size > 400) {
		badgedAvatarCache.clear();
	}
	badgedAvatarCache.set(cacheKey, dataUri);
	return dataUri;
}

/**
 * Generates a crisp circular SVG `data:` URI showing the user's initials on a deterministic
 * background color, used whenever a user has no custom Azure DevOps photo.
 */
export function generateInitialsAvatarDataUri(name: string | undefined): string {
	const key = (name ?? '').trim().toLowerCase() || '?';
	const hit = initialsCache.get(key);
	if (hit) {
		return hit;
	}
	const initials = extractInitials(name);
	const bg = AVATAR_PALETTE[hashString(key) % AVATAR_PALETTE.length];
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32"><circle cx="16" cy="16" r="16" fill="${bg}"/><text x="16" y="16" dy="0.35em" text-anchor="middle" fill="#ffffff" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,sans-serif" font-size="13" font-weight="600">${initials}</text></svg>`;
	const dataUri = `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
	initialsCache.set(key, dataUri);
	return dataUri;
}

function paethPredictor(a: number, b: number, c: number): number {
	const p = a + b - c;
	const pa = Math.abs(p - a);
	const pb = Math.abs(p - b);
	const pc = Math.abs(p - c);
	if (pa <= pb && pa <= pc) {
		return a;
	}
	return pb <= pc ? b : c;
}

function reconstructByte(filter: number, x: number, a: number, b: number, c: number): number {
	switch (filter) {
		case 1:
			return (x + a) & 0xff;
		case 2:
			return (x + b) & 0xff;
		case 3:
			return (x + ((a + b) >> 1)) & 0xff;
		case 4:
			return (x + paethPredictor(a, b, c)) & 0xff;
		default:
			return x;
	}
}

function unfilterScanline(
	filter: number,
	raw: Uint8Array,
	rawOffset: number,
	out: Uint8Array,
	prev: Uint8Array | undefined,
	stride: number,
	bpp: number,
): void {
	for (let i = 0; i < stride; i++) {
		const a = i >= bpp ? out[i - bpp] : 0;
		const b = prev ? prev[i] : 0;
		const c = prev && i >= bpp ? prev[i - bpp] : 0;
		out[i] = reconstructByte(filter, raw[rawOffset + i], a, b, c);
	}
}

function isPaletteGrayscale(plte: Buffer): boolean {
	for (let i = 0; i + 2 < plte.length; i += 3) {
		const r = plte[i];
		const g = plte[i + 1];
		const b = plte[i + 2];
		if (Math.abs(r - g) > 4 || Math.abs(g - b) > 4) {
			return false;
		}
	}
	return plte.length >= 3;
}

function inspectScanline(row: Uint8Array, width: number, bpp: number): { opaque: number; flat: number } | undefined {
	let opaque = 0;
	let flat = 0;
	for (let x = 0; x < width; x++) {
		const off = x * bpp;
		const alpha = bpp === 4 ? row[off + 3] : 255;
		if (alpha >= 16) {
			opaque++;
			const r = row[off];
			const g = row[off + 1];
			const b = row[off + 2];
			if (Math.abs(r - g) > 4 || Math.abs(g - b) > 4) {
				return undefined;
			}
			if (r >= 230 || (r >= 95 && r <= 205)) {
				flat++;
			}
		}
	}
	return { opaque, flat };
}

function isRgbaSilhouette(idat: Buffer, width: number, height: number, bpp: number): boolean {
	try {
		const inflated = zlib.inflateSync(idat);
		const stride = width * bpp;
		if (inflated.length < height * (stride + 1)) {
			return false;
		}
		let prev: Uint8Array | undefined;
		let opaquePixels = 0;
		let flatLightOrGray = 0;

		for (let y = 0; y < height; y++) {
			const rowStart = y * (stride + 1);
			const row = new Uint8Array(stride);
			unfilterScanline(inflated[rowStart], inflated, rowStart + 1, row, prev, stride, bpp);
			prev = row;

			const stats = inspectScanline(row, width, bpp);
			if (!stats) {
				return false;
			}
			opaquePixels += stats.opaque;
			flatLightOrGray += stats.flat;
		}

		return opaquePixels > 0 && flatLightOrGray / opaquePixels >= 0.85;
	} catch {
		return false;
	}
}

function extractPngChunks(buf: Buffer): { plteChunk?: Buffer; idatChunks: Buffer[] } {
	const idatChunks: Buffer[] = [];
	let plteChunk: Buffer | undefined;
	let pos = 8;
	while (pos + 12 <= buf.length) {
		const length = buf.readUInt32BE(pos);
		const type = buf.toString('ascii', pos + 4, pos + 8);
		const dataStart = pos + 8;
		const dataEnd = dataStart + length;
		if (dataEnd > buf.length) {
			break;
		}
		if (type === 'IEND') {
			return { plteChunk, idatChunks };
		}
		if (type === 'PLTE') {
			plteChunk = buf.subarray(dataStart, dataEnd);
		} else if (type === 'IDAT') {
			idatChunks.push(buf.subarray(dataStart, dataEnd));
		}
		pos = dataEnd + 4;
	}
	return { plteChunk, idatChunks };
}

// Detects Azure DevOps's default gray person silhouette regardless of PNG encoding (grayscale,
// indexed palette, RGB, or RGBA) so we fall back to colored initials SVGs instead.
export function isLikelyDefaultSilhouettePng(buf: Buffer): boolean {
	if (buf.length < 26) {
		return true;
	}
	const isPng = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
	if (!isPng) {
		return false;
	}
	const width = buf.readUInt32BE(16);
	const height = buf.readUInt32BE(20);
	const bitDepth = buf[24];
	const colorType = buf[25];
	if (colorType === 0 || colorType === 4) {
		return true;
	}
	if (bitDepth !== 8 || width === 0 || height === 0 || width > 256 || height > 256) {
		return false;
	}

	const { plteChunk, idatChunks } = extractPngChunks(buf);
	if (colorType === 3 && plteChunk) {
		return isPaletteGrayscale(plteChunk);
	}
	if ((colorType === 2 || colorType === 6) && idatChunks.length > 0) {
		return isRgbaSilhouette(Buffer.concat(idatChunks), width, height, colorType === 6 ? 4 : 3);
	}
	return false;
}

export function getCachedAvatar(url: string | undefined): string | undefined {
	if (!url || url.startsWith('data:')) {
		return url;
	}
	if (rejectedUrls.has(url)) {
		return undefined;
	}
	const hit = cache.get(url);
	if (!hit) {
		void fetchAvatarAsDataUri(url);
	}
	return hit;
}

export async function fetchAvatarAsDataUri(url: string | undefined): Promise<string | undefined> {
	if (!url || rejectedUrls.has(url)) {
		return undefined;
	}
	if (url.startsWith('data:')) {
		return url;
	}
	const hit = cache.get(url);
	if (hit) {
		return hit;
	}
	if (!state.connection) {
		return undefined;
	}
	let inflight = pending.get(url);
	if (!inflight) {
		inflight = (async () => {
			try {
				const res = await state.connection!.rest.client.get(url);
				if (res.message.statusCode !== 200) {
					Logger.debug(`Avatar fetch failed (${res.message.statusCode}): ${url}`, ID);
					return;
				}
				const chunks: Buffer[] = [];
				for await (const chunk of res.message) {
					chunks.push(chunk as Buffer);
				}
				const buf = Buffer.concat(chunks);
				if (buf.length === 0 || isLikelyDefaultSilhouettePng(buf)) {
					rejectedUrls.add(url);
					return;
				}
				const contentType = (res.message.headers['content-type'] as string | undefined) ?? 'image/png';
				const dataUri = `data:${contentType};base64,${buf.toString('base64')}`;
				cache.set(url, dataUri);
				return dataUri;
			} catch (e) {
				Logger.debug(`Avatar fetch error for ${url}: ${e}`, ID);
				return;
			} finally {
				pending.delete(url);
			}
		})();
		pending.set(url, inflight);
	}
	return inflight;
}

/**
 * Fetch an Azure DevOps-hosted image (e.g. a PR attachment or work-item attachment) using the
 * authenticated ADO connection and return a `data:` URI suitable for webview `<img>` rendering.
 * Refuses non-ADO hosts so the Bearer token is never sent to third-party URLs, rejects HTML auth
 * redirects, and sniffs MIME types when ADO serves `application/octet-stream`.
 */
export async function fetchAuthenticatedImageAsDataUri(url: string | undefined): Promise<string | undefined> {
	if (!url) {
		return undefined;
	}
	if (url.startsWith('data:image/')) {
		return url;
	}
	if (!state.connection || !isAzdoImageUrl(url, state.connection.serverUrl)) {
		return undefined;
	}
	const hit = imageCache.get(url);
	if (hit) {
		return hit;
	}
	let inflight = imagePending.get(url);
	if (!inflight) {
		inflight = (async () => {
			try {
				const res = await state.connection!.rest.client.get(url);
				if (res.message.statusCode !== 200) {
					Logger.debug(`Image fetch failed (${res.message.statusCode}): ${url}`, ID);
					return;
				}
				const rawHeader = (res.message.headers['content-type'] as string | undefined) ?? '';
				const headerMime = rawHeader.split(';', 1)[0].trim().toLowerCase();
				if (headerMime === 'text/html') {
					Logger.debug(`Image fetch returned text/html (likely auth redirect): ${url}`, ID);
					return;
				}
				const chunks: Buffer[] = [];
				let totalBytes = 0;
				for await (const chunk of res.message) {
					const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
					totalBytes += buf.length;
					if (totalBytes > MAX_IMAGE_BYTES) {
						Logger.debug(`Image fetch exceeded ${MAX_IMAGE_BYTES} bytes: ${url}`, ID);
						res.message.destroy();
						return;
					}
					chunks.push(buf);
				}
				const body = Buffer.concat(chunks);
				const mime = headerMime.startsWith('image/') ? headerMime : sniffImageMimeType(body, url);
				if (!mime) {
					Logger.debug(`Image fetch could not determine image MIME type (${rawHeader || 'none'}): ${url}`, ID);
					return;
				}
				const dataUri = `data:${mime};base64,${body.toString('base64')}`;
				if (imageCache.size >= MAX_IMAGE_CACHE_ENTRIES) {
					const oldestKey = imageCache.keys().next().value;
					if (oldestKey !== undefined) {
						imageCache.delete(oldestKey);
					}
				}
				imageCache.set(url, dataUri);
				return dataUri;
			} catch (e) {
				Logger.debug(`Image fetch error for ${url}: ${e}`, ID);
				return;
			} finally {
				imagePending.delete(url);
			}
		})();
		imagePending.set(url, inflight);
	}
	return inflight;
}

export function getAvatarIconUri(url: string | undefined, appendQuery?: string): vscode.Uri | undefined {
	if (!url) {
		return undefined;
	}
	const resolved = getCachedAvatar(url) ?? url;
	if (resolved.startsWith('data:')) {
		return vscode.Uri.parse(resolved);
	}
	return vscode.Uri.parse(appendQuery ? `${resolved}${appendQuery}` : resolved);
}

const AVATAR_KEYS = new Set(['avatarUrl', 'imageUrl']);
const AVATAR_HREF_PATTERN = /GraphProfile|MemberAvatars|identityImage/i;

export async function resolveAvatarsDeep(value: any, depth: number = 12, seen?: Set<any>): Promise<void> {
	if (!value || typeof value !== 'object' || depth <= 0) {
		return;
	}
	seen ??= new Set();
	if (seen.has(value)) {
		return;
	}
	seen.add(value);
	if (Array.isArray(value)) {
		await Promise.all(value.map(v => resolveAvatarsDeep(v, depth - 1, seen)));
		return;
	}
	const tasks: Promise<void>[] = [];
	for (const [key, v] of Object.entries(value)) {
		if (typeof v === 'string') {
			const isAvatarKey = AVATAR_KEYS.has(key) || (key === 'href' && AVATAR_HREF_PATTERN.test(v));
			if (isAvatarKey && /^https?:/i.test(v)) {
				tasks.push(
					fetchAvatarAsDataUri(v).then(dataUri => {
						if (dataUri) {
							value[key] = dataUri;
						} else {
							const fallbackName =
								(typeof value.name === 'string' && value.name) ||
								(typeof value.displayName === 'string' && value.displayName) ||
								(typeof value.uniqueName === 'string' && value.uniqueName) ||
								undefined;
							if (fallbackName) {
								value[key] = generateInitialsAvatarDataUri(fallbackName);
							}
						}
					}),
				);
			}
		} else if (v && typeof v === 'object') {
			tasks.push(resolveAvatarsDeep(v, depth - 1, seen));
		}
	}
	await Promise.all(tasks);
}
