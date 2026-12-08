/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { isElf } from './elf';
import { machOMagic } from './macho';
import { isPe } from './pe';
import { Reader, latin1 } from './reader';
import { isWasm } from './wasm';

export type BinaryKind =
	| 'pe' | 'dotnet' | 'elf' | 'macho' | 'wasm' | 'dex' | 'apk' | 'jar' | 'ipa' | 'zip' | 'class' | 'pyc'
	| 'gzip' | 'xz' | '7z' | 'cab' | 'bzip2' | 'zstd' | 'rar' | 'pdf' | 'script' | 'dos' | 'unknown';

export interface FileTypeInfo {
	readonly kind: BinaryKind;
	readonly description: string;
	/** Extra detail, e.g. the Python version of a .pyc or the Java version of a class file. */
	readonly detail?: string;
	/** File names inside a ZIP-based file (APK, JAR, IPA, ZIP), at most 2000. */
	readonly entries?: string[];
}

/** First version of each CPython bytecode magic range (the 2-byte little-endian magic number). */
const PYC_MAGIC: [number, string][] = [
	[20121, 'Python 1.5'], [50823, 'Python 2.2'], [62011, 'Python 2.3'], [62041, 'Python 2.4'], [62071, 'Python 2.5'],
	[62161, 'Python 2.6'], [62171, 'Python 2.7'], [3000, 'Python 3.0'], [3141, 'Python 3.1'], [3150, 'Python 3.2'],
	[3190, 'Python 3.3'], [3250, 'Python 3.4'], [3320, 'Python 3.5'], [3360, 'Python 3.6'], [3390, 'Python 3.7'],
	[3400, 'Python 3.8'], [3420, 'Python 3.9'], [3430, 'Python 3.10'], [3450, 'Python 3.11'], [3500, 'Python 3.12'],
	[3550, 'Python 3.13'], [3600, 'Python 3.14'],
];

function pycVersion(magic: number): string | undefined {
	// Python 2 numbers (> 20000) and Python 3 numbers (3000-3999) are separate ranges.
	const ranges = PYC_MAGIC.filter(([n]) => magic >= 20000 ? n >= 20000 : n < 20000).sort((a, b) => a[0] - b[0]);
	let version: string | undefined;
	for (const [start, name] of ranges) {
		if (magic >= start) {
			version = name;
		}
	}
	return version;
}

const JAVA_VERSIONS: Record<number, string> = { 45: 'Java 1.1', 46: 'Java 1.2', 47: 'Java 1.3', 48: 'Java 1.4', 49: 'Java 5', 50: 'Java 6', 51: 'Java 7', 52: 'Java 8' };

function startsWith(bytes: Uint8Array, magic: number[]): boolean {
	return magic.every((b, i) => bytes[i] === b);
}

/** Names in a ZIP's central directory (found from the end-of-central-directory record). */
export function zipEntries(r: Reader, max = 2000): string[] | undefined {
	const le = r.withEndian(true);
	const tail = Math.min(r.size, 65_557);
	const start = r.size - tail;
	const bytes = le.bytes(start, tail);
	let eocd = -1;
	for (let i = bytes.length - 22; i >= 0; i--) {
		if (bytes[i] === 0x50 && bytes[i + 1] === 0x4b && bytes[i + 2] === 0x05 && bytes[i + 3] === 0x06) {
			eocd = start + i;
			break;
		}
	}
	if (eocd < 0) {
		return undefined;
	}
	const count = le.u16(eocd + 10);
	let pos = le.u32(eocd + 16);
	const names: string[] = [];
	for (let i = 0; i < Math.min(count, max) && pos + 46 <= r.size; i++) {
		if (le.u32(pos) !== 0x02014b50) {
			break;
		}
		const nameLength = le.u16(pos + 28);
		const extra = le.u16(pos + 30);
		const comment = le.u16(pos + 32);
		names.push(latin1(le.bytes(pos + 46, nameLength)));
		pos += 46 + nameLength + extra + comment;
	}
	return names;
}

/** Identifies a file from its first bytes and a little structure. */
export function detectFileType(r: Reader): FileTypeInfo {
	const head = r.bytes(0, Math.min(r.size, 64));
	if (isPe(r)) {
		return { kind: 'pe', description: 'Windows program or library (PE)' };
	}
	if (head[0] === 0x4d && head[1] === 0x5a) {
		return { kind: 'dos', description: 'MS-DOS program (MZ)' };
	}
	if (isElf(r)) {
		return { kind: 'elf', description: 'ELF program or library (Linux, Android, BSD)' };
	}
	const macho = machOMagic(r);
	if (macho) {
		return { kind: 'macho', description: macho === 'fat' ? 'Mach-O universal binary (macOS/iOS)' : 'Mach-O program or library (macOS/iOS)' };
	}
	if (startsWith(head, [0xca, 0xfe, 0xba, 0xbe]) && r.size >= 10) {
		const major = r.withEndian(false).u16(6);
		return { kind: 'class', description: 'Java class file', detail: JAVA_VERSIONS[major] ?? (major > 52 ? `Java ${major - 44}` : `class version ${major}`) };
	}
	if (isWasm(r)) {
		return { kind: 'wasm', description: 'WebAssembly module' };
	}
	if (startsWith(head, [0x64, 0x65, 0x78, 0x0a])) {
		return { kind: 'dex', description: 'Android DEX bytecode', detail: `format ${latin1(head.subarray(4, 7))}` };
	}
	if (startsWith(head, [0x50, 0x4b, 0x03, 0x04]) || startsWith(head, [0x50, 0x4b, 0x05, 0x06])) {
		let entries: string[] = [];
		try {
			entries = zipEntries(r) ?? [];
		} catch {
			// A damaged central directory: still a ZIP, just without a file list.
		}
		const has = (re: RegExp) => entries.some(e => re.test(e));
		if (has(/^AndroidManifest\.xml$/) && has(/^classes\d*\.dex$/)) {
			return { kind: 'apk', description: 'Android app (APK)', entries };
		}
		if (has(/^Payload\/[^/]+\.app\//)) {
			return { kind: 'ipa', description: 'iOS app (IPA)', entries };
		}
		if (has(/\.class$/) || has(/^META-INF\/MANIFEST\.MF$/)) {
			return { kind: 'jar', description: 'Java archive (JAR)', entries };
		}
		return { kind: 'zip', description: 'ZIP archive', entries };
	}
	if (r.size >= 16 && head[2] === 0x0d && head[3] === 0x0a) {
		const version = pycVersion(head[0] | (head[1] << 8));
		if (version) {
			return { kind: 'pyc', description: 'Python compiled bytecode (.pyc)', detail: version };
		}
	}
	if (startsWith(head, [0x1f, 0x8b])) {
		return { kind: 'gzip', description: 'gzip compressed data' };
	}
	if (startsWith(head, [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00])) {
		return { kind: 'xz', description: 'xz compressed data' };
	}
	if (startsWith(head, [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])) {
		return { kind: '7z', description: '7-Zip archive' };
	}
	if (startsWith(head, [0x4d, 0x53, 0x43, 0x46])) {
		return { kind: 'cab', description: 'Microsoft cabinet archive' };
	}
	if (startsWith(head, [0x42, 0x5a, 0x68])) {
		return { kind: 'bzip2', description: 'bzip2 compressed data' };
	}
	if (startsWith(head, [0x28, 0xb5, 0x2f, 0xfd])) {
		return { kind: 'zstd', description: 'Zstandard compressed data' };
	}
	if (startsWith(head, [0x52, 0x61, 0x72, 0x21])) {
		return { kind: 'rar', description: 'RAR archive' };
	}
	if (startsWith(head, [0x25, 0x50, 0x44, 0x46])) {
		return { kind: 'pdf', description: 'PDF document' };
	}
	if (startsWith(head, [0x23, 0x21])) {
		const line = latin1(head).split('\n')[0];
		return { kind: 'script', description: 'script', detail: line };
	}
	return { kind: 'unknown', description: 'unknown or data file' };
}
