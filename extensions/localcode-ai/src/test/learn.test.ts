/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ConceptTrailerFilter, tutorInstructions } from '../models/learn';

/** Streams `chunks` through a filter: what was shown while streaming, and what `finish` returned. */
function run(chunks: string[]): { shown: string[]; text: string; concepts: string[] } {
	const filter = new ConceptTrailerFilter();
	const shown = chunks.map(c => filter.push(c));
	return { shown, ...filter.finish() };
}

suite('LocalCode - Learn mode', () => {

	test('tutor rules ask for a concepts trailer and follow the allow-solutions setting', () => {
		const allowed = tutorInstructions(true);
		const blocked = tutorInstructions(false);
		assert.deepStrictEqual(
			[allowed.split('\n').pop(), /explicitly asks/.test(allowed), /teacher turned full solutions off/.test(allowed), /teacher turned full solutions off/.test(blocked)],
			['- The very last line of every answer is exactly `Concepts: <comma-separated 1-3 programming concepts practiced>`, for example `Concepts: loops, null checks`.', true, false, true]);
	});

	test('a trailing concepts line split across chunks is held back and parsed', () => {
		assert.deepStrictEqual(run(['Try a loop.\nTry this next: count to 3.\nCon', 'cepts: Loops, ', 'null checks.\n']), {
			shown: ['Try a loop.\nTry this next: count to 3.\n', '', ''],
			text: '',
			concepts: ['loops', 'null checks'],
		});
	});

	test('bold variants, blank lines before the trailer, and at most three concepts', () => {
		assert.deepStrictEqual(
			[run(['Hint.\n\n**Concepts:** recursion, SQL joins, arrays, maps']), run(['Hint.\n', '**Concepts**: `if` statements'])].map(r => [r.shown.join('') + r.text, r.concepts]),
			[['Hint.\n', ['recursion', 'SQL joins', 'arrays']], ['Hint.\n', ['if statements']]]);
	});

	test('Concepts: in the middle of a line, or followed by more text, is shown', () => {
		const inline = run(['Two key ', 'Concepts: loops', ' and lists.']);
		const notLast = run(['Concepts: loops\n', 'More text.']);
		assert.deepStrictEqual(
			[inline.shown.join('') + inline.text, inline.concepts, notLast.shown.join('') + notLast.text, notLast.concepts],
			['Two key Concepts: loops and lists.', [], 'Concepts: loops\nMore text.', []]);
	});

	test('text that only starts like the trailer is released, and nothing is lost without a trailer', () => {
		assert.deepStrictEqual(run(['Use a ', 'co', 'unter.\n', 'Co', 'de it.\n\n']), {
			shown: ['Use a ', 'co', 'unter.\n', '', 'Code it.\n'],
			text: '\n',
			concepts: [],
		});
	});
});
