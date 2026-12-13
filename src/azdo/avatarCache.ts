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
const pending = new Map<string, Promise<string | undefined>>();
const imageCache = new Map<string, string>();
const imagePending = new Map<string, Promise<string | undefined>>();

export function initAvatarCache(conn: WebApi): void {
	state.connection = conn;
	cache.clear();
	pending.clear();
	imageCache.clear();
	imagePending.clear();
}

export function getCachedAvatar(url: string | undefined): string | undefined {
	if (!url || url.startsWith('data:')) {
		return url;
	}
	const hit = cache.get(url);
	if (!hit) {
		void fetchAvatarAsDataUri(url);
	}
	return hit;
}

export async function fetchAvatarAsDataUri(url: string | undefined): Promise<string | undefined> {
	if (!url) {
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
				const contentType = (res.message.headers['content-type'] as string | undefined) ?? 'image/png';
				const dataUri = `data:${contentType};base64,${Buffer.concat(chunks).toString('base64')}`;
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
