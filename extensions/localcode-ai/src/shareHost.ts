/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dgram from 'dgram';
import * as http from 'http';
import * as os from 'os';
import { once } from 'events';
import * as vscode from 'vscode';
import { LocalModelService } from './modelService';
import { IStartSharingResult } from './models/onboarding';
import { Admission, BEACON_PORT, DEFAULT_SHARE_PORT, bearerToken, broadcastAddress, buildRoutingTable, cleanHostName, encodeBeacon, ensureMachineId, formatJoinCode, generateJoinCode, isPrivateAddress, joinCodesEqual, modelListBody, routeFor, shareableModels } from './models/sharing';

const CODE_SECRET = 'localcode.share.code';
/** Wrong join codes in a row before an address is blocked. */
const MAX_FAILURES = 10;
const ENABLED_KEY = 'localcode.share.enabled';
const MAX_BODY_BYTES = 8 * 1024 * 1024;
const MAX_QUEUE = 8;
const BEACON_INTERVAL_MS = 3000;
const ACTIVE_CLIENT_MS = 5 * 60_000;

/**
 * Shares this computer's local models with other LocalCode computers on the local network:
 * an authenticated proxy in front of the local model servers, plus a UDP beacon.
 */
export class ShareHost implements vscode.Disposable {
	private readonly emitter = new vscode.EventEmitter<void>();
	readonly onDidChange = this.emitter.event;

	private readonly disposables: vscode.Disposable[] = [];
	private server: http.Server | undefined;
	private beaconSocket: dgram.Socket | undefined;
	private beaconTimer: ReturnType<typeof setInterval> | undefined;
	private code: string | undefined;
	private readonly admission = new Admission(this.maxConcurrent(), MAX_QUEUE);
	private readonly clients = new Map<string, number>();
	/** Wrong join codes per address, for blocking guessing. */
	private readonly failures = new Map<string, { count: number; blocks: number; blockedUntil: number }>();
	private lastActiveClients = 0;
	private beaconErrorLogged = false;
	private starting: Promise<string | undefined> | undefined;

	constructor(
		private readonly context: vscode.ExtensionContext,
		private readonly service: LocalModelService,
		private readonly log: vscode.LogOutputChannel,
	) {
		this.disposables.push(vscode.workspace.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration('localcode.share.maxConcurrent')) {
				this.admission.setMax(this.maxConcurrent());
			}
			if (e.affectsConfiguration('localcode.share.port') && this.server) {
				void this.restartServer();
			}
		}));
	}

	get sharing(): boolean {
		return !!this.server;
	}

	/** Join code while sharing, e.g. `K7P-4QD`. */
	get joinCode(): string | undefined {
		return this.server && this.code ? formatJoinCode(this.code) : undefined;
	}

	/** Computers that used this computer's models in the last few minutes. */
	get activeClients(): number {
		const since = Date.now() - ACTIVE_CLIENT_MS;
		let count = 0;
		for (const [address, seen] of this.clients) {
			if (seen >= since) {
				count++;
			} else {
				this.clients.delete(address);
			}
		}
		return count;
	}

	/** Share This Computer's Models: asks for consent, starts sharing and shows the join code. */
	async start(): Promise<void> {
		if (!this.server) {
			const choice = await vscode.window.showWarningMessage(
				'Share this computer\'s models with others on this network?',
				{
					modal: true,
					detail: 'Other people on this local network who have the join code can use this computer\'s models. Their prompts and code are processed on this computer. Traffic is not encrypted; the join code controls who can connect.',
				},
				'Share');
			if (choice !== 'Share') {
				return;
			}
			const error = await this.startSharing(true);
			if (error) {
				vscode.window.showErrorMessage(error);
				return;
			}
		}
		await this.context.globalState.update(ENABLED_KEY, true);
		const count = shareableModels(this.service.models).length;
		const models = count ? `${count} model${count === 1 ? '' : 's'}` : 'No models yet (start Ollama or LM Studio)';
		const copy = 'Copy Code';
		const pick = await vscode.window.showInformationMessage(
			`Sharing this computer's models. Join code: ${this.joinCode}. ${models}. On the other computers, run LocalCode: Join Shared Computer.`,
			copy);
		if (pick === copy && this.joinCode) {
			await vscode.env.clipboard.writeText(this.joinCode);
		}
	}

	/**
	 * Starts sharing like {@link start}, without the consent dialog or the message: the onboarding
	 * shows the consent and the join code itself. Already sharing: returns the current code.
	 */
	async startWithoutPrompt(): Promise<IStartSharingResult> {
		const error = this.server ? undefined : await this.startSharing(true);
		if (error) {
			return { ok: false, message: error };
		}
		const joinCode = this.joinCode;
		if (!joinCode) {
			return { ok: false, message: 'Can\'t share this computer\'s models right now. Try again.' };
		}
		await this.context.globalState.update(ENABLED_KEY, true);
		return { ok: true, joinCode, modelCount: shareableModels(this.service.models).length };
	}

	/** Stops sharing without a message (the onboarding shows the result itself). */
	async stopWithoutMessage(): Promise<void> {
		await this.context.globalState.update(ENABLED_KEY, false);
		await this.stopSharing();
	}

	/** Stop Sharing. */
	async stop(): Promise<void> {
		await this.context.globalState.update(ENABLED_KEY, false);
		if (!this.server) {
			vscode.window.showInformationMessage('This computer is not sharing its models.');
			return;
		}
		await this.stopSharing();
		vscode.window.showInformationMessage('Stopped sharing this computer\'s models.');
	}

	/** On startup: start sharing again if it was on when LocalCode closed (no consent prompt). */
	async restore(): Promise<void> {
		if (this.context.globalState.get<boolean>(ENABLED_KEY)) {
			await this.startSharing(false);
		}
	}

	private maxConcurrent(): number {
		return Math.max(1, vscode.workspace.getConfiguration('localcode').get<number>('share.maxConcurrent', 2));
	}

	private port(): number {
		return vscode.workspace.getConfiguration('localcode').get<number>('share.port', DEFAULT_SHARE_PORT);
	}

	private hostName(): string {
		return cleanHostName(os.hostname()) || 'LocalCode computer';
	}

	/** Starts the server; resolves to an error message, or `undefined` once sharing. */
	private startSharing(interactive: boolean): Promise<string | undefined> {
		if (!this.starting) {
			this.starting = this.doStartSharing(interactive).finally(() => this.starting = undefined);
		}
		return this.starting;
	}

	private async doStartSharing(interactive: boolean): Promise<string | undefined> {
		if (this.server) {
			return undefined;
		}
		// Starting to share by hand makes a new code, so a code given out before stops working.
		// Restoring after a restart keeps the code people already have.
		let code = interactive ? undefined : await this.context.secrets.get(CODE_SECRET);
		if (!code) {
			code = generateJoinCode();
			await this.context.secrets.store(CODE_SECRET, code);
		}
		this.code = code;
		const port = this.port();
		const server = http.createServer((req, res) => this.handle(req, res).catch(e => {
			this.log.error(`Sharing: request failed: ${e instanceof Error ? e.message : String(e)}`);
			if (!res.headersSent) {
				sendError(res, 500, 'Internal error');
			} else {
				res.destroy();
			}
		}));
		try {
			await new Promise<void>((resolve, reject) => {
				server.once('error', reject);
				server.listen(port, '0.0.0.0', () => {
					server.off('error', reject);
					resolve();
				});
			});
		} catch (e) {
			const inUse = (e as NodeJS.ErrnoException).code === 'EADDRINUSE';
			const message = inUse
				? `Can't share this computer's models: port ${port} is already in use (another LocalCode window may already be sharing). Close that program or choose another port in the localcode.share.port setting.`
				: `Can't share this computer's models: ${e instanceof Error ? e.message : String(e)}`;
			this.log.warn(`Sharing: ${message}`);
			return message;
		}
		server.on('error', e => this.log.error(`Sharing: server error: ${e.message}`));
		this.server = server;
		this.startBeacon(port);
		this.log.info(`Sharing: serving ${shareableModels(this.service.models).length} models on port ${port}`);
		this.emitter.fire();
		return undefined;
	}

	private async stopSharing(): Promise<void> {
		const server = this.server;
		this.server = undefined;
		this.stopBeacon();
		this.clients.clear();
		this.lastActiveClients = 0;
		if (server) {
			server.closeAllConnections?.();
			await new Promise<void>(resolve => server.close(() => resolve()));
			this.log.info('Sharing: stopped');
		}
		this.emitter.fire();
	}

	private async restartServer(): Promise<void> {
		await this.stopSharing();
		const error = await this.startSharing(true);
		if (error) {
			vscode.window.showErrorMessage(error);
		}
	}

	// -----------------------------------------------------------------------------------------
	// HTTP

	private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
		const remote = req.socket.remoteAddress;
		if (!isPrivateAddress(remote)) {
			this.log.warn(`Sharing: refused a request from ${remote ?? 'an unknown address'} (not on the local network)`);
			return sendError(res, 403, 'Only computers on the local network can use shared models.');
		}
		const route = routeFor(req.method, req.url);
		if (!route) {
			return sendError(res, 404, 'Not found');
		}
		const blockedFor = this.blockedFor(remote!);
		if (blockedFor > 0) {
			res.setHeader('Retry-After', String(Math.ceil(blockedFor / 1000)));
			return sendError(res, 429, 'Too many wrong join codes. Try again later.');
		}
		if (!this.code || !joinCodesEqual(bearerToken(req.headers.authorization) ?? '', this.code)) {
			this.noteFailure(remote!);
			return sendError(res, 401, 'Wrong join code');
		}
		this.failures.delete(remote!);
		this.noteClient(remote!);

		if (route === 'models') {
			return sendJson(res, 200, modelListBody(this.service.models, { id: ensureMachineId(this.context.globalState), name: this.hostName() }));
		}

		const body = await readBody(req, MAX_BODY_BYTES);
		if (body === 'tooLarge') {
			return sendError(res, 413, 'Request is larger than 8 MB');
		}
		if (body === 'aborted') {
			return;
		}
		let model: unknown;
		try {
			model = (JSON.parse(body.toString('utf8')) as { model?: unknown }).model;
		} catch {
			return sendError(res, 400, 'Request body is not valid JSON');
		}
		const upstream = typeof model === 'string' ? buildRoutingTable(this.service.models).get(model) : undefined;
		if (!upstream) {
			return sendError(res, 404, `Model ${typeof model === 'string' ? model : ''} is not shared by this computer`);
		}

		const abort = new AbortController();
		const onClose = () => {
			if (!res.writableFinished) {
				abort.abort();
			}
		};
		res.on('close', onClose);
		const admitted = await this.admission.acquire(abort.signal);
		if (!admitted) {
			res.off('close', onClose);
			if (!abort.signal.aborted) {
				res.setHeader('Retry-After', '5');
				sendError(res, 503, 'This computer is busy answering other computers. Try again in a few seconds.');
			}
			return;
		}
		this.emitter.fire();
		try {
			const headers: Record<string, string> = { 'Content-Type': 'application/json' };
			if (upstream.apiKey) {
				headers['Authorization'] = `Bearer ${upstream.apiKey}`;
			}
			let response: Response;
			try {
				response = await fetch(upstream.url, { method: 'POST', headers, body, signal: abort.signal });
			} catch (e) {
				if (!abort.signal.aborted) {
					this.log.warn(`Sharing: ${upstream.model.endpoint.label} did not answer: ${e instanceof Error ? e.message : String(e)}`);
					sendError(res, 502, `${upstream.model.endpoint.label} on the sharing computer did not answer`);
				}
				return;
			}
			res.writeHead(response.status, {
				'Content-Type': response.headers.get('content-type') ?? 'application/json',
				'Cache-Control': 'no-cache',
			});
			if (response.body) {
				const reader = response.body.getReader();
				try {
					while (true) {
						const { done, value } = await reader.read();
						if (done) {
							break;
						}
						if (!res.write(value)) {
							await Promise.race([once(res, 'drain'), once(res, 'close')]);
						}
						if (abort.signal.aborted) {
							break;
						}
					}
				} catch (e) {
					if (!abort.signal.aborted) {
						this.log.warn(`Sharing: stream from ${upstream.model.endpoint.label} broke: ${e instanceof Error ? e.message : String(e)}`);
					}
				} finally {
					reader.releaseLock();
				}
			}
			res.end();
		} finally {
			res.off('close', onClose);
			this.admission.release();
			this.emitter.fire();
		}
	}

	/** Milliseconds this address is still blocked after too many wrong codes (0: not blocked). */
	private blockedFor(address: string): number {
		return Math.max(0, (this.failures.get(address)?.blockedUntil ?? 0) - Date.now());
	}

	/** Wrong code: after 10 in a row, block the address for a minute, doubling each time (at most an hour). */
	private noteFailure(address: string): void {
		const entry = this.failures.get(address) ?? { count: 0, blocks: 0, blockedUntil: 0 };
		entry.count++;
		if (entry.count >= MAX_FAILURES) {
			entry.count = 0;
			entry.blockedUntil = Date.now() + Math.min(60 * 60_000, 60_000 * 2 ** entry.blocks);
			entry.blocks++;
			this.log.warn(`Sharing: ${address} entered a wrong join code ${MAX_FAILURES} times; blocked for ${Math.round((entry.blockedUntil - Date.now()) / 60_000)} min`);
		}
		this.failures.set(address, entry);
	}

	private noteClient(address: string): void {
		const key = address.replace(/^::ffff:/, '');
		const isNew = !this.clients.has(key);
		this.clients.set(key, Date.now());
		if (isNew) {
			this.updateActiveClients();
		}
	}

	private updateActiveClients(): void {
		const count = this.activeClients;
		if (count !== this.lastActiveClients) {
			this.lastActiveClients = count;
			this.emitter.fire();
		}
	}

	// -----------------------------------------------------------------------------------------
	// Beacon

	private startBeacon(port: number): void {
		const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
		socket.on('error', e => this.log.warn(`Sharing: beacon error: ${e.message}`));
		socket.bind(() => {
			try {
				socket.setBroadcast(true);
			} catch (e) {
				this.log.warn(`Sharing: can't broadcast on this network: ${e instanceof Error ? e.message : String(e)}`);
			}
			this.sendBeacon(port);
		});
		this.beaconSocket = socket;
		this.beaconErrorLogged = false;
		this.beaconTimer = setInterval(() => {
			this.sendBeacon(port);
			this.updateActiveClients();
		}, BEACON_INTERVAL_MS);
	}

	private stopBeacon(): void {
		if (this.beaconTimer) {
			clearInterval(this.beaconTimer);
			this.beaconTimer = undefined;
		}
		try {
			this.beaconSocket?.close();
		} catch {
			// already closed
		}
		this.beaconSocket = undefined;
	}

	private sendBeacon(port: number): void {
		const socket = this.beaconSocket;
		if (!socket) {
			return;
		}
		const message = encodeBeacon({
			id: ensureMachineId(this.context.globalState),
			name: this.hostName(),
			port,
			models: shareableModels(this.service.models).length,
			busy: this.admission.inFlight,
			max: this.maxConcurrent(),
		});
		for (const target of broadcastTargets()) {
			socket.send(message, BEACON_PORT, target, error => {
				if (error && !this.beaconErrorLogged) {
					this.beaconErrorLogged = true;
					this.log.warn(`Sharing: can't send the beacon to ${target}: ${error.message}. Other computers can still join by entering this computer's address.`);
				}
			});
		}
	}

	dispose(): void {
		this.stopBeacon();
		this.server?.closeAllConnections?.();
		this.server?.close();
		this.server = undefined;
		this.emitter.dispose();
		this.disposables.forEach(d => d.dispose());
	}
}

/** 255.255.255.255 plus the broadcast address of each IPv4 network this computer is on. */
function broadcastTargets(): string[] {
	const targets = new Set<string>(['255.255.255.255']);
	for (const infos of Object.values(os.networkInterfaces())) {
		for (const info of infos ?? []) {
			if (info.family === 'IPv4' && !info.internal) {
				const target = broadcastAddress(info.address, info.netmask);
				if (target) {
					targets.add(target);
				}
			}
		}
	}
	return [...targets];
}

/** Reads the request body, or reports that it was larger than `limit` or the client went away. */
async function readBody(req: http.IncomingMessage, limit: number): Promise<Buffer | 'tooLarge' | 'aborted'> {
	const declared = Number(req.headers['content-length']);
	if (Number.isFinite(declared) && declared > limit) {
		return 'tooLarge';
	}
	const chunks: Buffer[] = [];
	let size = 0;
	try {
		for await (const chunk of req) {
			const buffer = chunk as Buffer;
			size += buffer.length;
			if (size > limit) {
				return 'tooLarge';
			}
			chunks.push(buffer);
		}
	} catch {
		return 'aborted';
	}
	return Buffer.concat(chunks);
}

function sendJson(res: http.ServerResponse, status: number, body: object): void {
	const text = JSON.stringify(body);
	res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(text) });
	res.end(text);
}

function sendError(res: http.ServerResponse, status: number, message: string): void {
	if (status === 413) {
		res.setHeader('Connection', 'close');
	}
	sendJson(res, status, { error: { message } });
}
