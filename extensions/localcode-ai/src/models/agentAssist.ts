/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Pure helpers that make the agent faster with small local models: a project map and the files
 * most related to the request before the first step (smart start), grouping of tool calls that
 * can run at the same time, turning code blocks in a reply into edits, and spotting change
 * requests sent in Ask mode. No `vscode` imports, so they are unit tested directly.
 */

const STOP_WORDS = new Set([
	'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'when', 'then', 'than', 'what', 'where', 'which', 'will', 'would', 'should', 'could', 'have', 'does', 'make', 'made', 'like', 'some', 'there', 'their', 'them', 'they', 'your', 'about', 'after', 'before', 'also', 'only', 'just', 'please', 'need', 'want', 'file', 'files', 'code', 'work', 'working', 'works', 'using', 'used', 'able', 'fix', 'fixes', 'add', 'create', 'change', 'update', 'implement', 'write', 'issue', 'error', 'errors', 'problem', 'doesn', 'isn', 'not', 'can', 'cant', 'all', 'any', 'new', 'app', 'project', 'help', 'show', 'get', 'set', 'use', 'how', 'why', 'its', 'are', 'was', 'but', 'you',
]);

/** Words and names in a request that are worth searching the project for, most specific first. */
export function promptKeywords(prompt: string, max = 8): string[] {
	const found = new Map<string, number>();
	const add = (word: string, weight: number) => {
		const key = word.toLowerCase();
		if (key.length < 3 || STOP_WORDS.has(key) || /^\d+$/.test(key)) {
			return;
		}
		found.set(key, Math.max(found.get(key) ?? 0, weight));
	};
	// File names and paths ("src/app.ts", "index.html") are the strongest hint.
	const extensions = new Set<string>();
	for (const m of prompt.matchAll(/[\w.\-/\\]+\.[a-z0-9]{1,6}\b/gi)) {
		const base = m[0].split(/[\\/]/).pop()!;
		add(base, 4);
		add(base.replace(/\.[^.]+$/, ''), 3);
		extensions.add(base.slice(base.lastIndexOf('.') + 1).toLowerCase());
	}
	// Code identifiers: camelCase, PascalCase, snake_case, `backticked`.
	for (const m of prompt.matchAll(/`([^`]{3,60})`/g)) {
		m[1].split(/[^\w$]+/).forEach(w => add(w, 3));
	}
	for (const m of prompt.matchAll(/\b[a-zA-Z_$][\w$]*(?:[A-Z_][\w$]*)+\b/g)) {
		if (/[a-z][A-Z]|_/.test(m[0])) {
			add(m[0], 3);
		}
	}
	for (const m of prompt.matchAll(/\b[a-zA-Z]{4,}\b/g)) {
		if (!extensions.has(m[0].toLowerCase())) {
			add(m[0], 1);
		}
	}
	return [...found.entries()].sort((a, b) => b[1] - a[1] || b[0].length - a[0].length).slice(0, max).map(([w]) => w);
}

/** Scores a file path against the keywords: file name matches count most, folder names less. */
export function scorePath(path: string, keywords: readonly string[]): number {
	const lower = path.toLowerCase();
	const base = lower.split('/').pop() ?? lower;
	const stem = base.replace(/\.[^.]+$/, '');
	let score = 0;
	for (const k of keywords) {
		if (base === k || stem === k) {
			score += 10;
		} else if (stem.includes(k) || (k.length >= 5 && k.includes(stem) && stem.length >= 4)) {
			score += 5;
		} else if (lower.includes(k)) {
			score += 2;
		}
	}
	return score;
}

/**
 * Ranks files for a request from path matches plus the number of distinct keywords found in each
 * file's text (`contentHits`). Returns the best paths, at most `limit`, that scored above zero.
 */
export function rankFiles(paths: readonly string[], keywords: readonly string[], contentHits: ReadonlyMap<string, number>, limit: number): string[] {
	return paths
		.map(p => ({ p, s: scorePath(p, keywords) + 3 * (contentHits.get(p) ?? 0) }))
		.filter(x => x.s > 0)
		.sort((a, b) => b.s - a.s || a.p.length - b.p.length)
		.slice(0, limit)
		.map(x => x.p);
}

/**
 * A compact map of the project: folders with their files, shallow folders first, cut to about
 * `maxChars`. Lets the model go straight to the right file instead of listing folders one by one.
 */
export function projectMap(paths: readonly string[], maxChars: number): string {
	const byDir = new Map<string, string[]>();
	for (const p of paths) {
		const i = p.lastIndexOf('/');
		const dir = i < 0 ? '.' : p.slice(0, i);
		const list = byDir.get(dir) ?? [];
		list.push(i < 0 ? p : p.slice(i + 1));
		byDir.set(dir, list);
	}
	const depth = (d: string) => (d === '.' ? 0 : d.split('/').length);
	const dirs = [...byDir.keys()].sort((a, b) => depth(a) - depth(b) || a.localeCompare(b));
	const lines: string[] = [];
	let used = 0;
	let omittedDirs = 0;
	for (const dir of dirs) {
		const files = byDir.get(dir)!.sort();
		const shown = files.slice(0, 25);
		const line = `${dir}/: ${shown.join(', ')}${files.length > shown.length ? `, … (+${files.length - shown.length})` : ''}`;
		if (used + line.length + 1 > maxChars) {
			omittedDirs++;
			continue;
		}
		lines.push(line);
		used += line.length + 1;
	}
	if (omittedDirs) {
		lines.push(`(${omittedDirs} more folders not shown; use localcode_findFiles or localcode_searchText)`);
	}
	return lines.join('\n');
}

/**
 * Splits tool calls, in order, into batches: consecutive calls that are safe to run together (they
 * only read) form one batch; every other call (edits, terminal, outside tools) is a batch alone, so
 * writes keep their order and never race with reads of the same file.
 */
export function groupToolCalls<T>(calls: readonly T[], parallelSafe: (call: T) => boolean): T[][] {
	const batches: T[][] = [];
	let current: T[] = [];
	for (const call of calls) {
		if (parallelSafe(call)) {
			current.push(call);
			continue;
		}
		if (current.length) {
			batches.push(current);
			current = [];
		}
		batches.push([call]);
	}
	if (current.length) {
		batches.push(current);
	}
	return batches;
}

/** A code block in a reply that names the file it belongs to. */
export interface FileBlock {
	readonly path: string;
	readonly code: string;
}

const PATH_RE = /^[\w@.\-]+(?:[\\/][\w@.\-]+)*\.[a-zA-Z0-9]{1,8}$/;

function cleanPath(raw: string): string | undefined {
	const p = raw.trim().replace(/^[*_`"'(\[]+|[*_`"'):\]]+$/g, '').replace(/^(?:file|path|filename)\s*[:=]\s*/i, '').replace(/^\.\//, '').trim();
	if (!PATH_RE.test(p) || /^https?:/i.test(p) || p.startsWith('/') || p.includes('..')) {
		return undefined;
	}
	return p.replace(/\\/g, '/');
}

/**
 * Finds fenced code blocks in a reply that say which file they are for: in the fence info
 * (```ts src/app.ts, ```js title="app.js", ```path=app.js), on the line just before the fence
 * (`src/app.ts`, **app.js**, File: app.js, ### app.js), or as a first-line comment (// app.js).
 * Blocks without a file are left out (they are examples, not edits). The last block per file wins.
 */
export function extractFileBlocks(reply: string): FileBlock[] {
	const out = new Map<string, string>();
	const lines = reply.split('\n');
	for (let i = 0; i < lines.length; i++) {
		const open = /^(\s*)(`{3,}|~{3,})(.*)$/.exec(lines[i]);
		if (!open) {
			continue;
		}
		const fence = open[2];
		const info = open[3].trim();
		let end = i + 1;
		while (end < lines.length && !lines[end].trim().startsWith(fence)) {
			end++;
		}
		if (end >= lines.length) {
			break; // unclosed block: not a finished file
		}
		let body = lines.slice(i + 1, end);
		let path: string | undefined;
		const attr = /(?:title|file|filename|path)\s*=\s*["']?([^"'\s]+)/i.exec(info);
		if (attr) {
			path = cleanPath(attr[1]);
		}
		if (!path) {
			const words = info.split(/\s+/);
			path = words.length > 1 ? cleanPath(words[words.length - 1]) : (info.includes('.') || info.includes('/') ? cleanPath(words[0]) : undefined);
		}
		if (!path) {
			const prev = lines.slice(Math.max(0, i - 2), i).reverse().find(l => l.trim());
			if (prev && prev.trim().length < 120) {
				const stripped = prev.trim().replace(/^#+\s*|^[-*]\s+|:$/g, '').trim();
				const candidates = [stripped, ...stripped.split(/\s+/).filter(w => /[`*]/.test(w) || /\.[a-z0-9]+[`*:]*$/i.test(w))];
				path = candidates.map(cleanPath).find(Boolean);
			}
		}
		if (!path && body.length) {
			const first = /^\s*(?:\/\/|#|<!--|\/\*|--)\s*(?:file(?:name)?\s*:\s*)?([^\s*]+?)\s*(?:-->|\*\/)?\s*$/i.exec(body[0]);
			const p = first ? cleanPath(first[1]) : undefined;
			if (p) {
				path = p;
				body = body.slice(1);
			}
		}
		if (path && body.some(l => l.trim())) {
			out.set(path, body.join('\n') + '\n');
		}
		i = end;
	}
	return [...out.entries()].map(([path, code]) => ({ path, code }));
}

/**
 * True when a code block can replace the whole existing file: it is not a fragment with "rest of
 * the code" placeholders, and it keeps most of the file (at least 60% of its non-empty lines'
 * length), so applying it cannot silently delete the parts the model left out.
 */
export function isWholeFileReplacement(existing: string, code: string): boolean {
	if (/(\.\.\.|…)\s*(rest|existing|other|remaining|unchanged|previous)|(rest|remainder) of (the )?(code|file)|existing code|\/\/\s*\.\.\.\s*$/im.test(code)) {
		return false;
	}
	const size = (s: string) => s.split('\n').filter(l => l.trim()).join('\n').length;
	const old = size(existing);
	return old === 0 || size(code) >= old * 0.6;
}

/** True when a message in Ask mode asks for a change to the code, which only Agent or Edit mode can make. */
export function looksLikeChangeRequest(prompt: string): boolean {
	const p = prompt.trim().toLowerCase();
	if (/^(what|why|how|when|where|who|which|is|are|does|do|can you explain|explain)\b/.test(p) && !/\b(fix|create|add)\b.*\bfor me\b/.test(p)) {
		return false;
	}
	return /\b(fix|create|add|implement|refactor|rename|change|update|make|write|build|remove|delete|generate|convert|replace|move)\b/.test(p);
}

/** How Auto should route one helper agent's model calls. */
export interface HelperRoute {
	/** 0 for the first helper of a batch, 1 for the second, … */
	readonly index: number;
	/** The model the main agent uses; helpers share it (no second model loaded into memory). */
	readonly preferModelId?: string;
	/** Extra helpers may use free online models so they truly run at the same time. */
	readonly allowOnlineOverflow: boolean;
}

/**
 * The model order for a helper agent: never paid models. The first helper uses the main agent's
 * model when it is local (so no second model is loaded); later helpers go to other computers'
 * shared models when there are any, and then, if allowed, to free online models, so several
 * helpers run at the same time instead of queueing on one local server.
 */
export function helperModelOrder<T extends { readonly id: string; readonly endpoint: { readonly id: string } }>(local: readonly T[], free: readonly T[], route: HelperRoute): T[] {
	const preferred = local.find(m => m.id === route.preferModelId);
	const localOrder = preferred ? [preferred, ...local.filter(m => m !== preferred)] : [...local];
	// One model per endpoint (server), in preference order: each endpoint runs a helper in parallel.
	const endpoints: T[] = [];
	for (const m of localOrder) {
		if (!endpoints.some(e => e.endpoint.id === m.endpoint.id)) {
			endpoints.push(m);
		}
	}
	let first: T | undefined;
	if (route.index > 0 && route.index < endpoints.length) {
		first = endpoints[route.index];
	} else if (route.index > 0 && route.allowOnlineOverflow && free.length) {
		first = free[(route.index - endpoints.length) % free.length];
	}
	const all = [...localOrder, ...free];
	return first ? [first, ...all.filter(m => m !== first)] : all;
}
