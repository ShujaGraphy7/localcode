/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The codebase search index: int8-quantized vectors, a BM25 keyword index and hybrid ranking (no vscode import).

export interface ChunkMeta {
	readonly path: string;
	readonly startLine: number;
	readonly endLine: number;
	readonly symbol?: string;
	readonly hash: string;
}

export interface FileRecord {
	readonly mtime: number;
	readonly size: number;
	/** Chunk hashes of the file, in order. */
	readonly chunks: string[];
}

const STOPWORDS = new Set(['the', 'and', 'for', 'with', 'this', 'that', 'from', 'into', 'return', 'const', 'let', 'var', 'function', 'def', 'class', 'import', 'export', 'public', 'private', 'static', 'void', 'new', 'null', 'true', 'false', 'self', 'where', 'what', 'how', 'does', 'which', 'when', 'are', 'not']);

/** Search tokens: identifiers split at camelCase, snake_case and paths, plus the whole identifier. */
export function tokenize(text: string): string[] {
	const out: string[] = [];
	for (const word of text.match(/[A-Za-z_$][\w$]*|\d+/g) ?? []) {
		const lower = word.toLowerCase();
		if (lower.length >= 2 && !STOPWORDS.has(lower)) {
			out.push(lower);
		}
		const parts = word.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').split(/[\s_$]+/);
		if (parts.length > 1) {
			for (const p of parts) {
				const pl = p.toLowerCase();
				if (pl.length >= 2 && !STOPWORDS.has(pl)) {
					out.push(pl);
				}
			}
		}
	}
	return out;
}

/** Vectors stored as int8 with one scale per vector (a quarter of the memory of float32). */
export class VectorStore {
	private data = new Int8Array(0);
	private scales = new Float32Array(0);
	private count = 0;

	constructor(readonly dims: number) { }

	get size(): number {
		return this.count;
	}

	add(vector: Float32Array): number {
		if (vector.length !== this.dims) {
			throw new Error(`vector has ${vector.length} dimensions, expected ${this.dims}`);
		}
		if (this.count === this.scales.length) {
			const capacity = Math.max(256, this.count * 2);
			const data = new Int8Array(capacity * this.dims);
			data.set(this.data);
			const scales = new Float32Array(capacity);
			scales.set(this.scales);
			this.data = data;
			this.scales = scales;
		}
		let max = 0;
		for (let i = 0; i < vector.length; i++) {
			max = Math.max(max, Math.abs(vector[i]));
		}
		const scale = max / 127 || 1;
		const base = this.count * this.dims;
		for (let i = 0; i < vector.length; i++) {
			this.data[base + i] = Math.round(vector[i] / scale);
		}
		this.scales[this.count] = scale;
		return this.count++;
	}

	/** Vector `id`, de-quantized (for compaction). */
	vector(id: number): Float32Array {
		const out = new Float32Array(this.dims);
		const base = id * this.dims;
		for (let i = 0; i < this.dims; i++) {
			out[i] = this.data[base + i] * this.scales[id];
		}
		return out;
	}

	/** Dot product (cosine for normalized vectors) of a query with vector `id`. */
	score(query: Float32Array, id: number): number {
		const base = id * this.dims;
		let sum = 0;
		for (let i = 0; i < this.dims; i++) {
			sum += query[i] * this.data[base + i];
		}
		return sum * this.scales[id];
	}

	/** The `k` best vectors among `ids` (all when omitted). */
	search(query: Float32Array, k: number, alive?: (id: number) => boolean): { id: number; score: number }[] {
		const best: { id: number; score: number }[] = [];
		for (let id = 0; id < this.count; id++) {
			if (alive && !alive(id)) {
				continue;
			}
			const score = this.score(query, id);
			if (best.length < k) {
				best.push({ id, score });
				best.sort((a, b) => b.score - a.score);
			} else if (score > best[k - 1].score) {
				best[k - 1] = { id, score };
				best.sort((a, b) => b.score - a.score);
			}
		}
		return best;
	}

	serialize(): Uint8Array {
		const header = new Uint8Array(12);
		const view = new DataView(header.buffer);
		header.set([0x4c, 0x43, 0x56, 0x31]); // "LCV1"
		view.setUint32(4, this.dims, true);
		view.setUint32(8, this.count, true);
		const scales = new Uint8Array(this.scales.buffer, 0, this.count * 4);
		const data = new Uint8Array(this.data.buffer, 0, this.count * this.dims);
		const out = new Uint8Array(12 + scales.length + data.length);
		out.set(header);
		out.set(scales.slice(), 12);
		out.set(data.slice(), 12 + scales.length);
		return out;
	}

	static deserialize(bytes: Uint8Array): VectorStore {
		if (bytes.length < 12 || bytes[0] !== 0x4c || bytes[1] !== 0x43 || bytes[2] !== 0x56 || bytes[3] !== 0x31) {
			throw new Error('not a LocalCode vector file');
		}
		const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		const dims = view.getUint32(4, true);
		const count = view.getUint32(8, true);
		if (bytes.length !== 12 + count * 4 + count * dims) {
			throw new Error('vector file is damaged');
		}
		const store = new VectorStore(dims);
		store.scales = new Float32Array(bytes.slice(12, 12 + count * 4).buffer);
		store.data = new Int8Array(bytes.slice(12 + count * 4).buffer);
		store.count = count;
		return store;
	}
}

/** A BM25 keyword index over chunks (k1 1.2, b 0.75). */
export class Bm25Index {
	private readonly docs: (Map<string, number> | undefined)[] = [];
	private readonly df = new Map<string, number>();
	private totalLength = 0;
	private alive = 0;

	add(id: number, text: string): void {
		const tf = new Map<string, number>();
		for (const t of tokenize(text)) {
			tf.set(t, (tf.get(t) ?? 0) + 1);
		}
		this.remove(id);
		this.docs[id] = tf;
		for (const t of tf.keys()) {
			this.df.set(t, (this.df.get(t) ?? 0) + 1);
		}
		this.totalLength += [...tf.values()].reduce((a, b) => a + b, 0);
		this.alive++;
	}

	remove(id: number): void {
		const tf = this.docs[id];
		if (!tf) {
			return;
		}
		for (const t of tf.keys()) {
			const n = (this.df.get(t) ?? 1) - 1;
			if (n) {
				this.df.set(t, n);
			} else {
				this.df.delete(t);
			}
		}
		this.totalLength -= [...tf.values()].reduce((a, b) => a + b, 0);
		this.docs[id] = undefined;
		this.alive--;
	}

	search(query: string, k: number): { id: number; score: number }[] {
		const terms = [...new Set(tokenize(query))];
		if (!terms.length || !this.alive) {
			return [];
		}
		const avg = this.totalLength / this.alive;
		const scores: { id: number; score: number }[] = [];
		for (let id = 0; id < this.docs.length; id++) {
			const tf = this.docs[id];
			if (!tf) {
				continue;
			}
			const length = [...tf.values()].reduce((a, b) => a + b, 0);
			let score = 0;
			for (const t of terms) {
				const f = tf.get(t);
				if (!f) {
					continue;
				}
				const n = this.df.get(t) ?? 0;
				const idf = Math.log(1 + (this.alive - n + 0.5) / (n + 0.5));
				score += idf * (f * 2.2) / (f + 1.2 * (0.25 + 0.75 * length / avg));
			}
			if (score > 0) {
				scores.push({ id, score });
			}
		}
		return scores.sort((a, b) => b.score - a.score).slice(0, k);
	}
}

export interface SearchHit {
	readonly meta: ChunkMeta;
	readonly score: number;
}

/**
 * Combines vector and keyword results with reciprocal rank fusion, rewards exact identifiers and
 * path matches, merges touching chunks of a file and keeps at most `perFile` chunks per file.
 */
export function fuseResults(
	vector: readonly { id: number; score: number }[],
	keyword: readonly { id: number; score: number }[],
	meta: (id: number) => ChunkMeta | undefined,
	query: string,
	options: { limit: number; perFile?: number; vecWeight?: number; bm25Weight?: number },
): SearchHit[] {
	const scores = new Map<number, number>();
	vector.forEach((r, rank) => scores.set(r.id, (scores.get(r.id) ?? 0) + (options.vecWeight ?? 1) / (60 + rank)));
	keyword.forEach((r, rank) => scores.set(r.id, (scores.get(r.id) ?? 0) + (options.bm25Weight ?? 1) / (60 + rank)));
	const identifiers = (query.match(/[A-Za-z_$][\w$]*[A-Z_.][\w$.]*|"[^"]+"|'[^']+'/g) ?? []).map(s => s.replace(/['"]/g, '').toLowerCase());
	const words = tokenize(query);
	const hits: SearchHit[] = [];
	for (const [id, base] of scores) {
		const m = meta(id);
		if (!m) {
			continue;
		}
		let score = base;
		const symbol = (m.symbol ?? '').toLowerCase();
		// Bonuses on the same scale as one fusion rank (1/60).
		if (identifiers.some(i => symbol.includes(i))) {
			score += 0.5 / 60;
		}
		if (words.some(w => m.path.toLowerCase().includes(w))) {
			score += 0.25 / 60;
		}
		hits.push({ meta: m, score });
	}
	hits.sort((a, b) => b.score - a.score);
	if (!hits.length) {
		return [];
	}
	const threshold = hits[0].score * 0.35;
	const perFile = new Map<string, SearchHit[]>();
	const out: SearchHit[] = [];
	for (const hit of hits) {
		if (hit.score < threshold || out.length >= options.limit) {
			break;
		}
		const same = perFile.get(hit.meta.path) ?? [];
		const touching = same.find(h => hit.meta.startLine <= h.meta.endLine + 1 && hit.meta.endLine >= h.meta.startLine - 1);
		if (touching) {
			// Merge into the earlier, better hit.
			const merged: SearchHit = { meta: { ...touching.meta, startLine: Math.min(touching.meta.startLine, hit.meta.startLine), endLine: Math.max(touching.meta.endLine, hit.meta.endLine) }, score: touching.score };
			out[out.indexOf(touching)] = merged;
			same[same.indexOf(touching)] = merged;
			continue;
		}
		if (same.length >= (options.perFile ?? 3)) {
			continue;
		}
		same.push(hit);
		perFile.set(hit.meta.path, same);
		out.push(hit);
	}
	return out;
}

/** Whether a question is about the user's project (so ask mode adds relevant code by itself). */
export function mentionsProject(prompt: string): boolean {
	const p = prompt.trim();
	if (p.split(/\s+/).length < 4) {
		return false;
	}
	return /\b(this|our|my|the)\s+(project|code ?base|repo(sitory)?|app|workspace)\b/i.test(p)
		|| /\bwhere (is|are|do|does)\b/i.test(p)
		|| /\bhow does .+ work\b/i.test(p)
		|| /\b(which|what) (file|function|class|module|component)s?\b/i.test(p);
}
