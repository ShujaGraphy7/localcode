/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { LocalEndpoint, LocalModel } from '../models/localModels';
import { AutoCandidateInput, candidatesFor, filterPool, isStalePool, poolKey, tiersFor } from '../models/autoPools';

const localEndpoint: LocalEndpoint = { id: 'ollama@x', kind: 'ollama', label: 'Ollama', baseUrl: 'http://x' };
const sharedEndpoint: LocalEndpoint = { id: 'shared@y', kind: 'openai-compatible', label: 'Lab PC', baseUrl: 'http://y', shared: { hostId: 'y', hostName: 'Lab PC' } };
const onlineEndpoint: LocalEndpoint = { id: 'online@z', kind: 'openai-compatible', label: 'Pollinations', baseUrl: 'https://z', online: { providerId: 'pollinations', minIntervalMs: 0, keyless: true } };
const paidEndpoint: LocalEndpoint = { id: 'online@anthropic', kind: 'anthropic', label: 'Anthropic (Claude)', baseUrl: 'https://api.anthropic.com', online: { providerId: 'anthropic', minIntervalMs: 0, keyless: false, paid: true } };
const model = (endpoint: LocalEndpoint, name: string): LocalModel => ({ id: `${endpoint.id}/${name}`, name, endpoint });

const local = [model(localEndpoint, 'qwen3:8b'), model(localEndpoint, 'llama3.2:3b')];
const shared = [model(sharedEndpoint, 'qwen3:8b'), model(sharedEndpoint, 'gemma3:12b')];
const online = [model(onlineEndpoint, 'openai-fast'), model(onlineEndpoint, 'mistral')];
const ids = (models: readonly LocalModel[]) => models.map(m => m.id);
const input = (overrides: Partial<AutoCandidateInput> = {}): AutoCandidateInput => ({ local, shared, online, localPool: [], onlinePool: [], onlineAvailable: true, ...overrides });

suite('LocalCode - Auto model pools', () => {

	test('an empty pool means all models', () => {
		assert.deepStrictEqual(ids(filterPool(local, [])), ids(local));
	});

	test('a chosen pool keeps those models; a shared copy is chosen separately as "name @ host"', () => {
		assert.deepStrictEqual(
			[ids(filterPool([...local, ...shared], ['qwen3:8b', 'not-installed'])), ids(filterPool([...local, ...shared], ['qwen3:8b @ Lab PC'])), poolKey(shared[0])],
			[['ollama@x/qwen3:8b'], ['shared@y/qwen3:8b'], 'qwen3:8b @ Lab PC']);
	});

	test('for tool requests, models that cannot call tools are left out before the pool applies', () => {
		const noTools = { ...model(onlineEndpoint, 'tiny'), toolCalling: false };
		const pooled = input({ online: [noTools, ...online], onlinePool: ['tiny'], needsTools: true });
		assert.deepStrictEqual([ids(candidatesFor('online', pooled)), ids(candidatesFor('online', { ...pooled, needsTools: false }))], [ids(online), [noTools.id]]);
	});

	test('a stale pool (no chosen model available) falls back to all models', () => {
		assert.deepStrictEqual(
			[ids(filterPool(online, ['gone-model'])), isStalePool(online, ['gone-model']), isStalePool(online, ['mistral']), isStalePool(online, []), isStalePool([], ['x'])],
			[ids(online), true, false, false, false]);
	});

	test('paid models (your own API key) come last: all of them, or only the ticked ones; a bare name never selects one; Auto (Local) never uses them', () => {
		const claude = model(paidEndpoint, 'claude-opus-5-5');
		const gpt = model({ ...paidEndpoint, id: 'online@openai', label: 'OpenAI', online: { providerId: 'openai', minIntervalMs: 0, keyless: false, paid: true } }, 'gpt-5-mini');
		const withPaid = input({ online: [claude, ...online, gpt] });
		assert.deepStrictEqual({
			empty: ids(candidatesFor('online', withPaid)),
			stale: ids(candidatesFor('online', { ...withPaid, onlinePool: ['gone-model'] })),
			chosen: ids(candidatesFor('hybrid', { ...withPaid, onlinePool: ['mistral', 'anthropic:claude-opus-5-5'], localPool: ['qwen3:8b'] })),
			bareName: ids(candidatesFor('online', { ...withPaid, onlinePool: ['claude-opus-5-5'] })),
			local: ids(candidatesFor('local', withPaid)),
			key: poolKey(claude),
		}, {
			empty: [...ids(online), claude.id, gpt.id],
			stale: [...ids(online), claude.id, gpt.id],
			chosen: ['ollama@x/qwen3:8b', 'online@z/mistral', claude.id],
			bareName: [...ids(online), claude.id, gpt.id],
			local: [...ids(shared), ...ids(local)],
			key: 'anthropic:claude-opus-5-5',
		});
	});

	test('groups: local and shared first, then free online, then paid', () => {
		const claude = model(paidEndpoint, 'claude-opus-5-5');
		const tiers = tiersFor('hybrid', input({ online: [claude, ...online] }));
		assert.deepStrictEqual({ local: ids(tiers.local), free: ids(tiers.free), paid: ids(tiers.paid) }, { local: [...ids(shared), ...ids(local)], free: ids(online), paid: [claude.id] });
	});

	test('a bare name picks only the free model when a paid model shares it', () => {
		const paidMistral = model(paidEndpoint, 'mistral');
		assert.deepStrictEqual(ids(filterPool([...online, paidMistral], ['mistral'])), ['online@z/mistral']);
	});

	test('each mode has its own candidates; shared models count as local', () => {
		const pooled = input({ localPool: ['qwen3:8b', 'gemma3:12b @ Lab PC'], onlinePool: ['mistral'] });
		assert.deepStrictEqual({
			hybrid: ids(candidatesFor('hybrid', pooled)),
			local: ids(candidatesFor('local', pooled)),
			online: ids(candidatesFor('online', pooled)),
			allLocal: ids(candidatesFor('local', input())),
		}, {
			hybrid: ['shared@y/gemma3:12b', 'ollama@x/qwen3:8b', 'online@z/mistral'],
			local: ['shared@y/gemma3:12b', 'ollama@x/qwen3:8b'],
			online: ['online@z/mistral'],
			allLocal: ['shared@y/qwen3:8b', 'shared@y/gemma3:12b', 'ollama@x/qwen3:8b', 'ollama@x/llama3.2:3b'],
		});
	});

	test('without the internet, hybrid uses only local models and online mode has none', () => {
		const offline = input({ onlineAvailable: false });
		assert.deepStrictEqual(
			{ hybrid: ids(candidatesFor('hybrid', offline)), online: ids(candidatesFor('online', offline)) },
			{ hybrid: [...ids(shared), ...ids(local)], online: [] });
	});
});
