/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { ToolManifest, compareVersions, formatDownloadSize, installOrder, parseDetectedVersion, platformKey, selectAsset, validateManifest } from '../models/reTools/manifest';
import { assertSafeProgram, capOutput, isSafeEntry, sanitizeEnv, stripPath } from '../models/reTools/spawnPolicy';

const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 're-tools.json'), 'utf8')) as ToolManifest;

suite('LocalCode - reverse-engineering tool manager', () => {

	test('the shipped manifest is valid: every platform covered, HTTPS from allowed hosts, hashes, dependencies', () => {
		assert.deepStrictEqual(validateManifest(manifest), []);
	});

	test('validation catches bad entries', () => {
		const bad: ToolManifest = { version: 1, tools: { x: { label: 'X', version: '1', license: 'MIT', homepage: 'https://x', group: 'triage', description: '', dependsOn: ['nope'], bins: { x: { darwin: 'x' } }, assets: { 'darwin-arm64': { url: 'http://evil.example/x.zip', size: 0, archive: 'zip' } } } } };
		assert.deepStrictEqual(validateManifest(bad), [
			'x: depends on unknown tool nope',
			'x darwin-arm64: not HTTPS',
			'x darwin-arm64: host evil.example is not allowed',
			'x darwin-arm64: needs a sha256 or sha512 hash',
			'x darwin-arm64: needs a size',
			'x: no asset or reason for darwin-x64',
			'x: no asset or reason for win32-x64',
		]);
	});

	test('asset choice: native build, Intel build through Rosetta, or a reason', () => {
		const floss = manifest.tools.floss;
		const describe = (c: ReturnType<typeof selectAsset>) => c.kind === 'asset' ? `${c.key}${c.viaRosetta ? ' via Rosetta' : ''}` : `unavailable${c.needsRosetta ? ' (Rosetta)' : ''}`;
		assert.deepStrictEqual([
			describe(selectAsset(manifest.tools.capa, 'darwin-arm64', false)),
			describe(selectAsset(floss, 'darwin-arm64', true)),
			describe(selectAsset(floss, 'darwin-arm64', false)),
			describe(selectAsset(manifest.tools.wabt, 'darwin-x64', true)),
			describe(selectAsset(manifest.tools.capa, undefined, false)),
			platformKey('darwin', 'arm64'), platformKey('win32', 'x64'), platformKey('linux', 'x64'),
		], ['darwin-arm64', 'darwin-x64 via Rosetta', 'unavailable (Rosetta)', 'unavailable', 'unavailable', 'darwin-arm64', 'win32-x64', undefined]);
	});

	test('dependencies install first; versions compare and parse (Java 1.8 is 8)', () => {
		assert.deepStrictEqual(installOrder(manifest, 'jadx'), ['temurin-jre', 'jadx']);
		assert.deepStrictEqual(installOrder(manifest, 'ilspy'), ['dotnet-runtime', 'ilspy']);
		assert.deepStrictEqual([compareVersions('0.9.1', '0.7.0') > 0, compareVersions('1.0', '1.0.0'), compareVersions('21.0.13.1+2', '21.0.14') < 0], [true, 0, true]);
		const java = manifest.tools['temurin-jre'].detect!;
		assert.deepStrictEqual([
			parseDetectedVersion('openjdk version "21.0.5" 2024-10-15', java),
			parseDetectedVersion('java version "1.8.0_401"', java),
			parseDetectedVersion('Microsoft.NETCore.App 6.0.1 [x]\nMicrosoft.NETCore.App 8.0.11 [y]', manifest.tools['dotnet-runtime'].detect!),
			parseDetectedVersion('nothing', java),
		], ['21.0.5', '8', '8.0.11', undefined]);
		assert.deepStrictEqual([formatDownloadSize(36_108_928), formatDownloadSize(4_183_395), formatDownloadSize(900)], ['≈ 36 MB', '≈ 4 MB', '≈ 1 KB']);
	});

	test('safety: environment cleaned, unsafe archive paths and programs refused, output capped', () => {
		assert.deepStrictEqual(sanitizeEnv({ PATH: '/bin', HOME: '/h', DYLD_INSERT_LIBRARIES: 'x', LD_PRELOAD: 'x', NODE_OPTIONS: '--require x', JAVA_TOOL_OPTIONS: '-javaagent:x', DOTNET_STARTUP_HOOKS: 'x', PYTHONPATH: 'x' }, { RZ_EXTRA: 'set by LocalCode' }), { PATH: '/bin', HOME: '/h', RZ_EXTRA: 'set by LocalCode' });
		assert.deepStrictEqual(['bin/rizin', 'a/../../etc', '/etc/passwd', 'C:\\Windows\\x', 'file.txt:stream', 'ok/dir/'].map(isSafeEntry), [true, false, false, false, false, true]);
		assert.deepStrictEqual([stripPath('wabt-1.0.42/bin/wasm2wat', 1), stripPath('wabt-1.0.42/', 1)], ['bin/wasm2wat', undefined]);
		const refuse = (program: string) => { try { assertSafeProgram(program, '/w/sample.exe', ['/w'], false); return 'ok'; } catch (e) { return (e as Error).message; } };
		assert.deepStrictEqual([refuse('/tools/rizin'), refuse('/w/sample.exe'), refuse('/w/tools/rizin'), refuse('/tools/run.bat')], ['ok', 'Refusing to run the file being analyzed.', 'Refusing to run a program from inside the workspace.', 'Refusing to run a script as a tool.']);
		assert.strictEqual(capOutput('a'.repeat(30) + 'END', 20).endsWith('aEND'), true);
	});
});
