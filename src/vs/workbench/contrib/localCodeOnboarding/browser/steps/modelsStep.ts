/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, EventType, addDisposableListener, append } from '../../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../../base/browser/keyboardEvent.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { RunOnceScheduler } from '../../../../../base/common/async.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { KeyCode } from '../../../../../base/common/keyCodes.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { IHuggingFaceRepo, IInstallStatus, IOnboardingModel, OnboardingFit } from '../../common/localCodeOnboarding.js';
import { ILocalCodeOnboardingStep, IOnboardingStepContext, LocalCodeOnboardingStepId } from './stepContext.js';
import { renderBackendState, renderBusy, renderButton, renderLink, renderMessage, renderSection, renderSwitch, setButtonBusy, withDetail } from './stepWidgets.js';

/** How often a running download is polled. */
export const INSTALL_POLL_INTERVAL = 500;

const OLLAMA_DOWNLOAD_URL = 'https://ollama.com/download';

/** Search text of the "Uncensored / Abliterated" shortcut (same as the extension's). */
const UNCENSORED_QUERY = 'abliterated';

function fitBadge(fit: OnboardingFit): { icon: ThemeIcon; label: string } {
	switch (fit) {
		case 'fits': return { icon: Codicon.check, label: localize('lco.fit.fits', "Runs well") };
		case 'tight': return { icon: Codicon.warning, label: localize('lco.fit.tight', "May be slow") };
		case 'too-large': return { icon: Codicon.error, label: localize('lco.fit.tooLarge', "Too large for this computer") };
		case 'no-disk': return { icon: Codicon.error, label: localize('lco.fit.noDisk', "Not enough disk space") };
	}
}

export function isInstallRunning(status: IInstallStatus | undefined): boolean {
	return status?.state === 'downloading' || status?.state === 'verifying';
}

/** Step 3: online models and free local models. */
export const modelsStep: ILocalCodeOnboardingStep = {
	id: LocalCodeOnboardingStepId.Models,
	needsBackend: true,
	title: () => localize('lco.models.title', "AI Models"),
	subtitle: () => localize('lco.models.subtitle', "LocalCode runs AI models on this computer, so they work offline. Free online models are optional."),
	render(container: HTMLElement, context: IOnboardingStepContext): void {
		if (!renderBackendState(container, context) || context.backendState.kind !== 'ready') {
			return;
		}
		const state = context.backendState.state;
		const session = context.session;

		// Online models: the visible consent text is the consent.
		const online = append(container, $('.lco-online'));
		renderSwitch(online, context, {
			label: localize('lco.models.online', "Use Free Online Models"),
			checked: context.settings.onlineEnabled,
			onChange: onlineEnabled => context.applySettings({ onlineEnabled }),
		});
		append(online, $('p.lco-consent')).textContent = state.onlineConsent;

		if (!state.ollamaRunning) {
			const panel = append(container, $('.lco-panel.lco-ollama-missing'));
			const icon = append(panel, $('span.lco-panel-icon'));
			icon.setAttribute('aria-hidden', 'true');
			icon.appendChild(renderIcon(Codicon.info));
			const text = append(panel, $('.lco-panel-text'));
			append(text, $('.lco-panel-title')).textContent = localize('lco.ollama.title', "Ollama Isn't Running");
			const hint = append(text, $('.lco-hint'));
			hint.append(localize('lco.ollama.description', "Local models run in Ollama, a free app. Install and start it, then check again. "));
			renderLink(hint, context, localize('lco.ollama.download', "Download Ollama"), OLLAMA_DOWNLOAD_URL);
			renderButton(panel, context, localize('lco.checkAgain', "Check Again"), 'secondary', () => context.refreshState());
		}

		const memory = state.system.freeDiskGB !== undefined
			? localize('lco.models.systemDisk', "Suggested for this computer: {0} GB memory, {1} GB free disk space.", state.system.totalRamGB, state.system.freeDiskGB)
			: localize('lco.models.system', "Suggested for this computer: {0} GB memory.", state.system.totalRamGB);
		renderSection(container, localize('lco.models.local', "Free Local Models"), memory);

		const running = isInstallRunning(session.install);
		const list = append(container, $('.lco-model-list'));
		list.setAttribute('role', 'list');
		for (const model of state.models) {
			renderModel(list, context, model, running || !state.ollamaRunning);
		}
		if (state.models.length === 0) {
			append(list, $('.lco-hint')).textContent = localize('lco.models.none', "No suggestions for this computer yet.");
		}

		renderHuggingFace(container, context, running || !state.ollamaRunning);

		if (running && session.install) {
			renderProgress(container, context, session.install);
		}
		renderMessage(container, session.installMessage);
	},
};

/** `85.6k`, `1.2M` */
function formatCount(n: number): string {
	return n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n);
}

/** Search Hugging Face (or paste a link), choose a repo, then install one of its sizes. */
function renderHuggingFace(container: HTMLElement, context: IOnboardingStepContext, installDisabled: boolean): void {
	const session = context.session;
	renderSection(container, localize('lco.hf.title', "Models from Hugging Face"),
		localize('lco.hf.hint', "Search any GGUF model on huggingface.co, or paste a link. Includes fine-tunes and uncensored (abliterated) models."));

	const search = async (query: string) => {
		if (session.huggingFaceBusy) {
			return;
		}
		query = query.trim();
		if (!query) {
			session.huggingFaceMessage = { text: localize('lco.hf.empty', "Enter words to search for, or paste a Hugging Face link."), error: true };
			context.alert(session.huggingFaceMessage.text);
			context.rerender();
			return;
		}
		session.huggingFaceQuery = query;
		session.huggingFaceBusy = 'search';
		session.huggingFaceMessage = undefined;
		session.huggingFaceRepo = undefined;
		session.huggingFaceModels = undefined;
		context.rerender();
		const result = await context.backend.searchHuggingFace(query);
		session.huggingFaceBusy = undefined;
		if (result.kind === 'ok') {
			session.huggingFaceRepos = result.repos;
			session.huggingFaceMessage = result.repos.length
				? undefined
				: { text: localize('lco.hf.none', "No GGUF models found. Try other words, or look for a GGUF version of the model."), error: false };
			context.alert(session.huggingFaceMessage?.text ?? localize('lco.hf.found', "{0} models found", result.repos.length));
		} else {
			session.huggingFaceRepos = undefined;
			session.huggingFaceMessage = { text: withDetail(localize('lco.hf.searchFailed', "Couldn't search Hugging Face."), result.message), error: true };
			context.alert(session.huggingFaceMessage.text);
		}
		context.rerenderStep();
	};

	const choose = async (repo: IHuggingFaceRepo) => {
		if (session.huggingFaceBusy) {
			return;
		}
		session.huggingFaceBusy = 'models';
		session.huggingFaceRepo = repo;
		session.huggingFaceModels = undefined;
		session.huggingFaceMessage = undefined;
		context.rerender();
		const result = await context.backend.huggingFaceModels(repo.id);
		session.huggingFaceBusy = undefined;
		if (result.kind === 'ok' && result.models.length) {
			session.huggingFaceModels = result.models;
			context.alert(localize('lco.hf.sizes', "{0}: {1} sizes", repo.id, result.models.length));
		} else {
			session.huggingFaceRepo = undefined;
			session.huggingFaceMessage = result.kind === 'ok'
				? { text: localize('lco.hf.noGguf', "{0} has no GGUF model file Ollama can download. Look for another upload of this model.", repo.id), error: true }
				: result.kind === 'splitOnly'
					? { text: localize('lco.hf.splitOnly', "{0} only has sizes split into several files ({1}), which Ollama can't download yet. Look for an upload of this model in one file.", repo.id, result.splitQuants.join(', ')), error: true }
					: { text: withDetail(localize('lco.hf.listFailed', "Couldn't list the files of {0}.", repo.id), result.message), error: true };
			context.alert(session.huggingFaceMessage.text);
		}
		context.rerenderStep();
	};

	const form = append(container, $('.lco-hf-form'));
	const input = context.registerFocusable(append(form, $<HTMLInputElement>('input.lco-input.lco-hf-input')));
	input.type = 'search';
	input.spellcheck = false;
	input.value = session.huggingFaceQuery;
	input.placeholder = localize('lco.hf.placeholder', "e.g. qwen coder, or huggingface.co/user/model-GGUF");
	input.setAttribute('aria-label', localize('lco.hf.inputAria', "Search Hugging Face models"));
	context.store.add(addDisposableListener(input, EventType.INPUT, () => { session.huggingFaceQuery = input.value; }));
	context.store.add(addDisposableListener(input, EventType.KEY_DOWN, e => {
		if (new StandardKeyboardEvent(e).keyCode === KeyCode.Enter) {
			e.preventDefault();
			void search(input.value);
		}
	}));
	const searchButton = renderButton(form, context, localize('lco.hf.search', "Search"), 'secondary', () => void search(input.value));
	const uncensored = renderButton(form, context, localize('lco.hf.uncensored', "Uncensored / Abliterated"), 'secondary', () => {
		input.value = UNCENSORED_QUERY;
		void search(UNCENSORED_QUERY);
	});
	setButtonBusy(searchButton, !!session.huggingFaceBusy);
	setButtonBusy(uncensored, !!session.huggingFaceBusy);

	if (session.huggingFaceBusy) {
		renderBusy(container, session.huggingFaceBusy === 'search'
			? localize('lco.hf.searching', "Searching Hugging Face…")
			: localize('lco.hf.loadingSizes', "Loading the sizes of {0}…", session.huggingFaceRepo?.id ?? ''));
	}
	renderMessage(container, session.huggingFaceMessage);

	const repo = session.huggingFaceRepo;
	if (repo && session.huggingFaceModels) {
		const header = append(container, $('.lco-hf-header'));
		renderButton(header, context, localize('lco.hf.back', "Back to Results"), 'secondary', () => {
			session.huggingFaceRepo = undefined;
			session.huggingFaceModels = undefined;
			context.rerender();
		});
		append(header, $('span.lco-model-name')).textContent = repo.id;
		append(container, $('.lco-hint')).textContent = localize('lco.hf.sizeHint', "Smaller sizes use less memory; larger ones answer a little better.");
		if (repo.uncensored) {
			append(container, $('.lco-hint.lco-hf-warning')).textContent = localize('lco.hf.uncensoredNote', "Uncensored and abliterated models have their refusal training removed, so they answer requests other models decline. You are responsible for how you use them.");
		}
		const list = append(container, $('.lco-model-list'));
		list.setAttribute('role', 'list');
		for (const model of session.huggingFaceModels) {
			renderModel(list, context, model, installDisabled);
		}
	} else if (session.huggingFaceRepos?.length && session.huggingFaceBusy !== 'search') {
		const list = append(container, $('.lco-model-list'));
		list.setAttribute('role', 'list');
		for (const result of session.huggingFaceRepos) {
			renderRepo(list, context, result, () => void choose(result));
		}
	}
}

function renderRepo(list: HTMLElement, context: IOnboardingStepContext, repo: IHuggingFaceRepo, onChoose: () => void): void {
	const row = append(list, $('.lco-model'));
	row.setAttribute('role', 'listitem');
	const info = append(row, $('.lco-model-info'));
	const nameRow = append(info, $('.lco-model-name-row'));
	append(nameRow, $('span.lco-model-name.lco-hf-repo')).textContent = repo.id;
	if (repo.uncensored) {
		append(nameRow, $('span.lco-tag')).textContent = localize('lco.hf.uncensoredTag', "Uncensored");
	}
	if (repo.gated) {
		append(nameRow, $('span.lco-tag')).textContent = localize('lco.hf.gatedTag', "Needs Access");
	}
	if (repo.splitOnly) {
		append(nameRow, $('span.lco-tag')).textContent = localize('lco.hf.splitTag', "Split Files Only");
	}
	const meta = append(info, $('.lco-model-meta'));
	meta.textContent = repo.splitOnly
		? localize('lco.hf.splitMeta', "{0} downloads · Split into several files, which Ollama can't download yet. Look for another upload of this model.", formatCount(repo.downloads))
		: localize('lco.hf.stats', "{0} downloads · {1} likes", formatCount(repo.downloads), formatCount(repo.likes));
	const button = renderButton(row, context, localize('lco.hf.choose', "Choose Size"), 'secondary', onChoose);
	button.setAttribute('aria-label', localize('lco.hf.chooseAria', "Choose a size of {0}", repo.id));
	setButtonBusy(button, !!context.session.huggingFaceBusy);
	if (repo.splitOnly) {
		button.disabled = true;
	}
}

function renderModel(list: HTMLElement, context: IOnboardingStepContext, model: IOnboardingModel, installDisabled: boolean): void {
	const row = append(list, $('.lco-model'));
	row.setAttribute('role', 'listitem');
	const info = append(row, $('.lco-model-info'));
	const nameRow = append(info, $('.lco-model-name-row'));
	append(nameRow, $('span.lco-model-name')).textContent = model.label ?? model.name;
	append(nameRow, $('span.lco-tag')).textContent = model.role === 'chat'
		? localize('lco.model.chat', "Chat")
		: localize('lco.model.tab', "Tab Autocomplete");
	if (model.recommended) {
		append(nameRow, $('span.lco-tag.lco-tag-accent')).textContent = localize('lco.model.recommended', "Recommended");
	}
	const meta = append(info, $('.lco-model-meta'));
	meta.append(localize('lco.model.size', "{0} GB", model.sizeGB));
	if (model.note) {
		meta.append(' · ', model.note);
	}

	const badge = fitBadge(model.fit);
	const fit = append(row, $(`span.lco-fit.lco-fit-${model.fit}`));
	const fitIcon = append(fit, $('span'));
	fitIcon.setAttribute('aria-hidden', 'true');
	fitIcon.appendChild(renderIcon(badge.icon));
	append(fit, $('span')).textContent = badge.label;

	if (model.installed) {
		const installed = append(row, $('span.lco-installed'));
		const icon = append(installed, $('span'));
		icon.setAttribute('aria-hidden', 'true');
		icon.appendChild(renderIcon(Codicon.passFilled));
		append(installed, $('span')).textContent = localize('lco.model.installed', "Installed");
	} else {
		const button = renderButton(row, context, localize('lco.install', "Install"), model.recommended ? 'primary' : 'secondary', () => context.startInstall(model));
		button.setAttribute('aria-label', localize('lco.install.aria', "Install {0}", model.name));
		if (installDisabled || model.fit === 'too-large' || model.fit === 'no-disk') {
			button.disabled = true;
		}
	}
}

function renderProgress(container: HTMLElement, context: IOnboardingStepContext, initial: IInstallStatus): void {
	const session = context.session;
	const panel = append(container, $('.lco-progress-panel'));
	const label = append(panel, $('.lco-progress-label'));
	const bar = append(panel, $('.lco-progress-bar'));
	bar.setAttribute('role', 'progressbar');
	bar.setAttribute('aria-valuemin', '0');
	bar.setAttribute('aria-valuemax', '100');
	const fill = append(bar, $('.lco-progress-fill'));
	const detail = append(panel, $('.lco-hint.lco-progress-detail'));
	const cancel = renderButton(panel, context, localize('lco.cancel', "Cancel"), 'secondary', () => {
		setButtonBusy(cancel, true);
		void context.backend.cancelInstall();
	});

	const update = (status: IInstallStatus) => {
		const name = status.name ?? initial.name ?? '';
		const percent = Math.max(0, Math.min(100, Math.round((status.fraction ?? 0) * 100)));
		if (status.state === 'cancelled') {
			label.textContent = localize('lco.install.cancelling', "Cancelling the download of {0}…", name);
			detail.textContent = status.detail ?? '';
			setButtonBusy(cancel, true);
			return;
		}
		label.textContent = status.state === 'verifying'
			? localize('lco.install.verifying', "Verifying {0}…", name)
			: localize('lco.install.downloading', "Downloading {0}… {1}%", name, percent);
		bar.setAttribute('aria-label', localize('lco.install.progressAria', "Downloading {0}", name));
		bar.setAttribute('aria-valuenow', String(percent));
		fill.style.width = `${percent}%`;
		detail.textContent = status.detail ?? '';
		const quarter = Math.floor(percent / 25);
		if (quarter > session.announcedQuarter) {
			session.announcedQuarter = quarter;
			context.alert(localize('lco.install.progressAlert', "Downloading {0}: {1}%", name, quarter * 25));
		}
	};
	update(initial);

	// Polling stops when this render is disposed: the step changes, the modal closes, or the
	// install outcome arrives (the modal re-renders the step without the progress panel).
	const poll = context.store.add(new RunOnceScheduler(async () => {
		const status = await context.backend.installStatus();
		if (context.store.isDisposed) {
			return;
		}
		if (status && isInstallRunning(status)) {
			session.install = status;
			update(status);
			poll.schedule();
		} else if (session.installStartedHere) {
			// Downloads started here finish through the install command's outcome: until it
			// arrives, keep polling over gaps (no answer) and states such as `cancelled`.
			if (status?.state === 'cancelled') {
				update(status);
			}
			poll.schedule();
		} else if (status) {
			// A download started elsewhere has finished: load the new model list.
			session.install = undefined;
			context.refreshState();
		}
	}, INSTALL_POLL_INTERVAL));
	poll.schedule();
}
