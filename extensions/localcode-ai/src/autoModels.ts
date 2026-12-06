/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { LocalModel } from './models/localModels';
import { isTooSmallForChat } from './models/modelDiscovery';
import { filterPool, poolKey } from './models/autoPools';
import { AUTO_LOCAL_ID, AUTO_MODEL_ID, AUTO_ONLINE_ID, readAutoPools } from './lmProvider';
import { LocalModelService } from './modelService';
import { OnlineModelService } from './onlineModels';
import { SharedModelService } from './sharedModels';

/** What the Auto commands need. */
export interface AutoDeps {
	readonly service: LocalModelService;
	readonly online: OnlineModelService;
	readonly shared: SharedModelService;
}

type Section = 'local' | 'online';

interface ModelItem extends vscode.QuickPickItem {
	readonly section: Section;
	readonly modelName: string;
}

/** Local chat-capable models plus shared ones (they count as local). */
function localAndShared(deps: AutoDeps): LocalModel[] {
	return [...deps.service.models.filter(m => !isTooSmallForChat(m)), ...deps.shared.models];
}

/**
 * One item per pool key: a model on this computer (or online) by name, and each shared copy
 * separately (`name @ host`). The description lists where it runs and its size.
 */
function itemsFor(section: Section, models: readonly LocalModel[], pool: readonly string[]): ModelItem[] {
	const byKey = new Map<string, LocalModel[]>();
	for (const m of models) {
		byKey.set(poolKey(m), [...(byKey.get(poolKey(m)) ?? []), m]);
	}
	const chosen = new Set(filterPool(models, pool).map(poolKey));
	return [...byKey].map(([key, group]) => ({
		label: group[0].name,
		description: [...new Set(group.map(where))].join(', '),
		section,
		modelName: key,
		picked: chosen.has(key),
	}));
}

function where(m: LocalModel): string {
	const host = m.endpoint.shared?.hostName ?? m.endpoint.label;
	const size = m.parameterSize ?? (m.sizeBytes ? `${(m.sizeBytes / 1e9).toFixed(1)} GB` : undefined);
	return size ? `${host} · ${size}` : host;
}

function countNames(models: readonly LocalModel[], pool: readonly string[]): number {
	return new Set(filterPool(models, pool).map(poolKey)).size;
}

/** Choose Auto Models: pick which local/shared and online models Auto may choose from. */
export async function chooseAutoModels(deps: AutoDeps): Promise<void> {
	const pools = readAutoPools();
	const locals = localAndShared(deps);
	const online = deps.online.enabled ? deps.online.models : [];
	const localItems = itemsFor('local', locals, pools.localPool);
	const onlineItems = itemsFor('online', online, pools.onlinePool);
	if (!localItems.length && !onlineItems.length) {
		vscode.window.showInformationMessage(vscode.l10n.t('No models found yet. Start Ollama or LM Studio, or enable free online models, then choose the models Auto uses.'));
		return;
	}

	const items: (ModelItem | vscode.QuickPickItem)[] = [];
	if (localItems.length) {
		items.push({ label: vscode.l10n.t('Local and Shared Models'), kind: vscode.QuickPickItemKind.Separator }, ...localItems);
	}
	if (onlineItems.length) {
		items.push({ label: vscode.l10n.t('Free Online Models'), kind: vscode.QuickPickItemKind.Separator }, ...onlineItems);
	}
	const usesAll = (localItems.length > 0 && !pools.localPool.length) || (onlineItems.length > 0 && !pools.onlinePool.length);

	const selected = await vscode.window.showQuickPick(items, {
		title: vscode.l10n.t('Choose Auto Models'),
		placeHolder: usesAll
			? vscode.l10n.t('Select the models Auto may use. All models are used until you narrow them down.')
			: vscode.l10n.t('Select the models Auto may use'),
		canPickMany: true,
		matchOnDescription: true,
	});
	if (!selected) {
		return;
	}
	const picked = selected.filter((i): i is ModelItem => 'section' in i);
	const cfg = vscode.workspace.getConfiguration('localcode');
	const write = async (section: Section, sectionItems: readonly ModelItem[], key: string): Promise<readonly string[]> => {
		if (!sectionItems.length) {
			return section === 'local' ? pools.localPool : pools.onlinePool;
		}
		const names = picked.filter(i => i.section === section).map(i => i.modelName);
		// All (or none) selected: store [] so models installed later join automatically.
		const value = names.length === sectionItems.length || names.length === 0 ? [] : names;
		await cfg.update(key, value, vscode.ConfigurationTarget.Global);
		return value;
	};
	const localPool = await write('local', localItems, 'auto.localModels');
	const onlinePool = await write('online', onlineItems, 'auto.onlineModels');

	const localCount = countNames(locals, localPool);
	const onlineCount = countNames(online, onlinePool);
	vscode.window.showInformationMessage(online.length
		? vscode.l10n.t('Auto uses {0} local and {1} online models.', localCount, onlineCount)
		: vscode.l10n.t('Auto uses {0} local models.', localCount));
}

interface ModeItem extends vscode.QuickPickItem {
	readonly autoId?: string;
}

/** Switch Auto Mode: pick Auto (Hybrid), Auto (Local) or Auto (Online) as the chat model. */
export async function switchAutoMode(deps: AutoDeps): Promise<void> {
	const pools = readAutoPools();
	const locals = localAndShared(deps);
	const online = deps.online.enabled ? deps.online.models : [];
	const localCount = countNames(locals, pools.localPool);
	const onlineCount = countNames(online, pools.onlinePool);

	const items: ModeItem[] = [];
	if (locals.length || online.length) {
		items.push({
			label: vscode.l10n.t('Auto'),
			description: online.length ? vscode.l10n.t('{0} local and {1} online models', localCount, onlineCount) : vscode.l10n.t('{0} local models', localCount),
			detail: vscode.l10n.t('Best quality: local, shared and online models, with fallback when one is busy or offline.'),
			autoId: AUTO_MODEL_ID,
		});
	}
	if (locals.length) {
		items.push({
			label: vscode.l10n.t('Auto (Local)'),
			description: vscode.l10n.t('{0} local models', localCount),
			detail: vscode.l10n.t('Only models on this computer or shared on your local network. Nothing goes to the internet.'),
			autoId: AUTO_LOCAL_ID,
		});
	}
	if (online.length) {
		items.push({
			label: vscode.l10n.t('Auto (Online)'),
			description: vscode.l10n.t('{0} online models', onlineCount),
			detail: vscode.l10n.t('Only free online models. Needs the internet.'),
			autoId: AUTO_ONLINE_ID,
		});
	}
	if (!items.length) {
		vscode.window.showInformationMessage(vscode.l10n.t('No models found yet. Start Ollama or LM Studio, or enable free online models.'));
		return;
	}
	items.push({ label: '', kind: vscode.QuickPickItemKind.Separator }, { label: vscode.l10n.t('Choose Auto Models…'), iconPath: new vscode.ThemeIcon('list-selection') });

	const choice = await vscode.window.showQuickPick(items, { title: vscode.l10n.t('Switch Auto Mode'), placeHolder: vscode.l10n.t('Choose how Auto picks a model') });
	if (!choice) {
		return;
	}
	if (!choice.autoId) {
		await chooseAutoModels(deps);
		return;
	}
	await vscode.commands.executeCommand('workbench.action.chat.open', { query: '', isPartialQuery: true, modelSelector: { vendor: 'localcode', id: choice.autoId } });
}
