/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { FetchLike, LocalEndpoint, LocalModel, isNetworkError, toRateLimitedError } from '../models/localModels';
import { ONLINE_PROVIDERS, authHeaders, estimateBillions, formatWait, onlineEndpoint, rankModelsForTask, toOnlineModels } from '../models/online';
import { FreeImageGenerator } from '../models/imageGen';

const spec = (id: string) => ONLINE_PROVIDERS.find(p => p.id === id)!;
const local: LocalEndpoint = { id: 'ollama@x', kind: 'ollama', label: 'Ollama', baseUrl: 'http://x' };
const localModel = (name: string, parameterSize: string): LocalModel => ({ id: `${local.id}/${name}`, name, endpoint: local, parameterSize });
const onlineModels = (id: string, names: string[], toolCalling?: boolean) =>
	toOnlineModels(onlineEndpoint(spec(id), id === 'openrouter' ? 'key' : undefined), names.map(name => ({ name, toolCalling })));

suite('LocalCode - free online models', () => {

	test('rate limit answers: 402 free limit, 503 with Retry-After, other errors ignored', () => {
		const pollinations = toRateLimitedError(402, '{"error":{"message":"Free limit reached: 1 image every 45 seconds per IP. Retry after 16s, or get unlimited images"}}');
		const busy = toRateLimitedError(503, 'busy', '12');
		assert.deepStrictEqual(
			[pollinations?.retryAfterMs, busy?.retryAfterMs, toRateLimitedError(429, 'slow down')?.retryAfterMs, toRateLimitedError(400, 'bad request'), toRateLimitedError(402, 'payment required')],
			[16_000, 12_000, 30_000, undefined, undefined]);
	});

	test('free limit waits read as seconds, minutes, hours, or a date for long waits', () => {
		const now = Date.UTC(2026, 11, 6, 13, 31);
		const date = new Date(now + 2_197_692_000).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
		assert.deepStrictEqual(
			[formatWait(16_000, now), formatWait(30 * 60_000, now), formatWait(5 * 3600_000, now), formatWait(2_197_692_000, now)],
			['in 16 s', 'in 30 min', 'in 5 h', `on ${date}`]);
	});

	test('network errors (offline) are told apart from provider errors', () => {
		const offline = new TypeError('fetch failed', { cause: Object.assign(new Error('getaddrinfo ENOTFOUND text.pollinations.ai'), { code: 'ENOTFOUND' }) });
		assert.deepStrictEqual([isNetworkError(offline), isNetworkError(new Error('connect ECONNREFUSED 1.2.3.4:443')), isNetworkError(new Error('Chat request failed (400): bad request')), isNetworkError(toRateLimitedError(429, 'slow down'))], [true, true, false, false]);
	});

	test('catalogs keep only free chat models', () => {
		const pollinations = spec('pollinations').parseCatalog([
			{ name: 'openai-fast', tier: 'anonymous', tools: true, output_modalities: ['text'], aliases: ['openai', 'gpt-oss-20b'] },
			{ name: 'premium', tier: 'seed', tools: true },
			{ name: 'speaker', tier: 'anonymous', output_modalities: ['audio'] },
		]);
		const ovh = spec('ovhcloud').parseCatalog({
			data: [
				{ id: 'gpt-oss-120b', context_length: 131072, max_completion_tokens: 131072 },
				{ id: 'bge-m3', context_length: 8192, max_completion_tokens: 0 },
				{ id: 'whisper-large-v3', context_length: 0, max_completion_tokens: 0 },
				{ id: 'Qwen3Guard-Gen-8B', context_length: 32768, max_completion_tokens: 16384 },
			],
		});
		const openrouter = spec('openrouter').parseCatalog({
			data: [
				{ id: 'google/gemma-4-31b-it:free', context_length: 262144, supported_parameters: ['tools'], architecture: { output_modalities: ['text'] } },
				{ id: 'paid/model', pricing: { prompt: '0.000001', completion: '0.000002' } },
				{ id: 'google/lyria-3-pro-preview', pricing: { prompt: '0', completion: '0' }, architecture: { output_modalities: ['text', 'audio'] } },
				{ id: 'openrouter/free', pricing: { prompt: '0', completion: '0' } },
			],
		});
		const gemini = spec('gemini').parseCatalog({ data: [{ id: 'models/gemini-2.5-flash' }, { id: 'models/text-embedding-004' }, { id: 'models/gemini-embedding-001' }] });
		assert.deepStrictEqual({ pollinations, ovh, openrouter, gemini }, {
			pollinations: [{ name: 'openai-fast', toolCalling: true, sizeB: 20 }],
			ovh: [{ name: 'gpt-oss-120b', contextLength: 131072 }],
			openrouter: [{ name: 'google/gemma-4-31b-it:free', contextLength: 262144, toolCalling: true }],
			gemini: [{ name: 'gemini-2.5-flash' }],
		});
	});

	test('Pollinations with a key: official, healthy text models from the keyed API', () => {
		const pollinations = spec('pollinations');
		const endpoint = onlineEndpoint(pollinations, 'k');
		const entries = pollinations.withKey!.parseCatalog({
			data: [
				{ id: 'openai/gpt-6.2-sol', category: 'text', tools: true, context_length: 1050000, aliases: ['gpt-6.2-sol'], health: { status: 'healthy' } },
				{ id: 'community/someone/agent', category: 'text', community: true, tools: true },
				{ id: 'black-forest-labs/flux.1-schnell', category: 'image' },
				{ id: 'paid/model', category: 'text', paid_only: true },
				{ id: 'flaky/model', category: 'text', health: { status: 'degraded' } },
				{ id: 'openai/gpt-audio-mini', category: 'text' },
			],
		});
		assert.deepStrictEqual({ entries, baseUrl: endpoint.baseUrl, keyless: endpoint.online?.keyless, anonymousBase: onlineEndpoint(pollinations, undefined).baseUrl }, {
			entries: [{ name: 'openai/gpt-6.2-sol', contextLength: 1050000, toolCalling: true, sizeB: undefined }],
			baseUrl: 'https://gen.pollinations.ai',
			keyless: false,
			anonymousBase: 'https://text.pollinations.ai',
		});
	});

	test('paid providers: OpenAI keeps chat models, endpoints are paid and use the right API', () => {
		const openai = spec('openai').parseCatalog({
			data: ['gpt-5', 'gpt-5-2025-08-07', 'gpt-4.1-mini', 'gpt-4-0613', 'gpt-4o-audio-preview', 'gpt-4o-realtime-preview', 'gpt-4o-mini-tts', 'gpt-4o-transcribe', 'gpt-image-1',
				'text-embedding-3-large', 'omni-moderation-latest', 'gpt-4o-search-preview', 'gpt-3.5-turbo-instruct', 'o3', 'o4-mini', 'o1-pro', 'chatgpt-4o-latest', 'gpt-5-codex', 'dall-e-3', 'whisper-1', 'gpt-4o-2024-05-13']
				.map(id => ({ id, object: 'model' })),
		});
		const anthropic = onlineEndpoint(spec('anthropic'), 'sk-ant');
		const openaiEndpoint = onlineEndpoint(spec('openai'), 'sk');
		assert.deepStrictEqual({
			openai: openai.map(e => e.name),
			anthropic: [anthropic.kind, anthropic.baseUrl, anthropic.online],
			openaiEndpoint: [openaiEndpoint.kind, openaiEndpoint.baseUrl, openaiEndpoint.online],
			headers: [authHeaders(spec('anthropic'), 'a'), authHeaders(spec('openai'), 'o')],
			keyed: ONLINE_PROVIDERS.filter(p => p.paid).map(p => [p.id, p.keyless]),
		}, {
			openai: ['chatgpt-4o-latest', 'gpt-4-0613', 'gpt-4.1-mini', 'gpt-4o-2024-05-13', 'gpt-5', 'o3', 'o4-mini'],
			anthropic: ['anthropic', 'https://api.anthropic.com', { providerId: 'anthropic', minIntervalMs: 0, keyless: false, paid: true }],
			openaiEndpoint: ['openai-compatible', 'https://api.openai.com', { providerId: 'openai', minIntervalMs: 0, keyless: false, paid: true }],
			headers: [{ 'x-api-key': 'a', 'anthropic-version': '2023-06-01' }, { 'Authorization': 'Bearer o' }],
			keyed: [['anthropic', false], ['openai', false]],
		});
	});

	test('model size is read from runtime metadata or the model name', () => {
		const sizes = ['gpt-oss-120b', 'Qwen3.5-397B-A17B', 'gemma-4-26b-a4b', 'Qwen3.8-27B', 'Meta-Llama-3_3-70B-Instruct', 'gemini-2.5-flash', 'openai-fast', 'openai/gpt-6.2-sol', 'openai/gpt-5.4-nano', 'deepseek/deepseek-v4.1-flash']
			.map(name => estimateBillions({ id: name, name, endpoint: local }));
		assert.deepStrictEqual([...sizes, estimateBillions(localModel('qwen2.5-coder:14b', '14.8B'))], [120, 397, 26, 27, 70, 100, undefined, 300, 20, 100, 14.8]);
	});

	test('routing: big keyed online models first; slow keyless tiers below local for tool tasks; cooldown last', () => {
		const qwen14 = localModel('qwen2.5-coder:14b', '14.8B');
		const ovh = onlineModels('ovhcloud', ['Qwen3.5-397B-A17B']);
		const openrouter = onlineModels('openrouter', ['google/gemma-4-31b-it:free', 'no-tools-120b:free'], undefined);
		const noTools = { ...openrouter[1], toolCalling: false };
		const pollinations = onlineModels('pollinations', ['openai-fast'], true);
		const all = [qwen14, ovh[0], openrouter[0], noTools, pollinations[0]];
		const agent = rankModelsForTask(all, { needsTools: true, manySteps: true }).map(m => m.name);
		const ask = rankModelsForTask(all, { needsTools: false, manySteps: false }).map(m => m.name);
		const askWithReadTools = rankModelsForTask(all, { needsTools: true, manySteps: false }).map(m => m.name);
		const cooled = rankModelsForTask(all, { needsTools: false, manySteps: false }, new Map([[ovh[0].id, Date.now() + 60_000]])).map(m => m.name);
		assert.deepStrictEqual({ agent, ask: ask.slice(0, 2), askWithReadTools: askWithReadTools[0], cooledLast: cooled[cooled.length - 1] }, {
			agent: ['google/gemma-4-31b-it:free', 'openai-fast', 'qwen2.5-coder:14b', 'Qwen3.5-397B-A17B'],
			// A single answer can wait for a slow free tier, so size wins.
			ask: ['Qwen3.5-397B-A17B', 'no-tools-120b:free'],
			askWithReadTools: 'Qwen3.5-397B-A17B',
			cooledLast: 'Qwen3.5-397B-A17B',
		});
	});

	test('image generation waits for the free limit and retries when the service asks', async () => {
		const answers = [
			new Response('{"error":{"message":"Free limit reached. Retry after 2s"}}', { status: 402 }),
			new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'content-type': 'image/jpeg' } }),
		];
		const urls: string[] = [];
		const fetchFn: FetchLike = async url => { urls.push(url); return answers.shift()!; };
		const waits: number[] = [];
		const generator = new FreeImageGenerator(fetchFn, async ms => { waits.push(ms); });
		const image = await generator.generate('a blue app icon', 300, 2000);
		const keyedUrls: string[] = [];
		const keyed = new FreeImageGenerator(async (url, init) => { keyedUrls.push(`${url} ${JSON.stringify(init?.headers)}`); return new Response(new Uint8Array([9]), { headers: { 'content-type': 'image/png' } }); }, async () => { });
		const keyedImage = await keyed.generate('icon', 512, 512, { apiKey: 'k', model: 'black-forest-labs/flux.1-schnell' });
		assert.deepStrictEqual(
			{
				bytes: [...image.bytes], extension: image.extension, size: /width=304&height=1024/.test(urls[0]), retried: urls.length, waitedAboutTwoSeconds: waits.length === 1 && waits[0] > 1000 && waits[0] <= 2000,
				keyed: { extension: keyedImage.extension, endpoint: /^https:\/\/gen\.pollinations\.ai\/image\/icon\?model=black-forest-labs%2Fflux\.1-schnell&/.test(keyedUrls[0]), auth: keyedUrls[0].includes('"Authorization":"Bearer k"') },
			},
			{ bytes: [1, 2, 3], extension: 'jpg', size: true, retried: 2, waitedAboutTwoSeconds: true, keyed: { extension: 'png', endpoint: true, auth: true } });
	});
});
