/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { AiAccounts } from './aiAccounts';
import { CodebaseIndexer } from './codebaseIndex';
import { INSTALL_SUGGESTED_KEY, ollamaRunning } from './localInstaller';
import { LocalModel } from './models/localModels';
import { formatDownloadSize } from './models/reTools/manifest';
import { ONLINE_PROVIDERS } from './models/online';
import { estimateSavings, formatMoney } from './models/savings';
import { ISettingsInfo, ISettingsModel, parseProviderAction, toGB } from './models/settingsInfo';
import { LocalModelService } from './modelService';
import { OnlineModelService } from './onlineModels';
import { runProviderAction } from './providerManager';
import { ReToolManager } from './re/toolManager';
import { SecurityScanner } from './securityScan';
import { OsvClient } from './project/osvClient';
import { ProjectScanner } from './project/projectScanner';
import { SharedModelService } from './sharedModels';
import { ShareHost } from './shareHost';
import { StatsStore } from './stats';

/** What the settings commands need. */
export interface SettingsDeps {
	readonly context: vscode.ExtensionContext;
	readonly service: LocalModelService;
	readonly online: OnlineModelService;
	readonly shared: SharedModelService;
	readonly shareHost: ShareHost;
	readonly accounts: AiAccounts;
	readonly stats: StatsStore;
	readonly reTools?: ReToolManager;
	readonly codebase?: CodebaseIndexer;
	readonly scanner?: SecurityScanner;
	readonly projectScanner?: ProjectScanner;
	readonly osv?: OsvClient;
}

function toSettingsModel(model: LocalModel, server: string): ISettingsModel {
	const deletable = model.endpoint.kind === 'ollama' && !model.endpoint.shared && !model.endpoint.online;
	return { name: model.name, server, sizeGB: toGB(model.sizeBytes), parameterSize: model.parameterSize, id: model.id, ...(deletable ? { deletable } : {}) };
}

/**
 * Registers the internal `localcode.settings.*` commands the LocalCode Settings editor (core)
 * calls: the state it shows, key actions for online providers, and resetting hidden offers.
 */
export function registerSettingsCommands(deps: SettingsDeps): vscode.Disposable {
	const { context, service, online, shared, shareHost, accounts, stats, reTools, codebase, scanner, projectScanner, osv } = deps;

	const getInfo = async (): Promise<ISettingsInfo> => {
		const running = await ollamaRunning();
		const providers = await Promise.all(ONLINE_PROVIDERS.map(async spec => ({
			id: spec.id,
			label: spec.label,
			summary: spec.summary,
			keyless: spec.keyless,
			paid: !!spec.paid,
			enabled: online.isProviderEnabled(spec.id),
			hasKey: !!(await online.getKey(spec.id)),
			hasKeyUrl: !!spec.keyUrl,
			models: online.models.filter(m => m.endpoint.online?.providerId === spec.id).length,
		})));
		const estimate = estimateSavings(stats.totals(), Date.now());
		const lastProjectCheck = await projectScanner?.lastSummary();
		const today = stats.today();
		return {
			version: 1,
			ollamaRunning: running,
			localModels: service.models.map(m => toSettingsModel(m, m.endpoint.label)),
			sharedModels: shared.models.map(m => toSettingsModel(m, m.endpoint.shared?.hostName ?? m.endpoint.label)),
			tabModel: service.autocompleteModel()?.name,
			providers,
			usage: {
				enabled: stats.enabled,
				hasData: stats.hasData,
				days: estimate.days,
				requests: estimate.requests,
				paidRequests: estimate.paidRequests,
				percent: estimate.percent,
				promptTokens: estimate.promptTokens,
				completionTokens: estimate.completionTokens,
				apiCost: formatMoney(estimate.apiCost),
				subscriptionCost: formatMoney(estimate.subscriptionCost),
				saved: formatMoney(estimate.saved),
				todayMB: Math.round((today.bytesSent + today.bytesReceived) / 1e5) / 10,
			},
			conceptCount: stats.concepts().length,
			sharing: { sharing: shareHost.sharing, joinCode: shareHost.joinCode, joinedHosts: shared.joinedHosts },
			nearbyHosts: shared.nearbyHosts.map(h => ({ id: h.id, name: h.name, models: h.models, busy: h.busy, max: h.max })),
			accounts: { claudeCode: accounts.isInstalled('claude-code'), codex: accounts.isInstalled('codex') },
			installOfferHidden: !!context.globalState.get<boolean>(INSTALL_SUGGESTED_KEY),
			...(reTools ? { reTools: (await reTools.allStatuses()).filter(s => s.group !== 'runtime' && s.group !== 'rules').map(s => ({ id: s.id, label: s.label, description: s.description, group: s.group, state: s.state, ...(s.version ? { version: s.version } : {}), latest: s.latest, ...(s.downloadBytes ? { size: formatDownloadSize(s.downloadBytes) } : {}), ...(s.reason ? { reason: s.reason } : {}) })) } : {}),
			...(codebase ? { codebase: codebase.stats() } : {}),
			...(scanner?.lastScan() ? { securityScan: scanner.lastScan()! } : {}),
			...(osv ? { projectCheck: { ...(lastProjectCheck ? { last: lastProjectCheck } : {}), osvConsent: osv.consent() } } : {}),
		};
	};

	const providerAction = async (providerId: unknown, action: unknown): Promise<void> => {
		const parsed = parseProviderAction(action);
		if (typeof providerId === 'string' && parsed) {
			await runProviderAction(online, providerId, parsed);
		}
	};

	return vscode.Disposable.from(
		vscode.commands.registerCommand('localcode.settings.getInfo', getInfo),
		vscode.commands.registerCommand('localcode.settings.providerAction', providerAction),
		vscode.commands.registerCommand('localcode.settings.showInstallOffer', () => context.globalState.update(INSTALL_SUGGESTED_KEY, undefined)),
	);
}
