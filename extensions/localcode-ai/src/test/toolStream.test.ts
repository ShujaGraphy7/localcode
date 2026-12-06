/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ToolAwareTextStream } from '../models/toolStream';
import { ToolDefinition } from '../models/localModels';

const tools: ToolDefinition[] = [{ name: 'localcode_listDir', description: '', parameters: {} }];

function run(chunks: string[], t = tools) {
	const s = new ToolAwareTextStream(t);
	const shown = chunks.map(c => s.push(c)).join('');
	const end = s.finish();
	return { shown, rest: end.text, calls: end.calls.map(c => c.name) };
}

suite('LocalCode - tool-aware text stream', () => {

	test('plain prose streams immediately', () => {
		const r = run(['Hello', ' there, ', 'here is the answer.']);
		assert.strictEqual(r.shown, 'Hello there, here is the answer.');
		assert.deepStrictEqual(r.calls, []);
	});

	test('bare JSON tool call is held back and never shown', () => {
		const r = run(['{"name": "localc', 'ode_listDir", "arguments": {"path": "."}}']);
		assert.strictEqual(r.shown, '');
		assert.strictEqual(r.rest, '');
		assert.deepStrictEqual(r.calls, ['localcode_listDir']);
	});

	test('a normal code fence still streams', () => {
		const r = run(['```ts\n', 'const x = 1;\n', '```\nDone.']);
		assert.strictEqual(r.shown + r.rest, '```ts\nconst x = 1;\n```\nDone.');
		assert.ok(r.shown.length > 0);
	});

	test('a tool call in a plain fence after prose is extracted and never shown', () => {
		const r = run(['Let me fix that.\n', '```\n{"name": "localcode_listDir",', ' "arguments": {"path": "."}}\n', '```It worked.']);
		assert.deepStrictEqual({ text: r.shown + r.rest, calls: r.calls }, { text: 'Let me fix that.\nIt worked.', calls: ['localcode_listDir'] });
	});

	test('a code block after prose is shown once it closes', () => {
		const r = run(['Here:\n', '```js\nconst o = {', ' a: 1 };\n', '```\nDone.']);
		assert.deepStrictEqual({ text: r.shown + r.rest, calls: r.calls }, { text: 'Here:\n```js\nconst o = { a: 1 };\n```\nDone.', calls: [] });
	});

	test('json fence with a tool call is buffered and extracted', () => {
		const r = run(['```json\n{"name": "localcode_listDir", ', '"arguments": {"path": "src"}}\n```']);
		assert.strictEqual(r.shown, '');
		assert.deepStrictEqual(r.calls, ['localcode_listDir']);
	});

	test('buffered JSON that is not a tool call is returned as text', () => {
		const r = run(['{"version": "1.0"}']);
		assert.strictEqual(r.shown, '');
		assert.strictEqual(r.rest, '{"version": "1.0"}');
		assert.deepStrictEqual(r.calls, []);
	});

	test('without tools, everything streams', () => {
		const r = run(['{"name": "localcode_listDir", "arguments": {}}'], []);
		assert.strictEqual(r.shown, '{"name": "localcode_listDir", "arguments": {}}');
		assert.deepStrictEqual(r.calls, []);
	});
});
