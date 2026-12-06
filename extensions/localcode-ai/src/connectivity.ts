/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { promises as dns } from 'dns';
import { isNetworkError } from './models/localModels';

export { isNetworkError };

const CHECK_INTERVAL_MS = 60_000;
const RECHECK_AFTER_FAILURE_MS = 10_000;
const LOOKUP_TIMEOUT_MS = 3_000;
const HOSTS = ['text.pollinations.ai', 'openrouter.ai', 'oai.endpoints.kepler.ai.cloud.ovh.net'];

/**
 * Knows whether the machine can reach the online providers, so "Auto" uses free online models
 * when online and local models when offline, without waiting for requests to time out. Checks are
 * DNS lookups (a few bytes, no HTTP traffic): every minute and on window focus while online models
 * are on, and soon after any online request fails with a network error.
 */
export class ConnectivityMonitor implements vscode.Disposable {
	private readonly _onDidChange = new vscode.EventEmitter<boolean>();
	readonly onDidChange = this._onDidChange.event;
	private readonly disposables: vscode.Disposable[] = [];
	private timer: ReturnType<typeof setInterval> | undefined;
	private recheck: ReturnType<typeof setTimeout> | undefined;
	private _online = true;

	constructor(private readonly isEnabled: () => boolean, private readonly log: vscode.LogOutputChannel) {
		this.timer = setInterval(() => this.isEnabled() && this.check(), CHECK_INTERVAL_MS);
		this.disposables.push(vscode.window.onDidChangeWindowState(s => s.focused && this.isEnabled() && this.check()));
		if (this.isEnabled()) {
			this.check();
		}
	}

	get online(): boolean {
		return this._online;
	}

	async check(): Promise<boolean> {
		let reachable = false;
		for (const host of HOSTS) {
			try {
				await Promise.race([
					dns.lookup(host),
					new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), LOOKUP_TIMEOUT_MS)),
				]);
				reachable = true;
				break;
			} catch {
				// try the next host
			}
		}
		this.set(reachable);
		return reachable;
	}

	/** An online request failed with a network error: treat the machine as offline and check again soon. */
	reportNetworkFailure(): void {
		this.set(false);
		if (this.recheck) {
			clearTimeout(this.recheck);
		}
		this.recheck = setTimeout(() => this.check(), RECHECK_AFTER_FAILURE_MS);
	}

	private set(online: boolean): void {
		if (online !== this._online) {
			this._online = online;
			this.log.info(online ? 'Back online: free online models are available again' : 'Offline: using local models');
			this._onDidChange.fire(online);
		}
	}

	dispose(): void {
		if (this.timer) {
			clearInterval(this.timer);
		}
		if (this.recheck) {
			clearTimeout(this.recheck);
		}
		this._onDidChange.dispose();
		this.disposables.forEach(d => d.dispose());
	}
}
