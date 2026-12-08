/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { MAX_TABLE_ENTRIES, ParseError, Reader, hex } from './reader';

/** macOS and iOS executables, dylibs and bundles (Mach-O), including universal (fat) files. */
export interface MachOInfo {
	readonly format: 'macho';
	/** One entry per architecture (one for a thin file). */
	readonly slices: MachOSlice[];
	readonly universal: boolean;
}

export interface MachOSlice {
	readonly cpu: string;
	readonly bits: 32 | 64;
	readonly kind: string;
	readonly offset: number;
	readonly size: number;
	readonly segments: { readonly name: string; readonly address: string; readonly size: number; readonly protection: string; readonly sections: string[] }[];
	readonly dylibs: string[];
	readonly rpaths: string[];
	readonly installName?: string;
	readonly entryOffset?: number;
	readonly uuid?: string;
	readonly minOs?: string;
	readonly imports: string[];
	readonly exports: string[];
	readonly codeSignature: boolean;
	readonly encrypted: boolean;
	readonly pie: boolean;
}

const CPUS: Record<number, string> = { 7: 'x86', 0x01000007: 'x86-64', 12: 'ARM', 0x0100000c: 'ARM64', 0x0200000c: 'ARM64_32', 18: 'PowerPC', 0x01000012: 'PowerPC64' };
const FILE_TYPES: Record<number, string> = { 1: 'object', 2: 'executable', 4: 'core', 5: 'preloaded', 6: 'dynamic library', 7: 'dynamic linker', 8: 'bundle', 9: 'dylib stub', 10: 'debug symbols (dSYM)', 11: 'kernel extension' };
const PLATFORMS: Record<number, string> = { 1: 'macOS', 2: 'iOS', 3: 'tvOS', 4: 'watchOS', 6: 'Mac Catalyst', 7: 'iOS Simulator', 11: 'visionOS' };

const MH_MAGIC = 0xfeedface;
const MH_MAGIC_64 = 0xfeedfacf;
const FAT_MAGIC = 0xcafebabe;
const FAT_MAGIC_64 = 0xcafebabf;

/** Mach-O magic at the start: thin (either byte order) or fat. */
export function machOMagic(r: Reader): 'thin' | 'fat' | undefined {
	if (r.size < 32) {
		return undefined;
	}
	const be = r.withEndian(false).u32(0);
	const le = r.withEndian(true).u32(0);
	if (le === MH_MAGIC || le === MH_MAGIC_64 || be === MH_MAGIC || be === MH_MAGIC_64) {
		return 'thin';
	}
	if (be === FAT_MAGIC || be === FAT_MAGIC_64) {
		// Java class files share 0xcafebabe: a fat header has a small architecture count, a class
		// file has its version (45 or more) there.
		const count = r.withEndian(false).u32(4);
		return count > 0 && count < 20 ? 'fat' : undefined;
	}
	return undefined;
}

export function parseMachO(reader: Reader): MachOInfo {
	const magic = machOMagic(reader);
	if (!magic) {
		throw new ParseError('not a Mach-O file');
	}
	if (magic === 'thin') {
		return { format: 'macho', universal: false, slices: [parseSlice(reader, 0, reader.size)] };
	}
	const be = reader.withEndian(false);
	const is64 = be.u32(0) === FAT_MAGIC_64;
	const count = Math.min(be.u32(4), 8);
	const slices: MachOSlice[] = [];
	for (let i = 0; i < count; i++) {
		const a = 8 + i * (is64 ? 32 : 20);
		const offset = is64 ? be.u64(a + 8) : be.u32(a + 8);
		const size = is64 ? be.u64(a + 16) : be.u32(a + 12);
		if (offset + size > reader.size) {
			throw new ParseError(`architecture ${i} is outside the file`);
		}
		slices.push(parseSlice(reader, offset, size));
	}
	return { format: 'macho', universal: true, slices };
}

function parseSlice(reader: Reader, base: number, size: number): MachOSlice {
	const le = reader.withEndian(true).u32(base);
	const r = reader.withEndian(le === MH_MAGIC || le === MH_MAGIC_64);
	const magic = r.u32(base);
	const is64 = magic === MH_MAGIC_64;
	const cpu = r.u32(base + 4);
	const fileType = r.u32(base + 12);
	const ncmds = Math.min(r.u32(base + 16), 4096);
	const flags = r.u32(base + 24);
	let cmd = base + (is64 ? 32 : 28);
	const end = base + size;

	const segments: MachOSlice['segments'] = [];
	const dylibs: string[] = [];
	const rpaths: string[] = [];
	let installName: string | undefined;
	let entryOffset: number | undefined;
	let uuid: string | undefined;
	let minOs: string | undefined;
	let codeSignature = false;
	let encrypted = false;
	let symtab: { symoff: number; nsyms: number; stroff: number; strsize: number } | undefined;
	const lcStr = (at: number, cmdsize: number) => {
		const offset = r.u32(at + 8);
		return offset < cmdsize ? r.cstr(at + offset, Math.min(cmdsize - offset, 1024)) : '';
	};

	for (let i = 0; i < ncmds; i++) {
		if (cmd + 8 > end) {
			break;
		}
		const type = r.u32(cmd);
		const cmdsize = r.u32(cmd + 4);
		if (cmdsize < 8 || cmd + cmdsize > end) {
			throw new ParseError(`load command ${i} has a bad size`);
		}
		const t = type & 0x7fffffff;
		if (type === 0x1 || type === 0x19) { // LC_SEGMENT, LC_SEGMENT_64
			const seg64 = type === 0x19;
			const name = r.fixedStr(cmd + 8, 16);
			const address = hex(seg64 ? r.u64big(cmd + 24) : BigInt(r.u32(cmd + 24)));
			const vmsize = seg64 ? Number(r.u64big(cmd + 32) & 0xffffffffffffn) : r.u32(cmd + 28);
			const initprot = r.u32(cmd + (seg64 ? 60 : 44));
			const nsects = Math.min(r.u32(cmd + (seg64 ? 64 : 48)), 256);
			const sections: string[] = [];
			const sectStart = cmd + (seg64 ? 72 : 56);
			for (let s = 0; s < nsects; s++) {
				sections.push(r.fixedStr(sectStart + s * (seg64 ? 80 : 68), 16));
			}
			segments.push({ name, address, size: vmsize, protection: `${initprot & 1 ? 'r' : '-'}${initprot & 2 ? 'w' : '-'}${initprot & 4 ? 'x' : '-'}`, sections });
		} else if (t === 0xc || t === 0x18 || t === 0x1f || t === 0x23) { // LC_LOAD_DYLIB, LC_LOAD_WEAK_DYLIB, LC_REEXPORT_DYLIB, LC_LOAD_UPWARD_DYLIB
			dylibs.push(lcStr(cmd, cmdsize));
		} else if (type === 0xd) { // LC_ID_DYLIB
			installName = lcStr(cmd, cmdsize);
		} else if (t === 0x1c) { // LC_RPATH
			rpaths.push(lcStr(cmd, cmdsize));
		} else if (t === 0x28) { // LC_MAIN
			entryOffset = r.u64(cmd + 8);
		} else if (type === 0x1b) { // LC_UUID
			const b = r.bytes(cmd + 8, 16);
			uuid = [...b].map(x => x.toString(16).padStart(2, '0')).join('').replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-').toUpperCase();
		} else if (type === 0x32) { // LC_BUILD_VERSION
			const platform = r.u32(cmd + 8);
			const v = r.u32(cmd + 12);
			minOs = `${PLATFORMS[platform] ?? `platform ${platform}`} ${v >>> 16}.${(v >> 8) & 0xff}`;
		} else if (type === 0x24 || type === 0x25) { // LC_VERSION_MIN_MACOSX / IPHONEOS
			const v = r.u32(cmd + 8);
			minOs = `${type === 0x24 ? 'macOS' : 'iOS'} ${v >>> 16}.${(v >> 8) & 0xff}`;
		} else if (type === 0x1d) { // LC_CODE_SIGNATURE
			codeSignature = true;
		} else if (type === 0x21 || type === 0x2c) { // LC_ENCRYPTION_INFO(_64)
			encrypted = encrypted || r.u32(cmd + 16) !== 0;
		} else if (type === 0x2) { // LC_SYMTAB
			symtab = { symoff: r.u32(cmd + 8), nsyms: r.u32(cmd + 12), stroff: r.u32(cmd + 16), strsize: r.u32(cmd + 20) };
		}
		cmd += cmdsize;
	}

	// Symbols: undefined external symbols are imports, defined external ones exports.
	const imports: string[] = [];
	const exports: string[] = [];
	if (symtab) {
		const entsize = is64 ? 16 : 12;
		const count = Math.min(symtab.nsyms, MAX_TABLE_ENTRIES);
		for (let i = 0; i < count; i++) {
			const s = base + symtab.symoff + i * entsize;
			if (s + entsize > end) {
				break;
			}
			const strx = r.u32(s);
			const ntype = r.u8(s + 4);
			if (ntype & 0xe0 || !(ntype & 0x01) || strx >= symtab.strsize) {
				continue; // debug (stab) entries and non-external symbols
			}
			let name: string;
			try {
				name = r.cstr(base + symtab.stroff + strx, 512);
			} catch {
				continue;
			}
			if ((ntype & 0x0e) === 0x0) {
				imports.push(name);
			} else if ((ntype & 0x0e) === 0xe) {
				exports.push(name);
			}
		}
	}

	return {
		// arm64e (pointer authentication) differs from arm64 only in the CPU subtype.
		cpu: cpu === 0x0100000c && (r.u32(base + 8) & 0xff) === 2 ? 'ARM64e' : CPUS[cpu] ?? hex(cpu),
		bits: is64 ? 64 : 32,
		kind: FILE_TYPES[fileType] ?? `file type ${fileType}`,
		offset: base,
		size,
		segments,
		dylibs,
		rpaths,
		...(installName ? { installName } : {}),
		...(entryOffset !== undefined ? { entryOffset } : {}),
		...(uuid ? { uuid } : {}),
		...(minOs ? { minOs } : {}),
		imports,
		exports,
		codeSignature,
		encrypted,
		pie: (flags & 0x200000) !== 0,
	};
}
