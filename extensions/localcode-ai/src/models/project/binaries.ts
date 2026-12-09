/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Project Check: programs, libraries and packed files bundled in a project (no vscode import).

import { packerHints } from '../binary/entropy';
import { BinaryKind } from '../binary/fileType';
import { BinaryInspection } from '../binary/summary';
import { findingId } from './harmEngine';
import { IProjectFinding, ProjectSeverity } from './projectReport';

/** Files that build tools keep in the repository on purpose (wrappers that download the real tool). */
const TOOLCHAIN_FILES = /(?:^|\/)(?:gradle\/wrapper\/gradle-wrapper\.jar|\.mvn\/wrapper\/maven-wrapper\.jar|\.mvn\/wrapper\/MavenWrapperDownloader\.class)$/;
/** Programs and apps: they run on their own. */
const EXECUTABLE_KINDS: ReadonlySet<BinaryKind> = new Set<BinaryKind>(['pe', 'dotnet', 'elf', 'macho', 'dos', 'dex', 'apk', 'ipa']);
/** Compiled libraries that a program loads. */
const LIBRARY_KINDS: ReadonlySet<BinaryKind> = new Set<BinaryKind>(['jar', 'wasm']);
/** Compiled bytecode: not readable, but needs an interpreter to run. */
const BYTECODE_KINDS: ReadonlySet<BinaryKind> = new Set<BinaryKind>(['class', 'pyc']);
/** Whole-file entropy (bits per byte) above which a native program is probably packed or encrypted. */
const PACKED_ENTROPY = 7.2;
/** Entropy above which an unknown file is probably compressed or encrypted data. */
const RANDOM_ENTROPY = 7.5;

/**
 * Whether the first bytes of a file are the header of a native program (PE/MZ, ELF or Mach-O).
 * Used for files whose name doesn't say they are programs (an image that is really an executable).
 */
export function looksExecutableMagic(head: Uint8Array): boolean {
	const b = (i: number) => head[i] ?? -1;
	if (b(0) === 0x4d && b(1) === 0x5a) {
		return true; // MZ (Windows)
	}
	if (b(0) === 0x7f && b(1) === 0x45 && b(2) === 0x4c && b(3) === 0x46) {
		return true; // ELF
	}
	const magic = ((b(0) << 24) | (b(1) << 16) | (b(2) << 8) | b(3)) >>> 0;
	// Mach-O thin (both byte orders, 32 and 64 bit) and universal (0xcafebabe, shared with Java class
	// files, which the inspection then tells apart).
	return magic === 0xfeedface || magic === 0xfeedfacf || magic === 0xcefaedfe || magic === 0xcffaedfe || magic === 0xcafebabe;
}

/** Packer hints from section names, section entropy and the import count (PE and ELF). */
function packingHints(inspection: BinaryInspection): string[] {
	const p = inspection.parsed;
	if (!p) {
		return [];
	}
	let hints: string[];
	if (p.format === 'pe') {
		const imports = p.imports.reduce((sum, i) => sum + i.functions.length, 0);
		hints = packerHints(p.sections.map(s => ({ name: s.name, entropy: inspection.sectionEntropy.get(s.name), flags: s.flags })), imports);
	} else if (p.format === 'elf') {
		hints = packerHints([...inspection.sectionEntropy].map(([name, entropy]) => ({ name, entropy })), p.imports.length);
	} else {
		return [];
	}
	// A small import list alone is common in ordinary small libraries.
	return hints.filter(h => !h.startsWith('only '));
}

function finding(rel: string, kind: string, severity: ProjectSeverity, title: string, what: string, how: string, fix: string): IProjectFinding {
	return {
		id: findingId(`binary.${kind}`, rel, kind),
		ruleId: `binary.${kind}`,
		category: 'binary',
		severity,
		confidence: 'high',
		source: 'binary',
		title,
		what,
		how,
		fix,
		path: rel,
		runsWhen: 'onRun',
	};
}

/**
 * A finding for a binary file in the project, or undefined when it isn't worth one (images,
 * archives, documents). Programs are medium, packed or encrypted programs high, compiled
 * bytecode low, and known build-tool wrappers info. `sampleEntropy` is the entropy of (the start of)
 * the whole file, when measured.
 */
export function binaryFinding(rel: string, inspection: BinaryInspection, sampleEntropy?: number): IProjectFinding | undefined {
	const kind = inspection.type.kind;
	const description = inspection.type.description;
	if (TOOLCHAIN_FILES.test(rel)) {
		return finding(rel, 'toolchain', 'info', 'Build tool wrapper',
			`\`${rel}\` is a ${description} that build tools commonly keep in the repository.`,
			'It downloads and starts the build tool when you build the project. It is normal, but a tampered copy would run whatever it contains.',
			'If you want to be sure, compare it with the official file of the same version.');
	}
	if (EXECUTABLE_KINDS.has(kind)) {
		const hints = packingHints(inspection);
		const native = kind === 'pe' || kind === 'elf' || kind === 'macho' || kind === 'dotnet';
		const packed = hints.length > 0 || (native && sampleEntropy !== undefined && sampleEntropy > PACKED_ENTROPY);
		if (packed) {
			const why = hints.length ? hints.slice(0, 2).join('; ') : `its content looks encrypted or compressed (entropy ${sampleEntropy!.toFixed(2)} bits per byte)`;
			return finding(rel, 'packed', 'high', 'Packed or encrypted program in the project',
				`\`${rel}\` is a ${description} whose code is packed or encrypted: ${why}.`,
				'Packing hides what a program does from people and virus scanners. Malware often ships this way. If anything runs it, it can do anything you can do on this computer.',
				'Don\'t run it. Delete it unless you know exactly where it came from, and build programs from source instead.');
		}
		return finding(rel, 'executable', 'medium', 'Program bundled in the project',
			`\`${rel}\` is a ${description}, not source code.`,
			'You can\'t review what a compiled program does by reading it. If a script, task or build step runs it, it can do anything you can do on this computer.',
			'Check where it came from. Prefer building it from source or downloading it from the official release.');
	}
	if (LIBRARY_KINDS.has(kind)) {
		return finding(rel, 'library', 'medium', 'Compiled library bundled in the project',
			`\`${rel}\` is a ${description}, not source code.`,
			'A compiled library runs inside the program that loads it, and its code can\'t be reviewed by reading it.',
			'Check where it came from. Prefer getting it from the package manager or building it from source.');
	}
	if (BYTECODE_KINDS.has(kind)) {
		return finding(rel, 'bytecode', 'low', 'Compiled bytecode in the project',
			`\`${rel}\` is ${description}${inspection.type.detail ? ` (${inspection.type.detail})` : ''}.`,
			'Compiled files can differ from the source next to them, so reviewing the source doesn\'t tell you what they do.',
			'Delete it and let the tools rebuild it from source.');
	}
	if (kind === 'unknown' && sampleEntropy !== undefined && sampleEntropy > RANDOM_ENTROPY && /\.(?:bin|dat|elf|exe|dll|so|dylib)$/i.test(rel)) {
		return finding(rel, 'encrypted', 'low', 'Encrypted or compressed data file',
			`\`${rel}\` looks like random data (entropy ${sampleEntropy.toFixed(2)} bits per byte), so it is compressed or encrypted.`,
			'Encrypted blobs are sometimes used to hide a program that a script decrypts and runs later.',
			'Check what reads this file.');
	}
	return undefined;
}
