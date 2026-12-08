/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Tiny, hand-built binaries for the inspector tests (no real binaries are checked in).

class Bytes {
	readonly buf: Uint8Array;
	readonly view: DataView;
	constructor(size: number, readonly le = true) {
		this.buf = new Uint8Array(size);
		this.view = new DataView(this.buf.buffer);
	}
	u8(o: number, v: number) { this.buf[o] = v; return this; }
	u16(o: number, v: number) { this.view.setUint16(o, v, this.le); return this; }
	u32(o: number, v: number) { this.view.setUint32(o, v, this.le); return this; }
	u64(o: number, v: bigint) { this.view.setBigUint64(o, v, this.le); return this; }
	str(o: number, s: string) { for (let i = 0; i < s.length; i++) { this.buf[o + i] = s.charCodeAt(i); } return this; }
	raw(o: number, bytes: number[]) { this.buf.set(bytes, o); return this; }
}

/** A 64-bit DLL importing kernel32!VirtualAlloc, exporting DoThing, with a .NET metadata root. */
export function buildPe(): Uint8Array {
	const b = new Bytes(0x600);
	b.str(0, 'MZ').u32(0x3c, 0x80).str(0x80, 'PE\0\0');
	const coff = 0x84;
	b.u16(coff, 0x8664).u16(coff + 2, 1).u32(coff + 4, 1_700_000_000).u16(coff + 16, 240).u16(coff + 18, 0x2022);
	const opt = coff + 20;
	b.u16(opt, 0x20b).u32(opt + 16, 0x1000).u64(opt + 24, 0x180000000n).u16(opt + 68, 3).u16(opt + 70, 0x0160).u32(opt + 108, 16);
	const dirs = opt + 112;
	b.u32(dirs + 0 * 8, 0x1100).u32(dirs + 0 * 8 + 4, 0x40); // export
	b.u32(dirs + 1 * 8, 0x1000).u32(dirs + 1 * 8 + 4, 40); // import
	b.u32(dirs + 14 * 8, 0x1200).u32(dirs + 14 * 8 + 4, 0x48); // CLR
	const sec = opt + 240;
	b.str(sec, '.text').u32(sec + 8, 0x1000).u32(sec + 12, 0x1000).u32(sec + 16, 0x400).u32(sec + 20, 0x200).u32(sec + 36, 0x60000020);
	const at = (rva: number) => 0x200 + (rva - 0x1000);
	b.u32(at(0x1000), 0x1040).u32(at(0x1000) + 12, 0x1060).u32(at(0x1000) + 16, 0x1040);
	b.u64(at(0x1040), 0x1070n);
	b.str(at(0x1060), 'kernel32.dll\0').u16(at(0x1070), 0).str(at(0x1072), 'VirtualAlloc\0');
	b.u32(at(0x1100) + 12, 0x1140).u32(at(0x1100) + 24, 1).u32(at(0x1100) + 32, 0x1150);
	b.str(at(0x1140), 'test.dll\0').u32(at(0x1150), 0x1160).str(at(0x1160), 'DoThing\0');
	b.u32(at(0x1200) + 8, 0x1240).u32(at(0x1240), 0x424a5342).u32(at(0x1240) + 12, 12).str(at(0x1240) + 16, 'v4.0.30319\0');
	return b.buf;
}

/** A 64-bit PIE shared object needing libc.so.6, importing printf, defining my_func. */
export function buildElf(): Uint8Array {
	const b = new Bytes(0x400);
	b.raw(0, [0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0]);
	b.u16(16, 3).u16(18, 62).u32(20, 1).u64(24, 0x1000n).u64(32, 64n).u64(40, 0x280n).u16(52, 64).u16(54, 56).u16(56, 2).u16(58, 64).u16(60, 5).u16(62, 4);
	const interp = '/lib64/ld-linux-x86-64.so.2\0';
	b.u32(64, 3).u32(68, 4).u64(72, 0x100n).u64(96, BigInt(interp.length));
	b.u32(120, 0x6474e551).u32(124, 6);
	b.str(0x100, interp);
	const dynstr = '\0libc.so.6\0printf\0my_func\0__stack_chk_fail\0';
	b.str(0x140, dynstr);
	const sym = (i: number, name: number, info: number, shndx: number, value: bigint) => b.u32(0x180 + i * 24, name).u8(0x180 + i * 24 + 4, info).u16(0x180 + i * 24 + 6, shndx).u64(0x180 + i * 24 + 8, value);
	sym(1, dynstr.indexOf('printf'), 0x12, 0, 0n);
	sym(2, dynstr.indexOf('my_func'), 0x12, 5, 0x1100n);
	sym(3, dynstr.indexOf('__stack_chk_fail'), 0x12, 0, 0n);
	b.u64(0x200, 1n).u64(0x208, 1n); // DT_NEEDED libc.so.6
	const shstr = '\0.dynstr\0.dynsym\0.dynamic\0.shstrtab\0';
	b.str(0x240, shstr);
	const sh = (i: number, name: string, type: number, offset: number, size: number, link: number, entsize: number) => {
		const s = 0x280 + i * 64;
		b.u32(s, shstr.indexOf(name)).u32(s + 4, type).u64(s + 24, BigInt(offset)).u64(s + 32, BigInt(size)).u32(s + 40, link).u64(s + 56, BigInt(entsize));
	};
	sh(1, '.dynstr', 3, 0x140, dynstr.length, 0, 0);
	sh(2, '.dynsym', 11, 0x180, 4 * 24, 1, 24);
	sh(3, '.dynamic', 6, 0x200, 32, 1, 16);
	sh(4, '.shstrtab', 3, 0x240, shstr.length, 0, 0);
	return b.buf;
}

/** A 64-bit ARM64 PIE executable linking libSystem, importing _printf, exporting _main. */
export function buildMachO(): Uint8Array {
	const b = new Bytes(0x300);
	b.u32(0, 0xfeedfacf).u32(4, 0x0100000c).u32(12, 2).u32(16, 3).u32(24, 0x200085);
	let c = 32;
	b.u32(c, 0x19).u32(c + 4, 152).str(c + 8, '__TEXT').u64(c + 24, 0x100000000n).u64(c + 32, 0x4000n).u32(c + 56, 5).u32(c + 60, 5).u32(c + 64, 1);
	b.str(c + 72, '__text').str(c + 88, '__TEXT');
	c += 152;
	const lib = '/usr/lib/libSystem.B.dylib\0';
	b.u32(c, 0xc).u32(c + 4, 56).u32(c + 8, 24).str(c + 24, lib);
	c += 56;
	b.u32(c, 0x2).u32(c + 4, 24).u32(c + 8, 0x200).u32(c + 12, 2).u32(c + 16, 0x240).u32(c + 20, 16);
	const strtab = '\0_printf\0_main\0';
	b.u32(0x200, 1).u8(0x204, 0x01);
	b.u32(0x210, strtab.indexOf('_main')).u8(0x214, 0x0f).u8(0x215, 1).u64(0x218, 0x100000f00n);
	b.str(0x240, strtab);
	return b.buf;
}

/** A WebAssembly module importing env.log and exporting run. */
export function buildWasm(): Uint8Array {
	return new Uint8Array([
		0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
		0x01, 0x04, 0x01, 0x60, 0x00, 0x00,
		0x02, 0x0b, 0x01, 0x03, 0x65, 0x6e, 0x76, 0x03, 0x6c, 0x6f, 0x67, 0x00, 0x00,
		0x03, 0x02, 0x01, 0x00,
		0x07, 0x07, 0x01, 0x03, 0x72, 0x75, 0x6e, 0x00, 0x01,
	]);
}

/** A stored (uncompressed) ZIP with the given empty files. */
export function buildZip(names: string[]): Uint8Array {
	const local: number[] = [];
	const central: number[] = [];
	const u16 = (v: number) => [v & 0xff, v >> 8];
	const u32 = (v: number) => [v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, v >>> 24];
	for (const name of names) {
		const n = [...name].map(ch => ch.charCodeAt(0));
		const offset = local.length;
		local.push(...u32(0x04034b50), ...u16(20), ...u16(0), ...u16(0), ...u32(0), ...u32(0), ...u32(0), ...u32(0), ...u16(n.length), ...u16(0), ...n);
		central.push(...u32(0x02014b50), ...u16(20), ...u16(20), ...u16(0), ...u16(0), ...u32(0), ...u32(0), ...u32(0), ...u32(0), ...u16(n.length), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(offset), ...n);
	}
	const eocd = [...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(names.length), ...u16(names.length), ...u32(central.length), ...u32(local.length), ...u16(0)];
	return new Uint8Array([...local, ...central, ...eocd]);
}
