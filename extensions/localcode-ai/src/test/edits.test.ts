/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { extractCode, findEditRange } from '../models/edits';

function apply(content: string, oldText: string, newText: string): string {
	const r = findEditRange(content, oldText, newText);
	if (!r.ok) {
		throw new Error(r.error);
	}
	return content.slice(0, r.start) + r.newText + content.slice(r.end);
}

suite('LocalCode - search/replace edits', () => {

	test('exact match', () => {
		assert.strictEqual(apply('a\nb\nc\n', 'b', 'B'), 'a\nB\nc\n');
	});

	test('ambiguous match is rejected', () => {
		const r = findEditRange('x\nx\n', 'x', 'y');
		assert.ok(!r.ok && r.error.includes('more than one'));
	});

	test('wrong indentation from the model is tolerated and re-indented', () => {
		const file = 'class A {\n\tfoo() {\n\t\treturn 1;\n\t}\n}\n';
		const out = apply(file, 'foo() {\n    return 1;\n}', 'foo() {\n    return 2;\n}');
		assert.strictEqual(out, 'class A {\n\tfoo() {\n\t\treturn 2;\n\t}\n}\n');
	});

	test('CRLF files keep CRLF', () => {
		assert.strictEqual(apply('a\r\nb\r\nc\r\n', 'b\nc', 'B\nC'), 'a\r\nB\r\nC\r\n');
	});

	test('not found gives a helpful error', () => {
		const r = findEditRange('hello', 'bye', 'x');
		assert.ok(!r.ok && r.error.includes('not found'));
	});

	test('extractCode strips fences', () => {
		assert.strictEqual(extractCode('Here:\n```python\nprint(1)\n```\nDone'), 'print(1)');
		assert.strictEqual(extractCode('print(2)\n'), 'print(2)');
	});
});
