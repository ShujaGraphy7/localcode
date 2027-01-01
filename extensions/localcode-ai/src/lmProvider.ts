/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { ChatImage, ChatMessage, ChatUsage, LocalModel, ModelProcessError, RateLimitedError, ToolCall, ToolDefinition, ToolsUnsupportedError } from './models/localModels';
import { textToolInstructions } from './models/toolCallParser';
import { visionFromName } from './models/modelCapabilities';
import { ToolAwareTextStream } from './models/toolStream';
import { LocalModelService } from './modelService';
import { isTooSmallForChat } from './models/modelDiscovery';
import { formatWait, rankModelsForTask } from './models/online';
import { OnlineModelService } from './onlineModels';
import { ConnectivityMonitor, isNetworkError } from './connectivity';
import { SharedModelService } from './sharedModels';
import { PowerMonitor } from './powerMonitor';
import { DataLimitError, RequestPipeline } from './requestPipeline';
import { HelperRoute, helperModelOrder } from './models/agentAssist';
import { AutoMode, filterPool, isStalePool, paidPool, poolKey, tiersFor } from './models/autoPools';
import { PaidModelDeclinedError, PaidModelGuard, isPaidModel } from './paidGuard';

interface LocalModelInfo extends vscode.LanguageModelChatInformation {
	readonly localModelId: string;
}

/** Id of the "Auto" (hybrid: local and online) entry in the model picker. */
export const AUTO_MODEL_ID = 'localcode-auto';
/** Id of "Auto (Local)": only local and shared models. */
export const AUTO_LOCAL_ID = 'localcode-auto-local';
/** Id of "Auto (Online)": only free online models. */
export const AUTO_ONLINE_ID = 'localcode-auto-online';

/** True for any of the three Auto entries. */
export function isAutoModelId(id: string): boolean {
	return id === AUTO_MODEL_ID || id === AUTO_LOCAL_ID || id === AUTO_ONLINE_ID;
}

/** The Auto mode behind each Auto entry id. */
function autoModeOf(id: string): AutoMode {
	return id === AUTO_LOCAL_ID ? 'local' : id === AUTO_ONLINE_ID ? 'online' : 'hybrid';
}

/** The model names chosen with "Choose Auto Models"; empty arrays mean all models. */
export interface AutoPools {
	readonly localPool: readonly string[];
	readonly onlinePool: readonly string[];
}

/** Reads `localcode.auto.localModels` and `localcode.auto.onlineModels`. */
export function readAutoPools(): AutoPools {
	const cfg = vscode.workspace.getConfiguration('localcode');
	const names = (key: string) => (cfg.get<string[]>(key) ?? []).filter(n => typeof n === 'string' && n.length > 0);
	return { localPool: names('auto.localModels'), onlinePool: names('auto.onlineModels') };
}

/** Reads the helper agent routing that the chat participant passes in the model options. */
function readHelperRoute(value: unknown): HelperRoute | undefined {
	if (!value || typeof value !== 'object') {
		return undefined;
	}
	const v = value as { index?: unknown; preferModelId?: unknown; allowOnlineOverflow?: unknown };
	return {
		index: typeof v.index === 'number' && v.index >= 0 ? Math.floor(v.index) : 0,
		preferModelId: typeof v.preferModelId === 'string' ? v.preferModelId : undefined,
		allowOnlineOverflow: v.allowOnlineOverflow === true,
	};
}

/** Longest wait for a free limit before Auto moves on to the next model. */
const AUTO_MAX_WAIT_MS = 8_000;
/** Longest wait for a free limit when the user picked that online model explicitly. */
const EXPLICIT_MAX_WAIT_MS = 65_000;

/** Which model Auto picked for a request. */
export interface RouteInfo {
	readonly model: LocalModel;
	/** `localcodeRequestId` from the request's model options, when the participant sent one. */
	readonly requestId?: string;
}

/** One answered model call, for the answer info line under chat responses. */
export interface AnswerInfo {
	readonly model: LocalModel;
	/** `localcodeRequestId` from the request's model options, when the participant sent one. */
	readonly requestId?: string;
	readonly promptTokens?: number;
	readonly completionTokens?: number;
	readonly bytesSent?: number;
	readonly bytesReceived?: number;
	readonly durationMs: number;
}

/** Tells the chat participants which model Auto picked and how each model call went, so they can show it. */
export class RouteNotifier implements vscode.Disposable {
	private readonly emitter = new vscode.EventEmitter<RouteInfo>();
	readonly onDidRoute = this.emitter.event;
	private readonly answerEmitter = new vscode.EventEmitter<AnswerInfo>();
	readonly onDidAnswer = this.answerEmitter.event;
	fire(info: RouteInfo): void {
		this.emitter.fire(info);
	}
	fireAnswer(info: AnswerInfo): void {
		this.answerEmitter.fire(info);
	}
	dispose(): void {
		this.emitter.dispose();
		this.answerEmitter.dispose();
	}
}

/** Services the model provider uses. */
export interface ProviderDeps {
	readonly service: LocalModelService;
	readonly online: OnlineModelService;
	readonly shared: SharedModelService;
	readonly connectivity: ConnectivityMonitor;
	readonly power: PowerMonitor;
	readonly pipeline: RequestPipeline;
	readonly routes: RouteNotifier;
	readonly paid: PaidModelGuard;
}

/**
 * Exposes models to the editor's chat model picker. One instance serves vendor `localcode`
 * (models on this machine, plus "Auto"), one vendor `localcode-online` (free online models,
 * only after the user enables them) and one vendor `localcode-shared` (models other LocalCode
 * computers on the local network share).
 */
/** Smallest context window a failed local request is retried with. */
const MIN_RETRY_CONTEXT = 4096;

export class LocalLanguageModelProvider implements vscode.LanguageModelChatProvider<LocalModelInfo> {

	private readonly _onDidChange = new vscode.EventEmitter<void>();
	readonly onDidChangeLanguageModelChatInformation = this._onDidChange.event;

	/** Models that rejected native tools; we use JSON-in-text tool calling for them. */
	private readonly noNativeTools = new Set<string>();
	/**
	 * Smaller context windows for local models whose process stopped or ran out of memory with the
	 * configured one (this session only), so the next requests don't fail the same way.
	 */
	private readonly reducedContext = new Map<string, number>();

	private readonly service: LocalModelService;
	private readonly online: OnlineModelService;
	private readonly shared: SharedModelService;
	private readonly connectivity: ConnectivityMonitor;
	private readonly power: PowerMonitor;
	private readonly pipeline: RequestPipeline;
	private readonly routes: RouteNotifier;
	private readonly paid: PaidModelGuard;

	constructor(
		private readonly source: 'local' | 'online' | 'shared',
		deps: ProviderDeps,
		private readonly log: vscode.LogOutputChannel,
	) {
		({ service: this.service, online: this.online, shared: this.shared, connectivity: this.connectivity, power: this.power, pipeline: this.pipeline, routes: this.routes, paid: this.paid } = deps);
		this.service.onDidChangeModels(() => this._onDidChange.fire());
		this.online.onDidChangeModels(() => this._onDidChange.fire());
		this.shared.onDidChangeModels(() => this._onDidChange.fire());
		this.connectivity.onDidChange(() => this._onDidChange.fire());
		this.power.onDidChange(() => this._onDidChange.fire());
		// Auto entries show the pool sizes: refresh them when the pools change.
		vscode.workspace.onDidChangeConfiguration(e => e.affectsConfiguration('localcode.auto') && this._onDidChange.fire());
	}

	/** Local chat-capable models (tiny ones left out). */
	private localChatModels(): LocalModel[] {
		return this.service.models.filter(m => !isTooSmallForChat(m));
	}

	async provideLanguageModelChatInformation(_options: vscode.PrepareLanguageModelChatModelOptions, _token: vscode.CancellationToken): Promise<LocalModelInfo[]> {
		if (this.source === 'shared') {
			return this.shared.models.map(m => {
				const context = Math.min(m.contextLength ?? 16_384, 131_072);
				const host = m.endpoint.shared?.hostName ?? m.endpoint.label;
				return {
					id: m.id,
					localModelId: m.id,
					name: m.name,
					family: m.family ?? 'shared',
					version: m.parameterSize ?? 'shared',
					detail: `Shared from ${host}`,
					tooltip: `${m.name} · shared from ${host} on your local network. Your prompt and code are sent to that computer.`,
					maxInputTokens: context,
					maxOutputTokens: Math.min(8192, Math.floor(context / 2)),
					capabilities: { toolCalling: m.toolCalling !== false, imageInput: m.vision ?? visionFromName(m.name) },
					isUserSelectable: true,
				};
			});
		}
		if (this.source === 'online') {
			return this.online.models.map(m => {
				const context = Math.min(m.contextLength ?? 32_768, 131_072);
				return {
					id: m.id,
					localModelId: m.id,
					name: m.name,
					family: m.endpoint.online?.providerId ?? 'online',
					version: m.endpoint.online?.paid ? 'your key' : 'free',
					detail: `${m.endpoint.label} · ${m.endpoint.online?.paid ? 'your API key' : 'free'}`,
					tooltip: m.endpoint.online?.paid
						? `${m.name} · ${m.endpoint.label} with your own API key. Your prompt and code are sent to ${m.endpoint.label}, and requests are billed to your account.`
						: `${m.name} · ${m.endpoint.label} (free${m.endpoint.online?.keyless ? ', no account' : ''}). Your prompt and code are sent to ${m.endpoint.label}.`,
					maxInputTokens: context,
					maxOutputTokens: Math.min(8192, Math.floor(context / 2)),
					capabilities: { toolCalling: m.toolCalling !== false, imageInput: m.vision ?? visionFromName(m.name) },
					isUserSelectable: true,
				};
			});
		}
		await this.service.whenReady();
		const contextLength = this.contextSize();
		const locals = this.localChatModels();
		// Online models in the Auto pool (paid ones, the last resort, are not counted unless ticked).
		const autoOnline = filterPool(this.online.models, readAutoPools().onlinePool);
		const onlineOn = autoOnline.length > 0 || this.shared.models.length > 0;
		const defaultModel = this.service.defaultChatModel();
		const infos: LocalModelInfo[] = locals.map(m => ({
			id: m.id,
			localModelId: m.id,
			name: m.name,
			family: m.family ?? 'local',
			version: m.parameterSize ?? 'local',
			detail: m.endpoint.label,
			tooltip: `${m.name} · ${m.endpoint.label} (${m.endpoint.baseUrl})${m.parameterSize ? ` · ${m.parameterSize}` : ''}${m.quantization ? ` ${m.quantization}` : ''}`,
			maxInputTokens: contextLength,
			maxOutputTokens: Math.min(8192, Math.floor(contextLength / 2)),
			capabilities: { toolCalling: true, imageInput: m.vision ?? visionFromName(m.name) },
			isUserSelectable: true,
			isDefault: !onlineOn && m.id === defaultModel?.id,
		}));
		const pools = readAutoPools();
		const autoInfo = (id: string, name: string, detail: string, tooltip: string): LocalModelInfo => ({
			id,
			localModelId: id,
			name,
			family: 'auto',
			version: 'auto',
			detail,
			tooltip,
			maxInputTokens: contextLength,
			maxOutputTokens: Math.min(8192, Math.floor(contextLength / 2)),
			capabilities: { toolCalling: true, imageInput: false },
			isUserSelectable: true,
		});
		const autoEntries: LocalModelInfo[] = [];
		const localAndShared = [...this.shared.models, ...locals];
		if (localAndShared.length) {
			const count = new Set(filterPool(localAndShared, pools.localPool).map(m => m.name)).size;
			autoEntries.push(autoInfo(AUTO_LOCAL_ID, 'Auto (Local)',
				pools.localPool.length ? `best of ${count} chosen local models` : 'best of your local models',
				'Picks the best model on this computer or shared on your local network for each request. Nothing is sent to the internet. Choose which models it uses with "LocalCode: Choose Auto Models".'));
		}
		if (autoOnline.length) {
			const count = new Set(filterPool(this.online.models, pools.onlinePool).map(poolKey)).size;
			autoEntries.push(autoInfo(AUTO_ONLINE_ID, 'Auto (Online)',
				pools.onlinePool.length ? `best of ${count} chosen online models` : 'best free online model',
				'Picks the best free online model for each request and moves on when one is busy; your paid API keys come last, and only after you confirm. Needs the internet; it never falls back to local models. Choose which models it uses with "LocalCode: Choose Auto Models".'));
		}
		infos.unshift(...autoEntries);
		if (locals.length || onlineOn) {
			infos.unshift({
				id: AUTO_MODEL_ID,
				localModelId: AUTO_MODEL_ID,
				name: 'Auto',
				family: 'auto',
				version: 'auto',
				detail: onlineOn ? 'local first, then free online' : 'best local model',
				tooltip: onlineOn
					? 'Uses your local and shared models first, free online models only when no local one can answer, and your paid API keys last, after you confirm each request. Choose which models it uses with "LocalCode: Choose Auto Models".'
					: 'Picks the best local model for each request. Turn on free online models with the "LocalCode: Enable Free Online Models" command, and choose which models Auto uses with "LocalCode: Choose Auto Models".',
				maxInputTokens: contextLength,
				maxOutputTokens: Math.min(8192, Math.floor(contextLength / 2)),
				capabilities: { toolCalling: true, imageInput: false },
				isUserSelectable: true,
				isDefault: onlineOn,
			});
		}
		return infos;
	}

	async provideLanguageModelChatResponse(info: LocalModelInfo, messages: readonly vscode.LanguageModelChatRequestMessage[], options: vscode.ProvideLanguageModelChatResponseOptions, progress: vscode.Progress<vscode.LanguageModelResponsePart>, token: vscode.CancellationToken): Promise<void> {
		const tools: ToolDefinition[] = (options.tools ?? []).map(t => ({ name: t.name, description: t.description, parameters: t.inputSchema ?? { type: 'object', properties: {} } }));
		const converted = toChatMessages(messages);
		const requestId = typeof options.modelOptions?.localcodeRequestId === 'string' ? options.modelOptions.localcodeRequestId : undefined;
		const helper = readHelperRoute(options.modelOptions?.localcodeHelper);
		const abort = new AbortController();
		const sub = token.onCancellationRequested(() => abort.abort());
		try {
			if (isAutoModelId(info.localModelId)) {
				await this.runAuto(autoModeOf(info.localModelId), converted, tools, progress, token, abort.signal, requestId, helper);
				return;
			}
			const model = this.service.findById(info.localModelId) ?? this.online.findById(info.localModelId) ?? this.shared.findById(info.localModelId);
			if (!model) {
				throw new Error(`The model "${info.name}" is no longer available. Is ${info.detail ?? 'its server'} still running?`);
			}
			await this.runExplicit(model, converted, tools, progress, token, abort.signal, requestId);
		} catch (e) {
			if (token.isCancellationRequested) {
				return;
			}
			this.log.error(`Request to ${info.name} failed: ${e instanceof Error ? e.message : String(e)}`);
			throw e;
		} finally {
			sub.dispose();
		}
	}

	/**
	 * Tries models from best to worst; moves on when one is rate limited or fails before answering.
	 * Models are tried by group: local and shared ones first, free online ones only when no local
	 * one can answer, and paid ones (the user's own API keys) last, each after the user confirms.
	 * Auto (Local) uses only local and shared models; Auto (Online) only online models and never
	 * falls back to local ones. Each mode chooses only from the user's Auto pools.
	 */
	private async runAuto(mode: AutoMode, messages: ChatMessage[], tools: ToolDefinition[], progress: vscode.Progress<vscode.LanguageModelResponsePart>, token: vscode.CancellationToken, signal: AbortSignal, requestId: string | undefined, helper?: HelperRoute): Promise<void> {
		const pools = readAutoPools();
		if (mode === 'online') {
			if (!filterPool(this.online.models, pools.onlinePool).length && !paidPool(this.online.models, pools.onlinePool).length) {
				throw new Error('Auto (Online) needs free online models. Turn them on with "LocalCode: Enable Free Online Models", or choose Auto or Auto (Local).');
			}
			if (!this.connectivity.online && !(await this.connectivity.check())) {
				throw new Error('Auto (Online) needs the internet, and you\'re offline. Choose Auto or Auto (Local) in the model picker to use local models.');
			}
			if (this.pipeline.overDataLimit()) {
				throw new Error('Today\'s data limit for online models is used up, so Auto (Online) can\'t answer. Choose Auto or Auto (Local), or raise localcode.lowBandwidth.dailyLimitMB.');
			}
		}
		const manySteps = tools.some(t => /editFile|createFile|run_in_terminal|generateImage/.test(t.name));
		const onlineAvailable = this.connectivity.online && !this.pipeline.overDataLimit();
		const local = this.localChatModels();
		const shared = this.shared.models;
		this.warnIfStale('local', [...shared, ...local], pools.localPool, mode !== 'online');
		this.warnIfStale('online', this.online.models, pools.onlinePool, mode !== 'local');
		const tiers = tiersFor(mode, { local, shared, online: this.online.models, ...pools, onlineAvailable, needsTools: tools.length > 0 });
		const policy = this.power.policy;
		const cooldownUntil = new Map([...this.online.cooldowns, ...this.shared.cooldowns()]);
		const offloadCompute = policy.lowPower && tiers.local.some(m => m.endpoint.shared);
		// Ranked within each group, so a bigger online model never jumps ahead of a local one.
		const rank = (models: readonly LocalModel[]) => rankModelsForTask(models, { needsTools: tools.length > 0, manySteps, maxLocalB: policy.maxLocalB, offloadCompute }, { cooldownUntil, load: this.shared.load() });
		// Helper agents never use paid models, and several of them spread over servers (see helperModelOrder).
		const free = helper ? helperModelOrder(rank(tiers.local), rank(tiers.free), helper) : [...rank(tiers.local), ...rank(tiers.free)];
		const candidates = helper ? free : [...free, ...rank(tiers.paid)];
		/** Models that failed in this request; never suggested instead of a paid one. */
		const failed = new Set<string>();
		let lastError: unknown;
		for (const model of candidates) {
			if (model.endpoint.online && (!this.connectivity.online || this.pipeline.overDataLimit())) {
				continue; // went offline or reached the data limit during this request
			}
			if (isPaidModel(model)) {
				const decision = await this.paid.confirm({ model, requestId, reason: 'auto', alternatives: free.filter(m => !failed.has(m.id)), noLocalModel: !local.length && !shared.length, token });
				if (token.isCancellationRequested) {
					return;
				}
				if (decision.kind === 'declined') {
					throw new PaidModelDeclinedError(decision.message);
				}
				if (decision.kind === 'free') {
					this.routes.fire({ model: decision.model, requestId });
					await this.runExplicit(decision.model, messages, tools, progress, token, signal, requestId);
					return;
				}
			}
			if (model.endpoint.online && !(await this.online.acquire(model, AUTO_MAX_WAIT_MS, token))) {
				continue;
			}
			if (token.isCancellationRequested) {
				return;
			}
			let answered = false;
			const tracked: vscode.Progress<vscode.LanguageModelResponsePart> = { report: part => { answered = true; progress.report(part); } };
			try {
				this.log.info(`Auto (${mode}): ${model.name} (${model.endpoint.label})`);
				this.routes.fire({ model, requestId });
				await this.runWithToolFallback(model, messages, tools, tracked, token, signal, requestId);
				return;
			} catch (e) {
				if (token.isCancellationRequested || answered || e instanceof vscode.CancellationError) {
					throw e;
				}
				failed.add(model.id);
				if (model.endpoint.shared) {
					this.shared.reportFailure(model, e);
				} else if (e instanceof RateLimitedError) {
					this.online.markRateLimited(model, e.retryAfterMs);
					failed.delete(model.id); // only busy: still a free option once its limit resets
				}
				if (model.endpoint.online && isNetworkError(e)) {
					this.connectivity.reportNetworkFailure();
				}
				this.log.warn(`Auto: ${model.name} failed (${e instanceof Error ? e.message.slice(0, 200) : e}); trying the next model`);
				lastError = e;
			}
		}
		throw lastError ?? new Error(this.noAutoModelMessage(mode, candidates.length > 0));
	}

	/**
	 * Free models that can do a request instead of a paid one: local and shared models first, then
	 * free online ones, best first. Ignores the Auto pools, so the user sees every free option.
	 */
	private freeAlternatives(tools: readonly ToolDefinition[]): LocalModel[] {
		const policy = this.power.policy;
		const onlineAvailable = this.connectivity.online && !this.pipeline.overDataLimit();
		const tiers = tiersFor('hybrid', { local: this.localChatModels(), shared: this.shared.models, online: this.online.models, localPool: [], onlinePool: [], onlineAvailable, needsTools: tools.length > 0 });
		const manySteps = tools.some(t => /editFile|createFile|run_in_terminal|generateImage/.test(t.name));
		const rank = (models: readonly LocalModel[]) => rankModelsForTask(models, { needsTools: tools.length > 0, manySteps, maxLocalB: policy.maxLocalB }, { cooldownUntil: new Map([...this.online.cooldowns, ...this.shared.cooldowns()]), load: this.shared.load() });
		return [...rank(tiers.local), ...rank(tiers.free)];
	}

	/** Last stale pool warned about, per pool, so the log is not flooded on every request. */
	private readonly staleWarned = new Map<'local' | 'online', string>();

	private warnIfStale(pool: 'local' | 'online', models: readonly LocalModel[], names: readonly string[], used: boolean): void {
		const key = names.join('\n');
		if (!used || !isStalePool(models, names)) {
			return;
		}
		if (this.staleWarned.get(pool) !== key) {
			this.staleWarned.set(pool, key);
			this.log.warn(`Auto: none of the chosen ${pool} models (${names.join(', ')}) is available; using all ${pool} models. Run "LocalCode: Choose Auto Models" to update the list.`);
		}
	}

	/** Why an Auto mode found no model to answer. */
	private noAutoModelMessage(mode: AutoMode, hadCandidates: boolean): string {
		if (mode === 'online') {
			if (!this.connectivity.online) {
				return 'Auto (Online) needs the internet, and you\'re offline. Choose Auto or Auto (Local) in the model picker to use local models.';
			}
			if (this.pipeline.overDataLimit()) {
				return 'Today\'s data limit for online models is used up, so Auto (Online) can\'t answer. Choose Auto or Auto (Local), or raise localcode.lowBandwidth.dailyLimitMB.';
			}
			return hadCandidates
				? 'Every free online model is busy (free limits). Try again in a moment, or choose Auto or Auto (Local).'
				: 'No free online model can handle this request. Choose Auto or Auto (Local), or change your Auto models with "LocalCode: Choose Auto Models".';
		}
		if (mode === 'local') {
			return 'No local or shared model is available. Start Ollama or LM Studio, or choose Auto (Online) or Auto.';
		}
		return this.pipeline.overDataLimit()
			? 'Today\'s data limit for online models is used up and no local or shared model is available. Start Ollama or LM Studio, or raise localcode.lowBandwidth.dailyLimitMB.'
			: 'No model is available right now. Start Ollama or LM Studio, or enable free online models.';
	}

	private async runExplicit(model: LocalModel, messages: ChatMessage[], tools: ToolDefinition[], progress: vscode.Progress<vscode.LanguageModelResponsePart>, token: vscode.CancellationToken, signal: AbortSignal, requestId: string | undefined): Promise<void> {
		if (isPaidModel(model)) {
			const decision = await this.paid.confirm({ model, requestId, reason: 'explicit', alternatives: this.freeAlternatives(tools), noLocalModel: !this.localChatModels().length && !this.shared.models.length, token });
			if (token.isCancellationRequested) {
				return;
			}
			if (decision.kind === 'declined') {
				throw new PaidModelDeclinedError(decision.message);
			}
			if (decision.kind === 'free') {
				this.log.info(`Using ${decision.model.name} (${decision.model.endpoint.label}) instead of the paid ${model.name}`);
				await this.runExplicit(decision.model, messages, tools, progress, token, signal, requestId);
				return;
			}
		}
		if (model.endpoint.online && !this.connectivity.online && !(await this.connectivity.check())) {
			throw new Error(`You're offline, so ${model.name} (${model.endpoint.label}) can't be reached. Choose Auto or a local model in the model picker.`);
		}
		for (let attempt = 0; ; attempt++) {
			if (model.endpoint.online && !(await this.online.acquire(model, EXPLICIT_MAX_WAIT_MS, token))) {
				const wait = formatWait(this.online.waitTime(model));
				throw new Error(model.endpoint.online.paid
					? `${model.endpoint.label} is rate limiting your key. Try again ${wait}, or choose Auto to use another model.`
					: `${model.name} is at its free limit. Try again ${wait}, or choose Auto to use another model.`);
			}
			try {
				await this.runWithToolFallback(model, messages, tools, progress, token, signal, requestId);
				return;
			} catch (e) {
				if (model.endpoint.shared && !(e instanceof DataLimitError) && !(e instanceof vscode.CancellationError) && !token.isCancellationRequested) {
					this.shared.reportFailure(model, e);
					if (isNetworkError(e)) {
						throw new Error(`${model.endpoint.shared.hostName} can't be reached. It may have stopped sharing or left the network; choose Auto or a local model.`);
					}
					if (e instanceof RateLimitedError) {
						throw new Error(`${model.endpoint.shared.hostName} is busy answering other computers. Try again ${formatWait(e.retryAfterMs)}, or choose Auto.`);
					}
				}
				if (e instanceof RateLimitedError && model.endpoint.online) {
					this.online.markRateLimited(model, e.retryAfterMs);
					if (attempt === 0 && e.retryAfterMs <= 20_000) {
						continue; // short wait: acquire() waits for the cooldown, then retry once
					}
					const wait = formatWait(e.retryAfterMs);
					throw new Error(model.endpoint.online.paid
						? `${model.endpoint.label} is rate limiting your key. Try again ${wait}, or choose Auto to use another model.`
						: `${model.endpoint.label} is busy (free limit). Try again ${wait}, or choose Auto to use another model.`);
				}
				if (model.endpoint.online && isNetworkError(e)) {
					this.connectivity.reportNetworkFailure();
					throw new Error(`${model.endpoint.label} can't be reached. You may be offline; choose Auto to use a local model.`);
				}
				throw e;
			}
		}
	}

	private async runWithToolFallback(model: LocalModel, messages: ChatMessage[], tools: ToolDefinition[], progress: vscode.Progress<vscode.LanguageModelResponsePart>, token: vscode.CancellationToken, signal: AbortSignal, requestId: string | undefined): Promise<void> {
		const useNative = tools.length > 0 && !this.noNativeTools.has(model.id) && model.toolCalling !== false;
		try {
			await this.runWithSmallerContextOnFailure(model, messages, tools, useNative, progress, token, signal, requestId);
		} catch (e) {
			if (e instanceof ToolsUnsupportedError) {
				this.log.info(`${model.name} has no native tool support; using text tool calls`);
				this.noNativeTools.add(model.id);
				await this.runWithSmallerContextOnFailure(model, messages, tools, false, progress, token, signal, requestId);
			} else {
				throw e;
			}
		}
	}

	/**
	 * When a local model's process stops or runs out of memory before answering (common on computers
	 * with little memory), retries once with half the context window and keeps that for the model.
	 */
	private async runWithSmallerContextOnFailure(model: LocalModel, messages: ChatMessage[], tools: ToolDefinition[], native: boolean, progress: vscode.Progress<vscode.LanguageModelResponsePart>, token: vscode.CancellationToken, signal: AbortSignal, requestId: string | undefined): Promise<void> {
		try {
			await this.run(model, messages, tools, native, progress, token, signal, requestId);
		} catch (e) {
			const context = this.localContextFor(model);
			const local = !model.endpoint.online && !model.endpoint.shared;
			if (!(e instanceof ModelProcessError) || !local || context <= MIN_RETRY_CONTEXT || token.isCancellationRequested) {
				throw e;
			}
			const smaller = Math.max(MIN_RETRY_CONTEXT, Math.floor(context / 2));
			this.reducedContext.set(model.id, smaller);
			this.log.warn(`${model.name}: the model process stopped with a ${context}-token context (${e.message}); retrying with ${smaller}`);
			await this.run(model, messages, tools, native, progress, token, signal, requestId);
		}
	}

	private async run(model: LocalModel, messages: ChatMessage[], tools: ToolDefinition[], native: boolean, progress: vscode.Progress<vscode.LanguageModelResponsePart>, token: vscode.CancellationToken, signal: AbortSignal, requestId: string | undefined): Promise<void> {
		// Secret guard, low-bandwidth trimming and the data limit; may throw.
		let msgs = await this.pipeline.prepare(model, messages, token);
		if (tools.length && !native) {
			msgs = withSystemSuffix(flattenToolMessages(msgs), textToolInstructions(tools));
		}
		this.log.trace(`request ${model.name}: ${tools.length} tools (${native ? 'native' : 'text'} calls): ${tools.map(t => t.name).join(', ')}`);
		const stream = new ToolAwareTextStream(tools);
		const seen = new Set<string>();
		let streamedText = '';
		const report = (call: ToolCall) => {
			const key = `${call.name}:${call.arguments}`;
			if (!seen.has(key)) {
				seen.add(key);
				progress.report(new vscode.LanguageModelToolCallPart(call.id, call.name, parseArgs(call.arguments)));
			}
		};

		let usage: ChatUsage | undefined;
		let replyChars = 0;
		let recorded = false;
		const started = Date.now();
		// A new user message (not tool results from an agent step) counts as one AI request.
		const newTurn = messages[messages.length - 1]?.role === 'user';
		const local = !model.endpoint.online && !model.endpoint.shared;
		if (model.endpoint.shared) {
			this.shared.requestStarted(model);
		}
		try {
			for await (const chunk of this.service.providerFor(model).chat({
				model,
				messages: msgs,
				tools: native ? tools : undefined,
				contextLength: local ? this.localContextFor(model) : contextSetting(),
				keepAlive: local ? this.power.policy.keepAlive : undefined,
				signal,
			})) {
				if (chunk.type === 'text') {
					replyChars += chunk.text.length;
					const out = stream.push(chunk.text);
					streamedText += out ?? '';
					if (out) {
						progress.report(new vscode.LanguageModelTextPart(out));
					}
				} else if (chunk.type === 'toolCall') {
					replyChars += chunk.call.arguments.length;
					report(chunk.call);
				} else if (chunk.type === 'done') {
					usage = chunk.usage;
				}
			}
			this.pipeline.record(model, msgs, replyChars, usage, this.online.enabled && !this.connectivity.online, newTurn);
			recorded = true;
			this.routes.fireAnswer({ model, requestId, promptTokens: usage?.promptTokens, completionTokens: usage?.completionTokens, bytesSent: usage?.bytesSent, bytesReceived: usage?.bytesReceived, durationMs: Date.now() - started });
		} finally {
			if (model.endpoint.shared) {
				this.shared.requestEnded(model);
			}
			if (!recorded && model.endpoint.online) {
				// Failed or cancelled: the request was (probably) sent; count it for the data limit.
				this.pipeline.recordOnlineTraffic(Buffer.byteLength(JSON.stringify(msgs)), replyChars);
			}
		}

		const { text, calls } = stream.finish();
		const shown = streamedText + (text ?? '');
		if (!calls.length && !seen.size && /"(name|tool)"\s*:/.test(shown)) {
			this.log.trace(`reply looks like an unparsed tool call: ${JSON.stringify(shown.slice(0, 800))}`);
		}
		if (text) {
			progress.report(new vscode.LanguageModelTextPart(text));
		}
		calls.forEach(report);
	}

	/** Context window for local models: the setting, capped by the power policy while saving power. */
	private contextSize(): number {
		return Math.min(contextSetting(), this.power.policy.contextLength ?? Infinity);
	}

	/** {@link contextSize}, or less for a model that failed with it this session. */
	private localContextFor(model: LocalModel): number {
		return Math.min(this.contextSize(), this.reducedContext.get(model.id) ?? Infinity);
	}

	async provideTokenCount(_model: LocalModelInfo, text: string | vscode.LanguageModelChatRequestMessage, _token: vscode.CancellationToken): Promise<number> {
		const s = typeof text === 'string' ? text : text.content.map(p => p instanceof vscode.LanguageModelTextPart ? p.value : JSON.stringify(p)).join('');
		return Math.ceil(s.length / 3.5);
	}
}

function contextSetting(): number {
	return vscode.workspace.getConfiguration('localcode').get<number>('contextLength', 16384);
}

function parseArgs(s: string): object {
	try {
		const v = JSON.parse(s);
		return v && typeof v === 'object' ? v : {};
	} catch {
		return {};
	}
}

/** For models without native tools: express prior tool calls/results as plain text turns. */
export function flattenToolMessages(messages: ChatMessage[]): ChatMessage[] {
	return messages.map(m => {
		if (m.role === 'tool') {
			return { role: 'user', content: `Result of tool ${m.name ?? ''}:\n${m.content}` };
		}
		if (m.toolCalls?.length) {
			const calls = m.toolCalls.map(c => '```json\n' + JSON.stringify({ name: c.name, arguments: parseArgs(c.arguments) }) + '\n```').join('\n');
			return { role: m.role, content: [m.content, calls].filter(Boolean).join('\n') };
		}
		return m;
	});
}

function withSystemSuffix(messages: ChatMessage[], suffix: string): ChatMessage[] {
	const i = messages.findIndex(m => m.role === 'system');
	if (i >= 0) {
		const copy = [...messages];
		copy[i] = { ...copy[i], content: `${copy[i].content}\n\n${suffix}` };
		return copy;
	}
	return [{ role: 'system', content: suffix }, ...messages];
}

/** Converts the editor's message parts into the provider-neutral format. */
export function toChatMessages(messages: readonly vscode.LanguageModelChatRequestMessage[]): ChatMessage[] {
	const out: ChatMessage[] = [];
	const callNames = new Map<string, string>();

	for (const m of messages) {
		const role = m.role === vscode.LanguageModelChatMessageRole.Assistant ? 'assistant'
			: m.role === vscode.LanguageModelChatMessageRole.User ? 'user'
				: 'system';
		let text = '';
		const toolCalls: ToolCall[] = [];
		const toolResults: ChatMessage[] = [];
		const images: ChatImage[] = [];

		for (const part of m.content) {
			if (part instanceof vscode.LanguageModelTextPart) {
				text += part.value;
			} else if (part instanceof vscode.LanguageModelToolCallPart) {
				callNames.set(part.callId, part.name);
				toolCalls.push({ id: part.callId, name: part.name, arguments: JSON.stringify(part.input ?? {}) });
			} else if (part instanceof vscode.LanguageModelDataPart && part.mimeType.startsWith('image/')) {
				images.push({ mimeType: part.mimeType, data: Buffer.from(part.data).toString('base64') });
			} else if (part instanceof vscode.LanguageModelToolResultPart) {
				const content = part.content.map(c => c instanceof vscode.LanguageModelTextPart ? c.value : c instanceof vscode.LanguageModelDataPart ? (c.mimeType.startsWith('image/') ? '[image]' : new TextDecoder().decode(c.data)) : (typeof c === 'string' ? c : JSON.stringify(c))).join('\n');
				toolResults.push({ role: 'tool', content, toolCallId: part.callId, name: callNames.get(part.callId) });
			}
		}

		out.push(...toolResults);
		if (text || toolCalls.length || images.length) {
			out.push({ role, content: text, toolCalls: toolCalls.length ? toolCalls : undefined, ...(images.length ? { images } : {}) });
		}
	}
	return out;
}
