/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Project Check: signs that code is hidden from readers (no vscode import).

import { entropy } from '../binary/entropy';
import { FindingConfidence, ProjectSeverity } from './projectReport';

/** One sign of hidden code, with where it is. */
export interface IObfuscationHit {
	readonly ruleId: string;
	readonly severity: ProjectSeverity;
	readonly confidence: FindingConfidence;
	/** 1-based. */
	readonly line: number;
	/** 0-based column and length of the part to highlight. */
	readonly column: number;
	readonly length: number;
	readonly title: string;
	readonly what: string;
	readonly how: string;
	readonly fix: string;
	/** Whether it counts as the `obfuscated` signal for composite rules. */
	readonly obfuscated: boolean;
}

/** Minified, bundled or vendored files, where long lines are normal. */
export const GENERATED_PATH = /(?:^|\/)(?:dist|build|out|vendor|vendors|third[_-]?party|bundles?|public\/static|\.yarn)\/|[.-]min\.[cm]?js$|\.bundle\.[cm]?js$|(?:^|[./-])chunk[.-][\w-]*\.js$|\.map$/i;

const CODE_FILE = /\.(?:[cm]?[jt]sx?|vue|svelte|astro|pyw?|rb|go|rs|java|kts?|scala|groovy|gradle|c|h|cc|cpp|cxx|hpp|m|mm|swift|cs|fsx?|vb|php\d?|pl|pm|lua|dart|sh|bash|zsh|fish|ps1|psm1|bat|cmd|r|jl|exs?|sol|zig)$/i;
const SCRIPT_FILE = /\.(?:[cm]?[jt]sx?|vue|svelte|astro|pyw?|php\d?|ps1|psm1|rb|pl|lua)$/i;
// eslint-disable-next-line no-misleading-character-class
const BIDI = /[‪-‮⁦-⁩]/g;
// Hangul fillers are invisible yet valid in identifiers; zero-width characters next to a letter hide in names.
// eslint-disable-next-line no-misleading-character-class
const INVISIBLE = /[ㅤᅟᅠﾠ]|(?<=[\w$])[​-‍⁠﻿]|[​-‍⁠﻿](?=[\w$])/g;
const HEX_ESCAPE = /\\x[0-9a-fA-F]{2}/g;
const OBF_IDENTIFIER = /\b_0x[0-9a-fA-F]{4,}\b/g;
const BASE64_BLOB = /[A-Za-z0-9+/]{2048,}={0,2}/g;
const PACKER = /\beval\s*\(\s*function\s*\(\s*p\s*,\s*a\s*,\s*c\s*,\s*k\s*,\s*e\s*,/;
const ROTATION_LOOP = /\bwhile\s*\(\s*!!\s*\[\s*\]\s*\)/;
const ROTATION_SHIFT = /\[\s*['"]push['"]\s*\]\s*\(\s*[\w$]{1,40}\s*\[\s*['"]shift['"]\s*\]\s*\(\s*\)\s*\)|\.push\s*\(\s*[\w$]{1,40}\.shift\s*\(\s*\)\s*\)/;
const FAR_RIGHT = /\S[ \t]{150,}(?=\S)/;
const DATA_URI_BEFORE = /data:[\w.+/-]{1,80};base64,$/;

/** Shows invisible and direction-changing characters as `<U+202E>` so a snippet can't hide or reorder text. */
export function revealHiddenCharacters(text: string): string {
	// eslint-disable-next-line no-misleading-character-class
	return text.replace(/[‪-‮⁦-⁩​-‏⁠﻿ㅤᅟᅠﾠ]/g, ch => `<U+${ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}>`);
}

function countMatches(text: string, re: RegExp, cap: number): number {
	re.lastIndex = 0;
	let n = 0;
	while (n < cap && re.exec(text)) {
		n++;
	}
	re.lastIndex = 0;
	return n;
}

/** Signs that a file's code is hidden: obfuscator output, packers, Trojan Source characters and the like. */
export function analyzeObfuscation(rel: string, text: string): IObfuscationHit[] {
	const path = rel.replace(/\\/g, '/');
	const isCode = CODE_FILE.test(path);
	if (!isCode) {
		return [];
	}
	const generated = GENERATED_PATH.test(path);
	const isScript = SCRIPT_FILE.test(path);
	const hits: IObfuscationHit[] = [];
	const lines = text.split('\n');
	let longLine = -1;
	let farRight = -1;
	let farRightColumn = 0;
	let bidiLine = -1;
	let bidiColumn = 0;
	let invisibleLine = -1;
	let invisibleColumn = 0;
	let obfIdentifiers = 0;
	let firstObfLine = -1;
	let hexLine = -1;
	let packerLine = -1;
	let rotationLoop = -1;
	let rotationShift = false;
	let blobLine = -1;
	let blobColumn = 0;
	let blobLength = 0;

	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		if (longLine < 0 && line.length > 1000 && !generated) {
			longLine = i;
		}
		const capped = line.length > 4000 ? line.slice(0, 4000) : line;
		if (bidiLine < 0) {
			BIDI.lastIndex = 0;
			const m = BIDI.exec(line);
			if (m) {
				bidiLine = i;
				bidiColumn = m.index;
			}
		}
		if (invisibleLine < 0) {
			INVISIBLE.lastIndex = 0;
			const m = INVISIBLE.exec(i === 0 ? line.replace(/^﻿/, ' ') : line);
			if (m) {
				invisibleLine = i;
				invisibleColumn = m.index;
			}
		}
		if (farRight < 0) {
			const m = FAR_RIGHT.exec(capped);
			if (m) {
				farRight = i;
				farRightColumn = m.index + m[0].length;
			}
		}
		if (isScript) {
			const ids = countMatches(line, OBF_IDENTIFIER, 10000);
			if (ids && firstObfLine < 0) {
				firstObfLine = i;
			}
			obfIdentifiers += ids;
			if (hexLine < 0 && line.length >= 200) {
				const escapes = countMatches(line, HEX_ESCAPE, 100000);
				if (escapes >= 50 && escapes * 4 >= line.length * 0.3) {
					hexLine = i;
				}
			}
			if (packerLine < 0 && PACKER.test(capped)) {
				packerLine = i;
			}
			if (rotationLoop < 0 && ROTATION_LOOP.test(line)) {
				rotationLoop = i;
			}
			if (!rotationShift && ROTATION_SHIFT.test(line)) {
				rotationShift = true;
			}
		}
		if (blobLine < 0 && line.length >= 2048) {
			BASE64_BLOB.lastIndex = 0;
			let m: RegExpExecArray | null;
			while ((m = BASE64_BLOB.exec(line))) {
				if (DATA_URI_BEFORE.test(line.slice(Math.max(0, m.index - 90), m.index))) {
					continue;
				}
				const sample = m[0].slice(0, 65536);
				const bytes = new Uint8Array(sample.length);
				for (let j = 0; j < sample.length; j++) {
					bytes[j] = sample.charCodeAt(j);
				}
				if (entropy(bytes) >= 5.2) {
					blobLine = i;
					blobColumn = m.index;
					blobLength = m[0].length;
					break;
				}
			}
			BASE64_BLOB.lastIndex = 0;
		}
	}

	const hit = (h: Omit<IObfuscationHit, 'line'> & { readonly index: number }) => {
		const { index, ...rest } = h;
		hits.push({ ...rest, line: index + 1 });
	};
	if (bidiLine >= 0) {
		hit({
			ruleId: 'obfuscation.trojanSource', severity: 'high', confidence: 'high', index: bidiLine, column: bidiColumn, length: 1, obfuscated: true,
			title: 'Hidden text-direction characters (Trojan Source)',
			what: 'The code contains invisible Unicode characters that change the direction text is displayed in.',
			how: 'The code you see in the editor is not the code that runs. This trick hides harmful logic from reviewers.',
			fix: 'Remove the direction characters (U+202A–U+202E, U+2066–U+2069) and review the line again.',
		});
	}
	if (invisibleLine >= 0) {
		hit({
			ruleId: 'obfuscation.invisibleCharacters', severity: 'medium', confidence: 'medium', index: invisibleLine, column: invisibleColumn, length: 1, obfuscated: true,
			title: 'Invisible characters in code',
			what: 'The code contains invisible characters (such as U+3164 or zero-width spaces) inside names.',
			how: 'Two names that look the same can be different, hiding a backdoor or an extra parameter.',
			fix: 'Remove the invisible characters and check which names were affected.',
		});
	}
	if (farRight >= 0) {
		hit({
			ruleId: 'obfuscation.farRightCode', severity: 'medium', confidence: 'medium', index: farRight, column: farRightColumn, length: Math.min(80, lines[farRight].length - farRightColumn), obfuscated: true,
			title: 'Code hidden far to the right',
			what: 'A line has code after 150 or more spaces, off the visible part of the editor.',
			how: 'Code pushed off-screen is easy to miss in a review, a known way to hide malicious commands.',
			fix: 'Scroll right to read the hidden code, then remove it if you don\'t need it.',
		});
	}
	if (obfIdentifiers >= 20) {
		hit({
			ruleId: 'obfuscation.obfuscatorIdentifiers', severity: 'medium', confidence: 'high', index: firstObfLine, column: Math.max(0, lines[firstObfLine].search(/_0x/)), length: 6, obfuscated: true,
			title: 'Obfuscated JavaScript',
			what: `The file uses ${obfIdentifiers} machine-generated names like \`_0x1a2b\`, the mark of a JavaScript obfuscator.`,
			how: 'Obfuscation makes it impossible to see what the code does. Open-source projects rarely ship obfuscated code; malware often does.',
			fix: 'Ask the authors for the readable source, or don\'t run this file.',
		});
	}
	if (rotationLoop >= 0 && rotationShift) {
		hit({
			ruleId: 'obfuscation.stringArrayRotation', severity: 'medium', confidence: 'high', index: rotationLoop, column: Math.max(0, lines[rotationLoop].search(/while/)), length: 5, obfuscated: true,
			title: 'Obfuscated strings (string-array rotation)',
			what: 'The file hides its strings in a shuffled array and unshuffles them at run time.',
			how: 'Every address, command and file name in the code is hidden, so its behavior can\'t be read.',
			fix: 'Ask the authors for the readable source, or don\'t run this file.',
		});
	}
	if (packerLine >= 0) {
		hit({
			ruleId: 'obfuscation.packer', severity: 'medium', confidence: 'high', index: packerLine, column: Math.max(0, lines[packerLine].search(/eval/)), length: 4, obfuscated: true,
			title: 'Packed JavaScript',
			what: 'The file is packed with `eval(function(p,a,c,k,e,…))`, which unpacks and runs hidden code.',
			how: 'The code that runs can\'t be read until it is unpacked.',
			fix: 'Unpack it to see what it does, or don\'t run this file.',
		});
	}
	if (hexLine >= 0) {
		hit({
			ruleId: 'obfuscation.hexStrings', severity: 'medium', confidence: 'medium', index: hexLine, column: Math.max(0, lines[hexLine].search(/\\x/)), length: 4, obfuscated: true,
			title: 'Strings hidden as hex escapes',
			what: 'A line is mostly `\\x..` escapes, which spell text that can\'t be read directly.',
			how: 'Hex escapes hide addresses and commands from reviewers and simple scanners.',
			fix: 'Decode the strings to see what they say.',
		});
	}
	if (blobLine >= 0) {
		hit({
			ruleId: 'obfuscation.encodedBlob', severity: 'low', confidence: 'medium', index: blobLine, column: blobColumn, length: Math.min(blobLength, 80), obfuscated: true,
			title: 'Large encoded data in code',
			what: `The file contains ${Math.round(blobLength / 1024)} KB of Base64-like encoded data.`,
			how: 'Encoded blobs can carry a hidden program that is decoded and run later.',
			fix: 'Check what the data decodes to and why it is embedded.',
		});
	}
	if (longLine >= 0) {
		hit({
			ruleId: 'obfuscation.longLine', severity: 'low', confidence: 'low', index: longLine, column: 1000, length: 80, obfuscated: false,
			title: 'Very long line in source code',
			what: `Line ${longLine + 1} is ${lines[longLine].length} characters long in a file that doesn't look minified.`,
			how: 'Very long lines can hide code beyond the edge of the editor.',
			fix: 'Check the end of the line.',
		});
	}
	return hits;
}
