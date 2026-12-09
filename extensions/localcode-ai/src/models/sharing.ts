/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Pure helpers for Classroom sharing (no VS Code dependency): join codes, the UDP beacon, the
 * private address check, the request allowlist, the admission queue and the model routing table.
 */

import { randomInt, randomUUID, timingSafeEqual } from 'crypto';
import { isIPv4, isIPv6 } from 'net';
import { LocalEndpoint, LocalModel } from './localModels';
import { isTooSmallForChat } from './modelDiscovery';

/** UDP port of the sharing beacon. */
export const BEACON_PORT = 47611;
/** Default HTTP port of a sharing computer (`localcode.share.port`). */
export const DEFAULT_SHARE_PORT = 47610;
/** globalState key of this computer's sharing id, read by both the host and the client. */
export const MACHINE_ID_KEY = 'localcode.share.id';

// ---------------------------------------------------------------------------------------------
// Join code

/** Letters and digits that can't be confused with each other (no I, L, O, 0, 1). */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 6;

/** A new random join code in normalized form, e.g. `K7P4QD`. */
export function generateJoinCode(): string {
	let code = '';
	for (let i = 0; i < CODE_LENGTH; i++) {
		code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
	}
	return code;
}

/** Normalizes user input: case, dashes and spaces don't matter (`k7p-4qd` → `K7P4QD`). */
export function normalizeJoinCode(input: string): string {
	return input.replace(/[\s-]+/g, '').toUpperCase();
}

/** True when `input` normalizes to a well-formed join code. */
export function isValidJoinCode(input: string): boolean {
	const code = normalizeJoinCode(input);
	return code.length === CODE_LENGTH && [...code].every(c => CODE_ALPHABET.includes(c));
}

/** The code as shown to people, e.g. `K7P-4QD`. */
export function formatJoinCode(code: string): string {
	const n = normalizeJoinCode(code);
	return n.length === CODE_LENGTH ? `${n.slice(0, 3)}-${n.slice(3)}` : n;
}

/** Compares two join codes in constant time (after normalizing both). */
export function joinCodesEqual(a: string, b: string): boolean {
	const left = Buffer.from(normalizeJoinCode(a));
	const right = Buffer.from(normalizeJoinCode(b));
	if (left.length !== right.length) {
		// Still do a comparison so the timing doesn't depend on where the inputs differ.
		timingSafeEqual(left, left);
		return false;
	}
	return left.length > 0 && timingSafeEqual(left, right);
}

/** Reads the token from an `Authorization: Bearer <token>` header. */
export function bearerToken(header: string | undefined): string | undefined {
	const m = /^Bearer\s+(?<token>\S+)\s*$/i.exec(header ?? '');
	return m?.groups?.token;
}

/** Minimal Memento shape, so the machine id helper stays free of VS Code types. */
export interface MachineIdStore {
	get<T>(key: string): T | undefined;
	update(key: string, value: string): PromiseLike<void>;
}

/** This computer's stable sharing id, created on first use. Host and client must use the same one. */
export function ensureMachineId(store: MachineIdStore): string {
	const existing = store.get<string>(MACHINE_ID_KEY);
	if (existing && BEACON_ID.test(existing)) {
		return existing;
	}
	const id = randomUUID();
	void store.update(MACHINE_ID_KEY, id);
	return id;
}

// ---------------------------------------------------------------------------------------------
// Beacon

/** What a sharing computer broadcasts every few seconds. Never contains the join code. */
export interface Beacon {
	readonly id: string;
	readonly name: string;
	readonly port: number;
	readonly models: number;
	readonly busy: number;
	readonly max: number;
}

const BEACON_ID = /^[A-Za-z0-9-]{8,64}$/;
const MAX_BEACON_BYTES = 1024;

/** Serializes a beacon for the UDP broadcast. */
export function encodeBeacon(beacon: Beacon): Buffer {
	return Buffer.from(JSON.stringify({ v: 1, app: 'localcode', id: beacon.id, name: beacon.name, port: beacon.port, models: beacon.models, busy: beacon.busy, max: beacon.max }));
}

const isInt = (value: unknown, min: number, max: number): value is number =>
	typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;

/** Parses and validates a received beacon; undefined for anything that isn't a well-formed LocalCode beacon. */
export function parseBeacon(data: Buffer | string): Beacon | undefined {
	if (data.length > MAX_BEACON_BYTES) {
		return undefined;
	}
	let value: unknown;
	try {
		value = JSON.parse(typeof data === 'string' ? data : data.toString('utf8'));
	} catch {
		return undefined;
	}
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		return undefined;
	}
	const b = value as Record<string, unknown>;
	if (b.v !== 1 || b.app !== 'localcode' || typeof b.id !== 'string' || !BEACON_ID.test(b.id) || typeof b.name !== 'string') {
		return undefined;
	}
	const name = cleanHostName(b.name);
	if (!name || !isInt(b.port, 1, 65535) || !isInt(b.models, 0, 10_000) || !isInt(b.max, 1, 1000) || !isInt(b.busy, 0, 10_000)) {
		return undefined;
	}
	return { id: b.id, name, port: b.port, models: b.models, busy: b.busy, max: b.max };
}

/** Turns a host name into a short display name: `Lab-PC.local` → `Lab-PC`. */
export function cleanHostName(hostname: string): string {
	return hostname
		.replace(/\.(local|lan|home|localdomain)\.?$/i, '')
		.replace(/[^\p{L}\p{N} _'.-]+/gu, '')
		.trim()
		.slice(0, 40);
}

// ---------------------------------------------------------------------------------------------
// Addresses

const IPV4 = /^(?<a>\d{1,3})\.(?<b>\d{1,3})\.(?<c>\d{1,3})\.(?<d>\d{1,3})$/;

function ipv4Octets(address: string): number[] | undefined {
	const m = IPV4.exec(address);
	if (!m?.groups || !isIPv4(address)) {
		return undefined;
	}
	return [m.groups.a, m.groups.b, m.groups.c, m.groups.d].map(Number);
}

/** True for loopback, private (RFC 1918 / ULA) and link-local addresses, IPv4 or IPv6. */
export function isPrivateAddress(address: string | undefined): boolean {
	if (!address) {
		return false;
	}
	let a = address.trim().toLowerCase().replace(/%.*$/, '');
	const mapped = /^::ffff:(?<v4>\d{1,3}(?:\.\d{1,3}){3})$/.exec(a);
	if (mapped?.groups) {
		a = mapped.groups.v4;
	}
	const octets = ipv4Octets(a);
	if (octets) {
		const [o1, o2] = octets;
		return o1 === 10 || o1 === 127 || (o1 === 172 && o2 >= 16 && o2 <= 31) || (o1 === 192 && o2 === 168) || (o1 === 169 && o2 === 254);
	}
	if (!isIPv6(a)) {
		return false;
	}
	if (a === '::1') {
		return true;
	}
	const first = a.startsWith('::') ? 0 : parseInt(a.split(':')[0], 16);
	return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80;
}

/** IPv4 broadcast address of an interface, e.g. `192.168.1.20` / `255.255.255.0` → `192.168.1.255`. */
export function broadcastAddress(address: string, netmask: string): string | undefined {
	const a = ipv4Octets(address);
	const m = ipv4Octets(netmask);
	if (!a || !m) {
		return undefined;
	}
	return a.map((o, i) => (o | (~m[i] & 0xff)) & 0xff).join('.');
}

/** Parses `192.168.1.20` or `192.168.1.20:47610` (a host name works too). */
export function parseHostAddress(input: string, defaultPort: number): { address: string; port: number } | undefined {
	const m = /^(?:https?:\/\/)?(?<host>[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?)(?::(?<port>\d{1,5}))?\/?$/.exec(input.trim());
	if (!m?.groups) {
		return undefined;
	}
	const port = m.groups.port ? Number(m.groups.port) : defaultPort;
	if (!isInt(port, 1, 65535)) {
		return undefined;
	}
	return { address: m.groups.host, port };
}

// ---------------------------------------------------------------------------------------------
// Requests

/** The only requests a sharing computer answers. */
export type SharedRoute = 'models' | 'chat';

/** Allowlist: `GET /v1/models` and `POST /v1/chat/completions`; undefined for everything else. */
export function routeFor(method: string | undefined, url: string | undefined): SharedRoute | undefined {
	const path = (url ?? '').split('?')[0];
	if (method === 'GET' && path === '/v1/models') {
		return 'models';
	}
	if (method === 'POST' && path === '/v1/chat/completions') {
		return 'chat';
	}
	return undefined;
}

/**
 * Limits how many requests run at once. Requests beyond the limit wait in a first-in, first-out
 * queue; when the queue is full too, `acquire` returns false right away.
 */
export class Admission {
	private running = 0;
	private readonly queue: ((admitted: boolean) => void)[] = [];

	constructor(private max: number, private readonly maxQueue: number) { }

	/** Requests running now. */
	get inFlight(): number {
		return this.running;
	}

	/** Requests waiting for a slot. */
	get waiting(): number {
		return this.queue.length;
	}

	/** Changes the limit; waiting requests start if the new limit allows it. */
	setMax(max: number): void {
		this.max = Math.max(1, max);
		while (this.running < this.max && this.queue.length) {
			this.running++;
			this.queue.shift()!(true);
		}
	}

	/**
	 * Resolves true once the request may run (call `release` when it ends), or false when the
	 * queue is full or `signal` aborts while waiting.
	 */
	acquire(signal?: AbortSignal): Promise<boolean> {
		if (signal?.aborted) {
			return Promise.resolve(false);
		}
		if (this.running < this.max) {
			this.running++;
			return Promise.resolve(true);
		}
		if (this.queue.length >= this.maxQueue) {
			return Promise.resolve(false);
		}
		return new Promise<boolean>(resolve => {
			const entry = (admitted: boolean) => {
				signal?.removeEventListener('abort', onAbort);
				resolve(admitted);
			};
			const onAbort = () => {
				const index = this.queue.indexOf(entry);
				if (index >= 0) {
					this.queue.splice(index, 1);
					resolve(false);
				}
			};
			signal?.addEventListener('abort', onAbort, { once: true });
			this.queue.push(entry);
		});
	}

	/** Ends a request admitted by `acquire`; hands the slot to the next waiting request. */
	release(): void {
		const next = this.queue.shift();
		if (next && this.running <= this.max) {
			next(true); // the slot passes straight to the next request
			return;
		}
		if (next) {
			this.queue.unshift(next);
		}
		this.running = Math.max(0, this.running - 1);
	}
}

// ---------------------------------------------------------------------------------------------
// Models and routing

/** Where a shared model's chat requests go on the sharing computer. */
export interface Upstream {
	/** Full URL of the OpenAI-compatible chat completions endpoint. */
	readonly url: string;
	readonly apiKey?: string;
	readonly model: LocalModel;
}

/** True when a server URL points at this computer (loopback), e.g. `http://127.0.0.1:11434`. */
export function isLoopbackUrl(url: string): boolean {
	try {
		const host = new URL(url).hostname.replace(/^\[|\]$/g, '').toLowerCase();
		return host === 'localhost' || host === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
	} catch {
		return false;
	}
}

/**
 * The host's own chat models that may be shared: served on this computer (loopback), not online,
 * not shared from elsewhere, not too small. Servers elsewhere (another LAN box, a paid API in
 * `localcode.endpoints`) are never shared, so the host's keys and credit can't be used by others.
 */
export function shareableModels(models: readonly LocalModel[]): LocalModel[] {
	const seen = new Set<string>();
	return models.filter(m => {
		if (m.endpoint.online || m.endpoint.shared || !isLoopbackUrl(m.endpoint.baseUrl) || isTooSmallForChat(m) || seen.has(m.name)) {
			return false;
		}
		seen.add(m.name);
		return true;
	});
}

/** OpenAI-compatible chat URL of a local endpoint (Ollama serves one under `/v1`). */
export function chatUrlFor(endpoint: LocalEndpoint): string {
	return endpoint.kind === 'ollama' ? `${endpoint.baseUrl}/v1/chat/completions` : `${endpoint.baseUrl}${endpoint.chatPath ?? '/v1/chat/completions'}`;
}

/** Maps each shared model name to the local server that runs it (first server wins). */
export function buildRoutingTable(models: readonly LocalModel[]): Map<string, Upstream> {
	const table = new Map<string, Upstream>();
	for (const model of shareableModels(models)) {
		table.set(model.name, { url: chatUrlFor(model.endpoint), apiKey: model.endpoint.apiKey, model });
	}
	return table;
}

/** One entry of `GET /v1/models` as a sharing computer answers it (OpenAI shape plus sizes). */
export interface SharedModelEntry {
	readonly id: string;
	readonly object: 'model';
	readonly owned_by: 'localcode';
	readonly context_length?: number;
	readonly parameter_size?: string;
	readonly family?: string;
}

/** Body of `GET /v1/models` on a sharing computer. */
export interface SharedModelList {
	readonly object: 'list';
	readonly data: readonly SharedModelEntry[];
	/** The sharing computer, so a computer joined by address learns its id and name. */
	readonly host?: { readonly id: string; readonly name: string };
}

/** Builds the host's `GET /v1/models` answer. */
export function modelListBody(models: readonly LocalModel[], host: { id: string; name: string }): SharedModelList {
	return {
		object: 'list',
		data: shareableModels(models).map(m => ({
			id: m.name,
			object: 'model',
			owned_by: 'localcode',
			...(m.contextLength ? { context_length: m.contextLength } : {}),
			...(m.parameterSize ? { parameter_size: m.parameterSize } : {}),
			...(m.family ? { family: m.family } : {}),
		})),
		host,
	};
}

/** Endpoint through which a client reaches a joined computer (OpenAI-compatible, Bearer = join code). */
export function sharedEndpoint(host: { id: string; name: string; address: string; port: number }, token: string): LocalEndpoint {
	const address = host.address.includes(':') ? `[${host.address}]` : host.address;
	return {
		id: `shared@${host.id}`,
		kind: 'openai-compatible',
		label: host.name,
		baseUrl: `http://${address}:${host.port}`,
		apiKey: token,
		shared: { hostId: host.id, hostName: host.name },
	};
}

/** Reads a sharing computer's `GET /v1/models` answer into models; tolerates plain OpenAI lists. */
export function parseSharedModelList(body: unknown, endpoint: LocalEndpoint): { models: LocalModel[]; host?: { id: string; name: string } } {
	const b = (body && typeof body === 'object' ? body : {}) as { data?: unknown; host?: { id?: unknown; name?: unknown } };
	const models: LocalModel[] = [];
	for (const entry of Array.isArray(b.data) ? b.data : []) {
		const e = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>;
		if (typeof e.id !== 'string' || !e.id || e.id.length > 200) {
			continue;
		}
		models.push({
			id: `${endpoint.id}/${e.id}`,
			name: e.id,
			endpoint,
			...(isInt(e.context_length, 1, 100_000_000) ? { contextLength: e.context_length } : {}),
			...(typeof e.parameter_size === 'string' && e.parameter_size.length <= 32 ? { parameterSize: e.parameter_size } : {}),
			...(typeof e.family === 'string' && e.family.length <= 64 ? { family: e.family } : {}),
		});
	}
	const host = b.host && typeof b.host.id === 'string' && BEACON_ID.test(b.host.id) && typeof b.host.name === 'string' && cleanHostName(b.host.name)
		? { id: b.host.id, name: cleanHostName(b.host.name) }
		: undefined;
	return { models, host };
}
