/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// LocalCode's own settings editor (not upstream VS Code). It reads and writes `localcode.*`
// settings directly and asks the LocalCode AI extension for live state through the
// `localcode.settings.*` commands below. The contract types are copied in
// `extensions/localcode-ai/src/models/settingsInfo.ts`; keep both in sync.

/** A model the settings editor lists. */
export interface ISettingsModel {
	readonly name: string;
	/** Server label, e.g. "Ollama", "LM Studio", or the shared computer's name. */
	readonly server: string;
	readonly sizeGB?: number;
	readonly parameterSize?: string;
	/** Model id, for actions on it. */
	readonly id?: string;
	/** Whether LocalCode can delete it (installed with Ollama). */
	readonly deletable?: boolean;
}

/** An online provider, free or on the user's own paid key. */
export interface ISettingsProvider {
	readonly id: string;
	readonly label: string;
	readonly summary: string;
	readonly keyless: boolean;
	readonly paid: boolean;
	readonly enabled: boolean;
	readonly hasKey: boolean;
	readonly hasKeyUrl: boolean;
	readonly models: number;
}

/** Requests and the estimated money saved (all numbers stay on this computer). */
export interface ISettingsUsage {
	readonly enabled: boolean;
	readonly hasData: boolean;
	readonly days: number;
	readonly requests: number;
	readonly paidRequests: number;
	readonly percent: { readonly local: number; readonly shared: number; readonly online: number; readonly offline: number };
	readonly promptTokens: number;
	readonly completionTokens: number;
	/** Formatted dollar amounts. */
	readonly apiCost: string;
	readonly subscriptionCost: string;
	readonly saved: string;
	/** Online data used today, in MB. */
	readonly todayMB: number;
}

/** Everything the extension-backed parts of the settings editor show. */
export interface ISettingsInfo {
	readonly version: 1;
	readonly ollamaRunning: boolean;
	readonly localModels: readonly ISettingsModel[];
	readonly sharedModels: readonly ISettingsModel[];
	/** The model Tab autocomplete uses now (configured or picked automatically). */
	readonly tabModel?: string;
	readonly providers: readonly ISettingsProvider[];
	readonly usage: ISettingsUsage;
	readonly conceptCount: number;
	readonly sharing: { readonly sharing: boolean; readonly joinCode?: string; readonly joinedHosts: readonly { readonly id: string; readonly name: string }[] };
	readonly nearbyHosts: readonly { readonly id: string; readonly name: string; readonly models: number; readonly busy: number; readonly max: number }[];
	readonly accounts: { readonly claudeCode: boolean; readonly codex: boolean };
	/** True while the one-time "install a local model" offer is hidden. */
	readonly installOfferHidden: boolean;
	/** Reverse-engineering tools (missing when an older extension answers). */
	readonly reTools?: readonly ISettingsReTool[];
	readonly codebase?: ISettingsCodebase;
	/** The last security scan in this window. */
	readonly securityScan?: { readonly findings: number; readonly engine: string; readonly when: number };
	/** Project Check: the last report of this workspace and the osv.dev permission. */
	readonly projectCheck?: ISettingsProjectCheck;
}

/** Project Check state the settings editor shows. */
export interface ISettingsProjectCheck {
	/** The last finished scan: when, its verdict (`looksSafe`, `review`, `dangerous`, or `none` for detect-only) and finding count. */
	readonly last?: { readonly when: number; readonly verdict: string; readonly findings: number };
	readonly osvConsent: 'granted' | 'denied' | 'ask';
}

/** A reverse-engineering tool and whether it is installed. */
export interface ISettingsReTool {
	readonly id: string;
	readonly label: string;
	readonly description: string;
	readonly group: string;
	readonly state: 'installed' | 'system' | 'update' | 'missing' | 'unavailable';
	readonly version?: string;
	readonly latest: string;
	/** Download size, e.g. "≈ 36 MB". */
	readonly size?: string;
	readonly reason?: string;
}

/** The codebase search index. */
export interface ISettingsCodebase {
	readonly state: 'off' | 'noModel' | 'indexing' | 'paused' | 'ready' | 'error';
	readonly detail: string;
	readonly model?: string;
	readonly files: number;
	readonly chunks: number;
	readonly progress: number;
}


/** What the settings editor can do with an online provider's key. */
export type SettingsProviderAction = 'getKey' | 'pasteKey' | 'removeKey';

/** Command ids. `Open` is registered by core; the others by the LocalCode AI extension. */
export const enum LocalCodeSettingsCommands {
	Open = 'localcode.settings.open',
	GetInfo = 'localcode.settings.getInfo',
	ProviderAction = 'localcode.settings.providerAction',
	ShowInstallOffer = 'localcode.settings.showInstallOffer',
}

/** Where the user's LocalCode documentation lives. */
export const LOCAL_CODE_DOCS_URL = 'https://github.com/ShujaGraphy7/localcode/tree/main/docs';
