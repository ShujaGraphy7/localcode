/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { ONLINE_PROVIDERS, OnlineProviderSpec } from './models/online';
import { OnlineModelService } from './onlineModels';

const GET_KEY: vscode.QuickInputButton = { iconPath: new vscode.ThemeIcon('link-external'), tooltip: 'Get a free key (opens the website)' };
const PASTE_KEY: vscode.QuickInputButton = { iconPath: new vscode.ThemeIcon('key'), tooltip: 'Paste a key' };
const REMOVE_KEY: vscode.QuickInputButton = { iconPath: new vscode.ThemeIcon('trash'), tooltip: 'Remove the saved key' };

interface ProviderItem extends vscode.QuickPickItem {
	readonly spec?: OnlineProviderSpec;
	readonly toggle?: boolean;
}

/**
 * Lists the free online providers: what each offers, whether it needs a key, a link to create a
 * free key, and buttons to paste or remove it. Keys are checked with the provider before they are
 * saved, and stored in the system keychain.
 */
export async function showProviderManager(online: OnlineModelService): Promise<void> {
	const picker = vscode.window.createQuickPick<ProviderItem>();
	picker.title = 'Free AI Providers';
	picker.placeholder = 'Choose a provider to get or paste a free key';
	picker.matchOnDetail = true;

	const render = async () => {
		const items: ProviderItem[] = [{
			label: online.enabled ? '$(check) Free online models are on' : '$(circle-slash) Free online models are off',
			description: online.enabled ? `${online.models.length} models available · select to turn off` : 'select to turn on',
			toggle: true,
		}, { label: 'Providers', kind: vscode.QuickPickItemKind.Separator }];
		for (const spec of ONLINE_PROVIDERS) {
			const hasKey = !!(await online.getKey(spec.id));
			const status = !online.isProviderEnabled(spec.id) ? '$(circle-slash) turned off' : hasKey ? '$(pass-filled) key saved' : spec.keyless ? '$(globe) works without an account' : '$(key) needs a free key';
			items.push({
				label: spec.label,
				description: status,
				detail: spec.summary,
				spec,
				buttons: [...(spec.keyUrl ? [GET_KEY] : []), PASTE_KEY, ...(hasKey ? [REMOVE_KEY] : [])],
			});
		}
		picker.items = items;
	};

	const pasteKey = async (spec: OnlineProviderSpec) => {
		picker.hide();
		const key = (await vscode.window.showInputBox({
			title: `${spec.label} API key`,
			prompt: spec.keyUrl ? `Create a free key at ${spec.keyUrl}, then paste it here.` : 'Paste the key.',
			password: true,
			ignoreFocusOut: true,
			validateInput: v => v.trim() && /\s/.test(v.trim()) ? 'A key has no spaces.' : undefined,
		}))?.trim();
		if (!key) {
			return;
		}
		const result = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Checking the ${spec.label} key…` }, () => online.checkKey(spec, key));
		if (result === 'rejected') {
			const retry = 'Try Again';
			if (await vscode.window.showErrorMessage(`${spec.label} rejected this key. Check that you copied all of it.`, retry) === retry) {
				await pasteKey(spec);
			}
			return;
		}
		await online.setKey(spec.id, key);
		if (!online.isProviderEnabled(spec.id)) {
			await online.setProviderEnabled(spec.id, true);
		}
		if (!online.enabled) {
			await vscode.commands.executeCommand('localcode.online.enable');
		} else {
			await online.refresh(true);
		}
		vscode.window.showInformationMessage(`${spec.label} key saved${result === 'unknown' ? ' (could not verify it right now)' : ''}. ${online.models.filter(m => m.endpoint.online?.providerId === spec.id).length} ${spec.label} models are available in the chat model picker.`);
	};

	const act = async (spec: OnlineProviderSpec, button?: vscode.QuickInputButton) => {
		if (button === GET_KEY) {
			await vscode.env.openExternal(vscode.Uri.parse(spec.keyUrl!));
			return;
		}
		if (button === REMOVE_KEY) {
			await online.setKey(spec.id, undefined);
			await render();
			return;
		}
		if (button === PASTE_KEY) {
			await pasteKey(spec);
			return;
		}
		// Plain selection: offer the actions that apply.
		const hasKey = !!(await online.getKey(spec.id));
		const enabled = online.isProviderEnabled(spec.id);
		const choice = await vscode.window.showQuickPick([
			...(spec.keyUrl ? [{ label: '$(link-external) Get a free key', id: 'get' }] : []),
			{ label: hasKey ? '$(key) Replace the key' : '$(key) Paste a key', id: 'paste' },
			...(hasKey ? [{ label: '$(trash) Remove the key', id: 'remove' }] : []),
			{ label: enabled ? `$(circle-slash) Turn Off ${spec.label}` : `$(check) Turn On ${spec.label}`, id: 'toggle' },
		], { title: spec.label, placeHolder: spec.summary });
		if (choice?.id === 'toggle') {
			await online.setProviderEnabled(spec.id, !enabled);
		} else if (choice?.id === 'get') {
			await vscode.env.openExternal(vscode.Uri.parse(spec.keyUrl!));
		} else if (choice?.id === 'paste') {
			await pasteKey(spec);
		} else if (choice?.id === 'remove') {
			await online.setKey(spec.id, undefined);
		}
	};

	const disposables: vscode.Disposable[] = [
		picker,
		picker.onDidTriggerItemButton(e => e.item.spec && act(e.item.spec, e.button)),
		picker.onDidAccept(async () => {
			const item = picker.selectedItems[0];
			if (item?.toggle) {
				picker.hide();
				await vscode.commands.executeCommand(online.enabled ? 'localcode.online.disable' : 'localcode.online.enable');
			} else if (item?.spec) {
				picker.hide();
				await act(item.spec);
			}
		}),
		picker.onDidHide(() => disposables.forEach(d => d.dispose())),
	];
	await render();
	picker.show();
}
