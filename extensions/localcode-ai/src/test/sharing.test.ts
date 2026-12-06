/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { LocalEndpoint, LocalModel } from '../models/localModels';
import { rankModelsForTask } from '../models/online';
import { Admission, broadcastAddress, buildRoutingTable, isLoopbackUrl, shareableModels, cleanHostName, encodeBeacon, formatJoinCode, generateJoinCode, isPrivateAddress, isValidJoinCode, joinCodesEqual, modelListBody, normalizeJoinCode, parseBeacon, parseHostAddress, parseSharedModelList, routeFor, sharedEndpoint } from '../models/sharing';

const ollama: LocalEndpoint = { id: 'ollama@x', kind: 'ollama', label: 'Ollama', baseUrl: 'http://127.0.0.1:11434' };
const lmStudio: LocalEndpoint = { id: 'openai-compatible@y', kind: 'openai-compatible', label: 'LM Studio', baseUrl: 'http://127.0.0.1:1234', apiKey: 'k', chatPath: '/api/chat' };
const model = (endpoint: LocalEndpoint, name: string, parameterSize?: string): LocalModel => ({ id: `${endpoint.id}/${name}`, name, endpoint, parameterSize });

suite('LocalCode - classroom sharing', () => {

	test('join codes: generated from the unambiguous alphabet, normalized, compared', () => {
		const codes = Array.from({ length: 50 }, () => generateJoinCode());
		assert.deepStrictEqual({
			allValid: codes.every(c => /^[A-HJKMNP-Z2-9]{6}$/.test(c) && isValidJoinCode(c)),
			formatted: formatJoinCode('k7p4qd'),
			normalized: normalizeJoinCode(' k7p - 4qd '),
			equal: joinCodesEqual('K7P-4QD', 'k7p4qd'),
			different: joinCodesEqual('K7P-4QD', 'K7P-4QE'),
			shorter: joinCodesEqual('K7P-4QD', 'K7P'),
			empty: joinCodesEqual('', ''),
			invalid: [isValidJoinCode('K7P-4Q0'), isValidJoinCode('K7P4Q'), isValidJoinCode('k7p 4qd')],
		}, {
			allValid: true,
			formatted: 'K7P-4QD',
			normalized: 'K7P4QD',
			equal: true,
			different: false,
			shorter: false,
			empty: false,
			invalid: [false, false, true],
		});
	});

	test('beacons round trip and bad input is rejected', () => {
		const beacon = { id: '0f8e2c1a-1111-4222-8333-444455556666', name: 'Lab-PC', port: 47610, models: 3, busy: 1, max: 2 };
		const bad = [
			'not json',
			'[]',
			JSON.stringify({ ...beacon, v: 2, app: 'localcode' }),
			JSON.stringify({ ...beacon, v: 1, app: 'other' }),
			JSON.stringify({ ...beacon, v: 1, app: 'localcode', port: 70000 }),
			JSON.stringify({ ...beacon, v: 1, app: 'localcode', id: 'x' }),
			JSON.stringify({ ...beacon, v: 1, app: 'localcode', busy: -1 }),
			JSON.stringify({ ...beacon, v: 1, app: 'localcode', max: 0 }),
			JSON.stringify({ ...beacon, v: 1, app: 'localcode', name: '' }),
			JSON.stringify({ ...beacon, v: 1, app: 'localcode', name: 'x'.repeat(2000) }),
		];
		assert.deepStrictEqual({
			roundTrip: parseBeacon(encodeBeacon(beacon)),
			noCode: Object.keys(JSON.parse(encodeBeacon(beacon).toString())),
			bad: bad.map(b => parseBeacon(b)),
			names: [cleanHostName('Lab-PC.local'), cleanHostName('<b>Room 12</b>\u0007')],
		}, {
			roundTrip: beacon,
			noCode: ['v', 'app', 'id', 'name', 'port', 'models', 'busy', 'max'],
			bad: bad.map(() => undefined),
			names: ['Lab-PC', 'bRoom 12b'],
		});
	});

	test('only local network addresses are private', () => {
		const addresses = ['10.1.2.3', '172.16.0.1', '172.31.255.255', '172.32.0.1', '192.168.1.20', '169.254.3.4', '127.0.0.1', '8.8.8.8', '::1', 'fd12:3456::1', 'fe80::1%en0', '2001:db8::1', '::ffff:192.168.1.5', '::ffff:8.8.8.8', 'garbage', ''];
		assert.deepStrictEqual(Object.fromEntries(addresses.map(a => [a, isPrivateAddress(a)])), {
			'10.1.2.3': true, '172.16.0.1': true, '172.31.255.255': true, '172.32.0.1': false, '192.168.1.20': true, '169.254.3.4': true, '127.0.0.1': true, '8.8.8.8': false,
			'::1': true, 'fd12:3456::1': true, 'fe80::1%en0': true, '2001:db8::1': false, '::ffff:192.168.1.5': true, '::ffff:8.8.8.8': false, 'garbage': false, '': false,
		});
	});

	test('addresses, broadcast targets and the request allowlist', () => {
		assert.deepStrictEqual({
			broadcast: [broadcastAddress('192.168.1.20', '255.255.255.0'), broadcastAddress('10.0.5.9', '255.255.0.0')],
			hosts: [parseHostAddress('192.168.1.20', 47610), parseHostAddress(' 192.168.1.20:5000 ', 47610), parseHostAddress('lab-pc.local', 47610), parseHostAddress('1.2.3.4:99999', 47610), parseHostAddress('a b', 47610)],
			routes: [routeFor('GET', '/v1/models'), routeFor('POST', '/v1/chat/completions?x=1'), routeFor('POST', '/v1/models'), routeFor('GET', '/api/tags'), routeFor('POST', '/v1/completions'), routeFor('DELETE', '/v1/chat/completions')],
		}, {
			broadcast: ['192.168.1.255', '10.0.255.255'],
			hosts: [{ address: '192.168.1.20', port: 47610 }, { address: '192.168.1.20', port: 5000 }, { address: 'lab-pc.local', port: 47610 }, undefined, undefined],
			routes: ['models', 'chat', undefined, undefined, undefined, undefined],
		});
	});

	test('admission: runs up to the limit, queues in order, refuses when the queue is full', async () => {
		const admission = new Admission(2, 2);
		const order: string[] = [];
		const results = [admission.acquire(), admission.acquire()];
		const queued = ['c', 'd'].map(name => admission.acquire().then(ok => {
			order.push(name);
			return ok;
		}));
		const refused = await admission.acquire();
		const aborted = new AbortController();
		const before = { inFlight: admission.inFlight, waiting: admission.waiting };
		admission.release();
		admission.release();
		const queuedResults = await Promise.all(queued);
		const third = admission.acquire(aborted.signal);
		aborted.abort();
		assert.deepStrictEqual({
			first: await Promise.all(results), before, refused, order, queuedResults,
			abortedWhileWaiting: await third,
			after: { inFlight: admission.inFlight, waiting: admission.waiting },
		}, {
			first: [true, true], before: { inFlight: 2, waiting: 2 }, refused: false, order: ['c', 'd'], queuedResults: [true, true],
			abortedWhileWaiting: false,
			after: { inFlight: 2, waiting: 0 },
		});
	});

	test('routing table and model list: own chat models only, first server wins', () => {
		const shared: LocalEndpoint = { ...sharedEndpoint({ id: 'host-0001', name: 'Lab-PC', address: '192.168.1.9', port: 47610 }, 'K7P4QD') };
		const online: LocalEndpoint = { ...ollama, id: 'online@p', online: { providerId: 'p', minIntervalMs: 0, keyless: true } };
		const models = [
			{ ...model(ollama, 'qwen2.5-coder:7b', '7.6B'), family: 'qwen2', contextLength: 32768 },
			model(ollama, 'tiny:135m', '135M'),
			model(lmStudio, 'llama-3.1-8b'),
			model(lmStudio, 'qwen2.5-coder:7b'),
			model(shared, 'other'),
			model(online, 'cloud'),
		];
		const table = buildRoutingTable(models);
		const list = modelListBody(models, { id: 'host-0002', name: 'Teacher' });
		assert.deepStrictEqual({
			routes: [...table].map(([name, u]) => ({ name, url: u.url, apiKey: u.apiKey })),
			list,
			client: parseSharedModelList(list, shared),
		}, {
			routes: [
				{ name: 'qwen2.5-coder:7b', url: 'http://127.0.0.1:11434/v1/chat/completions', apiKey: undefined },
				{ name: 'llama-3.1-8b', url: 'http://127.0.0.1:1234/api/chat', apiKey: 'k' },
			],
			list: {
				object: 'list',
				data: [
					{ id: 'qwen2.5-coder:7b', object: 'model', owned_by: 'localcode', context_length: 32768, parameter_size: '7.6B', family: 'qwen2' },
					{ id: 'llama-3.1-8b', object: 'model', owned_by: 'localcode' },
				],
				host: { id: 'host-0002', name: 'Teacher' },
			},
			client: {
				models: [
					{ id: 'shared@host-0001/qwen2.5-coder:7b', name: 'qwen2.5-coder:7b', endpoint: shared, contextLength: 32768, parameterSize: '7.6B', family: 'qwen2' },
					{ id: 'shared@host-0001/llama-3.1-8b', name: 'llama-3.1-8b', endpoint: shared },
				],
				host: { id: 'host-0002', name: 'Teacher' },
			},
		});
	});

	test('Auto spreads load: the busier of two shared computers with the same model ranks lower', () => {
		const a = sharedEndpoint({ id: 'host-aaaa', name: 'PC-A', address: '192.168.1.10', port: 47610 }, 'K7P4QD');
		const b = sharedEndpoint({ id: 'host-bbbb', name: 'PC-B', address: '192.168.1.11', port: 47610 }, 'K7P4QD');
		const onA = model(a, 'qwen2.5-coder:7b', '7B');
		const onB = model(b, 'qwen2.5-coder:7b', '7B');
		const task = { needsTools: false, manySteps: false };
		const load = new Map([[onA.id, 1], [onB.id, 0]]);
		assert.deepStrictEqual(
			[rankModelsForTask([onA, onB], task, { load }).map(m => m.endpoint.label), rankModelsForTask([onB, onA], task, { load: new Map([[onA.id, 0], [onB.id, 0.5]]) }).map(m => m.endpoint.label)],
			[['PC-B', 'PC-A'], ['PC-A', 'PC-B']]);
	});

	test('only models served on this computer are shared', () => {
		const at = (baseUrl: string, name: string): LocalModel => ({ id: `${baseUrl}/${name}`, name, parameterSize: '7B', endpoint: { id: baseUrl, kind: 'openai-compatible', label: baseUrl, baseUrl, apiKey: 'k' } });
		const models = [at('http://127.0.0.1:11434', 'local'), at('http://localhost:1234', 'lmstudio'), at('http://192.168.1.20:8080', 'lanbox'), at('https://api.openai.com', 'paid')];
		assert.deepStrictEqual(
			[shareableModels(models).map(m => m.name), ['http://[::1]:8080', 'http://10.0.0.2:1', 'not a url'].map(isLoopbackUrl)],
			[['local', 'lmstudio'], [true, false, false]]);
	});
});
