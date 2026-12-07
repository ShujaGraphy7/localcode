/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { FetchLike } from '../models/localModels';
import { classifyGguf, listHuggingFaceQuants, parseHuggingFaceReference, quantOf, searchHuggingFace, splitOnlyMessage, suggestQuants } from '../models/huggingFace';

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
			['Qwen2.5-Coder-7B-Instruct-abliterated-Q4_K_M.gguf', 'llama-3.2-3b.Q8_0.gguf', 'gemma-3-12b-it-q4_0.gguf', 'Model-IQ4_XS.gguf', 'Phi-3-mini-f16.gguf', 'QwQ-32B.gguf', 'Gyro-L-abliterated-TQ3_0-noPLE.gguf'].map(quantOf),
			['Q4_K_M', 'Q8_0', 'Q4_0', 'IQ4_XS', 'F16', undefined, 'TQ3_0']);
	});

	test('tells model files from split parts and files that are not models', () => {
		assert.deepStrictEqual([
			'Model-Q4_K_M.gguf',
			'IQ3_S/Model-IQ3_S-00001-of-00002.gguf',
			'Model-Q6_K-00002-of-00003.gguf',
			'Q8_0/Model-Q8_0.gguf',
			'mmproj-Model-BF16.gguf',
			'mtp-Qwen3.8-Flash-Next-Q4_0.gguf',
			'Huihui-Qwen3.8-Flash-Next-refusal-direction-r.gguf',
			'README.md',
		].map(classifyGguf), [
			{ kind: 'single', quant: 'Q4_K_M' },
			{ kind: 'split', quant: 'IQ3_S' },
			{ kind: 'split', quant: 'Q6_K' },
			undefined,
			undefined,
			undefined,
			undefined,
			undefined,
		]);
	});

	test('searches GGUF repos and flags uncensored and gated ones; a pasted repo is looked up directly', async () => {
		const requested: string[] = [];
		const fetchFn = jsonFetch({
			'/api/models?': [
				{ id: 'huihui-ai/Split-abliterated-GGUF', downloads: 99999, likes: 300, tags: ['gguf'], siblings: [{ rfilename: 'Q4_K_M/M-Q4_K_M-00001-of-00002.gguf' }, { rfilename: 'Q4_K_M/M-Q4_K_M-00002-of-00002.gguf' }, { rfilename: 'mmproj-M-BF16.gguf' }] },
				{ id: 'bartowski/Qwen2.5-Coder-7B-Instruct-abliterated-GGUF', downloads: 85639, likes: 130, tags: ['gguf', 'abliterated'], siblings: [{ rfilename: 'M-Q4_K_M.gguf' }] },
				{ id: 'meta-llama/Llama-Guarded-GGUF', downloads: 10, likes: 1, gated: 'manual', tags: ['gguf'] },
				{ id: 'not a repo' },
			],
			'/api/models/huihui-ai/Coder-uncensored-GGUF': { id: 'huihui-ai/Coder-uncensored-GGUF', downloads: 5, likes: 2, tags: [] },
		}, requested);
		const search = await searchHuggingFace('qwen coder', fetchFn);
		const pasted = await searchHuggingFace('https://huggingface.co/huihui-ai/Coder-uncensored-GGUF', fetchFn);
		assert.deepStrictEqual({ search: search.map(r => [r.id, r.uncensored, r.gated, r.splitOnly]), pasted: pasted.map(r => [r.id, r.uncensored]), requested }, {
			// Split-only repos go last.
			search: [['bartowski/Qwen2.5-Coder-7B-Instruct-abliterated-GGUF', true, false, false], ['meta-llama/Llama-Guarded-GGUF', false, true, false], ['huihui-ai/Split-abliterated-GGUF', true, false, true]],
			pasted: [['huihui-ai/Coder-uncensored-GGUF', true]],
			requested: [
				'https://huggingface.co/api/models?search=qwen+coder&filter=gguf&sort=downloads&direction=-1&limit=20&expand%5B%5D=downloads&expand%5B%5D=likes&expand%5B%5D=lastModified&expand%5B%5D=gated&expand%5B%5D=tags&expand%5B%5D=siblings',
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
				file('mtp-Coder-7B-Q4_0.gguf', 0.2),
			],
		});
		const { quants, splitQuants } = await listHuggingFaceQuants('bartowski/Coder-7B-GGUF', fetchFn);
		const mac18 = suggestQuants(quants, { totalRamGB: 18, freeDiskGB: 100, appleSilicon: true });
		const pc4 = suggestQuants(quants, { totalRamGB: 4, freeDiskGB: 100, appleSilicon: false });
		assert.deepStrictEqual({
			mac18: mac18.map(q => `${q.ollamaName.split(':')[1]} ${q.fit}${q.recommended ? ' *' : ''}`),
			pc4Recommended: pc4.filter(q => q.recommended).length,
			name: quants[0].ollamaName,
			splitQuants,
		}, {
			mac18: ['Q2_K fits', 'Q4_K_M fits *', 'Q8_0 fits', 'F16 too-large'],
			pc4Recommended: 0,
			name: 'hf.co/bartowski/Coder-7B-GGUF:Q2_K',
			splitQuants: ['Q6_K'],
		});
	});

	test('a repo with only split sizes says which sizes and why', async () => {
		const fetchFn = jsonFetch({
			'/tree/main': [
				file('IQ2_XS/M-IQ2_XS-00001-of-00002.gguf', 9), file('IQ2_XS/M-IQ2_XS-00002-of-00002.gguf', 9),
				file('IQ3_S/M-IQ3_S-00001-of-00002.gguf', 12), file('IQ3_S/M-IQ3_S-00002-of-00002.gguf', 12),
				file('mmproj-M-BF16.gguf', 0.9), file('Huihui-M-refusal-direction-r.gguf', 0.01),
			],
		});
		const { quants, splitQuants } = await listHuggingFaceQuants('alesha-pro/M-GGUF', fetchFn);
		assert.deepStrictEqual({ quants, splitQuants, message: splitOnlyMessage('alesha-pro/M-GGUF', splitQuants) }, {
			quants: [],
			splitQuants: ['IQ2_XS', 'IQ3_S'],
			message: 'alesha-pro/M-GGUF only has sizes split into several files (IQ2_XS, IQ3_S), which Ollama can\'t download yet. Search for an upload of this model in one file.',
		});
	});

	test('a missing repo gives a clear error', async () => {
		await assert.rejects(listHuggingFaceQuants('nobody/nothing', jsonFetch({})), /no such model/);
	});
});
