/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { rankModelsForTask } from '../models/online';
import { LocalEndpoint, LocalModel } from '../models/localModels';
import { NORMAL_POLICY, PowerDecision, PowerPolicy, decidePowerPolicy } from '../models/powerPolicy';
import { pickDefaultAutocompleteModel, pickDefaultChatModel } from '../models/modelDiscovery';

const low = (reason: string, pauseTab = false): PowerPolicy => ({ lowPower: true, contextLength: 8192, maxLocalB: 8, maxTabB: 1.5, keepAlive: '5m', debounceMs: 250, maxTokens: 32, reason, pauseTab });
const local: LocalEndpoint = { id: 'ollama@x', kind: 'ollama', label: 'Ollama', baseUrl: 'http://x' };
const model = (name: string, parameterSize: string): LocalModel => ({ id: `${local.id}/${name}`, name, endpoint: local, parameterSize });

suite('LocalCode - power saving', () => {

	test('setting: off never saves power, on always does, auto follows the signals', () => {
		assert.deepStrictEqual([
			decidePowerPolicy('off', { onBattery: true, thermal: 'critical' }, undefined, 0).policy,
			decidePowerPolicy('on', { onBattery: false }, undefined, 0).policy,
			decidePowerPolicy('auto', { onBattery: false, thermal: 'nominal', memoryLow: false, speedLimit: 100 }, undefined, 0).policy,
			decidePowerPolicy('auto', {}, undefined, 0).policy,
		], [NORMAL_POLICY, low('always on (setting)'), NORMAL_POLICY, NORMAL_POLICY]);
	});

	test('auto: battery, low memory and heat each save power', () => {
		const reason = (signals: Parameters<typeof decidePowerPolicy>[1]) => decidePowerPolicy('auto', signals, undefined, 0).policy.reason;
		assert.deepStrictEqual([
			reason({ onBattery: true }),
			reason({ memoryLow: true }),
			reason({ thermal: 'serious' }),
			reason({ thermal: 'fair' }),
			reason({ speedLimit: 70 }),
			reason({ speedLimit: 90 }),
			reason({ onBattery: true, memoryLow: true, thermal: 'serious' }),
		], ['on battery', 'memory is low', 'the computer is hot', undefined, 'the computer is hot', undefined, 'on battery, memory is low, the computer is hot']);
	});

	test('critical heat pauses Tab, even with the setting on', () => {
		assert.deepStrictEqual([
			decidePowerPolicy('auto', { thermal: 'critical' }, undefined, 0).policy,
			decidePowerPolicy('on', { thermal: 'critical' }, undefined, 0).policy,
		], [low('the computer is hot', true), low('always on (setting)', true)]);
	});

	test('hysteresis: stays low until conditions are normal for 60 s', () => {
		const steps: [number, boolean][] = [[0, true], [10_000, false], [40_000, false], [50_000, true], [55_000, false], [100_000, false], [115_000, false]];
		let previous: PowerDecision | undefined;
		const out = steps.map(([now, onBattery]) => {
			previous = decidePowerPolicy('auto', { onBattery }, previous, now);
			return [now, previous.policy.lowPower, previous.normalSince];
		});
		assert.deepStrictEqual(out, [
			[0, true, undefined],
			[10_000, true, 10_000],
			[40_000, true, 10_000],
			[50_000, true, undefined],
			[55_000, true, 55_000],
			[100_000, true, 55_000],
			[115_000, false, undefined],
		]);
	});

	test('pickers prefer models within maxBillions and fall back when none fit', () => {
		const models = [model('qwen2.5-coder:32b', '32B'), model('qwen2.5-coder:7b', '7B'), model('qwen2.5-coder:1.5b', '1.5B'), model('qwen2.5-coder:7b-base', '7B')];
		const big = [model('qwen2.5-coder:32b', '32B')];
		assert.deepStrictEqual([
			pickDefaultChatModel(models)?.name,
			pickDefaultChatModel(models, { maxBillions: 8 })?.name,
			pickDefaultChatModel(big, { maxBillions: 8 })?.name,
			pickDefaultAutocompleteModel(models, { maxBillions: 1.5 })?.name,
			pickDefaultAutocompleteModel(big, { maxBillions: 1.5 })?.name,
		], ['qwen2.5-coder:32b', 'qwen2.5-coder:7b', 'qwen2.5-coder:32b', 'qwen2.5-coder:1.5b', pickDefaultAutocompleteModel(big)?.name]);
	});

	test('saving power keeps a big model when the only smaller one is too small to chat', () => {
		const models = [model('qwen2.5-coder:14b', '14B'), model('qwen2.5-coder:1.5b', '1.5B')];
		const task = { needsTools: false, manySteps: false, maxLocalB: 8 };
		assert.deepStrictEqual(
			[pickDefaultChatModel(models, { maxBillions: 8 })?.name, rankModelsForTask(models, task)[0].name, rankModelsForTask([...models, model('qwen3:4b', '4B')], task)[0].name],
			['qwen2.5-coder:14b', 'qwen2.5-coder:14b', 'qwen3:4b']);
	});
});
