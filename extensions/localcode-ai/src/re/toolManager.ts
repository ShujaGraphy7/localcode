/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import * as cp from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { PlatformKey, ToolEntry, ToolManifest, compareVersions, formatDownloadSize, installOrder, parseDetectedVersion, platformKey, selectAsset, validateManifest } from '../models/reTools/manifest';
import { download, extract, postInstall } from './install';

export type ToolState = 'installed' | 'system' | 'update' | 'missing' | 'unavailable';

export interface ToolStatus {
	readonly id: string;
	readonly label: string;
	readonly group: ToolEntry['group'];
	readonly description: string;
	readonly state: ToolState;
	/** Installed or detected version. */
	readonly version?: string;
	/** Version LocalCode would install. */
	readonly latest: string;
	/** Download size of the tool and the dependencies it still needs. */
	readonly downloadBytes?: number;
	readonly reason?: string;
	readonly homepage: string;
	readonly license: string;
}

/** Where a tool's programs are, ready to run. */
export interface ResolvedTool {
	readonly bins: Readonly<Record<string, string>>;
	readonly env: Readonly<Record<string, string>>;
	readonly dir?: string;
	readonly fromSystem: boolean;
	/** `node`: run the programs with runNodeScript (LocalCode's own Node runtime), not runTool. */
	readonly runWith?: 'node';
}

interface Receipt { version: string; url: string; installedAt: number; bytes: number }

/** Thrown by engines when a tool is not installed; the chat shows an Install button. */
export class ToolMissingError extends Error {
	constructor(readonly toolId: string, readonly label: string, readonly size: string | undefined) {
		super(`${label} is not installed. Install it from LocalCode Settings → Reverse Engineering${size ? ` (${size})` : ''}, then ask again.`);
		this.name = 'ToolMissingError';
	}
}

/**
 * Downloads, installs, finds and removes the reverse-engineering tools listed in `re-tools.json`.
 * Nothing is downloaded without the user choosing Install; tools already on the PATH are used.
 */
export class ReToolManager implements vscode.Disposable {
	readonly manifest: ToolManifest;
	private readonly root: string;
	private readonly key: PlatformKey | undefined = platformKey(process.platform, process.arch);
	private readonly systemCache = new Map<string, Promise<{ path: string; version: string } | undefined>>();
	private rosetta: boolean | undefined;
	private job: { id: string; abort: AbortController } | undefined;
	private readonly status = vscode.window.createStatusBarItem('localcode.reTools', vscode.StatusBarAlignment.Right, 98);
	private readonly changed = new vscode.EventEmitter<void>();
	readonly onDidChange = this.changed.event;

	constructor(context: vscode.ExtensionContext, private readonly log: vscode.LogOutputChannel) {
		this.manifest = JSON.parse(fs.readFileSync(path.join(context.extensionPath, 're-tools.json'), 'utf8')) as ToolManifest;
		const problems = validateManifest(this.manifest);
		if (problems.length) {
			log.error(`re-tools.json: ${problems.join('; ')}`);
		}
		this.root = path.join(context.globalStorageUri.fsPath, 'tools');
		this.status.name = 'LocalCode Tool Download';
	}

	/** The folder downloaded tools are installed in (the only place runNodeScript runs scripts from). */
	get toolsFolder(): string {
		return this.root;
	}

	private config(): vscode.WorkspaceConfiguration {
		return vscode.workspace.getConfiguration('localcode.re');
	}

	private hasRosetta(): boolean {
		if (this.rosetta === undefined) {
			this.rosetta = process.platform === 'darwin' && process.arch === 'arm64' && (() => {
				try {
					cp.execFileSync('/usr/bin/arch', ['-x86_64', '/usr/bin/true'], { timeout: 5000, stdio: 'ignore' });
					return true;
				} catch {
					return false;
				}
			})();
		}
		return this.rosetta;
	}

	private receipt(id: string): Receipt | undefined {
		const tool = this.manifest.tools[id];
		const dirs = fs.existsSync(path.join(this.root, id)) ? fs.readdirSync(path.join(this.root, id)).filter(v => !v.startsWith('.')) : [];
		// The manifest's version first, then any older one (an update is available).
		for (const version of [tool.version, ...dirs.filter(v => v !== tool.version)]) {
			const file = path.join(this.root, id, version, 'receipt.json');
			if (fs.existsSync(file)) {
				try {
					return JSON.parse(fs.readFileSync(file, 'utf8')) as Receipt;
				} catch {
					// a broken receipt: treat as not installed
				}
			}
		}
		return undefined;
	}

	/** A copy of the tool already on the computer (PATH or a configured path) with a good enough version. */
	private findSystem(id: string): Promise<{ path: string; version: string } | undefined> {
		let found = this.systemCache.get(id);
		if (!found) {
			found = this.detectSystem(id);
			this.systemCache.set(id, found);
		}
		return found;
	}

	private async detectSystem(id: string): Promise<{ path: string; version: string } | undefined> {
		const tool = this.manifest.tools[id];
		const detect = tool.detect;
		if (!detect) {
			return undefined;
		}
		const configured = this.config().get<Record<string, string>>('toolPaths', {})[id];
		const candidates = configured ? [configured] : this.config().get<boolean>('preferSystemTools', true) ? findOnPath(detect.bin) : [];
		for (const candidate of candidates) {
			try {
				const output = await new Promise<string>((resolve, reject) => cp.execFile(candidate, [...detect.args], { timeout: 5000, windowsHide: true, shell: false }, (err, stdout, stderr) => err && !stdout && !stderr ? reject(err) : resolve(`${stdout}\n${stderr}`)));
				const version = parseDetectedVersion(output, detect);
				if (version && (detect.min === '0' || compareVersions(version, detect.min) >= 0)) {
					return { path: candidate, version };
				}
			} catch {
				// not runnable: try the next one
			}
		}
		return undefined;
	}

	async getStatus(id: string): Promise<ToolStatus> {
		const tool = this.manifest.tools[id];
		const base = { id, label: tool.label, group: tool.group, description: tool.description, latest: tool.version, homepage: tool.homepage, license: tool.license };
		const receipt = this.receipt(id);
		if (receipt) {
			return { ...base, state: receipt.version === tool.version ? 'installed' : 'update', version: receipt.version, downloadBytes: receipt.version === tool.version ? undefined : this.downloadBytes(id) };
		}
		const system = await this.findSystem(id);
		if (system) {
			return { ...base, state: 'system', version: system.version };
		}
		const choice = selectAsset(tool, this.key, this.hasRosetta());
		if (choice.kind === 'unavailable') {
			return { ...base, state: 'unavailable', reason: choice.reason };
		}
		return { ...base, state: 'missing', downloadBytes: this.downloadBytes(id) };
	}

	async allStatuses(): Promise<ToolStatus[]> {
		return Promise.all(Object.keys(this.manifest.tools).map(id => this.getStatus(id)));
	}

	/** Bytes to download for a tool and its dependencies that aren't installed or on the PATH. */
	private downloadBytes(id: string): number {
		let total = 0;
		for (const tid of installOrder(this.manifest, id)) {
			if (tid !== id && this.receipt(tid)) {
				continue;
			}
			const choice = selectAsset(this.manifest.tools[tid], this.key, this.hasRosetta());
			if (choice.kind === 'asset') {
				total += choice.asset.size;
			}
		}
		return total;
	}

	/** The tool's programs, or a ToolMissingError (with the size to show on the Install button). */
	async resolve(id: string): Promise<ResolvedTool> {
		const tool = this.manifest.tools[id];
		if (!tool) {
			throw new Error(`Unknown tool ${id}`);
		}
		const os = process.platform === 'win32' ? 'win32' : 'darwin';
		const receipt = this.receipt(id);
		if (receipt) {
			const dir = path.join(this.root, id, receipt.version);
			const bins: Record<string, string> = {};
			for (const [name, paths] of Object.entries(tool.bins)) {
				if (paths[os]) {
					bins[name] = path.join(dir, paths[os]!);
				}
			}
			const env: Record<string, string> = {};
			for (const [k, v] of Object.entries(tool.env ?? {})) {
				env[k] = v.replace(/\{dir\}/g, dir);
			}
			return { bins, env, dir, fromSystem: false, ...(tool.runWith ? { runWith: tool.runWith } : {}) };
		}
		const system = await this.findSystem(id);
		if (system && tool.detect) {
			return { bins: systemBins(tool, system.path), env: {}, fromSystem: true };
		}
		const status = await this.getStatus(id);
		throw new ToolMissingError(id, tool.label, status.downloadBytes ? formatDownloadSize(status.downloadBytes) : undefined);
	}

	/** Installs a tool (and missing dependencies) after showing what will be downloaded. */
	async install(id: string, confirm = true): Promise<boolean> {
		const tool = this.manifest.tools[id];
		if (!tool) {
			return false;
		}
		if (this.job) {
			vscode.window.showInformationMessage(`Wait for ${this.manifest.tools[this.job.id]?.label ?? 'the current download'} to finish, or cancel it from the status bar.`);
			return false;
		}
		const status = await this.getStatus(id);
		if (status.state === 'unavailable') {
			vscode.window.showWarningMessage(`${tool.label}: ${status.reason}`);
			return false;
		}
		const steps: string[] = [];
		for (const tid of installOrder(this.manifest, id)) {
			const s = await this.getStatus(tid);
			if (s.state === 'missing' || s.state === 'update') {
				steps.push(tid);
			}
		}
		if (!steps.length) {
			vscode.window.showInformationMessage(`${tool.label} is already installed.`);
			return true;
		}
		if (confirm) {
			const total = this.downloadBytes(id);
			const items = steps.map(t => this.manifest.tools[t].label).join(', ');
			const choice = selectAsset(tool, this.key, this.hasRosetta());
			const from = new URL(choice.kind === 'asset' ? choice.asset.url : tool.homepage).host;
			const answer = await vscode.window.showInformationMessage(`Download ${items} (${formatDownloadSize(total)})?`, { modal: true, detail: `${tool.description}\n\nFrom: ${from}. License: ${tool.license}. Installed only for LocalCode, in its own folder.` }, 'Download');
			if (answer !== 'Download') {
				return false;
			}
		}
		const abort = new AbortController();
		this.job = { id, abort };
		try {
			for (const tid of steps) {
				await this.installOne(tid, abort.signal);
			}
			this.flash(`$(check) ${tool.label} installed`, 6000);
			return true;
		} catch (e) {
			const message = e instanceof Error ? e.message : String(e);
			if (abort.signal.aborted) {
				this.flash(`$(circle-slash) Download of ${tool.label} cancelled`, 5000);
			} else {
				this.log.error(`Installing ${tool.label} failed: ${message}`);
				this.flash(`$(error) Couldn't install ${tool.label}`, 8000);
				vscode.window.showErrorMessage(`Couldn't install ${tool.label}: ${message}`);
			}
			return false;
		} finally {
			this.job = undefined;
			this.systemCache.clear();
			this.changed.fire();
		}
	}

	private async installOne(id: string, signal: AbortSignal): Promise<void> {
		const tool = this.manifest.tools[id];
		const choice = selectAsset(tool, this.key, this.hasRosetta());
		if (choice.kind !== 'asset') {
			throw new Error(choice.kind === 'unavailable' ? choice.reason : 'No download');
		}
		const asset = choice.asset;
		const partial = path.join(this.root, '.partial');
		fs.mkdirSync(partial, { recursive: true });
		const archive = path.join(partial, `${id}-${tool.version}-${path.basename(new URL(asset.url).pathname)}`);
		const started = Date.now();
		this.progress(tool.label, 0, asset.size, started);
		if (!fs.existsSync(archive)) {
			await download(asset, archive, this.config().get<string>('downloadMirror') || undefined, signal, p => this.progress(tool.label, p.received, p.total, started));
		}
		this.statusText(`$(loading~spin) Unpacking ${tool.label}…`);
		const staging = path.join(this.root, id, `.staging-${Date.now()}`);
		const finalDir = path.join(this.root, id, tool.version);
		try {
			await extract(archive, asset, staging, os.tmpdir());
			const osKey = process.platform === 'win32' ? 'win32' : 'darwin';
			const bins = Object.values(tool.bins).map(p => p[osKey]).filter((p): p is string => !!p);
			for (const bin of bins) {
				if (!fs.existsSync(path.join(staging, bin))) {
					throw new Error(process.platform === 'win32'
						? `${bin} is missing after unpacking. Windows Defender or another antivirus may have quarantined it (security tools often flag reverse-engineering tools). See Troubleshooting in the LocalCode docs.`
						: `${bin} is missing after unpacking.`);
				}
			}
			await postInstall(staging, tool.postInstall ?? [], bins);
			const receipt: Receipt = { version: tool.version, url: asset.url, installedAt: Date.now(), bytes: asset.size };
			fs.writeFileSync(path.join(staging, 'receipt.json'), JSON.stringify(receipt, undefined, '\t'));
			// Replace an older version only now that the new one is complete.
			for (const old of fs.readdirSync(path.join(this.root, id)).filter(v => v !== path.basename(staging) && !v.startsWith('.'))) {
				fs.rmSync(path.join(this.root, id, old), { recursive: true, force: true });
			}
			fs.renameSync(staging, finalDir);
			fs.rmSync(archive, { force: true });
			this.log.info(`Installed ${tool.label} ${tool.version} (${choice.viaRosetta ? 'Intel build via Rosetta' : choice.key})`);
		} catch (e) {
			fs.rmSync(staging, { recursive: true, force: true });
			throw e;
		}
	}

	async remove(id: string): Promise<void> {
		const tool = this.manifest.tools[id];
		const dir = path.join(this.root, id);
		if (!tool || !fs.existsSync(dir)) {
			return;
		}
		const confirm = await vscode.window.showWarningMessage(`Remove ${tool.label}?`, { modal: true, detail: 'You can install it again later.' }, 'Remove');
		if (confirm !== 'Remove') {
			return;
		}
		fs.rmSync(dir, { recursive: true, force: true });
		this.systemCache.clear();
		this.changed.fire();
		this.flash(`$(trash) ${tool.label} removed`, 4000);
	}

	cancel(): void {
		this.job?.abort.abort();
	}

	/** "LocalCode: Reverse Engineering Tools": status of every tool, with Install/Update/Remove. */
	async showPicker(): Promise<void> {
		const statuses = await this.allStatuses();
		const icon: Record<ToolState, string> = { installed: '$(pass-filled)', system: '$(check)', update: '$(arrow-circle-up)', missing: '$(cloud-download)', unavailable: '$(circle-slash)' };
		const text: Record<ToolState, (s: ToolStatus) => string> = {
			installed: s => `installed ${s.version}`,
			system: s => `found on this computer (${s.version})`,
			update: s => `update ${s.version} → ${s.latest} (${formatDownloadSize(s.downloadBytes ?? 0)})`,
			missing: s => `${formatDownloadSize(s.downloadBytes ?? 0)}`,
			unavailable: () => 'not available here',
		};
		const items = statuses.filter(s => s.group !== 'runtime' && s.group !== 'rules').map(s => ({
			label: `${icon[s.state]} ${s.label}`,
			description: text[s.state](s),
			detail: s.state === 'unavailable' ? s.reason : s.description,
			status: s,
		}));
		const picked = await vscode.window.showQuickPick(items, { title: 'Reverse-engineering tools', placeHolder: 'Choose a tool to install, update or remove', matchOnDetail: true });
		if (!picked) {
			return;
		}
		const s = picked.status;
		if (s.state === 'missing' || s.state === 'update') {
			await this.install(s.id);
		} else if (s.state === 'installed') {
			await this.remove(s.id);
		} else if (s.state === 'unavailable' || s.state === 'system') {
			const open = 'Open Homepage';
			if (await vscode.window.showInformationMessage(s.state === 'system' ? `${s.label} ${s.version} is installed on this computer; LocalCode uses it.` : `${s.label}: ${s.reason}`, open) === open) {
				await vscode.env.openExternal(vscode.Uri.parse(s.homepage));
			}
		}
	}

	private progress(label: string, received: number, total: number, started: number): void {
		const percent = total ? Math.floor((received / total) * 100) : 0;
		const seconds = (Date.now() - started) / 1000;
		const speed = seconds > 1 ? received / seconds : 0;
		const eta = speed > 0 ? Math.round((total - received) / speed) : undefined;
		this.statusText(`$(cloud-download) ${label} ${percent}%`);
		const md = new vscode.MarkdownString(`**Downloading ${label}** — ${(received / 1e6).toFixed(1)} of ${(total / 1e6).toFixed(1)} MB${speed ? ` · ${(speed / 1e6).toFixed(2)} MB/s` : ''}${eta !== undefined ? ` · about ${eta > 90 ? `${Math.round(eta / 60)} min` : `${eta} s`} left` : ''}\n\n[Cancel](command:localcode.re.cancelDownload)`, true);
		md.isTrusted = { enabledCommands: ['localcode.re.cancelDownload'] };
		this.status.tooltip = md;
		this.status.command = 'localcode.re.cancelDownload';
	}

	private statusText(text: string): void {
		this.status.text = text;
		this.status.show();
	}

	private flash(text: string, ms: number): void {
		this.status.text = text;
		this.status.tooltip = undefined;
		this.status.command = 'localcode.re.tools';
		this.status.show();
		setTimeout(() => !this.job && this.status.hide(), ms);
	}

	dispose(): void {
		this.cancel();
		this.status.dispose();
		this.changed.dispose();
	}
}

/**
 * A copy found on the computer: the detected program, and its other programs from the same folder
 * (e.g. pycdas next to pycdc). A single-program tool uses the detected program for its one bin.
 */
function systemBins(tool: ToolEntry, detected: string): Record<string, string> {
	const names = Object.keys(tool.bins);
	const bins: Record<string, string> = { [tool.detect!.bin]: detected };
	const ext = path.extname(detected);
	for (const name of names) {
		if (bins[name]) {
			continue;
		}
		const sibling = path.join(path.dirname(detected), name + ext);
		if (fs.existsSync(sibling)) {
			bins[name] = sibling;
		} else if (names.length === 1) {
			bins[name] = detected;
		}
	}
	return bins;
}

/** Paths of a program on the PATH (and common install folders), with Windows extensions. */
export function findOnPath(bin: string): string[] {
	const dirs = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
	if (process.platform === 'darwin') {
		dirs.push('/opt/homebrew/bin', '/usr/local/bin');
	}
	const exts = process.platform === 'win32' ? (process.env.PATHEXT ?? '.EXE').split(';').filter(e => /^\.(exe|com)$/i.test(e)) : [''];
	const found: string[] = [];
	for (const dir of [...new Set(dirs)]) {
		for (const ext of exts) {
			const file = path.join(dir, bin + ext.toLowerCase());
			try {
				if (fs.statSync(file).isFile() && !found.includes(file)) {
					found.push(file);
				}
			} catch {
				// not here
			}
		}
	}
	return found;
}
