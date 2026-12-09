/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dgram from 'dgram';
import * as vscode from 'vscode';
import { LocalModel, RateLimitedError, isNetworkError } from './models/localModels';
import { BEACON_PORT, DEFAULT_SHARE_PORT, ensureMachineId, isPrivateAddress, normalizeJoinCode, isValidJoinCode, parseBeacon, parseHostAddress, parseSharedModelList, sharedEndpoint } from './models/sharing';
import { timeoutSignal } from './models/streaming';
import { IJoinResult, IJoinTarget, joinFailureResult, joinResultMessage } from './models/onboarding';

/** A LocalCode computer on the local network that shares its models. */
export interface SharedHost {
	readonly id: string;
	readonly name: string;
	readonly address: string;
	readonly port: number;
	/** Number of models it shares. */
	readonly models: number;
	/** Requests it is answering now, and how many it answers at once. */
	readonly busy: number;
	readonly max: number;
}

/** A computer the user joined, as kept in globalState (the join code is in secrets). */
interface JoinedHost {
	readonly id: string;
	readonly name: string;
	readonly address: string;
	readonly port: number;
}

type FetchResult =
	| { readonly kind: 'ok'; readonly models: LocalModel[]; readonly host?: { id: string; name: string } }
	| { readonly kind: 'wrongCode' }
	| { readonly kind: 'unreachable'; readonly message: string }
	| { readonly kind: 'error'; readonly status: number };

const HOSTS_KEY = 'localcode.shared.hosts';
const tokenKey = (hostId: string) => `localcode.share.token.${hostId}`;
const HOST_EXPIRY_MS = 10_000;
const REFRESH_MS = 30_000;
const DOWN_MS = 30_000;
const BUSY_MS = 10_000;
const DEFAULT_MAX = 2;

/**
 * Finds computers that share their models (UDP beacons), lets the user join them with a join code,
 * and lists the joined computers' models for the model picker and Auto.
 */
export class SharedModelService implements vscode.Disposable {
	private readonly emitter = new vscode.EventEmitter<void>();
	readonly onDidChangeModels = this.emitter.event;

	private readonly disposables: vscode.Disposable[] = [];
	/** Joined computers seen at a different address (warned once). */
	private readonly movedNoticed = new Set<string>();
	private readonly machineId: string;
	private socket: dgram.Socket | undefined;
	private readonly nearby = new Map<string, { host: SharedHost; seen: number }>();
	private joined: JoinedHost[];
	private readonly tokens = new Map<string, string>();
	private readonly hostModels = new Map<string, LocalModel[]>();
	private readonly downUntil = new Map<string, number>();
	private readonly busyUntil = new Map<string, number>();
	private readonly inFlight = new Map<string, number>();
	private readonly lastRefresh = new Map<string, number>();
	private readonly wrongCodeNotified = new Set<string>();
	private readonly timers = new Set<ReturnType<typeof setTimeout>>();
	private readonly refreshTimer: ReturnType<typeof setInterval>;
	private readonly expiryTimer: ReturnType<typeof setInterval>;
	private refreshing: Promise<void> | undefined;

	constructor(
		private readonly context: vscode.ExtensionContext,
		private readonly log: vscode.LogOutputChannel,
	) {
		this.machineId = ensureMachineId(context.globalState);
		this.joined = sanitizeJoined(context.globalState.get<JoinedHost[]>(HOSTS_KEY, []));
		this.updateDiscovery();
		this.disposables.push(
			vscode.workspace.onDidChangeConfiguration(e => e.affectsConfiguration('localcode.shared.discover') && this.updateDiscovery()),
			vscode.window.onDidChangeWindowState(s => s.focused && this.refresh(5000)),
		);
		this.refreshTimer = setInterval(() => this.refresh(), REFRESH_MS);
		this.expiryTimer = setInterval(() => this.expireNearby(), 2000);
		void this.loadTokens().then(() => this.refresh());
	}

	/** Models of joined computers that are reachable now. */
	get models(): readonly LocalModel[] {
		const now = Date.now();
		return this.joined
			.filter(h => (this.downUntil.get(h.id) ?? 0) <= now)
			.flatMap(h => this.hostModels.get(h.id) ?? []);
	}

	/** Computers seen on the network recently, joined or not. */
	get nearbyHosts(): readonly SharedHost[] {
		return [...this.nearby.values()].map(n => n.host);
	}

	/** Names of the joined computers. */
	get joinedHosts(): readonly { readonly id: string; readonly name: string }[] {
		return this.joined.map(h => ({ id: h.id, name: h.name }));
	}

	findById(id: string): LocalModel | undefined {
		return this.models.find(m => m.id === id);
	}

	/** How busy each model's computer is, 0 to 1. */
	load(): ReadonlyMap<string, number> {
		const load = new Map<string, number>();
		for (const host of this.joined) {
			const beacon = this.nearby.get(host.id)?.host;
			const max = beacon?.max ?? DEFAULT_MAX;
			const value = Math.min(1, Math.max(beacon ? beacon.busy / beacon.max : 0, (this.inFlight.get(host.id) ?? 0) / max));
			for (const m of this.hostModels.get(host.id) ?? []) {
				load.set(m.id, value);
			}
		}
		return load;
	}

	/** Models whose computer failed recently, with the time until which to skip them. */
	cooldowns(): ReadonlyMap<string, number> {
		const now = Date.now();
		const out = new Map<string, number>();
		for (const host of this.joined) {
			const until = Math.max(this.downUntil.get(host.id) ?? 0, this.busyUntil.get(host.id) ?? 0);
			if (until > now) {
				for (const m of this.hostModels.get(host.id) ?? []) {
					out.set(m.id, until);
				}
			}
		}
		return out;
	}

	/** A request to `model` failed before answering (network error or busy). */
	reportFailure(model: LocalModel, error: unknown): void {
		const hostId = model.endpoint.shared?.hostId;
		if (!hostId) {
			return;
		}
		if (error instanceof RateLimitedError) {
			this.busyUntil.set(hostId, Date.now() + BUSY_MS);
			this.log.info(`Shared: ${model.endpoint.shared?.hostName} is busy; skipping it for ${BUSY_MS / 1000} s`);
		} else if (isNetworkError(error)) {
			this.downUntil.set(hostId, Date.now() + DOWN_MS);
			this.log.warn(`Shared: ${model.endpoint.shared?.hostName} can't be reached; hiding its models for ${DOWN_MS / 1000} s`);
			this.emitter.fire();
			this.later(DOWN_MS, () => {
				this.lastRefresh.delete(hostId);
				void this.refresh();
			});
		}
	}

	/** A request to `model` starts / ends; used to spread load. */
	requestStarted(model: LocalModel): void {
		const hostId = model.endpoint.shared?.hostId;
		if (hostId) {
			this.inFlight.set(hostId, (this.inFlight.get(hostId) ?? 0) + 1);
		}
	}

	requestEnded(model: LocalModel): void {
		const hostId = model.endpoint.shared?.hostId;
		if (hostId) {
			this.inFlight.set(hostId, Math.max(0, (this.inFlight.get(hostId) ?? 0) - 1));
		}
	}

	/** Join Shared Computer: pick a discovered computer or enter an address, then the join code. */
	async join(): Promise<void> {
		const defaultPort = vscode.workspace.getConfiguration('localcode').get<number>('share.port', DEFAULT_SHARE_PORT);
		type Item = vscode.QuickPickItem & { host?: SharedHost };
		const manual: Item = { label: '$(edit) Enter address manually…', detail: 'Use the IP address shown on the sharing computer, e.g. 192.168.1.20' };
		const items: Item[] = [
			...this.nearbyHosts.map(h => ({
				label: `$(vm) ${h.name}`,
				description: `${h.models} model${h.models === 1 ? '' : 's'} · busy ${h.busy} of ${h.max}${this.joined.some(j => j.id === h.id) ? ' · joined' : ''}`,
				detail: h.address,
				host: h,
			})),
			manual,
		];
		const discover = vscode.workspace.getConfiguration('localcode').get<boolean>('shared.discover', true);
		const picked = items.length === 1 ? manual : await vscode.window.showQuickPick(items, {
			title: 'Join Shared Computer',
			placeHolder: 'Choose a computer that shares its models',
		});
		if (!picked) {
			return;
		}
		let target: IJoinTarget;
		let targetName: string;
		if (picked.host) {
			target = { hostId: picked.host.id, address: picked.host.address, port: picked.host.port };
			targetName = picked.host.name;
		} else {
			const input = await vscode.window.showInputBox({
				title: 'Join Shared Computer',
				prompt: discover ? 'Address of the computer that shares its models (no computers were found automatically, or yours is not listed)' : 'Address of the computer that shares its models',
				placeHolder: `192.168.1.20 or 192.168.1.20:${defaultPort}`,
				ignoreFocusOut: true,
				validateInput: value => parseHostAddress(value, defaultPort) ? undefined : 'Enter an address like 192.168.1.20 or 192.168.1.20:47610',
			});
			const parsed = input ? parseHostAddress(input, defaultPort) : undefined;
			if (!input || !parsed) {
				return;
			}
			target = { address: input };
			targetName = parsed.address;
		}

		const code = await vscode.window.showInputBox({
			title: `Join ${targetName}`,
			prompt: `Join code shown on ${targetName}`,
			placeHolder: 'K7P-4QD',
			ignoreFocusOut: true,
			validateInput: value => isValidJoinCode(value) ? undefined : 'A join code has 6 letters and digits, like K7P-4QD',
		});
		if (!code) {
			return;
		}
		const result = await vscode.window.withProgress(
			{ location: vscode.ProgressLocation.Notification, title: `Connecting to ${targetName}…` },
			() => this.joinTarget(target, code));
		const message = joinResultMessage(result, targetName);
		if (result.kind === 'ok') {
			vscode.window.showInformationMessage(message);
		} else if (result.kind === 'self') {
			vscode.window.showWarningMessage(message);
		} else {
			vscode.window.showErrorMessage(message);
		}
	}

	/**
	 * Joins a shared computer without any UI: checks the join code, refuses this computer, saves
	 * the code in secrets and loads the computer's models.
	 */
	async joinTarget(joinTarget: IJoinTarget, code: string): Promise<IJoinResult> {
		const defaultPort = vscode.workspace.getConfiguration('localcode').get<number>('share.port', DEFAULT_SHARE_PORT);
		let target: { id?: string; name: string; address: string; port: number };
		if ('hostId' in joinTarget) {
			// Beacons are not authenticated: send the code only to the address and port the user saw
			// and chose, and only while the computer is still seen there.
			const seen = this.nearby.get(joinTarget.hostId)?.host;
			if (!seen || seen.address !== joinTarget.address || seen.port !== joinTarget.port) {
				this.log.warn(`Shared: not joining ${seen?.name ?? joinTarget.hostId}: it is no longer seen at ${joinTarget.address}:${joinTarget.port}`);
				return { kind: 'moved' };
			}
			target = { id: seen.id, name: seen.name, address: joinTarget.address, port: joinTarget.port };
		} else {
			const parsed = parseHostAddress(joinTarget.address, defaultPort);
			if (!parsed) {
				return { kind: 'invalidAddress' };
			}
			target = { name: parsed.address, ...parsed };
		}
		if (!isValidJoinCode(code)) {
			return { kind: 'invalidCode' };
		}
		const token = normalizeJoinCode(code);
		// Checks the code; the models are fetched again below once the computer's id is known.
		const result = await this.fetchModels({ id: target.id ?? 'pending', name: target.name, address: target.address, port: target.port }, token);
		if (result.kind !== 'ok') {
			if (result.kind === 'unreachable') {
				this.log.warn(`Shared: can't reach ${target.address}:${target.port}: ${result.message}`);
			}
			return joinFailureResult(result, target);
		}

		const id = result.host?.id ?? target.id ?? `manual-${target.address.replace(/[^A-Za-z0-9]/g, '-')}`;
		if (id === this.machineId) {
			return { kind: 'self' };
		}
		const host: JoinedHost = { id, name: result.host?.name ?? target.name, address: target.address, port: target.port };
		await this.context.secrets.store(tokenKey(id), token);
		this.tokens.set(id, token);
		this.joined = [...this.joined.filter(h => h.id !== id), host];
		await this.saveJoined();
		this.downUntil.delete(id);
		this.busyUntil.delete(id);
		this.wrongCodeNotified.delete(id);
		const refreshed = await this.fetchModels(host, token);
		this.hostModels.set(id, refreshed.kind === 'ok' ? refreshed.models : []);
		this.lastRefresh.set(id, Date.now());
		this.emitter.fire();
		const count = this.hostModels.get(id)?.length ?? 0;
		this.log.info(`Shared: joined ${host.name} (${host.address}:${host.port}), ${count} models`);
		return { kind: 'ok', hostName: host.name, modelCount: count };
	}

	/** Leave Shared Computer: pick a joined computer to forget. */
	async leave(): Promise<void> {
		if (!this.joined.length) {
			vscode.window.showInformationMessage('You haven\'t joined any shared computers.');
			return;
		}
		const picked = await vscode.window.showQuickPick(
			this.joined.map(h => ({ label: h.name, description: `${h.address}:${h.port}`, host: h })),
			{ title: 'Leave Shared Computer', placeHolder: 'Choose a computer to stop using' });
		if (!picked) {
			return;
		}
		const id = picked.host.id;
		this.joined = this.joined.filter(h => h.id !== id);
		await this.saveJoined();
		await this.context.secrets.delete(tokenKey(id));
		for (const map of [this.tokens, this.hostModels, this.downUntil, this.busyUntil, this.inFlight, this.lastRefresh]) {
			map.delete(id);
		}
		this.emitter.fire();
		vscode.window.showInformationMessage(`Left ${picked.host.name}. Its models are no longer used.`);
	}

	// -----------------------------------------------------------------------------------------
	// Discovery

	private updateDiscovery(): void {
		const enabled = vscode.workspace.getConfiguration('localcode').get<boolean>('shared.discover', true);
		if (enabled && !this.socket) {
			const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
			socket.on('message', (message, rinfo) => this.onBeacon(message, rinfo));
			socket.on('error', e => {
				this.log.warn(`Shared: can't listen for shared computers on UDP port ${BEACON_PORT}: ${e.message}. You can still join by entering an address.`);
				this.closeSocket();
			});
			socket.bind(BEACON_PORT);
			this.socket = socket;
		} else if (!enabled && this.socket) {
			this.closeSocket();
			if (this.nearby.size) {
				this.nearby.clear();
				this.emitter.fire();
			}
		}
	}

	private closeSocket(): void {
		try {
			this.socket?.close();
		} catch {
			// already closed
		}
		this.socket = undefined;
	}

	private onBeacon(message: Buffer, rinfo: dgram.RemoteInfo): void {
		const beacon = parseBeacon(message);
		if (!beacon || beacon.id === this.machineId || !isPrivateAddress(rinfo.address)) {
			return;
		}
		const host: SharedHost = { ...beacon, address: rinfo.address };
		const previous = this.nearby.get(beacon.id)?.host;
		this.nearby.set(beacon.id, { host, seen: Date.now() });

		const joined = this.joined.find(h => h.id === beacon.id);
		if (joined && (joined.address !== host.address || joined.port !== host.port)) {
			// Beacons are not authenticated, so never send the join code to a new address because a
			// beacon says so: anyone on the network could send one. The user reconnects with Join
			// Shared Computer (entering the code again), which replaces the saved address.
			if (!this.movedNoticed.has(beacon.id)) {
				this.movedNoticed.add(beacon.id);
				this.log.warn(`Shared: a computer announcing itself as ${host.name} is at ${host.address}:${host.port}, not ${joined.address}:${joined.port}. If it moved, run Join Shared Computer to reconnect.`);
			}
		} else if (joined && !(this.hostModels.get(joined.id)?.length) && (this.downUntil.get(joined.id) ?? 0) <= Date.now()) {
			// A joined computer that wasn't reachable is back.
			void this.refresh(10_000);
		}
		if (!previous || previous.models !== host.models || previous.name !== host.name || previous.busy !== host.busy || previous.max !== host.max) {
			this.emitter.fire();
		}
	}

	private expireNearby(): void {
		const cutoff = Date.now() - HOST_EXPIRY_MS;
		let changed = false;
		for (const [id, entry] of this.nearby) {
			if (entry.seen < cutoff) {
				this.nearby.delete(id);
				changed = true;
			}
		}
		if (changed) {
			this.emitter.fire();
		}
	}

	// -----------------------------------------------------------------------------------------
	// Joined hosts

	private async loadTokens(): Promise<void> {
		for (const host of this.joined) {
			const token = await this.context.secrets.get(tokenKey(host.id));
			if (token) {
				this.tokens.set(host.id, token);
			}
		}
	}

	private saveJoined(): Thenable<void> {
		return this.context.globalState.update(HOSTS_KEY, this.joined);
	}

	/** Refreshes the joined computers' model lists; skips computers refreshed within `minAgeMs`. */
	private refresh(minAgeMs = 0): Promise<void> {
		if (!this.refreshing) {
			this.refreshing = this.doRefresh(minAgeMs).finally(() => this.refreshing = undefined);
		}
		return this.refreshing;
	}

	private async doRefresh(minAgeMs: number): Promise<void> {
		const now = Date.now();
		const before = signature(this.models);
		await Promise.all(this.joined.map(async host => {
			const token = this.tokens.get(host.id);
			if (!token || now - (this.lastRefresh.get(host.id) ?? 0) < minAgeMs) {
				return;
			}
			this.lastRefresh.set(host.id, now);
			const result = await this.fetchModels(host, token);
			if (!this.joined.some(h => h.id === host.id)) {
				return; // left while refreshing
			}
			if (result.kind === 'ok') {
				this.hostModels.set(host.id, result.models);
				this.downUntil.delete(host.id);
				this.wrongCodeNotified.delete(host.id);
				return;
			}
			this.hostModels.set(host.id, []);
			if (result.kind === 'wrongCode' && !this.wrongCodeNotified.has(host.id)) {
				this.wrongCodeNotified.add(host.id);
				this.log.warn(`Shared: ${host.name} no longer accepts the saved join code`);
				vscode.window.showWarningMessage(`${host.name} no longer accepts your join code. Run LocalCode: Join Shared Computer to enter the new one.`);
			} else if (result.kind === 'unreachable') {
				this.log.debug(`Shared: ${host.name} (${host.address}:${host.port}) not reachable: ${result.message}`);
			}
		}));
		if (signature(this.models) !== before) {
			this.emitter.fire();
		}
	}

	/** `GET /v1/models` on a sharing computer with the join code; also how join checks the code. */
	private async fetchModels(host: JoinedHost, token: string): Promise<FetchResult> {
		const endpoint = sharedEndpoint(host, token);
		let res: Response;
		try {
			res = await fetch(`${endpoint.baseUrl}/v1/models`, { headers: { Authorization: `Bearer ${token}` }, signal: timeoutSignal(4000) });
		} catch (e) {
			return { kind: 'unreachable', message: e instanceof Error ? e.message : String(e) };
		}
		if (res.status === 401) {
			return { kind: 'wrongCode' };
		}
		if (!res.ok) {
			return { kind: 'error', status: res.status };
		}
		try {
			const parsed = parseSharedModelList(await res.json(), endpoint);
			if (parsed.host && parsed.host.id !== host.id && host.id !== 'pending') {
				// Another computer answers at this address now; don't mix up their models.
				return { kind: 'unreachable', message: `a different computer (${parsed.host.name}) answers at this address` };
			}
			return { kind: 'ok', models: parsed.models, host: parsed.host };
		} catch {
			return { kind: 'error', status: res.status };
		}
	}

	private later(ms: number, fn: () => void): void {
		const timer = setTimeout(() => {
			this.timers.delete(timer);
			fn();
		}, ms);
		this.timers.add(timer);
	}

	dispose(): void {
		clearInterval(this.refreshTimer);
		clearInterval(this.expiryTimer);
		this.timers.forEach(t => clearTimeout(t));
		this.timers.clear();
		this.closeSocket();
		this.emitter.dispose();
		this.disposables.forEach(d => d.dispose());
	}
}

function signature(models: readonly LocalModel[]): string {
	return models.map(m => `${m.id}@${m.endpoint.baseUrl}`).sort().join('|');
}

function sanitizeJoined(value: unknown): JoinedHost[] {
	if (!Array.isArray(value)) {
		return [];
	}
	return value.filter((h): h is JoinedHost =>
		!!h && typeof h.id === 'string' && typeof h.name === 'string' && typeof h.address === 'string' && typeof h.port === 'number');
}
