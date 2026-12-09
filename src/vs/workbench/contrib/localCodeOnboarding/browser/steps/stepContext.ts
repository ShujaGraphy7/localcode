/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { IKeybindingService } from '../../../../../platform/keybinding/common/keybinding.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IWorkbenchThemeService } from '../../../../services/themes/common/workbenchThemeService.js';
import { IApiKeyProvider, IConnectExtensionKind, IHuggingFaceRepo, IInstallStatus, ILocalCodeOnboardingBackend, IOnboardingModel, IOnboardingSettings, IOnboardingState, ISettingsPatch } from '../../common/localCodeOnboarding.js';

/** Steps of the LocalCode onboarding, in order. */
export const enum LocalCodeOnboardingStepId {
	Welcome = 'welcome',
	Theme = 'theme',
	Models = 'models',
	Accounts = 'accounts',
	Computer = 'computer',
	Help = 'help',
	Sharing = 'sharing',
	Finish = 'finish',
}

/** What the modal knows about the extension. */
export type OnboardingBackendState =
	| { readonly kind: 'loading' }
	| { readonly kind: 'unavailable' }
	| { readonly kind: 'ready'; readonly state: IOnboardingState };

/** State that survives re-rendering a step and moving between steps. */
export interface IOnboardingSession {
	/** The download being shown, from an install started here or one already running. */
	install: IInstallStatus | undefined;
	/** Whether {@link install} was started from this onboarding (its outcome is awaited here). */
	installStartedHere: boolean;
	/** Last progress quarter (0–4) announced to screen readers. */
	announcedQuarter: number;
	/** Result of the last finished install, shown below the model list. */
	installMessage: { readonly text: string; readonly error: boolean } | undefined;
	/** Whether a model was installed while the onboarding was open. */
	installedModel: boolean;
	/** `settingsId`s of the installed color themes, once known. */
	installedThemes: ReadonlySet<string> | undefined;
	/** The sharing choice: its panel is open below the cards. */
	sharingChoice: 'share' | 'join' | 'skip' | undefined;
	/** Message shown in the sharing panel. */
	sharingMessage: { readonly text: string; readonly error: boolean } | undefined;
	/** Whether a start sharing or join call is in flight (its buttons are `aria-disabled`). */
	sharingBusy: boolean;
	/** Shown below the step when the extension did not save a choice. */
	settingsError: string | undefined;
	/** Selected join target: a nearby host id, or `undefined` for a typed address. */
	joinHostId: string | undefined;
	joinAddress: string;
	joinCode: string;
	/** The extension whose connect call is in flight (every Connect/Open button is `aria-disabled`). */
	connectBusy: IConnectExtensionKind | undefined;
	/** Result of the last connect call, shown in that extension's card, with a Check Again button if `checkAgain`. */
	connectMessages: { [K in IConnectExtensionKind]?: { readonly text: string; readonly error: boolean; readonly checkAgain?: boolean } };
	/** A connect call ended before its install finished: the state is refreshed when the user returns to the step. */
	connectPending: boolean;
	/** The provider whose key is being saved (every Save button is `aria-disabled`). */
	apiKeyBusy: IApiKeyProvider | undefined;
	/** Result of the last save, shown in that provider's row. */
	apiKeyMessages: { [K in IApiKeyProvider]?: { readonly text: string; readonly error: boolean } };
	/** Keys typed but not saved yet, so a re-render keeps them. Cleared when saving starts. */
	apiKeyDrafts: { [K in IApiKeyProvider]: string };
	/** Hugging Face search text, kept across re-renders. */
	huggingFaceQuery: string;
	/** The Hugging Face call in flight (its buttons are `aria-disabled`). */
	huggingFaceBusy: 'search' | 'models' | undefined;
	/** Results of the last search. */
	huggingFaceRepos: IHuggingFaceRepo[] | undefined;
	/** The repo whose sizes are shown (or loading). */
	huggingFaceRepo: IHuggingFaceRepo | undefined;
	/** The sizes (quantizations) of {@link huggingFaceRepo}, as installable models. */
	huggingFaceModels: IOnboardingModel[] | undefined;
	/** Result or error of the last Hugging Face call. */
	huggingFaceMessage: { readonly text: string; readonly error: boolean } | undefined;
}

/** Services the steps use, owned by the modal. */
export interface IOnboardingStepServices {
	readonly themeService: IWorkbenchThemeService;
	readonly keybindingService: IKeybindingService;
	readonly clipboardService: IClipboardService;
	readonly openerService: IOpenerService;
}

/** What a step renderer can use. Everything is scoped to one render of the step. */
export interface IOnboardingStepContext {
	/** Disposed when the step is re-rendered, left, or the modal closes. */
	readonly store: DisposableStore;
	readonly backend: ILocalCodeOnboardingBackend;
	readonly backendState: OnboardingBackendState;
	/** Settings with the user's choices applied. */
	readonly settings: Readonly<IOnboardingSettings>;
	readonly session: IOnboardingSession;
	readonly services: IOnboardingStepServices;
	/**
	 * Applies a choice through the extension. A choice the extension does not save is reverted
	 * and the step shows an error.
	 */
	applySettings(patch: ISettingsPatch): void;
	/** Loads the state again (e.g. "Check Again"). */
	refreshState(): void;
	/** Renders the step again, keeping the focused control. Does nothing once this render is disposed. */
	rerender(): void;
	/**
	 * Renders this step again if it is still the current step, also after this render was
	 * disposed (e.g. when a call that re-rendered the step returns).
	 */
	rerenderStep(): void;
	/** Starts installing a model; progress shows in the model step. */
	startInstall(model: IOnboardingModel): void;
	registerFocusable<T extends HTMLElement>(element: T): T;
	/** Focuses the first element in the step content matching `selector`. */
	focusSelector(selector: string): void;
	/** Roving tabindex and arrow key navigation for a radiogroup. */
	setupRadioGroup(items: HTMLElement[], selectedIndex: number): void;
	/** Escape calls handlers from the innermost (last registered) out; `true` stops there. */
	onEscape(handler: () => boolean): void;
	alert(message: string): void;
}

/** One step of the onboarding. */
export interface ILocalCodeOnboardingStep {
	readonly id: LocalCodeOnboardingStepId;
	/** Whether the step shows extension data (loading and unavailable states). */
	readonly needsBackend: boolean;
	title(): string;
	subtitle(backendState: OnboardingBackendState): string;
	render(container: HTMLElement, context: IOnboardingStepContext): void;
}
