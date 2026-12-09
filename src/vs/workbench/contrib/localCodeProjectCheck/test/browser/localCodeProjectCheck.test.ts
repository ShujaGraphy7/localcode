/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $ } from '../../../../../base/browser/dom.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { timeout } from '../../../../../base/common/async.js';
import { Event } from '../../../../../base/common/event.js';
import { DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { runWithFakedTimers } from '../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { ILayoutService } from '../../../../../platform/layout/browser/layoutService.js';
import { IStorageService, StorageScope } from '../../../../../platform/storage/common/storage.js';
import { IWorkspaceTrustManagementService } from '../../../../../platform/workspace/common/workspaceTrust.js';
import { ISearchService } from '../../../../services/search/common/search.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { TestWorkspaceTrustManagementService } from '../../../../test/common/workbenchTestServices.js';
import { ILocalCodeProjectCheckBackend, IRunTaskResult, ProjectReportResult } from '../../browser/localCodeProjectCheckBackend.js';
import { LocalCodeProjectCheckModal } from '../../browser/localCodeProjectCheckModal.js';
import { LocalCodeProjectCheckService, POLL_MAX_FAILURES } from '../../browser/localCodeProjectCheckService.js';
import { RecheckBatcher, riskyFindings } from '../../browser/localCodeProjectCheckWatcher.js';
import { renderFindingCard, renderSnippet } from '../../browser/localCodeProjectReportWidgets.js';
import {
	ALL_PHASES,
	decisionKey,
	filterFindings,
	IProjectCheckGateInput,
	IProjectFinding,
	IProjectReport,
	isRecheckPath,
	IStartScanArgs,
	parseDecisions,
	parseReportAnswer,
	PROJECT_CHECK_DECISIONS_KEY,
	shouldOfferProjectCheck,
	withDecision,
} from '../../common/localCodeProjectCheck.js';

function finding(overrides: Partial<IProjectFinding> = {}): IProjectFinding {
	return {
		id: 'f1',
		ruleId: 'harm.curlPipeShell',
		category: 'malicious',
		severity: 'high',
		confidence: 'high',
		source: 'harm',
		title: 'Downloads and runs a script',
		what: 'Pipes a download into a shell.',
		how: 'Anything the server sends runs on your computer.',
		file: 'file:///project/scripts/setup.sh',
		path: 'scripts/setup.sh',
		line: 3,
		...overrides,
	};
}

function report(overrides: Partial<IProjectReport> = {}): IProjectReport {
	return {
		version: 1,
		scanId: 's1',
		revision: 1,
		state: 'done',
		startedAt: 0,
		folders: [],
		phases: ALL_PHASES.map(id => ({ id, state: 'done', findings: 0 })),
		findings: [],
		findingCounts: { critical: 0, high: 0, medium: 0, low: 0, info: 0 },
		tasks: [],
		score: { score: 100, verdict: 'looksSafe', reasons: [] },
		limits: { filesScanned: 30, filesSkipped: 0, bytesScanned: 4096, truncated: false, notes: [] },
		osvConsent: 'granted',
		...overrides,
	};
}

const dangerousReport = report({
	findings: [
		finding({ id: 'auto', category: 'autoRun', severity: 'critical', title: 'Task runs curl | sh when the folder opens', runsWhen: 'onOpen', path: '.vscode/tasks.json' }),
		finding({ id: 'post', category: 'autoRun', severity: 'high', title: 'postinstall reads ~/.ssh', runsWhen: 'onInstall', path: 'package.json' }),
	],
	score: { score: 10, verdict: 'dangerous', reasons: ['Code runs when the folder opens.'] },
	tasks: [{ id: 'install', kind: 'install', label: 'Install dependencies', detail: 'npm', command: 'npm ci', noScriptsCommand: 'npm ci --ignore-scripts', requiresTrust: true }],
});

/** Answers with queued results; afterwards a `getReport` never answers. */
class FakeBackend implements ILocalCodeProjectCheckBackend {
	declare readonly _serviceBrand: undefined;
	readonly started: IStartScanArgs[] = [];
	readonly answers: ProjectReportResult[] = [];
	readonly calls: string[] = [];
	startResult: { scanId: string } | undefined = { scanId: 's1' };
	getReportCalls = 0;

	async startScan(args: IStartScanArgs): Promise<{ readonly scanId: string } | undefined> { this.started.push(args); return this.startResult; }
	getReport(): Promise<ProjectReportResult> {
		this.getReportCalls++;
		const answer = this.answers.shift();
		return answer ? Promise.resolve(answer) : new Promise<ProjectReportResult>(() => { });
	}
	async cancelScan(scanId: string): Promise<void> { this.calls.push(`cancel:${scanId}`); }
	async recheck(): Promise<readonly IProjectFinding[] | undefined> { return []; }
	async setOsvConsent(allow: boolean, remember: boolean): Promise<boolean> { this.calls.push(`osv:${allow}:${remember}`); return true; }
	async runTask(taskId: string, variant?: 'noScripts'): Promise<IRunTaskResult> { this.calls.push(`run:${taskId}:${variant ?? ''}`); return { ok: true }; }
	async ignoreFinding(): Promise<boolean> { return true; }
	async exportMarkdown(): Promise<string | undefined> { return undefined; }
}

/** Untrusted, trust can be set; counts trust calls. */
class FakeTrustService extends TestWorkspaceTrustManagementService {
	setTrustCalls = 0;
	constructor() {
		super(false);
	}
	override canSetWorkspaceTrust(): boolean { return true; }
	override canSetParentFolderTrust(): boolean { return false; }
	override async setWorkspaceTrust(trusted: boolean): Promise<void> {
		this.setTrustCalls++;
		return super.setWorkspaceTrust(trusted);
	}
}

suite('LocalCode Project Check', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function setup() {
		const container = mainWindow.document.body.appendChild($('div'));
		store.add(toDisposable(() => container.remove()));
		const instantiationService = workbenchInstantiationService(undefined, store);
		instantiationService.stub(ILayoutService, { activeContainer: container });
		const trust = store.add(new FakeTrustService());
		instantiationService.stub(IWorkspaceTrustManagementService, trust);
		const backend = new FakeBackend();
		instantiationService.stub(ILocalCodeProjectCheckBackend, backend);
		instantiationService.stub(ISearchService, { fileSearch: async () => ({ results: [], messages: [] }) });
		const commands: unknown[][] = [];
		instantiationService.stub(ICommandService, { executeCommand: async (...args: unknown[]) => { commands.push(args); return undefined; } });
		const service = store.add(instantiationService.createInstance(LocalCodeProjectCheckService));
		const storage = instantiationService.get(IStorageService);
		const decision = () => Object.values(parseDecisions(storage.get(PROJECT_CHECK_DECISIONS_KEY, StorageScope.APPLICATION))).map(entry => entry.decision);
		const open = (reason: 'firstOpen' | 'command' = 'firstOpen') => {
			const modal = store.add(instantiationService.createInstance(LocalCodeProjectCheckModal, service, { reason, codeFiles: 42 }));
			modal.show();
			return modal;
		};
		return { container, trust, backend, service, commands, decision, open };
	}

	const button = (container: HTMLElement, key: string) => container.querySelector<HTMLButtonElement>(`[data-focus-key="${key}"]`);
	const isOpen = (container: HTMLElement) => !!container.querySelector('.lcpc-overlay');

	test('gate decision table', () => {
		const offer: IProjectCheckGateInput = {
			enabled: true, skipWelcome: false, trustEnabled: true, trusted: false, canSetTrust: true,
			folderSchemes: ['file'], startupPrompt: 'never', decided: false, onboardingShowing: false, codeFiles: undefined, minCodeFiles: 20,
		};
		const cases: Record<string, Partial<IProjectCheckGateInput>> = {
			beforeCount: {},
			enoughFiles: { codeFiles: 20 },
			fewFiles: { codeFiles: 19 },
			remote: { folderSchemes: ['vscode-remote'], codeFiles: 25 },
			disabled: { enabled: false },
			skipWelcome: { skipWelcome: true },
			trustDisabled: { trustEnabled: false },
			trusted: { trusted: true },
			cannotSetTrust: { canSetTrust: false },
			emptyWindow: { folderSchemes: [] },
			virtualFolder: { folderSchemes: ['file', 'vscode-vfs'] },
			promptOnce: { startupPrompt: 'once' },
			promptUnset: { startupPrompt: undefined },
			decided: { decided: true },
			onboarding: { onboardingShowing: true },
		};
		const results = Object.fromEntries(Object.entries(cases).map(([name, change]) => [name, shouldOfferProjectCheck({ ...offer, ...change })]));
		assert.deepStrictEqual(results, {
			beforeCount: 'offer',
			enoughFiles: 'offer',
			fewFiles: 'fewCodeFiles',
			remote: 'offer',
			disabled: 'disabled',
			skipWelcome: 'skipWelcome',
			trustDisabled: 'trustDisabled',
			trusted: 'trusted',
			cannotSetTrust: 'cannotSetTrust',
			emptyWindow: 'emptyWindow',
			virtualFolder: 'unsupportedFolder',
			promptOnce: 'startupPromptOn',
			promptUnset: 'offer',
			decided: 'decided',
			onboarding: 'onboarding',
		});
	});

	test('re-check paths, decisions and report answers', () => {
		const paths = ['package.json', 'apps/web/package-lock.json', '.vscode/tasks.json', '.vscode/notes.md', '.git/config', '.git/hooks/pre-commit', '.git/HEAD',
			'.husky/pre-push', '.devcontainer/devcontainer.json', '.github/workflows/ci.yml', '.github/CODEOWNERS', 'requirements-dev.txt', 'Dockerfile.dev',
			'site-packages/evil.pth', 'node_modules/x/package.json', 'src/index.ts', 'build.rs', '.\\.npmrc'];
		let decisions = withDecision({}, decisionKey(['file:///b', 'file:///a']), 'trusted', 1, 2);
		decisions = withDecision(decisions, 'file:///c', 'dismissed', 2, 2);
		decisions = withDecision(decisions, 'file:///d', 'restricted', 3, 2);
		assert.deepStrictEqual({
			recheck: paths.filter(isRecheckPath),
			decisions,
			sortedKey: decisionKey(['file:///b', 'file:///a']),
			corrupt: parseDecisions('{"x":{"decision":"hacked","time":1},"y":{"decision":"trusted","time":5}}'),
			answers: [undefined, { unchanged: true }, { state: 'lost' }, { scanId: 'x' }, report()].map(value => parseReportAnswer(value)?.kind),
		}, {
			recheck: ['package.json', 'apps/web/package-lock.json', '.vscode/tasks.json', '.git/config', '.git/hooks/pre-commit', '.husky/pre-push', '.devcontainer/devcontainer.json',
				'.github/workflows/ci.yml', 'requirements-dev.txt', 'Dockerfile.dev', 'site-packages/evil.pth', 'build.rs', '.\\.npmrc'],
			decisions: { 'file:///d': { decision: 'restricted', time: 3 }, 'file:///c': { decision: 'dismissed', time: 2 } },
			sortedKey: 'file:///a\nfile:///b',
			corrupt: { y: { decision: 'trusted', time: 5 } },
			answers: ['none', 'unchanged', 'lost', undefined, 'report'],
		});
	});

	test('filters findings by query, category and ignored', () => {
		const findings = [finding({ id: 'a' }), finding({ id: 'b', category: 'secrets', title: 'AWS key' }), finding({ id: 'c', ignored: true, title: 'ignored one' })];
		const ids = (query: string, categories: string[], showIgnored: boolean) => filterFindings(findings, { query, categories: new Set(categories as IProjectFinding['category'][]), showIgnored }).map(f => f.id);
		assert.deepStrictEqual({
			all: ids('', [], false),
			withIgnored: ids('', [], true),
			secrets: ids('', ['secrets'], false),
			query: ids('aws KEY', [], false),
			risky: riskyFindings([finding({ severity: 'medium' }), finding({ id: 'x', severity: 'critical' }), finding({ id: 'y', severity: 'high', ignored: true })], 'high').map(f => f.id),
		}, { all: ['a', 'b'], withIgnored: ['a', 'b', 'c'], secrets: ['b'], query: ['b'], risky: ['x'] });
	});

	test('Stay Restricted and Escape never trust', async () => {
		const first = setup();
		first.open();
		button(first.container, 'stayRestricted')!.click();
		const afterStay = { open: isOpen(first.container), trustCalls: first.trust.setTrustCalls, decision: first.decision() };

		const second = setup();
		second.open();
		const overlay = second.container.querySelector('.lcpc-overlay')!;
		overlay.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }));
		await timeout(350);
		assert.deepStrictEqual({ afterStay, afterEscape: { open: isOpen(second.container), trustCalls: second.trust.setTrustCalls, decision: second.decision() } }, {
			afterStay: { open: false, trustCalls: 0, decision: ['restricted'] },
			afterEscape: { open: false, trustCalls: 0, decision: ['dismissed'] },
		});
	});

	test('Scan First shows results; only Trust Folder trusts', async () => {
		const { container, trust, backend, open, decision } = setup();
		backend.answers.push({ kind: 'report', report: report({ state: 'running', revision: 1, phases: [{ id: 'detect', state: 'running', findings: 0 }] }) });
		backend.answers.push({ kind: 'report', report: report({ revision: 2, findings: [finding({ severity: 'medium' })], score: { score: 80, verdict: 'review', reasons: [] } }) });
		const modal = open();
		button(container, 'scanFirst')!.click();
		await timeout(0);
		await timeout(0);
		const beforeTrust = { step: modal.step, trustCalls: trust.setTrustCalls, started: backend.started.map(args => args.reason), cards: container.querySelectorAll('.lcpc-finding').length };
		button(container, 'trust')!.click();
		await timeout(0);
		assert.deepStrictEqual({ beforeTrust, step: modal.step, trustCalls: trust.setTrustCalls, trusted: trust.isWorkspaceTrusted(), decision: decision() }, {
			beforeTrust: { step: 'result', trustCalls: 0, started: ['firstOpen'], cards: 1 },
			step: 'nextSteps',
			trustCalls: 1,
			trusted: true,
			decision: ['trusted'],
		});
	});

	test('a Dangerous verdict needs Trust Anyway and the checkbox', async () => {
		const { container, trust, backend, open } = setup();
		backend.answers.push({ kind: 'report', report: dangerousReport });
		const modal = open('command');
		await timeout(0);
		await timeout(0);
		const initial = { step: modal.step, trustButton: !!button(container, 'trust'), primary: container.querySelector('.lco-footer-right .lco-btn-primary')?.textContent };
		button(container, 'trustAnyway')!.click();
		const listed = [...container.querySelectorAll('.lcpc-confirm-item')].map(item => item.textContent);
		button(container, 'confirmTrust')!.click();
		await timeout(0);
		const withoutCheckbox = trust.setTrustCalls;
		const checkbox = container.querySelector<HTMLInputElement>('[data-focus-key="understand"]')!;
		checkbox.click();
		button(container, 'confirmTrust')!.click();
		await timeout(0);
		assert.deepStrictEqual({ initial, listed, withoutCheckbox, trustCalls: trust.setTrustCalls, step: modal.step }, {
			initial: { step: 'result', trustButton: false, primary: 'Stay Restricted' },
			listed: ['Task runs curl | sh when the folder opens', 'postinstall reads ~/.ssh'],
			withoutCheckbox: 0,
			trustCalls: 1,
			step: 'nextSteps',
		});
	});

	test('next steps disable tasks that need trust, then run them', async () => {
		const { container, backend, open, trust } = setup();
		backend.answers.push({ kind: 'report', report: { ...dangerousReport, score: { score: 70, verdict: 'review', reasons: [] } } });
		const modal = open('command');
		await timeout(0);
		await timeout(0);
		button(container, 'suggestedTasks')!.click();
		const install = button(container, 'task-0')!;
		const before = { step: modal.step, disabled: install.getAttribute('aria-disabled'), note: !!container.querySelector('.lcpc-task-note'), commands: [...container.querySelectorAll('.lcpc-command')].map(c => c.textContent) };
		install.click();
		await timeout(0);
		const callsBefore = [...backend.calls];
		await trust.setWorkspaceTrust(true);
		button(container, 'task-0-noScripts')!.click();
		await timeout(0);
		assert.deepStrictEqual({ before, callsBefore, calls: backend.calls, closedAfterRun: !modal.isShowing }, {
			before: { step: 'nextSteps', disabled: 'true', note: true, commands: ['npm ci', 'npm ci --ignore-scripts'] },
			callsBefore: [],
			calls: ['run:install:noScripts'],
			closedAfterRun: true,
		});
	});

	test('falls back to Trust / Stay Restricted when the scan is unavailable', async () => {
		const { container, backend, open } = setup();
		backend.startResult = undefined;
		const modal = open();
		button(container, 'scanFirst')!.click();
		await timeout(0);
		assert.deepStrictEqual({ step: modal.step, buttons: [...container.querySelectorAll('.lco-footer .lco-btn')].map(b => b.textContent) }, {
			step: 'unavailable',
			buttons: ['Try Again', 'Trust Folder', 'Stay Restricted'],
		});
	});

	test('long-poll: a lost scan keeps the last report', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const { service, backend } = setup();
		backend.answers.push({ kind: 'none' }, { kind: 'report', report: report({ state: 'running', revision: 3 }) }, { kind: 'unchanged' }, { kind: 'lost' });
		const lost = Event.toPromise(Event.filter(service.onDidChangeReport, () => service.status === 'lost'));
		await service.startScan('command');
		await lost;
		assert.deepStrictEqual({ status: service.status, revision: service.report?.revision, calls: backend.getReportCalls }, { status: 'lost', revision: 3, calls: 4 });
	}));

	test('long-poll: repeated timeouts give up', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const { service, backend } = setup();
		for (let i = 0; i < POLL_MAX_FAILURES; i++) {
			backend.answers.push({ kind: 'timeout' });
		}
		const gaveUp = Event.toPromise(Event.filter(service.onDidChangeReport, () => service.status === 'unavailable'));
		await service.startScan('command');
		await gaveUp;

		const second = setup();
		second.backend.answers.push({ kind: 'report', report: report({ state: 'running' }) });
		for (let i = 0; i < POLL_MAX_FAILURES; i++) {
			second.backend.answers.push({ kind: 'unavailable' });
		}
		const stalled = Event.toPromise(Event.filter(second.service.onDidChangeReport, () => second.service.status === 'stalled'));
		await second.service.startScan('command');
		await stalled;
		assert.deepStrictEqual({ first: [service.status, backend.getReportCalls], second: [second.service.status, second.backend.getReportCalls] }, {
			first: ['unavailable', POLL_MAX_FAILURES],
			second: ['stalled', POLL_MAX_FAILURES + 1],
		});
	}));

	test('project text in snippets and cards stays text', () => {
		const container = $('div');
		const disposables = store.add(new DisposableStore());
		const payload = '<img src=x onerror="globalThis.hacked=1">';
		renderSnippet(container, { startLine: 9, lines: ['const a = 1;', payload], highlight: { line: 10, start: 0, end: 4 } });
		renderFindingCard(container, disposables, finding({ title: payload, what: '<script>1</script> runs `<img src=x>`', snippet: { startLine: 1, lines: [payload] } }), {
			showCode: () => { }, explain: () => { }, fix: () => { }, ignore: () => { }, openUrl: () => { },
		});
		assert.deepStrictEqual({
			elements: container.querySelectorAll('img, script').length,
			match: container.querySelector('.lcpc-snippet-match')?.textContent,
			numbers: [...container.querySelectorAll('.lcpc-snippet-number')].map(n => n.textContent),
			title: container.querySelector('.lcpc-finding-title')?.textContent,
			code: [...container.querySelectorAll('.lcpc-inline-code')].map(c => c.textContent),
		}, { elements: 0, match: '<img', numbers: ['9', '10', '1'], title: payload, code: ['<img src=x>'] });
	});

	test('watcher batches re-check paths after a quiet period', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const flushed: string[][] = [];
		const batcher = store.add(new RecheckBatcher(resources => flushed.push(resources.map(resource => resource.path)), 2000));
		const added = [
			batcher.add(URI.file('/p/src/a.ts'), 'src/a.ts'),
			batcher.add(URI.file('/p/package.json'), 'package.json'),
		];
		await timeout(1500);
		added.push(batcher.add(URI.file('/p/.vscode/tasks.json'), '.vscode/tasks.json'));
		batcher.add(URI.file('/p/package.json'), 'package.json');
		await timeout(1500);
		const early = flushed.length;
		await timeout(600);
		assert.deepStrictEqual({ added, early, flushed }, { added: [false, true, true], early: 0, flushed: [['/p/package.json', '/p/.vscode/tasks.json']] });
	}));
});
