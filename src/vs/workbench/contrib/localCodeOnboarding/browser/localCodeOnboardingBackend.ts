/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { raceTimeout } from '../../../../base/common/async.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import {
	IApiKeyProvider,
	IConnectExtensionKind,
	IConnectExtensionResult,
	IDidCloseOnboardingArgs,
	IHuggingFaceModelsResult,
	IHuggingFaceSearchResult,
	IInstallOutcome,
	IInstallStatus,
	IJoinResult,
	IJoinTarget,
	ILocalCodeOnboardingBackend,
	IOnboardingState,
	ISetApiKeyOutcome,
	ISetApiKeyResult,
	ISettingsPatch,
	IStartSharingResult,
	LocalCodeOnboardingCommands,
} from '../common/localCodeOnboarding.js';

const GET_STATE_TIMEOUT = 15_000;
const SETTINGS_TIMEOUT = 10_000;
const SHORT_TIMEOUT = 5_000;
const JOIN_TIMEOUT = 30_000;
/**
 * Installing an extension from Open VSX can take minutes on a slow network. The extension stops
 * waiting after 150 s and answers with a message; this is longer so its answer arrives first.
 */
const CONNECT_EXTENSION_TIMEOUT = 170_000;
/** Saving a key and checking it with the provider. */
const SET_API_KEY_TIMEOUT = 30_000;
/** The extension gives up on Hugging Face after 15 s and answers with a message. */
const HUGGING_FACE_TIMEOUT = 20_000;

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null;
}

/** The `message` of an extension answer, or `''`. */
function errorMessageOf(value: unknown): string {
	return isObject(value) && typeof value.message === 'string' ? value.message : '';
}

/**
 * Calls the LocalCode AI extension's `localcode.onboarding.*` commands. Executing a command the
 * extension has not registered yet activates it through its `onCommand:` activation event.
 * Failures and timeouts become safe results, so the onboarding works without the extension.
 */
export class LocalCodeOnboardingBackend implements ILocalCodeOnboardingBackend {

	constructor(
		@ICommandService private readonly commandService: ICommandService,
		@ILogService private readonly logService: ILogService,
	) { }

	/**
	 * Runs an extension command. Resolves `undefined` when it times out, rejects when it fails.
	 */
	private async run<T>(id: LocalCodeOnboardingCommands, timeoutMs: number | undefined, ...args: unknown[]): Promise<T | undefined> {
		try {
			const call = this.commandService.executeCommand<T>(id, ...args);
			if (timeoutMs === undefined) {
				return await call;
			}
			return await raceTimeout(call, timeoutMs, () => this.logService.warn(`[LocalCode onboarding] ${id} timed out after ${timeoutMs} ms`));
		} catch (error) {
			this.logService.warn(`[LocalCode onboarding] ${id} failed: ${toErrorMessage(error)}`);
			throw error;
		}
	}

	async getState(refresh?: boolean): Promise<IOnboardingState | undefined> {
		try {
			const state = await this.run<IOnboardingState>(LocalCodeOnboardingCommands.GetState, GET_STATE_TIMEOUT, refresh ? { refresh: true } : undefined);
			if (isObject(state) && state.version === 1) {
				return state;
			}
			this.logService.warn(`[LocalCode onboarding] ${LocalCodeOnboardingCommands.GetState} returned no usable state`);
			return undefined;
		} catch {
			return undefined;
		}
	}

	async applySettings(patch: ISettingsPatch): Promise<ISettingsPatch | undefined> {
		try {
			const applied = await this.run<ISettingsPatch>(LocalCodeOnboardingCommands.ApplySettings, SETTINGS_TIMEOUT, patch);
			return isObject(applied) ? applied : undefined;
		} catch {
			return undefined;
		}
	}

	async installModel(name: string, role: 'chat' | 'tab'): Promise<IInstallOutcome> {
		try {
			const outcome = await this.run<IInstallOutcome>(LocalCodeOnboardingCommands.InstallModel, undefined, name, role);
			if (isObject(outcome) && typeof outcome.kind === 'string') {
				return outcome;
			}
			return { kind: 'failed', message: '' };
		} catch (error) {
			return { kind: 'failed', message: toErrorMessage(error) };
		}
	}

	async installStatus(): Promise<IInstallStatus | undefined> {
		try {
			const status = await this.run<IInstallStatus>(LocalCodeOnboardingCommands.InstallStatus, SHORT_TIMEOUT);
			return isObject(status) && typeof status.state === 'string' ? status : undefined;
		} catch {
			return undefined;
		}
	}

	async cancelInstall(): Promise<void> {
		try {
			await this.run<void>(LocalCodeOnboardingCommands.CancelInstall, SHORT_TIMEOUT);
		} catch {
			// logged by run()
		}
	}

	async startSharing(): Promise<IStartSharingResult> {
		try {
			// No timeout: starting can take a while (firewall prompts, a slow network).
			const result = await this.run<IStartSharingResult>(LocalCodeOnboardingCommands.StartSharing, undefined);
			if (isObject(result) && typeof result.ok === 'boolean') {
				return result;
			}
			return { ok: false, message: '' };
		} catch (error) {
			return { ok: false, message: toErrorMessage(error) };
		}
	}

	async stopSharing(): Promise<void> {
		try {
			await this.run<void>(LocalCodeOnboardingCommands.StopSharing, SHORT_TIMEOUT);
		} catch {
			// logged by run()
		}
	}

	async joinShared(target: IJoinTarget, code: string): Promise<IJoinResult> {
		try {
			const result = await this.run<IJoinResult>(LocalCodeOnboardingCommands.JoinShared, JOIN_TIMEOUT, target, code);
			if (isObject(result) && typeof result.kind === 'string') {
				return result;
			}
			return { kind: 'error', message: '' };
		} catch (error) {
			return { kind: 'error', message: toErrorMessage(error) };
		}
	}

	async connectExtension(kind: IConnectExtensionKind): Promise<IConnectExtensionResult> {
		const id = LocalCodeOnboardingCommands.ConnectExtension;
		let timedOut = false;
		try {
			const result = await raceTimeout(
				this.commandService.executeCommand<IConnectExtensionResult>(id, kind),
				CONNECT_EXTENSION_TIMEOUT,
				() => {
					timedOut = true;
					this.logService.warn(`[LocalCode onboarding] ${id} timed out after ${CONNECT_EXTENSION_TIMEOUT} ms`);
				},
			);
			if (timedOut) {
				// The install may still finish; the refreshed state shows it.
				return { ok: false, pending: true };
			}
			if (isObject(result) && typeof result.ok === 'boolean') {
				return { ok: result.ok, message: typeof result.message === 'string' && result.message ? result.message : undefined };
			}
			this.logService.warn(`[LocalCode onboarding] ${id} returned no usable result`);
			return { ok: false };
		} catch (error) {
			this.logService.warn(`[LocalCode onboarding] ${id} failed: ${toErrorMessage(error)}`);
			return { ok: false };
		}
	}

	/**
	 * Mapping: the extension checks the key with the provider before saving it, so a timeout, a
	 * failed command or an unusable answer becomes `failed`: the key was most likely not saved (the
	 * step's saved badge, refreshed from the state, shows if it was after all). The key is never
	 * logged, and is removed from logged error messages.
	 */
	async setApiKey(provider: IApiKeyProvider, key: string): Promise<ISetApiKeyOutcome> {
		const id = LocalCodeOnboardingCommands.SetApiKey;
		let timedOut = false;
		try {
			const result = await raceTimeout(
				this.commandService.executeCommand<ISetApiKeyResult>(id, provider, key),
				SET_API_KEY_TIMEOUT,
				() => {
					timedOut = true;
					this.logService.warn(`[LocalCode onboarding] ${id} timed out after ${SET_API_KEY_TIMEOUT} ms`);
				},
			);
			if (timedOut) {
				return { kind: 'failed' };
			}
			const kind = isObject(result) ? result.kind : undefined;
			if (kind === 'ok' || kind === 'rejected' || kind === 'unverified') {
				return { kind };
			}
			this.logService.warn(`[LocalCode onboarding] ${id} returned no usable result`);
			return { kind: 'failed' };
		} catch (error) {
			const message = key ? toErrorMessage(error).split(key).join('***') : toErrorMessage(error);
			this.logService.warn(`[LocalCode onboarding] ${id} failed: ${message}`);
			return { kind: 'failed' };
		}
	}

	async searchHuggingFace(query: string): Promise<IHuggingFaceSearchResult> {
		try {
			const result = await this.run<IHuggingFaceSearchResult>(LocalCodeOnboardingCommands.SearchHuggingFace, HUGGING_FACE_TIMEOUT, query);
			if (isObject(result) && result.kind === 'ok' && Array.isArray(result.repos)) {
				return result;
			}
			return { kind: 'error', message: errorMessageOf(result) };
		} catch (error) {
			return { kind: 'error', message: toErrorMessage(error) };
		}
	}

	async huggingFaceModels(repo: string): Promise<IHuggingFaceModelsResult> {
		try {
			const result = await this.run<IHuggingFaceModelsResult>(LocalCodeOnboardingCommands.HuggingFaceModels, HUGGING_FACE_TIMEOUT, repo);
			if (isObject(result) && result.kind === 'ok' && Array.isArray(result.models)) {
				return result;
			}
			if (isObject(result) && result.kind === 'splitOnly' && Array.isArray(result.splitQuants)) {
				return { kind: 'splitOnly', splitQuants: result.splitQuants.filter((q): q is string => typeof q === 'string') };
			}
			return { kind: 'error', message: errorMessageOf(result) };
		} catch (error) {
			return { kind: 'error', message: toErrorMessage(error) };
		}
	}

	async didClose(args: IDidCloseOnboardingArgs): Promise<void> {
		try {
			await this.run<void>(LocalCodeOnboardingCommands.DidClose, SHORT_TIMEOUT, args);
		} catch {
			// logged by run()
		}
	}
}
