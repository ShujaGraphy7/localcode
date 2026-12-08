/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { chunkFile, skipReason } from '../models/chunker';
import { Bm25Index, ChunkMeta, VectorStore, fuseResults, mentionsProject, tokenize } from '../models/codeIndex';
import { embed, listEmbeddingModels } from '../models/embeddingClient';
import { embeddingEndpointAllowed, maxChunkChars, recommendEmbeddingModel, specFor } from '../models/embeddingModels';
import { FetchLike, LocalEndpoint } from '../models/localModels';

const enc = (s: string) => new TextEncoder().encode(s);

suite('LocalCode - codebase search', () => {

	test('chunks start at declarations and cover every line', () => {
		const ts = ['import x from "x";', '', ...Array.from({ length: 40 }, (_, i) => `const a${i} = ${i};`), 'export function login(user: string) {', ...Array.from({ length: 40 }, () => '  check(user);'), '}', 'export class Session {', '  start() {}', '}'].join('\n');
		const chunks = chunkFile('src/auth.ts', ts, 2400);
		const lines = ts.split('\n').length;
		assert.deepStrictEqual({
			covered: chunks[0].startLine === 1 && chunks[chunks.length - 1].endLine === lines && chunks.every((c, i) => i === 0 || c.startLine === chunks[i - 1].endLine + 1),
			symbols: chunks.map(c => c.symbol).filter(Boolean),
		}, { covered: true, symbols: ['const a0 = 0;', 'export function login'] });
		const py = 'import os\n\ndef a():\n    pass\n' + 'x = 1\n'.repeat(5) + '\nclass B:\n    def m(self):\n        pass\n';
		assert.ok(chunkFile('a.py', py, 2400).every(c => c.text.length <= 2400));
		const long = 'x'.repeat(100) + '\n';
		assert.ok(chunkFile('big.txt', long.repeat(500), maxChunkChars(specFor('all-minilm'))).every(c => c.text.length <= 768));
	});

	test('files that are not indexed: secrets, binaries, lock, minified, generated, too large', () => {
		assert.deepStrictEqual([
			skipReason('.env', enc('KEY=1'), 1e6), skipReason('a/id_rsa', enc('x'), 1e6), skipReason('logo.png', enc('x'), 1e6), skipReason('pnpm-lock.yaml', enc('x'), 1e6),
			skipReason('app.min.js', enc('x'), 1e6), skipReason('a.bin2', new Uint8Array([1, 0, 2]), 1e6), skipReason('gen.ts', enc('// @generated\nx'), 1e6),
			skipReason('one.js', enc('a'.repeat(3000)), 1e6), skipReason('big.ts', enc('a\n'.repeat(100)), 50), skipReason('ok.ts', enc('export const a = 1;\n'), 1e6),
		], ['secret file', 'secret file', 'binary', 'generated or lock file', 'generated or lock file', 'binary', 'generated', 'minified', 'too large', undefined]);
	});

	test('tokens split identifiers; BM25 ranks exact identifiers first', () => {
		assert.deepStrictEqual(tokenize('getUserName parse_json HTTPServer'), ['getusername', 'get', 'user', 'name', 'parse_json', 'parse', 'json', 'httpserver', 'http', 'server']);
		const bm = new Bm25Index();
		bm.add(0, 'function renderHeader() { return header; }');
		bm.add(1, 'function refreshToken(token) { return fetchToken(token); }');
		bm.add(2, 'const tokenCount = 3;');
		assert.deepStrictEqual(bm.search('where is the token refreshed refreshToken', 2).map(r => r.id), [1, 2]);
		bm.remove(1);
		assert.deepStrictEqual(bm.search('refreshToken', 3).map(r => r.id), [2]); // "token" still matches tokenCount
	});

	test('int8 vectors keep the ranking of float vectors; serialization round-trips', () => {
		let seed = 7;
		const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5;
		const norm = (v: Float32Array) => { const n = Math.hypot(...v); return v.map(x => x / n); };
		const vectors = Array.from({ length: 300 }, () => norm(Float32Array.from({ length: 64 }, rand)));
		const store = new VectorStore(64);
		vectors.forEach(v => store.add(v));
		const query = norm(Float32Array.from({ length: 64 }, rand));
		const exact = vectors.map((v, id) => ({ id, s: v.reduce((a, x, i) => a + x * query[i], 0) })).sort((a, b) => b.s - a.s).slice(0, 10).map(r => r.id);
		const approx = store.search(query, 10).map(r => r.id);
		assert.ok(approx.filter(id => exact.includes(id)).length >= 9, `recall ${approx.filter(id => exact.includes(id)).length}/10`);
		const copy = VectorStore.deserialize(store.serialize());
		assert.deepStrictEqual(copy.search(query, 10), store.search(query, 10));
		assert.throws(() => VectorStore.deserialize(new Uint8Array(20)));
	});

	test('hybrid ranking: fusion, identifier bonus, merging touching chunks, per-file cap', () => {
		const metas: ChunkMeta[] = [
			{ path: 'src/auth.ts', startLine: 1, endLine: 30, symbol: 'export function refreshToken', hash: 'a' },
			{ path: 'src/auth.ts', startLine: 31, endLine: 60, symbol: 'export function revokeToken', hash: 'b' },
			{ path: 'src/ui.ts', startLine: 1, endLine: 20, symbol: 'export function render', hash: 'c' },
		];
		const hits = fuseResults([{ id: 2, score: 0.9 }, { id: 0, score: 0.8 }], [{ id: 0, score: 5 }, { id: 1, score: 3 }], id => metas[id], 'where is refreshToken', { limit: 5 });
		assert.deepStrictEqual(hits.map(h => `${h.meta.path}:${h.meta.startLine}-${h.meta.endLine}`), ['src/auth.ts:1-60', 'src/ui.ts:1-20']);
	});

	test('project questions trigger auto-context; short or unrelated ones do not', () => {
		assert.deepStrictEqual(['where is the login handled?', 'how does the cache work in this project', 'which file defines the router config', 'explain this', 'write a haiku about the sea'].map(mentionsProject), [true, true, true, false, false]);
	});

	test('embedding models: specs, recommendation, privacy of endpoints', () => {
		const ep = (baseUrl: string, extra: Partial<LocalEndpoint> = {}): LocalEndpoint => ({ id: baseUrl, kind: 'ollama', label: 'x', baseUrl, ...extra });
		assert.deepStrictEqual({
			lmStudio: specFor('text-embedding-nomic-embed-text-v1.5').name,
			unknown: specFor('my-embed').queryPrefix,
			small: recommendEmbeddingModel({ totalRamGB: 16, appleSilicon: true }, true).name,
			normal: recommendEmbeddingModel({ totalRamGB: 16, appleSilicon: true }, false).name,
			local: embeddingEndpointAllowed(ep('http://127.0.0.1:11434'), false),
			lan: embeddingEndpointAllowed(ep('http://192.168.1.5:11434'), false),
			online: embeddingEndpointAllowed(ep('http://127.0.0.1:1', { online: { providerId: 'x', minIntervalMs: 0, keyless: true } }), false),
			allowed: embeddingEndpointAllowed(ep('http://192.168.1.5:11434'), true),
		}, { lmStudio: 'nomic-embed-text', unknown: '', small: 'all-minilm', normal: 'nomic-embed-text', local: true, lan: false, online: false, allowed: true });
	});

	test('embedding client: Ollama /api/embed and OpenAI /v1/embeddings, normalized, in order', async () => {
		const calls: { url: string; body?: unknown }[] = [];
		const fetchFn: FetchLike = async (url, init) => {
			calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
			if (url.endsWith('/api/tags')) { return new Response(JSON.stringify({ models: [{ name: 'qwen3:8b' }, { name: 'nomic-embed-text:latest' }] })); }
			if (url.endsWith('/api/embed')) { return new Response(JSON.stringify({ embeddings: [[3, 4], [0, 2]] })); }
			return new Response(JSON.stringify({ data: [{ index: 1, embedding: [0, 5] }, { index: 0, embedding: [6, 8] }] }));
		};
		const ollama: LocalEndpoint = { id: 'o', kind: 'ollama', label: 'Ollama', baseUrl: 'http://127.0.0.1:11434' };
		const lm: LocalEndpoint = { id: 'l', kind: 'openai-compatible', label: 'LM Studio', baseUrl: 'http://127.0.0.1:1234' };
		const round = (vs: Float32Array[]) => vs.map(v => [...v].map(x => Math.round(x * 10) / 10));
		assert.deepStrictEqual({
			models: await listEmbeddingModels(ollama, fetchFn),
			ollama: round(await embed(ollama, 'nomic-embed-text', ['a', 'b'], fetchFn, { keepAlive: '1m' })),
			openai: round(await embed(lm, 'nomic', ['a', 'b'], fetchFn)),
			body: calls[1].body,
		}, { models: ['nomic-embed-text:latest'], ollama: [[0.6, 0.8], [0, 1]], openai: [[0.6, 0.8], [0, 1]], body: { model: 'nomic-embed-text', input: ['a', 'b'], truncate: true, keep_alive: '1m' } });
	});
});
