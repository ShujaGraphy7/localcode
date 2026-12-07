/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, EventType } from '../../../../base/browser/dom.js';
import { renderIcon } from '../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';

/** Options of {@link renderButton}. */
export interface IButtonOptions {
	readonly kind?: 'primary' | 'secondary';
	readonly icon?: ThemeIcon;
	/** Shows an arrow: the button opens something outside the settings editor. */
	readonly external?: boolean;
	readonly ariaLabel?: string;
}

/** A rounded group of rows, optionally with a title above it. */
export function renderCard(container: HTMLElement, title?: string, description?: string): HTMLElement {
	if (title) {
		const heading = append(container, $('h3.lcs-group-title'));
		heading.textContent = title;
	}
	if (description) {
		const text = append(container, $('p.lcs-group-description'));
		text.textContent = description;
	}
	return append(container, $('.lcs-card'));
}

/** A row with a label and description on the left and controls on the right. */
export function renderRow(card: HTMLElement, label: string, description?: string): { row: HTMLElement; controls: HTMLElement } {
	const row = append(card, $('.lcs-row'));
	const text = append(row, $('.lcs-row-text'));
	const title = append(text, $('.lcs-row-label'));
	title.textContent = label;
	if (description) {
		const detail = append(text, $('.lcs-row-description'));
		detail.textContent = description;
	}
	const controls = append(row, $('.lcs-row-controls'));
	return { row, controls };
}

/** A button. While a returned promise runs, the button is busy and ignores clicks. */
export function renderButton(container: HTMLElement, store: DisposableStore, label: string, options: IButtonOptions, onClick: () => unknown): HTMLButtonElement {
	const button = append(container, $<HTMLButtonElement>(`button.lcs-btn.lcs-btn-${options.kind ?? 'secondary'}`));
	button.type = 'button';
	if (options.icon) {
		const icon = append(button, $('span.lcs-btn-icon'));
		icon.setAttribute('aria-hidden', 'true');
		icon.appendChild(renderIcon(options.icon));
	}
	append(button, $('span')).textContent = label;
	if (options.external) {
		const arrow = append(button, $('span.lcs-btn-icon'));
		arrow.setAttribute('aria-hidden', 'true');
		arrow.appendChild(renderIcon(Codicon.linkExternal));
	}
	if (options.ariaLabel) {
		button.setAttribute('aria-label', options.ariaLabel);
	}
	store.add(addDisposableListener(button, EventType.CLICK, async () => {
		if (button.disabled) {
			return;
		}
		const result = onClick();
		if (result instanceof Promise) {
			button.disabled = true;
			try {
				await result;
			} finally {
				button.disabled = false;
			}
		}
	}));
	return button;
}

/** An on/off switch (`role=switch`). */
export function renderSwitch(container: HTMLElement, store: DisposableStore, checked: boolean, ariaLabel: string, onChange: (checked: boolean) => void): { element: HTMLButtonElement; set(checked: boolean): void } {
	const toggle = append(container, $<HTMLButtonElement>('button.lcs-switch'));
	toggle.type = 'button';
	toggle.setAttribute('role', 'switch');
	toggle.setAttribute('aria-label', ariaLabel);
	append(toggle, $('span.lcs-switch-thumb'));
	const set = (value: boolean) => toggle.setAttribute('aria-checked', String(value));
	set(checked);
	store.add(addDisposableListener(toggle, EventType.CLICK, () => {
		const next = toggle.getAttribute('aria-checked') !== 'true';
		set(next);
		onChange(next);
	}));
	return { element: toggle, set };
}

/** A choice of a select. */
export interface ISelectOption {
	readonly value: string;
	readonly label: string;
}

/** A dropdown. Values that are not among the options are added, so the current value always shows. */
export function renderSelect(container: HTMLElement, store: DisposableStore, options: readonly ISelectOption[], value: string, ariaLabel: string, onChange: (value: string) => void): { element: HTMLSelectElement; set(value: string): void } {
	const select = append(container, $<HTMLSelectElement>('select.lcs-select'));
	select.setAttribute('aria-label', ariaLabel);
	for (const option of options) {
		const element = append(select, $<HTMLOptionElement>('option'));
		element.value = option.value;
		element.textContent = option.label;
	}
	const set = (next: string) => {
		if (![...select.options].some(option => option.value === next)) {
			const element = append(select, $<HTMLOptionElement>('option'));
			element.value = next;
			element.textContent = next;
		}
		select.value = next;
	};
	set(value);
	store.add(addDisposableListener(select, EventType.CHANGE, () => onChange(select.value)));
	return { element: select, set };
}

/** Options of {@link renderInput}. */
export interface IInputOptions {
	readonly type: 'number' | 'text';
	readonly ariaLabel: string;
	readonly placeholder?: string;
	readonly min?: number;
	readonly max?: number;
}

/**
 * A text or number field. The value is committed on Enter or when focus leaves. Numbers outside
 * min..max are clamped; an empty number field restores the current value.
 */
export function renderInput(container: HTMLElement, store: DisposableStore, value: string, options: IInputOptions, onCommit: (value: string | number) => void): { element: HTMLInputElement; set(value: string): void } {
	const input = append(container, $<HTMLInputElement>(`input.lcs-input.lcs-input-${options.type}`));
	input.type = options.type;
	input.setAttribute('aria-label', options.ariaLabel);
	input.spellcheck = false;
	if (options.placeholder) {
		input.placeholder = options.placeholder;
	}
	if (options.min !== undefined) {
		input.min = String(options.min);
	}
	if (options.max !== undefined) {
		input.max = String(options.max);
	}
	let committed = value;
	input.value = value;
	const commit = () => {
		if (input.value === committed) {
			return;
		}
		if (options.type === 'number') {
			const parsed = Number(input.value);
			if (input.value.trim() === '' || !Number.isFinite(parsed)) {
				input.value = committed;
				return;
			}
			const clamped = Math.min(options.max ?? Infinity, Math.max(options.min ?? -Infinity, Math.round(parsed)));
			input.value = String(clamped);
			committed = input.value;
			onCommit(clamped);
		} else {
			committed = input.value.trim();
			input.value = committed;
			onCommit(committed);
		}
	};
	store.add(addDisposableListener(input, EventType.BLUR, commit));
	store.add(addDisposableListener(input, EventType.KEY_DOWN, (e: KeyboardEvent) => {
		if (e.key === 'Enter') {
			commit();
		} else if (e.key === 'Escape') {
			input.value = committed;
		}
	}));
	return {
		element: input,
		set: next => {
			committed = next;
			if (input.ownerDocument.activeElement !== input) {
				input.value = next;
			}
		},
	};
}

/** A small status label. */
export function renderBadge(container: HTMLElement, text: string, kind: 'ok' | 'muted' | 'warn' = 'muted'): HTMLElement {
	const badge = append(container, $(`span.lcs-badge.lcs-badge-${kind}`));
	badge.textContent = text;
	return badge;
}
