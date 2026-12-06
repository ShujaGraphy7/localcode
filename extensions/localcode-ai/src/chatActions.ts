/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { isAutoModelId } from './lmProvider';

const VENDOR_LABELS: Record<string, string> = {
	'localcode': vscode.l10n.t('This Computer'),
	'localcode-shared': vscode.l10n.t('Shared'),
	'localcode-online': vscode.l10n.t('Online'),
};

interface ModelPickItem extends vscode.QuickPickItem {
	readonly model: vscode.LanguageModelChat;
}

/**
 * Retry with Another Model: pick a LocalCode chat model, then send `prompt` again with it.
 * Without a prompt, the chat opens with only the model switched.
 */
export async function retryWithModel(prompt?: string): Promise<void> {
	const models = (await vscode.lm.selectChatModels()).filter(m => m.vendor in VENDOR_LABELS);
	if (!models.length) {
		vscode.window.showInformationMessage(vscode.l10n.t('No LocalCode models are available. Start Ollama or LM Studio, or turn on free online models.'));
		return;
	}
	const vendorOrder = Object.keys(VENDOR_LABELS);
	models.sort((a, b) => Number(isAutoModelId(b.id)) - Number(isAutoModelId(a.id))
		|| vendorOrder.indexOf(a.vendor) - vendorOrder.indexOf(b.vendor)
		|| a.name.localeCompare(b.name));
	const picked = await vscode.window.showQuickPick<ModelPickItem>(models.map(model => ({
		label: model.name,
		description: isAutoModelId(model.id) ? undefined : VENDOR_LABELS[model.vendor],
		model,
	})), { placeHolder: prompt ? vscode.l10n.t('Pick a model to answer again') : vscode.l10n.t('Pick a model for the chat'), matchOnDescription: true });
	if (!picked) {
		return;
	}
	const modelSelector = { vendor: picked.model.vendor, id: picked.model.id };
	// An empty query only opens the chat (and switches the model) without sending anything.
	await vscode.commands.executeCommand('workbench.action.chat.open', { query: prompt ?? '', modelSelector });
}
