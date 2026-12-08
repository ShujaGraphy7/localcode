/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Bounded, random-access reading of binary files for the inspector. Parsers only read headers and
 * tables (never code), through a {@link Reader} that checks every access against the file size, so
 * a malformed or hostile file can only cause a {@link ParseError}.
 */

export class ParseError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'ParseError';
	}
}

/** Reads bytes at an offset; may return fewer bytes at the end of the file. */
export type ReadAt = (offset: number, length: number) => Uint8Array;

/** Bytes of a file, read in cached 64 KB pages. */
export class ByteSource {
	private static readonly PAGE = 64 * 1024;
	private static readonly MAX_PAGES = 64;
	private readonly pages = new Map<number, Uint8Array>();

	constructor(readonly size: number, private readonly readAt: ReadAt) { }

	static fromBytes(bytes: Uint8Array): ByteSource {
		return new ByteSource(bytes.length, (offset, length) => bytes.subarray(offset, Math.min(bytes.length, offset + length)));
	}

	/** Exactly `length` bytes at `offset`, or a ParseError when they are outside the file. */
	read(offset: number, length: number): Uint8Array {
		if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0 || offset + length > this.size) {
			throw new ParseError(`read of ${length} bytes at ${offset} is outside the file (${this.size} bytes)`);
		}
		const page = ByteSource.PAGE;
		const first = Math.floor(offset / page);
		const last = Math.floor((offset + Math.max(length, 1) - 1) / page);
		if (first === last) {
			const data = this.page(first);
			const start = offset - first * page;
			return data.subarray(start, start + length);
		}
		const out = new Uint8Array(length);
		let written = 0;
		for (let p = first; p <= last; p++) {
			const data = this.page(p);
			const start = p === first ? offset - first * page : 0;
			const take = Math.min(data.length - start, length - written);
			out.set(data.subarray(start, start + take), written);
			written += take;
		}
		return out;
	}

	private page(index: number): Uint8Array {
		let data = this.pages.get(index);
		if (data) {
			// Most recently used last.
			this.pages.delete(index);
			this.pages.set(index, data);
			return data;
		}
		const start = index * ByteSource.PAGE;
		data = this.readAt(start, Math.min(ByteSource.PAGE, this.size - start));
		if (this.pages.size >= ByteSource.MAX_PAGES) {
			this.pages.delete(this.pages.keys().next().value!);
		}
		this.pages.set(index, data);
		return data;
	}
}

/** Typed reads with a byte order. */
export class Reader {
	constructor(readonly source: ByteSource, readonly littleEndian = true) { }

	get size(): number {
		return this.source.size;
	}

	withEndian(littleEndian: boolean): Reader {
		return new Reader(this.source, littleEndian);
	}

	bytes(offset: number, length: number): Uint8Array {
		return this.source.read(offset, length);
	}

	u8(offset: number): number {
		return this.source.read(offset, 1)[0];
	}

	u16(offset: number): number {
		const b = this.source.read(offset, 2);
		return this.littleEndian ? b[0] | (b[1] << 8) : (b[0] << 8) | b[1];
	}

	u32(offset: number): number {
		const b = this.source.read(offset, 4);
		return this.littleEndian
			? (b[0] | (b[1] << 8) | (b[2] << 16)) + b[3] * 0x1000000
			: b[0] * 0x1000000 + ((b[1] << 16) | (b[2] << 8) | b[3]);
	}

	/** A 64-bit value as a bigint (addresses can exceed 2^53). */
	u64big(offset: number): bigint {
		const lo = BigInt(this.u32(offset + (this.littleEndian ? 0 : 4)));
		const hi = BigInt(this.u32(offset + (this.littleEndian ? 4 : 0)));
		return (hi << 32n) | lo;
	}

	/** A 64-bit size or offset as a number; a ParseError when it can't be one. */
	u64(offset: number): number {
		const value = this.u64big(offset);
		if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
			throw new ParseError(`64-bit value at ${offset} is too large`);
		}
		return Number(value);
	}

	/** A NUL-terminated string of at most `max` bytes (Latin-1, so any byte is valid). */
	cstr(offset: number, max = 256): string {
		const length = Math.min(max, this.size - offset);
		if (length <= 0) {
			throw new ParseError(`string at ${offset} is outside the file`);
		}
		const b = this.source.read(offset, length);
		let end = b.indexOf(0);
		if (end < 0) {
			end = b.length;
		}
		return latin1(b.subarray(0, end));
	}

	/** A fixed-size field padded with NULs (e.g. section names). */
	fixedStr(offset: number, length: number): string {
		const b = this.source.read(offset, length);
		const end = b.indexOf(0);
		return latin1(end < 0 ? b : b.subarray(0, end));
	}
}

export function latin1(bytes: Uint8Array): string {
	let s = '';
	for (let i = 0; i < bytes.length; i++) {
		s += String.fromCharCode(bytes[i]);
	}
	return s;
}

export function hex(value: number | bigint, width = 0): string {
	return `0x${value.toString(16).padStart(width, '0')}`;
}

/** Most entries a parser lists from one table (imports, symbols, sections…). */
export const MAX_TABLE_ENTRIES = 50_000;
