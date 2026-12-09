/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The LocalCode onboarding modal (core, `src/vs/workbench/contrib/localCodeOnboarding/`) talks to
// this extension through `localcode.onboarding.*` commands. The contract types below are a copy of
// `src/vs/workbench/contrib/localCodeOnboarding/common/localCodeOnboarding.ts`; keep them in sync.

import { CatalogModel, LOCAL_MODEL_CATALOG, SystemInfo, suggestModels } from './modelCatalog';

/** Whether a model runs well on this computer. */
export type OnboardingFit = 'fits' | 'tight' | 'too-large' | 'no-disk';

/** A local model the onboarding offers to install. `label`, when set, is shown instead of `name`. */
export interface IOnboardingModel { name: string; role: 'chat' | 'tab'; sizeGB: number; note: string; fit: OnboardingFit; installed: boolean; recommended: boolean; label?: string }

/** Everything the extension-backed onboarding steps show. */
export interface IOnboardingState {
	version: 1;
	system: { totalRamGB: number; freeDiskGB?: number; appleSilicon: boolean; platform: 'darwin' | 'win32' | 'linux' };
	ollamaRunning: boolean; installedModels: string[]; models: IOnboardingModel[];
	onlineConsent: string;
	settings: { explanationLanguage: string; onlineEnabled: boolean; powerSaving: 'auto' | 'on' | 'off'; lowBandwidthEnabled: boolean; dailyLimitMB: number; learnMode: boolean; askBeforePaid: boolean };
	sharing: { sharing: boolean; joinCode?: string; joinedHosts: { id: string; name: string }[] };
	nearbyHosts: { id: string; name: string; address: string; port: number; models: number; busy: number; max: number }[];
	install: IInstallStatus;
	accounts: IOnboardingAccounts;
}

/** Which LocalCode connections exist: the official extensions installed, and paid API keys saved. */
export interface IOnboardingAccounts { claudeCode: boolean; codex: boolean; anthropicKey: boolean; openaiKey: boolean }

/** The official extension to connect: Anthropic's Claude Code or OpenAI's Codex. */
export type IConnectExtensionKind = 'claude-code' | 'codex';

/** Result of installing (if needed) and opening an official extension. */
export interface IConnectExtensionResult { ok: boolean; message?: string }

/** A paid provider whose API key the user can save. */
export type IApiKeyProvider = 'anthropic' | 'openai';

/** Result of saving an API key: checked with the provider (`ok`), refused, or saved but not checkable now. */
export interface ISetApiKeyResult { kind: 'ok' | 'rejected' | 'unverified' }


/** A Hugging Face repo with GGUF files, found by the onboarding's search. */
/** `splitOnly`: every size is split into several files, which Ollama can't download. */
export interface IHuggingFaceRepo { id: string; downloads: number; likes: number; uncensored: boolean; gated: boolean; splitOnly?: boolean }

/** Result of searching Hugging Face (or looking up a pasted link). `message` is the extension's English text. */
export type IHuggingFaceSearchResult = { kind: 'ok'; repos: IHuggingFaceRepo[] } | { kind: 'error'; message: string };

/**
 * A repo's quantizations as installable models (`name` is the Ollama name, `label` the quantization),
 * or `splitOnly` with the sizes that exist only split into several files (Ollama can't download them).
 */
export type IHuggingFaceModelsResult = { kind: 'ok'; models: IOnboardingModel[] } | { kind: 'splitOnly'; splitQuants: string[] } | { kind: 'error'; message: string };

/** The live state of a model download. */
export interface IInstallStatus { state: 'idle' | 'downloading' | 'verifying' | 'done' | 'cancelled' | 'failed'; name?: string; fraction?: number; detail?: string; error?: string }

/** How an install started from the onboarding ended. */
export type IInstallOutcome = { kind: 'installed' | 'cancelled' | 'busy' } | { kind: 'failed'; message: string };

/** Settings the onboarding changes. */
export type ISettingsPatch = Partial<IOnboardingState['settings']>;

/** Result of starting to share this computer's models. */
export type IStartSharingResult = { ok: true; joinCode: string; modelCount: number } | { ok: false; message: string };

/**
 * A computer to join: one found on the network, with the address and port the user saw and chose,
 * or an address typed by the user.
 */
export type IJoinTarget = { hostId: string; address: string; port: number } | { address: string };

/** Result of joining a shared computer. */
export type IJoinResult = { kind: 'ok'; hostName: string; modelCount: number } | { kind: 'wrongCode' | 'invalidCode' | 'invalidAddress' | 'self' } | { kind: 'moved' } | { kind: 'unreachable' | 'error'; message: string };

/** Consent text shown before free online models are turned on (also shown inline by the onboarding). */
export const ONLINE_CONSENT = 'Your prompts and the code you share with chat will be sent to free online providers (Pollinations without an account; OpenRouter, Groq and Google Gemini if you add a free key). Free services may log requests. Local models keep working, and you can turn this off at any time.';

/** Values of the `localcode.explanationLanguage` setting (must equal its enum in package.json). */
export const EXPLANATION_LANGUAGES: readonly string[] = ['auto', 'English', 'Urdu', 'Hindi', 'Bengali', 'Arabic', 'Spanish', 'Portuguese', 'French', 'Indonesian', 'Turkish', 'Chinese'];

const POWER_SAVING: readonly IOnboardingState['settings']['powerSaving'][] = ['auto', 'on', 'off'];

type SettingsKey = keyof IOnboardingState['settings'];

/** The `localcode.*` setting each onboarding settings key is stored in. */
export const ONBOARDING_SETTING_KEYS: Readonly<Record<SettingsKey, string>> = {
	explanationLanguage: 'explanationLanguage',
	onlineEnabled: 'online.enabled',
	powerSaving: 'powerSaving',
	lowBandwidthEnabled: 'lowBandwidth.enabled',
	dailyLimitMB: 'lowBandwidth.dailyLimitMB',
	learnMode: 'learnMode.enabled',
	askBeforePaid: 'paidModels.confirm',
};

/** Defaults of the settings, as in package.json. */
export const DEFAULT_ONBOARDING_SETTINGS: Readonly<IOnboardingState['settings']> = {
	explanationLanguage: 'auto',
	onlineEnabled: false,
	powerSaving: 'auto',
	lowBandwidthEnabled: false,
	dailyLimitMB: 0,
	learnMode: false,
	askBeforePaid: true,
};

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Keeps only known settings with valid values: the language must be one of
 * {@link EXPLANATION_LANGUAGES}, power saving `auto`, `on` or `off`, the daily limit a number of
 * at least 0, the rest booleans. Anything else is dropped.
 */
export function validateSettingsPatch(patch: unknown): ISettingsPatch {
	const out: ISettingsPatch = {};
	if (!isRecord(patch)) {
		return out;
	}
	const { explanationLanguage, onlineEnabled, powerSaving, lowBandwidthEnabled, dailyLimitMB, learnMode, askBeforePaid } = patch;
	if (typeof explanationLanguage === 'string' && EXPLANATION_LANGUAGES.includes(explanationLanguage)) {
		out.explanationLanguage = explanationLanguage;
	}
	if (typeof onlineEnabled === 'boolean') {
		out.onlineEnabled = onlineEnabled;
	}
	const power = POWER_SAVING.find(p => p === powerSaving);
	if (power) {
		out.powerSaving = power;
	}
	if (typeof lowBandwidthEnabled === 'boolean') {
		out.lowBandwidthEnabled = lowBandwidthEnabled;
	}
	if (typeof dailyLimitMB === 'number' && Number.isFinite(dailyLimitMB) && dailyLimitMB >= 0) {
		out.dailyLimitMB = dailyLimitMB;
	}
	if (typeof learnMode === 'boolean') {
		out.learnMode = learnMode;
	}
	if (typeof askBeforePaid === 'boolean') {
		out.askBeforePaid = askBeforePaid;
	}
	return out;
}

/** Settings as read from the configuration, with invalid values replaced by the defaults. */
export function normalizeSettings(raw: Partial<Record<SettingsKey, unknown>>): IOnboardingState['settings'] {
	return { ...DEFAULT_ONBOARDING_SETTINGS, ...validateSettingsPatch(raw) };
}

/** What {@link buildOnboardingState} is built from. */
export interface OnboardingInputs {
	readonly system: SystemInfo;
	/** `process.platform`. */
	readonly platform: string;
	readonly ollamaRunning: boolean;
	/** Ollama model names, e.g. `qwen3:8b`. */
	readonly installedModels: readonly string[];
	readonly settings: Partial<Record<SettingsKey, unknown>>;
	readonly sharing: { readonly sharing: boolean; readonly joinCode?: string; readonly joinedHosts: readonly { readonly id: string; readonly name: string }[] };
	readonly nearbyHosts: readonly IOnboardingState['nearbyHosts'][number][];
	readonly install: IInstallStatus;
	readonly accounts: IOnboardingAccounts;
	readonly catalog?: readonly CatalogModel[];
}

const oneDecimal = (n: number) => Math.round(n * 10) / 10;

/** The onboarding state: this computer, suggested models with their fit, settings and sharing. */
export function buildOnboardingState(input: OnboardingInputs): IOnboardingState {
	const { system } = input;
	const platform = input.platform === 'darwin' || input.platform === 'win32' ? input.platform : 'linux';
	const models = suggestModels(system, input.installedModels, input.catalog ?? LOCAL_MODEL_CATALOG).map((s): IOnboardingModel => ({
		name: s.model.name,
		role: s.model.role,
		sizeGB: s.model.sizeGB,
		note: s.model.note,
		fit: s.fit,
		installed: s.installed,
		recommended: s.recommended,
	}));
	return {
		version: 1,
		system: {
			totalRamGB: oneDecimal(system.totalRamGB),
			...(system.freeDiskGB !== undefined ? { freeDiskGB: oneDecimal(system.freeDiskGB) } : {}),
			appleSilicon: system.appleSilicon,
			platform,
		},
		ollamaRunning: input.ollamaRunning,
		installedModels: [...input.installedModels],
		models,
		onlineConsent: ONLINE_CONSENT,
		settings: normalizeSettings(input.settings),
		sharing: {
			sharing: input.sharing.sharing,
			...(input.sharing.sharing && input.sharing.joinCode ? { joinCode: input.sharing.joinCode } : {}),
			joinedHosts: input.sharing.joinedHosts.map(h => ({ id: h.id, name: h.name })),
		},
		nearbyHosts: input.nearbyHosts.map(h => ({ id: h.id, name: h.name, address: h.address, port: h.port, models: h.models, busy: h.busy, max: h.max })),
		install: { ...input.install },
		accounts: {
			claudeCode: input.accounts.claudeCode,
			codex: input.accounts.codex,
			anthropicKey: input.accounts.anthropicKey,
			openaiKey: input.accounts.openaiKey,
		},
	};
}

/** Reads the official extension kind sent by the onboarding; `undefined` when unknown. */
export function parseConnectExtensionKind(value: unknown): IConnectExtensionKind | undefined {
	return value === 'claude-code' || value === 'codex' ? value : undefined;
}

/** Reads the paid provider sent by the onboarding; `undefined` when unknown. */
export function parseApiKeyProvider(value: unknown): IApiKeyProvider | undefined {
	return value === 'anthropic' || value === 'openai' ? value : undefined;
}

/** The API key, trimmed; `undefined` when it is not a string, is empty or contains whitespace. */
export function normalizeApiKey(value: unknown): string | undefined {
	if (typeof value !== 'string') {
		return undefined;
	}
	const key = value.trim();
	return key && !/\s/.test(key) ? key : undefined;
}

/** Reads a join target sent by the onboarding; `undefined` when it is neither shape. */
export function parseJoinTarget(value: unknown): IJoinTarget | undefined {
	if (!isRecord(value)) {
		return undefined;
	}
	if (value.hostId !== undefined) {
		const { hostId, address, port } = value;
		if (typeof hostId === 'string' && hostId && typeof address === 'string' && address && typeof port === 'number' && Number.isInteger(port) && port > 0 && port < 65536) {
			return { hostId, address, port };
		}
		return undefined;
	}
	if (typeof value.address === 'string') {
		return { address: value.address };
	}
	return undefined;
}

/** Why checking a join code against a computer failed. */
export type JoinFetchFailure = { readonly kind: 'wrongCode' } | { readonly kind: 'unreachable'; readonly message: string } | { readonly kind: 'error'; readonly status: number };

/** The computer a join is aimed at. */
export interface JoinTargetInfo {
	readonly name: string;
	readonly address: string;
	readonly port: number;
}

/** Maps a failed join code check to the join result, with a message that says what to check. */
export function joinFailureResult(failure: JoinFetchFailure, target: JoinTargetInfo): IJoinResult {
	switch (failure.kind) {
		case 'wrongCode':
			return { kind: 'wrongCode' };
		case 'unreachable':
			return { kind: 'unreachable', message: `Can't reach ${target.address}:${target.port}. Check that ${target.name} is sharing its models, that both computers are on the same network, and that its firewall allows LocalCode.` };
		case 'error':
			return { kind: 'error', message: `${target.name} answered with an error (${failure.status}). Make sure it runs LocalCode and is sharing its models.` };
	}
}

/** The message to show for a join result; `targetName` is the computer's name or typed address. */
export function joinResultMessage(result: IJoinResult, targetName: string): string {
	switch (result.kind) {
		case 'ok':
			return `Joined ${result.hostName}: ${result.modelCount} model${result.modelCount === 1 ? '' : 's'} in the Shared Computers tab of the model picker. Auto uses them too.`;
		case 'wrongCode':
			return `Wrong join code. Check the code shown on ${targetName} and try again.`;
		case 'invalidCode':
			return 'A join code has 6 letters and digits, like K7P-4QD.';
		case 'invalidAddress':
			return 'Enter an address like 192.168.1.20 or 192.168.1.20:47610.';
		case 'self':
			return 'That is this computer. Its models are already in the model picker.';
		case 'moved':
			return `${targetName} is no longer seen at the address you chose. Check the list of computers and choose it again, or enter its address. Your join code was not sent.`;
		case 'unreachable':
		case 'error':
			return result.message;
	}
}
