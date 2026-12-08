/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { extractCFunction, formatCapa, formatDie, formatFloss, formatRizinFunctions, formatRizinXrefs, formatYara, isSafeRizinTarget, parseJsonOutput } from '../models/reTools/format';

suite('LocalCode - reverse-engineering engine output', () => {

	test('rizin targets: names and addresses only, no command injection', () => {
		assert.deepStrictEqual(['main', 'sym.imp.getenv', 'fcn.00401000', '0x100000960', 'entry0', 'main; !rm -rf ~', 'main|cat', 'x @ y', '`id`', '', 'a'.repeat(300)].map(isSafeRizinTarget),
			[true, true, true, true, true, false, false, false, false, false, false]);
	});

	test('rizin functions and cross-references', () => {
		const aflj = 'log line\n[{"offset":4294969088,"name":"sym.func.100000700","size":12,"nbbs":1},{"offset":4294969696,"name":"main","size":1600,"nbbs":40,"nargs":2},{"offset":4294970000,"name":"sym.imp.getenv","size":12}]';
		assert.deepStrictEqual(formatRizinFunctions(aflj, 'main', 0, 10).split('\n'), ['1 functions matching "main" of 3. sym.imp.* are imported library functions; fcn.*/func.* have no symbol name.', '0x100000960 main (1600 bytes, 40 blocks, 2 args)']);
		assert.ok(formatRizinFunctions(aflj, undefined, 0, 1).endsWith('… 2 more (use offset 1)'));
		assert.deepStrictEqual(formatRizinXrefs('[{"from":4294969856,"type":"CALL","opcode":"bl sym.imp.getenv","fcn_name":"main"}]', 'sym.imp.getenv', 'to'), 'References to sym.imp.getenv (1):\n0x100000a00 in main CALL: bl sym.imp.getenv');
		assert.strictEqual(formatRizinXrefs('[]', 'x', 'from'), 'No references from x found.');
	});

	test('triage: capa by ATT&CK tactic, FLOSS, YARA-X, Detect It Easy', () => {
		const capa = JSON.stringify({ meta: { analysis: { format: 'pe', arch: 'amd64', os: 'windows' } }, rules: {
			'create process on Windows': { meta: { attack: [{ tactic: 'Execution', technique: 'Command and Scripting Interpreter', id: 'T1059' }] } },
			'check for debugger via API': { meta: { attack: [{ tactic: 'Defense Evasion', technique: 'Debugger Evasion', id: 'T1622' }] } },
			'contain loop': { meta: {} },
		} });
		assert.deepStrictEqual(formatCapa(capa).split('\n'), [
			'capa found 3 capabilities (pe, amd64, windows).',
			'ATT&CK Execution:', '  - create process on Windows (Command and Scripting Interpreter T1059)',
			'ATT&CK Defense Evasion:', '  - check for debugger via API (Debugger Evasion T1622)',
			'Other capabilities:', '  - contain loop',
		]);
		assert.strictEqual(formatFloss(JSON.stringify({ strings: { decoded_strings: [{ string: 'http://evil.example/c2' }], stack_strings: [], tight_strings: [] } })), 'Decoded strings (1):\n  "http://evil.example/c2"');
		assert.strictEqual(formatYara(JSON.stringify({ rules: [{ identifier: 'MAL_Emotet', meta: [['description', 'Detects Emotet'], ['author', 'Someone']] }] })), '1 YARA rules matched:\n  - MAL_Emotet: Detects Emotet by Someone');
		// yara-x 1.25 prints this shape
		assert.strictEqual(formatYara(JSON.stringify({ version: '1.25.0', matches: [{ rule: 't', file: '/bin/ls', meta: { description: 'macho' } }] })), '1 YARA rules matched:\n  - t: macho');
		assert.strictEqual(formatYara('{"rules":[]}'), 'No YARA rules matched (this does not prove the file is clean).');
		assert.strictEqual(formatDie(JSON.stringify({ detects: [{ filetype: 'PE64', values: [{ type: 'Compiler', name: 'Microsoft Visual C/C++', version: '19.36' }, { type: 'Packer', name: 'UPX', version: '4.2', info: 'brute' }] }] })), 'Detect It Easy:\n  [PE64] Compiler: Microsoft Visual C/C++ 19.36\n  [PE64] Packer: UPX 4.2 (brute)');
		assert.strictEqual(formatDie(JSON.stringify({ detects: [{ filetype: 'Mach-O64', values: [{ type: 'Unknown', name: 'Unknown' }] }] })), 'Detect It Easy recognized no compiler, packer or protector.');
		assert.strictEqual(parseJsonOutput('no json here'), undefined);
	});

	test('wasm2c: one function by name, by brace matching', () => {
		const c = 'static u32 w2c_m_helper(w2c_m* instance) {\n  return 1;\n}\n\nu32 w2c_m_run(w2c_m* instance, u32 var_p0) {\n  if (var_p0) {\n    return w2c_m_helper(instance);\n  }\n  return 0;\n}\n';
		assert.strictEqual(extractCFunction(c, 'run'), 'u32 w2c_m_run(w2c_m* instance, u32 var_p0) {\n  if (var_p0) {\n    return w2c_m_helper(instance);\n  }\n  return 0;\n}');
		assert.strictEqual(extractCFunction(c, 'missing'), undefined);
	});
});
