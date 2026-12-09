/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { ConnectivityMonitor, isNetworkError } from '../connectivity';
import { Dependency } from '../models/project/dependencies';
import { IOsvVulnerability, OSV_QUERYBATCH_URL, buildQueryBatch, osvVulnUrl, parseQueryBatch, vulnFinding } from '../models/project/osv';
import { IProjectFinding, IProjectReport, SkipReason } from '../models/project/projectReport';
import { RequestPipeline } from '../requestPipeline';

/** Where an "Always Allow" or "Never" answer is kept (global, not per workspace). */
export const OSV_CONSENT_KEY = 'localcode.projectCheck.osvConsent';
const REQUEST_TIMEOUT_MS = 10_000;
/** Full records are fetched for at most this many vulnerabilities; the rest get a short finding. */
const MAX_DETAILS = 25;

type OsvSetting = 'ask' | 'on' | 'off';
type Decision = 'granted' | 'denied';

/** Arguments of `localcode.project.setOsvConsent`. */
export interface IOsvConsentArgs {
	readonly allow?: boolean;
	readonly remember?: boolean;
	/** Forget every answer (stored and for this session), so Project Check asks again. */
	readonly reset?: boolean;
}

/** What an OSV check found, or why it didn't run. */
export interface IOsvResult {
	readonly findings: IProjectFinding[];
	readonly skipped?: SkipReason;
	readonly message?: string;
	/** `ecosystem|name|version` keys that were looked up. */
	readonly checked: string[];
	/** Packages with at least one known vulnerability. */
	readonly vulnerable: number;
}

/** Identifies a package version for OSV (and for the "already checked" baseline). */
export function osvKey(dep: Dependency): string {
	return `${dep.ecosystem}|${dep.name}|${dep.version ?? ''}`;
}

/**
 * Looks up known vulnerabilities of the project's packages at osv.dev. Only package names, ecosystems
 * and versions are sent, never code; private packages never. Runs only with consent (or the setting
 * on), while online and under the daily data limit.
 */
export class OsvClient {
	/** "Allow Once" / "Skip" answers, kept for this window only. */
	private session: Decision | undefined;

	constructor(
		private readonly context: vscode.ExtensionContext,
		private readonly connectivity: ConnectivityMonitor,
		private readonly pipeline: RequestPipeline,
		private readonly log: vscode.LogOutputChannel,
	) { }

	private setting(): OsvSetting {
		const value = vscode.workspace.getConfiguration('localcode.projectCheck').get<string>('osv', 'ask');
		return value === 'on' || value === 'off' ? value : 'ask';
	}

	/** The stored "Always Allow" / "Never" answer. */
	storedConsent(): Decision | undefined {
		const value = this.context.globalState.get<string>(OSV_CONSENT_KEY);
		return value === 'granted' || value === 'denied' ? value : undefined;
	}

	/** Whether OSV may be used now, as the report shows it. */
	consent(): IProjectReport['osvConsent'] {
		const setting = this.setting();
		if (setting === 'on') {
			return 'granted';
		}
		if (setting === 'off') {
			return 'denied';
		}
		return this.session ?? this.storedConsent() ?? 'ask';
	}

	async setConsent(args: IOsvConsentArgs): Promise<void> {
		if (args.reset) {
			this.session = undefined;
			await this.context.globalState.update(OSV_CONSENT_KEY, undefined);
			return;
		}
		const decision: Decision = args.allow ? 'granted' : 'denied';
		this.session = decision;
		if (args.remember) {
			await this.context.globalState.update(OSV_CONSENT_KEY, decision);
		}
	}

	/** Why a check of `deps` can't run now, or undefined when it can. */
	async blocked(deps: readonly Dependency[]): Promise<SkipReason | undefined> {
		if (this.setting() === 'off') {
			return 'disabled';
		}
		if (!buildQueryBatch(deps).length) {
			return 'nothingToCheck';
		}
		const consent = this.consent();
		if (consent === 'ask') {
			return 'needsConsent';
		}
		if (consent === 'denied') {
			return 'noConsent';
		}
		if (this.pipeline.overDataLimit()) {
			return 'dataLimit';
		}
		if (!await this.connectivity.check()) {
			return 'offline';
		}
		return undefined;
	}

	/** Looks up `deps` (public, versioned packages only). Never throws. */
	async check(deps: readonly Dependency[], token: vscode.CancellationToken, deadline: number): Promise<IOsvResult> {
		const skipped = await this.blocked(deps);
		if (skipped) {
			return { findings: [], skipped, checked: [], vulnerable: 0 };
		}
		const batches = buildQueryBatch(deps);
		const hits: { dep: Dependency; ids: string[] }[] = [];
		const checked: string[] = [];
		try {
			for (const batch of batches) {
				if (token.isCancellationRequested || Date.now() > deadline) {
					return { findings: [], skipped: 'timeBudget', checked, vulnerable: 0 };
				}
				const json = await this.fetchJson(OSV_QUERYBATCH_URL, JSON.stringify(batch.body), token, deadline);
				const ids = parseQueryBatch(json);
				batch.deps.forEach((dep, i) => {
					checked.push(osvKey(dep));
					if (ids[i]?.length) {
						hits.push({ dep, ids: ids[i] });
					}
				});
			}
		} catch (e) {
			if (token.isCancellationRequested) {
				return { findings: [], checked, vulnerable: 0 };
			}
			this.log.warn(`Project Check: OSV lookup failed (${e instanceof Error ? e.message : String(e)})`);
			if (isNetworkError(e) && !(e instanceof Error && e.name === 'AbortError')) {
				this.connectivity.reportNetworkFailure();
				return { findings: [], skipped: 'offline', checked, vulnerable: 0 };
			}
			return { findings: [], skipped: 'timeBudget', message: 'osv.dev did not answer in time.', checked, vulnerable: 0 };
		}

		// Full records for the first vulnerabilities (direct dependencies first); the rest by id only.
		const order = [...hits].sort((a, b) => Number(b.dep.direct) - Number(a.dep.direct));
		const details = new Map<string, IOsvVulnerability>();
		for (const id of [...new Set(order.flatMap(h => h.ids))].slice(0, MAX_DETAILS)) {
			if (token.isCancellationRequested || Date.now() > deadline) {
				break;
			}
			try {
				const json = await this.fetchJson(osvVulnUrl(id), undefined, token, deadline);
				if (typeof json === 'object' && json !== null) {
					details.set(id, json as IOsvVulnerability);
				}
			} catch {
				// Keep the short finding.
			}
		}
		const findings = order.flatMap(h => h.ids.map(id => vulnFinding(h.dep, details.get(id) ?? { id })));
		return { findings, checked, vulnerable: new Set(hits.map(h => `${h.dep.ecosystem}|${h.dep.name}`)).size };
	}

	/** GET (no body) or POST JSON with a 10 s timeout; counts the traffic toward the daily data limit. */
	private async fetchJson(url: string, body: string | undefined, token: vscode.CancellationToken, deadline: number): Promise<unknown> {
		const abort = new AbortController();
		const timer = setTimeout(() => abort.abort(), Math.max(1000, Math.min(REQUEST_TIMEOUT_MS, deadline - Date.now())));
		const subscription = token.onCancellationRequested(() => abort.abort());
		let sent = body ? Buffer.byteLength(body) : 0;
		let received = 0;
		try {
			const response = await fetch(url, body
				? { method: 'POST', headers: { 'content-type': 'application/json' }, body, signal: abort.signal }
				: { method: 'GET', signal: abort.signal });
			sent += url.length;
			const text = await response.text();
			received = Buffer.byteLength(text);
			if (!response.ok) {
				throw new Error(`osv.dev answered ${response.status}`);
			}
			return JSON.parse(text);
		} finally {
			clearTimeout(timer);
			subscription.dispose();
			this.pipeline.recordOnlineTraffic(sent, received);
		}
	}
}

