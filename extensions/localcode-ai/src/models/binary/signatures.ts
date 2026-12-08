/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ByteSource, Reader } from './reader';
import { isPe } from './pe';

/** A file format found inside another file (like binwalk's signature scan). */
export interface EmbeddedFile {
	readonly offset: number;
	readonly kind: string;
}

interface Signature {
	readonly kind: string;
	readonly magic: number[];
	/** Extra check at the match, to cut false positives. */
	readonly check?: (r: Reader, offset: number) => boolean;
}

const SIGNATURES: Signature[] = [
	{ kind: 'ZIP archive', magic: [0x50, 0x4b, 0x03, 0x04], check: (r, o) => r.u16(o + 4) <= 63 && (r.u16(o + 8) === 0 || r.u16(o + 8) === 8) },
	{ kind: 'gzip data', magic: [0x1f, 0x8b, 0x08], check: (r, o) => (r.u8(o + 3) & 0xe0) === 0 },
	{ kind: 'xz data', magic: [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00] },
	{ kind: 'bzip2 data', magic: [0x42, 0x5a, 0x68], check: (r, o) => { const level = r.u8(o + 3); return level >= 0x31 && level <= 0x39 && r.u32(o + 4) === 0x26594131; } },
	{ kind: '7-Zip archive', magic: [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c] },
	{ kind: 'Zstandard data', magic: [0x28, 0xb5, 0x2f, 0xfd] },
	{ kind: 'RAR archive', magic: [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07] },
	{ kind: 'SquashFS file system', magic: [0x68, 0x73, 0x71, 0x73] },
	{ kind: 'SquashFS file system (big-endian)', magic: [0x73, 0x71, 0x73, 0x68] },
	{ kind: 'CramFS file system', magic: [0x45, 0x3d, 0xcd, 0x28] },
	{ kind: 'cpio archive', magic: [0x30, 0x37, 0x30, 0x37, 0x30, 0x31] },
	{ kind: 'U-Boot image', magic: [0x27, 0x05, 0x19, 0x56] },
	{ kind: 'ELF program', magic: [0x7f, 0x45, 0x4c, 0x46], check: (r, o) => { const c = r.u8(o + 4); const d = r.u8(o + 5); return (c === 1 || c === 2) && (d === 1 || d === 2); } },
	{ kind: 'Windows program (PE)', magic: [0x4d, 0x5a], check: (r, o) => { try { const peOffset = r.u32(o + 0x3c); return peOffset < 0x1000 && isPe(new Reader(shifted(r.source, o))); } catch { return false; } } },
	{ kind: 'Mach-O program', magic: [0xcf, 0xfa, 0xed, 0xfe] },
	{ kind: 'Mach-O program (32-bit)', magic: [0xce, 0xfa, 0xed, 0xfe] },
	{ kind: 'PNG image', magic: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] },
	{ kind: 'JPEG image', magic: [0xff, 0xd8, 0xff], check: (r, o) => { const m = r.u8(o + 3); return m === 0xe0 || m === 0xe1 || m === 0xdb || m === 0xee; } },
	{ kind: 'PDF document', magic: [0x25, 0x50, 0x44, 0x46, 0x2d] },
	{ kind: 'PEM key or certificate', magic: [0x2d, 0x2d, 0x2d, 0x2d, 0x2d, 0x42, 0x45, 0x47, 0x49, 0x4e, 0x20] },
	{ kind: 'SQLite database', magic: [0x53, 0x51, 0x4c, 0x69, 0x74, 0x65, 0x20, 0x66, 0x6f, 0x72, 0x6d, 0x61, 0x74, 0x20, 0x33, 0x00] },
	{ kind: 'Android DEX code', magic: [0x64, 0x65, 0x78, 0x0a] },
	{ kind: 'WebAssembly module', magic: [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00] },
];

/** A view of a source that starts at `offset`. */
function shifted(source: ByteSource, offset: number): ByteSource {
	return new ByteSource(source.size - offset, (o, length) => source.read(offset + o, Math.min(length, source.size - offset - o)));
}

/**
 * Embedded files and data by magic number (at most `limit`, scanning at most 64 MB). The file's
 * own header at offset 0 is not reported.
 */
export function scanSignatures(source: ByteSource, limit = 200): EmbeddedFile[] {
	const r = new Reader(source, true);
	const end = Math.min(source.size, 64 * 1024 * 1024);
	const byFirst = new Map<number, Signature[]>();
	for (const s of SIGNATURES) {
		byFirst.set(s.magic[0], [...(byFirst.get(s.magic[0]) ?? []), s]);
	}
	const found: EmbeddedFile[] = [];
	const CHUNK = 1024 * 1024;
	for (let chunkStart = 0; chunkStart < end && found.length < limit; chunkStart += CHUNK) {
		const bytes = source.read(chunkStart, Math.min(CHUNK, end - chunkStart));
		for (let i = 0; i < bytes.length && found.length < limit; i++) {
			const candidates = byFirst.get(bytes[i]);
			const pos = chunkStart + i;
			if (!candidates || pos === 0) {
				continue;
			}
			for (const s of candidates) {
				if (pos + s.magic.length > source.size) {
					continue;
				}
				let ok = true;
				for (let k = 1; k < s.magic.length && ok; k++) {
					ok = (i + k < bytes.length ? bytes[i + k] : r.u8(pos + k)) === s.magic[k];
				}
				if (ok && s.check) {
					try {
						ok = s.check(r, pos);
					} catch {
						ok = false;
					}
				}
				if (ok) {
					found.push({ offset: pos, kind: s.kind });
					break;
				}
			}
		}
	}
	return found;
}
