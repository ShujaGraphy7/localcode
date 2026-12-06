/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { LocalInlineCompletionProvider } from './autocomplete';
import { LocalLanguageModelProvider, RouteNotifier } from './lmProvider';
import { LocalModelService, LocalModelStatus } from './modelService';
import { OnlineModelService } from './onlineModels';
import { LocalChatParticipants } from './participant';
import { PromptRefiner } from './promptRefiner';
import { showProviderManager } from './providerManager';
import { ConnectivityMonitor } from './connectivity';
import { LocalModelInstaller } from './localInstaller';
import { registerWorkspaceTools } from './workspaceTools';

export function activate(context: vscode.ExtensionContext): void {
	const log = vscode.window.createOutputChannel('LocalCode', { log: true });
	const service = new LocalModelService(log);
	const online = new OnlineModelService(context, log);
	const connectivity = new ConnectivityMonitor(() => online.enabled, log);
	const routes = new RouteNotifier();
	const installer = new LocalModelInstaller(service, log);
	const autocomplete = new LocalInlineCompletionProvider(service, log);
	service.whenReady().then(() => autocomplete.warmUp());

	context.subscriptions.push(
		log,
		service,
		online,
		connectivity,
		routes,
		new LocalModelStatus(service, online, connectivity),
		vscode.lm.registerLanguageModelChatProvider('localcode', new LocalLanguageModelProvider('local', service, online, connectivity, routes, log)),
		vscode.lm.registerLanguageModelChatProvider('localcode-online', new LocalLanguageModelProvider('online', service, online, connectivity, routes, log)),
		// Back online: refresh model lists that could not be fetched while offline.
		connectivity.onDidChange(isOnline => isOnline && online.refresh(false)),
		installer,
		vscode.commands.registerCommand('localcode.installModel', () => installer.pickAndInstall()),
		vscode.commands.registerCommand('localcode.cancelInstall', () => installer.cancel()),
		vscode.commands.registerCommand('localcode.cancelInstallWithConfirmation', () => installer.cancelWithConfirmation()),
		vscode.commands.registerCommand('localcode.useForTab', (name: string) => vscode.workspace.getConfiguration('localcode').update('autocomplete.model', name, vscode.ConfigurationTarget.Global)),
		registerWorkspaceTools(),
		new LocalChatParticipants(service, online, new PromptRefiner(service, log), routes, log),
		vscode.languages.registerInlineCompletionItemProvider({ pattern: '**' }, autocomplete),
		service.onDidChangeModels(() => autocomplete.warmUp()),

		vscode.commands.registerCommand('localcode.refreshModels', async () => {
			await service.refresh();
			const n = service.models.length;
			vscode.window.setStatusBarMessage(n ? `LocalCode: ${n} local model${n === 1 ? '' : 's'} available` : 'LocalCode: no local models found', 4000);
		}),

		vscode.commands.registerCommand('localcode.showModels', async () => {
			await service.refresh();
			const tab = service.autocompleteModel();
			const items: (vscode.QuickPickItem & { action?: () => unknown })[] = service.models.map(m => ({
				label: `$(sparkle) ${m.name}`,
				description: m.endpoint.label,
				detail: [m.parameterSize, m.quantization, m.id === tab?.id ? 'Tab autocomplete model' : ''].filter(Boolean).join(' · '),
			}));
			if (online.models.length) {
				items.push({ label: 'Free online models', kind: vscode.QuickPickItemKind.Separator });
				items.push(...online.models.map(m => ({ label: `$(globe) ${m.name}`, description: `${m.endpoint.label} · free` })));
			}
			items.push(
				{ label: '', kind: vscode.QuickPickItemKind.Separator },
				online.enabled
					? { label: '$(globe) Turn off free online models', action: () => vscode.commands.executeCommand('localcode.online.disable') }
					: { label: '$(globe) Enable free online models…', action: () => vscode.commands.executeCommand('localcode.online.enable') },
				{ label: '$(cloud-download) Install a local model…', action: () => vscode.commands.executeCommand('localcode.installModel') },
				{ label: '$(key) Manage free AI providers and keys…', action: () => vscode.commands.executeCommand('localcode.online.manageProviders') },
				{ label: '$(refresh) Refresh', action: () => vscode.commands.executeCommand('localcode.refreshModels') },
				{ label: '$(symbol-keyword) Select Tab autocomplete model…', action: () => vscode.commands.executeCommand('localcode.selectAutocompleteModel') },
				{ label: '$(gear) Configure model servers…', action: () => vscode.commands.executeCommand('workbench.action.openSettings', 'localcode') },
				{ label: '$(output) Show log', action: () => log.show() },
			);
			const picked = await vscode.window.showQuickPick(items, {
				title: service.models.length ? 'Local models (choose the chat model in the chat input\'s model picker)' : 'No local models found — start Ollama or LM Studio',
			});
			await picked?.action?.();
		}),

		vscode.commands.registerCommand('localcode.selectAutocompleteModel', async () => {
			const current = vscode.workspace.getConfiguration('localcode').get<string>('autocomplete.model', '');
			const items = [
				{ label: 'Automatic', description: 'best small code model', value: '' },
				...service.models.map(m => ({ label: m.name, description: `${m.endpoint.label}${m.parameterSize ? ` · ${m.parameterSize}` : ''}`, value: m.name })),
			].map(i => ({ ...i, picked: i.value === current }));
			const picked = await vscode.window.showQuickPick(items, { title: 'Model for Tab autocomplete' });
			if (picked) {
				await vscode.workspace.getConfiguration('localcode').update('autocomplete.model', picked.value, vscode.ConfigurationTarget.Global);
			}
		}),

		vscode.commands.registerCommand('localcode.online.enable', async () => {
			const enable = 'Enable';
			const choice = await vscode.window.showWarningMessage(
				'Use free online models?',
				{
					modal: true,
					detail: 'Your prompts and the code you share with chat will be sent to free online providers (Pollinations without an account; OpenRouter, Groq and Google Gemini if you add a free key). Free services may log requests. Local models keep working, and you can turn this off at any time.',
				},
				enable,
			);
			if (choice === enable) {
				await vscode.workspace.getConfiguration('localcode').update('online.enabled', true, vscode.ConfigurationTarget.Global);
				await online.refresh(true);
				vscode.window.showInformationMessage(`Free online models enabled: ${online.models.length} available. Choose "Auto" in the chat model picker to use the best model for each request.`);
			}
		}),

		vscode.commands.registerCommand('localcode.online.disable', async () => {
			await vscode.workspace.getConfiguration('localcode').update('online.enabled', false, vscode.ConfigurationTarget.Global);
			vscode.window.setStatusBarMessage('LocalCode: free online models turned off', 3000);
		}),

		vscode.commands.registerCommand('localcode.online.refresh', async () => {
			await online.refresh(true);
			vscode.window.setStatusBarMessage(`LocalCode: ${online.models.length} free online model${online.models.length === 1 ? '' : 's'}`, 4000);
		}),

		vscode.commands.registerCommand('localcode.online.manageProviders', () => showProviderManager(online)),
		vscode.commands.registerCommand('localcode.online.setKey', () => showProviderManager(online)),

		vscode.commands.registerCommand('localcode.toggleAutocomplete', async () => {
			const cfg = vscode.workspace.getConfiguration('localcode');
			const next = !cfg.get<boolean>('autocomplete.enabled', true);
			await cfg.update('autocomplete.enabled', next, vscode.ConfigurationTarget.Global);
			vscode.window.setStatusBarMessage(`LocalCode Tab autocomplete ${next ? 'enabled' : 'disabled'}`, 3000);
		}),
	);

	installer.suggestIfNoModels(context);
	offerOnlineModelsOnce(context);
}

/**
 * Once, after first start: offer to use free online models whenever the machine is online (with
 * local models taking over offline). Skipped if the user already chose either way.
 */
async function offerOnlineModelsOnce(context: vscode.ExtensionContext): Promise<void> {
	const setting = vscode.workspace.getConfiguration('localcode').inspect<boolean>('online.enabled');
	if (setting?.globalValue !== undefined || context.globalState.get('localcode.onlineOffered')) {
		return;
	}
	await new Promise(r => setTimeout(r, 20_000));
	await context.globalState.update('localcode.onlineOffered', true);
	const use = 'Use Online Models';
	const local = 'Local Only';
	const choice = await vscode.window.showInformationMessage(
		'Use free online models when you are online? LocalCode switches to local models automatically when you are offline.',
		{ detail: 'Your prompts and the code you share with chat are sent to free providers (Pollinations, and others you add). You can change this any time in Manage Free AI Providers.' },
		use, local);
	if (choice) {
		await vscode.workspace.getConfiguration('localcode').update('online.enabled', choice === use, vscode.ConfigurationTarget.Global);
	}
}

export function deactivate(): void { }
