/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { FetchLike } from '../models/localModels';
import { PullProgress, deleteOllamaModel, pullOllamaModel, suggestModels } from '../models/modelCatalog';

const recommended = (rows: ReturnType<typeof suggestModels>) => rows.filter(r => r.recommended).map(r => `${r.model.role}:${r.model.name}`);
const fitOf = (rows: ReturnType<typeof suggestModels>, name: string, role = 'chat') => rows.find(r => r.model.name === name && r.model.role === role)?.fit;

function ndjsonFetch(events: object[], status = 200): FetchLike {
	return async () => new Response(events.map(e => JSON.stringify(e)).join('\n'), { status });
}

suite('LocalCode - local model suggestions and installs', () => {

	test('recommendations follow memory and disk', () => {
		const mac18 = suggestModels({ totalRamGB: 18, freeDiskGB: 34, appleSilicon: true }, ['qwen2.5-coder:14b']);
		const pc8 = suggestModels({ totalRamGB: 8, freeDiskGB: 200, appleSilicon: false }, []);
		const lowDisk = suggestModels({ totalRamGB: 64, freeDiskGB: 6, appleSilicon: true }, []);
		assert.deepStrictEqual({
			mac18: recommended(mac18),
			mac18Installed: mac18.find(r => r.model.name === 'qwen2.5-coder:14b')?.installed,
			mac18Fits: [fitOf(mac18, 'qwen2.5-coder:14b'), fitOf(mac18, 'gpt-oss:20b'), fitOf(mac18, 'qwen3-coder:30b')],
			pc8: recommended(pc8),
			pc8Fits: [fitOf(pc8, 'qwen2.5-coder:7b'), fitOf(pc8, 'qwen2.5-coder:3b')],
			lowDisk: [fitOf(lowDisk, 'qwen3-coder:30b'), fitOf(lowDisk, 'qwen2.5-coder:3b')],
			chatFirst: mac18[0].model.role,
		}, {
			mac18: ['chat:qwen3:14b', 'tab:qwen2.5-coder:1.5b'],
			mac18Installed: true,
			mac18Fits: ['fits', 'too-large', 'too-large'],
			pc8: ['chat:qwen3:4b', 'tab:qwen2.5-coder:1.5b'],
			pc8Fits: ['too-large', 'fits'],
			lowDisk: ['no-disk', 'fits'],
			chatFirst: 'chat',
		});
	});

	test('pull reports combined progress over layers and finishes on success', async () => {
		const updates: PullProgress[] = [];
		await pullOllamaModel('http://h', 'm:1b', ndjsonFetch([
			{ status: 'pulling manifest' },
			{ status: 'pulling a', digest: 'a', total: 300, completed: 150 },
			{ status: 'pulling b', digest: 'b', total: 100, completed: 50 },
			{ status: 'pulling a', digest: 'a', total: 300, completed: 300 },
			{ status: 'verifying sha256 digest' },
			{ status: 'success' },
		]), new AbortController().signal, p => updates.push(p));
		assert.deepStrictEqual(updates.map(u => u.fraction), [undefined, 0.5, 0.5, 0.875, 0.875, 0.875]);
	});

	test('pull surfaces Ollama errors and ends quietly when cancelled', async () => {
		await assert.rejects(pullOllamaModel('http://h', 'nope:1b', ndjsonFetch([{ error: 'pull model manifest: file does not exist' }]), new AbortController().signal, () => { }), /file does not exist/);
		const abort = new AbortController();
		abort.abort();
		await pullOllamaModel('http://h', 'm:1b', ndjsonFetch([{ status: 'pulling a', digest: 'a', total: 10, completed: 1 }]), abort.signal, () => { });
	});

	test('delete sends the model to DELETE /api/delete and explains failures', async () => {
		const calls: { url: string; method?: string; body?: string }[] = [];
		const fetchFn = (status: number, text = ''): FetchLike => async (url, init) => {
			calls.push({ url, method: init?.method, body: init?.body as string });
			return new Response(text, { status });
		};
		await deleteOllamaModel('http://h:11434', 'qwen3:8b', fetchFn(200));
		const missing = await deleteOllamaModel('http://h:11434', 'gone:1b', fetchFn(404, '{"error":"model not found"}')).catch((e: Error) => e.message);
		const failed = await deleteOllamaModel('http://h:11434', 'busy:1b', fetchFn(500, 'disk error')).catch((e: Error) => e.message);
		assert.deepStrictEqual({ first: calls[0], missing, failed }, {
			first: { url: 'http://h:11434/api/delete', method: 'DELETE', body: '{"model":"qwen3:8b","name":"qwen3:8b"}' },
			missing: 'gone:1b is not installed in Ollama.',
			failed: 'Ollama could not delete busy:1b (500): disk error',
		});
	});
});
