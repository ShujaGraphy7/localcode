/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { IApiKeyProvider, IOnboardingAccounts, normalizeApiKey } from './models/onboarding';
import { ONLINE_PROVIDERS } from './models/online';
import { OnlineModelService } from './onlineModels';

/** An official extension LocalCode can connect: Anthropic's Claude Code or OpenAI's Codex. */
export type OfficialExtensionKind = 'claude-code' | 'codex';

interface OfficialExtension {
	/** Extension id on Open VSX. */
	readonly id: string;
	/** Plain-text name, e.g. "Anthropic's official Claude Code extension". */
	readonly description: string;
	/** The account the user signs in with inside the extension. */
	readonly account: string;
	/** Commands known to open the extension's chat; used only when the extension contributes them. */
	readonly preferredCommands: readonly string[];
}

const OFFICIAL_EXTENSIONS: Readonly<Record<OfficialExtensionKind, OfficialExtension>> = {
	'claude-code': {
		id: 'Anthropic.claude-code',
		description: vscode.l10n.t("Anthropic's official Claude Code extension"),
		account: vscode.l10n.t('Claude account'),
		preferredCommands: ['claude-vscode.sidebar.open', 'claude-vscode.editor.open'],
	},
	'codex': {
		id: 'openai.chatgpt',
		description: vscode.l10n.t("OpenAI's official Codex extension"),
		account: vscode.l10n.t('ChatGPT account'),
		preferredCommands: ['chatgpt.openSidebar'],
	},
};

/** Where to create a paid key when the provider spec has no `keyUrl`. */
const KEY_URLS: Readonly<Record<IApiKeyProvider, string>> = {
	anthropic: 'https://console.anthropic.com/settings/keys',
	openai: 'https://platform.openai.com/api-keys',
};

const PROVIDER_LABELS: Readonly<Record<IApiKeyProvider, string>> = {
	anthropic: 'Anthropic',
	openai: 'OpenAI',
};

/** Longest `connect` waits for an install (download plus the extension host picking it up). */
const CONNECT_TIMEOUT_MS = 150_000;

interface ContributedCommand { readonly command?: unknown; readonly title?: unknown }

/** Picks the command that opens an extension's chat, from its `contributes.commands`. */
function findOpenCommand(contributes: Record<string, unknown>, preferred: readonly string[]): string | undefined {
	const commands = (Array.isArray(contributes.commands) ? contributes.commands as ContributedCommand[] : [])
		.filter((c): c is { command: string; title?: unknown } => typeof c?.command === 'string');
	const ids = commands.map(c => c.command);
	const known = preferred.find(id => ids.includes(id));
	if (known) {
		return known;
	}
	const opens = /\b(open|show|focus)\b/i;
	const surface = /(sidebar|side bar|panel|view|chat)/i;
	const text = (c: { command: string; title?: unknown }) => `${c.command.replace(/[.\-_]/g, ' ')} ${typeof c.title === 'string' ? c.title : ''}`;
	return commands.find(c => opens.test(text(c)) && /sidebar|side bar/i.test(text(c)))?.command
		?? commands.find(c => opens.test(text(c)) && surface.test(text(c)))?.command;
}

/** The first view container the extension contributes (activity bar, secondary side bar or panel). */
function findViewContainer(contributes: Record<string, unknown>): string | undefined {
	const containers = contributes.viewsContainers;
	if (typeof containers !== 'object' || containers === null) {
		return undefined;
	}
	for (const location of ['activitybar', 'secondarySidebar', 'panel']) {
		const list = (containers as Record<string, unknown>)[location];
		const first = Array.isArray(list) ? list.find(c => typeof c?.id === 'string') : undefined;
		if (first) {
			return first.id;
		}
	}
	return undefined;
}

/**
 * Connects Anthropic's official Claude Code extension and OpenAI's official Codex extension
 * (installed from Open VSX; users sign in through the vendors' own screens), and shows the
 * AI Accounts menu, which also covers the paid Anthropic and OpenAI API keys.
 */
export class AiAccounts implements vscode.Disposable {
	private readonly emitter = new vscode.EventEmitter<void>();
	readonly onDidChange = this.emitter.event;
	private readonly disposables: vscode.Disposable[] = [];
	private installed: Record<OfficialExtensionKind, boolean>;
	private keys: Record<IApiKeyProvider, boolean> = { anthropic: false, openai: false };

	constructor(private readonly online: OnlineModelService, private readonly log: vscode.LogOutputChannel) {
		this.installed = { 'claude-code': this.isInstalled('claude-code'), 'codex': this.isInstalled('codex') };
		this.disposables.push(
			this.emitter,
			vscode.extensions.onDidChange(() => {
				const now = { 'claude-code': this.isInstalled('claude-code'), 'codex': this.isInstalled('codex') };
				if (now['claude-code'] !== this.installed['claude-code'] || now.codex !== this.installed.codex) {
					this.installed = now;
					this.emitter.fire();
				}
			}),
			// Keys saved elsewhere (provider manager) reload the online models.
			online.onDidChangeModels(() => this.refreshKeys()),
		);
		void this.refreshKeys();
	}

	/** What is connected now; API keys as last read from the secrets store. */
	get status(): IOnboardingAccounts {
		return { claudeCode: this.installed['claude-code'], codex: this.installed.codex, anthropicKey: this.keys.anthropic, openaiKey: this.keys.openai };
	}

	/** Whether the official extension is installed. */
	isInstalled(kind: OfficialExtensionKind): boolean {
		return !!this.getExtension(kind);
	}

	private getExtension(kind: OfficialExtensionKind): vscode.Extension<unknown> | undefined {
		const id = OFFICIAL_EXTENSIONS[kind].id;
		return vscode.extensions.getExtension(id) ?? vscode.extensions.all.find(e => e.id.toLowerCase() === id.toLowerCase());
	}

	/**
	 * Installs the official extension if needed, then opens its chat view. Asks first unless
	 * `confirm` is false (the onboarding shows its own consent); without confirmation it shows no UI.
	 */
	async connect(kind: OfficialExtensionKind, options?: { confirm?: boolean }): Promise<{ ok: boolean; message?: string }> {
		const interactive = options?.confirm !== false;
		const result = await this.doConnect(kind, interactive);
		if (interactive && !result.ok && result.message) {
			vscode.window.showWarningMessage(result.message);
		}
		return result;
	}

	private async doConnect(kind: OfficialExtensionKind, interactive: boolean): Promise<{ ok: boolean; message?: string }> {
		const official = OFFICIAL_EXTENSIONS[kind];
		let extension = this.getExtension(kind);
		if (!extension) {
			if (interactive) {
				const install = vscode.l10n.t('Install');
				const choice = await vscode.window.showInformationMessage(
					vscode.l10n.t("Install {0} from Open VSX? You'll sign in with your {1} inside it.", official.description, official.account),
					{ modal: true },
					install,
				);
				if (choice !== install) {
					return { ok: false };
				}
			}
			this.log.info(`AI Accounts: installing ${official.id} from Open VSX`);
			// One budget for the download and for the extension to appear. After a timeout nothing is
			// opened later, so the view never pops up unexpectedly.
			const stillInstalling = { ok: false, message: vscode.l10n.t('Still installing. It will appear in the side bar when the download finishes.') };
			const installed = this.waitForInstall(kind, CONNECT_TIMEOUT_MS);
			let timer: ReturnType<typeof setTimeout> | undefined;
			const timeout = new Promise<'timeout'>(resolve => { timer = setTimeout(() => resolve('timeout'), CONNECT_TIMEOUT_MS); });
			try {
				const install = Promise.resolve(vscode.commands.executeCommand('workbench.extensions.installExtension', official.id)).then(() => 'installed' as const);
				if (await Promise.race([install, timeout]) === 'timeout') {
					installed.cancel();
					this.log.warn(`AI Accounts: installing ${official.id} is taking longer than ${CONNECT_TIMEOUT_MS / 1000} s`);
					return stillInstalling;
				}
			} catch (e) {
				installed.cancel();
				this.log.warn(`AI Accounts: installing ${official.id} failed: ${e instanceof Error ? e.message : String(e)}`);
				return { ok: false, message: vscode.l10n.t("Couldn't install {0}. Check your internet connection and try again.", official.description) };
			} finally {
				clearTimeout(timer);
			}
			// `waitForInstall` started with the same budget, so this wait ends by the deadline too.
			extension = await installed.promise;
			if (!extension) {
				return stillInstalling;
			}
		}
		return this.open(kind, extension);
	}

	/** Resolves with the extension once the extension host reports it, or `undefined` after `timeoutMs`. */
	private waitForInstall(kind: OfficialExtensionKind, timeoutMs: number): { promise: Promise<vscode.Extension<unknown> | undefined>; cancel: () => void } {
		let cancel = () => { };
		const promise = new Promise<vscode.Extension<unknown> | undefined>(resolve => {
			const done = (value: vscode.Extension<unknown> | undefined) => {
				clearTimeout(timer);
				listener.dispose();
				resolve(value);
			};
			const listener = vscode.extensions.onDidChange(() => {
				const extension = this.getExtension(kind);
				if (extension) {
					done(extension);
				}
			});
			const timer = setTimeout(() => done(this.getExtension(kind)), timeoutMs);
			cancel = () => done(undefined);
			const already = this.getExtension(kind);
			if (already) {
				done(already);
			}
		});
		return { promise, cancel };
	}

	private async open(kind: OfficialExtensionKind, extension: vscode.Extension<unknown>): Promise<{ ok: boolean; message?: string }> {
		const official = OFFICIAL_EXTENSIONS[kind];
		const pkg = extension.packageJSON as { contributes?: unknown } | undefined;
		const contributes = typeof pkg?.contributes === 'object' && pkg.contributes !== null ? pkg.contributes as Record<string, unknown> : {};
		const command = findOpenCommand(contributes, official.preferredCommands);
		const container = findViewContainer(contributes);
		const attempts = [command, container ? `workbench.view.extension.${container}` : undefined].filter((c): c is string => !!c);
		for (const attempt of attempts) {
			try {
				await vscode.commands.executeCommand(attempt);
				return { ok: true, message: vscode.l10n.t('Opened {0}. Sign in with your {1} there.', official.description, official.account) };
			} catch (e) {
				this.log.warn(`AI Accounts: ${attempt} failed: ${e instanceof Error ? e.message : String(e)}`);
			}
		}
		return { ok: true, message: vscode.l10n.t('{0} is installed. Open it from its icon in the side bar and sign in with your {1}.', official.description, official.account) };
	}

	/** Whether a paid API key is saved for `provider`. */
	async hasApiKey(provider: IApiKeyProvider): Promise<boolean> {
		return !!(await this.online.getKey(provider));
	}

	/** Checks and saves a paid API key. The key is never logged. */
	async setApiKey(provider: IApiKeyProvider, key: string): Promise<{ kind: 'ok' | 'rejected' | 'unverified' }> {
		const normalized = normalizeApiKey(key);
		if (!normalized) {
			return { kind: 'rejected' };
		}
		const spec = ONLINE_PROVIDERS.find(p => p.id === provider);
		const check = spec ? await this.online.checkKey(spec, normalized) : 'unknown';
		if (check === 'rejected') {
			this.log.info(`AI Accounts: ${PROVIDER_LABELS[provider]} rejected the API key`);
			return { kind: 'rejected' };
		}
		await this.online.setKey(provider, normalized);
		this.log.info(`AI Accounts: ${PROVIDER_LABELS[provider]} API key saved (${check === 'ok' ? 'verified' : 'not verified'})`);
		if (!this.online.isProviderEnabled(provider)) {
			// A saved key means the user wants this provider: turn it back on (as Manage Providers does).
			await this.online.setProviderEnabled(provider, true);
		}
		await this.refreshKeys();
		this.online.refresh(true).catch(() => undefined);
		return { kind: check === 'ok' ? 'ok' : 'unverified' };
	}

	private async refreshKeys(): Promise<void> {
		const [anthropic, openai] = await Promise.all([this.hasApiKey('anthropic'), this.hasApiKey('openai')]);
		if (anthropic !== this.keys.anthropic || openai !== this.keys.openai) {
			this.keys = { anthropic, openai };
			this.emitter.fire();
		}
	}

	private async promptForKey(provider: IApiKeyProvider): Promise<void> {
		const label = PROVIDER_LABELS[provider];
		const url = ONLINE_PROVIDERS.find(p => p.id === provider)?.keyUrl ?? KEY_URLS[provider];
		const key = await vscode.window.showInputBox({
			title: vscode.l10n.t('{0} API Key', label),
			prompt: vscode.l10n.t('Create a key at {0}, then paste it here. Requests use your {1} account and are billed to it.', url, label),
			password: true,
			ignoreFocusOut: true,
			validateInput: v => v.trim() && /\s/.test(v.trim()) ? vscode.l10n.t('A key has no spaces.') : undefined,
		});
		if (!key?.trim()) {
			return;
		}
		const result = await this.setApiKey(provider, key);
		switch (result.kind) {
			case 'ok':
				vscode.window.showInformationMessage(vscode.l10n.t('{0} API key saved and verified.', label));
				break;
			case 'unverified':
				vscode.window.showInformationMessage(vscode.l10n.t("{0} API key saved. It couldn't be checked now; it's used when {0} answers.", label));
				break;
			case 'rejected':
				vscode.window.showWarningMessage(vscode.l10n.t('{0} rejected this API key. Check it and try again.', label));
				break;
		}
	}

	/** AI Accounts menu (chat toolbar and Command Palette). */
	async showMenu(): Promise<void> {
		await this.refreshKeys();
		type Item = vscode.QuickPickItem & { action?: () => Thenable<unknown> };
		const installed = vscode.l10n.t('Installed');
		const notInstalled = vscode.l10n.t('Not Installed');
		const saved = vscode.l10n.t('Saved');
		const notSet = vscode.l10n.t('Not Set');
		const items: Item[] = [
			{
				label: vscode.l10n.t("Claude Code (Anthropic's Official Extension)"),
				description: this.installed['claude-code'] ? installed : notInstalled,
				action: () => this.connect('claude-code'),
			},
			{
				label: vscode.l10n.t("Codex (OpenAI's Official Extension)"),
				description: this.installed.codex ? installed : notInstalled,
				action: () => this.connect('codex'),
			},
			{ label: '', kind: vscode.QuickPickItemKind.Separator },
			{
				label: vscode.l10n.t('Anthropic API Key (Paid, Your Account)'),
				description: this.keys.anthropic ? saved : notSet,
				action: () => this.promptForKey('anthropic'),
			},
			{
				label: vscode.l10n.t('OpenAI API Key (Paid, Your Account)'),
				description: this.keys.openai ? saved : notSet,
				action: () => this.promptForKey('openai'),
			},
			{
				label: vscode.l10n.t('Manage AI Providers…'),
				action: () => vscode.commands.executeCommand('localcode.online.manageProviders'),
			},
		];
		const picked = await vscode.window.showQuickPick(items, { title: vscode.l10n.t('AI Accounts') });
		await picked?.action?.();
	}

	dispose(): void {
		this.disposables.forEach(d => d.dispose());
	}
}
