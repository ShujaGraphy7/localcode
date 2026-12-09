/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { LocalInlineCompletionProvider } from './autocomplete';
import { LocalLanguageModelProvider, RouteNotifier } from './lmProvider';
import { PaidModelGuard } from './paidGuard';
import { LocalModelService, LocalModelStatus } from './modelService';
import { OnlineModelService } from './onlineModels';
import { LocalChatParticipants } from './participant';
import { PromptRefiner } from './promptRefiner';
import { showProviderManager } from './providerManager';
import { ConnectivityMonitor } from './connectivity';
import { LocalModelInstaller } from './localInstaller';
import { registerBinaryTools } from './re/binaryTools';
import { registerInspectorView } from './re/inspectorView';
import { ReToolManager } from './re/toolManager';
import { EngineTools, registerEngineTools } from './re/engineTools';
import { registerDynamicTools } from './re/dynamicTools';
import { CodebaseIndexer, CodebaseSearchTool } from './codebaseIndex';
import { codebaseMenu, setUpCodebaseSearch } from './codebaseCommands';
import { WebTools, registerWebTools } from './webTools';
import { showMcpPresets } from './mcpPresets';
import { SecurityScanner, runSecurityScanCommand } from './securityScan';
import { registerWorkspaceTools } from './workspaceTools';
import { PowerMonitor } from './powerMonitor';
import { StatsStore } from './stats';
import { RequestPipeline } from './requestPipeline';
import { SharedModelService } from './sharedModels';
import { ShareHost } from './shareHost';
import { ONLINE_CONSENT, offerSetupOnce, runSetupWizard } from './setupWizard';
import { showSavings } from './savingsView';
import { showLearningProgress } from './learnProgress';
import { chooseAutoModels, switchAutoMode } from './autoModels';
import { retryWithModel } from './chatActions';
import { AiAccounts } from './aiAccounts';
import { registerOnboardingCommands } from './onboardingCommands';
import { registerSettingsCommands } from './settingsCommands';
import { AiReviewer } from './project/aiReviewer';
import { OsvClient } from './project/osvClient';
import { registerProjectCommands } from './project/projectCommands';
import { ProjectScanner } from './project/projectScanner';
import { ProjectStore } from './project/projectStore';

export function activate(context: vscode.ExtensionContext): void {
	const log = vscode.window.createOutputChannel('LocalCode', { log: true });
	const power = new PowerMonitor(log);
	void vscode.commands.executeCommand('setContext', 'localcode.lowPower', power.policy.lowPower);
	const service = new LocalModelService(log, power);
	const online = new OnlineModelService(context, log);
	const shared = new SharedModelService(context, log);
	const shareHost = new ShareHost(context, service, log);
	const stats = new StatsStore(context);
	const accounts = new AiAccounts(online, log);
	const pipeline = new RequestPipeline(stats, log);
	// Check connectivity whenever any online model exists (free, or paid with the user's key).
	const connectivity = new ConnectivityMonitor(() => online.enabled || online.models.length > 0, log);
	const routes = new RouteNotifier();
	const installer = new LocalModelInstaller(service, log);
	const reTools = new ReToolManager(context, log);
	const codebase = new CodebaseIndexer(context, power, log);
	const scanner = new SecurityScanner(reTools, log);
	const engines = new EngineTools(reTools, context.globalStorageUri.fsPath);
	const osv = new OsvClient(context, connectivity, pipeline, log);
	const projectScanner = new ProjectScanner({
		extensionPath: context.extensionPath,
		store: new ProjectStore(context.storageUri, log),
		osv,
		ai: new AiReviewer(service, power, log),
		security: scanner,
		log,
	});
	const autocomplete = new LocalInlineCompletionProvider(service, power, log);
	const paid = new PaidModelGuard(online, log);
	const providerDeps = { service, online, shared, connectivity, power, pipeline, routes, paid };
	const setupDeps = { context, service, online, installer };
	service.whenReady().then(() => autocomplete.warmUp());

	context.subscriptions.push(
		log,
		power,
		service,
		online,
		shared,
		shareHost,
		stats,
		connectivity,
		routes,
		new LocalModelStatus(service, online, connectivity, { power, shareHost, shared, stats, accounts }),
		vscode.lm.registerLanguageModelChatProvider('localcode', new LocalLanguageModelProvider('local', providerDeps, log)),
		vscode.lm.registerLanguageModelChatProvider('localcode-online', new LocalLanguageModelProvider('online', providerDeps, log)),
		vscode.lm.registerLanguageModelChatProvider('localcode-shared', new LocalLanguageModelProvider('shared', providerDeps, log)),
		// Power policy changed: load the (possibly different) Tab model.
		power.onDidChange(() => autocomplete.warmUp()),
		// The workbench turns animations down while saving power (localcode.ui.animations: auto).
		power.onDidChange(policy => vscode.commands.executeCommand('setContext', 'localcode.lowPower', policy.lowPower)),
		// Back online: refresh model lists that could not be fetched while offline.
		connectivity.onDidChange(isOnline => isOnline && online.refresh(false)),
		installer,
		registerOnboardingCommands({ context, service, online, installer, shared, shareHost, accounts, log }),
		registerSettingsCommands({ context, service, online, shared, shareHost, accounts, stats, reTools, codebase, scanner, projectScanner, osv }),
		projectScanner,
		registerProjectCommands({ scanner: projectScanner, osv }),
		vscode.commands.registerCommand('localcode.installModel', () => installer.pickAndInstall()),
		vscode.commands.registerCommand('localcode.deleteModel', (modelId?: unknown) => installer.deleteModel(modelId)),
		vscode.commands.registerCommand('localcode.installFromHuggingFace', (query?: unknown) => installer.pickFromHuggingFace(typeof query === 'string' ? query : '')),
		vscode.commands.registerCommand('localcode.cancelInstall', () => installer.cancel()),
		vscode.commands.registerCommand('localcode.cancelInstallWithConfirmation', () => installer.cancelWithConfirmation()),
		vscode.commands.registerCommand('localcode.useForTab', (name: string) => vscode.workspace.getConfiguration('localcode').update('autocomplete.model', name, vscode.ConfigurationTarget.Global)),
		registerWorkspaceTools(),
		registerBinaryTools(),
		registerInspectorView(),
		reTools,
		registerEngineTools(engines),
		registerDynamicTools(reTools),
		codebase,
		scanner,
		vscode.commands.registerCommand('localcode.security.scan', () => runSecurityScanCommand(scanner, reTools)),
		vscode.commands.registerCommand('localcode.security.clear', () => scanner.clear()),
		vscode.commands.registerCommand('localcode.mcp.presets', () => showMcpPresets()),
		registerWebTools(new WebTools(context, pipeline, connectivity, log)),
		vscode.lm.registerTool('localcode_codebaseSearch', new CodebaseSearchTool()),
		vscode.commands.registerCommand('localcode.codebase.setup', () => setUpCodebaseSearch(installer, codebase)),
		vscode.commands.registerCommand('localcode.codebase.rebuild', () => codebase.rebuild()),
		vscode.commands.registerCommand('localcode.codebase.menu', () => codebaseMenu(codebase, installer)),
		vscode.commands.registerCommand('localcode.re.tools', () => reTools.showPicker()),
		vscode.commands.registerCommand('localcode.re.install', (id?: unknown) => typeof id === 'string' ? reTools.install(id) : reTools.showPicker()),
		vscode.commands.registerCommand('localcode.re.remove', (id?: unknown) => typeof id === 'string' ? reTools.remove(id) : reTools.showPicker()),
		vscode.commands.registerCommand('localcode.re.cancelDownload', () => reTools.cancel()),
		new LocalChatParticipants(service, online, shared, new PromptRefiner(service, log), routes, stats, pipeline, log),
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
			if (shared.models.length) {
				items.push({ label: 'Shared computers', kind: vscode.QuickPickItemKind.Separator });
				items.push(...shared.models.map(m => ({ label: `$(broadcast) ${m.name}`, description: `shared from ${m.endpoint.shared?.hostName ?? m.endpoint.label}` })));
			}
			const freeOnline = online.models.filter(m => !m.endpoint.online?.paid);
			const paidOnline = online.models.filter(m => m.endpoint.online?.paid);
			if (freeOnline.length) {
				items.push({ label: 'Free online models', kind: vscode.QuickPickItemKind.Separator });
				items.push(...freeOnline.map(m => ({ label: `$(globe) ${m.name}`, description: `${m.endpoint.label} · free` })));
			}
			if (paidOnline.length) {
				items.push({ label: 'Your API keys', kind: vscode.QuickPickItemKind.Separator });
				items.push(...paidOnline.map(m => ({ label: `$(key) ${m.name}`, description: `${m.endpoint.label} · your API key` })));
			}
			const learn = vscode.workspace.getConfiguration('localcode').get<boolean>('learnMode.enabled', false);
			items.push(
				{ label: '', kind: vscode.QuickPickItemKind.Separator },
				{ label: '$(settings-gear) Set up LocalCode…', description: 'language, online models, battery, Learn mode', action: () => vscode.commands.executeCommand('localcode.setup') },
				{ label: learn ? '$(mortar-board) Turn off Learn mode' : '$(mortar-board) Turn on Learn mode', action: () => vscode.commands.executeCommand('localcode.toggleLearnMode') },
				shareHost.sharing
					? { label: '$(broadcast) Stop sharing this computer\'s models', description: `join code ${shareHost.joinCode ?? ''}`, action: () => vscode.commands.executeCommand('localcode.share.stop') }
					: { label: '$(broadcast) Share this computer\'s models…', action: () => vscode.commands.executeCommand('localcode.share.start') },
				{ label: '$(plug) Join a shared computer…', description: shared.nearbyHosts.length ? `${shared.nearbyHosts.length} nearby` : undefined, action: () => vscode.commands.executeCommand('localcode.shared.join') },
				{ label: '$(graph) Show savings', action: () => vscode.commands.executeCommand('localcode.showSavings') },
				online.enabled
					? { label: '$(globe) Turn off free online models', action: () => vscode.commands.executeCommand('localcode.online.disable') }
					: { label: '$(globe) Enable free online models…', action: () => vscode.commands.executeCommand('localcode.online.enable') },
				{ label: '$(cloud-download) Install a local model…', action: () => vscode.commands.executeCommand('localcode.installModel') },
				{ label: '$(trash) Delete a local model…', action: () => vscode.commands.executeCommand('localcode.deleteModel') },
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
					detail: ONLINE_CONSENT,
				},
				enable,
			);
			if (choice === enable) {
				await vscode.workspace.getConfiguration('localcode').update('online.enabled', true, vscode.ConfigurationTarget.Global);
				await online.refresh(true);
				vscode.window.showInformationMessage(`Free online models enabled: ${online.models.filter(m => !m.endpoint.online?.paid).length} available. Choose "Auto" in the chat model picker to use the best model for each request.`);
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

		// The onboarding modal (core) is the setup; the QuickPick wizard is the fallback without it.
		accounts,
		vscode.commands.registerCommand('localcode.connectClaudeCode', () => accounts.connect('claude-code')),
		vscode.commands.registerCommand('localcode.connectCodex', () => accounts.connect('codex')),
		vscode.commands.registerCommand('localcode.aiAccounts', () => accounts.showMenu()),
		vscode.commands.registerCommand('localcode.setup', async () => {
			try {
				await vscode.commands.executeCommand('localcode.onboarding.show', { reason: 'command' });
			} catch (e) {
				log.info(`Setup: onboarding unavailable (${e instanceof Error ? e.message : String(e)}); using the setup wizard`);
				await runSetupWizard(setupDeps);
			}
		}),
		vscode.commands.registerCommand('localcode.chooseAutoModels', () => chooseAutoModels({ service, online, shared })),
		vscode.commands.registerCommand('localcode.switchAutoMode', () => switchAutoMode({ service, online, shared })),
		vscode.commands.registerCommand('localcode.retryWithModel', (prompt?: string) => retryWithModel(prompt)),
		vscode.commands.registerCommand('localcode.toggleLearnMode', async () => {
			const cfg = vscode.workspace.getConfiguration('localcode');
			const next = !cfg.get<boolean>('learnMode.enabled', false);
			await cfg.update('learnMode.enabled', next, vscode.ConfigurationTarget.Global);
			vscode.window.setStatusBarMessage(next ? 'LocalCode Learn mode on: hints and guiding questions instead of finished answers' : 'LocalCode Learn mode off', 4000);
		}),
		vscode.commands.registerCommand('localcode.showLearningProgress', () => showLearningProgress(stats)),
		vscode.commands.registerCommand('localcode.showSavings', () => showSavings(stats)),
		vscode.commands.registerCommand('localcode.share.start', () => shareHost.start()),
		vscode.commands.registerCommand('localcode.share.stop', () => shareHost.stop()),
		vscode.commands.registerCommand('localcode.shared.join', () => shared.join()),
		vscode.commands.registerCommand('localcode.shared.leave', () => shared.leave()),

		vscode.commands.registerCommand('localcode.toggleAutocomplete', async () => {
			const cfg = vscode.workspace.getConfiguration('localcode');
			const next = !cfg.get<boolean>('autocomplete.enabled', true);
			await cfg.update('autocomplete.enabled', next, vscode.ConfigurationTarget.Global);
			vscode.window.setStatusBarMessage(`LocalCode Tab autocomplete ${next ? 'enabled' : 'disabled'}`, 3000);
		}),
	);

	shareHost.restore();
	offerSetupOnce(setupDeps);
}

export function deactivate(): void { }
