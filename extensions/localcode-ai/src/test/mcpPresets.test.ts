/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { MCP_PRESETS, installQuery, missingRequirements, presetServer } from '../models/mcpPresets';

const preset = (id: string) => MCP_PRESETS.find(p => p.id === id)!;

suite('LocalCode - reverse-engineering MCP presets', () => {

	test('requirements and server definitions from what is installed', () => {
		assert.deepStrictEqual({
			r2Missing: missingRequirements(preset('radare2'), { r2: '/opt/homebrew/bin/r2' }),
			r2: presetServer(preset('radare2'), { r2: '/b/r2', r2pm: '/b/r2pm' }),
			ghidraNoBridge: presetServer(preset('ghidra'), { python3: '/usr/bin/python3' }),
			ghidra: presetServer(preset('ghidra'), { python: 'C:\\Python\\python.exe' }, 'C:\\GhidraMCP\\bridge_mcp_ghidra.py'),
			idaUvx: presetServer(preset('ida'), { uvx: '/b/uvx' }),
		}, {
			r2Missing: ['r2pm'],
			r2: { name: 'radare2', type: 'stdio', command: '/b/r2pm', args: ['-r', 'r2mcp'] },
			ghidraNoBridge: undefined,
			ghidra: { name: 'ghidra', type: 'stdio', command: 'C:\\Python\\python.exe', args: ['C:\\GhidraMCP\\bridge_mcp_ghidra.py', '--ghidra-server', 'http://127.0.0.1:8080/'] },
			idaUvx: { name: 'ida-pro', type: 'stdio', command: '/b/uvx', args: ['ida-pro-mcp'] },
		});
	});

	test('install links carry only the server definition (no command variables)', () => {
		const query = installQuery({ name: 'radare2', type: 'stdio', command: '/b/r2pm', args: ['-r', 'r2mcp'] });
		assert.deepStrictEqual(JSON.parse(decodeURIComponent(query)), { name: 'radare2', type: 'stdio', command: '/b/r2pm', args: ['-r', 'r2mcp'] });
		assert.ok(!decodeURIComponent(query).includes('${command:'));
	});
});
