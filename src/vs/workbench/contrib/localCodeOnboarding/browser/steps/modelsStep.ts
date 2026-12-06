/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, append } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { RunOnceScheduler } from '../../../../../base/common/async.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { IInstallStatus, IOnboardingModel, OnboardingFit } from '../../common/localCodeOnboarding.js';
import { ILocalCodeOnboardingStep, IOnboardingStepContext, LocalCodeOnboardingStepId } from './stepContext.js';
import { renderBackendState, renderButton, renderLink, renderMessage, renderSection, renderSwitch, setButtonBusy } from './stepWidgets.js';

/** How often a running download is polled. */
export const INSTALL_POLL_INTERVAL = 500;

const OLLAMA_DOWNLOAD_URL = 'https://ollama.com/download';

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

		if (running && session.install) {
			renderProgress(container, context, session.install);
		}
		renderMessage(container, session.installMessage);
	},
};

function renderModel(list: HTMLElement, context: IOnboardingStepContext, model: IOnboardingModel, installDisabled: boolean): void {
	const row = append(list, $('.lco-model'));
	row.setAttribute('role', 'listitem');
	const info = append(row, $('.lco-model-info'));
	const nameRow = append(info, $('.lco-model-name-row'));
	append(nameRow, $('span.lco-model-name')).textContent = model.name;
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
