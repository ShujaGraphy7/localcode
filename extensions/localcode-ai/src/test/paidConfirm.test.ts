/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { FreeSetupHints, PaidApprovals, paidDeclinedMessage, paidPromptDetail } from '../models/paidConfirm';

const noHints: FreeSetupHints = { freeOnlineOff: false, providersWithoutKey: [], noLocalModel: false };

suite('LocalCode - paid model confirmation', () => {

	test('the prompt lists free models that can do the task, with their wait, and how to get more', () => {
		const busy = [{ name: 'llama-3.3-70b', where: 'Groq', waitMs: 40_000 }, { name: 'openai-fast', where: 'Pollinations', waitMs: 0 }];
		assert.deepStrictEqual([
			paidPromptDetail('auto', busy, { ...noHints, providersWithoutKey: ['Google Gemini', 'OpenRouter'] }),
			paidPromptDetail('explicit', [], { freeOnlineOff: true, providersWithoutKey: [], noLocalModel: true }),
		], [
			[
				'No local or free online model could answer this request (none is running, they are busy or at their free limit, or they can\'t use the tools it needs).',
				'',
				'Free models that can do the same task:',
				'• llama-3.3-70b (Groq) – free again in 40 s',
				'• openai-fast (Pollinations) – ready now',
				'',
				'Get more free models:',
				'• Add a free key for Google Gemini or OpenRouter for more free models.',
			].join('\n'),
			[
				'You chose a model on your own API key. Requests to it are billed to your account.',
				'',
				'No free model can do this request right now.',
				'',
				'Get more free models:',
				'• Install a local model that runs on this computer for free ("LocalCode: Install Local Model").',
				'• Turn on free online models (Pollinations works without an account).',
			].join('\n'),
		]);
	});

	test('declining names a free model to use instead', () => {
		assert.deepStrictEqual([
			paidDeclinedMessage('gpt-5-mini', 'OpenAI', [{ name: 'qwen3:8b', where: 'this computer', waitMs: 0 }], noHints),
			paidDeclinedMessage('gpt-5-mini', 'OpenAI', [{ name: 'llama-3.3-70b', where: 'Groq', waitMs: 30_000 }], { ...noHints, freeOnlineOff: true }),
		], [
			'LocalCode didn\'t use gpt-5-mini (OpenAI, your paid API key). Choose qwen3:8b (this computer) in the model picker to do this for free.',
			'LocalCode didn\'t use gpt-5-mini (OpenAI, your paid API key). llama-3.3-70b (Groq) is free again in 30 s; try again then. Turn on free online models with "LocalCode: Enable Free Online Models".',
		]);
	});

	test('answers are remembered per chat request and per model; old requests are forgotten', () => {
		const approvals = new PaidApprovals(2);
		approvals.approve('r1', 'openai/gpt-5-mini');
		approvals.decline('r2');
		approvals.approve('r3', 'anthropic/claude');
		assert.deepStrictEqual({
			r1: approvals.isApproved('r1', 'openai/gpt-5-mini'),
			r2Declined: approvals.isDeclined('r2'),
			r3: approvals.isApproved('r3', 'anthropic/claude'),
			r3OtherModel: approvals.isApproved('r3', 'openai/gpt-5-mini'),
		}, { r1: false, r2Declined: true, r3: true, r3OtherModel: false });
	});
});
