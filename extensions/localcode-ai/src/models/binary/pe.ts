/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { MAX_TABLE_ENTRIES, ParseError, Reader, hex } from './reader';

/** Windows executables and DLLs (PE/COFF). */
export interface PeInfo {
	readonly format: 'pe';
	readonly machine: string;
	readonly bits: 32 | 64;
	readonly kind: 'exe' | 'dll' | 'driver';
	readonly subsystem: string;
	readonly timestamp: number;
	readonly entryPoint: string;
	readonly imageBase: string;
	readonly sections: PeSection[];
	readonly imports: PeImport[];
	readonly exports: string[];
	readonly dllName?: string;
	readonly dotnet?: { readonly runtime?: string };
	readonly hasTls: boolean;
	readonly signed: boolean;
	readonly pdbPath?: string;
	readonly mitigations: string[];
}

export interface PeSection { readonly name: string; readonly virtualAddress: number; readonly virtualSize: number; readonly rawOffset: number; readonly rawSize: number; readonly flags: string }
export interface PeImport { readonly dll: string; readonly functions: string[]; readonly delayLoad: boolean }

const MACHINES: Record<number, string> = { 0x14c: 'x86', 0x8664: 'x64', 0xaa64: 'ARM64', 0x1c0: 'ARM', 0x1c4: 'ARM (Thumb-2)', 0x200: 'Itanium', 0x5064: 'RISC-V 64' };
/** .NET ReadyToRun images for other systems store the machine XOR a per-OS value. */
const READY_TO_RUN_OS: Record<number, string> = { 0x4644: 'macOS', 0x7b79: 'Linux', 0xadc4: 'FreeBSD', 0x1993: 'NetBSD' };

function machineName(machine: number): string {
	if (MACHINES[machine]) {
		return MACHINES[machine];
	}
	for (const [mask, os] of Object.entries(READY_TO_RUN_OS)) {
		const name = MACHINES[machine ^ Number(mask)];
		if (name) {
			return `${name} (.NET ReadyToRun for ${os})`;
		}
	}
	return hex(machine);
}
const SUBSYSTEMS: Record<number, string> = { 1: 'native', 2: 'Windows GUI', 3: 'console', 5: 'OS/2 console', 7: 'POSIX console', 9: 'Windows CE', 10: 'EFI application', 11: 'EFI boot driver', 12: 'EFI runtime driver', 14: 'Xbox', 16: 'Windows boot application' };

/** Whether the file starts like a PE (MZ header pointing at a "PE\0\0" signature). */
export function isPe(r: Reader): boolean {
	try {
		if (r.u16(0) !== 0x5a4d) {
			return false;
		}
		const peOffset = r.u32(0x3c);
		return peOffset > 0 && peOffset < r.size - 24 && r.u32(peOffset) === 0x4550;
	} catch {
		return false;
	}
}

export function parsePe(reader: Reader): PeInfo {
	const r = reader.withEndian(true);
	if (!isPe(r)) {
		throw new ParseError('not a PE file');
	}
	const pe = r.u32(0x3c);
	const coff = pe + 4;
	const machine = r.u16(coff);
	const sectionCount = r.u16(coff + 2);
	const timestamp = r.u32(coff + 4);
	const optionalSize = r.u16(coff + 16);
	const characteristics = r.u16(coff + 18);
	const opt = coff + 20;
	const magic = optionalSize >= 2 ? r.u16(opt) : 0;
	if (magic !== 0x10b && magic !== 0x20b) {
		throw new ParseError(`unknown optional header magic ${hex(magic)}`);
	}
	const bits = magic === 0x20b ? 64 : 32;
	const entryRva = r.u32(opt + 16);
	const imageBase = bits === 64 ? r.u64big(opt + 24) : BigInt(r.u32(opt + 28));
	const subsystem = r.u16(opt + 68);
	const dllCharacteristics = r.u16(opt + 70);
	const dirCountOffset = opt + (bits === 64 ? 108 : 92);
	const dirCount = Math.min(16, r.u32(dirCountOffset));
	const dirs: { rva: number; size: number }[] = [];
	for (let i = 0; i < dirCount; i++) {
		dirs.push({ rva: r.u32(dirCountOffset + 4 + i * 8), size: r.u32(dirCountOffset + 8 + i * 8) });
	}
	const dir = (i: number) => dirs[i] && dirs[i].rva && dirs[i].size ? dirs[i] : undefined;

	const sections: PeSection[] = [];
	const sectionTable = opt + optionalSize;
	for (let i = 0; i < Math.min(sectionCount, 96); i++) {
		const s = sectionTable + i * 40;
		const flags = r.u32(s + 36);
		sections.push({
			name: r.fixedStr(s, 8),
			virtualSize: r.u32(s + 8),
			virtualAddress: r.u32(s + 12),
			rawSize: r.u32(s + 16),
			rawOffset: r.u32(s + 20),
			flags: `${flags & 0x40000000 ? 'R' : '-'}${flags & 0x80000000 ? 'W' : '-'}${flags & 0x20000000 ? 'X' : '-'}`,
		});
	}
	const toOffset = (rva: number): number => {
		for (const s of sections) {
			const span = Math.max(s.virtualSize, s.rawSize);
			if (rva >= s.virtualAddress && rva < s.virtualAddress + span) {
				const offset = s.rawOffset + (rva - s.virtualAddress);
				if (offset >= r.size) {
					throw new ParseError(`RVA ${hex(rva)} maps outside the file`);
				}
				return offset;
			}
		}
		// Headers are mapped at RVA 0.
		if (rva < r.size && rva < (sections[0]?.rawOffset ?? r.size)) {
			return rva;
		}
		throw new ParseError(`RVA ${hex(rva)} is not in any section`);
	};
	const name = (rva: number, max = 256) => r.cstr(toOffset(rva), max);

	const imports = [...readImports(r, dir(1), bits, toOffset, name, false), ...readDelayImports(r, dir(13), bits, toOffset, name)];
	const exportInfo = readExports(r, dir(0), toOffset, name);
	const clr = dir(14);
	const security = dirs[4];
	return {
		format: 'pe',
		machine: machineName(machine),
		bits,
		kind: characteristics & 0x2000 ? 'dll' : subsystem === 1 ? 'driver' : 'exe',
		subsystem: SUBSYSTEMS[subsystem] ?? `subsystem ${subsystem}`,
		timestamp,
		entryPoint: hex(entryRva),
		imageBase: hex(imageBase),
		sections,
		imports,
		exports: exportInfo.names,
		...(exportInfo.dllName ? { dllName: exportInfo.dllName } : {}),
		...(clr ? { dotnet: { runtime: safe(() => dotnetRuntime(r, clr, toOffset)) } } : {}),
		hasTls: !!dir(9),
		// The security directory holds a file offset (not an RVA) to the Authenticode signature.
		signed: !!(security && security.rva && security.size && security.rva < r.size),
		pdbPath: safe(() => pdbPath(r, dir(6), toOffset)),
		mitigations: [
			dllCharacteristics & 0x0040 ? 'ASLR' : '',
			dllCharacteristics & 0x0020 ? 'high-entropy ASLR' : '',
			dllCharacteristics & 0x0100 ? 'DEP/NX' : '',
			dllCharacteristics & 0x4000 ? 'Control Flow Guard' : '',
			dllCharacteristics & 0x0400 ? 'no SEH' : '',
		].filter(Boolean),
	};
}

function safe<T>(fn: () => T): T | undefined {
	try {
		return fn();
	} catch {
		return undefined;
	}
}

function readThunks(r: Reader, offset: number, bits: number, name: (rva: number, max?: number) => string): string[] {
	const out: string[] = [];
	const step = bits === 64 ? 8 : 4;
	for (let i = 0; i < 20_000; i++) {
		const at = offset + i * step;
		const value = bits === 64 ? r.u64big(at) : BigInt(r.u32(at));
		if (value === 0n) {
			break;
		}
		const ordinalFlag = bits === 64 ? 1n << 63n : 1n << 31n;
		if (value & ordinalFlag) {
			out.push(`#${Number(value & 0xffffn)}`);
		} else {
			// IMAGE_IMPORT_BY_NAME: a 2-byte hint, then the name.
			out.push(safe(() => name(Number(value & 0x7fffffffn) + 2, 512)) ?? '?');
		}
	}
	return out;
}

function readImports(r: Reader, d: { rva: number; size: number } | undefined, bits: number, toOffset: (rva: number) => number, name: (rva: number, max?: number) => string, delayLoad: boolean): PeImport[] {
	if (!d) {
		return [];
	}
	const out: PeImport[] = [];
	let total = 0;
	const base = toOffset(d.rva);
	for (let i = 0; i < 4096; i++) {
		const desc = base + i * 20;
		const lookup = r.u32(desc);
		const dllRva = r.u32(desc + 12);
		const iat = r.u32(desc + 16);
		if (!lookup && !dllRva && !iat) {
			break;
		}
		const dll = safe(() => name(dllRva)) ?? '?';
		const functions = safe(() => readThunks(r, toOffset(lookup || iat), bits, name)) ?? [];
		total += functions.length;
		out.push({ dll, functions, delayLoad });
		if (total > MAX_TABLE_ENTRIES) {
			break;
		}
	}
	return out;
}

function readDelayImports(r: Reader, d: { rva: number; size: number } | undefined, bits: number, toOffset: (rva: number) => number, name: (rva: number, max?: number) => string): PeImport[] {
	if (!d) {
		return [];
	}
	const out: PeImport[] = [];
	const base = toOffset(d.rva);
	for (let i = 0; i < 4096; i++) {
		const desc = base + i * 32;
		const dllRva = r.u32(desc + 4);
		const nameTable = r.u32(desc + 16);
		if (!dllRva) {
			break;
		}
		out.push({ dll: safe(() => name(dllRva)) ?? '?', functions: safe(() => readThunks(r, toOffset(nameTable), bits, name)) ?? [], delayLoad: true });
	}
	return out;
}

function readExports(r: Reader, d: { rva: number; size: number } | undefined, toOffset: (rva: number) => number, name: (rva: number, max?: number) => string): { names: string[]; dllName?: string } {
	if (!d) {
		return { names: [] };
	}
	const base = toOffset(d.rva);
	const dllName = safe(() => name(r.u32(base + 12)));
	const nameCount = Math.min(r.u32(base + 24), MAX_TABLE_ENTRIES);
	const namesRva = r.u32(base + 32);
	const names: string[] = [];
	if (nameCount && namesRva) {
		const table = toOffset(namesRva);
		for (let i = 0; i < nameCount; i++) {
			names.push(safe(() => name(r.u32(table + i * 4), 512)) ?? '?');
		}
	}
	return { names, ...(dllName ? { dllName } : {}) };
}

/** The .NET runtime version from the metadata root ("BSJB" signature, then a version string). */
function dotnetRuntime(r: Reader, clr: { rva: number }, toOffset: (rva: number) => number): string | undefined {
	const header = toOffset(clr.rva);
	const metadata = toOffset(r.u32(header + 8));
	if (r.u32(metadata) !== 0x424a5342) {
		return undefined;
	}
	const length = r.u32(metadata + 12);
	return r.cstr(metadata + 16, Math.min(length, 255)) || undefined;
}

/** The PDB path from a CodeView ("RSDS") debug entry. */
function pdbPath(r: Reader, d: { rva: number; size: number } | undefined, toOffset: (rva: number) => number): string | undefined {
	if (!d) {
		return undefined;
	}
	const base = toOffset(d.rva);
	for (let i = 0; i < Math.min(d.size / 28, 32); i++) {
		const entry = base + i * 28;
		if (r.u32(entry + 12) === 2) { // IMAGE_DEBUG_TYPE_CODEVIEW
			const data = r.u32(entry + 24);
			if (r.u32(data) === 0x53445352) { // "RSDS"
				return r.cstr(data + 24, 260) || undefined;
			}
		}
	}
	return undefined;
}
