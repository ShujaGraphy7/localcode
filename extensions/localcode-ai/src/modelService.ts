/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { LocalModel, ModelProvider } from './models/localModels';
import { EndpointConfig, ModelRegistry, pickDefaultAutocompleteModel, pickDefaultChatModel } from './models/modelDiscovery';
import { OnlineModelService } from './onlineModels';
import { ConnectivityMonitor } from './connectivity';
import { PowerMonitor } from './powerMonitor';
import { ShareHost } from './shareHost';
import { SharedModelService } from './sharedModels';
import { StatsStore } from './stats';
import { savingsSummary } from './savingsView';
import { AiAccounts } from './aiAccounts';
import { parseParamBillions } from './models/fim';

/** Size limits for {@link pickLocalModel}, in billions of parameters. */
export interface IPickLocalModelOptions {
	/** Smallest model to pick automatically (default 7). */
	readonly minB?: number;
	/** Largest model to pick automatically (default 40). */
	readonly maxB?: number;
}

/**
 * A model on this computer (or a server the user configured), never a shared or online one: the
 * configured model when it is set and available, else the smallest chat model between `minB` and
 * `maxB` billion parameters (7–40 by default). Smaller models tested poorly at rewriting prompts and
 * reviewing code; base and embedding models are never picked.
 */
export function pickLocalModel(service: Pick<LocalModelService, 'models'>, configured: string, opts: IPickLocalModelOptions = {}): LocalModel | undefined {
	const models = service.models.filter(m => !m.endpoint.online && !m.endpoint.shared);
	if (configured) {
		return models.find(m => m.name === configured || m.id === configured);
	}
	const minB = opts.minB ?? 7;
	const maxB = opts.maxB ?? 40;
	return models
		.map(m => ({ m, b: parseParamBillions(m.parameterSize, m.name) }))
		.filter(x => x.b !== undefined && x.b >= minB && x.b <= maxB && !/base|embed/i.test(x.m.name))
		.sort((a, b) => a.b! - b.b!)[0]?.m;
}

/**
 * Owns the list of locally available models. Polls the configured/default endpoints so that
 * starting LM Studio or running `ollama pull` shows up without restarting the editor.
 */
export class LocalModelService implements vscode.Disposable {

	private readonly registry = new ModelRegistry(fetch);
	private readonly disposables: vscode.Disposable[] = [];
	private readonly _onDidChangeModels = new vscode.EventEmitter<void>();
	readonly onDidChangeModels = this._onDidChangeModels.event;

	private _models: LocalModel[] = [];
	private lastSignature = '';
	private timer: ReturnType<typeof setInterval> | undefined;
	private inflight: Promise<void> | undefined;
	private firstRefresh: Promise<void>;

	constructor(private readonly log: vscode.LogOutputChannel, private readonly power: PowerMonitor) {
		this.firstRefresh = this.refresh();
		this.restartTimer();
		this.disposables.push(vscode.workspace.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration('localcode.endpoints') || e.affectsConfiguration('localcode.autoDetect')) {
				this.refresh();
			}
			if (e.affectsConfiguration('localcode.refreshIntervalSeconds')) {
				this.restartTimer();
			}
		}));
		// Re-scan when the window regains focus: the user may have just started a server.
		this.disposables.push(vscode.window.onDidChangeWindowState(s => s.focused && this.refresh()));
	}

	get models(): readonly LocalModel[] {
		return this._models;
	}

	/** Waits for the initial discovery so early requests don't see an empty list. */
	whenReady(): Promise<void> {
		return this.firstRefresh;
	}

	providerFor(model: LocalModel): ModelProvider {
		return this.registry.providerFor(model);
	}

	findById(id: string): LocalModel | undefined {
		return this._models.find(m => m.id === id) ?? this._models.find(m => m.name === id);
	}

	/** Default chat model; while saving power, the best model within the power policy's size limit. */
	defaultChatModel(): LocalModel | undefined {
		return pickDefaultChatModel(this._models, { maxBillions: this.power.policy.maxLocalB });
	}

	autocompleteModel(): LocalModel | undefined {
		const configured = vscode.workspace.getConfiguration('localcode').get<string>('autocomplete.model', '').trim();
		if (configured) {
			const m = this._models.find(x => x.name === configured || x.id === configured);
			if (m) {
				return m;
			}
		}
		return pickDefaultAutocompleteModel(this._models, { maxBillions: this.power.policy.maxTabB }) ?? this.defaultChatModel();
	}

	refresh(): Promise<void> {
		if (!this.inflight) {
			this.inflight = this.doRefresh().finally(() => this.inflight = undefined);
		}
		return this.inflight;
	}

	private async doRefresh(): Promise<void> {
		const cfg = vscode.workspace.getConfiguration('localcode');
		const endpoints = ModelRegistry.resolveEndpoints(cfg.get<EndpointConfig[]>('endpoints', []), cfg.get<boolean>('autoDetect', true));
		const { models, reachable } = await this.registry.discover(endpoints);
		const signature = models.map(m => m.id).sort().join('|');
		if (signature !== this.lastSignature) {
			this.lastSignature = signature;
			this._models = models;
			this.log.info(`Local models: ${models.length} from ${reachable.map(e => `${e.label} (${e.baseUrl})`).join(', ') || 'no servers'}`);
			for (const m of models) {
				this.log.info(`  - ${m.endpoint.label}: ${m.name}${m.parameterSize ? ` [${m.parameterSize}]` : ''}`);
			}
			this._onDidChangeModels.fire();
		}
	}

	private restartTimer(): void {
		if (this.timer) {
			clearInterval(this.timer);
		}
		const seconds = Math.max(5, vscode.workspace.getConfiguration('localcode').get<number>('refreshIntervalSeconds', 30));
		this.timer = setInterval(() => this.refresh(), seconds * 1000);
	}

	dispose(): void {
		if (this.timer) {
			clearInterval(this.timer);
		}
		this._onDidChangeModels.dispose();
		this.disposables.forEach(d => d.dispose());
	}
}

/** Other state the status bar shows next to the models. */
export interface StatusExtras {
	readonly power: PowerMonitor;
	readonly shareHost: ShareHost;
	readonly shared: SharedModelService;
	readonly stats: StatsStore;
	readonly accounts: AiAccounts;
}

/**
 * Status bar entry: how many models are available, the Tab model, and small icons for Learn mode,
 * power saving and sharing. The tooltip has the details, data used today and savings.
 */
export class LocalModelStatus implements vscode.Disposable {
	private readonly item = vscode.window.createStatusBarItem('localcode.status', vscode.StatusBarAlignment.Right, 100);
	private readonly disposables: vscode.Disposable[] = [];

	constructor(private readonly service: LocalModelService, private readonly online: OnlineModelService, private readonly connectivity: ConnectivityMonitor, private readonly extras: StatusExtras) {
		this.item.name = 'LocalCode Models';
		this.item.command = 'localcode.showModels';
		const update = () => this.update();
		this.disposables.push(
			service.onDidChangeModels(update),
			online.onDidChangeModels(update),
			connectivity.onDidChange(update),
			extras.power.onDidChange(update),
			extras.shareHost.onDidChange(update),
			extras.shared.onDidChangeModels(update),
			extras.stats.onDidChange(update),
			extras.accounts.onDidChange(update),
			vscode.workspace.onDidChangeConfiguration(e => e.affectsConfiguration('localcode') && update()),
		);
		this.update();
		this.item.show();
	}

	private update(): void {
		const models = this.service.models;
		const onlineCount = this.online.models.length;
		const sharedModels = this.extras.shared.models;
		const tab = this.service.autocompleteModel();
		const cfg = vscode.workspace.getConfiguration('localcode');
		const enabled = cfg.get<boolean>('autocomplete.enabled', true);
		const learn = cfg.get<boolean>('learnMode.enabled', false);
		const policy = this.extras.power.policy;
		const host = this.extras.shareHost;
		const icons = `${learn ? '$(mortar-board) ' : ''}${policy.lowPower ? '$(zap) ' : ''}${host.sharing ? '$(broadcast) ' : ''}`;
		if (!models.length && !onlineCount && !sharedModels.length) {
			this.item.text = `${icons}$(circle-slash) No local models`;
			this.item.tooltip = new vscode.MarkdownString(`No local model server found.\n\nStart **Ollama** or **LM Studio**, add a server in the \`localcode.endpoints\` setting, or join a shared computer with **LocalCode: Join Shared Computer**.\n\n${this.accountsLine()}`);
			this.item.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
			return;
		}
		this.item.backgroundColor = undefined;
		const offline = this.online.enabled && !this.connectivity.online;
		const nearby = this.extras.shared.nearbyHosts.filter(h => !this.extras.shared.joinedHosts.some(j => j.id === h.id)).length;
		const parts = [
			`${models.length} local model${models.length === 1 ? '' : 's'}`,
			sharedModels.length ? `${sharedModels.length} shared` : nearby ? `${nearby} shared computer${nearby === 1 ? '' : 's'} nearby` : '',
			offline ? 'offline' : onlineCount ? `${onlineCount} online` : '',
			enabled && tab && !policy.pauseTab ? `Tab: ${tab.name}` : '',
		].filter(Boolean);
		this.item.text = `${icons}$(sparkle) ${parts.join(' · ')}`;

		const lines = models.map(m => `- ${m.name} — *${m.endpoint.label}*`);
		for (const joined of this.extras.shared.joinedHosts) {
			const count = sharedModels.filter(m => m.endpoint.shared?.hostId === joined.id).length;
			lines.push(`- Shared from **${joined.name}**: ${count ? `${count} model${count === 1 ? '' : 's'}` : 'not reachable now'}`);
		}
		if (offline) {
			lines.push('', '**Offline:** using local models until the connection returns.');
		} else if (onlineCount) {
			const providers = (models: readonly LocalModel[]) => [...new Set(models.map(m => m.endpoint.label))].join(', ');
			const free = this.online.models.filter(m => !m.endpoint.online?.paid);
			const paid = this.online.models.filter(m => m.endpoint.online?.paid);
			if (free.length) {
				lines.push('', `**Free online models:** ${free.length} (${providers(free)})`);
			}
			if (paid.length) {
				lines.push('', `**Your API keys:** ${paid.length} model${paid.length === 1 ? '' : 's'} (${providers(paid)})`);
			}
		}
		if (host.sharing) {
			lines.push('', `**Sharing this computer's models** · join code \`${host.joinCode ?? ''}\` · ${host.activeClients} using now`);
		}
		if (policy.lowPower) {
			lines.push('', `**Saving power**${policy.reason ? `: ${policy.reason}` : ''}. Smaller models and a shorter context are used.`);
		}
		if (learn) {
			lines.push('', '**Learn mode:** hints and guiding questions instead of finished answers.');
		}
		if (cfg.get<boolean>('lowBandwidth.enabled', false)) {
			const today = this.extras.stats.today();
			const limit = cfg.get<number>('lowBandwidth.dailyLimitMB', 0);
			const usedMB = (today.bytesSent + today.bytesReceived) / 1_000_000;
			lines.push('', `**Data today:** ${usedMB.toFixed(1)} MB${limit > 0 ? ` of ${limit} MB` : ''} (${today.requests} online request${today.requests === 1 ? '' : 's'})`);
		}
		const savings = savingsSummary(this.extras.stats);
		if (savings) {
			lines.push('', savings);
		}
		lines.push('', this.accountsLine());
		this.item.tooltip = new vscode.MarkdownString(lines.join('\n'));
	}

	/** One line on the official extensions and paid API keys, or a hint when nothing is connected. */
	private accountsLine(): string {
		const { claudeCode, codex, anthropicKey, openaiKey } = this.extras.accounts.status;
		if (!claudeCode && !codex && !anthropicKey && !openaiKey) {
			return 'Connect Claude Code or Codex: **LocalCode: AI Accounts**';
		}
		const keys = [anthropicKey ? 'Anthropic' : '', openaiKey ? 'OpenAI' : ''].filter(Boolean).join(', ');
		return `**AI accounts:** Claude Code: ${claudeCode ? 'installed' : 'not installed'} · Codex: ${codex ? 'installed' : 'not installed'} · API keys: ${keys || 'none'}`;
	}

	dispose(): void {
		this.disposables.forEach(d => d.dispose());
		this.item.dispose();
	}
}
