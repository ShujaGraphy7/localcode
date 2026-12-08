/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Web search and page reading for the agent: result parsers, HTML to text, and guards (no vscode import).

import { redactSecrets } from './secrets';

export interface SearchResult {
	readonly title: string;
	readonly url: string;
	readonly snippet: string;
}

function decodeEntities(s: string): string {
	return s
		.replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
		.replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
		.replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, '\'').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
}

function stripTags(s: string): string {
	return decodeEntities(s.replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();
}

/** DuckDuckGo's HTML results page (html.duckduckgo.com); `undefined` when it shows a captcha. */
export function parseDuckDuckGoHtml(html: string): SearchResult[] | undefined {
	if (/anomaly-modal|challenge-form|Unfortunately, bots use DuckDuckGo/i.test(html)) {
		return undefined;
	}
	const results: SearchResult[] = [];
	const blocks = html.split(/<div[^>]+class="[^"]*\bresult\b[^"]*"/i).slice(1);
	for (const block of blocks) {
		const link = /<a[^>]+class="[^"]*result__a[^"]*"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i.exec(block);
		if (!link) {
			continue;
		}
		let url = decodeEntities(link[1]);
		const redirect = /[?&]uddg=([^&]+)/.exec(url);
		if (redirect) {
			url = decodeURIComponent(redirect[1]);
		}
		if (url.startsWith('//')) {
			url = `https:${url}`;
		}
		if (!/^https?:\/\//.test(url) || /duckduckgo\.com\/y\.js/.test(url)) {
			continue; // ads
		}
		const snippet = /class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(a|td|div)>/i.exec(block);
		results.push({ title: stripTags(link[2]), url, snippet: snippet ? stripTags(snippet[1]).slice(0, 300) : '' });
	}
	return results;
}

/** Wikipedia REST search (`/w/rest.php/v1/search/page`). */
export function parseWikipediaSearch(json: unknown, lang = 'en'): SearchResult[] {
	const pages = (json as { pages?: { key?: string; title?: string; excerpt?: string; description?: string }[] })?.pages ?? [];
	return pages.filter(p => p.key && p.title).map(p => ({ title: p.title!, url: `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(p.key!)}`, snippet: stripTags(p.description || p.excerpt || '').slice(0, 300) }));
}

/** MDN search API (`/api/v1/search`). */
export function parseMdnSearch(json: unknown): SearchResult[] {
	const docs = (json as { documents?: { title?: string; mdn_url?: string; summary?: string }[] })?.documents ?? [];
	return docs.filter(d => d.title && d.mdn_url).map(d => ({ title: d.title!, url: `https://developer.mozilla.org${d.mdn_url}`, snippet: (d.summary ?? '').slice(0, 300) }));
}

/** Stack Exchange API (`/2.3/search/advanced`). */
export function parseStackExchange(json: unknown): SearchResult[] {
	const items = (json as { items?: { title?: string; link?: string; is_answered?: boolean; score?: number }[] })?.items ?? [];
	return items.filter(i => i.title && i.link).map(i => ({ title: decodeEntities(i.title!), url: i.link!, snippet: `${i.is_answered ? 'answered' : 'unanswered'}, score ${i.score ?? 0}` }));
}

/** Readable text from an HTML page: no scripts, menus or footers; headings, lists, code blocks and links kept. */
export function htmlToText(html: string, maxChars: number): { title: string; text: string } {
	const title = stripTags(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '');
	let body = /<main[\s\S]*?<\/main>/i.exec(html)?.[0] ?? /<article[\s\S]*?<\/article>/i.exec(html)?.[0] ?? /<body[\s\S]*<\/body>/i.exec(html)?.[0] ?? html;
	body = body.replace(/<(script|style|noscript|svg|nav|footer|header|aside|form|iframe)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<!--[\s\S]*?-->/g, ' ');
	const codeBlocks: string[] = [];
	body = body.replace(/<pre[^>]*>([\s\S]*?)<\/pre>/gi, (_, code) => {
		codeBlocks.push(decodeEntities(code.replace(/<[^>]*>/g, '')).replace(/\n{3,}/g, '\n\n').trimEnd());
		return `\n\u0000${codeBlocks.length - 1}\u0000\n`;
	});
	body = body
		.replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi, (_, n, t) => `\n\n${'#'.repeat(Number(n))} ${stripTags(t)}\n`)
		.replace(/<li[^>]*>/gi, '\n- ')
		.replace(/<a[^>]+href="(https?:[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (_, href, t) => { const label = stripTags(t); return label ? `[${label}](${decodeEntities(href)})` : ''; })
		.replace(/<code[^>]*>([\s\S]*?)<\/code>/gi, (_, c) => `\`${stripTags(c)}\``)
		.replace(/<(br|p|div|tr|section|table|ul|ol|blockquote)\b[^>]*>/gi, '\n')
		.replace(/<[^>]*>/g, ' ');
	let text = decodeEntities(body).replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
	text = text.replace(/\u0000(\d+)\u0000/g, (_, i) => `\n\`\`\`\n${codeBlocks[Number(i)]}\n\`\`\`\n`);
	return { title, text: text.length > maxChars ? `${text.slice(0, maxChars)}\n… (page cut at ${maxChars} characters; ask for more with start=${maxChars})` : text };
}

/**
 * Why a search query is refused (undefined when it is fine): queries go to a search engine, so they
 * must be short, one line, not code, and contain no secrets.
 */
export function checkQuery(query: string): string | undefined {
	const q = query.trim();
	if (!q) {
		return 'The search query is empty.';
	}
	if (q.length > 150) {
		return 'The search query is too long (at most 150 characters). Search for the key words only.';
	}
	if (/[\r\n]/.test(q) || /```/.test(q)) {
		return 'Search queries must be one line of words, not code.';
	}
	if ((q.match(/[{};=<>]/g) ?? []).length > 4) {
		return 'The query looks like code. Search for the error message or the key words instead.';
	}
	if (redactSecrets(q).findings.length) {
		return 'The query contains what looks like a secret (key, token or password), so it was not sent.';
	}
	return undefined;
}

/** Private, loopback, link-local and CGNAT addresses (never fetched). */
export function isPrivateHost(host: string): boolean {
	const h = host.replace(/^\[|\]$/g, '').toLowerCase();
	if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal') || h === '0.0.0.0') {
		return true;
	}
	const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
	if (v4) {
		const [a, b] = [Number(v4[1]), Number(v4[2])];
		return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
	}
	if (h.includes(':')) {
		return h === '::1' || h === '::' || /^f[cd]/.test(h) || /^fe[89ab]/.test(h) || /^::ffff:(10|127|192\.168|169\.254|172\.(1[6-9]|2\d|3[01]))\./.test(h);
	}
	return false;
}

/** Why a URL may not be fetched (undefined when it may): http(s) only, no credentials, public hosts only. */
export function checkUrl(raw: string): string | undefined {
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		return 'Not a valid web address.';
	}
	if (url.protocol !== 'https:' && url.protocol !== 'http:') {
		return 'Only http and https pages can be read.';
	}
	if (url.username || url.password) {
		return 'Addresses with a user name or password are not read.';
	}
	if (isPrivateHost(url.hostname)) {
		return 'Pages on this computer or the local network are not read.';
	}
	return undefined;
}
