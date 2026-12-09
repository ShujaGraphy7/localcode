/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, EventType } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { IOnboardingStepContext } from './stepContext.js';

/** A choice in a card or segmented radiogroup. */
export interface IOnboardingChoice<T> {
	readonly value: T;
	readonly label: string;
	readonly description?: string;
	/** BCP 47 language of the description (e.g. `ur`), so it gets the right font and direction. */
	readonly descriptionLang?: string;
	readonly icon?: ThemeIcon;
}

/**
 * Renders a radiogroup. `kind: 'card'` renders cards with a description, `'segment'` compact pills.
 * Selecting a choice calls `onSelect` and announces it.
 */
export function renderRadioGroup<T>(container: HTMLElement, context: IOnboardingStepContext, options: {
	readonly kind: 'card' | 'segment';
	readonly ariaLabel: string;
	readonly choices: readonly IOnboardingChoice<T>[];
	readonly selected: T | undefined;
	readonly onSelect: (value: T) => void;
	readonly className?: string;
}): HTMLElement[] {
	const group = append(container, $(options.kind === 'card' ? '.lco-choice-grid' : '.lco-segmented'));
	if (options.className) {
		group.classList.add(options.className);
	}
	group.setAttribute('role', 'radiogroup');
	group.setAttribute('aria-label', options.ariaLabel);

	const items: HTMLButtonElement[] = [];
	options.choices.forEach((choice, index) => {
		const item = context.registerFocusable(append(group, $<HTMLButtonElement>(options.kind === 'card' ? 'button.lco-choice-card' : 'button.lco-segment')));
		item.type = 'button';
		item.setAttribute('role', 'radio');
		item.dataset.value = String(choice.value);
		const selected = choice.value === options.selected;
		item.setAttribute('aria-checked', String(selected));
		item.classList.toggle('selected', selected);
		items.push(item);

		if (choice.icon) {
			const icon = append(item, $('span.lco-choice-icon'));
			icon.setAttribute('aria-hidden', 'true');
			icon.appendChild(renderIcon(choice.icon));
		}
		const label = append(item, $('span.lco-choice-label'));
		label.textContent = choice.label;
		if (choice.description) {
			const description = append(item, $('span.lco-choice-description'));
			description.textContent = choice.description;
			if (choice.descriptionLang) {
				description.lang = choice.descriptionLang;
				description.dir = 'auto';
			}
		}

		context.store.add(addDisposableListener(item, EventType.CLICK, () => {
			if (item.getAttribute('aria-checked') === 'true') {
				return;
			}
			items.forEach((other, otherIndex) => {
				other.classList.toggle('selected', otherIndex === index);
				other.setAttribute('aria-checked', String(otherIndex === index));
				other.setAttribute('tabindex', otherIndex === index ? '0' : '-1');
			});
			context.alert(localize('lco.selected.alert', "{0} selected", choice.label));
			options.onSelect(choice.value);
		}));
	});
	const selectedIndex = options.choices.findIndex(choice => choice.value === options.selected);
	context.setupRadioGroup(items, Math.max(0, selectedIndex));
	return items;
}

/** Renders a labelled on/off switch (`role=switch`). */
export function renderSwitch(container: HTMLElement, context: IOnboardingStepContext, options: {
	readonly label: string;
	readonly description?: string;
	readonly checked: boolean;
	readonly onChange: (checked: boolean) => void;
}): HTMLButtonElement {
	const row = append(container, $('.lco-switch-row'));
	const text = append(row, $('.lco-switch-text'));
	const label = append(text, $('span.lco-switch-label'));
	label.textContent = options.label;
	if (options.description) {
		const description = append(text, $('span.lco-switch-description'));
		description.textContent = options.description;
	}
	const toggle = context.registerFocusable(append(row, $<HTMLButtonElement>('button.lco-switch')));
	toggle.type = 'button';
	toggle.setAttribute('role', 'switch');
	toggle.setAttribute('aria-checked', String(options.checked));
	toggle.setAttribute('aria-label', options.label);
	append(toggle, $('span.lco-switch-thumb'));
	context.store.add(addDisposableListener(toggle, EventType.CLICK, () => {
		const checked = toggle.getAttribute('aria-checked') !== 'true';
		toggle.setAttribute('aria-checked', String(checked));
		options.onChange(checked);
	}));
	return toggle;
}

/** Renders a button. Clicks are ignored while it is {@link setButtonBusy busy}. */
export function renderButton(container: HTMLElement, context: IOnboardingStepContext, label: string, kind: 'primary' | 'secondary', onClick: () => void): HTMLButtonElement {
	const button = context.registerFocusable(append(container, $<HTMLButtonElement>(`button.lco-btn.lco-btn-${kind}`)));
	button.type = 'button';
	button.textContent = label;
	context.store.add(addDisposableListener(button, EventType.CLICK, () => {
		if (button.getAttribute('aria-disabled') !== 'true') {
			onClick();
		}
	}));
	return button;
}

/**
 * Marks a button as unavailable with `aria-disabled`, which (unlike `disabled`) keeps it
 * focusable, so focus does not drop out of the modal while a call is running.
 */
export function setButtonBusy(button: HTMLButtonElement, busy: boolean): void {
	if (busy) {
		button.setAttribute('aria-disabled', 'true');
	} else {
		button.removeAttribute('aria-disabled');
	}
}

/** Renders a spinner with a status text (`role=status`), e.g. "Starting…". */
export function renderBusy(container: HTMLElement, text: string): HTMLElement {
	const element = append(container, $('.lco-busy'));
	element.setAttribute('role', 'status');
	const spinner = append(element, $('span'));
	spinner.classList.add(...ThemeIcon.asClassNameArray(Codicon.loading), 'codicon-modifier-spin');
	spinner.setAttribute('aria-hidden', 'true');
	append(element, $('span')).textContent = text;
	return element;
}

/** Appends extra detail from the extension (English) to a localized message. */
export function withDetail(text: string, detail: string | undefined): string {
	return detail ? localize('lco.messageDetail', "{0} Details: {1}", text, detail) : text;
}

/** Renders a link opened through the opener service. */
export function renderLink(container: HTMLElement, context: IOnboardingStepContext, label: string, href: string): HTMLAnchorElement {
	const link = context.registerFocusable(append(container, $<HTMLAnchorElement>('a.lco-inline-link')));
	link.textContent = label;
	link.href = href;
	context.store.add(addDisposableListener(link, EventType.CLICK, e => {
		e.preventDefault();
		context.services.openerService.open(URI.parse(href), { openExternal: true });
	}));
	return link;
}

/** Renders a section label with an optional hint. */
export function renderSection(container: HTMLElement, label: string, hint?: string): HTMLElement {
	const section = append(container, $('.lco-section'));
	const labelEl = append(section, $('.lco-section-label'));
	labelEl.textContent = label;
	if (hint) {
		const hintEl = append(section, $('.lco-hint'));
		hintEl.textContent = hint;
	}
	return section;
}

/** Renders a status message (`role=status`). */
export function renderMessage(container: HTMLElement, message: { readonly text: string; readonly error: boolean } | undefined): HTMLElement {
	const element = append(container, $('.lco-message'));
	element.setAttribute('role', 'status');
	if (message) {
		element.textContent = message.text;
		element.classList.toggle('error', message.error);
	}
	return element;
}

/**
 * Renders the loading or unavailable state of a step that needs the extension.
 * Returns `true` when the step can render its content.
 */
export function renderBackendState(container: HTMLElement, context: IOnboardingStepContext): boolean {
	switch (context.backendState.kind) {
		case 'ready':
			return true;
		case 'loading': {
			const loading = append(container, $('.lco-panel.lco-loading'));
			loading.setAttribute('role', 'status');
			const spinner = append(loading, $('span'));
			spinner.classList.add(...ThemeIcon.asClassNameArray(Codicon.loading), 'codicon-modifier-spin');
			spinner.setAttribute('aria-hidden', 'true');
			append(loading, $('span')).textContent = localize('lco.loading', "Checking this computer…");
			for (let i = 0; i < 3; i++) {
				append(container, $('.lco-skeleton')).setAttribute('aria-hidden', 'true');
			}
			return false;
		}
		case 'unavailable': {
			const panel = append(container, $('.lco-panel.lco-unavailable'));
			const icon = append(panel, $('span.lco-panel-icon'));
			icon.setAttribute('aria-hidden', 'true');
			icon.appendChild(renderIcon(Codicon.warning));
			const text = append(panel, $('.lco-panel-text'));
			append(text, $('.lco-panel-title')).textContent = localize('lco.unavailable.title', "LocalCode AI Isn't Responding");
			append(text, $('.lco-hint')).textContent = localize('lco.unavailable.description', "These options need the LocalCode AI extension. Check that it is enabled, then check again. You can also skip this step and set it up later with LocalCode: Set Up LocalCode.");
			renderButton(panel, context, localize('lco.checkAgain', "Check Again"), 'secondary', () => context.refreshState());
			return false;
		}
	}
}

/** Renders a keyboard shortcut label. */
export function createKbd(label: string): HTMLElement {
	const kbd = $('kbd.lco-kbd');
	kbd.textContent = label;
	return kbd;
}
