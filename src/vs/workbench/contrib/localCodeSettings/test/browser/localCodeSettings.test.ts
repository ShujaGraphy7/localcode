/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { OperatingSystem } from '../../../../../base/common/platform.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { extensionIdsToImport, keybindingsToImport, settingsToImport, vscodeExtensionsFile, vscodeUserFolder } from '../../common/localCodeSettingsImport.js';
import { searchSettings, settingsPages } from '../../browser/localCodeSettingsPages.js';

suite('LocalCode Settings', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('finds the VS Code user folder and extension list', () => {
		const home = URI.file('/home/me');
		assert.deepStrictEqual([
			vscodeUserFolder(home, OperatingSystem.Macintosh).path,
			vscodeUserFolder(home, OperatingSystem.Windows).path,
			vscodeUserFolder(home, OperatingSystem.Linux).path,
			vscodeExtensionsFile(home).path,
		], [
			'/home/me/Library/Application Support/Code/User',
			'/home/me/AppData/Roaming/Code/User',
			'/home/me/.config/Code/User',
			'/home/me/.vscode/extensions/extensions.json',
		]);
	});

	test('imports only what LocalCode does not have', () => {
		assert.deepStrictEqual({
			settings: settingsToImport({ 'editor.fontSize': 16 }, { 'editor.fontSize': 12, 'editor.tabSize': 2, 'github.copilot.enable': true }),
			noSettings: settingsToImport(undefined, ['not', 'an', 'object']),
			keybindings: keybindingsToImport([{ key: 'cmd+k', command: 'a' }], [{ key: 'cmd+k', command: 'a' }, { key: 'cmd+j', command: 'b' }, 'junk']),
			extensions: extensionIdsToImport([
				{ identifier: { id: 'esbenp.prettier-vscode' } },
				{ identifier: { id: 'ESBENP.prettier-vscode' } },
				{ identifier: { id: 'ms-python.python' } },
				{ identifier: { id: 'GitHub.copilot' } },
				{ identifier: { id: 'bad id' } },
				{ nothing: true },
			], ['ms-python.python']),
		}, {
			settings: [['editor.tabSize', 2]],
			noSettings: [],
			keybindings: [{ key: 'cmd+j', command: 'b' }],
			extensions: ['esbenp.prettier-vscode'],
		});
	});

	test('search matches every word across pages', () => {
		const pages = settingsPages();
		const describe = (query: string) => searchSettings(pages, query).map(result => `${result.page.id}: ${result.rows.map(row => row.label).join(', ')}`);
		assert.deepStrictEqual({
			battery: describe('battery'),
			tabModel: describe('tab model'),
			byKey: describe('localcode.share.port'),
			ghidra: describe('ghidra'),
			scan: describe('scan'),
			none: describe('zzz'),
			empty: describe('  '),
		}, {
			battery: ['general: Setup Guide', 'appearance: Animations', 'power: Battery and Heat Mode'],
			tabModel: ['tab: Tab Model'],
			byKey: ['classroom: Sharing Port'],
			ghidra: ['tools: MCP Servers', 'reverseEngineering: Engines'],
			scan: ['tools: Security Scan, Scanner, Show Findings From, Check for Secrets on Save', 'tools: Project Check, Check New Projects, Deep Scan with OpenGrep'],
			none: [],
			empty: [],
		});
	});
});
