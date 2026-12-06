/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, append } from '../../../../../base/browser/dom.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { localize } from '../../../../../nls.js';
import { IOnboardingSettings, LOCAL_CODE_DAILY_LIMITS_MB } from '../../common/localCodeOnboarding.js';
import { ILocalCodeOnboardingStep, IOnboardingStepContext, LocalCodeOnboardingStepId } from './stepContext.js';
import { IOnboardingChoice, renderBackendState, renderRadioGroup, renderSection, renderSwitch } from './stepWidgets.js';

function powerChoices(): IOnboardingChoice<IOnboardingSettings['powerSaving']>[] {
	return [
		{ value: 'auto', label: localize('lco.power.auto', "Auto"), description: localize('lco.power.autoDescription', "Save power on battery, when the computer is hot, or when memory is low.") },
		{ value: 'on', label: localize('lco.power.on', "Always Save Power"), description: localize('lco.power.onDescription', "Smaller models and lighter Tab completions.") },
		{ value: 'off', label: localize('lco.power.off', "Off"), description: localize('lco.power.offDescription', "Always use the full models.") },
	];
}

/** Step 4: battery mode and, with online models on, low bandwidth mode. */
export const computerStep: ILocalCodeOnboardingStep = {
	id: LocalCodeOnboardingStepId.Computer,
	needsBackend: true,
	title: () => localize('lco.computer.title', "Your Computer"),
	subtitle: () => localize('lco.computer.subtitle', "Choose how LocalCode balances speed, battery and data."),
	render(container: HTMLElement, context: IOnboardingStepContext): void {
		if (!renderBackendState(container, context)) {
			return;
		}
		const settings = context.settings;
		const choices = powerChoices();
		renderSection(container, localize('lco.power.label', "Battery Mode"));
		renderRadioGroup(container, context, {
			kind: 'segment',
			ariaLabel: localize('lco.power.aria', "Battery mode"),
			choices: choices.map(choice => ({ value: choice.value, label: choice.label })),
			selected: settings.powerSaving,
			onSelect: powerSaving => {
				context.applySettings({ powerSaving });
				powerHint.textContent = choices.find(choice => choice.value === powerSaving)?.description ?? '';
			},
		});
		const powerHint = append(container, $('.lco-hint.lco-power-hint'));
		powerHint.textContent = choices.find(choice => choice.value === settings.powerSaving)?.description ?? '';

		const bandwidth = append(container, $('.lco-bandwidth'));
		if (!settings.onlineEnabled) {
			append(bandwidth, $('.lco-hint.lco-bandwidth-off')).textContent = localize('lco.bandwidth.offline', "Data options appear here when free online models are on.");
			return;
		}
		renderSection(bandwidth, localize('lco.bandwidth.label', "Internet"));
		renderSwitch(bandwidth, context, {
			label: localize('lco.bandwidth.switch', "My Internet Is Slow or Limited"),
			description: localize('lco.bandwidth.description', "Send less data with each request."),
			checked: settings.lowBandwidthEnabled,
			onChange: lowBandwidthEnabled => {
				context.applySettings({ lowBandwidthEnabled });
				context.rerender();
			},
		});
		if (settings.lowBandwidthEnabled) {
			const limits = append(bandwidth, $('.lco-daily-limit'));
			renderSection(limits, localize('lco.limit.label', "Daily Limit"), localize('lco.limit.hint', "Local models keep working after the limit."));
			renderRadioGroup(limits, context, {
				kind: 'segment',
				ariaLabel: localize('lco.limit.aria', "Daily data limit"),
				choices: LOCAL_CODE_DAILY_LIMITS_MB.map(limit => ({
					value: limit,
					label: limit === 0 ? localize('lco.limit.none', "No Limit") : localize('lco.limit.mb', "{0} MB a Day", limit),
				})),
				selected: settings.dailyLimitMB,
				onSelect: dailyLimitMB => context.applySettings({ dailyLimitMB }),
			});
		}
	},
};

/** Step 5: normal answers or Learn mode. */
export const helpStep: ILocalCodeOnboardingStep = {
	id: LocalCodeOnboardingStepId.Help,
	needsBackend: true,
	title: () => localize('lco.help.title', "How You Want Help"),
	subtitle: () => localize('lco.help.subtitle', "Get complete answers, or hints that help you learn."),
	render(container: HTMLElement, context: IOnboardingStepContext): void {
		if (!renderBackendState(container, context)) {
			return;
		}
		renderRadioGroup(container, context, {
			kind: 'card',
			className: 'lco-two-up',
			ariaLabel: localize('lco.help.aria', "How you want help"),
			choices: [
				{ value: false, icon: Codicon.commentDiscussion, label: localize('lco.help.normal', "Normal Answers"), description: localize('lco.help.normalDescription', "Complete answers and code changes.") },
				{ value: true, icon: Codicon.mortarBoard, label: localize('lco.help.learn', "Learn Mode"), description: localize('lco.help.learnDescription', "Guiding questions and hints instead of finished solutions.") },
			],
			selected: context.settings.learnMode,
			onSelect: learnMode => context.applySettings({ learnMode }),
		});
	},
};
