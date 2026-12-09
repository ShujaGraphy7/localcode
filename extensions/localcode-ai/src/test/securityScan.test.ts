/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { filterFindings, parseSemgrepJson, secretFinding, summarizeFindings } from '../models/scanResults';
import { findSecrets } from '../models/secrets';
import { slashCommandPrompt } from '../models/slashCommands';

suite('LocalCode - security scan', () => {

	test('OpenGrep JSON becomes findings with severity, CWE and link', () => {
		const json = 'warning: something\n' + JSON.stringify({ results: [
			{ check_id: 'python.lang.security.audit.dangerous-subprocess-use', path: 'app.py', start: { line: 12, col: 5 }, end: { line: 12, col: 40 }, extra: { message: 'Detected subprocess with shell=True', severity: 'ERROR', metadata: { cwe: ['CWE-78: OS Command Injection'], source: 'https://example.com/rule' } } },
			{ check_id: 'javascript.express.security.audit.xss', path: 'srv.js', start: { line: 3, col: 1 }, end: { line: 3, col: 9 }, extra: { message: 'Possible XSS', severity: 'INFO' } },
		] });
		const findings = parseSemgrepJson(json);
		assert.deepStrictEqual(findings[0], { file: 'app.py', line: 12, column: 5, endLine: 12, endColumn: 40, ruleId: 'security.audit.dangerous-subprocess-use', severity: 'error', message: 'Detected subprocess with shell=True', source: 'OpenGrep', cwe: 'CWE-78', url: 'https://example.com/rule' });
		assert.deepStrictEqual(filterFindings(findings, 'warning').map(f => f.file), ['app.py']);
		assert.ok(summarizeFindings(findings, 'OpenGrep').startsWith('2 findings (OpenGrep): 1 high, 0 medium, 1 low.'));
		assert.deepStrictEqual(parseSemgrepJson('not json'), []);
	});

	test('secrets are found with their line and column', () => {
		const text = 'const a = 1;\nconst key = "AKIAIOSFODNN7EXAMPLE";\n';
		const found = findSecrets(text);
		assert.strictEqual(found.length, 1);
		const f = secretFinding('cfg.ts', text, found[0].index, found[0].length, found[0].kind);
		assert.deepStrictEqual({ line: f.line, column: f.column, rule: f.ruleId, severity: f.severity }, { line: 2, column: 14, rule: `secret.${found[0].kind}`, severity: 'error' });
	});

	test('/scan asks to explain and fix, or to teach in Learn mode', () => {
		const ctx = { userText: '', canEdit: true, learn: false, hasSelection: false, findings: '1 findings (OpenGrep): ...' };
		const fix = slashCommandPrompt('scan', ctx);
		const learn = slashCommandPrompt('scan', { ...ctx, learn: true });
		assert.deepStrictEqual({ hasFindings: fix.includes('1 findings (OpenGrep)'), fixes: fix.includes('fix the high-severity findings with the edit tool'), teaches: learn.includes('give me hints'), noCode: learn.includes('Do not write the finished code') }, { hasFindings: true, fixes: true, teaches: true, noCode: true });
	});
});
