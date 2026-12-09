/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { EXPLANATION_LANGUAGES, IJoinResult, IOnboardingState, OnboardingInputs, buildOnboardingState, joinFailureResult, joinResultMessage, normalizeApiKey, parseApiKeyProvider, parseConnectExtensionKind, parseJoinTarget, validateSettingsPatch } from '../models/onboarding';

const noSharing: OnboardingInputs['sharing'] = { sharing: false, joinedHosts: [] };
const noAccounts: OnboardingInputs['accounts'] = { claudeCode: false, codex: false, anthropicKey: false, openaiKey: false };

function stateFor(totalRamGB: number, ollama: boolean, installedModels: string[] = []): IOnboardingState {
	return buildOnboardingState({
		system: { totalRamGB, freeDiskGB: 200.04, appleSilicon: false },
		platform: 'win32',
		ollamaRunning: ollama,
		installedModels,
		settings: {},
		sharing: noSharing,
		nearbyHosts: [],
		install: { state: 'idle' },
		accounts: noAccounts,
	});
}

const summary = (state: IOnboardingState) => ({
	system: state.system,
	ollamaRunning: state.ollamaRunning,
	installedModels: state.installedModels,
	recommended: state.models.filter(m => m.recommended).map(m => `${m.role}:${m.name}`),
	installed: state.models.filter(m => m.installed).map(m => `${m.role}:${m.name}`),
	usable: state.models.filter(m => m.fit === 'fits' || m.fit === 'tight').length,
	total: state.models.length,
});

suite('LocalCode - onboarding', () => {

	test('settings patches keep only known keys with valid values', () => {
		assert.deepStrictEqual([
			validateSettingsPatch({ explanationLanguage: 'Urdu', onlineEnabled: true, powerSaving: 'on', lowBandwidthEnabled: false, dailyLimitMB: 20, learnMode: true, askBeforePaid: false }),
			validateSettingsPatch({ explanationLanguage: 'Klingon', onlineEnabled: 'yes', powerSaving: 'max', lowBandwidthEnabled: 1, dailyLimitMB: -5, learnMode: null, askBeforePaid: 'no', secretGuard: 'off', 'online.enabled': true }),
			validateSettingsPatch({ explanationLanguage: 'auto', dailyLimitMB: 0 }),
			validateSettingsPatch({ dailyLimitMB: Number.NaN }),
			validateSettingsPatch({ dailyLimitMB: '10' }),
			validateSettingsPatch(undefined),
			validateSettingsPatch(['English']),
		], [
			{ explanationLanguage: 'Urdu', onlineEnabled: true, powerSaving: 'on', lowBandwidthEnabled: false, dailyLimitMB: 20, learnMode: true, askBeforePaid: false },
			{},
			{ explanationLanguage: 'auto', dailyLimitMB: 0 },
			{},
			{},
			{},
			{},
		]);
	});

	test('explanation languages equal the setting enum in package.json', () => {
		const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'package.json'), 'utf8')) as { contributes: { configuration: { properties: Record<string, { enum?: string[] }> } } };
		assert.deepStrictEqual(EXPLANATION_LANGUAGES, pkg.contributes.configuration.properties['localcode.explanationLanguage'].enum);
	});

	test('state on an 8 GB computer without Ollama', () => {
		assert.deepStrictEqual(summary(stateFor(8, false)), {
			system: { totalRamGB: 8, freeDiskGB: 200, appleSilicon: false, platform: 'win32' },
			ollamaRunning: false,
			installedModels: [],
			recommended: ['chat:qwen3:4b', 'tab:qwen2.5-coder:1.5b'],
			installed: [],
			usable: 8,
			total: 16,
		});
	});

	test('state on a 32 GB computer with Ollama and an installed model', () => {
		assert.deepStrictEqual(summary(stateFor(32, true, ['qwen2.5-coder:14b'])), {
			system: { totalRamGB: 32, freeDiskGB: 200, appleSilicon: false, platform: 'win32' },
			ollamaRunning: true,
			installedModels: ['qwen2.5-coder:14b'],
			recommended: ['chat:devstral:24b', 'tab:qwen2.5-coder:1.5b'],
			installed: ['chat:qwen2.5-coder:14b'],
			usable: 14,
			total: 16,
		});
	});

	test('state carries settings (invalid ones as defaults), sharing, nearby hosts and the download', () => {
		const state = buildOnboardingState({
			system: { totalRamGB: 16, appleSilicon: true },
			platform: 'freebsd',
			ollamaRunning: true,
			installedModels: [],
			settings: { explanationLanguage: 'French', onlineEnabled: true, powerSaving: 'turbo', lowBandwidthEnabled: true, dailyLimitMB: 50, learnMode: 'yes' },
			sharing: { sharing: true, joinCode: 'K7P-4QD', joinedHosts: [{ id: 'a', name: 'Lab PC' }] },
			nearbyHosts: [{ id: 'b', name: 'Teacher', address: '192.168.1.20', port: 47610, models: 3, busy: 0, max: 2 }],
			install: { state: 'downloading', name: 'qwen3:8b', fraction: 0.5, detail: '2.6 of 5.2 GB' },
			accounts: { claudeCode: true, codex: false, anthropicKey: false, openaiKey: true },
		});
		assert.deepStrictEqual({ version: state.version, system: state.system, settings: state.settings, sharing: state.sharing, nearbyHosts: state.nearbyHosts, install: state.install, accounts: state.accounts, consent: state.onlineConsent.startsWith('Your prompts') }, {
			version: 1,
			system: { totalRamGB: 16, appleSilicon: true, platform: 'linux' },
			settings: { explanationLanguage: 'French', onlineEnabled: true, powerSaving: 'auto', lowBandwidthEnabled: true, dailyLimitMB: 50, learnMode: false, askBeforePaid: true },
			sharing: { sharing: true, joinCode: 'K7P-4QD', joinedHosts: [{ id: 'a', name: 'Lab PC' }] },
			nearbyHosts: [{ id: 'b', name: 'Teacher', address: '192.168.1.20', port: 47610, models: 3, busy: 0, max: 2 }],
			install: { state: 'downloading', name: 'qwen3:8b', fraction: 0.5, detail: '2.6 of 5.2 GB' },
			accounts: { claudeCode: true, codex: false, anthropicKey: false, openaiKey: true },
			consent: true,
		});
	});

	test('connectExtension and setApiKey arguments are validated', () => {
		assert.deepStrictEqual({
			kinds: ['claude-code', 'codex', 'Claude-Code', 'copilot', '', undefined, 1, {}].map(parseConnectExtensionKind),
			providers: ['anthropic', 'openai', 'OpenAI', 'gemini', null, ['anthropic']].map(parseApiKeyProvider),
			keys: ['  sk-ant-abc123\n', 'sk-proj-xyz', '', '   ', 'sk ant', 'sk\tant', undefined, 42, { key: 'sk' }].map(normalizeApiKey),
		}, {
			kinds: ['claude-code', 'codex', undefined, undefined, undefined, undefined, undefined, undefined],
			providers: ['anthropic', 'openai', undefined, undefined, undefined, undefined],
			keys: ['sk-ant-abc123', 'sk-proj-xyz', undefined, undefined, undefined, undefined, undefined, undefined, undefined],
		});
	});

	test('join targets and failed join checks map to join results', () => {
		const target = { name: 'Teacher', address: '192.168.1.20', port: 47610 };
		assert.deepStrictEqual({
			targets: [
				parseJoinTarget({ hostId: 'abc', address: '192.168.1.20', port: 47610 }),
				parseJoinTarget({ address: '10.0.0.5' }),
				parseJoinTarget({ hostId: 'abc' }),
				parseJoinTarget({ hostId: 'abc', address: '192.168.1.20' }),
				parseJoinTarget({ hostId: 'abc', address: '192.168.1.20', port: 0 }),
				parseJoinTarget({ hostId: 'abc', address: '192.168.1.20', port: 1.5 }),
				parseJoinTarget({ hostId: '', address: '192.168.1.20', port: 47610 }),
				parseJoinTarget('10.0.0.5'),
				parseJoinTarget(undefined),
			],
			wrongCode: joinFailureResult({ kind: 'wrongCode' }, target),
			unreachable: joinFailureResult({ kind: 'unreachable', message: 'ECONNREFUSED' }, target),
			error: joinFailureResult({ kind: 'error', status: 500 }, target),
		}, {
			targets: [{ hostId: 'abc', address: '192.168.1.20', port: 47610 }, { address: '10.0.0.5' }, undefined, undefined, undefined, undefined, undefined, undefined, undefined],
			wrongCode: { kind: 'wrongCode' },
			unreachable: { kind: 'unreachable', message: 'Can\'t reach 192.168.1.20:47610. Check that Teacher is sharing its models, that both computers are on the same network, and that its firewall allows LocalCode.' },
			error: { kind: 'error', message: 'Teacher answered with an error (500). Make sure it runs LocalCode and is sharing its models.' },
		});
	});

	test('join results read as messages', () => {
		const results: IJoinResult[] = [
			{ kind: 'ok', hostName: 'Teacher', modelCount: 1 },
			{ kind: 'ok', hostName: 'Teacher', modelCount: 3 },
			{ kind: 'wrongCode' },
			{ kind: 'invalidCode' },
			{ kind: 'invalidAddress' },
			{ kind: 'self' },
			{ kind: 'moved' },
			{ kind: 'unreachable', message: 'Can\'t reach it.' },
		];
		assert.deepStrictEqual(results.map(r => joinResultMessage(r, 'Teacher')), [
			'Joined Teacher: 1 model in the Shared Computers tab of the model picker. Auto uses them too.',
			'Joined Teacher: 3 models in the Shared Computers tab of the model picker. Auto uses them too.',
			'Wrong join code. Check the code shown on Teacher and try again.',
			'A join code has 6 letters and digits, like K7P-4QD.',
			'Enter an address like 192.168.1.20 or 192.168.1.20:47610.',
			'That is this computer. Its models are already in the model picker.',
			'Teacher is no longer seen at the address you chose. Check the list of computers and choose it again, or enter its address. Your join code was not sent.',
			'Can\'t reach it.',
		]);
	});
});
