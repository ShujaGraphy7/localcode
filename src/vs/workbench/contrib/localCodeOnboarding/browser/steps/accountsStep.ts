/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, EventType } from '../../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../../base/browser/keyboardEvent.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { KeyCode } from '../../../../../base/common/keyCodes.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { IApiKeyProvider, IConnectExtensionKind, IConnectExtensionResult, IOnboardingAccounts, ISetApiKeyOutcome } from '../../common/localCodeOnboarding.js';
import { ILocalCodeOnboardingStep, IOnboardingStepContext, LocalCodeOnboardingStepId } from './stepContext.js';
import { renderBackendState, renderBusy, renderButton, renderMessage, renderSection, renderSwitch, setButtonBusy } from './stepWidgets.js';

const NO_ACCOUNTS: IOnboardingAccounts = { claudeCode: false, codex: false, anthropicKey: false, openaiKey: false };

interface IExtensionCard {
	readonly kind: IConnectExtensionKind;
	readonly name: string;
	readonly description: string;
	readonly installed: boolean;
}

interface IApiKeyRow {
	readonly provider: IApiKeyProvider;
	readonly label: string;
	readonly placeholder: string;
	readonly saved: boolean;
}

/** Renders an icon and a text, so the status does not rely on color alone. */
function renderStatus(container: HTMLElement, className: string, icon: ThemeIcon, text: string): HTMLElement {
	const status = append(container, $(`span.${className}`));
	const iconEl = append(status, $('span'));
	iconEl.setAttribute('aria-hidden', 'true');
	iconEl.appendChild(renderIcon(icon));
	append(status, $('span')).textContent = text;
	return status;
}

function apiKeyResultMessage(outcome: ISetApiKeyOutcome): { readonly text: string; readonly error: boolean } {
	switch (outcome.kind) {
		case 'ok':
			return { text: localize('lco.accounts.keyOk', "Key saved and checked"), error: false };
		case 'rejected':
			return { text: localize('lco.accounts.keyRejected', "The key was rejected"), error: true };
		case 'unverified':
			return { text: localize('lco.accounts.keyUnverified', "Key saved; it couldn't be checked right now"), error: false };
		case 'failed':
			return { text: localize('lco.accounts.keyFailed', "Couldn't save the key. LocalCode AI isn't responding."), error: true };
	}
}

function connectResultMessage(card: IExtensionCard, result: IConnectExtensionResult): { readonly text: string; readonly error: boolean; readonly checkAgain?: boolean } {
	if (result.ok) {
		return { text: localize('lco.accounts.connected', "{0} is ready. Sign in inside it to start.", card.name), error: false };
	}
	if (result.pending) {
		// The core stopped waiting; the download may still be running.
		return { text: localize('lco.accounts.stillInstalling', "Still installing. It will appear in the side bar when the download finishes."), error: false, checkAgain: true };
	}
	if (result.message) {
		return { text: result.message, error: true, checkAgain: true };
	}
	return { text: localize('lco.accounts.connectFailed', "Couldn't install or open {0}. Check the Extensions view and try again.", card.name), error: true, checkAgain: true };
}

/** Step 4: the official Claude Code and Codex extensions, and paid API keys. */
export const accountsStep: ILocalCodeOnboardingStep = {
	id: LocalCodeOnboardingStepId.Accounts,
	needsBackend: true,
	title: () => localize('lco.accounts.title', "Your AI Accounts"),
	subtitle: () => localize('lco.accounts.subtitle', "Use Claude Code and Codex with your own accounts, or add API keys for Claude and OpenAI models in LocalCode chat."),
	render(container: HTMLElement, context: IOnboardingStepContext): void {
		if (!renderBackendState(container, context) || context.backendState.kind !== 'ready') {
			return;
		}
		// An older extension does not report accounts: show everything as not set up.
		const accounts = context.backendState.state.accounts ?? NO_ACCOUNTS;

		const grid = append(container, $('.lco-account-grid'));
		grid.setAttribute('role', 'list');
		const cards: IExtensionCard[] = [
			{ kind: 'claude-code', name: localize('lco.accounts.claudeCode', "Claude Code"), description: localize('lco.accounts.claudeCodeDescription', "Installs Anthropic's official Claude Code extension from Open VSX. Sign in with your Claude account inside it."), installed: accounts.claudeCode },
			{ kind: 'codex', name: localize('lco.accounts.codex', "Codex"), description: localize('lco.accounts.codexDescription', "Installs OpenAI's official Codex extension from Open VSX. Sign in with your ChatGPT account inside it."), installed: accounts.codex },
		];
		for (const card of cards) {
			renderExtensionCard(grid, context, card);
		}

		renderSection(container, localize('lco.accounts.keys', "API Keys (Paid, Your Account)"));
		const rows: IApiKeyRow[] = [
			{ provider: 'anthropic', label: localize('lco.accounts.anthropicKey', "Anthropic API Key (Claude models)"), placeholder: localize('lco.accounts.anthropicPlaceholder', "Paste your Anthropic API key"), saved: accounts.anthropicKey },
			{ provider: 'openai', label: localize('lco.accounts.openaiKey', "OpenAI API Key (GPT models)"), placeholder: localize('lco.accounts.openaiPlaceholder', "Paste your OpenAI API key"), saved: accounts.openaiKey },
		];
		const keys = append(container, $('.lco-key-list'));
		for (const row of rows) {
			renderApiKeyRow(keys, context, row);
		}
		renderSwitch(container, context, {
			label: localize('lco.accounts.askBeforePaid', "Ask Before Using Paid Models"),
			description: localize('lco.accounts.askBeforePaidDescription', "LocalCode uses local models first, then free online models, and your API keys only as the last resort. It asks before each chat message that would use them and suggests free models instead."),
			checked: context.settings.askBeforePaid,
			onChange: askBeforePaid => context.applySettings({ askBeforePaid }),
		});

		append(container, $('p.lco-consent.lco-accounts-privacy')).textContent = localize('lco.accounts.privacy', "With an API key, your prompts and code go to Anthropic or OpenAI under your account and are billed to it. The extensions run on their own and send data to their providers.");
	},
};

function renderExtensionCard(grid: HTMLElement, context: IOnboardingStepContext, card: IExtensionCard): void {
	const session = context.session;
	const element = append(grid, $('.lco-account-card'));
	element.setAttribute('role', 'listitem');
	element.dataset.kind = card.kind;

	const header = append(element, $('.lco-account-header'));
	append(header, $('span.lco-account-name')).textContent = card.name;
	if (card.installed) {
		renderStatus(header, 'lco-installed', Codicon.passFilled, localize('lco.accounts.installed', "Installed"));
	} else {
		renderStatus(header, 'lco-not-installed', Codicon.circleLarge, localize('lco.accounts.notInstalled', "Not Installed"));
	}
	append(element, $('span.lco-choice-description')).textContent = card.description;

	const busyText = card.installed ? localize('lco.accounts.opening', "Opening…") : localize('lco.accounts.installing', "Installing…");
	const connect = async () => {
		if (session.connectBusy) {
			return;
		}
		session.connectBusy = card.kind;
		session.connectMessages[card.kind] = undefined;
		context.rerender();
		context.alert(busyText);
		const result = await context.backend.connectExtension(card.kind);
		session.connectBusy = undefined;
		session.connectPending = !result.ok;
		session.connectMessages[card.kind] = connectResultMessage(card, result);
		const message = session.connectMessages[card.kind]!;
		context.alert(message.text);
		context.refreshState();
	};
	const button = renderButton(element, context, card.installed ? localize('lco.accounts.open', "Open") : localize('lco.accounts.installAndOpen', "Install and Open"), card.installed ? 'secondary' : 'primary', () => void connect());
	button.classList.add('lco-account-button');
	button.setAttribute('aria-label', card.installed
		? localize('lco.accounts.openAria', "Open {0}", card.name)
		: localize('lco.accounts.installAndOpenAria', "Install and Open {0}", card.name));
	setButtonBusy(button, session.connectBusy !== undefined);
	if (session.connectBusy === card.kind) {
		renderBusy(element, busyText);
	}
	const message = session.connectMessages[card.kind];
	renderMessage(element, message);
	if (message?.checkAgain && session.connectBusy === undefined) {
		renderButton(element, context, localize('lco.checkAgain', "Check Again"), 'secondary', () => {
			session.connectPending = false;
			context.refreshState();
		}).classList.add('lco-account-check-again');
	}
}

function renderApiKeyRow(list: HTMLElement, context: IOnboardingStepContext, row: IApiKeyRow): void {
	const session = context.session;
	const element = append(list, $('.lco-key-row'));
	element.dataset.provider = row.provider;

	const header = append(element, $('.lco-key-header'));
	append(header, $('span.lco-key-label')).textContent = row.label;
	if (row.saved) {
		renderStatus(header, 'lco-installed.lco-key-saved', Codicon.passFilled, localize('lco.accounts.saved', "Saved"));
	}

	const form = append(element, $('.lco-key-form'));
	const input = context.registerFocusable(append(form, $<HTMLInputElement>('input.lco-input.lco-key-input')));
	input.type = 'password';
	input.autocomplete = 'off';
	input.spellcheck = false;
	input.value = session.apiKeyDrafts[row.provider];
	input.placeholder = row.saved ? localize('lco.accounts.savedPlaceholder', "Saved. Enter a new key to replace it") : row.placeholder;
	input.setAttribute('aria-label', row.label);
	context.store.add(addDisposableListener(input, EventType.INPUT, () => { session.apiKeyDrafts[row.provider] = input.value; }));

	const save = async () => {
		if (session.apiKeyBusy) {
			return;
		}
		const key = session.apiKeyDrafts[row.provider].trim();
		if (!key) {
			const empty = { text: localize('lco.accounts.keyEmpty', "Enter a key first."), error: true };
			session.apiKeyMessages[row.provider] = empty;
			context.alert(empty.text);
			context.rerender();
			return;
		}
		// Clear the key from the input and the session as soon as it is sent.
		session.apiKeyDrafts[row.provider] = '';
		input.value = '';
		session.apiKeyBusy = row.provider;
		session.apiKeyMessages[row.provider] = undefined;
		context.rerender();
		const outcome = await context.backend.setApiKey(row.provider, key);
		session.apiKeyBusy = undefined;
		const message = apiKeyResultMessage(outcome);
		session.apiKeyMessages[row.provider] = message;
		context.alert(message.text);
		if (outcome.kind === 'ok' || outcome.kind === 'unverified') {
			// Shows the Saved badge.
			context.refreshState();
		} else {
			context.rerenderStep();
		}
	};
	const button = renderButton(form, context, localize('lco.accounts.save', "Save"), 'secondary', () => void save());
	button.setAttribute('aria-label', localize('lco.accounts.saveAria', "Save {0}", row.label));
	setButtonBusy(button, session.apiKeyBusy !== undefined);
	context.store.add(addDisposableListener(input, EventType.KEY_DOWN, e => {
		if (new StandardKeyboardEvent(e).keyCode === KeyCode.Enter) {
			e.preventDefault();
			void save();
		}
	}));
	if (session.apiKeyBusy === row.provider) {
		renderBusy(element, localize('lco.accounts.savingKey', "Saving and checking the key…"));
	}
	renderMessage(element, session.apiKeyMessages[row.provider]);
}
