/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, clearNode, EventType, getActiveWindow } from '../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../base/browser/keyboardEvent.js';
import { renderIcon } from '../../../../base/browser/ui/iconLabel/iconLabels.js';
import { disposableTimeout } from '../../../../base/common/async.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { KeyCode } from '../../../../base/common/keyCodes.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { IAccessibilityService } from '../../../../platform/accessibility/common/accessibility.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { IWorkbenchThemeService } from '../../../services/themes/common/workbenchThemeService.js';
import { DEFAULT_ONBOARDING_SETTINGS, IInstallOutcome, ILocalCodeOnboardingBackend, IOnboardingModel, IOnboardingSettings, ISettingsPatch } from '../common/localCodeOnboarding.js';
import { finishStep } from './steps/finishStep.js';
import { accountsStep } from './steps/accountsStep.js';
import { isInstallRunning, modelsStep } from './steps/modelsStep.js';
import { themeStep, welcomeStep } from './steps/personalizeSteps.js';
import { computerStep, helpStep } from './steps/preferenceSteps.js';
import { sharingStep } from './steps/sharingStep.js';
import { ILocalCodeOnboardingStep, IOnboardingSession, IOnboardingStepContext, LocalCodeOnboardingStepId, OnboardingBackendState } from './steps/stepContext.js';
import { renderMessage } from './steps/stepWidgets.js';

/** Restores `key` in both settings objects to the values it had before a failed choice. */
function revertSetting<K extends keyof IOnboardingSettings>(chosen: ISettingsPatch, settings: IOnboardingSettings, key: K, previousChosen: ISettingsPatch, previousSettings: IOnboardingSettings): void {
	if (previousChosen[key] === undefined) {
		delete chosen[key];
	} else {
		chosen[key] = previousChosen[key];
	}
	settings[key] = previousSettings[key];
}

const STEPS: readonly ILocalCodeOnboardingStep[] = [welcomeStep, themeStep, modelsStep, accountsStep, computerStep, helpStep, sharingStep, finishStep];

/** Command run by Finish. */
export const LOCAL_CODE_ONBOARDING_FINISH_COMMAND = 'workbench.action.chat.open';

/**
 * The LocalCode onboarding: a centered modal with progress dots and eight steps. Modelled on
 * upstream's `OnboardingVariationA` (welcomeOnboarding), without sign-in or telemetry.
 * One instance is shown once; open a new instance to show the onboarding again.
 */
export class LocalCodeOnboardingModal extends Disposable {

	private readonly _onDidClose = this._register(new Emitter<void>());
	readonly onDidClose: Event<void> = this._onDidClose.event;

	private overlay: HTMLElement | undefined;
	private bodyEl: HTMLElement | undefined;
	private progressContainer: HTMLElement | undefined;
	private stepLabelEl: HTMLElement | undefined;
	private titleEl: HTMLElement | undefined;
	private subtitleEl: HTMLElement | undefined;
	private contentEl: HTMLElement | undefined;
	private closeButton: HTMLButtonElement | undefined;
	private skipButton: HTMLButtonElement | undefined;
	private backButton: HTMLButtonElement | undefined;
	private nextButton: HTMLButtonElement | undefined;

	private currentStepIndex = 0;
	private readonly disposables = this._register(new DisposableStore());
	private readonly stepDisposables = this._register(new DisposableStore());
	private readonly footerFocusableElements: HTMLElement[] = [];
	private readonly stepFocusableElements: HTMLElement[] = [];
	private readonly escapeHandlers: (() => boolean)[] = [];
	private previouslyFocusedElement: HTMLElement | undefined;
	private shown = false;
	private closing = false;

	private backendState: OnboardingBackendState = { kind: 'loading' };
	private settings: IOnboardingSettings = { ...DEFAULT_ONBOARDING_SETTINGS };
	/** Choices made here; they win over values loaded from the extension. */
	private readonly chosenSettings: ISettingsPatch = {};
	private stateRequest = 0;
	private readonly session: IOnboardingSession = {
		install: undefined,
		installStartedHere: false,
		announcedQuarter: 0,
		installMessage: undefined,
		installedModel: false,
		installedThemes: undefined,
		sharingChoice: undefined,
		sharingMessage: undefined,
		sharingBusy: false,
		settingsError: undefined,
		joinHostId: undefined,
		joinAddress: '',
		joinCode: '',
		connectBusy: undefined,
		connectMessages: {},
		connectPending: false,
		apiKeyBusy: undefined,
		apiKeyMessages: {},
		apiKeyDrafts: { anthropic: '', openai: '' },
		huggingFaceQuery: '',
		huggingFaceBusy: undefined,
		huggingFaceRepos: undefined,
		huggingFaceRepo: undefined,
		huggingFaceModels: undefined,
		huggingFaceMessage: undefined,
	};

	constructor(
		private readonly backend: ILocalCodeOnboardingBackend,
		@ILayoutService private readonly layoutService: ILayoutService,
		@IWorkbenchThemeService private readonly themeService: IWorkbenchThemeService,
		@ICommandService private readonly commandService: ICommandService,
		@IAccessibilityService private readonly accessibilityService: IAccessibilityService,
		@IKeybindingService private readonly keybindingService: IKeybindingService,
		@IClipboardService private readonly clipboardService: IClipboardService,
		@IOpenerService private readonly openerService: IOpenerService,
	) {
		super();
	}

	get isShowing(): boolean {
		return !!this.overlay && !this.closing;
	}

	get currentStep(): LocalCodeOnboardingStepId {
		return STEPS[this.currentStepIndex].id;
	}

	show(): void {
		if (this.shown) {
			return;
		}
		this.shown = true;
		this.previouslyFocusedElement = getActiveWindow().document.activeElement as HTMLElement | undefined;

		const container = this.layoutService.activeContainer;

		this.overlay = append(container, $('.lco-overlay'));
		this.overlay.setAttribute('role', 'dialog');
		this.overlay.setAttribute('aria-modal', 'true');
		this.overlay.setAttribute('aria-label', localize('lco.aria', "Set Up LocalCode"));

		const card = append(this.overlay, $('.lco-card'));

		this.closeButton = append(card, $<HTMLButtonElement>('button.lco-close-btn'));
		this.closeButton.type = 'button';
		this.closeButton.setAttribute('aria-label', localize('lco.close', "Close"));
		this.closeButton.title = localize('lco.close', "Close");
		this.closeButton.appendChild(renderIcon(Codicon.close));

		// Header: LocalCode mark and progress
		const header = append(card, $('.lco-header'));
		const brand = append(header, $('.lco-brand'));
		const mark = append(brand, $('span.lco-brand-mark'));
		mark.setAttribute('aria-hidden', 'true');
		mark.appendChild(renderIcon(Codicon.sparkle));
		append(brand, $('span.lco-brand-name')).textContent = 'LocalCode';
		this.progressContainer = append(header, $('.lco-progress'));
		this.stepLabelEl = $('span.lco-step-label');

		// Body
		this.bodyEl = append(card, $('.lco-body'));
		this.bodyEl.setAttribute('role', 'group');
		this.titleEl = append(this.bodyEl, $('h2.lco-step-title'));
		this.subtitleEl = append(this.bodyEl, $('p.lco-step-subtitle'));
		this.contentEl = append(this.bodyEl, $('.lco-step-content'));

		// Footer
		const footer = append(card, $('.lco-footer'));
		const footerLeft = append(footer, $('.lco-footer-left'));
		this.skipButton = append(footerLeft, $<HTMLButtonElement>('button.lco-btn.lco-btn-ghost'));
		this.skipButton.type = 'button';
		this.skipButton.textContent = localize('lco.skip', "Skip");
		this.skipButton.setAttribute('aria-label', localize('lco.skip.aria', "Skip setup"));
		const footerRight = append(footer, $('.lco-footer-right'));
		this.backButton = append(footerRight, $<HTMLButtonElement>('button.lco-btn.lco-btn-secondary'));
		this.backButton.type = 'button';
		this.backButton.textContent = localize('lco.back', "Back");
		this.nextButton = append(footerRight, $<HTMLButtonElement>('button.lco-btn.lco-btn-primary'));
		this.nextButton.type = 'button';
		this.footerFocusableElements.push(this.skipButton, this.backButton, this.nextButton);

		this.renderProgress();
		this.renderStep();
		this.updateButtonStates();

		this.disposables.add(addDisposableListener(this.closeButton, EventType.CLICK, () => this.close(false)));
		this.disposables.add(addDisposableListener(this.skipButton, EventType.CLICK, () => this.close(false)));
		this.disposables.add(addDisposableListener(this.backButton, EventType.CLICK, () => this.prevStep()));
		this.disposables.add(addDisposableListener(this.nextButton, EventType.CLICK, () => {
			if (this.isLastStep()) {
				this.close(true);
			} else {
				this.nextStep();
			}
		}));

		// Focus that leaves the modal (e.g. a click on the workbench behind it) comes back.
		const overlayForFocus = this.overlay;
		this.disposables.add(addDisposableListener(overlayForFocus.ownerDocument, EventType.FOCUS_IN, (e: FocusEvent) => {
			if (this.isShowing && e.target instanceof Node && !overlayForFocus.contains(e.target)) {
				this.focusCurrentStepElement();
			}
		}));

		this.disposables.add(addDisposableListener(this.overlay, EventType.KEY_DOWN, (e: KeyboardEvent) => {
			const event = new StandardKeyboardEvent(e);
			// Keep keyboard shortcuts away from the workbench while the modal is open.
			e.stopPropagation();
			if (event.keyCode === KeyCode.Escape) {
				e.preventDefault();
				this.handleEscape();
				return;
			}
			if (event.keyCode === KeyCode.Tab) {
				this.trapTab(e, event.shiftKey);
			}
		}));

		// Entrance animation
		this.overlay.classList.add('entering');
		const overlay = this.overlay;
		getActiveWindow().requestAnimationFrame(() => {
			overlay.classList.remove('entering');
			overlay.classList.add('visible');
		});

		this.focusCurrentStepElement();

		this.loadState(false);
		void this.themeService.getColorThemes().then(themes => {
			this.session.installedThemes = new Set(themes.map(theme => theme.settingsId));
			this.rerenderIfCurrent(LocalCodeOnboardingStepId.Theme);
		}, () => { /* keep every theme card */ });
	}

	/** Brings focus back into the modal (e.g. the show command while it is open). */
	focus(): void {
		if (!this.isShowing) {
			return;
		}
		const active = getActiveWindow().document.activeElement;
		if (!active || !this.overlay?.contains(active)) {
			this.focusCurrentStepElement();
		}
	}

	/** Closes the modal; `completed` when the user finished every step. */
	close(completed: boolean): void {
		if (!this.overlay || this.closing) {
			return;
		}
		this.closing = true;
		void this.backend.didClose({ completed, installedModel: this.session.installedModel });

		const overlay = this.overlay;
		const finish = () => {
			if (!this.overlay) {
				return;
			}
			this.removeFromDOM();
			this._onDidClose.fire();
			if (completed) {
				void this.commandService.executeCommand(LOCAL_CODE_ONBOARDING_FINISH_COMMAND);
			}
		};

		if (this.accessibilityService.isMotionReduced()) {
			finish();
			return;
		}
		overlay.classList.remove('visible');
		overlay.classList.add('exiting');
		this.disposables.add(addDisposableListener(overlay, 'transitionend', finish));
		this.disposables.add(disposableTimeout(finish, 400));
	}

	private handleEscape(): void {
		for (let i = this.escapeHandlers.length - 1; i >= 0; i--) {
			if (this.escapeHandlers[i]()) {
				return;
			}
		}
		this.close(false);
	}

	// ---- State ------------------------------------------------------------------------------

	private loadState(refresh: boolean): void {
		const request = ++this.stateRequest;
		if (refresh) {
			this.backendState = { kind: 'loading' };
			this.rerenderIfNeedsBackend();
		}
		void this.backend.getState(refresh).then(state => {
			if (request !== this.stateRequest || !this.overlay) {
				return;
			}
			if (state) {
				this.backendState = { kind: 'ready', state };
				this.settings = { ...DEFAULT_ONBOARDING_SETTINGS, ...state.settings, ...this.chosenSettings };
				if (!this.session.install && isInstallRunning(state.install)) {
					this.session.install = state.install;
					this.session.installStartedHere = false;
				}
				if (this.session.sharingChoice === undefined) {
					this.session.sharingChoice = state.sharing.sharing ? 'share' : undefined;
				}
			} else {
				this.backendState = { kind: 'unavailable' };
			}
			const step = STEPS[this.currentStepIndex];
			if (step.needsBackend || step.id === LocalCodeOnboardingStepId.Welcome) {
				this.rerender();
			}
		});
	}

	private async applySettings(patch: ISettingsPatch): Promise<void> {
		const keys = Object.keys(patch) as (keyof IOnboardingSettings)[];
		const previousSettings = { ...this.settings };
		const previousChosen = { ...this.chosenSettings };
		Object.assign(this.chosenSettings, patch);
		this.settings = { ...this.settings, ...patch };

		const applied = await this.backend.applySettings(patch);
		// Keys the extension did not save, unless a newer choice replaced them meanwhile.
		const dropped = keys.filter(key => applied?.[key] === undefined && this.chosenSettings[key] === patch[key]);
		if (dropped.length === 0) {
			if (this.session.settingsError) {
				this.session.settingsError = undefined;
				this.rerenderIfShowing();
			}
			return;
		}
		for (const key of dropped) {
			revertSetting(this.chosenSettings, this.settings, key, previousChosen, previousSettings);
		}
		this.session.settingsError = applied === undefined || this.backendState.kind === 'unavailable'
			? localize('lco.settings.unavailable', "Couldn't save this choice. LocalCode AI isn't available right now.")
			: localize('lco.settings.failed', "Couldn't save this choice. Try again, or change it later in Settings.");
		if (this.isShowing) {
			this.accessibilityService.alert(this.session.settingsError);
			this.rerenderIfShowing();
		}
	}

	private startInstall(model: IOnboardingModel): void {
		if (isInstallRunning(this.session.install)) {
			return;
		}
		this.session.install = { state: 'downloading', name: model.name, fraction: 0 };
		this.session.installStartedHere = true;
		this.session.announcedQuarter = 0;
		this.session.installMessage = undefined;
		this.accessibilityService.alert(localize('lco.install.started', "Downloading {0}", model.name));
		this.rerenderIfCurrent(LocalCodeOnboardingStepId.Models, '.lco-progress-panel .lco-btn');
		void this.backend.installModel(model.name, model.role).then(outcome => this.onInstallFinished(model, outcome));
	}

	private onInstallFinished(model: IOnboardingModel, outcome: IInstallOutcome): void {
		this.session.install = undefined;
		this.session.installStartedHere = false;
		let text: string;
		switch (outcome.kind) {
			case 'installed':
				this.session.installedModel = true;
				if (this.backendState.kind === 'ready') {
					const state = this.backendState.state;
					this.backendState = {
						kind: 'ready',
						state: { ...state, installedModels: [...state.installedModels, model.name], models: state.models.map(m => m.name === model.name ? { ...m, installed: true } : m) },
					};
				}
				this.session.huggingFaceModels = this.session.huggingFaceModels?.map(m => m.name === model.name ? { ...m, installed: true } : m);
				text = localize('lco.install.done', "{0} is installed. It's in the model picker below the chat input.", model.name);
				break;
			case 'cancelled':
				text = localize('lco.install.cancelled', "Download of {0} cancelled.", model.name);
				break;
			case 'busy':
				text = localize('lco.install.busy', "Another download is already running. Wait for it to finish, then try again.");
				break;
			case 'failed':
				text = outcome.message
					? localize('lco.install.failedMessage', "Couldn't install {0}: {1}", model.name, outcome.message)
					: localize('lco.install.failed', "Couldn't install {0}.", model.name);
				break;
		}
		this.session.installMessage = { text, error: outcome.kind === 'failed' || outcome.kind === 'busy' };
		if (this.isShowing) {
			this.accessibilityService.alert(text);
			this.rerenderIfCurrent(LocalCodeOnboardingStepId.Models);
		}
	}

	// ---- Steps ------------------------------------------------------------------------------

	private nextStep(): void {
		if (this.currentStepIndex < STEPS.length - 1) {
			this.currentStepIndex++;
			this.onStepChanged();
		}
	}

	private prevStep(): void {
		if (this.currentStepIndex > 0) {
			this.currentStepIndex--;
			this.onStepChanged();
		}
	}

	private onStepChanged(): void {
		this.session.settingsError = undefined;
		if (this.session.connectPending && STEPS[this.currentStepIndex].id === LocalCodeOnboardingStepId.Accounts) {
			// An extension may have finished installing since the user left the step.
			this.session.connectPending = false;
			this.loadState(true);
		}
		this.renderStep();
		this.renderProgress();
		this.updateButtonStates();
		this.focusCurrentStepElement();
	}

	private isLastStep(): boolean {
		return this.currentStepIndex === STEPS.length - 1;
	}

	private renderProgress(): void {
		if (!this.progressContainer || !this.stepLabelEl) {
			return;
		}
		clearNode(this.progressContainer);
		for (let i = 0; i < STEPS.length; i++) {
			const dot = append(this.progressContainer, $('span.lco-progress-dot'));
			dot.setAttribute('aria-hidden', 'true');
			if (i === this.currentStepIndex) {
				dot.classList.add('active');
			} else if (i < this.currentStepIndex) {
				dot.classList.add('completed');
			}
		}
		this.progressContainer.appendChild(this.stepLabelEl);
		this.stepLabelEl.textContent = localize('lco.stepOf', "Step {0} of {1}", this.currentStepIndex + 1, STEPS.length);
	}

	private renderStep(): void {
		if (!this.titleEl || !this.subtitleEl || !this.contentEl || !this.bodyEl) {
			return;
		}
		this.stepDisposables.clear();
		this.stepFocusableElements.length = 0;
		this.escapeHandlers.length = 0;

		const step = STEPS[this.currentStepIndex];
		this.titleEl.textContent = step.title();
		this.subtitleEl.textContent = step.subtitle(this.backendState);
		clearNode(this.contentEl);
		// Moving to another step fades the body in; re-rendering the same step (live state) doesn't.
		if (this.contentEl.dataset.step !== step.id) {
			this.bodyEl.classList.remove('lco-step-enter');
			void this.bodyEl.offsetWidth; // restart the animation
			this.bodyEl.classList.add('lco-step-enter');
		}
		this.contentEl.dataset.step = step.id;

		const store = this.stepDisposables.add(new DisposableStore());
		step.render(this.contentEl, this.createStepContext(store, step.id));
		if (this.session.settingsError) {
			renderMessage(this.contentEl, { text: this.session.settingsError, error: true }).classList.add('lco-settings-error');
		}

		this.bodyEl.setAttribute('aria-label', localize('lco.step.aria', "Step {0} of {1}: {2}", this.currentStepIndex + 1, STEPS.length, step.title()));
	}

	private createStepContext(store: DisposableStore, stepId: LocalCodeOnboardingStepId): IOnboardingStepContext {
		return {
			store,
			backend: this.backend,
			backendState: this.backendState,
			settings: this.settings,
			session: this.session,
			services: {
				themeService: this.themeService,
				keybindingService: this.keybindingService,
				clipboardService: this.clipboardService,
				openerService: this.openerService,
			},
			applySettings: patch => void this.applySettings(patch),
			refreshState: () => this.loadState(true),
			rerender: () => {
				if (!store.isDisposed) {
					this.rerender();
				}
			},
			rerenderStep: () => this.rerenderIfCurrent(stepId),
			startInstall: model => this.startInstall(model),
			registerFocusable: element => {
				this.stepFocusableElements.push(element);
				return element;
			},
			focusSelector: selector => this.contentEl?.querySelector<HTMLElement>(selector)?.focus(),
			setupRadioGroup: (items, selectedIndex) => this.setupRadioGroupNavigation(store, items, selectedIndex),
			onEscape: handler => {
				this.escapeHandlers.push(handler);
				store.add(toDisposable(() => {
					const index = this.escapeHandlers.indexOf(handler);
					if (index >= 0) {
						this.escapeHandlers.splice(index, 1);
					}
				}));
			},
			alert: message => this.accessibilityService.alert(message),
		};
	}

	/** Renders the current step again, keeping focus on the same control when it still exists. */
	private rerender(focusSelector?: string): void {
		if (!this.contentEl) {
			return;
		}
		const active = getActiveWindow().document.activeElement as HTMLElement | null;
		const focusedIndex = active && this.contentEl.contains(active) ? this.stepFocusableElements.indexOf(active) : -1;
		const focusInContent = !!active && this.contentEl.contains(active);
		this.renderStep();
		const preferred = focusSelector ? this.contentEl.querySelector<HTMLElement>(focusSelector) : null;
		if (preferred) {
			preferred.focus();
		} else if (focusInContent || active === null || active === getActiveWindow().document.body) {
			const target = focusedIndex >= 0 ? this.stepFocusableElements[focusedIndex] : undefined;
			if (target?.isConnected) {
				target.focus();
			} else {
				this.focusCurrentStepElement();
			}
		}
	}

	private rerenderIfCurrent(stepId: LocalCodeOnboardingStepId, focusSelector?: string): void {
		if (this.isShowing && STEPS[this.currentStepIndex].id === stepId) {
			this.rerender(focusSelector);
		}
	}

	private rerenderIfShowing(): void {
		if (this.isShowing) {
			this.rerender();
		}
	}

	private rerenderIfNeedsBackend(): void {
		if (this.isShowing && STEPS[this.currentStepIndex].needsBackend) {
			this.rerender();
		}
	}

	private updateButtonStates(): void {
		if (this.backButton) {
			this.backButton.style.display = this.currentStepIndex === 0 ? 'none' : '';
		}
		if (this.skipButton) {
			this.skipButton.style.display = this.isLastStep() ? 'none' : '';
		}
		if (this.nextButton) {
			this.nextButton.textContent = this.isLastStep()
				? localize('lco.finish', "Finish")
				: localize('lco.continue', "Continue");
		}
	}

	// ---- Keyboard ---------------------------------------------------------------------------

	/**
	 * WAI-ARIA radio-group keyboard navigation: arrow keys, Home and End move focus and select,
	 * and only the selected item is in the tab order.
	 */
	private setupRadioGroupNavigation(store: DisposableStore, items: HTMLElement[], selectedIndex: number): void {
		for (let i = 0; i < items.length; i++) {
			items[i].setAttribute('tabindex', i === selectedIndex ? '0' : '-1');
		}
		for (let i = 0; i < items.length; i++) {
			store.add(addDisposableListener(items[i], EventType.KEY_DOWN, (e: KeyboardEvent) => {
				const event = new StandardKeyboardEvent(e);
				let newIndex: number | undefined;
				if (event.keyCode === KeyCode.RightArrow || event.keyCode === KeyCode.DownArrow) {
					newIndex = (i + 1) % items.length;
				} else if (event.keyCode === KeyCode.LeftArrow || event.keyCode === KeyCode.UpArrow) {
					newIndex = (i - 1 + items.length) % items.length;
				} else if (event.keyCode === KeyCode.Home) {
					newIndex = 0;
				} else if (event.keyCode === KeyCode.End) {
					newIndex = items.length - 1;
				}
				if (newIndex !== undefined) {
					e.preventDefault();
					e.stopPropagation();
					items[i].setAttribute('tabindex', '-1');
					items[newIndex].setAttribute('tabindex', '0');
					items[newIndex].focus();
					items[newIndex].click();
				}
			}));
		}
	}

	private trapTab(e: KeyboardEvent, shiftKey: boolean): void {
		const allFocusable = this.getFocusableElements();
		if (allFocusable.length === 0) {
			e.preventDefault();
			return;
		}
		const first = allFocusable[0];
		const last = allFocusable[allFocusable.length - 1];
		const active = getActiveWindow().document.activeElement;
		if (shiftKey && active === first) {
			e.preventDefault();
			last.focus();
		} else if (!shiftKey && active === last) {
			e.preventDefault();
			first.focus();
		}
	}

	private getFocusableElements(): HTMLElement[] {
		return [...(this.closeButton ? [this.closeButton] : []), ...this.stepFocusableElements, ...this.footerFocusableElements].filter(element => this.isTabbable(element));
	}

	private focusCurrentStepElement(): void {
		const stepFocusable = this.stepFocusableElements.find(element => this.isTabbable(element));
		(stepFocusable ?? this.nextButton ?? this.closeButton)?.focus();
	}

	private isTabbable(element: HTMLElement): boolean {
		if (!element.isConnected || element.getAttribute('aria-hidden') === 'true' || element.tabIndex === -1 || element.hasAttribute('disabled')) {
			return false;
		}
		const computedStyle = getActiveWindow().getComputedStyle(element);
		return computedStyle.display !== 'none' && computedStyle.visibility !== 'hidden';
	}

	// ---- Cleanup ----------------------------------------------------------------------------

	private removeFromDOM(): void {
		if (this.overlay) {
			this.overlay.remove();
			this.overlay = undefined;
		}
		this.bodyEl = undefined;
		this.progressContainer = undefined;
		this.stepLabelEl = undefined;
		this.titleEl = undefined;
		this.subtitleEl = undefined;
		this.contentEl = undefined;
		this.closeButton = undefined;
		this.skipButton = undefined;
		this.backButton = undefined;
		this.nextButton = undefined;
		this.footerFocusableElements.length = 0;
		this.stepFocusableElements.length = 0;
		this.escapeHandlers.length = 0;
		this.stepDisposables.clear();
		this.disposables.clear();

		if (this.previouslyFocusedElement?.isConnected) {
			this.previouslyFocusedElement.focus();
		}
		this.previouslyFocusedElement = undefined;
	}

	override dispose(): void {
		this.removeFromDOM();
		super.dispose();
	}
}
