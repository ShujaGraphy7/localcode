/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { MAX_TABLE_ENTRIES, ParseError, Reader, latin1 } from './reader';

/** WebAssembly modules: sections, imports and exports. */
export interface WasmInfo {
	readonly format: 'wasm';
	readonly version: number;
	readonly sections: { readonly name: string; readonly size: number }[];
	readonly imports: { readonly module: string; readonly name: string; readonly kind: string }[];
	readonly exports: { readonly name: string; readonly kind: string }[];
	readonly functionCount: number;
	readonly customSections: string[];
}

const SECTION_NAMES = ['custom', 'type', 'import', 'function', 'table', 'memory', 'global', 'export', 'start', 'element', 'code', 'data', 'data count', 'tag'];
const KINDS = ['function', 'table', 'memory', 'global', 'tag'];

export function isWasm(r: Reader): boolean {
	try {
		return r.size >= 8 && r.withEndian(true).u32(0) === 0x6d736100;
	} catch {
		return false;
	}
}

/** A cursor over a section's bytes with LEB128 and name decoding. */
class Cursor {
	constructor(private readonly r: Reader, public pos: number, private readonly end: number) { }

	byte(): number {
		if (this.pos >= this.end) {
			throw new ParseError('unexpected end of section');
		}
		return this.r.u8(this.pos++);
	}

	uleb(): number {
		let result = 0;
		let shift = 0;
		for (let i = 0; i < 5; i++) {
			const b = this.byte();
			result += (b & 0x7f) * 2 ** shift;
			if (!(b & 0x80)) {
				return result;
			}
			shift += 7;
		}
		throw new ParseError('LEB128 value is too long');
	}

	name(): string {
		const length = this.uleb();
		if (length > 1024 || this.pos + length > this.end) {
			throw new ParseError('bad name length');
		}
		const s = latin1(this.r.bytes(this.pos, length));
		this.pos += length;
		return s;
	}

	limits(): void {
		const flags = this.byte();
		this.uleb();
		if (flags & 1) {
			this.uleb();
		}
	}
}

export function parseWasm(reader: Reader): WasmInfo {
	const r = reader.withEndian(true);
	if (!isWasm(r)) {
		throw new ParseError('not a WebAssembly module');
	}
	const version = r.u32(4);
	const sections: WasmInfo['sections'] = [];
	const imports: WasmInfo['imports'] = [];
	const exports: WasmInfo['exports'] = [];
	const customSections: string[] = [];
	let functionCount = 0;
	let importedFunctions = 0;
	let pos = 8;
	for (let n = 0; pos < r.size && n < 1024; n++) {
		const head = new Cursor(r, pos, r.size);
		const id = head.byte();
		const size = head.uleb();
		const start = head.pos;
		const end = start + size;
		if (end > r.size) {
			throw new ParseError(`section ${id} is outside the file`);
		}
		const c = new Cursor(r, start, end);
		if (id === 0) {
			const name = c.name();
			customSections.push(name);
			sections.push({ name: `custom "${name}"`, size });
		} else {
			sections.push({ name: SECTION_NAMES[id] ?? `section ${id}`, size });
		}
		if (id === 2) {
			const count = Math.min(c.uleb(), MAX_TABLE_ENTRIES);
			for (let i = 0; i < count; i++) {
				const module = c.name();
				const name = c.name();
				const kind = c.byte();
				if (kind === 0) {
					c.uleb();
					importedFunctions++;
				} else if (kind === 1) {
					c.byte();
					c.limits();
				} else if (kind === 2) {
					c.limits();
				} else if (kind === 3) {
					c.byte();
					c.byte();
				} else if (kind === 4) {
					c.byte();
					c.uleb();
				} else {
					throw new ParseError(`unknown import kind ${kind}`);
				}
				imports.push({ module, name, kind: KINDS[kind] });
			}
		} else if (id === 3) {
			functionCount = c.uleb();
		} else if (id === 7) {
			const count = Math.min(c.uleb(), MAX_TABLE_ENTRIES);
			for (let i = 0; i < count; i++) {
				const name = c.name();
				const kind = c.byte();
				c.uleb();
				exports.push({ name, kind: KINDS[kind] ?? `kind ${kind}` });
			}
		}
		pos = end;
	}
	return { format: 'wasm', version, sections, imports, exports, functionCount: functionCount + importedFunctions, customSections };
}
