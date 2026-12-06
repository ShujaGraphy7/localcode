/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { estimateSavings, formatMoney, shareText } from './models/savings';
import { StatsStore } from './stats';

/** Show Savings: requests, where they ran, and the estimated money saved. */
export async function showSavings(stats: StatsStore): Promise<void> {
	if (!stats.enabled) {
		const turnOn = vscode.l10n.t('Turn On');
		const choice = await vscode.window.showInformationMessage(
			vscode.l10n.t('The savings meter is off, so LocalCode is not counting AI requests. Turn it on to see how much you save.'),
			turnOn);
		if (choice === turnOn) {
			await vscode.workspace.getConfiguration('localcode').update('savings.enabled', true, vscode.ConfigurationTarget.Global);
		}
		return;
	}
	if (!stats.hasData) {
		await vscode.window.showInformationMessage(vscode.l10n.t('No AI requests counted yet. Ask LocalCode something in chat, then check again.'));
		return;
	}

	const estimate = estimateSavings(stats.totals(), Date.now());
	const tokens = (estimate.promptTokens + estimate.completionTokens).toLocaleString();
	const detail = [
		vscode.l10n.t('Days used: {0}', estimate.days),
		estimate.paidRequests
			? vscode.l10n.t('AI requests: {0}, {1} with your own API keys', estimate.requests.toLocaleString(), estimate.paidRequests.toLocaleString())
			: vscode.l10n.t('AI requests: {0}', estimate.requests.toLocaleString()),
		vscode.l10n.t('Answered on this computer: {0}%', estimate.percent.local),
		vscode.l10n.t('Answered by shared computers: {0}%', estimate.percent.shared),
		vscode.l10n.t('Answered by free online models: {0}%', estimate.percent.online),
		vscode.l10n.t('Answered while offline: {0}%', estimate.percent.offline),
		estimate.paidRequests
			? vscode.l10n.t('Tokens on free models (estimated): {0} ({1} in, {2} out)', tokens, estimate.promptTokens.toLocaleString(), estimate.completionTokens.toLocaleString())
			: vscode.l10n.t('Tokens: {0} ({1} in, {2} out)', tokens, estimate.promptTokens.toLocaleString(), estimate.completionTokens.toLocaleString()),
		'',
		vscode.l10n.t('The same tokens on a paid AI API: about {0}', formatMoney(estimate.apiCost)),
		vscode.l10n.t('A paid AI editor plan for {0} month(s): about {1}', estimate.months, formatMoney(estimate.subscriptionCost)),
		'',
		...(estimate.paidRequests ? [vscode.l10n.t('Requests on your own API keys are paid, so they are not counted as savings.')] : []),
		vscode.l10n.t('These numbers are estimates. They stay on this computer and are never sent anywhere.'),
	].join('\n');

	const copy = vscode.l10n.t('Copy to Share');
	const choice = await vscode.window.showInformationMessage(
		vscode.l10n.t('You saved about {0} compared with paid AI coding tools', formatMoney(estimate.saved)),
		{ modal: true, detail },
		copy);
	if (choice === copy) {
		await vscode.env.clipboard.writeText(shareText(estimate));
		vscode.window.setStatusBarMessage(vscode.l10n.t('Copied. Paste it anywhere to share.'), 4000);
	}
}

/** One line for the status bar tooltip, or undefined when there is nothing to show yet. */
export function savingsSummary(stats: StatsStore): string | undefined {
	if (!stats.enabled || !stats.hasData) {
		return undefined;
	}
	const estimate = estimateSavings(stats.totals(), Date.now());
	if (!estimate.requests) {
		return undefined;
	}
	return vscode.l10n.t('**Saved:** about {0} compared with paid tools ({1} AI requests)', formatMoney(estimate.saved), estimate.requests.toLocaleString());
}
