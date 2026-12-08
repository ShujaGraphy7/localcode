/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ByteSource } from './reader';

/** Shannon entropy in bits per byte (0 = constant, 8 = random). */
export function entropy(bytes: Uint8Array): number {
	if (!bytes.length) {
		return 0;
	}
	const counts = new Uint32Array(256);
	for (let i = 0; i < bytes.length; i++) {
		counts[bytes[i]]++;
	}
	let e = 0;
	for (let i = 0; i < 256; i++) {
		if (counts[i]) {
			const p = counts[i] / bytes.length;
			e -= p * Math.log2(p);
		}
	}
	return e;
}

/** Entropy of a byte range read in 1 MB pieces (at most 64 MB). */
export function rangeEntropy(source: ByteSource, offset: number, length: number): number {
	const end = Math.min(source.size, offset + Math.min(length, 64 * 1024 * 1024));
	const counts = new Float64Array(256);
	let total = 0;
	for (let at = offset; at < end; at += 1024 * 1024) {
		const bytes = source.read(at, Math.min(1024 * 1024, end - at));
		for (let i = 0; i < bytes.length; i++) {
			counts[bytes[i]]++;
		}
		total += bytes.length;
	}
	let e = 0;
	for (let i = 0; i < 256; i++) {
		if (counts[i]) {
			const p = counts[i] / total;
			e -= p * Math.log2(p);
		}
	}
	return e;
}

/** Entropy per block across the file: a coarse map where packed or encrypted data stands out. */
export function entropyMap(source: ByteSource, blocks = 32): { offset: number; length: number; entropy: number }[] {
	if (!source.size) {
		return [];
	}
	const size = Math.max(4096, Math.ceil(source.size / blocks));
	const out: { offset: number; length: number; entropy: number }[] = [];
	for (let offset = 0; offset < source.size; offset += size) {
		const length = Math.min(size, source.size - offset);
		out.push({ offset, length, entropy: rangeEntropy(source, offset, length) });
	}
	return out;
}

const PACKER_SECTIONS: [RegExp, string][] = [
	[/^UPX\d?$/i, 'UPX'],
	[/^\.aspack$|^\.adata$/i, 'ASPack'],
	[/^\.MPRESS\d$/i, 'MPRESS'],
	[/^\.themida$|^\.winlice$/i, 'Themida/WinLicense'],
	[/^\.vmp\d$/i, 'VMProtect'],
	[/^\.enigma\d$/i, 'Enigma Protector'],
	[/^\.petite$/i, 'Petite'],
	[/^\.nsp\d$/i, 'NsPack'],
];

/** Hints that a program is packed or protected: known section names, high entropy, very few imports. */
export function packerHints(sections: readonly { name: string; entropy?: number; flags?: string }[], importCount: number | undefined): string[] {
	const hints = new Set<string>();
	for (const s of sections) {
		for (const [re, name] of PACKER_SECTIONS) {
			if (re.test(s.name.trim())) {
				hints.add(`section "${s.name}" suggests ${name}`);
			}
		}
		if (s.entropy !== undefined && s.entropy > 7.2) {
			hints.add(`section "${s.name || '(unnamed)'}" has very high entropy (${s.entropy.toFixed(2)}): packed, compressed or encrypted data`);
		}
		if (s.flags && s.flags.includes('W') && s.flags.includes('X')) {
			hints.add(`section "${s.name || '(unnamed)'}" is writable and executable (common in packers and self-modifying code)`);
		}
	}
	if (importCount !== undefined && importCount > 0 && importCount < 5) {
		hints.add(`only ${importCount} imported functions (packers resolve the rest at run time)`);
	}
	return [...hints];
}
