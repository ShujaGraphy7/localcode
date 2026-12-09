/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import type { IAutorunRef } from '../models/project/autorunChecks';
import { IProjectReport } from '../models/project/projectReport';

/** Auto-run references of one folder, kept so a re-check can chain an edited file to what runs it. */
export interface IStoredRefs {
	/** Folder URI string. */
	readonly folder: string;
	readonly refs: readonly IAutorunRef[];
}

/** What is kept between sessions for this workspace. */
interface IStoredState {
	readonly version: 1;
	readonly report?: IProjectReport;
	readonly ignored: readonly string[];
	readonly refs?: readonly IStoredRefs[];
	/** `ecosystem|name|version` keys already checked with OSV (re-checks only ask about new ones). */
	readonly osvChecked?: readonly string[];
}

const MAX_OSV_KEYS = 20_000;

/**
 * The last Project Check report, ignored findings and the re-check baseline, in
 * `<workspace storage>/projectCheck/report.json` (written atomically). Without workspace storage
 * (no folder open) everything stays in memory.
 */
export class ProjectStore {
	private state: IStoredState = { version: 1, ignored: [] };
	private loading: Promise<void> | undefined;
	private writing: Promise<void> = Promise.resolve();
	private readonly folder: vscode.Uri | undefined;

	constructor(storageUri: vscode.Uri | undefined, private readonly log: vscode.LogOutputChannel) {
		this.folder = storageUri && vscode.Uri.joinPath(storageUri, 'projectCheck');
	}

	/** Reads the stored state once. */
	load(): Promise<void> {
		this.loading ??= this.read();
		return this.loading;
	}

	get report(): IProjectReport | undefined {
		return this.state.report;
	}

	get ignored(): ReadonlySet<string> {
		return new Set(this.state.ignored);
	}

	get refs(): readonly IStoredRefs[] {
		return this.state.refs ?? [];
	}

	get osvChecked(): ReadonlySet<string> {
		return new Set(this.state.osvChecked ?? []);
	}

	/** Stores a finished (or updated) report, with the references and OSV keys of its scan. */
	async saveReport(report: IProjectReport, extra: { readonly refs?: readonly IStoredRefs[]; readonly osvChecked?: Iterable<string> } = {}): Promise<void> {
		await this.load();
		const osvChecked = extra.osvChecked ? [...new Set([...extra.osvChecked])].slice(-MAX_OSV_KEYS) : this.state.osvChecked;
		this.state = { ...this.state, report, ...(extra.refs ? { refs: extra.refs } : {}), ...(osvChecked ? { osvChecked } : {}) };
		await this.write();
	}

	async setIgnored(id: string, ignored: boolean): Promise<void> {
		await this.load();
		const set = new Set(this.state.ignored);
		if (ignored) {
			set.add(id);
		} else {
			set.delete(id);
		}
		const report = this.state.report && { ...this.state.report, findings: this.state.report.findings.map(f => f.id !== id ? f : withIgnored(f, ignored)) };
		this.state = { ...this.state, ignored: [...set], ...(report ? { report } : {}) };
		await this.write();
	}

	private async read(): Promise<void> {
		if (!this.folder) {
			return;
		}
		try {
			const bytes = await vscode.workspace.fs.readFile(vscode.Uri.joinPath(this.folder, 'report.json'));
			const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
			if (isStoredState(parsed)) {
				this.state = parsed;
			}
		} catch {
			// Nothing stored yet.
		}
	}

	/** Writes to a temporary file, then renames it over report.json (writes are serialized). */
	private write(): Promise<void> {
		const folder = this.folder;
		if (!folder) {
			return Promise.resolve();
		}
		const bytes = new TextEncoder().encode(JSON.stringify(this.state));
		this.writing = this.writing.then(async () => {
			const temp = vscode.Uri.joinPath(folder, `report.json.${process.pid}.tmp`);
			try {
				await vscode.workspace.fs.createDirectory(folder);
				await vscode.workspace.fs.writeFile(temp, bytes);
				await vscode.workspace.fs.rename(temp, vscode.Uri.joinPath(folder, 'report.json'), { overwrite: true });
			} catch (e) {
				this.log.warn(`Project Check: could not save the report (${e instanceof Error ? e.message : String(e)})`);
			}
		});
		return this.writing;
	}
}

function withIgnored<T extends { readonly ignored?: true }>(finding: T, ignored: boolean): T {
	if (ignored) {
		return { ...finding, ignored: true };
	}
	const { ignored: _removed, ...rest } = finding;
	return rest as T;
}

function isStoredState(value: unknown): value is IStoredState {
	if (typeof value !== 'object' || value === null) {
		return false;
	}
	const v = value as { version?: unknown; ignored?: unknown; report?: unknown };
	return v.version === 1 && Array.isArray(v.ignored) && v.ignored.every(id => typeof id === 'string')
		&& (v.report === undefined || (typeof v.report === 'object' && v.report !== null && Array.isArray((v.report as { findings?: unknown }).findings)));
}
