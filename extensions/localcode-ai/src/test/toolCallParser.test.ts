/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { parseToolCallsFromText } from '../models/toolCallParser';
import { ToolDefinition } from '../models/localModels';

const tools: ToolDefinition[] = [
	{ name: 'list_dir', description: 'List files', parameters: { type: 'object' } },
	{ name: 'edit_file', description: 'Edit a file', parameters: { type: 'object' } },
];

suite('LocalCode - text tool call parsing', () => {

	test('bare JSON exactly as qwen2.5-coder emits it via Ollama', () => {
		const r = parseToolCallsFromText('{"name": "list_dir", "arguments": {"path": "."}}', tools);
		assert.deepStrictEqual(r.calls, [{ id: 'text_call_0', name: 'list_dir', arguments: '{"path":"."}' }]);
		assert.strictEqual(r.prose, '');
	});

	test('unescaped newlines and tabs inside argument strings', () => {
		const r = parseToolCallsFromText('{"name": "edit_file", "arguments": {"old_string": "f() {\n\n}", "new_string": "f() {\n\treturn 1;\n}"}}', tools);
		assert.deepStrictEqual(r.calls, [{ id: 'text_call_0', name: 'edit_file', arguments: JSON.stringify({ old_string: 'f() {\n\n}', new_string: 'f() {\n\treturn 1;\n}' }) }]);
	});

	test('fenced JSON with surrounding prose; fence removed from prose', () => {
		const r = parseToolCallsFromText('Let me look.\n```json\n{"tool": "list_dir", "args": {"path": "src"}}\n```\nThen I will edit.', tools);
		assert.strictEqual(r.calls[0].name, 'list_dir');
		assert.strictEqual(r.calls[0].arguments, '{"path":"src"}');
		assert.strictEqual(r.prose, 'Let me look.\n\nThen I will edit.');
	});

	test('<tool_call> tags, braces inside strings, and string arguments', () => {
		const text = '<tool_call>\n{"name": "edit_file", "arguments": "{\\"path\\": \\"a.ts\\", \\"new\\": \\"if (x) { y(); }\\"}"}\n</tool_call>';
		const r = parseToolCallsFromText(text, tools);
		assert.strictEqual(r.calls.length, 1);
		assert.deepStrictEqual(JSON.parse(r.calls[0].arguments), { path: 'a.ts', new: 'if (x) { y(); }' });
		assert.strictEqual(r.prose, '');
	});

	test('ignores unknown tool names and ordinary code JSON', () => {
		const r = parseToolCallsFromText('Here is config: {"name": "my-app", "version": "1.0.0"} and {"name":"rm_rf","arguments":{}}', tools);
		assert.deepStrictEqual(r.calls, []);
		assert.ok(r.prose.includes('my-app'));
	});

	test('OpenAI-style nested function object', () => {
		const r = parseToolCallsFromText('{"function": {"name": "list_dir", "arguments": {"path": "/"}}}', tools);
		assert.strictEqual(r.calls[0].name, 'list_dir');
	});
});
