/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { LocalModel } from './models/localModels';
import { ModelRegistry } from './models/modelDiscovery';
import { ONLINE_PROVIDERS, OnlineCatalogEntry, OnlineProviderSpec, authHeaders, effectiveProvider, onlineEndpoint, toOnlineModels } from './models/online';

/** Catalogs change rarely: refresh each provider's list at most once a day. */
const CATALOG_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** Let the editor finish starting before touching the network. */
const STARTUP_DELAY_MS = 15_000;
const CATALOG_TIMEOUT_MS = 15_000;

interface CachedCatalog {
	readonly fetchedAt: number;
	readonly etag?: string;
	readonly entries: OnlineCatalogEntry[];
}

/**
 * Free online models, used only when the user turns on `localcode.online.enabled`. Nothing is
 * sent anywhere while it is off. Catalogs are cached in global state and refreshed in the
 * background at most daily (with ETags, so an unchanged list costs a few hundred bytes); keyed
 * providers are only contacted once their free key has been added.
 *
 * Paid providers (the user's own Anthropic or OpenAI key) are separate from that switch: their
 * models are listed whenever a key is saved, whether or not the free online models are on.
 */
export class OnlineModelService implements vscode.Disposable {
	private readonly disposables: vscode.Disposable[] = [];
	private readonly _onDidChangeModels = new vscode.EventEmitter<void>();
	readonly onDidChangeModels = this._onDidChangeModels.event;

	private _models: LocalModel[] = [];
	private readonly lastRequest = new Map<string, number>();
	private readonly cooldown = new Map<string, number>();
	private refreshing: Promise<void> | undefined;
	private startupTimer: ReturnType<typeof setTimeout> | undefined;
	/** Lists models for providers that have no JSON catalog (Anthropic, through its provider). */
	private readonly registry = new ModelRegistry(fetch);

	constructor(private readonly context: vscode.ExtensionContext, private readonly log: vscode.LogOutputChannel) {
		this.disposables.push(vscode.workspace.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration('localcode.online')) {
				this.refresh(false);
			}
		}));
		this.disposables.push(context.secrets.onDidChange(e => e.key.startsWith('localcode.online.key.') && this.refresh(true)));
		// Show cached models right away, then refresh stale catalogs once startup has settled.
		this.refresh(false, true);
		this.startupTimer = setTimeout(() => this.refresh(false), STARTUP_DELAY_MS);
	}

	/** The free online models switch; paid providers do not depend on it. */
	get enabled(): boolean {
		return vscode.workspace.getConfiguration('localcode').get<boolean>('online.enabled', false);
	}

	/** Free online models while they are on, plus the models of paid providers that have a key. */
	get models(): readonly LocalModel[] {
		return this.enabled ? this._models : this._models.filter(m => m.endpoint.online?.paid);
	}

	get cooldowns(): ReadonlyMap<string, number> {
		return this.cooldown;
	}

	findById(id: string): LocalModel | undefined {
		return this.models.find(m => m.id === id);
	}

	/** The providers that are not turned off in `localcode.online.disabledProviders`. */
	providers(): readonly OnlineProviderSpec[] {
		return ONLINE_PROVIDERS.filter(p => this.isProviderEnabled(p.id));
	}

	isProviderEnabled(providerId: string): boolean {
		return !this.disabledProviders().includes(providerId);
	}

	/** Turns one provider on or off; the configuration listener then reloads the models. */
	async setProviderEnabled(providerId: string, enabled: boolean): Promise<void> {
		const disabled = this.disabledProviders().filter(id => id !== providerId);
		if (!enabled) {
			disabled.push(providerId);
		}
		await vscode.workspace.getConfiguration('localcode').update('online.disabledProviders', disabled, vscode.ConfigurationTarget.Global);
	}

	private disabledProviders(): string[] {
		return vscode.workspace.getConfiguration('localcode').get<string[]>('online.disabledProviders', []);
	}

	getKey(providerId: string): Thenable<string | undefined> {
		return this.context.secrets.get(`localcode.online.key.${providerId}`);
	}

	async setKey(providerId: string, key: string | undefined): Promise<void> {
		if (key) {
			await this.context.secrets.store(`localcode.online.key.${providerId}`, key);
		} else {
			await this.context.secrets.delete(`localcode.online.key.${providerId}`);
		}
	}

	/**
	 * Reloads the model list. Uses cached catalogs younger than a day unless `force`; with
	 * `cacheOnly` it never touches the network.
	 */
	refresh(force: boolean, cacheOnly = false): Promise<void> {
		if (!this.refreshing) {
			this.refreshing = this.doRefresh(force, cacheOnly).finally(() => this.refreshing = undefined);
		}
		return this.refreshing;
	}

	private async doRefresh(force: boolean, cacheOnly: boolean): Promise<void> {
		const models: LocalModel[] = [];
		const enabled = this.enabled;
		for (const spec of this.providers()) {
			if (!enabled && !spec.paid) {
				continue; // free online models are off: nothing is sent
			}
			const key = await this.getKey(spec.id);
			if (!spec.keyless && !key) {
				continue; // keyed provider without a key: never contacted
			}
			const entries = await this.catalog(spec, key, force, cacheOnly);
			models.push(...toOnlineModels(onlineEndpoint(spec, key), entries));
		}
		const before = this._models.map(m => m.id).join('|');
		this._models = models;
		if (models.map(m => m.id).join('|') !== before) {
			this.log.info(`Online models: ${models.length} (${[...new Set(models.map(m => m.endpoint.label))].join(', ') || 'none'})`);
			this._onDidChangeModels.fire();
		}
	}

	private async catalog(spec: OnlineProviderSpec, key: string | undefined, force: boolean, cacheOnly: boolean): Promise<OnlineCatalogEntry[]> {
		const effective = effectiveProvider(spec, !!key);
		// Keyed and keyless catalogs differ; bump the version when the cached format changes.
		const cacheKey = `localcode.online.catalog.v2.${spec.id}${key && spec.withKey ? '.keyed' : ''}`;
		const cached = this.context.globalState.get<CachedCatalog>(cacheKey);
		const fresh = cached && Date.now() - cached.fetchedAt < CATALOG_MAX_AGE_MS;
		if (cacheOnly || (fresh && !force)) {
			return cached?.entries ?? [];
		}
		if (effective.kind === 'anthropic') {
			return this.providerCatalog(spec, key, cacheKey, cached);
		}
		try {
			const headers: Record<string, string> = { 'Accept': 'application/json', ...(key ? authHeaders(spec, key) : {}) };
			if (cached?.etag) {
				headers['If-None-Match'] = cached.etag;
			}
			const res = await fetch(effective.catalogUrl, { headers, signal: AbortSignal.timeout(CATALOG_TIMEOUT_MS) });
			if (res.status === 304 && cached) {
				await this.context.globalState.update(cacheKey, { ...cached, fetchedAt: Date.now() });
				return cached.entries;
			}
			if (!res.ok) {
				this.log.warn(`${spec.label}: model list unavailable (${res.status})`);
				return cached?.entries ?? [];
			}
			const entries = effective.parseCatalog(await res.json());
			await this.context.globalState.update(cacheKey, { fetchedAt: Date.now(), etag: res.headers.get('etag') ?? undefined, entries } satisfies CachedCatalog);
			this.log.info(`${spec.label}: ${entries.length} ${spec.paid ? '' : 'free '}model${entries.length === 1 ? '' : 's'}`);
			return entries;
		} catch (e) {
			this.log.warn(`${spec.label}: could not refresh the model list (${e instanceof Error ? e.message : e})`);
			return cached?.entries ?? [];
		}
	}

	/** Models from the provider's own `listModels` (Anthropic), cached like the JSON catalogs. */
	private async providerCatalog(spec: OnlineProviderSpec, key: string | undefined, cacheKey: string, cached: CachedCatalog | undefined): Promise<OnlineCatalogEntry[]> {
		let models: readonly LocalModel[] = [];
		try {
			models = (await this.registry.discover([onlineEndpoint(spec, key)], AbortSignal.timeout(CATALOG_TIMEOUT_MS))).models;
		} catch (e) {
			this.log.warn(`${spec.label}: could not refresh the model list (${e instanceof Error ? e.message : e})`);
		}
		if (!models.length) {
			this.log.warn(`${spec.label}: model list unavailable`);
			return cached?.entries ?? [];
		}
		const entries: OnlineCatalogEntry[] = models.map(m => ({ name: m.name, contextLength: m.contextLength, ...(m.maxOutputTokens ? { maxOutputTokens: m.maxOutputTokens } : {}), toolCalling: m.toolCalling }));
		await this.context.globalState.update(cacheKey, { fetchedAt: Date.now(), entries } satisfies CachedCatalog);
		this.log.info(`${spec.label}: ${entries.length} model${entries.length === 1 ? '' : 's'}`);
		return entries;
	}

	/** Checks a key against the provider before it is saved. */
	async checkKey(spec: OnlineProviderSpec, key: string): Promise<'ok' | 'rejected' | 'unknown'> {
		if (!spec.keyCheckUrl) {
			return 'unknown';
		}
		try {
			const res = await fetch(spec.keyCheckUrl, { headers: authHeaders(spec, key), signal: AbortSignal.timeout(CATALOG_TIMEOUT_MS) });
			return res.ok ? 'ok' : res.status === 401 || res.status === 403 ? 'rejected' : 'unknown';
		} catch {
			return 'unknown';
		}
	}

	/** Milliseconds until a request to this model respects its free limit (0 = now). */
	waitTime(model: LocalModel, now = Date.now()): number {
		const online = model.endpoint.online;
		if (!online) {
			return 0;
		}
		const nextAllowed = Math.max((this.lastRequest.get(model.id) ?? 0) + online.minIntervalMs, this.cooldown.get(model.id) ?? 0);
		return Math.max(0, nextAllowed - now);
	}

	/** Waits for the model's free limit (up to `maxWaitMs`), then records the request. Returns false if the wait would be longer. */
	async acquire(model: LocalModel, maxWaitMs: number, token?: vscode.CancellationToken): Promise<boolean> {
		const wait = this.waitTime(model);
		if (wait > maxWaitMs) {
			return false;
		}
		if (wait > 0) {
			await new Promise<void>(resolve => {
				const sub = token?.onCancellationRequested(() => { clearTimeout(timer); sub?.dispose(); resolve(); });
				const timer = setTimeout(() => { sub?.dispose(); resolve(); }, wait);
			});
		}
		this.lastRequest.set(model.id, Date.now());
		return true;
	}

	/** Remembers that a model is rate limited so routing skips it until the limit resets. */
	markRateLimited(model: LocalModel, retryAfterMs: number): void {
		this.cooldown.set(model.id, Date.now() + retryAfterMs);
	}

	dispose(): void {
		if (this.startupTimer) {
			clearTimeout(this.startupTimer);
		}
		this._onDidChangeModels.dispose();
		this.disposables.forEach(d => d.dispose());
	}
}
