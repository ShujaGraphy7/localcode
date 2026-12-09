/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import type { BetaMessageStreamParams, BetaRawMessageStreamEvent } from '@anthropic-ai/sdk/resources/beta/messages/messages';
import { ChatChunk, ChatMessage, LocalEndpoint, LocalModel } from '../models/localModels';
import { LruMap, anthropicModelFeatures, callsAfterLastFallback, chooseEffort, parseToolInput, toAnthropicConversation, toReplayBlocks } from '../models/anthropicMessages';
import { AnthropicClientLike, AnthropicProvider, outputBudget } from '../models/providers/anthropic';

const endpoint: LocalEndpoint = { id: 'anthropic@https://api.anthropic.com', kind: 'anthropic', label: 'Anthropic', baseUrl: 'https://api.anthropic.com', apiKey: 'key', online: { providerId: 'anthropic', minIntervalMs: 0, keyless: false, paid: true } };
const model: LocalModel = { id: `${endpoint.id}/claude-opus-5-5`, name: 'claude-opus-5-5', endpoint };
const tool = (name: string) => ({ name, description: name, parameters: { type: 'object' } });

/** A fake SDK client that streams the given events and records each request's params. */
function fakeClient(events: BetaRawMessageStreamEvent[], content: unknown[], sent: BetaMessageStreamParams[]): AnthropicClientLike {
	return {
		beta: {
			messages: {
				stream(params) {
					sent.push(JSON.parse(JSON.stringify(params)));
					return {
						async *[Symbol.asyncIterator]() {
							yield* events;
						},
						finalMessage: async () => ({ content }),
					};
				}
			}
		},
		models: {
			async *list() { }
		},
	};
}

async function collect(chunks: AsyncIterable<ChatChunk>): Promise<ChatChunk[]> {
	const out: ChatChunk[] = [];
	for await (const c of chunks) {
		out.push(c);
	}
	return out;
}

/** Stream events for one response: thinking, text, then the given tool_use blocks with raw JSON input. */
function toolResponse(tools: { id: string; name: string; json: string }[]): BetaRawMessageStreamEvent[] {
	const events = [
		{ type: 'message_start', message: { usage: { input_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 5 } } },
		{ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } },
		{ type: 'content_block_stop', index: 0 },
		{ type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } },
		{ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Editing.' } },
		{ type: 'content_block_stop', index: 1 },
		...tools.flatMap((t, i) => [
			{ type: 'content_block_start', index: 2 + i, content_block: { type: 'tool_use', id: t.id, name: t.name, input: {} } },
			{ type: 'content_block_delta', index: 2 + i, delta: { type: 'input_json_delta', partial_json: t.json } },
			{ type: 'content_block_stop', index: 2 + i },
		]),
		{ type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 7 } },
		{ type: 'message_stop' },
	];
	return events as unknown as BetaRawMessageStreamEvent[];
}

suite('LocalCode - Anthropic provider', () => {

	test('messages map to system, user, assistant tool_use and one grouped tool_result message', () => {
		const messages: ChatMessage[] = [
			{ role: 'system', content: 'Be brief.' },
			{ role: 'user', content: 'Fix the bug' },
			{ role: 'assistant', content: 'Reading both files.', toolCalls: [{ id: 't1', name: 'read', arguments: '{"path":"a.ts"}' }, { id: 't2', name: 'read', arguments: '{"path":"b.ts"}' }] },
			{ role: 'tool', content: 'A', toolCallId: 't1' },
			{ role: 'tool', content: 'B', toolCallId: 't2' },
			{ role: 'user', content: 'Thanks' },
		];
		assert.deepStrictEqual(toAnthropicConversation(messages), {
			system: 'Be brief.',
			messages: [
				{ role: 'user', content: [{ type: 'text', text: 'Fix the bug' }] },
				{
					role: 'assistant', content: [
						{ type: 'text', text: 'Reading both files.' },
						{ type: 'tool_use', id: 't1', name: 'read', input: { path: 'a.ts' } },
						{ type: 'tool_use', id: 't2', name: 'read', input: { path: 'b.ts' } },
					]
				},
				{
					role: 'user', content: [
						{ type: 'tool_result', tool_use_id: 't1', content: 'A' },
						{ type: 'tool_result', tool_use_id: 't2', content: 'B' },
						{ type: 'text', text: 'Thanks' },
					]
				},
			],
		});
	});

	test('the conversation always starts with a user message', () => {
		assert.deepStrictEqual(toAnthropicConversation([{ role: 'system', content: 'S' }, { role: 'assistant', content: 'Hi there' }, { role: 'user', content: 'Hello' }]).messages, [
			{ role: 'user', content: [{ type: 'text', text: 'Continue.' }] },
			{ role: 'assistant', content: [{ type: 'text', text: 'Hi there' }] },
			{ role: 'user', content: [{ type: 'text', text: 'Hello' }] },
		]);
	});

	test('stored original blocks replace a reconstructed assistant message', () => {
		const stored = [{ type: 'thinking' as const, thinking: '', signature: 'sig' }, { type: 'tool_use' as const, id: 't1', name: 'read', input: { path: 'a.ts' } }];
		const replay = new LruMap<string, typeof stored>(2);
		replay.set('t1', stored);
		const messages: ChatMessage[] = [
			{ role: 'user', content: 'Go' },
			{ role: 'assistant', content: '', toolCalls: [{ id: 't1', name: 'read', arguments: '{"path":"a.ts"}' }] },
			{ role: 'tool', content: 'A', toolCallId: 't1' },
		];
		assert.deepStrictEqual(toAnthropicConversation(messages, id => replay.get(id)).messages[1], { role: 'assistant', content: stored });
	});

	test('replayed blocks keep only the tool_use blocks the assistant message reports', () => {
		const stored = [
			{ type: 'text' as const, text: 'Reading.' },
			{ type: 'tool_use' as const, id: 't1', name: 'read', input: { path: 'a.ts' } },
			{ type: 'tool_use' as const, id: 't2', name: 'read', input: { path: 'b.ts' } },
		];
		const messages: ChatMessage[] = [
			{ role: 'user', content: 'Go' },
			{ role: 'assistant', content: '', toolCalls: [{ id: 't1', name: 'read', arguments: '{"path":"a.ts"}' }] },
			{ role: 'tool', content: 'A', toolCallId: 't1' },
		];
		assert.deepStrictEqual(toAnthropicConversation(messages, () => stored).messages[1], { role: 'assistant', content: stored.slice(0, 2) });
	});

	test('only tool calls after the last fallback block are reported', () => {
		const call = (id: string) => ({ id, name: 'read', arguments: '{}' });
		assert.deepStrictEqual({
			none: callsAfterLastFallback([{ index: 0, call: call('a') }, { index: 1, call: call('b') }], []).map(c => c.id),
			split: callsAfterLastFallback([{ index: 0, call: call('a') }, { index: 2, call: call('b') }, { index: 4, call: call('c') }], [1, 3]).map(c => c.id),
		}, { none: ['a', 'b'], split: ['c'] });
	});

	test('output budget prefers the request, then the model limit, within the caps', () => {
		assert.deepStrictEqual(
			[outputBudget(undefined, undefined), outputBudget(undefined, 64_000), outputBudget(1_000, 64_000), outputBudget(100_000, 64_000), outputBudget(undefined, 500_000)],
			[32_000, 64_000, 1_000, 64_000, 128_000]);
	});

	test('effort is high with edit or terminal tools, medium otherwise; features follow the model', () => {
		assert.deepStrictEqual({
			effort: [chooseEffort(undefined), chooseEffort([tool('localcode_readFile')]), chooseEffort([tool('localcode_editFile')]), chooseEffort([tool('localcode_createFile')]), chooseEffort([tool('run_in_terminal')])],
			opus55: anthropicModelFeatures('claude-opus-5-5'),
			haiku55: anthropicModelFeatures('claude-haiku-5-5'),
			opus48: anthropicModelFeatures('claude-opus-4-8'),
			old: anthropicModelFeatures('claude-3-5-haiku-20241022'),
		}, {
			effort: ['medium', 'medium', 'high', 'high', 'high'],
			opus55: { effort: true, blockBinding: true, fallbacks: true },
			haiku55: { effort: true, blockBinding: true, fallbacks: false },
			opus48: { effort: true, blockBinding: false, fallbacks: false },
			old: { effort: false, blockBinding: false, fallbacks: false },
		});
	});

	test('tool input is parsed strictly', () => {
		assert.deepStrictEqual(
			[parseToolInput('{"path":"a.ts"}'), parseToolInput(''), parseToolInput('{"path":"a.ts'), parseToolInput('[1]'), parseToolInput('null')],
			[{ path: 'a.ts' }, {}, undefined, undefined, undefined]);
	});

	test('replay blocks drop unreported tool calls and thinking before a fallback boundary', () => {
		const content = [
			{ type: 'thinking', thinking: '', signature: 'old' },
			{ type: 'fallback', from: { model: 'claude-opus-5-5' }, to: { model: 'claude-opus-5' } },
			{ type: 'thinking', thinking: '', signature: 'new' },
			{ type: 'tool_use', id: 'ok', name: 'read', input: { path: 'a' } },
			{ type: 'tool_use', id: 'bad', name: 'read', input: {} },
		];
		assert.deepStrictEqual(toReplayBlocks(content, new Set(['ok']), new Map([['ok', { path: 'a' }]])), [
			{ type: 'fallback', from: { model: 'claude-opus-5-5' }, to: { model: 'claude-opus-5' } },
			{ type: 'thinking', thinking: '', signature: 'new' },
			{ type: 'tool_use', id: 'ok', name: 'read', input: { path: 'a' } },
		]);
	});

	test('chat skips a tool call with invalid JSON, sends the expected params, and replays the response next turn', async () => {
		const content = [
			{ type: 'thinking', thinking: '', signature: 'sig' },
			{ type: 'text', text: 'Editing.', citations: null },
			{ type: 'tool_use', id: 'good', name: 'localcode_editFile', input: { path: 'a.ts' } },
			{ type: 'tool_use', id: 'broken', name: 'localcode_editFile', input: {} },
		];
		const sent: BetaMessageStreamParams[] = [];
		const provider = new AnthropicProvider(() => fakeClient(toolResponse([{ id: 'good', name: 'localcode_editFile', json: '{"path":"a.ts"}' }, { id: 'broken', name: 'localcode_editFile', json: '{"path":"a.ts' }]), content, sent));
		const tools = [tool('localcode_editFile')];
		const first: ChatMessage[] = [{ role: 'system', content: 'S' }, { role: 'user', content: 'Edit a.ts' }];
		const chunks = await collect(provider.chat({ model, messages: first, tools }));
		await collect(provider.chat({ model, tools, messages: [...first, { role: 'assistant', content: 'Editing.', toolCalls: [{ id: 'good', name: 'localcode_editFile', arguments: '{"path":"a.ts"}' }] }, { role: 'tool', content: 'done', toolCallId: 'good' }] }));
		const bytesSent = Buffer.byteLength(JSON.stringify(sent[0]));

		assert.deepStrictEqual({ chunks, firstParams: sent[0], replayed: sent[1].messages[1] }, {
			chunks: [
				{ type: 'text', text: 'Editing.' },
				{ type: 'toolCall', call: { id: 'good', name: 'localcode_editFile', arguments: '{"path":"a.ts"}' } },
				{ type: 'done', reason: 'tool_use', usage: { promptTokens: 15, completionTokens: 7, bytesSent, bytesReceived: 36 } },
			],
			firstParams: {
				model: 'claude-opus-5-5',
				max_tokens: 32000,
				messages: [{ role: 'user', content: [{ type: 'text', text: 'Edit a.ts' }] }],
				system: 'S',
				tools: [{ name: 'localcode_editFile', description: 'localcode_editFile', input_schema: { type: 'object' }, eager_input_streaming: true }],
				tool_choice: { type: 'auto' },
				output_config: { effort: 'high' },
				thinking: { type: 'adaptive', block_binding: { prefix_mismatch_behavior: 'drop_block' } },
				fallbacks: 'default',
				betas: ['thinking-binding-controls-2026-08-01', 'server-side-fallback-2026-07-01'],
			},
			replayed: {
				role: 'assistant', content: [
					{ type: 'thinking', thinking: '', signature: 'sig' },
					{ type: 'text', text: 'Editing.' },
					{ type: 'tool_use', id: 'good', name: 'localcode_editFile', input: { path: 'a.ts' } },
				]
			},
		});
	});

	test('a refusal reports its category and no tool calls', async () => {
		const events = [
			{ type: 'message_start', message: { usage: { input_tokens: 3 } } },
			{ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 't', name: 'run_in_terminal', input: {} } },
			{ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{}' } },
			{ type: 'content_block_stop', index: 0 },
			{ type: 'message_delta', delta: { stop_reason: 'refusal', stop_sequence: null, stop_details: { type: 'refusal', category: 'cyber', explanation: null } }, usage: { output_tokens: 1 } },
		] as unknown as BetaRawMessageStreamEvent[];
		const provider = new AnthropicProvider(() => fakeClient(events, [], []));
		const chunks = await collect(provider.chat({ model, messages: [{ role: 'user', content: 'x' }] }));
		assert.deepStrictEqual(chunks.map(c => c.type === 'done' ? c.reason : c.type === 'text' ? c.text : c.type), ['\n\nClaude declined this request (cyber).', 'refusal']);
	});
});
