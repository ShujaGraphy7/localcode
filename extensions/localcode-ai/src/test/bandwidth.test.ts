/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ChatMessage } from '../models/localModels';
import { addDailyUsage, compactMessages, dayKey, isOverDailyLimit, rollDaily } from '../models/bandwidth';

const text = (label: string, size: number) => `${label} ${'x'.repeat(size)}`;
const summary = (messages: readonly ChatMessage[]) => messages.map(m => `${m.role}:${m.content.split(' ')[0]}${m.toolCalls ? `[${m.toolCalls.map(c => c.id).join(',')}]` : ''}${m.toolCallId ? `(${m.toolCallId})` : ''}`);

suite('LocalCode - low-bandwidth mode', () => {

	test('small conversations are sent unchanged', () => {
		const messages: ChatMessage[] = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'hi' }];
		assert.deepStrictEqual(compactMessages(messages, 100), messages);
	});

	test('oldest turns go first; system messages and the last user message stay', () => {
		const messages: ChatMessage[] = [
			{ role: 'system', content: text('sys', 100) },
			{ role: 'user', content: text('q1', 400) },
			{ role: 'assistant', content: text('a1', 400) },
			{ role: 'user', content: text('q2', 400) },
			{ role: 'assistant', content: text('a2', 400) },
			{ role: 'user', content: text('q3', 400) },
		];
		assert.deepStrictEqual(summary(compactMessages(messages, 1800)), ['system:sys', 'user:q2', 'assistant:a2', 'user:q3']);
	});

	test('tool calls and their results are dropped together, never one without the other', () => {
		const messages: ChatMessage[] = [
			{ role: 'system', content: 'sys' },
			{ role: 'assistant', content: '', toolCalls: [{ id: 'orphan', name: 'read_file', arguments: '{}' }] },
			{ role: 'user', content: text('q1', 300) },
			{ role: 'assistant', content: 'a1', toolCalls: [{ id: 'c1', name: 'read_file', arguments: '{}' }, { id: 'c2', name: 'list_dir', arguments: '{}' }] },
			{ role: 'tool', content: text('r1', 300), toolCallId: 'c1' },
			{ role: 'tool', content: text('r2', 300), toolCallId: 'c2' },
			{ role: 'tool', content: 'stray', toolCallId: 'nobody' },
			{ role: 'user', content: text('q2', 300) },
			{ role: 'assistant', content: '', toolCalls: [{ id: 'c3', name: 'read_file', arguments: '{}' }] },
			{ role: 'tool', content: text('r3', 300), toolCallId: 'c3' },
		];
		assert.deepStrictEqual([summary(compactMessages(messages, 1560)), summary(compactMessages(messages, 900))], [
			['system:sys', 'user:q1', 'assistant:a1[c1,c2]', 'tool:r1(c1)', 'tool:r2(c2)', 'user:q2', 'assistant:[c3]', 'tool:r3(c3)'],
			['system:sys', 'user:q2', 'assistant:[c3]', 'tool:r3(c3)'],
		]);
	});

	test('long tool results and code blocks keep their first and last lines', () => {
		const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join('\n');
		const messages: ChatMessage[] = [
			{ role: 'system', content: lines(100) },
			{ role: 'user', content: `look:\n\`\`\`ts\n${lines(100)}\n\`\`\`\nthanks` },
			{ role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'read_file', arguments: '{}' }] },
			{ role: 'tool', content: lines(100), toolCallId: 'c1' },
		];
		const out = compactMessages(messages, 1600);
		const user = out[1].content.split('\n');
		const tool = out[3].content.split('\n');
		assert.deepStrictEqual({
			system: out[0].content === messages[0].content,
			user: [user.length, user[0], user[2], user[22], user[23], user.at(-1)],
			tool: [tool.length, tool[0], tool[20], tool.at(-1)],
		}, {
			system: true,
			user: [45, 'look:', 'line 1', '[… 60 lines trimmed …]', 'line 81', 'thanks'],
			tool: [41, 'line 1', '[… 60 lines trimmed …]', 'line 100'],
		});
	});

	test('daily usage rolls over at local midnight and checks the limit', () => {
		const evening = new Date(2026, 11, 6, 23, 59);
		const morning = new Date(2026, 11, 7, 0, 1);
		const yesterday = addDailyUsage(addDailyUsage(undefined, evening, 15_000_000, 3_000_000), evening, 1_000_000, 1_000_000);
		assert.deepStrictEqual({
			key: dayKey(new Date(2026, 0, 5, 8)),
			yesterday,
			overLimit: [isOverDailyLimit(yesterday, 20, evening), isOverDailyLimit(yesterday, 0, evening), isOverDailyLimit(yesterday, 20, morning)],
			today: rollDaily(yesterday, morning),
			next: addDailyUsage(yesterday, morning, 10, 20),
		}, {
			key: '2026-01-05',
			yesterday: { date: '2026-12-06', bytesSent: 16_000_000, bytesReceived: 4_000_000, requests: 2 },
			overLimit: [true, false, false],
			today: { date: '2026-12-07', bytesSent: 0, bytesReceived: 0, requests: 0 },
			next: { date: '2026-12-07', bytesSent: 10, bytesReceived: 20, requests: 1 },
		});
	});
});
