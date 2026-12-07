/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { FetchLike } from '../models/localModels';
import { listHuggingFaceQuants, parseHuggingFaceReference, quantOf, searchHuggingFace, suggestQuants } from '../models/huggingFace';

function jsonFetch(routes: Record<string, unknown>, requested: string[] = []): FetchLike {
	return async url => {
		requested.push(url);
		const key = Object.keys(routes).find(k => url.includes(k));
		return key ? new Response(JSON.stringify(routes[key]), { status: 200 }) : new Response('not found', { status: 404 });
	};
}

const file = (path: string, gb: number) => ({ type: 'file', path, size: 135, lfs: { size: gb * 1e9 } });

suite('LocalCode - Hugging Face models', () => {

	test('reads pasted links, hf.co names and user/repo, but not search words', () => {
		assert.deepStrictEqual([
			'https://huggingface.co/bartowski/Qwen2.5-Coder-7B-Instruct-abliterated-GGUF',
			'hf.co/bartowski/Qwen2.5-Coder-7B-Instruct-GGUF:q5_k_m',
			'huggingface.co/unsloth/gemma-3-4b-it-GGUF/blob/main/gemma-3-4b-it-Q4_K_M.gguf?download=true',
			'mlabonne/gemma-3-12b-it-abliterated-GGUF',
			'qwen coder abliterated',
			'https://example.com/a/b',
		].map(parseHuggingFaceReference), [
			{ repo: 'bartowski/Qwen2.5-Coder-7B-Instruct-abliterated-GGUF' },
			{ repo: 'bartowski/Qwen2.5-Coder-7B-Instruct-GGUF', quant: 'Q5_K_M' },
			{ repo: 'unsloth/gemma-3-4b-it-GGUF', quant: 'Q4_K_M' },
			{ repo: 'mlabonne/gemma-3-12b-it-abliterated-GGUF' },
			undefined,
			undefined,
		]);
	});

	test('finds the quantization in GGUF file names', () => {
		assert.deepStrictEqual(
			['Qwen2.5-Coder-7B-Instruct-abliterated-Q4_K_M.gguf', 'llama-3.2-3b.Q8_0.gguf', 'gemma-3-12b-it-q4_0.gguf', 'Model-IQ4_XS.gguf', 'Phi-3-mini-f16.gguf', 'QwQ-32B.gguf'].map(quantOf),
			['Q4_K_M', 'Q8_0', 'Q4_0', 'IQ4_XS', 'F16', undefined]);
	});

	test('searches GGUF repos and flags uncensored and gated ones; a pasted repo is looked up directly', async () => {
		const requested: string[] = [];
		const fetchFn = jsonFetch({
			'/api/models?': [
				{ id: 'bartowski/Qwen2.5-Coder-7B-Instruct-abliterated-GGUF', downloads: 85639, likes: 130, tags: ['gguf', 'abliterated'] },
				{ id: 'meta-llama/Llama-Guarded-GGUF', downloads: 10, likes: 1, gated: 'manual', tags: ['gguf'] },
				{ id: 'not a repo' },
			],
			'/api/models/huihui-ai/Coder-uncensored-GGUF': { id: 'huihui-ai/Coder-uncensored-GGUF', downloads: 5, likes: 2, tags: [] },
		}, requested);
		const search = await searchHuggingFace('qwen coder', fetchFn);
		const pasted = await searchHuggingFace('https://huggingface.co/huihui-ai/Coder-uncensored-GGUF', fetchFn);
		assert.deepStrictEqual({ search: search.map(r => [r.id, r.uncensored, r.gated]), pasted: pasted.map(r => [r.id, r.uncensored]), requested }, {
			search: [['bartowski/Qwen2.5-Coder-7B-Instruct-abliterated-GGUF', true, false], ['meta-llama/Llama-Guarded-GGUF', false, true]],
			pasted: [['huihui-ai/Coder-uncensored-GGUF', true]],
			requested: [
				'https://huggingface.co/api/models?search=qwen+coder&filter=gguf&sort=downloads&direction=-1&limit=20',
				'https://huggingface.co/api/models/huihui-ai/Coder-uncensored-GGUF',
			],
		});
	});

	test('lists single-file quantizations smallest first and recommends one that fits', async () => {
		const fetchFn = jsonFetch({
			'/tree/main': [
				{ type: 'file', path: 'README.md', size: 4000 },
				{ type: 'directory', path: 'Q8_0' },
				file('Coder-7B-Q8_0.gguf', 8.1),
				file('Coder-7B-Q4_K_M.gguf', 4.68),
				file('Coder-7B-Q2_K.gguf', 3.0),
				file('Coder-7B-F16.gguf', 15.2),
				file('mmproj-Coder-7B-f16.gguf', 0.6),
				file('Coder-7B-Q6_K-00001-of-00002.gguf', 3.1),
			],
		});
		const quants = await listHuggingFaceQuants('bartowski/Coder-7B-GGUF', fetchFn);
		const mac18 = suggestQuants(quants, { totalRamGB: 18, freeDiskGB: 100, appleSilicon: true });
		const pc4 = suggestQuants(quants, { totalRamGB: 4, freeDiskGB: 100, appleSilicon: false });
		assert.deepStrictEqual({
			mac18: mac18.map(q => `${q.ollamaName.split(':')[1]} ${q.fit}${q.recommended ? ' *' : ''}`),
			pc4Recommended: pc4.filter(q => q.recommended).length,
			name: quants[0].ollamaName,
		}, {
			mac18: ['Q2_K fits', 'Q4_K_M fits *', 'Q8_0 fits', 'F16 too-large'],
			pc4Recommended: 0,
			name: 'hf.co/bartowski/Coder-7B-GGUF:Q2_K',
		});
	});

	test('a missing repo gives a clear error', async () => {
		await assert.rejects(listHuggingFaceQuants('nobody/nothing', jsonFetch({})), /no such model/);
	});
});
