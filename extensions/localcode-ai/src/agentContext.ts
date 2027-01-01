/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { EXCLUDE, displayPath, readText } from './workspaceTools';
import { projectMap, promptKeywords, rankFiles } from './models/agentAssist';
import { codebaseIndexer } from './codebaseIndex';

const MAX_LISTED = 2000;
const MAX_SCANNED = 600;
const MAX_SCAN_BYTES = 200_000;
const BINARY_EXT = /\.(png|jpe?g|gif|webp|ico|icns|pdf|zip|gz|tgz|7z|rar|jar|class|exe|dll|so|dylib|bin|o|a|wasm|mp[34]|mov|wav|ttf|otf|woff2?|eot|psd|sqlite|db|xcassets|car|nib|lock)$/i;

/** What the agent gets before its first step: a project map and the files most related to the request. */
export interface SmartStartContext {
	/** Prompt text to add before the request (empty when there is nothing useful). */
	readonly text: string;
	/** Workspace-relative paths whose full text was included (the agent may edit them right away). */
	readonly files: readonly string[];
}

/**
 * Builds the smart start context within `budgetChars`: about a fifth for the project map, the rest
 * for whole files (from the codebase index when it is ready, otherwise by names and keywords).
 */
export async function smartStartContext(prompt: string, exclude: ReadonlySet<string>, budgetChars: number, token: vscode.CancellationToken): Promise<SmartStartContext> {
	if (!vscode.workspace.workspaceFolders?.length || budgetChars < 1500) {
		return { text: '', files: [] };
	}
	const uris = (await vscode.workspace.findFiles('**/*', EXCLUDE, MAX_LISTED, token)).filter(u => !BINARY_EXT.test(u.path));
	if (token.isCancellationRequested || !uris.length) {
		return { text: '', files: [] };
	}
	const byPath = new Map(uris.map(u => [displayPath(u), u]));
	const paths = [...byPath.keys()];
	const map = projectMap(paths, Math.min(3000, Math.floor(budgetChars * 0.2)));

	const ranked = await relatedFiles(prompt, paths, byPath, token);
	const files: string[] = [];
	const blocks: string[] = [];
	let left = budgetChars - map.length;
	for (const path of ranked) {
		if (exclude.has(path) || left < 800) {
			continue;
		}
		let content: string;
		try {
			content = await readText(byPath.get(path)!);
		} catch {
			continue;
		}
		if (content.length > left) {
			continue; // partial files would make the agent's edits fail; it can read them itself
		}
		blocks.push(`File: ${path}\n\`\`\`\n${content}\n\`\`\``);
		files.push(path);
		left -= content.length + path.length + 20;
	}
	const text = [
		`Project files (folder: files):\n${map}`,
		blocks.length ? `Files that look related to the request (full current content; you can edit them right away):\n${blocks.join('\n\n')}` : '',
	].filter(Boolean).join('\n\n');
	return { text, files };
}

/** The files most related to a request: codebase index hits first, then name and keyword matches. */
async function relatedFiles(prompt: string, paths: readonly string[], byPath: ReadonlyMap<string, vscode.Uri>, token: vscode.CancellationToken): Promise<string[]> {
	const out: string[] = [];
	const indexer = codebaseIndexer();
	if (indexer?.ready) {
		try {
			const { hits } = await indexer.contextFor(prompt, 4000, 6, token);
			for (const hit of hits) {
				const p = displayPath(vscode.Uri.file(hit.meta.path));
				if (byPath.has(p) && !out.includes(p)) {
					out.push(p);
				}
			}
		} catch {
			// index unavailable: fall back to keywords
		}
	}
	const keywords = promptKeywords(prompt);
	if (!keywords.length) {
		return out;
	}
	// Count distinct keywords per file in a bounded scan (small files, path matches first).
	const hits = new Map<string, number>();
	const res = keywords.map(k => new RegExp(k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'));
	const order = rankFiles(paths, keywords, new Map(), MAX_SCANNED);
	const rest = paths.filter(p => !order.includes(p));
	for (const path of [...order, ...rest].slice(0, MAX_SCANNED)) {
		if (token.isCancellationRequested) {
			break;
		}
		try {
			const bytes = await vscode.workspace.fs.readFile(byPath.get(path)!);
			if (bytes.byteLength > MAX_SCAN_BYTES || bytes.subarray(0, 1000).includes(0)) {
				continue;
			}
			const text = new TextDecoder().decode(bytes);
			const count = res.filter(re => re.test(text)).length;
			if (count) {
				hits.set(path, count);
			}
		} catch {
			// unreadable: skip
		}
	}
	for (const p of rankFiles(paths, keywords, hits, 6)) {
		if (!out.includes(p)) {
			out.push(p);
		}
	}
	return out.slice(0, 6);
}
