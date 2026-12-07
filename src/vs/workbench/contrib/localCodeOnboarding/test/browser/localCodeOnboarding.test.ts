/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $ } from '../../../../../base/browser/dom.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { timeout } from '../../../../../base/common/async.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { runWithFakedTimers } from '../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { ILayoutService } from '../../../../../platform/layout/browser/layoutService.js';
import { IStorageService, StorageScope } from '../../../../../platform/storage/common/storage.js';
import { ColorThemeData } from '../../../../services/themes/common/colorThemeData.js';
import { IWorkbenchThemeService } from '../../../../services/themes/common/workbenchThemeService.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { LocalCodeOnboardingModal } from '../../browser/localCodeOnboardingModal.js';
import { LocalCodeOnboardingService } from '../../browser/localCodeOnboardingService.js';
import { DEFAULT_ONBOARDING_SETTINGS, IApiKeyProvider, IConnectExtensionKind, IConnectExtensionResult, IDidCloseOnboardingArgs, IHuggingFaceModelsResult, IHuggingFaceSearchResult, IInstallOutcome, IInstallStatus, IJoinResult, IJoinTarget, ILocalCodeOnboardingBackend, IOnboardingState, ISetApiKeyOutcome, ISettingsPatch, IStartSharingResult, LOCAL_CODE_ONBOARDING_SHOWN_KEY } from '../../common/localCodeOnboarding.js';

function createState(overrides: Partial<IOnboardingState> = {}): IOnboardingState {
	return {
		version: 1,
		system: { totalRamGB: 16, freeDiskGB: 100, appleSilicon: true, platform: 'darwin' },
		ollamaRunning: true,
		installedModels: [],
		models: [
			{ name: 'qwen3:8b', role: 'chat', sizeGB: 5.2, note: 'Good all-rounder', fit: 'fits', installed: false, recommended: true },
			{ name: 'big:70b', role: 'chat', sizeGB: 40, note: '', fit: 'too-large', installed: false, recommended: false },
		],
		onlineConsent: 'Consent text.',
		settings: { ...DEFAULT_ONBOARDING_SETTINGS },
		sharing: { sharing: false, joinedHosts: [] },
		nearbyHosts: [],
		install: { state: 'idle' },
		accounts: { claudeCode: false, codex: false, anthropicKey: false, openaiKey: false },
		...overrides,
	};
}

class FakeBackend implements ILocalCodeOnboardingBackend {
	readonly calls: (string | object)[] = [];
	installStatusCalls = 0;
	status: IInstallStatus = { state: 'downloading', name: 'qwen3:8b', fraction: 0.3 };
	/** Answers of the next `installStatus` calls, before {@link status}. */
	readonly statusQueue: (IInstallStatus | undefined)[] = [];
	saveSettings = true;
	joinResult: IJoinResult = { kind: 'wrongCode' };
	getStateCalls = 0;
	setApiKeyResult: ISetApiKeyOutcome = { kind: 'ok' };
	connectResult: IConnectExtensionResult = { ok: true };

	constructor(private readonly state: IOnboardingState | undefined) { }

	async getState(): Promise<IOnboardingState | undefined> { this.getStateCalls++; return this.state; }
	async applySettings(patch: ISettingsPatch): Promise<ISettingsPatch | undefined> { this.calls.push({ applySettings: patch }); return this.saveSettings ? patch : undefined; }
	installModel(name: string): Promise<IInstallOutcome> { this.calls.push({ installModel: name }); return new Promise<IInstallOutcome>(() => { }); }
	async installStatus(): Promise<IInstallStatus | undefined> { this.installStatusCalls++; return this.statusQueue.length ? this.statusQueue.shift() : this.status; }
	async cancelInstall(): Promise<void> { this.calls.push('cancelInstall'); }
	async startSharing(): Promise<IStartSharingResult> { return { ok: true, joinCode: 'K7P4QD', modelCount: 1 }; }
	async stopSharing(): Promise<void> { }
	async joinShared(target: IJoinTarget, code: string): Promise<IJoinResult> { this.calls.push({ joinShared: target, code }); return this.joinResult; }
	async connectExtension(kind: IConnectExtensionKind): Promise<IConnectExtensionResult> {
		this.calls.push({ connectExtension: kind });
		if (this.connectResult.ok && this.state?.accounts) {
			this.state.accounts = { ...this.state.accounts, claudeCode: this.state.accounts.claudeCode || kind === 'claude-code', codex: this.state.accounts.codex || kind === 'codex' };
		}
		return this.connectResult;
	}
	async setApiKey(provider: IApiKeyProvider, key: string): Promise<ISetApiKeyOutcome> {
		this.calls.push({ setApiKey: provider, key });
		if (this.setApiKeyResult.kind !== 'rejected' && this.setApiKeyResult.kind !== 'failed' && this.state?.accounts) {
			this.state.accounts = { ...this.state.accounts, [provider === 'anthropic' ? 'anthropicKey' : 'openaiKey']: true };
		}
		return this.setApiKeyResult;
	}
	async searchHuggingFace(query: string): Promise<IHuggingFaceSearchResult> {
		this.calls.push({ searchHuggingFace: query });
		return { kind: 'ok', repos: [{ id: 'bartowski/Coder-7B-abliterated-GGUF', downloads: 85600, likes: 130, uncensored: true, gated: false }] };
	}
	async huggingFaceModels(repo: string): Promise<IHuggingFaceModelsResult> {
		this.calls.push({ huggingFaceModels: repo });
		return {
			kind: 'ok', models: [
				{ name: `hf.co/${repo}:Q4_K_M`, label: 'Q4_K_M', role: 'chat', sizeGB: 4.7, note: '', fit: 'fits', installed: false, recommended: true },
				{ name: `hf.co/${repo}:Q8_0`, label: 'Q8_0', role: 'chat', sizeGB: 8.1, note: '', fit: 'tight', installed: false, recommended: false },
			]
		};
	}
	async didClose(args: IDidCloseOnboardingArgs): Promise<void> { this.calls.push({ didClose: args }); }
}

suite('LocalCode onboarding', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function setup(state: IOnboardingState | 'unavailable' = createState()) {
		const container = mainWindow.document.body.appendChild($('div'));
		store.add(toDisposable(() => container.remove()));
		const instantiationService = workbenchInstantiationService(undefined, store);
		instantiationService.stub(ILayoutService, { activeContainer: container });
		instantiationService.stub(IWorkbenchThemeService, {
			getColorTheme: () => ColorThemeData.createLoadedEmptyTheme('test', 'Dark 2026'),
			getColorThemes: async () => [],
		});
		const commands: string[] = [];
		instantiationService.stub(ICommandService, { executeCommand: async (id: string) => { commands.push(id); return undefined; } });
		const backend = new FakeBackend(state === 'unavailable' ? undefined : state);
		const open = () => {
			const modal = store.add(instantiationService.createInstance(LocalCodeOnboardingModal, backend));
			modal.show();
			return modal;
		};
		return { container, backend, commands, instantiationService, open };
	}

	const query = <T extends HTMLElement = HTMLElement>(container: HTMLElement, selector: string) => container.querySelector<T>(selector);
	const next = (container: HTMLElement) => query(container, '.lco-footer-right .lco-btn-primary')!.click();
	const keydown = (target: Element, key: string, keyCode: number, shiftKey = false) => target.dispatchEvent(new KeyboardEvent('keydown', { key, keyCode, shiftKey, bubbles: true }));
	const stepId = (container: HTMLElement) => query(container, '.lco-step-content')?.dataset.step;

	async function goTo(container: HTMLElement, steps: number): Promise<void> {
		await timeout(0);
		for (let i = 0; i < steps; i++) {
			next(container);
		}
	}

	test('walks through every step in order and Finish opens the chat', async () => {
		const { container, backend, commands, open } = setup();
		open();
		await timeout(0);
		const visited: (string | undefined)[] = [];
		const labels: (string | null | undefined)[] = [];
		for (let i = 0; i < 8; i++) {
			visited.push(stepId(container));
			labels.push(query(container, '.lco-step-label')?.textContent);
			next(container);
		}
		await timeout(0);
		assert.deepStrictEqual({ visited, first: labels[0], last: labels[7], closed: !query(container, '.lco-overlay'), commands, calls: backend.calls }, {
			visited: ['welcome', 'theme', 'models', 'accounts', 'computer', 'help', 'sharing', 'finish'],
			first: 'Step 1 of 8',
			last: 'Step 8 of 8',
			closed: true,
			commands: ['workbench.action.chat.open'],
			calls: [{ didClose: { completed: true, installedModel: false } }],
		});
	});

	test('low bandwidth options show only with online models on, and the daily limit only when enabled', async () => {
		const observed = [];
		for (const onlineEnabled of [false, true]) {
			const { container, backend, open } = setup(createState({ settings: { ...DEFAULT_ONBOARDING_SETTINGS, onlineEnabled } }));
			const modal = open();
			await goTo(container, 4);
			const before = { switch: !!query(container, '.lco-bandwidth .lco-switch'), limit: !!query(container, '.lco-daily-limit') };
			query(container, '.lco-bandwidth .lco-switch')?.click();
			observed.push({ onlineEnabled, before, after: { limit: !!query(container, '.lco-daily-limit') }, calls: backend.calls });
			modal.close(false);
		}
		assert.deepStrictEqual(observed, [
			{ onlineEnabled: false, before: { switch: false, limit: false }, after: { limit: false }, calls: [{ didClose: { completed: false, installedModel: false } }] },
			{ onlineEnabled: true, before: { switch: true, limit: false }, after: { limit: true }, calls: [{ applySettings: { lowBandwidthEnabled: true } }, { didClose: { completed: false, installedModel: false } }] },
		]);
	});

	test('Escape closes the modal, restores focus and the service sets the first-run flag', async () => {
		const { container, backend, instantiationService } = setup();
		const outside = mainWindow.document.body.appendChild($<HTMLButtonElement>('button'));
		store.add(toDisposable(() => outside.remove()));
		outside.focus();
		const service = store.add(instantiationService.createInstance(LocalCodeOnboardingService));
		service.show('firstRun', backend);
		service.show('command', backend); // focuses the open modal instead of opening another
		const overlays = container.querySelectorAll('.lco-overlay').length;
		keydown(mainWindow.document.activeElement!, 'Escape', 27);
		await timeout(0);
		assert.deepStrictEqual({
			overlays,
			closed: !query(container, '.lco-overlay'),
			showing: service.isShowing,
			focusRestored: mainWindow.document.activeElement === outside,
			flag: instantiationService.get(IStorageService).getBoolean(LOCAL_CODE_ONBOARDING_SHOWN_KEY, StorageScope.APPLICATION),
			calls: backend.calls,
		}, { overlays: 1, closed: true, showing: false, focusRestored: true, flag: true, calls: [{ didClose: { completed: false, installedModel: false } }] });
	});

	test('Escape closes the join form before the modal', async () => {
		const { container, open } = setup();
		open();
		await goTo(container, 6);
		query(container, '.lco-choice-card[data-value="join"]')!.click();
		const formOpen = !!query(container, '.lco-code-input');
		keydown(query(container, '.lco-code-input')!, 'Escape', 27);
		assert.deepStrictEqual({ formOpen, formAfterEscape: !!query(container, '.lco-code-input'), modalOpen: !!query(container, '.lco-overlay'), focused: (mainWindow.document.activeElement as HTMLElement).dataset.value }, {
			formOpen: true, formAfterEscape: false, modalOpen: true, focused: 'join',
		});
	});

	test('Tab is trapped inside the modal', async () => {
		const { container, open } = setup();
		open();
		await timeout(0);
		const nextButton = query(container, '.lco-footer-right .lco-btn-primary')!;
		const closeButton = query(container, '.lco-close-btn')!;
		nextButton.focus();
		keydown(nextButton, 'Tab', 9);
		const afterTab = mainWindow.document.activeElement === closeButton;
		keydown(closeButton, 'Tab', 9, true);
		assert.deepStrictEqual({ afterTab, afterShiftTab: mainWindow.document.activeElement === nextButton }, { afterTab: true, afterShiftTab: true });
	});

	test('arrow keys move through a radiogroup and apply the choice', async () => {
		const { container, backend, open } = setup();
		open();
		await timeout(0);
		const cards = () => [...container.querySelectorAll<HTMLElement>('.lco-language-grid .lco-choice-card')];
		keydown(cards()[0], 'ArrowRight', 39);
		assert.deepStrictEqual({
			checked: cards().map(card => card.getAttribute('aria-checked')).slice(0, 3),
			tabStops: cards().filter(card => card.tabIndex === 0).length,
			focused: mainWindow.document.activeElement === cards()[1],
			calls: backend.calls,
		}, { checked: ['false', 'true', 'false'], tabStops: 1, focused: true, calls: [{ applySettings: { explanationLanguage: 'English' } }] });
	});

	test('install progress is polled until the modal closes', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const { container, backend, open } = setup();
		const modal = open();
		await goTo(container, 2);
		query(container, '.lco-model .lco-btn-primary')!.click();
		await timeout(1600);
		const bar = query(container, '.lco-progress-bar');
		const whileOpen = { polls: backend.installStatusCalls, value: bar?.getAttribute('aria-valuenow'), role: bar?.getAttribute('role') };
		modal.close(false);
		const pollsAtClose = backend.installStatusCalls;
		await timeout(2000);
		assert.deepStrictEqual({ whileOpen, pollsAfterClose: backend.installStatusCalls - pollsAtClose, install: backend.calls[0] }, {
			whileOpen: { polls: 3, value: '30', role: 'progressbar' },
			pollsAfterClose: 0,
			install: { installModel: 'qwen3:8b' },
		});
	}));

	test('install progress polling continues over an unanswered status', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const { container, backend, open } = setup();
		const modal = open();
		await goTo(container, 2);
		backend.statusQueue.push(undefined, undefined);
		backend.status = { state: 'downloading', name: 'qwen3:8b', fraction: 0.6 };
		query(container, '.lco-model .lco-btn-primary')!.click();
		await timeout(1600);
		const result = { polls: backend.installStatusCalls, value: query(container, '.lco-progress-bar')?.getAttribute('aria-valuenow') };
		modal.close(false);
		assert.deepStrictEqual(result, { polls: 3, value: '60' });
	}));

	test('Hugging Face: the uncensored shortcut searches, Choose Size lists sizes and Install downloads one', async () => {
		const { container, backend, open } = setup();
		const modal = open();
		await goTo(container, 2);
		const buttons = () => [...container.querySelectorAll<HTMLButtonElement>('.lco-hf-form .lco-btn')];
		buttons()[1].click();
		await timeout(0);
		const repos = [...container.querySelectorAll('.lco-hf-repo')].map(e => e.textContent);
		[...container.querySelectorAll<HTMLButtonElement>('.lco-model .lco-btn')].find(b => b.textContent === 'Choose Size')!.click();
		await timeout(0);
		const sizes = [...container.querySelectorAll('.lco-hf-header ~ .lco-model-list .lco-model-name')].map(e => e.textContent);
		const warning = !!query(container, '.lco-hf-warning');
		query<HTMLButtonElement>(container, '.lco-hf-header ~ .lco-model-list .lco-btn-primary')!.click();
		await timeout(0);
		const input = query<HTMLInputElement>(container, '.lco-hf-input')!.value;
		modal.close(false);
		assert.deepStrictEqual({ repos, sizes, warning, input, calls: backend.calls.slice(0, 3) }, {
			repos: ['bartowski/Coder-7B-abliterated-GGUF'],
			sizes: ['Q4_K_M', 'Q8_0'],
			warning: true,
			input: 'abliterated',
			calls: [
				{ searchHuggingFace: 'abliterated' },
				{ huggingFaceModels: 'bartowski/Coder-7B-abliterated-GGUF' },
				{ installModel: 'hf.co/bartowski/Coder-7B-abliterated-GGUF:Q4_K_M' },
			],
		});
	});

	test('a choice the extension does not save is reverted with an error', async () => {
		const { container, backend, open } = setup();
		open();
		await timeout(0);
		backend.saveSettings = false;
		const cards = () => [...container.querySelectorAll<HTMLElement>('.lco-language-grid .lco-choice-card')];
		cards()[1].click();
		await timeout(0);
		assert.deepStrictEqual({
			checked: cards().map(card => card.getAttribute('aria-checked')).slice(0, 3),
			tabStops: cards().map(card => card.tabIndex).slice(0, 3),
			error: query(container, '.lco-settings-error.error')?.textContent,
			calls: backend.calls,
		}, {
			checked: ['true', 'false', 'false'],
			tabStops: [0, -1, -1],
			error: 'Couldn\'t save this choice. LocalCode AI isn\'t available right now.',
			calls: [{ applySettings: { explanationLanguage: 'English' } }],
		});
	});

	test('joining a nearby host sends the address shown and handles a moved host', async () => {
		const host = { id: 'h1', name: 'Teacher', address: '192.168.1.20', port: 47610, models: 2, busy: 0, max: 4 };
		const { container, backend, open } = setup(createState({ nearbyHosts: [host] }));
		open();
		await goTo(container, 6);
		query(container, '.lco-choice-card[data-value="join"]')!.click();
		query(container, '.lco-segment[data-value="h1"]')!.click();
		const label = query(container, '.lco-segment[data-value="h1"]')?.textContent;
		const codeInput = query<HTMLInputElement>(container, '.lco-code-input')!;
		codeInput.value = 'K7P-4QD';
		codeInput.dispatchEvent(new Event('input'));
		backend.joinResult = { kind: 'moved' };
		const getStateCallsBefore = backend.getStateCalls;
		query(container, '.lco-join-form .lco-btn-primary')!.click();
		await timeout(0);
		await timeout(0);
		assert.deepStrictEqual({
			label,
			calls: backend.calls,
			message: query(container, '.lco-sharing-panel .lco-message')?.textContent,
			selected: query(container, '.lco-segment[aria-checked="true"]')?.dataset.value,
			refreshed: backend.getStateCalls > getStateCallsBefore,
		}, {
			label: 'Teacher (192.168.1.20:47610, 2 models)',
			calls: [{ joinShared: { hostId: 'h1', address: '192.168.1.20', port: 47610 }, code: 'K7P-4QD' }],
			message: 'Teacher moved to a different address. Choose it again.',
			selected: '',
			refreshed: true,
		});
	});

	test('Install and Open installs an official extension and shows its new status', async () => {
		const { container, backend, open } = setup();
		open();
		await goTo(container, 3);
		const card = () => query(container, '.lco-account-card[data-kind="claude-code"]')!;
		const before = { status: card().querySelector('.lco-not-installed')?.textContent, button: card().querySelector('.lco-btn')?.textContent };
		card().querySelector<HTMLElement>('.lco-btn')!.click();
		const busy = { text: card().querySelector('.lco-busy')?.textContent, disabled: [...container.querySelectorAll('.lco-account-card .lco-btn')].map(button => button.getAttribute('aria-disabled')) };
		await timeout(0);
		await timeout(0);
		assert.deepStrictEqual({
			before,
			busy,
			after: { status: card().querySelector('.lco-installed')?.textContent, button: card().querySelector('.lco-btn')?.textContent, message: card().querySelector('.lco-message')?.textContent, busy: !!card().querySelector('.lco-busy') },
			calls: backend.calls,
		}, {
			before: { status: 'Not Installed', button: 'Install and Open' },
			busy: { text: 'Installing…', disabled: ['true', 'true'] },
			after: { status: 'Installed', button: 'Open', message: 'Claude Code is ready. Sign in inside it to start.', busy: false },
			calls: [{ connectExtension: 'claude-code' }],
		});
	});

	test('an install still running shows its message and refreshes the state on return and Check Again', async () => {
		const observed = [];
		for (const result of [{ ok: false, pending: true }, { ok: false, message: 'Still installing…' }]) {
			const { container, backend, open } = setup();
			open();
			await goTo(container, 3);
			backend.connectResult = result;
			const card = () => query(container, '.lco-account-card[data-kind="codex"]')!;
			card().querySelector<HTMLElement>('.lco-btn')!.click();
			await timeout(0);
			await timeout(0);
			const message = card().querySelector('.lco-message')?.textContent;
			const afterConnect = backend.getStateCalls;
			query(container, '.lco-footer-right .lco-btn-secondary')!.click();
			next(container);
			await timeout(0);
			const afterReturn = backend.getStateCalls;
			card().querySelector<HTMLElement>('.lco-account-check-again')!.click();
			await timeout(0);
			observed.push({ message, button: card().querySelector('.lco-account-button')?.textContent, refreshedOnReturn: afterReturn > afterConnect, refreshedOnCheckAgain: backend.getStateCalls > afterReturn });
		}
		assert.deepStrictEqual(observed, [
			{ message: 'Still installing. It will appear in the side bar when the download finishes.', button: 'Install and Open', refreshedOnReturn: true, refreshedOnCheckAgain: true },
			{ message: 'Still installing…', button: 'Install and Open', refreshedOnReturn: true, refreshedOnCheckAgain: true },
		]);
	});

	test('saving an API key sends it, clears the input and shows the result', async () => {
		const observed = [];
		for (const result of [{ kind: 'ok' as const }, { kind: 'rejected' as const }]) {
			const { container, backend, open } = setup();
			const modal = open();
			await goTo(container, 3);
			backend.setApiKeyResult = result;
			const row = () => query(container, '.lco-key-row[data-provider="anthropic"]')!;
			const input = row().querySelector<HTMLInputElement>('.lco-key-input')!;
			const attributes = { type: input.type, autocomplete: input.autocomplete, spellcheck: input.spellcheck };
			input.value = ' sk-ant-test ';
			input.dispatchEvent(new Event('input'));
			keydown(input, 'Enter', 13);
			keydown(row().querySelector<HTMLInputElement>('.lco-key-input')!, 'Enter', 13); // ignored while saving
			await timeout(0);
			await timeout(0);
			const after = row().querySelector<HTMLInputElement>('.lco-key-input')!;
			observed.push({
				attributes,
				value: after.value,
				placeholder: after.placeholder,
				saved: !!row().querySelector('.lco-key-saved'),
				message: row().querySelector('.lco-message')?.textContent,
				calls: backend.calls,
			});
			modal.close(false);
		}
		const attributes = { type: 'password', autocomplete: 'off', spellcheck: false };
		assert.deepStrictEqual(observed, [
			{ attributes, value: '', placeholder: 'Saved. Enter a new key to replace it', saved: true, message: 'Key saved and checked', calls: [{ setApiKey: 'anthropic', key: 'sk-ant-test' }, { didClose: { completed: false, installedModel: false } }] },
			{ attributes, value: '', placeholder: 'Paste your Anthropic API key', saved: false, message: 'The key was rejected', calls: [{ setApiKey: 'anthropic', key: 'sk-ant-test' }, { didClose: { completed: false, installedModel: false } }] },
		]);
	});

	test('extension-backed steps show unavailable and Ollama-missing states', async () => {
		const observed = [];
		for (const state of ['unavailable' as const, createState({ ollamaRunning: false })]) {
			const { container, open } = setup(state);
			const modal = open();
			await goTo(container, 2);
			observed.push({
				unavailable: !!query(container, '.lco-unavailable'),
				ollamaMissing: !!query(container, '.lco-ollama-missing'),
				installEnabled: [...container.querySelectorAll<HTMLButtonElement>('.lco-model .lco-btn')].filter(button => !button.disabled).length,
			});
			modal.close(false);
		}
		assert.deepStrictEqual(observed, [
			{ unavailable: true, ollamaMissing: false, installEnabled: 0 },
			{ unavailable: false, ollamaMissing: true, installEnabled: 0 },
		]);
	});

	test('the accounts step shows the unavailable state without the extension', async () => {
		const { container, backend, open } = setup('unavailable');
		const modal = open();
		await goTo(container, 3);
		const observed = { step: stepId(container), unavailable: !!query(container, '.lco-unavailable'), cards: container.querySelectorAll('.lco-account-card').length, keys: container.querySelectorAll('.lco-key-input').length };
		modal.close(false);
		assert.deepStrictEqual({ observed, calls: backend.calls }, {
			observed: { step: 'accounts', unavailable: true, cards: 0, keys: 0 },
			calls: [{ didClose: { completed: false, installedModel: false } }],
		});
	});
});
