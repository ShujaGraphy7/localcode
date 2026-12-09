/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ByteSource } from '../models/binary/reader';
import { inspectBinary } from '../models/binary/summary';
import { binaryFinding, looksExecutableMagic } from '../models/project/binaries';
import { IProjectFinding, IProjectReport } from '../models/project/projectReport';
import { ISessionClock, ScanSession } from '../models/project/scanSession';
import { buildElf, buildMachO, buildZip } from './binaryBuilders';

/** A clock whose timers run only when the test advances time. */
class FakeClock implements ISessionClock {
	time = 1000;
	private timers: { at: number; fn: () => void; id: number }[] = [];
	private nextId = 1;
	now(): number {
		return this.time;
	}
	setTimeout(fn: () => void, ms: number): unknown {
		const id = this.nextId++;
		this.timers.push({ at: this.time + ms, fn, id });
		return id;
	}
	clearTimeout(handle: unknown): void {
		this.timers = this.timers.filter(t => t.id !== handle);
	}
	advance(ms: number): void {
		this.time += ms;
		for (const timer of this.timers.filter(t => t.at <= this.time).sort((a, b) => a.at - b.at)) {
			this.timers = this.timers.filter(t => t !== timer);
			timer.fn();
		}
	}
}

function finding(id: string, overrides: Partial<IProjectFinding> = {}): IProjectFinding {
	return { id, ruleId: `rule.${id}`, category: 'malicious', severity: 'medium', confidence: 'medium', source: 'harm', title: `Title ${id}`, what: 'What.', how: 'How.', path: 'a.js', line: 1, ...overrides };
}

function session(clock: FakeClock, ignored: string[] = []): ScanSession {
	return new ScanSession({
		scanId: 's1',
		folders: [{ uri: 'file:///p', name: 'p' }],
		osvConsent: 'ask',
		ignored,
		clock,
		tasks: findings => findings.length ? [{ id: 'fixFindings', kind: 'fixFindings', label: 'Fix Top Findings', detail: '', requiresTrust: false }] : [],
	});
}

const flush = () => new Promise<void>(resolve => setImmediate(resolve));

suite('LocalCode - Project Check scan session', () => {

	test('revisions go up at most every 250 ms; changes in between are batched', () => {
		const clock = new FakeClock();
		const s = session(clock);
		const revisions = [s.revision];
		s.setPhase('detect', { state: 'running' });
		revisions.push(s.revision);
		clock.advance(100);
		s.setPhase('detect', { state: 'done' });
		s.setPhase('harm', { state: 'running' });
		revisions.push(s.revision);
		clock.advance(150);
		revisions.push(s.revision);
		clock.advance(500);
		revisions.push(s.revision);
		assert.deepStrictEqual({ revisions, phases: s.snapshot().phases.map(p => `${p.id}:${p.state}`) }, {
			revisions: [1, 1, 1, 2, 2],
			phases: ['detect:done', 'harm:running', 'dependencies:pending', 'binaries:pending', 'bugs:pending', 'ai:pending'],
		});
	});

	test('long-poll: newer revision answers at once, otherwise on the next change or unchanged after the wait (capped at 5 s)', async () => {
		const clock = new FakeClock();
		const s = session(clock);
		const answers: string[] = [];
		const describe = (a: IProjectReport | { unchanged: true }) => 'unchanged' in a ? 'unchanged' : `rev ${a.revision}`;
		answers.push(describe(await s.waitFor(undefined, 1500)));
		answers.push(describe(await s.waitFor(0, 1500)));
		answers.push(describe(await s.waitFor(1, 0)));
		const waiting = s.waitFor(1, 1500);
		clock.advance(300);
		s.setFindings('harm', [finding('a')]);
		answers.push(describe(await waiting));
		const timeout = s.waitFor(2, 60_000);
		clock.advance(4999);
		await flush();
		let settled = false;
		void timeout.then(() => settled = true);
		await flush();
		answers.push(String(settled));
		clock.advance(1);
		answers.push(describe(await timeout));
		assert.deepStrictEqual(answers, ['rev 1', 'rev 1', 'unchanged', 'rev 2', 'false', 'unchanged']);
	});

	test('snapshot merges sources, applies ignored ids, counts, tasks and scores only after a scanning phase', () => {
		const clock = new FakeClock();
		const s = session(clock, ['b']);
		s.setFindings('harm', [finding('a', { severity: 'high' }), finding('b', { severity: 'critical' })]);
		s.setFindings('osv', [finding('a', { severity: 'low', runsWhen: 'onInstall' }), finding('c', { source: 'osv', category: 'vulnerability' })]);
		const before = s.snapshot();
		s.setPhase('harm', { state: 'done', findings: 2 });
		s.finish('done');
		const after = s.snapshot();
		assert.deepStrictEqual({
			ids: before.findings.map(f => `${f.id}:${f.severity}${f.ignored ? ':ignored' : ''}${f.runsWhen ? `:${f.runsWhen}` : ''}`),
			counts: before.findingCounts,
			tasks: before.tasks.map(t => t.id),
			scoreBefore: before.score,
			verdictAfter: after.score?.verdict,
			state: after.state,
			phases: after.phases.map(p => p.state),
		}, {
			ids: ['b:critical:ignored', 'a:high:onInstall', 'c:medium'],
			counts: { critical: 0, high: 1, medium: 1, low: 0, info: 0 },
			tasks: ['fixFindings'],
			scoreBefore: undefined,
			verdictAfter: 'review',
			state: 'done',
			phases: ['cancelled', 'done', 'cancelled', 'cancelled', 'cancelled', 'cancelled'],
		});
	});

	test('detect-only sessions skip the other phases; dispose answers waiting long-polls', async () => {
		const clock = new FakeClock();
		const s = new ScanSession({ scanId: 's2', folders: [], osvConsent: 'denied', phases: ['detect'], clock });
		const waiting = s.waitFor(1, 1500);
		s.finish('cancelled');
		s.dispose();
		const answer = await waiting;
		assert.deepStrictEqual('unchanged' in answer ? 'unchanged' : { state: answer.state, phases: answer.phases.map(p => `${p.state}${p.skipped ? `:${p.skipped}` : ''}`) }, {
			state: 'cancelled',
			phases: ['cancelled', 'skipped:disabled', 'skipped:disabled', 'skipped:disabled', 'skipped:disabled', 'skipped:disabled'],
		});
	});
});

suite('LocalCode - Project Check bundled binaries', () => {

	const inspect = (bytes: Uint8Array, name: string) => inspectBinary(ByteSource.fromBytes(bytes), name);
	const describe = (f: IProjectFinding | undefined) => f ? `${f.ruleId} ${f.severity}` : 'none';

	test('programs are medium, packed or encrypted programs high, wrappers info, archives nothing', () => {
		assert.deepStrictEqual({
			elf: describe(binaryFinding('tools/run', inspect(buildElf(), 'tools/run'), 5.1)),
			packedMachO: describe(binaryFinding('bin/helper', inspect(buildMachO(), 'bin/helper'), 7.9)),
			wrapper: describe(binaryFinding('gradle/wrapper/gradle-wrapper.jar', inspect(buildZip(['META-INF/MANIFEST.MF', 'a.class']), 'w.jar'))),
			jar: describe(binaryFinding('libs/x.jar', inspect(buildZip(['META-INF/MANIFEST.MF', 'a.class']), 'x.jar'))),
			zip: describe(binaryFinding('assets/a.zip', inspect(buildZip(['readme.txt']), 'a.zip'))),
		}, {
			elf: 'binary.executable medium',
			packedMachO: 'binary.packed high',
			wrapper: 'binary.toolchain info',
			jar: 'binary.library medium',
			zip: 'none',
		});
	});

	test('program headers are recognized in files with other names', () => {
		const bytes = (...b: number[]) => new Uint8Array(b);
		assert.deepStrictEqual([
			looksExecutableMagic(bytes(0x4d, 0x5a, 0x90, 0)),
			looksExecutableMagic(bytes(0x7f, 0x45, 0x4c, 0x46)),
			looksExecutableMagic(bytes(0xcf, 0xfa, 0xed, 0xfe)),
			looksExecutableMagic(bytes(0x89, 0x50, 0x4e, 0x47)),
			looksExecutableMagic(bytes(0x4d)),
		], [true, true, true, false, false]);
	});
});
