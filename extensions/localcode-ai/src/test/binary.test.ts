/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { parseElf } from '../models/binary/elf';
import { entropy, packerHints } from '../models/binary/entropy';
import { detectFileType } from '../models/binary/fileType';
import { parseMachO } from '../models/binary/macho';
import { parsePe } from '../models/binary/pe';
import { ByteSource, ParseError, Reader } from '../models/binary/reader';
import { scanSignatures } from '../models/binary/signatures';
import { extractStrings } from '../models/binary/strings';
import { formatInspection, hexDump, inspectBinary } from '../models/binary/summary';
import { parseWasm } from '../models/binary/wasm';
import { buildElf, buildMachO, buildPe, buildWasm, buildZip } from './binaryBuilders';

const reader = (bytes: Uint8Array) => new Reader(ByteSource.fromBytes(bytes));

suite('LocalCode - binary inspector', () => {

	test('PE: headers, sections, imports, exports, .NET runtime and mitigations', () => {
		const pe = parsePe(reader(buildPe()));
		assert.deepStrictEqual({
			machine: pe.machine, bits: pe.bits, kind: pe.kind, subsystem: pe.subsystem, entry: pe.entryPoint, base: pe.imageBase,
			sections: pe.sections.map(s => `${s.name} ${s.flags}`), imports: pe.imports, exports: pe.exports, dll: pe.dllName, dotnet: pe.dotnet, mitigations: pe.mitigations,
		}, {
			machine: 'x64', bits: 64, kind: 'dll', subsystem: 'console', entry: '0x1000', base: '0x180000000',
			sections: ['.text R-X'], imports: [{ dll: 'kernel32.dll', functions: ['VirtualAlloc'], delayLoad: false }], exports: ['DoThing'], dll: 'test.dll', dotnet: { runtime: 'v4.0.30319' }, mitigations: ['ASLR', 'high-entropy ASLR', 'DEP/NX'],
		});
	});

	test('ELF: libraries, loader, imports, exports, functions and hardening', () => {
		const elf = parseElf(reader(buildElf()));
		assert.deepStrictEqual({ kind: elf.kind, machine: elf.machine, interp: elf.interpreter, needed: elf.needed, imports: elf.imports, exports: elf.exports, functions: elf.functions, hardening: elf.hardening, stripped: elf.stripped }, {
			kind: 'shared object or PIE executable', machine: 'x86-64', interp: '/lib64/ld-linux-x86-64.so.2', needed: ['libc.so.6'],
			imports: ['printf', '__stack_chk_fail'], exports: ['my_func'], functions: [{ name: 'my_func', address: '0x1100' }],
			hardening: ['NX (non-executable stack)', 'PIE', 'stack canary'], stripped: true,
		});
	});

	test('Mach-O: segments, libraries, imports and exports', () => {
		const m = parseMachO(reader(buildMachO()));
		const s = m.slices[0];
		assert.deepStrictEqual({ universal: m.universal, cpu: s.cpu, kind: s.kind, pie: s.pie, segments: s.segments.map(g => `${g.name} ${g.address} ${g.protection} ${g.sections.join(',')}`), dylibs: s.dylibs, imports: s.imports, exports: s.exports }, {
			universal: false, cpu: 'ARM64', kind: 'executable', pie: true, segments: ['__TEXT 0x100000000 r-x __text'], dylibs: ['/usr/lib/libSystem.B.dylib'], imports: ['_printf'], exports: ['_main'],
		});
	});

	test('WebAssembly: imports, exports and function count', () => {
		const w = parseWasm(reader(buildWasm()));
		assert.deepStrictEqual({ imports: w.imports, exports: w.exports, functions: w.functionCount, sections: w.sections.map(s => s.name) }, {
			imports: [{ module: 'env', name: 'log', kind: 'function' }], exports: [{ name: 'run', kind: 'function' }], functions: 2, sections: ['type', 'import', 'function', 'export'],
		});
	});

	test('file types: archives by content, .pyc and class versions, DEX, scripts', () => {
		const kind = (bytes: number[] | Uint8Array) => { const t = detectFileType(reader(bytes instanceof Uint8Array ? bytes : new Uint8Array([...bytes, ...new Array(64).fill(0)]))); return `${t.kind}${t.detail ? ` (${t.detail})` : ''}`; };
		assert.deepStrictEqual([
			kind(buildPe()), kind(buildElf()), kind(buildMachO()), kind(buildWasm()),
			kind(buildZip(['AndroidManifest.xml', 'classes.dex', 'res/x.png'])), kind(buildZip(['META-INF/MANIFEST.MF', 'a/B.class'])), kind(buildZip(['Payload/App.app/App'])), kind(buildZip(['readme.txt'])),
			kind([0xcb, 0x0d, 0x0d, 0x0a]), kind([0xf3, 0x0d, 0x0d, 0x0a]), kind([0xca, 0xfe, 0xba, 0xbe, 0, 0, 0, 65]), kind([0x64, 0x65, 0x78, 0x0a, 0x30, 0x33, 0x35, 0]),
			kind([0x1f, 0x8b, 8]), kind([...'#!/bin/sh\n'].map(c => c.charCodeAt(0))), kind([1, 2, 3]),
		], [
			'pe', 'elf', 'macho', 'wasm', 'apk', 'jar', 'ipa', 'zip',
			'pyc (Python 3.12)', 'pyc (Python 3.13)', 'class (Java 21)', 'dex (format 035)',
			'gzip', 'script (#!/bin/sh)', 'unknown',
		]);
	});

	test('strings: ASCII and UTF-16, minimum length, search and paging', () => {
		const bytes = new Uint8Array([...'\x00\x01hello world\x00ab\x01\x01'].map(c => c.charCodeAt(0)).concat([...'secret'].flatMap(c => [c.charCodeAt(0), 0]), [0xff, 0xff], [...'another one'].map(c => c.charCodeAt(0)), [0]));
		const src = ByteSource.fromBytes(bytes);
		assert.deepStrictEqual(extractStrings(src).strings.map(s => `${s.encoding}:${s.text}`), ['ascii:hello world', 'utf16:secret', 'ascii:another one']);
		assert.deepStrictEqual(extractStrings(src, { query: 'SEC' }).strings.map(s => s.text), ['secret']);
		const paged = extractStrings(src, { skip: 1, limit: 1 });
		assert.deepStrictEqual({ texts: paged.strings.map(s => s.text), more: paged.more }, { texts: ['secret'], more: true });
	});

	test('entropy, packer hints, embedded files and hex dump', () => {
		const random = new Uint8Array(4096).map((_, i) => (i * 2654435761) >>> 24);
		assert.deepStrictEqual([entropy(new Uint8Array(100)), Math.round(entropy(random))], [0, 8]);
		assert.deepStrictEqual(packerHints([{ name: 'UPX0', entropy: 7.9, flags: 'RWX' }], 3), [
			'section "UPX0" suggests UPX',
			'section "UPX0" has very high entropy (7.90): packed, compressed or encrypted data',
			'section "UPX0" is writable and executable (common in packers and self-modifying code)',
			'only 3 imported functions (packers resolve the rest at run time)',
		]);
		const firmware = new Uint8Array(4096);
		firmware.set(buildElf().subarray(0, 64), 1000);
		firmware.set([0x1f, 0x8b, 0x08, 0x00], 3000);
		assert.deepStrictEqual(scanSignatures(ByteSource.fromBytes(firmware)), [{ offset: 1000, kind: 'ELF program' }, { offset: 3000, kind: 'gzip data' }]);
		assert.strictEqual(hexDump(new Uint8Array([0x4d, 0x5a, 0x90, 0x00]), 0x10), '00000010  4d 5a 90 00                                      |MZ..|');
	});

	test('summary text for the model', () => {
		const text = formatInspection(inspectBinary(ByteSource.fromBytes(buildPe()), 'test.dll'), 'summary');
		assert.deepStrictEqual(text.split('\n').slice(0, 4), ['File: test.dll (1.5 KB)', 'Type: Windows program or library (PE)', 'Windows dll, x64, 64-bit, console, .NET (v4.0.30319)', 'Entry point RVA 0x1000, image base 0x180000000, built 2023-11-14 (timestamps can be faked)']);
	});

	test('fuzz: damaged files never crash the parsers', () => {
		let seed = 12345;
		const rand = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
		const samples = [buildPe(), buildElf(), buildMachO(), buildWasm(), buildZip(['AndroidManifest.xml', 'classes.dex'])];
		const started = Date.now();
		for (let run = 0; run < 2000; run++) {
			const base = samples[run % samples.length];
			const bytes = new Uint8Array(rand() < 0.2 ? base.subarray(0, Math.floor(rand() * base.length)) : base);
			for (let k = 0; k < 1 + Math.floor(rand() * 8); k++) {
				bytes[Math.floor(rand() * bytes.length)] = Math.floor(rand() * 256);
			}
			const src = ByteSource.fromBytes(bytes);
			const result = inspectBinary(src, 'fuzz.bin');
			formatInspection(result, 'all');
			for (const parse of [parsePe, parseElf, parseMachO, parseWasm]) {
				try {
					parse(new Reader(src));
				} catch (e) {
					assert.ok(e instanceof ParseError, `run ${run}: ${e instanceof Error ? e.stack : e}`);
				}
			}
		}
		assert.ok(Date.now() - started < 2000 * 50, 'fuzzing took too long');
	});
});
