/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ElfInfo, parseElf } from './elf';
import { entropyMap, packerHints, rangeEntropy } from './entropy';
import { FileTypeInfo, detectFileType } from './fileType';
import { MachOInfo, parseMachO } from './macho';
import { PeInfo, parsePe } from './pe';
import { ByteSource, ParseError, Reader, hex } from './reader';
import { scanSignatures } from './signatures';
import { WasmInfo, parseWasm } from './wasm';

export type ParsedBinary = PeInfo | ElfInfo | MachOInfo | WasmInfo;

export interface BinaryInspection {
	readonly name: string;
	readonly size: number;
	readonly type: FileTypeInfo;
	readonly parsed?: ParsedBinary;
	/** Why parsing failed (the file is damaged, truncated or not what its header says). */
	readonly error?: string;
	/** Entropy per section (PE and ELF). */
	readonly sectionEntropy: Map<string, number>;
}

export type InfoPart = 'summary' | 'sections' | 'imports' | 'exports' | 'all';

/** Detects the file type and parses the headers of PE, ELF, Mach-O and WebAssembly files. */
export function inspectBinary(source: ByteSource, name: string): BinaryInspection {
	const r = new Reader(source);
	let type: FileTypeInfo;
	try {
		type = detectFileType(r);
	} catch (e) {
		type = { kind: 'unknown', description: 'unreadable file', detail: e instanceof Error ? e.message : String(e) };
	}
	const sectionEntropy = new Map<string, number>();
	let parsed: ParsedBinary | undefined;
	let error: string | undefined;
	try {
		if (type.kind === 'pe') {
			const pe = parsePe(r);
			parsed = pe;
			for (const s of pe.sections) {
				if (s.rawSize && s.rawOffset + s.rawSize <= source.size) {
					sectionEntropy.set(s.name, rangeEntropy(source, s.rawOffset, s.rawSize));
				}
			}
		} else if (type.kind === 'elf') {
			const elf = parseElf(r);
			parsed = elf;
			for (const s of elf.sections) {
				if (s.size && s.type !== 'NOBITS' && s.offset + s.size <= source.size && s.name) {
					sectionEntropy.set(s.name, rangeEntropy(source, s.offset, s.size));
				}
			}
		} else if (type.kind === 'macho') {
			parsed = parseMachO(r);
		} else if (type.kind === 'wasm') {
			parsed = parseWasm(r);
		}
	} catch (e) {
		error = e instanceof ParseError ? e.message : `could not parse: ${e instanceof Error ? e.message : String(e)}`;
	}
	return { name, size: source.size, type, parsed, error, sectionEntropy };
}

function formatSize(bytes: number): string {
	return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : bytes >= 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${bytes} bytes`;
}

function page<T>(items: readonly T[], offset: number, limit: number, format: (item: T) => string, what: string): string[] {
	const slice = items.slice(offset, offset + limit);
	const lines = slice.map(format);
	if (offset + limit < items.length) {
		lines.push(`… ${items.length - offset - limit} more ${what} (use offset ${offset + limit})`);
	}
	return lines;
}

const NOTABLE = /^(VirtualAlloc|VirtualProtect|WriteProcessMemory|CreateRemoteThread|NtUnmapViewOfSection|LoadLibrary|GetProcAddress|IsDebuggerPresent|CheckRemoteDebuggerPresent|URLDownloadToFile|InternetOpen|WinHttpOpen|socket|connect|send|recv|CryptEncrypt|CryptDecrypt|BCrypt|RegSetValue|RegCreateKey|CreateService|ShellExecute|WinExec|CreateProcess|SetWindowsHookEx|GetAsyncKeyState|ptrace|execve|system|dlopen|fork|mprotect|NSTask|SecItem)/;

/** Imported function names, flattened ("dll!function" for PE). */
function importList(p: ParsedBinary): string[] {
	switch (p.format) {
		case 'pe': return p.imports.flatMap(i => i.functions.map(f => `${i.dll}!${f}${i.delayLoad ? ' (delay-load)' : ''}`));
		case 'elf': return p.imports;
		case 'macho': return [...new Set(p.slices.flatMap(s => s.imports))];
		case 'wasm': return p.imports.map(i => `${i.module}.${i.name} (${i.kind})`);
	}
}

function exportList(p: ParsedBinary): string[] {
	switch (p.format) {
		case 'pe': return p.exports;
		case 'elf': return p.exports;
		case 'macho': return [...new Set(p.slices.flatMap(s => s.exports))];
		case 'wasm': return p.exports.map(e => `${e.name} (${e.kind})`);
	}
}

/** Text about a binary for the model and the inspector view. */
export function formatInspection(i: BinaryInspection, part: InfoPart = 'summary', offset = 0, limit = 200): string {
	const lines: string[] = [];
	const p = i.parsed;
	if (part === 'summary' || part === 'all') {
		lines.push(`File: ${i.name} (${formatSize(i.size)})`, `Type: ${i.type.description}${i.type.detail ? ` — ${i.type.detail}` : ''}`);
		if (i.error) {
			lines.push(`Parse problem: ${i.error}`);
		}
		if (p?.format === 'pe') {
			lines.push(
				`Windows ${p.kind}, ${p.machine}, ${p.bits}-bit, ${p.subsystem}${p.dotnet ? `, .NET${p.dotnet.runtime ? ` (${p.dotnet.runtime})` : ''}` : ''}`,
				`Entry point RVA ${p.entryPoint}, image base ${p.imageBase}, built ${p.timestamp ? new Date(p.timestamp * 1000).toISOString().slice(0, 10) : 'unknown'} (timestamps can be faked)`,
				`Signed: ${p.signed ? 'yes (Authenticode signature present, not verified)' : 'no'}${p.hasTls ? '; has TLS callbacks (code that runs before the entry point)' : ''}`,
				`Mitigations: ${p.mitigations.join(', ') || 'none'}`,
			);
			if (p.pdbPath) {
				lines.push(`Debug path (PDB): ${p.pdbPath}`);
			}
			if (p.dllName) {
				lines.push(`DLL name: ${p.dllName}`);
			}
		} else if (p?.format === 'elf') {
			lines.push(`${p.kind}, ${p.machine}, ${p.bits}-bit ${p.endian}-endian, ${p.osAbi}`, `Entry point ${p.entryPoint}${p.interpreter ? `, loader ${p.interpreter}` : ', statically linked or no loader'}`);
			if (p.needed.length) {
				lines.push(`Libraries: ${p.needed.join(', ')}`);
			}
			lines.push(`Hardening: ${p.hardening.join(', ') || 'none found'}${p.stripped ? '; stripped (no symbol table)' : ''}`);
		} else if (p?.format === 'macho') {
			for (const s of p.slices) {
				lines.push(`${p.universal ? `Slice ${s.cpu}: ` : ''}${s.kind}, ${s.cpu}, ${s.bits}-bit${s.minOs ? `, ${s.minOs}+` : ''}${s.pie ? ', PIE' : ''}${s.codeSignature ? ', code signature present' : ', not signed'}${s.encrypted ? ', encrypted (App Store)' : ''}`);
				if (s.dylibs.length) {
					lines.push(`  Libraries: ${s.dylibs.slice(0, 30).join(', ')}${s.dylibs.length > 30 ? ` … (${s.dylibs.length})` : ''}`);
				}
				if (s.installName) {
					lines.push(`  Install name: ${s.installName}`);
				}
			}
		} else if (p?.format === 'wasm') {
			lines.push(`WebAssembly version ${p.version}, ${p.functionCount} functions, ${p.imports.length} imports, ${p.exports.length} exports`);
			if (p.customSections.length) {
				lines.push(`Custom sections: ${p.customSections.join(', ')}`);
			}
		}
		if (i.type.entries) {
			lines.push(`Contains ${i.type.entries.length} files, e.g.: ${i.type.entries.slice(0, 15).join(', ')}`);
		}
		if (p) {
			const imports = importList(p);
			const notable = imports.filter(n => NOTABLE.test(n.split('!').pop() ?? n));
			lines.push(`Imports: ${imports.length}, exports: ${exportList(p).length}`);
			if (notable.length) {
				lines.push(`Notable imports (common in malware, but also in normal programs): ${notable.slice(0, 25).join(', ')}`);
			}
			const sections = p.format === 'pe' ? p.sections.map(s => ({ name: s.name, entropy: i.sectionEntropy.get(s.name), flags: s.flags })) : [...i.sectionEntropy].map(([name, entropy]) => ({ name, entropy }));
			const hints = packerHints(sections, p.format === 'pe' || p.format === 'elf' ? imports.length : undefined);
			if (hints.length) {
				lines.push(`Packing hints: ${hints.join('; ')}`);
			}
		}
	}
	if (p && (part === 'sections' || part === 'all')) {
		lines.push('', 'Sections:');
		if (p.format === 'pe') {
			lines.push(...p.sections.map(s => `  ${s.name.padEnd(8)} RVA ${hex(s.virtualAddress, 8)} vsize ${s.virtualSize} raw ${s.rawSize} @${hex(s.rawOffset)} ${s.flags}${i.sectionEntropy.has(s.name) ? ` entropy ${i.sectionEntropy.get(s.name)!.toFixed(2)}` : ''}`));
		} else if (p.format === 'elf') {
			lines.push(...p.sections.filter(s => s.name).map(s => `  ${s.name.padEnd(20)} ${s.type.padEnd(10)} ${s.address} size ${s.size} ${s.flags}${i.sectionEntropy.has(s.name) ? ` entropy ${i.sectionEntropy.get(s.name)!.toFixed(2)}` : ''}`));
			lines.push(`Segments: ${p.segments.join(', ')}`);
		} else if (p.format === 'macho') {
			for (const s of p.slices) {
				lines.push(...s.segments.map(g => `  ${p.universal ? `[${s.cpu}] ` : ''}${g.name.padEnd(16)} ${g.address} size ${g.size} ${g.protection} ${g.sections.join(' ')}`));
			}
		} else {
			lines.push(...p.sections.map(s => `  ${s.name} (${s.size} bytes)`));
		}
	}
	if (p && (part === 'imports' || part === 'all')) {
		const imports = importList(p);
		lines.push('', `Imports (${imports.length}):`, ...page(imports, offset, limit, n => `  ${n}`, 'imports'));
	}
	if (p && (part === 'exports' || part === 'all')) {
		const exports = exportList(p);
		lines.push('', `Exports (${exports.length}):`, ...page(exports, offset, limit, n => `  ${n}`, 'exports'));
	}
	if (p?.format === 'elf' && part === 'all' && p.functions.length) {
		lines.push('', `Functions with symbols (${p.functions.length}):`, ...page(p.functions, 0, 100, f => `  ${f.address} ${f.name}`, 'functions'));
	}
	return lines.join('\n');
}

/** A classic hex dump: offset, 16 bytes in hex, and the printable characters. */
export function hexDump(bytes: Uint8Array, baseOffset: number): string {
	const lines: string[] = [];
	for (let i = 0; i < bytes.length; i += 16) {
		const row = bytes.subarray(i, i + 16);
		const hexPart = [...row].map(b => b.toString(16).padStart(2, '0')).join(' ').padEnd(47);
		const text = [...row].map(b => (b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : '.')).join('');
		lines.push(`${(baseOffset + i).toString(16).padStart(8, '0')}  ${hexPart}  |${text}|`);
	}
	return lines.join('\n');
}

/** Embedded files, an entropy map and packing hints. */
export function formatScan(source: ByteSource, inspection: BinaryInspection): string {
	const embedded = scanSignatures(source);
	const map = entropyMap(source, 24);
	const lines = [`Scan of ${inspection.name} (${formatSize(source.size)}, ${inspection.type.description})`];
	lines.push('', embedded.length ? `Embedded data found (${embedded.length}${embedded.length >= 200 ? '+' : ''}):` : 'No embedded files found.');
	lines.push(...embedded.slice(0, 100).map(e => `  ${hex(e.offset, 8)} ${e.kind}`));
	lines.push('', 'Entropy map (bits per byte; above 7.2 usually means compressed or encrypted):');
	lines.push(...map.map(b => `  ${hex(b.offset, 8)} ${b.entropy.toFixed(2)} ${'█'.repeat(Math.round(b.entropy * 3))}`));
	return lines.join('\n');
}
