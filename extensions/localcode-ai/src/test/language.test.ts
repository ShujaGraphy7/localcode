/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { languageInstruction } from '../models/language';

suite('LocalCode - explanation language', () => {

	test('auto follows the display language and skips English', () => {
		assert.deepStrictEqual(
			['ur', 'pt-br', 'zh-cn', 'en', 'en-us', 'xx'].map(code => languageInstruction('auto', code)),
			[
				'Write your explanations in Urdu. Keep code, identifiers, file names, commands, settings and error messages in English.',
				'Write your explanations in Portuguese. Keep code, identifiers, file names, commands, settings and error messages in English.',
				'Write your explanations in Chinese. Keep code, identifiers, file names, commands, settings and error messages in English.',
				undefined,
				undefined,
				undefined,
			]);
	});

	test('a chosen language wins over the display language', () => {
		assert.deepStrictEqual(
			[languageInstruction('Hindi', 'en'), languageInstruction('English', 'ar')],
			['Write your explanations in Hindi. Keep code, identifiers, file names, commands, settings and error messages in English.', undefined]);
	});
});
