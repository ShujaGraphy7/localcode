/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// LocalCode's own onboarding (not upstream VS Code). The modal in `../browser/` talks to the
// LocalCode AI extension through the `localcode.onboarding.*` commands below. The contract types
// are copied in `extensions/localcode-ai/src/models/onboarding.ts`; keep both in sync.

/** Whether a model runs well on this computer. */
export type OnboardingFit = 'fits' | 'tight' | 'too-large' | 'no-disk';

/** A local model the onboarding offers to install. `label`, when set, is shown instead of `name`. */
export interface IOnboardingModel { name: string; role: 'chat' | 'tab'; sizeGB: number; note: string; fit: OnboardingFit; installed: boolean; recommended: boolean; label?: string }

/** Everything the extension-backed onboarding steps show. */
export interface IOnboardingState {
	version: 1;
	system: { totalRamGB: number; freeDiskGB?: number; appleSilicon: boolean; platform: 'darwin' | 'win32' | 'linux' };
	ollamaRunning: boolean; installedModels: string[]; models: IOnboardingModel[];
	/** Consent text for online models (English; the extension is the source). */
	onlineConsent: string;
	settings: IOnboardingSettings;
	sharing: { sharing: boolean; joinCode?: string; joinedHosts: { id: string; name: string }[] };
	nearbyHosts: IOnboardingNearbyHost[];
	install: IInstallStatus;
	/** Missing when an older extension answers. */
	accounts?: IOnboardingAccounts;
}

/** Which LocalCode connections exist: the official extensions installed, and paid API keys saved. */
export interface IOnboardingAccounts { claudeCode: boolean; codex: boolean; anthropicKey: boolean; openaiKey: boolean }

/** The official extension to connect: Anthropic's Claude Code or OpenAI's Codex. */
export type IConnectExtensionKind = 'claude-code' | 'codex';

/**
 * Result of installing (if needed) and opening an official extension. `message` is the
 * extension's own text for the user. `pending` is set by the core, never by the extension, when
 * its own wait ended first: the install may still finish.
 */
export interface IConnectExtensionResult { ok: boolean; message?: string; pending?: boolean }

/** A paid provider whose API key the user can save. */
export type IApiKeyProvider = 'anthropic' | 'openai';

/** Result of saving an API key: checked with the provider (`ok`), refused, or saved but not checkable now. */
export interface ISetApiKeyResult { kind: 'ok' | 'rejected' | 'unverified' }

/**
 * How saving an API key from the onboarding ended (core only): the extension's result, or
 * `failed` when the extension did not answer usefully and the key was most likely not saved.
 */
export type ISetApiKeyOutcome = ISetApiKeyResult | { kind: 'failed' };

/** The `localcode.*` settings the onboarding changes. */
export interface IOnboardingSettings { explanationLanguage: string; onlineEnabled: boolean; powerSaving: 'auto' | 'on' | 'off'; lowBandwidthEnabled: boolean; dailyLimitMB: number; learnMode: boolean; askBeforePaid: boolean }

/** A computer on the network that shares its models. */
export interface IOnboardingNearbyHost { id: string; name: string; address: string; port: number; models: number; busy: number; max: number }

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
export type ISettingsPatch = Partial<IOnboardingSettings>;

/** Result of starting to share this computer's models. */
export type IStartSharingResult = { ok: true; joinCode: string; modelCount: number } | { ok: false; message: string };

/**
 * A computer to join: one found on the network, with the address and port the user was shown,
 * or an address typed by the user.
 */
export type IJoinTarget = { hostId: string; address: string; port: number } | { address: string };

/**
 * Result of joining a shared computer. `moved`: the host's address changed since the list was
 * shown, so the user has to choose it again.
 */
export type IJoinResult = { kind: 'ok'; hostName: string; modelCount: number } | { kind: 'wrongCode' | 'invalidCode' | 'invalidAddress' | 'self' | 'moved' } | { kind: 'unreachable' | 'error'; message: string };

/** Argument of {@link LocalCodeOnboardingCommands.Show}. */
export interface IShowOnboardingArgs { reason: 'firstRun' | 'command' }

/** Argument of {@link LocalCodeOnboardingCommands.DidClose}. */
export interface IDidCloseOnboardingArgs { completed: boolean; installedModel: boolean }

/**
 * Command ids of the onboarding contract. `Show` is registered by core; the others by the
 * LocalCode AI extension.
 */
export const enum LocalCodeOnboardingCommands {
	Show = 'localcode.onboarding.show',
	GetState = 'localcode.onboarding.getState',
	ApplySettings = 'localcode.onboarding.applySettings',
	InstallModel = 'localcode.onboarding.installModel',
	InstallStatus = 'localcode.onboarding.installStatus',
	CancelInstall = 'localcode.onboarding.cancelInstall',
	StartSharing = 'localcode.onboarding.startSharing',
	StopSharing = 'localcode.onboarding.stopSharing',
	JoinShared = 'localcode.onboarding.joinShared',
	DidClose = 'localcode.onboarding.didClose',
	ConnectExtension = 'localcode.onboarding.connectExtension',
	SetApiKey = 'localcode.onboarding.setApiKey',
	SearchHuggingFace = 'localcode.onboarding.searchHuggingFace',
	HuggingFaceModels = 'localcode.onboarding.huggingFaceModels',
}

/** APPLICATION storage key, set when the onboarding first opens. */
export const LOCAL_CODE_ONBOARDING_SHOWN_KEY = 'localCodeOnboarding.shown';

/** Values of the `localcode.explanationLanguage` setting (must equal the extension's enum). */
export const LOCAL_CODE_EXPLANATION_LANGUAGES: readonly string[] = ['auto', 'English', 'Urdu', 'Hindi', 'Bengali', 'Arabic', 'Spanish', 'Portuguese', 'French', 'Indonesian', 'Turkish', 'Chinese'];

/** Daily data limits offered when low bandwidth mode is on (0 means no limit). */
export const LOCAL_CODE_DAILY_LIMITS_MB: readonly number[] = [0, 50, 20, 10];

/** Settings defaults, as declared by the extension. */
export const DEFAULT_ONBOARDING_SETTINGS: Readonly<IOnboardingSettings> = {
	explanationLanguage: 'auto',
	onlineEnabled: false,
	powerSaving: 'auto',
	lowBandwidthEnabled: false,
	dailyLimitMB: 0,
	learnMode: false,
	askBeforePaid: true,
};

/**
 * Talks to the LocalCode AI extension. Every method maps failures and timeouts to a safe value,
 * so the modal keeps working when the extension never answers.
 */
export interface ILocalCodeOnboardingBackend {
	/** The onboarding state, or `undefined` when the extension is unavailable. */
	getState(refresh?: boolean): Promise<IOnboardingState | undefined>;
	/** The values applied, or `undefined` when the extension is unavailable. */
	applySettings(patch: ISettingsPatch): Promise<ISettingsPatch | undefined>;
	/** Resolves when the install has finished. */
	installModel(name: string, role: 'chat' | 'tab'): Promise<IInstallOutcome>;
	/** The download state, or `undefined` when the extension is unavailable. */
	installStatus(): Promise<IInstallStatus | undefined>;
	cancelInstall(): Promise<void>;
	startSharing(): Promise<IStartSharingResult>;
	stopSharing(): Promise<void>;
	joinShared(target: IJoinTarget, code: string): Promise<IJoinResult>;
	/** Installs (if needed) and opens an official extension. Resolves when that has finished. */
	connectExtension(kind: IConnectExtensionKind): Promise<IConnectExtensionResult>;
	/** Saves (and checks) a paid API key. The key is never logged. */
	setApiKey(provider: IApiKeyProvider, key: string): Promise<ISetApiKeyOutcome>;
	/** Searches Hugging Face for GGUF models, or looks up a pasted link or `user/repo`. */
	searchHuggingFace(query: string): Promise<IHuggingFaceSearchResult>;
	/** The quantizations of a Hugging Face repo that Ollama can install, with their fit. */
	huggingFaceModels(repo: string): Promise<IHuggingFaceModelsResult>;
	didClose(args: IDidCloseOnboardingArgs): Promise<void>;
}
