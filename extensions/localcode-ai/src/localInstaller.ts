/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ModelFit, SystemInfo, pullOllamaModel, suggestModels } from './models/modelCatalog';
import { LocalModelService } from './modelService';
import { IInstallOutcome, IInstallStatus } from './models/onboarding';

const OLLAMA = 'http://127.0.0.1:11434';
const OLLAMA_DOWNLOAD_URL = 'https://ollama.com/download';

export function systemInfo(): SystemInfo {
	let freeDiskGB: number | undefined;
	try {
		const stat = fs.statfsSync(os.homedir());
		freeDiskGB = (stat.bavail * stat.bsize) / 1e9;
	} catch {
		// unknown
	}
	// Memory in GiB, as computers advertise it (an "18 GB" Mac reports 18 GiB).
	return { totalRamGB: os.totalmem() / 2 ** 30, freeDiskGB, appleSilicon: process.platform === 'darwin' && process.arch === 'arm64' };
}

function describeSystem(system: SystemInfo): string {
	const machine = process.platform === 'darwin' ? (system.appleSilicon ? 'this Mac (Apple silicon)' : 'this Mac') : process.platform === 'win32' ? 'this PC' : 'this computer';
	return `${machine}: ${Math.round(system.totalRamGB)} GB memory${system.freeDiskGB !== undefined ? `, ${Math.round(system.freeDiskGB)} GB free disk` : ''}`;
}

const FIT_TEXT: Record<ModelFit, string> = {
	'fits': 'Runs well on this computer',
	'tight': 'Fits, but may be slow and leave little memory for other apps',
	'too-large': 'Too large for this computer\'s memory',
	'no-disk': 'Not enough free disk space',
};

/** Whether Ollama answers on this computer. */
export async function ollamaRunning(): Promise<boolean> {
	try {
		return (await fetch(`${OLLAMA}/api/version`, { signal: AbortSignal.timeout(2000) })).ok;
	} catch {
		return false;
	}
}

/** Names of the models Ollama has installed (empty when Ollama is not running). */
export async function installedOllamaModels(): Promise<string[]> {
	try {
		const body = await (await fetch(`${OLLAMA}/api/tags`, { signal: AbortSignal.timeout(3000) })).json() as { models?: { name: string }[] };
		return (body.models ?? []).map(m => m.name);
	} catch {
		return [];
	}
}

/**
 * Bytes Ollama has downloaded into unfinished files, to confirm a cancelled download really stopped.
 * The data file is preallocated at full size, so progress is read from the small `-partial-N` files
 * that record each chunk's `Completed` bytes.
 */
function partialDownloadBytes(): number | undefined {
	const dir = path.join(process.env.OLLAMA_MODELS || path.join(os.homedir(), '.ollama', 'models'), 'blobs');
	try {
		let total = 0;
		for (const file of fs.readdirSync(dir)) {
			if (/-partial-\d+$/.test(file)) {
				try {
					total += (JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')) as { Completed?: number }).Completed ?? 0;
				} catch {
					// being rewritten right now
				}
			}
		}
		return total;
	} catch {
		return undefined; // Ollama keeps its files elsewhere (for example as a system service)
	}
}

interface ModelPickItem extends vscode.QuickPickItem {
	readonly name?: string;
	readonly fit?: ModelFit;
	readonly custom?: boolean;
	readonly role?: 'chat' | 'tab';
}

/**
 * "Install Local Model": suggests free models that suit this computer, then downloads the chosen
 * one through Ollama. Progress is a minimal status bar entry (hidden when nothing downloads) with
 * details and Cancel on hover, so it never covers the editor or chat.
 */
export class LocalModelInstaller implements vscode.Disposable {
	private download: { readonly name: string; readonly abort: AbortController; cancelled: boolean } | undefined;
	private readonly statusItem = vscode.window.createStatusBarItem('localcode.install', vscode.StatusBarAlignment.Right, 99);
	private hideTimer: ReturnType<typeof setTimeout> | undefined;
	private current: IInstallStatus = { state: 'idle' };

	constructor(private readonly service: LocalModelService, private readonly log: vscode.LogOutputChannel) {
		this.statusItem.name = 'LocalCode Model Download';
	}

	async pickAndInstall(): Promise<void> {
		if (!(await ollamaRunning())) {
			const download = 'Download Ollama';
			const retry = 'Retry';
			const choice = await vscode.window.showWarningMessage(
				'LocalCode installs local models with Ollama, which is not running.',
				{ detail: 'Install Ollama (free) and start it, then try again. Models you install run entirely on this computer.' },
				download, retry);
			if (choice === download) {
				await vscode.env.openExternal(vscode.Uri.parse(OLLAMA_DOWNLOAD_URL));
			} else if (choice === retry) {
				await this.pickAndInstall();
			}
			return;
		}
		const system = systemInfo();
		const installed = await installedOllamaModels();
		const suggestions = suggestModels(system, installed);
		const item = (s: typeof suggestions[number]): ModelPickItem => ({
			label: `${s.installed ? '$(check)' : s.recommended ? '$(star-full)' : s.fit === 'fits' || s.fit === 'tight' ? '$(cloud-download)' : '$(circle-slash)'} ${s.model.name}`,
			description: `${s.model.sizeGB.toFixed(1)} GB${s.installed ? ' · installed' : s.recommended ? ' · recommended' : ''}`,
			detail: `${s.model.note} ${FIT_TEXT[s.fit]}.`,
			name: s.model.name,
			fit: s.fit,
			role: s.model.role,
		});
		const usable = (fit: ModelFit) => fit === 'fits' || fit === 'tight';
		const items: ModelPickItem[] = [
			{ label: 'Chat and Agent models', kind: vscode.QuickPickItemKind.Separator },
			...suggestions.filter(s => s.model.role === 'chat' && usable(s.fit)).map(item),
			{ label: 'Tab autocomplete models', kind: vscode.QuickPickItemKind.Separator },
			...suggestions.filter(s => s.model.role === 'tab' && usable(s.fit)).map(item),
			{ label: 'Too large for this computer', kind: vscode.QuickPickItemKind.Separator },
			...suggestions.filter(s => !usable(s.fit)).map(item),
			{ label: '', kind: vscode.QuickPickItemKind.Separator },
			{ label: '$(edit) Another Ollama model…', detail: 'Type any model name from ollama.com/library, e.g. llama3.1:8b', custom: true },
		];
		const picked = await vscode.window.showQuickPick(items, {
			title: `Install a free local model — ${describeSystem(system)}`,
			placeHolder: '★ marks the best model for this computer in each group',
			matchOnDetail: true,
		});
		if (!picked) {
			return;
		}
		let name = picked.name;
		if (picked.custom) {
			name = (await vscode.window.showInputBox({
				title: 'Install an Ollama model',
				prompt: 'Model name and tag from ollama.com/library',
				placeHolder: 'llama3.1:8b',
				validateInput: v => /^[a-z0-9][\w.\-/]*(:[\w.\-]+)?$/i.test(v.trim()) ? undefined : 'Use a name like llama3.1:8b',
			}))?.trim();
		}
		if (!name) {
			return;
		}
		if (installed.includes(name)) {
			vscode.window.showInformationMessage(`${name} is already installed.`);
			return;
		}
		if (picked.fit === 'too-large' || picked.fit === 'no-disk') {
			const anyway = 'Install Anyway';
			if (await vscode.window.showWarningMessage(`${name}: ${FIT_TEXT[picked.fit]}.`, { modal: true, detail: 'It may not run, or may slow down the whole computer.' }, anyway) !== anyway) {
				return;
			}
		}
		await this.install(name, picked.role);
	}

	/** The live state of the current (or last) download. */
	status(): IInstallStatus {
		return { ...this.current };
	}

	/** Downloads a model; resolves when the download finished, failed or was cancelled. */
	async install(name: string, role: 'chat' | 'tab' | undefined): Promise<IInstallOutcome> {
		if (this.download) {
			if (this.download.cancelled) {
				this.flash('$(info) Checking a cancelled download', `Wait a moment: LocalCode is checking that the download of **${this.download.name}** stopped.`, 4000);
			} else {
				this.flash('$(info) A model is already downloading', `Wait for **${this.download.name}** to finish, or cancel it from the status bar.`, 4000);
			}
			return { kind: 'busy' };
		}
		const abort = new AbortController();
		this.download = { name, abort, cancelled: false };
		this.current = { state: 'downloading', name, detail: 'Starting…' };
		this.showProgress(name, undefined, 'Starting…');
		let lastBytes = 0;
		let lastTime = Date.now();
		let speed = 0;
		try {
			await pullOllamaModel(OLLAMA, name, fetch, abort.signal, p => {
				const now = Date.now();
				if (now - lastTime >= 1000) {
					speed = (p.completedBytes - lastBytes) / ((now - lastTime) / 1000);
					lastBytes = p.completedBytes;
					lastTime = now;
				}
				const gb = (b: number) => (b / 1e9).toFixed(2);
				const detail = p.fraction !== undefined && p.totalBytes
					? `${gb(p.completedBytes)} of ${gb(p.totalBytes)} GB${speed > 0 ? ` · ${(speed / 1e6).toFixed(1)} MB/s` : ''}`
					: p.status.replace(/^pulling manifest$/, 'Starting…').replace(/^verifying sha256 digest$/, 'Verifying…').replace(/^writing manifest$/, 'Finishing…');
				if (!this.download?.cancelled) {
					const verifying = /^(verifying sha256 digest|writing manifest|removing any unused layers|success)$/.test(p.status);
					this.current = { state: verifying ? 'verifying' : 'downloading', name, fraction: p.fraction ?? this.current.fraction, detail };
				}
				this.showProgress(name, p.fraction, detail);
			});
		} catch (e) {
			if (!this.download.cancelled) {
				const message = e instanceof Error ? e.message : `Installing ${name} failed.`;
				this.log.error(`Installing ${name} failed: ${message}`);
				this.download = undefined;
				this.current = { state: 'failed', name, error: message };
				this.flash(`$(error) Couldn't install ${name}`, message, 10_000);
				return { kind: 'failed', message };
			}
		}
		if (this.download.cancelled) {
			// The download stays marked as cancelling until the check ends, so a new install waits
			// (`busy`) instead of being overwritten by the check's result.
			try {
				return await this.confirmCancelled(name) ? { kind: 'installed' } : { kind: 'cancelled' };
			} finally {
				this.download = undefined;
			}
		}
		this.download = undefined;
		this.log.info(`Installed ${name}`);
		this.current = { state: 'done', name, fraction: 1 };
		await this.service.refresh();
		this.flash(`$(check) ${name} installed`, role === 'tab'
			? `**${name}** is installed. [Use it for Tab autocomplete](command:localcode.useForTab?${encodeURIComponent(JSON.stringify([name]))})`
			: `**${name}** is installed. Choose it in the chat model picker, or use Auto.`, 8000);
		return { kind: 'installed' };
	}

	/** Asks (without a dialog) whether to cancel the running download. */
	async cancelWithConfirmation(): Promise<void> {
		const download = this.download;
		if (!download) {
			return;
		}
		const picked = await vscode.window.showQuickPick([
			{ label: '$(circle-slash) Cancel download', cancel: true },
			{ label: '$(cloud-download) Keep downloading', cancel: false },
		], { title: `Downloading ${download.name}` });
		if (picked?.cancel) {
			this.cancel();
		}
	}

	cancel(): void {
		if (this.download && !this.download.cancelled) {
			this.download.cancelled = true;
			this.download.abort.abort();
			this.current = { state: 'cancelled', name: this.download.name, detail: 'Cancelling…' };
			this.showProgress(this.download.name, undefined, 'Cancelling…');
		}
	}

	/** The minimal status bar entry: icon, small bar and percentage; details and Cancel on hover. */
	private showProgress(name: string, fraction: number | undefined, detail: string): void {
		const percent = fraction !== undefined ? Math.floor(fraction * 100) : undefined;
		const cells = 8;
		const filled = percent !== undefined ? Math.round((percent / 100) * cells) : 0;
		this.statusItem.text = percent !== undefined ? `$(cloud-download) ${'▰'.repeat(filled)}${'▱'.repeat(cells - filled)} ${percent}%` : `$(loading~spin) ${detail}`;
		const tooltip = new vscode.MarkdownString(`**Installing ${name}**${percent !== undefined ? ` — ${percent}%` : ''}\n\n${detail}\n\n[Cancel download](command:localcode.cancelInstall)`, true);
		tooltip.isTrusted = { enabledCommands: ['localcode.cancelInstall'] };
		this.statusItem.tooltip = tooltip;
		this.statusItem.command = 'localcode.cancelInstallWithConfirmation';
		this.statusItem.show();
	}

	/** Shows a result in the same status bar entry for a few seconds, then hides it. */
	private flash(text: string, tooltip: string, ms: number): void {
		const md = new vscode.MarkdownString(tooltip, true);
		md.isTrusted = { enabledCommands: ['localcode.useForTab', 'localcode.installModel'] };
		this.statusItem.text = text;
		this.statusItem.tooltip = md;
		this.statusItem.command = undefined;
		this.statusItem.show();
		if (this.hideTimer) {
			clearTimeout(this.hideTimer);
		}
		this.hideTimer = setTimeout(() => !this.download && this.statusItem.hide(), ms);
	}

	/**
	 * Verifies a cancel: the download stopped (no more bytes arrive) and the model is not installed.
	 * Returns whether the model got installed anyway (it finished just before the cancel).
	 */
	private async confirmCancelled(name: string): Promise<boolean> {
		this.statusItem.text = '$(loading~spin) Checking the download stopped…';
		await new Promise(r => setTimeout(r, 1000)); // let writes already in flight land
		const before = partialDownloadBytes();
		await new Promise(r => setTimeout(r, 2500));
		const after = partialDownloadBytes();
		const stillGrowing = before !== undefined && after !== undefined && after > before;
		const installed = (await installedOllamaModels()).includes(name);
		this.log.info(`Cancel of ${name} verified: download ${stillGrowing ? 'still running' : 'stopped'}, ${installed ? 'installed' : 'not installed'}`);
		if (installed) {
			this.current = { state: 'done', name, fraction: 1 };
			await this.service.refresh();
			this.flash(`$(check) ${name} installed`, `**${name}** finished downloading just before you cancelled, so it is installed.`, 8000);
		} else if (stillGrowing) {
			this.current = { state: 'cancelled', name, detail: 'Ollama is still downloading. Quit and restart Ollama to stop it.' };
			this.flash('$(warning) Download still running', `Ollama is still downloading **${name}**. Quit and restart Ollama to stop it.`, 12_000);
		} else {
			this.current = { state: 'cancelled', name, detail: 'Download cancelled. Installing it again resumes where it stopped.' };
			this.flash('$(circle-slash) Download cancelled', `Download cancelled and stopped: **${name}** was not installed. The part already downloaded is kept, so installing it again resumes where it stopped.`, 6000);
		}
		return installed;
	}

	dispose(): void {
		this.cancel();
		if (this.hideTimer) {
			clearTimeout(this.hideTimer);
		}
		this.statusItem.dispose();
	}

	/** On startup with no local models: offer to install one that suits this computer. */
	async suggestIfNoModels(context: vscode.ExtensionContext): Promise<void> {
		if (!vscode.workspace.getConfiguration('localcode').get<boolean>('localModels.suggestOnStartup', true) || context.globalState.get('localcode.installSuggested')) {
			return;
		}
		await this.service.whenReady();
		if (this.service.models.length) {
			return;
		}
		await context.globalState.update('localcode.installSuggested', true);
		const install = 'Choose a Model…';
		if (await vscode.window.showInformationMessage('No local models found. Install a free model that suits this computer, so LocalCode also works offline?', install) === install) {
			await this.pickAndInstall();
		}
	}
}
