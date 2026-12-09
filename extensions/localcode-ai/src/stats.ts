/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { addDailyUsage, rollDaily } from './models/bandwidth';

/** Where a request was answered. */
/** Where a request was answered; `paid` is an online model on the user's own API key. */
export type RequestKind = 'local' | 'shared' | 'online' | 'paid';

/** One answered AI request. */
export interface UsageRecord {
	readonly kind: RequestKind;
	readonly promptTokens: number;
	readonly completionTokens: number;
	readonly bytesSent: number;
	readonly bytesReceived: number;
	/** The computer was offline when the request was answered. */
	readonly offline: boolean;
	/**
	 * The call answers a new user message, not a later agent step. Only these count as AI requests;
	 * tokens and traffic are counted for every call.
	 */
	readonly newTurn: boolean;
}

/** Totals since LocalCode was first used. */
export interface UsageTotals {
	/** Epoch milliseconds of the first recorded request. */
	readonly firstUse: number;
	readonly requests: Readonly<Record<RequestKind, number>>;
	readonly offlineRequests: number;
	readonly promptTokens: number;
	readonly completionTokens: number;
}

/** Online data used today (local date). */
export interface DailyData {
	/** `YYYY-MM-DD` */
	readonly date: string;
	readonly bytesSent: number;
	readonly bytesReceived: number;
	readonly requests: number;
}

/** A concept practiced in Learn mode. */
export interface ConceptStat {
	readonly name: string;
	readonly count: number;
	/** Epoch milliseconds. */
	readonly lastPracticed: number;
}

const TOTALS_KEY = 'localcode.stats.totals';
const DAILY_KEY = 'localcode.stats.daily';
const CONCEPTS_KEY = 'localcode.stats.concepts';
const WRITE_DELAY_MS = 2000;
/** Concepts kept; the least recently practiced go first. */
const MAX_CONCEPTS = 200;

/** Trims, lower-cases and collapses spaces; at most 40 characters. Empty names are dropped. */
function normalizeConcept(name: string): string {
	return name.trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 40).trim();
}

function emptyTotals(now: number): UsageTotals {
	return { firstUse: now, requests: { local: 0, shared: 0, online: 0, paid: 0 }, offlineRequests: 0, promptTokens: 0, completionTokens: 0 };
}

/** Usage counters kept in global state. They never leave this computer. */
export class StatsStore implements vscode.Disposable {
	private readonly emitter = new vscode.EventEmitter<void>();
	readonly onDidChange = this.emitter.event;

	private storedTotals: UsageTotals | undefined;
	private daily: DailyData | undefined;
	private conceptList: ConceptStat[];
	private readonly dirty = new Set<string>();
	private timer: ReturnType<typeof setTimeout> | undefined;

	constructor(private readonly context: vscode.ExtensionContext) {
		this.storedTotals = context.globalState.get<UsageTotals>(TOTALS_KEY);
		this.daily = context.globalState.get<DailyData>(DAILY_KEY);
		this.conceptList = [...context.globalState.get<ConceptStat[]>(CONCEPTS_KEY, [])];
	}

	/** False when the user turned the savings meter off (`localcode.savings.enabled`). */
	get enabled(): boolean {
		return vscode.workspace.getConfiguration('localcode').get<boolean>('savings.enabled', true);
	}

	/** True once at least one request was counted. */
	get hasData(): boolean {
		return this.storedTotals !== undefined;
	}

	/**
	 * Counts an answered request. Totals are kept only while the savings meter is on; online and paid
	 * traffic is always counted for today, because the daily data limit depends on it.
	 */
	recordRequest(record: UsageRecord): void {
		const now = Date.now();
		if (this.enabled) {
			const t = this.storedTotals ?? emptyTotals(now);
			this.storedTotals = {
				firstUse: t.firstUse,
				requests: { ...t.requests, [record.kind]: (t.requests[record.kind] ?? 0) + (record.newTurn ? 1 : 0) },
				offlineRequests: t.offlineRequests + (record.offline && record.newTurn ? 1 : 0),
				promptTokens: t.promptTokens + record.promptTokens,
				completionTokens: t.completionTokens + record.completionTokens,
			};
			this.dirty.add(TOTALS_KEY);
		}
		if (record.kind === 'online' || record.kind === 'paid') {
			this.daily = addDailyUsage(this.daily, new Date(now), record.bytesSent, record.bytesReceived);
			this.dirty.add(DAILY_KEY);
		}
		this.changed();
	}

	/** Counts online traffic outside answered chat requests (failed or cancelled requests, image downloads). */
	recordTraffic(bytesSent: number, bytesReceived: number): void {
		this.daily = addDailyUsage(this.daily, new Date(), bytesSent, bytesReceived);
		this.dirty.add(DAILY_KEY);
		this.changed();
	}

	totals(): UsageTotals {
		return this.storedTotals ?? emptyTotals(Date.now());
	}

	/** Online traffic today; counts online requests only. */
	today(): DailyData {
		return rollDaily(this.daily, new Date());
	}

	/** Counts concepts practiced in Learn mode. */
	recordConcepts(names: readonly string[]): void {
		const now = Date.now();
		const unique = new Set(names.map(normalizeConcept).filter(n => n.length > 0));
		if (!unique.size) {
			return;
		}
		for (const name of unique) {
			const index = this.conceptList.findIndex(c => c.name === name);
			const count = index >= 0 ? this.conceptList[index].count + 1 : 1;
			if (index >= 0) {
				this.conceptList.splice(index, 1);
			}
			this.conceptList.push({ name, count, lastPracticed: now });
		}
		if (this.conceptList.length > MAX_CONCEPTS) {
			this.conceptList.sort((a, b) => a.lastPracticed - b.lastPracticed);
			this.conceptList.splice(0, this.conceptList.length - MAX_CONCEPTS);
		}
		this.dirty.add(CONCEPTS_KEY);
		this.changed();
	}

	/** Practiced concepts, most practiced first (ties: most recent first). */
	concepts(): readonly ConceptStat[] {
		return [...this.conceptList].sort((a, b) => b.count - a.count || b.lastPracticed - a.lastPracticed);
	}

	private changed(): void {
		this.emitter.fire();
		if (!this.timer) {
			this.timer = setTimeout(() => this.flush(), WRITE_DELAY_MS);
		}
	}

	private flush(): void {
		if (this.timer) {
			clearTimeout(this.timer);
			this.timer = undefined;
		}
		const state = this.context.globalState;
		for (const key of this.dirty) {
			const value = key === TOTALS_KEY ? this.storedTotals : key === DAILY_KEY ? this.daily : this.conceptList;
			void state.update(key, value);
		}
		this.dirty.clear();
	}

	dispose(): void {
		this.flush();
		this.emitter.dispose();
	}
}
