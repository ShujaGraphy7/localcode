/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Finding } from '../models/scanResults';
import { IProjectFinding, IProjectReport } from '../models/project/projectReport';
import { applyIgnored, diffNew, findingCounts, fromScanFinding, mergeFindings, reportToMarkdown } from '../models/project/report';
import { scoreFindings } from '../models/project/score';

function finding(id: string, overrides: Partial<IProjectFinding> = {}): IProjectFinding {
	return { id, ruleId: `rule.${id}`, category: 'malicious', severity: 'medium', confidence: 'medium', source: 'harm', title: `Title ${id}`, what: 'What.', how: 'How.', path: 'src/a.ts', line: 1, ...overrides };
}

suite('LocalCode - Project Check score and report', () => {

	test('score: penalties with a per-category cap; AI and ignored findings do not count', () => {
		const verdict = (list: IProjectFinding[]) => { const s = scoreFindings(list); return `${s.verdict} ${s.score}`; };
		assert.deepStrictEqual({
			empty: verdict([]),
			lows: verdict([finding('a', { severity: 'low' }), finding('b', { severity: 'info' })]),
			medium: verdict([finding('a')]),
			capped: verdict([finding('a', { severity: 'high' }), finding('b', { severity: 'high' }), finding('c', { severity: 'high' })]),
			twoCategories: verdict([finding('a', { severity: 'high', category: 'secrets' }), finding('b', { severity: 'high', category: 'vulnerability' })]),
			critical: verdict([finding('a', { severity: 'critical', category: 'exfiltration' })]),
			highConfident: verdict([finding('a', { severity: 'high', confidence: 'high', category: 'autoRun' })]),
			highConfidentSecret: verdict([finding('a', { severity: 'high', confidence: 'high', category: 'secrets' })]),
			aiAndIgnored: verdict([finding('a', { severity: 'critical', source: 'ai', unverified: true }), finding('b', { severity: 'critical', ignored: true })]),
			reasons: scoreFindings([finding('a', { severity: 'critical', title: 'Steals keys', path: 'x.js', line: 4 }), finding('b', { severity: 'low' })]).reasons,
		}, {
			empty: 'looksSafe 100',
			lows: 'looksSafe 98',
			medium: 'review 93',
			capped: 'review 55',
			twoCategories: 'review 60',
			critical: 'dangerous 60',
			highConfident: 'dangerous 80',
			highConfidentSecret: 'review 80',
			aiAndIgnored: 'looksSafe 100',
			reasons: ['Critical: Steals keys (x.js:4)'],
		});
	});

	test('merge, ignore, count and diff', () => {
		const merged = mergeFindings([
			[finding('a', { severity: 'low' }), finding('b', { severity: 'high', confidence: 'low' })],
			[finding('a', { severity: 'high', confidence: 'high', runsWhen: 'onInstall' }), finding('c', { severity: 'critical', source: 'ai' }), finding('d', { severity: 'critical' })],
		]);
		const ignored = applyIgnored(merged, new Set(['d']));
		const baseline = [finding('a'), finding('b')];
		const current = [finding('a'), finding('b'), finding('e', { severity: 'high' }), finding('f', { severity: 'medium' }), finding('g', { severity: 'critical', ignored: true })];
		assert.deepStrictEqual({
			order: merged.map(f => `${f.id} ${f.severity}${f.runsWhen ? ` ${f.runsWhen}` : ''}`),
			counts: findingCounts(ignored),
			cap: mergeFindings([Array.from({ length: 350 }, (_, i) => finding(`x${i}`))]).length,
			newHigh: diffNew(baseline, current, 'high').map(f => `${f.id} ${f.isNew}`),
			newMedium: diffNew(baseline, current, 'medium').map(f => f.id),
		}, {
			order: ['d critical', 'c critical', 'a high onInstall', 'b high'],
			counts: { critical: 1, high: 2, medium: 0, low: 0, info: 0 },
			cap: 300,
			newHigh: ['e true'],
			newMedium: ['e', 'f'],
		});
	});

	test('OpenGrep and secrets findings convert to project findings', () => {
		const grep: Finding = { file: 'app.py', line: 12, column: 5, endLine: 12, endColumn: 40, ruleId: 'security.audit.subprocess-shell', severity: 'error', message: 'Detected subprocess with shell=True. Avoid it.', source: 'OpenGrep', cwe: 'CWE-78', url: 'https://example.invalid/rule' };
		const secret: Finding = { file: 'cfg.ts', line: 2, column: 14, endLine: 2, endColumn: 34, ruleId: 'secret.aws-key', severity: 'error', message: 'A key.', source: 'Secrets' };
		const a = fromScanFinding(grep, 'file:///w/app.py');
		const b = fromScanFinding(secret);
		const { id: idA, ...restA } = a;
		assert.deepStrictEqual({
			grep: restA,
			idStable: idA === fromScanFinding(grep).id && /^[0-9a-f]{16}$/.test(idA),
			secret: [b.severity, b.category, b.title, b.source],
			warning: fromScanFinding({ ...grep, severity: 'warning' }).severity,
			info: fromScanFinding({ ...grep, severity: 'info' }).severity,
		}, {
			grep: {
				ruleId: 'security.audit.subprocess-shell', category: 'vulnerability', severity: 'high', confidence: 'medium', source: 'OpenGrep',
				title: 'Detected subprocess with shell=True.', what: 'Detected subprocess with shell=True. Avoid it.',
				how: 'If an attacker can reach this code with their own input, they may be able to misuse it.',
				file: 'file:///w/app.py', path: 'app.py', line: 12, endLine: 12, column: 5, cwe: 'CWE-78',
				references: [{ label: 'Rule documentation', url: 'https://example.invalid/rule' }],
			},
			idStable: true,
			secret: ['high', 'secrets', 'Secret written in the code (aws key)', 'Secrets'],
			warning: 'medium',
			info: 'low',
		});
	});

	test('Markdown export: fences outlast backticks in snippets, project and AI text is escaped', () => {
		const report: IProjectReport = {
			version: 1, scanId: 's1', revision: 3, state: 'done', startedAt: Date.UTC(2026, 0, 2), folders: [{ uri: 'file:///w/app', name: 'app' }],
			phases: [{ id: 'harm', state: 'done', findings: 2, durationMs: 1500 }, { id: 'ai', state: 'skipped', skipped: 'noModel', findings: 0 }],
			findings: [
				finding('a', { severity: 'critical', category: 'autoRun', title: 'Runs code on install', runsWhen: 'onInstall', snippet: { startLine: 9, lines: ['const s = ```x```;', 'run(s);'] } }),
				finding('b', { severity: 'medium', source: 'ai', unverified: true, category: 'aiReview', title: '[click](https://example.invalid) <b>x</b>', what: '# heading' }),
			],
			findingCounts: { critical: 1, high: 0, medium: 1, low: 0, info: 0 },
			tasks: [{ id: 't', kind: 'install', label: 'Install', detail: '', command: 'npm ci', requiresTrust: true }],
			score: { score: 53, verdict: 'dangerous', reasons: ['Critical: Runs code on install (src/a.ts:1)'] },
			limits: { filesScanned: 10, filesSkipped: 1, bytesScanned: 4096, truncated: false, notes: [] },
			osvConsent: 'ask',
		};
		assert.strictEqual(reportToMarkdown(report), [
			'# Project Check: app',
			'',
			'Scanned 2026-01-02T00:00:00.000Z · done',
			'',
			'**Verdict:** Dangerous · score 53/100',
			'',
			'- Critical: Runs code on install (src/a.ts:1)',
			'',
			'**Findings:** 1 critical, 0 high, 1 medium, 0 low, 0 info.',
			'',
			'## Runs Without Asking',
			'',
			'- Critical: Runs code on install (`src/a.ts`)',
			'',
			'## Findings',
			'',
			'### Critical (1)',
			'',
			'#### Runs code on install',
			'',
			'`src/a.ts:1` · autoRun · medium confidence · harm · runs when you install dependencies',
			'',
			'**What:** What.',
			'',
			'**How it could harm:** How.',
			'',
			'````',
			' 9  const s = ```x```;',
			'10  run(s);',
			'````',
			'',
			'### Medium (1)',
			'',
			'#### \\[click\\](https://example.invalid) \\<b\\>x\\</b\\>',
			'',
			'`src/a.ts:1` · aiReview · medium confidence · AI review, unverified',
			'',
			'**What:** \\# heading',
			'',
			'**How it could harm:** How.',
			'',
			'## Suggested Tasks',
			'',
			'- Install: `npm ci` (needs a trusted folder)',
			'',
			'## Scan Details',
			'',
			'10 files scanned, 1 skipped, 4 KB read.',
			'',
			'- harm: done, 2 findings, 1.5 s',
			'- ai: skipped (noModel), 0 findings',
			'',
		].join('\n'));
	});
});
