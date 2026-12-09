/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// A lenient JSON-with-comments parser for editor config files (no vscode import).

/**
 * Removes `//` and `/* *\/` comments and trailing commas outside strings. String contents (with
 * escapes) are kept as they are; comment characters are replaced by spaces so offsets stay the same.
 */
export function stripJsonc(text: string): string {
	let out = '';
	let i = 0;
	const n = text.length;
	// Index in `out` of a comma that may turn out to be trailing.
	let pendingComma = -1;
	while (i < n) {
		const ch = text[i];
		if (ch === '"') {
			const start = i++;
			while (i < n && text[i] !== '"' && text[i] !== '\n') {
				i += text[i] === '\\' ? 2 : 1;
			}
			i++;
			out += text.slice(start, Math.min(i, n));
			pendingComma = -1;
			continue;
		}
		if (ch === '/' && text[i + 1] === '/') {
			while (i < n && text[i] !== '\n') {
				out += ' ';
				i++;
			}
			continue;
		}
		if (ch === '/' && text[i + 1] === '*') {
			const end = text.indexOf('*/', i + 2);
			const stop = end < 0 ? n : end + 2;
			out += text.slice(i, stop).replace(/[^\n]/g, ' ');
			i = stop;
			continue;
		}
		if (ch === ',') {
			pendingComma = out.length;
			out += ch;
			i++;
			continue;
		}
		if ((ch === '}' || ch === ']') && pendingComma >= 0) {
			out = `${out.slice(0, pendingComma)} ${out.slice(pendingComma + 1)}`;
		}
		if (!/\s/.test(ch)) {
			pendingComma = -1;
		}
		out += ch;
		i++;
	}
	return out;
}

/** Parses JSON with comments and trailing commas; `undefined` when it isn't valid. */
export function parseJsonc(text: string): unknown | undefined {
	try {
		return JSON.parse(stripJsonc(text.replace(/^﻿/, '')));
	} catch {
		return undefined;
	}
}
