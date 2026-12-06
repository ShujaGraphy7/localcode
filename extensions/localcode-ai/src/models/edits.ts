/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Locates `oldText` inside `content` for a search/replace edit. Local models frequently get
 * indentation or trailing whitespace slightly wrong, so after an exact match we fall back to a
 * line-based match that ignores leading/trailing whitespace on each line.
 */
export type MatchResult =
	| { readonly ok: true; readonly start: number; readonly end: number; readonly newText: string; readonly fuzzy: boolean }
	| { readonly ok: false; readonly error: string };

export function findEditRange(content: string, oldText: string, newText: string): MatchResult {
	if (!oldText) {
		return { ok: false, error: 'old_string is empty. To create a file use localcode_createFile; to append, include the last lines of the file in old_string.' };
	}
	const eol = content.includes('\r\n') ? '\r\n' : '\n';
	const oldNorm = oldText.replace(/\r\n/g, '\n');
	const newNorm = newText.replace(/\r\n/g, '\n');
	const contentNorm = content.replace(/\r\n/g, '\n');

	// 1) exact
	const first = contentNorm.indexOf(oldNorm);
	if (first >= 0) {
		if (contentNorm.indexOf(oldNorm, first + 1) >= 0) {
			return { ok: false, error: 'old_string matches more than one place in the file. Include more surrounding lines so it is unique.' };
		}
		return mapBack(contentNorm, first, first + oldNorm.length, newNorm, eol, false);
	}

	// 2) whitespace-insensitive, line by line
	const fileLines = contentNorm.split('\n');
	const oldLines = trimBlankEdges(oldNorm.split('\n'));
	if (!oldLines.length) {
		return { ok: false, error: 'old_string contains only whitespace.' };
	}
	const key = (s: string) => s.trim().replace(/\s+/g, ' ');
	const oldKeys = oldLines.map(key);
	const hits: number[] = [];
	for (let i = 0; i + oldKeys.length <= fileLines.length; i++) {
		let match = true;
		for (let j = 0; j < oldKeys.length; j++) {
			if (key(fileLines[i + j]) !== oldKeys[j]) {
				match = false;
				break;
			}
		}
		if (match) {
			hits.push(i);
		}
	}
	if (hits.length === 0) {
		return { ok: false, error: 'old_string was not found in the file. Read the file again and copy the exact lines you want to replace.' };
	}
	if (hits.length > 1) {
		return { ok: false, error: 'old_string matches more than one place in the file. Include more surrounding lines so it is unique.' };
	}
	const startLine = hits[0];
	const endLine = startLine + oldLines.length; // exclusive
	const start = fileLines.slice(0, startLine).reduce((n, l) => n + l.length + 1, 0);
	const end = start + fileLines.slice(startLine, endLine).join('\n').length;

	// Re-indent the replacement by the difference between the file's and the model's indentation.
	const fileIndent = /^\s*/.exec(fileLines[startLine])![0];
	const modelIndent = /^\s*/.exec(oldLines[0])![0];
	const newLines = trimBlankEdges(newNorm.split('\n'));
	const modelUnit = indentUnit([...oldLines, ...newLines]);
	const fileUnit = indentUnit(fileLines);
	const reindented = newLines.map(l => {
		if (!l.trim()) {
			return '';
		}
		const ind = /^\s*/.exec(l)![0];
		if (!ind.startsWith(modelIndent)) {
			return l;
		}
		const rel = ind.slice(modelIndent.length);
		const levels = modelUnit ? Math.round(widthOf(rel) / widthOf(modelUnit)) : 0;
		return fileIndent + fileUnit.repeat(levels) + l.slice(ind.length);
	}).join('\n');
	return mapBack(contentNorm, start, end, reindented, eol, true);
}

/** Detects the indentation unit used by a set of lines: a tab, or the smallest run of spaces. */
function indentUnit(lines: readonly string[]): string {
	let tabs = 0;
	let spaced = 0;
	let minSpaces = Infinity;
	for (const l of lines) {
		if (!l.trim()) {
			continue;
		}
		const ind = /^\s*/.exec(l)![0];
		if (ind.startsWith('\t')) {
			tabs++;
		} else if (ind.length > 0) {
			spaced++;
			minSpaces = Math.min(minSpaces, ind.length);
		}
	}
	if (tabs >= spaced && tabs > 0) {
		return '\t';
	}
	return minSpaces === Infinity ? '\t' : ' '.repeat(minSpaces);
}

function widthOf(indent: string): number {
	return indent.replace(/\t/g, '    ').length;
}

function trimBlankEdges(lines: string[]): string[] {
	let a = 0;
	let b = lines.length;
	while (a < b && !lines[a].trim()) {
		a++;
	}
	while (b > a && !lines[b - 1].trim()) {
		b--;
	}
	return lines.slice(a, b);
}

/** Converts offsets in the \n-normalized text back to offsets in the original (\r\n) text. */
function mapBack(norm: string, start: number, end: number, newText: string, eol: string, fuzzy: boolean): MatchResult {
	if (eol === '\n') {
		return { ok: true, start, end, newText, fuzzy };
	}
	const crBefore = (i: number) => (norm.slice(0, i).match(/\n/g)?.length ?? 0);
	return { ok: true, start: start + crBefore(start), end: end + crBefore(end), newText: newText.replace(/\n/g, '\r\n'), fuzzy };
}

/** Pulls code out of a model reply: the first fenced block if present, else the whole text. */
export function extractCode(reply: string): string {
	const fence = /```[^\n]*\n([\s\S]*?)(?:```|$)/.exec(reply);
	const code = fence ? fence[1] : reply;
	return code.replace(/\n$/, '');
}
