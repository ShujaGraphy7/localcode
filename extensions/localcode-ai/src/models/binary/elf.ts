/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { MAX_TABLE_ENTRIES, ParseError, Reader, hex } from './reader';

/** Linux, Android and BSD executables, shared libraries and objects (ELF). */
export interface ElfInfo {
	readonly format: 'elf';
	readonly bits: 32 | 64;
	readonly endian: 'little' | 'big';
	readonly kind: string;
	readonly machine: string;
	readonly osAbi: string;
	readonly entryPoint: string;
	readonly interpreter?: string;
	readonly needed: string[];
	readonly soname?: string;
	readonly sections: ElfSection[];
	readonly segments: string[];
	readonly imports: string[];
	readonly exports: string[];
	readonly functions: { readonly name: string; readonly address: string }[];
	readonly stripped: boolean;
	readonly hardening: string[];
}

export interface ElfSection { readonly name: string; readonly type: string; readonly address: string; readonly offset: number; readonly size: number; readonly flags: string }

const MACHINES: Record<number, string> = { 3: 'x86', 62: 'x86-64', 40: 'ARM', 183: 'AArch64', 8: 'MIPS', 20: 'PowerPC', 21: 'PowerPC64', 243: 'RISC-V', 2: 'SPARC', 43: 'SPARC V9', 22: 'S/390', 258: 'LoongArch', 247: 'eBPF' };
const TYPES: Record<number, string> = { 1: 'relocatable object', 2: 'executable', 3: 'shared object or PIE executable', 4: 'core dump' };
const OS_ABI: Record<number, string> = { 0: 'System V', 3: 'Linux', 6: 'Solaris', 9: 'FreeBSD', 12: 'OpenBSD', 97: 'ARM', 255: 'standalone' };
const SECTION_TYPES: Record<number, string> = { 1: 'PROGBITS', 2: 'SYMTAB', 3: 'STRTAB', 4: 'RELA', 5: 'HASH', 6: 'DYNAMIC', 7: 'NOTE', 8: 'NOBITS', 9: 'REL', 11: 'DYNSYM', 14: 'INIT_ARRAY', 15: 'FINI_ARRAY' };
const SEGMENT_TYPES: Record<number, string> = { 1: 'LOAD', 2: 'DYNAMIC', 3: 'INTERP', 4: 'NOTE', 6: 'PHDR', 7: 'TLS', 0x6474e550: 'GNU_EH_FRAME', 0x6474e551: 'GNU_STACK', 0x6474e552: 'GNU_RELRO', 0x6474e553: 'GNU_PROPERTY' };

export function isElf(r: Reader): boolean {
	try {
		const b = r.bytes(0, 4);
		return r.size >= 52 && b[0] === 0x7f && b[1] === 0x45 && b[2] === 0x4c && b[3] === 0x46;
	} catch {
		return false;
	}
}

export function parseElf(reader: Reader): ElfInfo {
	const ident = reader.bytes(0, 16);
	if (ident[0] !== 0x7f || ident[1] !== 0x45 || ident[2] !== 0x4c || ident[3] !== 0x46) {
		throw new ParseError('not an ELF file');
	}
	const bits = ident[4] === 2 ? 64 : ident[4] === 1 ? 32 : 0;
	if (!bits) {
		throw new ParseError(`unknown ELF class ${ident[4]}`);
	}
	const r = reader.withEndian(ident[5] !== 2);
	const is64 = bits === 64;
	const word = (o: number) => is64 ? r.u64(o) : r.u32(o);
	const addr = (o: number) => hex(is64 ? r.u64big(o) : BigInt(r.u32(o)));
	const type = r.u16(16);
	const machine = r.u16(18);
	const entry = addr(24);
	const phoff = word(is64 ? 32 : 28);
	const shoff = word(is64 ? 40 : 32);
	const phentsize = r.u16(is64 ? 54 : 42);
	const phnum = Math.min(r.u16(is64 ? 56 : 44), 512);
	const shentsize = r.u16(is64 ? 58 : 46);
	const shnum = Math.min(r.u16(is64 ? 60 : 48), 4096);
	const shstrndx = r.u16(is64 ? 62 : 50);

	// Section headers.
	interface RawSection { name: number; type: number; flags: number; addr: string; offset: number; size: number; link: number; entsize: number }
	const raw: RawSection[] = [];
	if (shoff && shnum && shentsize >= (is64 ? 64 : 40)) {
		for (let i = 0; i < shnum; i++) {
			const s = shoff + i * shentsize;
			raw.push({
				name: r.u32(s),
				type: r.u32(s + 4),
				flags: word(s + 8),
				addr: addr(is64 ? s + 16 : s + 12),
				offset: word(is64 ? s + 24 : s + 16),
				size: word(is64 ? s + 32 : s + 20),
				link: r.u32(is64 ? s + 40 : s + 24),
				entsize: word(is64 ? s + 56 : s + 36),
			});
		}
	}
	const shstr = raw[shstrndx];
	const sectionName = (i: number) => {
		try {
			return shstr ? r.cstr(shstr.offset + raw[i].name, 128) : '';
		} catch {
			return '?';
		}
	};
	const sections: ElfSection[] = raw.map((s, i) => ({
		name: sectionName(i),
		type: SECTION_TYPES[s.type] ?? hex(s.type),
		address: s.addr,
		offset: s.offset,
		size: s.size,
		flags: `${s.flags & 0x2 ? 'A' : '-'}${s.flags & 0x1 ? 'W' : '-'}${s.flags & 0x4 ? 'X' : '-'}`,
	}));

	// Program headers.
	const segments: string[] = [];
	let interpreter: string | undefined;
	let gnuStackExec: boolean | undefined;
	let relro = false;
	if (phoff && phnum && phentsize >= (is64 ? 56 : 32)) {
		for (let i = 0; i < phnum; i++) {
			const p = phoff + i * phentsize;
			const ptype = r.u32(p);
			const pflags = r.u32(is64 ? p + 4 : p + 24);
			const poffset = word(is64 ? p + 8 : p + 4);
			const pfilesz = word(is64 ? p + 32 : p + 16);
			const name = SEGMENT_TYPES[ptype] ?? hex(ptype);
			segments.push(`${name} ${pflags & 4 ? 'R' : '-'}${pflags & 2 ? 'W' : '-'}${pflags & 1 ? 'X' : '-'}`);
			if (ptype === 3) {
				try {
					interpreter = r.cstr(poffset, Math.min(pfilesz, 256));
				} catch {
					// ignore a broken interpreter path
				}
			} else if (ptype === 0x6474e551) {
				gnuStackExec = (pflags & 1) !== 0;
			} else if (ptype === 0x6474e552) {
				relro = true;
			}
		}
	}

	// Dynamic section: needed libraries, soname, BIND_NOW.
	const needed: string[] = [];
	let soname: string | undefined;
	let bindNow = false;
	const dynamic = raw.find(s => s.type === 6);
	if (dynamic) {
		const strtab = raw[dynamic.link];
		const entsize = is64 ? 16 : 8;
		for (let i = 0; i < Math.min(dynamic.size / entsize, 4096); i++) {
			const d = dynamic.offset + i * entsize;
			const tag = word(d);
			const value = word(d + (is64 ? 8 : 4));
			if (tag === 0) {
				break;
			}
			const str = () => {
				try {
					return strtab ? r.cstr(strtab.offset + value, 256) : '';
				} catch {
					return '?';
				}
			};
			if (tag === 1) {
				needed.push(str());
			} else if (tag === 14) {
				soname = str();
			} else if (tag === 24 || (tag === 30 && value & 0x8) || (tag === 0x6ffffffb && value & 0x1)) {
				bindNow = true; // DT_BIND_NOW, DF_BIND_NOW, DF_1_NOW
			}
		}
	}

	// Symbols: imports (undefined) and exports/functions (defined) from .dynsym, plus .symtab when present.
	const imports = new Set<string>();
	const exports = new Set<string>();
	const functions: { name: string; address: string }[] = [];
	const seenFunctions = new Set<string>();
	let total = 0;
	for (const symtab of raw.filter(s => s.type === 11 || s.type === 2)) {
		const strtab = raw[symtab.link];
		const entsize = symtab.entsize || (is64 ? 24 : 16);
		const count = Math.min(Math.floor(symtab.size / entsize), MAX_TABLE_ENTRIES);
		for (let i = 1; i < count && total < MAX_TABLE_ENTRIES; i++, total++) {
			const s = symtab.offset + i * entsize;
			const nameOffset = r.u32(s);
			const info = is64 ? r.u8(s + 4) : r.u8(s + 12);
			const shndx = is64 ? r.u16(s + 6) : r.u16(s + 14);
			const value = is64 ? r.u64big(s + 8) : BigInt(r.u32(s + 4));
			let name: string;
			try {
				name = strtab ? r.cstr(strtab.offset + nameOffset, 512) : '';
			} catch {
				continue;
			}
			if (!name) {
				continue;
			}
			const bind = info >> 4;
			const symType = info & 0xf;
			if (shndx === 0) {
				if (symtab.type === 11) {
					imports.add(name);
				}
			} else {
				if (symtab.type === 11 && (bind === 1 || bind === 2)) {
					exports.add(name);
				}
				if (symType === 2 && !seenFunctions.has(name)) {
					seenFunctions.add(name);
					functions.push({ name, address: hex(value) });
				}
			}
		}
	}

	const pie = type === 3 && !!interpreter;
	const hardening = [
		gnuStackExec === false ? 'NX (non-executable stack)' : gnuStackExec ? 'executable stack' : '',
		pie ? 'PIE' : type === 2 ? 'not PIE' : '',
		relro ? (bindNow ? 'full RELRO' : 'partial RELRO') : '',
		imports.has('__stack_chk_fail') ? 'stack canary' : '',
		[...imports].some(n => n.endsWith('_chk')) ? 'FORTIFY_SOURCE' : '',
	].filter(Boolean);

	return {
		format: 'elf',
		bits,
		endian: r.littleEndian ? 'little' : 'big',
		kind: TYPES[type] ?? hex(type),
		machine: MACHINES[machine] ?? `machine ${machine}`,
		osAbi: OS_ABI[ident[7]] ?? `ABI ${ident[7]}`,
		entryPoint: entry,
		...(interpreter ? { interpreter } : {}),
		needed,
		...(soname ? { soname } : {}),
		sections,
		segments,
		imports: [...imports],
		exports: [...exports],
		functions,
		stripped: !raw.some(s => s.type === 2),
		hardening,
	};
}
