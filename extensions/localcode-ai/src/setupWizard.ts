/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { LocalModelInstaller } from './localInstaller';
import { LocalModelService } from './modelService';
import { OnlineModelService } from './onlineModels';
import { explanationLanguage, languageForDisplayCode } from './models/language';

/** What the setup wizard needs. */
export interface SetupDeps {
	readonly context: vscode.ExtensionContext;
	readonly service: LocalModelService;
	readonly online: OnlineModelService;
	readonly installer: LocalModelInstaller;
}

const SETUP_SHOWN_KEY = 'localcode.setupShown';
const OFFER_DELAY_MS = 3000;

const LANGUAGES = ['English', 'Urdu', 'Hindi', 'Bengali', 'Arabic', 'Spanish', 'Portuguese', 'French', 'Indonesian', 'Turkish', 'Chinese'];

/** Same consent text as the `localcode.online.enable` command. */
/** Consent text shown before free online models are turned on. */
export const ONLINE_CONSENT = 'Your prompts and the code you share with chat will be sent to free online providers (Pollinations without an account; OpenRouter, Groq and Google Gemini if you add a free key). Free services may log requests. Local models keep working, and you can turn this off at any time.';

type StepId = 'language' | 'online' | 'power' | 'bandwidth' | 'learn' | 'install';
const STEP_ORDER: readonly StepId[] = ['language', 'online', 'power', 'bandwidth', 'learn', 'install'];

type StepOutcome = 'next' | 'back' | 'cancel';

interface Choice<T> extends vscode.QuickPickItem {
	readonly value: T;
}

type PickResult<T> = { readonly kind: 'picked'; readonly value: T } | { readonly kind: 'back' } | { readonly kind: 'cancel' };

interface Bandwidth {
	readonly enabled: boolean;
	readonly limitMB: number;
}

function config(): vscode.WorkspaceConfiguration {
	return vscode.workspace.getConfiguration('localcode');
}

async function save(key: string, value: string | number | boolean): Promise<void> {
	await config().update(key, value, vscode.ConfigurationTarget.Global);
}

/** Shows one wizard step as a QuickPick with the current value preselected. */
async function pick<T>(title: string, placeholder: string, items: readonly Choice<T>[], isCurrent: (value: T) => boolean, canGoBack: boolean): Promise<PickResult<T>> {
	const disposables: vscode.Disposable[] = [];
	try {
		return await new Promise<PickResult<T>>(resolve => {
			const quickPick = vscode.window.createQuickPick<Choice<T>>();
			disposables.push(quickPick);
			quickPick.title = title;
			quickPick.placeholder = placeholder;
			quickPick.items = items;
			quickPick.buttons = canGoBack ? [vscode.QuickInputButtons.Back] : [];
			const current = items.find(i => isCurrent(i.value));
			if (current) {
				quickPick.activeItems = [current];
			}
			disposables.push(
				quickPick.onDidAccept(() => {
					const selected = quickPick.selectedItems[0] ?? quickPick.activeItems[0];
					if (selected) {
						resolve({ kind: 'picked', value: selected.value });
					}
				}),
				quickPick.onDidTriggerButton(button => {
					if (button === vscode.QuickInputButtons.Back) {
						resolve({ kind: 'back' });
					}
				}),
				quickPick.onDidHide(() => resolve({ kind: 'cancel' })),
			);
			quickPick.show();
		});
	} finally {
		disposables.forEach(d => d.dispose());
	}
}

/** Set Up LocalCode: language, online models, battery mode, low bandwidth, Learn mode, model install. */
export async function runSetupWizard(deps: SetupDeps): Promise<void> {
	await deps.context.globalState.update(SETUP_SHOWN_KEY, true);
	await deps.service.whenReady();
	const needsModel = !deps.service.models.length;
	let installRequested = false;

	const visibleSteps = () => STEP_ORDER.filter(id => (id !== 'bandwidth' || deps.online.enabled) && (id !== 'install' || needsModel));

	const runStep = async (id: StepId, title: string, canGoBack: boolean): Promise<StepOutcome> => {
		const done = async <T>(result: PickResult<T>, apply: (value: T) => Promise<void>): Promise<StepOutcome> => {
			if (result.kind !== 'picked') {
				return result.kind;
			}
			await apply(result.value);
			return 'next';
		};

		switch (id) {
			case 'language': {
				const detected = languageForDisplayCode(vscode.env.language) ?? 'English';
				const items: Choice<string>[] = [
					{ label: 'Auto', description: `Follow VS Code's display language (${detected})`, value: 'auto' },
					...LANGUAGES.map(name => ({ label: name, value: name })),
				];
				const result = await pick(title, 'Which language should AI explanations be written in? Code stays in English.', items, v => v === config().get<string>('explanationLanguage', 'auto'), canGoBack);
				return done(result, v => save('explanationLanguage', v));
			}
			case 'online': {
				const items: Choice<boolean>[] = [
					{ label: 'Use Online Models', description: 'free, stronger models when you are online', detail: ONLINE_CONSENT, value: true },
					{ label: 'Local Only', description: 'everything stays on this computer', value: false },
				];
				const result = await pick(title, 'Use free online models as well as local ones?', items, v => v === deps.online.enabled, canGoBack);
				return done(result, async enable => {
					if (enable !== deps.online.enabled) {
						await save('online.enabled', enable);
						if (enable) {
							deps.online.refresh(true).catch(() => undefined);
						}
					}
				});
			}
			case 'power': {
				const items: Choice<string>[] = [
					{ label: 'Auto (Recommended)', description: 'save power on battery, when hot, or when memory is low', value: 'auto' },
					{ label: 'Always Save Power', description: 'smaller models and lighter Tab completions', value: 'on' },
					{ label: 'Off', description: 'always use the full models', value: 'off' },
				];
				const result = await pick(title, 'Battery and heat mode', items, v => v === config().get<string>('powerSaving', 'auto'), canGoBack);
				return done(result, v => save('powerSaving', v));
			}
			case 'bandwidth': {
				const items: Choice<Bandwidth>[] = [
					{ label: 'No', value: { enabled: false, limitMB: 0 } },
					{ label: 'Yes, No Daily Limit', description: 'send less data per request', value: { enabled: true, limitMB: 0 } },
					...[50, 20, 10].map(limitMB => ({ label: `Yes, ${limitMB} MB a Day`, description: 'local models keep working after the limit', value: { enabled: true, limitMB } })),
				];
				const enabled = config().get<boolean>('lowBandwidth.enabled', false);
				const limit = config().get<number>('lowBandwidth.dailyLimitMB', 0);
				const result = await pick(title, 'Is your internet slow or limited?', items, v => v.enabled === enabled && (!enabled || v.limitMB === limit), canGoBack);
				return done(result, async v => {
					await save('lowBandwidth.enabled', v.enabled);
					await save('lowBandwidth.dailyLimitMB', v.limitMB);
				});
			}
			case 'learn': {
				const items: Choice<boolean>[] = [
					{ label: 'Normal Answers', description: 'complete answers and code changes', value: false },
					{ label: 'I\'m Learning: Hints, Not Answers', description: 'Learn mode: guiding questions and hints, no finished solutions', value: true },
				];
				const result = await pick(title, 'How do you want help?', items, v => v === config().get<boolean>('learnMode.enabled', false), canGoBack);
				return done(result, v => save('learnMode.enabled', v));
			}
			case 'install': {
				const items: Choice<boolean>[] = [
					{ label: 'Install a Free Local Model', description: 'chosen to suit this computer, works offline', value: true },
					{ label: 'Not Now', value: false },
				];
				const result = await pick(title, 'No local models found on this computer', items, v => v === true, canGoBack);
				return done(result, async v => {
					installRequested = v;
				});
			}
		}
	};

	const history: StepId[] = [];
	let current: StepId | undefined = STEP_ORDER[0];
	while (current) {
		const visible = visibleSteps();
		const title = `Set Up LocalCode (${visible.indexOf(current) + 1}/${visible.length})`;
		const outcome = await runStep(current, title, history.length > 0);
		if (outcome === 'cancel') {
			return; // choices made so far are already saved
		}
		if (outcome === 'back') {
			current = history.pop();
			continue;
		}
		history.push(current);
		const after: readonly StepId[] = visibleSteps();
		current = after[after.indexOf(current) + 1];
	}

	vscode.window.showInformationMessage(summary(deps));
	if (installRequested) {
		await deps.installer.pickAndInstall();
	}
}

function summary(deps: SetupDeps): string {
	const cfg = config();
	const language = explanationLanguage(cfg.get<string>('explanationLanguage', 'auto'), vscode.env.language);
	const power: Record<string, string> = { auto: 'automatic power saving', on: 'always saving power', off: 'power saving off' };
	const parts = [
		`explanations in ${language}`,
		deps.online.enabled ? 'free online models on' : 'local models only',
		power[cfg.get<string>('powerSaving', 'auto')] ?? 'automatic power saving',
		cfg.get<boolean>('learnMode.enabled', false) ? 'Learn mode on' : 'normal answers',
	];
	return `LocalCode is set up: ${parts.join(', ')}. Run "Set Up LocalCode" again any time to change this.`;
}

/** On first start, offer the setup wizard once (replaces the separate install and online prompts). */
export async function offerSetupOnce(deps: SetupDeps): Promise<void> {
	const { context } = deps;
	if (context.globalState.get<boolean>(SETUP_SHOWN_KEY)) {
		return;
	}
	await new Promise<void>(resolve => setTimeout(resolve, OFFER_DELAY_MS));
	if (context.globalState.get<boolean>(SETUP_SHOWN_KEY)) {
		return; // set up from the walkthrough or the command meanwhile
	}
	await context.globalState.update(SETUP_SHOWN_KEY, true);
	const setUp = 'Set Up';
	const later = 'Later';
	const choice = await vscode.window.showInformationMessage('Welcome to LocalCode. Set it up in one minute: language, online models, battery and more.', setUp, later);
	if (choice === setUp) {
		await runSetupWizard(deps);
		return;
	}
	// Dismissed or later: still offer a free local model once if there is none.
	await deps.installer.suggestIfNoModels(context);
}
