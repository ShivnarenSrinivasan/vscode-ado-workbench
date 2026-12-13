/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { strict as assert } from 'assert';
import {
	decodeImageSize,
	isAzdoImageUrl,
	normalizeMarkdownImages,
	sniffImageMimeType,
} from '../../common/markdownImages';

describe('markdownImages', () => {
	describe('normalizeMarkdownImages', () => {
		it('leaves standard markdown images unchanged', () => {
			const md = 'Look: ![shot](https://dev.azure.com/org/proj/_apis/git/repositories/r/pullRequests/1/attachments/a.png)';
			assert.equal(normalizeMarkdownImages(md), md);
		});

		it('normalizes Azure DevOps =WxH, =Wx, and =xH image resize syntax', () => {
			const url = 'https://dev.azure.com/org/proj/_apis/git/repositories/r/pullRequests/1/attachments/img.png';
			assert.equal(
				normalizeMarkdownImages(`![shot](${url} =400x300)`),
				`![shot](${url}#__azdo_size=400x300)`,
			);
			assert.equal(
				normalizeMarkdownImages(`![shot](${url} =400x)`),
				`![shot](${url}#__azdo_size=400x)`,
			);
			assert.equal(
				normalizeMarkdownImages(`![shot](${url} =x300)`),
				`![shot](${url}#__azdo_size=x300)`,
			);
		});

		it('preserves existing URL fragments when appending size metadata', () => {
			const url = 'https://example.com/a.png#v1';
			assert.equal(
				normalizeMarkdownImages(`![shot](${url} =250x)`),
				`![shot](${url};__azdo_size=250x)`,
			);
		});

		it('converts safe HTML <img> tags to markdown images with optional dimensions', () => {
			const md = '<img width="500" height="300" alt="Before & After" src="https://dev.azure.com/org/img.png" />';
			assert.equal(
				normalizeMarkdownImages(md),
				'![Before & After](https://dev.azure.com/org/img.png#__azdo_size=500x300)',
			);
		});

		it('handles single-quoted, multiline, and non-self-closing HTML <img> tags', () => {
			const md = `<img\n  src='https://example.com/pic.jpg'\n  alt='my [pic]'\n  width="320"\n>`;
			assert.equal(
				normalizeMarkdownImages(md),
				String.raw`![my \[pic\]](https://example.com/pic.jpg#__azdo_size=320x)`,
			);
		});

		it('does not convert HTML <img> tags with unsafe protocols', () => {
			const md = '<img src="javascript:alert(1)" alt="x" />';
			assert.equal(normalizeMarkdownImages(md), md);
		});

		it('leaves fenced code blocks and inline code spans untouched', () => {
			const md = [
				'Inline: `![a](https://example.com/a.png =100x100)` and `<img src="https://example.com/a.png" />`',
				'```md',
				'![b](https://example.com/b.png =200x200)',
				'<img src="https://example.com/b.png" width="200" />',
				'```',
			].join('\n');
			assert.equal(normalizeMarkdownImages(md), md);
		});
	});

	describe('decodeImageSize', () => {
		it('extracts width and height and strips the size suffix', () => {
			assert.deepEqual(
				decodeImageSize('https://dev.azure.com/org/a.png#__azdo_size=400x300'),
				{ src: 'https://dev.azure.com/org/a.png', width: 400, height: 300 },
			);
			assert.deepEqual(
				decodeImageSize('https://dev.azure.com/org/a.png#__azdo_size=400x'),
				{ src: 'https://dev.azure.com/org/a.png', width: 400, height: undefined },
			);
			assert.deepEqual(
				decodeImageSize('https://dev.azure.com/org/a.png#v1;__azdo_size=x250'),
				{ src: 'https://dev.azure.com/org/a.png#v1', width: undefined, height: 250 },
			);
		});

		it('returns the URL unchanged when no size suffix is present', () => {
			assert.deepEqual(
				decodeImageSize('https://dev.azure.com/org/a.png'),
				{ src: 'https://dev.azure.com/org/a.png', width: undefined, height: undefined },
			);
		});
	});

	describe('isAzdoImageUrl', () => {
		it('matches dev.azure.com and *.visualstudio.com HTTPS URLs', () => {
			assert.equal(
				isAzdoImageUrl('https://dev.azure.com/myorg/myproj/_apis/git/repositories/r/pullRequests/1/attachments/a.png'),
				true,
			);
			assert.equal(isAzdoImageUrl('https://myorg.visualstudio.com/myproj/_apis/wit/attachments/123'), true);
			assert.equal(isAzdoImageUrl('https://vssps.dev.azure.com/myorg/_apis/GraphProfile/MemberAvatars/1'), true);
		});

		it('matches an explicitly allowed serverUrl host', () => {
			assert.equal(
				isAzdoImageUrl('https://ado.internal.corp/org/proj/_apis/git/attachments/a.png', 'https://ado.internal.corp/org'),
				true,
			);
		});

		it('rejects non-ADO hosts, spoofed hosts, non-HTTPS, and data URIs', () => {
			assert.equal(isAzdoImageUrl('https://example.com/a.png'), false);
			assert.equal(isAzdoImageUrl('https://dev.azure.com.evil.com/a.png'), false);
			assert.equal(isAzdoImageUrl('https://myorg.visualstudio.com.evil.com/a.png'), false);
			const insecureUrl = new URL('https://dev.azure.com/org/a.png');
			insecureUrl.protocol = 'http:';
			assert.equal(isAzdoImageUrl(insecureUrl.href), false);
			assert.equal(isAzdoImageUrl('data:image/png;base64,iVBORw0KGgo='), false);
			assert.equal(isAzdoImageUrl('javascript:alert(1)'), false);
		});
	});

	describe('sniffImageMimeType', () => {
		it('detects common image formats from magic bytes', () => {
			assert.equal(sniffImageMimeType(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), 'image/png');
			assert.equal(sniffImageMimeType(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg');
			assert.equal(sniffImageMimeType(Buffer.from('GIF89a', 'ascii')), 'image/gif');
			assert.equal(
				sniffImageMimeType(Buffer.from([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50])),
				'image/webp',
			);
			assert.equal(sniffImageMimeType(Buffer.from([0x42, 0x4d, 0, 0])), 'image/bmp');
			assert.equal(sniffImageMimeType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')), 'image/svg+xml');
		});

		it('falls back to URL extension for unknown binary bytes', () => {
			assert.equal(
				sniffImageMimeType(Buffer.from([0x00, 0x01, 0x02, 0x03]), 'https://dev.azure.com/org/attachments/shot.png?download=1'),
				'image/png',
			);
			assert.equal(
				sniffImageMimeType(Buffer.from([0x00, 0x01, 0x02, 0x03]), 'https://dev.azure.com/org/attachments/photo.jpeg'),
				'image/jpeg',
			);
		});

		it('rejects HTML responses (such as auth login redirects) even when URL ends in .png', () => {
			assert.equal(
				sniffImageMimeType(Buffer.from('<!DOCTYPE html><html><body>Sign in</body></html>'), 'https://dev.azure.com/org/a.png'),
				undefined,
			);
			assert.equal(
				sniffImageMimeType(Buffer.from('  <html lang="en"><head></head></html>'), 'https://dev.azure.com/org/a.png'),
				undefined,
			);
		});
	});
});
