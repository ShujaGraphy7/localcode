/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ChatChunk, FetchLike, LocalEndpoint, LocalModel, ModelProcessError, ToolsUnsupportedError, looksLikeModelProcessFailure } from '../models/localModels';
import { OllamaProvider } from '../models/providers/ollama';
import { OpenAICompatibleProvider } from '../models/providers/openaiCompatible';
import { ModelRegistry, isTooSmallForChat, pickDefaultAutocompleteModel, pickDefaultChatModel } from '../models/modelDiscovery';
import { cleanFimCompletion, fimTemplateFor, parseParamBillions } from '../models/fim';

type Route = (body: unknown) => Response;

function fakeFetch(routes: Record<string, Route>): FetchLike & { calls: { url: string; body: unknown }[] } {
	const calls: { url: string; body: unknown }[] = [];
	const fn = (async (url: string, init?: RequestInit) => {
		const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
		calls.push({ url, body });
		const route = routes[url];
		if (!route) {
			throw new TypeError('fetch failed'); // simulates connection refused
		}
		return route(body);
	}) as FetchLike & { calls: { url: string; body: unknown }[] };
	fn.calls = calls;
	return fn;
}

function streamOf(...parts: string[]): ReadableStream<Uint8Array> {
	const enc = new TextEncoder();
	return new ReadableStream({
		start(controller) {
			parts.forEach(p => controller.enqueue(enc.encode(p)));
			controller.close();
		},
	});
}

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'Content-Type': 'application/json' } });

async function collect(it: AsyncIterable<ChatChunk>): Promise<ChatChunk[]> {
	const out: ChatChunk[] = [];
	for await (const c of it) {
		out.push(c);
	}
	return out;
}

const ollamaEp: LocalEndpoint = { id: 'ollama@http://h:11434', kind: 'ollama', label: 'Ollama', baseUrl: 'http://h:11434' };
const lmEp: LocalEndpoint = { id: 'openai-compatible@http://h:1234', kind: 'openai-compatible', label: 'LM Studio', baseUrl: 'http://h:1234' };
const model = (name: string, endpoint: LocalEndpoint, extra: Partial<LocalModel> = {}): LocalModel => ({ id: `${endpoint.id}/${name}`, name, endpoint, ...extra });

suite('LocalCode - local models', () => {

	test('ollama: lists models and drops embedding models', async () => {
		const p = new OllamaProvider(fakeFetch({
			'http://h:11434/api/tags': () => json({
				models: [
					{ name: 'qwen2.5-coder:7b', size: 1, details: { family: 'qwen2', parameter_size: '7.6B', quantization_level: 'Q4_K_M' } },
					{ name: 'nomic-embed-text:latest', details: { family: 'nomic-bert' } },
				]
			}),
		}));
		const models = await p.listModels(ollamaEp);
		assert.deepStrictEqual(models.map(m => [m.name, m.parameterSize, m.id]), [['qwen2.5-coder:7b', '7.6B', 'ollama@http://h:11434/qwen2.5-coder:7b']]);
	});

	test('unreachable endpoint yields no models instead of throwing', async () => {
		const reg = new ModelRegistry(fakeFetch({}));
		const r = await reg.discover([ollamaEp, lmEp]);
		assert.deepStrictEqual(r, { models: [], reachable: [] });
	});

	test('ollama: streams text across split chunks and tool calls', async () => {
		const p = new OllamaProvider(fakeFetch({
			'http://h:11434/api/chat': () => new Response(streamOf(
				'{"message":{"role":"assistant","content":"Hel"}}\n{"message":{"role":"assis',
				'tant","content":"lo"}}\n',
				'{"message":{"role":"assistant","content":"","tool_calls":[{"function":{"name":"read_file","arguments":{"path":"a.ts"}}}]}}\n',
				'{"done":true,"done_reason":"stop"}\n',
			)),
		}));
		const chunks = await collect(p.chat({ model: model('m', ollamaEp), messages: [{ role: 'user', content: 'hi' }] }));
		assert.deepStrictEqual(chunks, [
			{ type: 'text', text: 'Hel' },
			{ type: 'text', text: 'lo' },
			{ type: 'toolCall', call: { id: 'call_0', name: 'read_file', arguments: '{"path":"a.ts"}' } },
			{ type: 'done', reason: 'stop', usage: { bytesSent: 103, bytesReceived: 255 } },
		]);
	});

	test('ollama: tools rejected by model -> ToolsUnsupportedError', async () => {
		const p = new OllamaProvider(fakeFetch({
			'http://h:11434/api/chat': () => json({ error: 'registry.ollama.ai/library/deepseek-coder:latest does not support tools' }, 400),
		}));
		await assert.rejects(
			collect(p.chat({ model: model('deepseek-coder', ollamaEp), messages: [], tools: [{ name: 't', description: '', parameters: {} }] })),
			ToolsUnsupportedError,
		);
	});

	test('ollama: a crashed or out-of-memory model process -> ModelProcessError', async () => {
		const crash = 'an error was encountered while running the model: read tcp 127.0.0.1:59704->127.0.0.1:59665: wsarecv: An existing connection was forcibly closed by the remote host.';
		const p = new OllamaProvider(fakeFetch({ 'http://h:11434/api/chat': () => json({ error: crash }, 500) }));
		await assert.rejects(collect(p.chat({ model: model('qwen2.5-coder:1.5b', ollamaEp), messages: [] })), ModelProcessError);
		assert.deepStrictEqual([
			looksLikeModelProcessFailure(500, crash),
			looksLikeModelProcessFailure(500, 'model requires more system memory (9.1 GiB) than is available (6.2 GiB)'),
			looksLikeModelProcessFailure(500, 'llama runner process has terminated: exit status 2'),
			looksLikeModelProcessFailure(400, crash),
			looksLikeModelProcessFailure(500, 'template: :1: function "x" not defined'),
		], [true, true, true, false, false]);
	});

	test('ollama: FIM uses raw template for known coder models', async () => {
		const f = fakeFetch({ 'http://h:11434/api/generate': () => json({ response: 'return a + b<|endoftext|>junk' }) });
		const p = new OllamaProvider(f);
		const out = await p.complete({ model: model('qwen2.5-coder:1.5b', ollamaEp), prefix: 'def add(a, b):\n    ', suffix: '\n' });
		assert.strictEqual(out, 'return a + b');
		const body = f.calls[0].body as { prompt: string; raw: boolean };
		assert.strictEqual(body.raw, true);
		assert.strictEqual(body.prompt, '<|fim_prefix|>def add(a, b):\n    <|fim_suffix|>\n<|fim_middle|>');
	});

	test('ollama: FIM with a deadline streams and keeps only complete lines once out of time', async () => {
		const ndjson = [{ response: 'return a - b;\n' }, { response: '}\nfunction mul' }, { response: 'tiply(a, b) {' }, { response: '', done: true }]
			.map(o => JSON.stringify(o)).join('\n');
		const f = fakeFetch({ 'http://h:11434/api/generate': () => new Response(ndjson) });
		const p = new OllamaProvider(f);
		const out = await p.complete({ model: model('qwen2.5-coder:1.5b', ollamaEp), prefix: 'function sub(a, b) {\n\t', suffix: '', deadline: Date.now() - 1 });
		assert.deepStrictEqual({ out, stream: (f.calls[0].body as { stream: boolean }).stream }, { out: 'return a - b;', stream: true });
	});

	test('openai-compatible: SSE text + fragmented tool call arguments', async () => {
		const sse = (o: unknown) => `data: ${JSON.stringify(o)}\n\n`;
		const p = new OpenAICompatibleProvider(fakeFetch({
			'http://h:1234/v1/chat/completions': () => new Response(streamOf(
				sse({ choices: [{ delta: { content: 'Ok' } }] }),
				sse({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'list_dir', arguments: '{"pa' } }] } }] }),
				sse({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'th":"."}' } }] }, finish_reason: 'tool_calls' }] }),
				'data: [DONE]\n\n',
			)),
		}));
		const chunks = await collect(p.chat({ model: model('m', lmEp), messages: [{ role: 'user', content: 'x' }] }));
		assert.deepStrictEqual(chunks, [
			{ type: 'text', text: 'Ok' },
			{ type: 'toolCall', call: { id: 'c1', name: 'list_dir', arguments: '{"path":"."}' } },
			{ type: 'done', reason: 'tool_calls', usage: { bytesSent: 70, bytesReceived: 311 } },
		]);
	});

	test('resolveEndpoints: dedupes, normalizes /v1 and trailing slash, rejects bad urls', () => {
		const eps = ModelRegistry.resolveEndpoints([
			{ kind: 'openai-compatible', baseUrl: 'http://127.0.0.1:1234/v1/', label: 'Mine' },
			{ kind: 'openai-compatible', baseUrl: 'not a url' },
		], true);
		const lm = eps.filter(e => e.baseUrl === 'http://127.0.0.1:1234');
		assert.strictEqual(lm.length, 1);
		assert.strictEqual(lm[0].label, 'Mine');
		assert.ok(!eps.some(e => e.baseUrl === 'not a url'));
	});

	test('default model picks: chat prefers capable model, autocomplete prefers small FIM model', () => {
		const models = [
			model('deepseek-coder:latest', ollamaEp, { parameterSize: '1B', family: 'llama' }),
			model('tiny:latest', ollamaEp, { parameterSize: '163.04M', family: 'gpt2' }),
			model('qwen2.5-coder:14b', ollamaEp, { parameterSize: '14.8B', family: 'qwen2' }),
		];
		assert.strictEqual(pickDefaultChatModel(models)?.name, 'qwen2.5-coder:14b');
		assert.strictEqual(pickDefaultAutocompleteModel(models)?.name, 'deepseek-coder:latest');
	});

	test('chat picker hides models under 0.5B parameters, keeps unknown sizes', () => {
		const models = [
			model('deepseek-coder:latest', ollamaEp, { parameterSize: '1B' }),
			model('tiny:latest', ollamaEp, { parameterSize: '163.04M' }),
			model('qwen2.5-coder:0.5b', ollamaEp, {}),
			model('mystery', ollamaEp, {}),
		];
		assert.deepStrictEqual(models.filter(m => !isTooSmallForChat(m)).map(m => m.name), ['deepseek-coder:latest', 'qwen2.5-coder:0.5b', 'mystery']);
	});

	test('fim helpers', () => {
		assert.strictEqual(fimTemplateFor('llama3.1:8b'), undefined);
		assert.strictEqual(fimTemplateFor('deepseek-coder:6.7b')?.id, 'deepseek');
		assert.strictEqual(parseParamBillions('163.04M', 'x'), 0.16304);
		assert.strictEqual(parseParamBillions(undefined, 'qwen2.5-coder:1.5b'), 1.5);
		// stops when the model starts repeating the existing suffix
		assert.strictEqual(cleanFimCompletion('x = 1\nreturn total\n', '\nreturn total\n', []), 'x = 1');
	});
});
