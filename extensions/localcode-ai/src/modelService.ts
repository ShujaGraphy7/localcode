/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { LocalModel, ModelProvider } from './models/localModels';
import { EndpointConfig, ModelRegistry, pickDefaultAutocompleteModel, pickDefaultChatModel } from './models/modelDiscovery';
import { OnlineModelService } from './onlineModels';
import { ConnectivityMonitor } from './connectivity';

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

	constructor(private readonly log: vscode.LogOutputChannel) {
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

	defaultChatModel(): LocalModel | undefined {
		return pickDefaultChatModel(this._models);
	}

	autocompleteModel(): LocalModel | undefined {
		const configured = vscode.workspace.getConfiguration('localcode').get<string>('autocomplete.model', '').trim();
		if (configured) {
			const m = this._models.find(x => x.name === configured || x.id === configured);
			if (m) {
				return m;
			}
		}
		return pickDefaultAutocompleteModel(this._models) ?? this.defaultChatModel();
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

/** Status bar entry: shows how many local models are available and the Tab model. */
export class LocalModelStatus implements vscode.Disposable {
	private readonly item = vscode.window.createStatusBarItem('localcode.status', vscode.StatusBarAlignment.Right, 100);
	private readonly listener: vscode.Disposable;
	private readonly configListener: vscode.Disposable;

	private readonly onlineListener: vscode.Disposable;

	private readonly connectivityListener: vscode.Disposable;

	constructor(private readonly service: LocalModelService, private readonly online: OnlineModelService, private readonly connectivity: ConnectivityMonitor) {
		this.item.name = 'LocalCode Models';
		this.item.command = 'localcode.showModels';
		this.listener = service.onDidChangeModels(() => this.update());
		this.onlineListener = online.onDidChangeModels(() => this.update());
		this.connectivityListener = connectivity.onDidChange(() => this.update());
		this.configListener = vscode.workspace.onDidChangeConfiguration(e => e.affectsConfiguration('localcode.autocomplete') && this.update());
		this.update();
		this.item.show();
	}

	private update(): void {
		const models = this.service.models;
		const onlineCount = this.online.models.length;
		const tab = this.service.autocompleteModel();
		const enabled = vscode.workspace.getConfiguration('localcode').get<boolean>('autocomplete.enabled', true);
		if (!models.length && !onlineCount) {
			this.item.text = '$(circle-slash) No local models';
			this.item.tooltip = new vscode.MarkdownString('No local model server found.\n\nStart **Ollama** or **LM Studio**, or add a server in the `localcode.endpoints` setting.');
			this.item.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
			return;
		}
		this.item.backgroundColor = undefined;
		const offline = this.online.enabled && !this.connectivity.online;
		this.item.text = `$(sparkle) ${models.length} local model${models.length === 1 ? '' : 's'}${offline ? ' · offline' : onlineCount ? ` · ${onlineCount} online` : ''}${enabled && tab ? ` · Tab: ${tab.name}` : ''}`;
		const lines = models.map(m => `- ${m.name} — *${m.endpoint.label}*`);
		if (offline) {
			lines.push('', '**Offline:** using local models until the connection returns.');
		} else if (onlineCount) {
			lines.push('', `**Free online models:** ${onlineCount} (${[...new Set(this.online.models.map(m => m.endpoint.label))].join(', ')})`);
		}
		this.item.tooltip = new vscode.MarkdownString(lines.join('\n'));
	}

	dispose(): void {
		this.listener.dispose();
		this.onlineListener.dispose();
		this.connectivityListener.dispose();
		this.configListener.dispose();
		this.item.dispose();
	}
}
