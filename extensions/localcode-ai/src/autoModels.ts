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

/** Quick pick sections: local and shared, free online, and paid (the user's own API keys). */
type Section = 'local' | 'online' | 'paid';

interface ModelItem extends vscode.QuickPickItem {
	readonly section: Section;
	readonly modelName: string;
}

/** True for online models on the user's own paid API key. */
function isPaid(m: LocalModel): boolean {
	return m.endpoint.online?.paid === true;
}

/** Local chat-capable models plus shared ones (they count as local). */
function localAndShared(deps: AutoDeps): LocalModel[] {
	return [...deps.service.models.filter(m => !isTooSmallForChat(m)), ...deps.shared.models];
}

/**
 * One item per pool key: a model on this computer (or free online) by name, each shared copy
 * separately (`name @ host`), and each paid model by provider (`providerId:name`). The description lists where it runs and its size. `chosen` is what
 * the pool currently selects (paid models only when named explicitly).
 */
function itemsFor(section: Section, models: readonly LocalModel[], chosen: ReadonlySet<string>): ModelItem[] {
	const byKey = new Map<string, LocalModel[]>();
	for (const m of models) {
		byKey.set(poolKey(m), [...(byKey.get(poolKey(m)) ?? []), m]);
	}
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
	const online = deps.online.models;
	const chosenOnline = new Set(filterPool(online, pools.onlinePool).map(poolKey));
	const localItems = itemsFor('local', locals, new Set(filterPool(locals, pools.localPool).map(poolKey)));
	const onlineItems = itemsFor('online', online.filter(m => !isPaid(m)), chosenOnline);
	// Paid models are unticked until the user ticks them; with none ticked, Auto may use all of
	// them as its last resort (after asking each time).
	const paidItems = itemsFor('paid', online.filter(isPaid), chosenOnline);
	if (!localItems.length && !onlineItems.length && !paidItems.length) {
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
	if (paidItems.length) {
		items.push({ label: vscode.l10n.t('Your API Keys (Paid)'), kind: vscode.QuickPickItemKind.Separator }, ...paidItems);
	}
	const usesAll = (localItems.length > 0 && !pools.localPool.length) || (onlineItems.length > 0 && !pools.onlinePool.length);

	const selected = await vscode.window.showQuickPick(items, {
		title: vscode.l10n.t('Choose Auto Models'),
		placeHolder: usesAll
			? paidItems.length
				? vscode.l10n.t('Select the models Auto may use. All free models are used until you narrow them down. Paid models come last and Auto asks first; tick some to use only those.')
				: vscode.l10n.t('Select the models Auto may use. All models are used until you narrow them down.')
			: vscode.l10n.t('Select the models Auto may use'),
		canPickMany: true,
		matchOnDescription: true,
	});
	if (!selected) {
		return;
	}
	const picked = selected.filter((i): i is ModelItem => 'section' in i);
	const pickedIn = (section: Section) => picked.filter(i => i.section === section).map(i => i.modelName);
	const cfg = vscode.workspace.getConfiguration('localcode');
	// All (or none) selected: [] so models installed later join automatically.
	const poolOf = (names: readonly string[], sectionItems: readonly ModelItem[]): readonly string[] =>
		names.length === sectionItems.length || names.length === 0 ? [] : names;

	let localPool = pools.localPool;
	if (localItems.length) {
		localPool = poolOf(pickedIn('local'), localItems);
		await cfg.update('auto.localModels', localPool, vscode.ConfigurationTarget.Global);
	}
	let onlinePool = pools.onlinePool;
	if (onlineItems.length || paidItems.length) {
		const paid = pickedIn('paid');
		const paidKeys = new Set(paidItems.map(i => i.modelName));
		// Explicit free names, or [] for all free models. When the free models are off (not listed),
		// keep their earlier choice.
		const free = onlineItems.length ? poolOf(pickedIn('online'), onlineItems) : pools.onlinePool.filter(n => !paidKeys.has(n));
		// [] means all free models, so once a paid model is ticked the pool must be an explicit
		// list: the chosen free models (all listed ones when there was no narrower choice), then the paid ones.
		onlinePool = !paid.length ? free : [...(free.length ? free : onlineItems.map(i => i.modelName)), ...paid];
		await cfg.update('auto.onlineModels', onlinePool, vscode.ConfigurationTarget.Global);
	}

	const localCount = countNames(locals, localPool);
	const onlineCount = countNames(online, onlinePool);
	vscode.window.showInformationMessage(onlineCount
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
	const online = deps.online.models;
	const localCount = countNames(locals, pools.localPool);
	// Paid models count only when chosen, so a paid key alone does not offer Auto (Online).
	const onlineCount = countNames(online, pools.onlinePool);

	const items: ModeItem[] = [];
	if (locals.length || onlineCount) {
		items.push({
			label: vscode.l10n.t('Auto'),
			description: onlineCount ? vscode.l10n.t('{0} local and {1} online models', localCount, onlineCount) : vscode.l10n.t('{0} local models', localCount),
			detail: vscode.l10n.t('Local and shared models first, then free online models, then your paid API keys after you confirm.'),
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
	if (onlineCount) {
		items.push({
			label: vscode.l10n.t('Auto (Online)'),
			description: vscode.l10n.t('{0} online models', onlineCount),
			detail: vscode.l10n.t('Only online models: free ones first, then your paid API keys after you confirm. Needs the internet.'),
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
