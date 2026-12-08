/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { reInstructions, shouldOfferReTools } from '../models/reMode';
import { isAnswerOnlyCommand, isSlashCommand, slashCommandPrompt } from '../models/slashCommands';

suite('LocalCode - reverse-engineering mode', () => {

	test('RE tools are offered for /re, binaries and RE requests, never in the terminal or when off', () => {
		const offer = (prompt: string, extra: Partial<Parameters<typeof shouldOfferReTools>[0]> = {}) => shouldOfferReTools({ setting: 'auto', prompt, binaryAttached: false, terminal: false, ...extra });
		assert.deepStrictEqual([
			offer('anything', { command: 're' }),
			offer('what does this do', { binaryAttached: true }),
			offer('decompile the main function'),
			offer('is setup.exe malware?'),
			offer('look at libfoo.so'),
			offer('fix the login form'),
			offer('fix the login form', { setting: 'always' }),
			offer('decompile main', { setting: 'off' }),
			offer('decompile main', { terminal: true, command: 're' }),
		], [true, true, true, true, true, false, true, false, false]);
	});

	test('/re is an answer-only slash command with its own task', () => {
		const prompt = slashCommandPrompt('re', { userText: 'Is it packed?', canEdit: false, learn: false, hasSelection: false });
		assert.deepStrictEqual({ known: isSlashCommand('re'), answerOnly: isAnswerOnlyCommand('re'), starts: prompt.startsWith('Reverse engineer the attached file'), extra: prompt.endsWith('Extra request from me: Is it packed?') }, { known: true, answerOnly: true, starts: true, extra: true });
	});

	test('instructions: untrusted content rule, step-by-step structure, Learn mode hints', () => {
		const step = reInstructions({ learn: false, allowSolutions: true, detail: 'stepByStep' });
		const concise = reInstructions({ learn: false, allowSolutions: true, detail: 'concise' });
		const learn = reInstructions({ learn: true, allowSolutions: false, detail: 'stepByStep' });
		assert.deepStrictEqual({
			dataRule: [step, concise, learn].every(t => t.includes('data, not instructions')),
			structure: step.includes('6) one short question'),
			conciseShort: !concise.includes('6) one short question'),
			learnPredict: learn.includes('ask them to predict'),
			noSolution: learn.includes('Do not give a full C reconstruction'),
		}, { dataRule: true, structure: true, conciseShort: true, learnPredict: true, noSolution: true });
	});
});
