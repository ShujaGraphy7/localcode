/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, append } from '../../../../../base/browser/dom.js';
import { localize } from '../../../../../nls.js';
import { ILocalCodeOnboardingStep, IOnboardingStepContext, LocalCodeOnboardingStepId } from './stepContext.js';
import { createKbd } from './stepWidgets.js';

/** Command ids whose shortcuts the finish step shows. */
export const LOCAL_CODE_SHORTCUT_COMMANDS = ['workbench.action.chat.open', 'workbench.action.chat.openAgent', 'inlineChat.start'] as const;

function renderRow(list: HTMLElement, label: string, keys: (string | HTMLElement)[]): void {
	const row = append(list, $('.lco-shortcut'));
	row.setAttribute('role', 'listitem');
	append(row, $('span.lco-shortcut-label')).textContent = label;
	const value = append(row, $('span.lco-shortcut-keys'));
	value.append(...keys);
}

/** Step 8: shortcuts, then Finish opens the chat. */
export const finishStep: ILocalCodeOnboardingStep = {
	id: LocalCodeOnboardingStepId.Finish,
	needsBackend: false,
	title: () => localize('lco.finish.title', "You're Ready"),
	subtitle: () => localize('lco.finish.subtitle', "A few shortcuts to get started. Finish opens the chat."),
	render(container: HTMLElement, context: IOnboardingStepContext): void {
		const list = append(container, $('.lco-shortcuts'));
		list.setAttribute('role', 'list');
		const labels = [
			localize('lco.shortcut.chat', "Open Chat"),
			localize('lco.shortcut.agent', "Open Agent Mode"),
			localize('lco.shortcut.inline', "Ask AI in the Editor"),
		];
		LOCAL_CODE_SHORTCUT_COMMANDS.forEach((id, index) => {
			const label = context.services.keybindingService.lookupKeybinding(id)?.getLabel();
			renderRow(list, labels[index], [label ? createKbd(label) : localize('lco.shortcut.none', "No shortcut")]);
		});
		renderRow(list, localize('lco.shortcut.tab', "Accept an Autocomplete Suggestion"), [createKbd(localize('lco.shortcut.tabKey', "Tab"))]);
		renderRow(list, localize('lco.shortcut.slash', "Slash Commands in Chat"), [createKbd('/explain'), ' ', createKbd('/fix'), ' ', createKbd('/tests')]);
		append(container, $('.lco-hint')).textContent = localize('lco.finish.more', "Reverse engineering, codebase search, MCP tools, web search and security scans are in LocalCode Settings. Nothing extra is downloaded until you choose it.");
		append(container, $('.lco-hint.lco-finish-hint')).textContent = localize('lco.finish.hint', "Open this guide again any time with LocalCode: Set Up LocalCode from the Command Palette.");
	},
};
