/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { AiAccounts } from './aiAccounts';
import { LocalModelInstaller, installedOllamaModels, ollamaRunning, systemInfo } from './localInstaller';
import { LocalModelService } from './modelService';
import { IConnectExtensionResult, IInstallOutcome, IInstallStatus, IJoinResult, IOnboardingState, ISetApiKeyResult, ISettingsPatch, IStartSharingResult, ONBOARDING_SETTING_KEYS, buildOnboardingState, normalizeApiKey, parseApiKeyProvider, parseConnectExtensionKind, parseJoinTarget, validateSettingsPatch } from './models/onboarding';
import { OnlineModelService } from './onlineModels';
import { SharedModelService } from './sharedModels';
import { ShareHost } from './shareHost';

/** What the onboarding commands need. */
export interface OnboardingDeps {
	readonly context: vscode.ExtensionContext;
	readonly service: LocalModelService;
	readonly online: OnlineModelService;
	readonly installer: LocalModelInstaller;
	readonly shared: SharedModelService;
	readonly shareHost: ShareHost;
	readonly accounts: AiAccounts;
	readonly log: vscode.LogOutputChannel;
}

const MODEL_NAME = /^[a-z0-9][\w.\-/]*(:[\w.\-]+)?$/i;

function config(): vscode.WorkspaceConfiguration {
	return vscode.workspace.getConfiguration('localcode');
}

/**
 * Registers the internal `localcode.onboarding.*` commands the LocalCode onboarding modal (core)
 * calls. They show no UI of their own; the modal shows every choice and result.
 */
export function registerOnboardingCommands(deps: OnboardingDeps): vscode.Disposable {
	const { context, service, online, installer, shared, shareHost, accounts, log } = deps;
	let suggestedInstall = false;

	const getState = async (options?: { refresh?: boolean }): Promise<IOnboardingState> => {
		if (options?.refresh) {
			await service.refresh();
		}
		const [running, installedModels, anthropicKey, openaiKey] = await Promise.all([ollamaRunning(), installedOllamaModels(), accounts.hasApiKey('anthropic'), accounts.hasApiKey('openai')]);
		const cfg = config();
		const settings: Record<string, unknown> = {};
		for (const [key, setting] of Object.entries(ONBOARDING_SETTING_KEYS)) {
			settings[key] = cfg.get(setting);
		}
		return buildOnboardingState({
			system: systemInfo(),
			platform: process.platform,
			ollamaRunning: running,
			installedModels,
			settings,
			sharing: { sharing: shareHost.sharing, joinCode: shareHost.joinCode, joinedHosts: shared.joinedHosts },
			nearbyHosts: shared.nearbyHosts,
			install: installer.status(),
			accounts: { claudeCode: accounts.isInstalled('claude-code'), codex: accounts.isInstalled('codex'), anthropicKey, openaiKey },
		});
	};

	const applySettings = async (patch: unknown): Promise<ISettingsPatch> => {
		const valid = validateSettingsPatch(patch);
		const applied: Record<string, unknown> = {};
		for (const [key, value] of Object.entries(valid)) {
			const setting = ONBOARDING_SETTING_KEYS[key as keyof ISettingsPatch];
			try {
				await config().update(setting, value, vscode.ConfigurationTarget.Global);
				applied[key] = value;
			} catch (e) {
				log.warn(`Onboarding: couldn't save localcode.${setting}: ${e instanceof Error ? e.message : String(e)}`);
			}
		}
		if (applied.onlineEnabled === true) {
			online.refresh(true).catch(() => undefined);
		}
		return applied as ISettingsPatch;
	};

	const installModel = async (name: unknown, role: unknown): Promise<IInstallOutcome> => {
		if (typeof name !== 'string' || !MODEL_NAME.test(name.trim())) {
			return { kind: 'failed', message: 'Use a model name like qwen3:8b.' };
		}
		if (!(await ollamaRunning())) {
			return { kind: 'failed', message: 'Ollama is not running. Install Ollama (free) and start it, then try again.' };
		}
		return installer.install(name.trim(), role === 'chat' || role === 'tab' ? role : undefined);
	};

	const joinShared = async (target: unknown, code: unknown): Promise<IJoinResult> => {
		const parsed = parseJoinTarget(target);
		if (!parsed) {
			return { kind: 'invalidAddress' };
		}
		if (typeof code !== 'string') {
			return { kind: 'invalidCode' };
		}
		try {
			return await shared.joinTarget(parsed, code);
		} catch (e) {
			return { kind: 'error', message: e instanceof Error ? e.message : String(e) };
		}
	};

	const connectExtension = async (kind: unknown): Promise<IConnectExtensionResult> => {
		const parsed = parseConnectExtensionKind(kind);
		if (!parsed) {
			return { ok: false, message: 'Unknown extension.' };
		}
		// The onboarding asked for consent already.
		return accounts.connect(parsed, { confirm: false });
	};

	const setApiKey = async (provider: unknown, key: unknown): Promise<ISetApiKeyResult> => {
		const parsedProvider = parseApiKeyProvider(provider);
		const parsedKey = normalizeApiKey(key);
		if (!parsedProvider || !parsedKey) {
			return { kind: 'rejected' };
		}
		try {
			return await accounts.setApiKey(parsedProvider, parsedKey);
		} catch (e) {
			// Never log the key itself.
			log.warn(`Onboarding: couldn't save the ${parsedProvider} API key: ${e instanceof Error ? e.message : String(e)}`);
			return { kind: 'rejected' };
		}
	};

	const didClose = (result?: { completed?: boolean; installedModel?: boolean }): void => {
		const downloading = (['downloading', 'verifying'] as IInstallStatus['state'][]).includes(installer.status().state);
		if (result?.installedModel || downloading || suggestedInstall || !config().get<boolean>('localModels.suggestOnStartup', true)) {
			return;
		}
		suggestedInstall = true;
		// Checks again that no local model exists and that it was not suggested before (globalState).
		installer.suggestIfNoModels(context).catch(e => log.warn(`Onboarding: install suggestion failed: ${e instanceof Error ? e.message : String(e)}`));
	};

	return vscode.Disposable.from(
		vscode.commands.registerCommand('localcode.onboarding.getState', getState),
		vscode.commands.registerCommand('localcode.onboarding.applySettings', applySettings),
		vscode.commands.registerCommand('localcode.onboarding.installModel', installModel),
		vscode.commands.registerCommand('localcode.onboarding.installStatus', (): IInstallStatus => installer.status()),
		vscode.commands.registerCommand('localcode.onboarding.cancelInstall', (): void => installer.cancel()),
		vscode.commands.registerCommand('localcode.onboarding.startSharing', (): Promise<IStartSharingResult> => shareHost.startWithoutPrompt()),
		vscode.commands.registerCommand('localcode.onboarding.stopSharing', (): Promise<void> => shareHost.stopWithoutMessage()),
		vscode.commands.registerCommand('localcode.onboarding.joinShared', joinShared),
		vscode.commands.registerCommand('localcode.onboarding.connectExtension', connectExtension),
		vscode.commands.registerCommand('localcode.onboarding.setApiKey', setApiKey),
		vscode.commands.registerCommand('localcode.onboarding.didClose', didClose),
	);
}
