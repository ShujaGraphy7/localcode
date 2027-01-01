/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { extractFileBlocks, groupToolCalls, helperModelOrder, isWholeFileReplacement, looksLikeChangeRequest, projectMap, promptKeywords, rankFiles } from '../models/agentAssist';

suite('LocalCode - agent assist', () => {

	test('keywords: file names and identifiers first, stop words dropped', () => {
		assert.deepStrictEqual(promptKeywords('Fix the login button in LoginView.swift so handleSubmit is called'), ['loginview.swift', 'handlesubmit', 'loginview', 'button', 'called', 'login']);
	});

	test('ranking prefers file-name matches, then content hits', () => {
		const paths = ['src/app.ts', 'src/auth/login.ts', 'src/util/strings.ts', 'README.md'];
		const hits = new Map([['src/util/strings.ts', 1]]);
		assert.deepStrictEqual(rankFiles(paths, ['login', 'trim'], hits, 3), ['src/auth/login.ts', 'src/util/strings.ts']);
	});

	test('project map lists shallow folders first and notes what it cut', () => {
		const map = projectMap(['index.html', 'src/a.ts', 'src/b.ts', 'src/deep/nested/c.ts'], 40);
		assert.deepStrictEqual(map.split('\n'), ['./: index.html', 'src/: a.ts, b.ts', '(1 more folders not shown; use localcode_findFiles or localcode_searchText)']);
	});

	test('tool calls: reads batch together, writes stay alone and in order', () => {
		const calls = ['read', 'search', 'edit', 'read', 'read', 'terminal'];
		assert.deepStrictEqual(groupToolCalls(calls, c => c === 'read' || c === 'search'), [['read', 'search'], ['edit'], ['read', 'read'], ['terminal']]);
	});

	test('code blocks with a file name become file blocks', () => {
		const reply = [
			'Here is the page:',
			'**index.html**',
			'```html',
			'<h1>Hi</h1>',
			'```',
			'```js src/game.js',
			'start();',
			'```',
			'```css',
			'/* styles.css */',
			'body { margin: 0; }',
			'```',
			'An example, not a file:',
			'```js',
			'console.log(1);',
			'```',
		].join('\n');
		assert.deepStrictEqual(extractFileBlocks(reply), [
			{ path: 'index.html', code: '<h1>Hi</h1>\n' },
			{ path: 'src/game.js', code: 'start();\n' },
			{ path: 'styles.css', code: 'body { margin: 0; }\n' },
		]);
	});

	test('paths outside the workspace and unclosed blocks are ignored', () => {
		assert.deepStrictEqual(extractFileBlocks('```sh ../../etc/passwd\nx\n```\n```js a.js\nunfinished'), []);
	});

	test('whole-file replacement refuses fragments and big shrinks', () => {
		const file = 'line one of code\nline two of code\nline three of code\nline four of code\n';
		assert.deepStrictEqual([
			isWholeFileReplacement(file, file.replace('two', '2')),
			isWholeFileReplacement(file, 'line one of code\n// ... rest of the code\n'),
			isWholeFileReplacement(file, 'short\n'),
			isWholeFileReplacement('', 'anything\n'),
		], [true, false, false, true]);
	});

	test('change requests in Ask mode', () => {
		assert.deepStrictEqual(['fix the crash in main.py', 'create a login page', 'what does this function do?', 'how do I add a route?'].map(looksLikeChangeRequest), [true, true, false, false]);
	});

	test('helper routing: main model first, extra helpers spread out, never paid', () => {
		const m = (id: string, endpoint: string) => ({ id, endpoint: { id: endpoint } });
		const local = [m('big', 'ollama'), m('main', 'ollama'), m('lab', 'shared-pc')];
		const free = [m('free1', 'online'), m('free2', 'online')];
		const order = (index: number, allowOnlineOverflow: boolean) => helperModelOrder(local, free, { index, preferModelId: 'main', allowOnlineOverflow }).map(x => x.id).join(',');
		assert.deepStrictEqual([order(0, true), order(1, true), order(2, true), order(3, true), order(2, false)], [
			'main,big,lab,free1,free2',
			'lab,main,big,free1,free2',
			'free1,main,big,lab,free2',
			'free2,main,big,lab,free1',
			'main,big,lab,free1,free2',
		]);
	});
});
