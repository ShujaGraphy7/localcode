/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ByteSource } from './reader';

export interface FoundString {
	readonly offset: number;
	readonly encoding: 'ascii' | 'utf16';
	readonly text: string;
}

export interface StringsOptions {
	readonly minLength?: number;
	readonly encoding?: 'ascii' | 'utf16' | 'both';
	/** Only strings containing this text (case-insensitive). */
	readonly query?: string;
	/** Skip this many matching strings (paging). */
	readonly skip?: number;
	readonly limit?: number;
	/** Most bytes to scan. */
	readonly maxBytes?: number;
}

export interface StringsResult {
	readonly strings: FoundString[];
	/** More matching strings exist after these. */
	readonly more: boolean;
	readonly scannedBytes: number;
}

const CHUNK = 1024 * 1024;
const MAX_STRING = 1024;

function printable(b: number): boolean {
	return (b >= 0x20 && b < 0x7f) || b === 0x09;
}

/**
 * Printable ASCII and UTF-16LE strings, like the `strings` tool, scanned in 1 MB chunks. Strings
 * longer than 1024 characters are cut.
 */
export function extractStrings(source: ByteSource, options: StringsOptions = {}): StringsResult {
	const minLength = Math.max(3, options.minLength ?? 5);
	const encoding = options.encoding ?? 'both';
	const query = options.query?.toLowerCase();
	const skip = options.skip ?? 0;
	const limit = options.limit ?? 200;
	const end = Math.min(source.size, options.maxBytes ?? 64 * 1024 * 1024);
	const found: FoundString[] = [];
	let matched = 0;
	let more = false;

	const emit = (offset: number, enc: 'ascii' | 'utf16', text: string): boolean => {
		if (query && !text.toLowerCase().includes(query)) {
			return true;
		}
		if (matched++ < skip) {
			return true;
		}
		if (found.length >= limit) {
			more = true;
			return false;
		}
		found.push({ offset, encoding: enc, text });
		return true;
	};

	// ASCII runs.
	let asciiStart = -1;
	let ascii = '';
	// UTF-16LE runs: printable byte followed by 0x00, tracked separately for even and odd alignment.
	const wide = [{ start: -1, text: '' }, { start: -1, text: '' }];
	const all: FoundString[] = [];
	let stop = false;

	for (let chunkStart = 0; chunkStart < end && !stop; chunkStart += CHUNK) {
		const bytes = source.read(chunkStart, Math.min(CHUNK, end - chunkStart));
		for (let i = 0; i < bytes.length; i++) {
			const pos = chunkStart + i;
			const b = bytes[i];
			if (encoding !== 'utf16') {
				if (printable(b)) {
					if (asciiStart < 0) {
						asciiStart = pos;
						ascii = '';
					}
					if (ascii.length < MAX_STRING) {
						ascii += String.fromCharCode(b);
					}
				} else if (asciiStart >= 0) {
					if (ascii.length >= minLength) {
						all.push({ offset: asciiStart, encoding: 'ascii', text: ascii });
					}
					asciiStart = -1;
				}
			}
			if (encoding !== 'ascii' && i + 1 < bytes.length) {
				const w = wide[pos & 1];
				if (printable(b) && bytes[i + 1] === 0) {
					if (w.start < 0 || pos !== w.start + w.text.length * 2) {
						if (w.start >= 0 && w.text.length >= minLength) {
							all.push({ offset: w.start, encoding: 'utf16', text: w.text });
						}
						w.start = pos;
						w.text = '';
					}
					if (w.text.length < MAX_STRING) {
						w.text += String.fromCharCode(b);
					}
				} else if (w.start >= 0 && pos >= w.start + w.text.length * 2) {
					if (w.text.length >= minLength) {
						all.push({ offset: w.start, encoding: 'utf16', text: w.text });
					}
					w.start = -1;
				}
			}
		}
		// Emit what this chunk found, in file order.
		all.sort((a, b) => a.offset - b.offset);
		for (const s of all) {
			if (!emit(s.offset, s.encoding, s.text)) {
				stop = true;
				break;
			}
		}
		all.length = 0;
	}
	if (!stop) {
		const tail: FoundString[] = [];
		if (asciiStart >= 0 && ascii.length >= minLength) {
			tail.push({ offset: asciiStart, encoding: 'ascii', text: ascii });
		}
		for (const w of wide) {
			if (w.start >= 0 && w.text.length >= minLength) {
				tail.push({ offset: w.start, encoding: 'utf16', text: w.text });
			}
		}
		tail.sort((a, b) => a.offset - b.offset).every(s => emit(s.offset, s.encoding, s.text));
	}
	return { strings: found, more, scannedBytes: end };
}
