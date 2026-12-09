/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ModelFit, SystemInfo, deleteOllamaModel, pullOllamaModel, suggestModels } from './models/modelCatalog';
import { LocalModel } from './models/localModels';
import { LocalModelService } from './modelService';
import { IInstallOutcome, IInstallStatus } from './models/onboarding';
import { HUGGING_FACE_URL, HuggingFaceRepo, UNCENSORED_NOTE, UNCENSORED_QUERY, formatCount, listHuggingFaceQuants, parseHuggingFaceReference, searchHuggingFace, splitOnlyMessage, suggestQuants } from './models/huggingFace';

/** globalState key, set once the "install a local model" offer was shown. */
export const INSTALL_SUGGESTED_KEY = 'localcode.installSuggested';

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
	/** Opens the Hugging Face search, with this text. */
	readonly huggingFace?: string;
}

interface RepoPickItem extends vscode.QuickPickItem {
	readonly repo?: HuggingFaceRepo;
	/** Searches for this text instead of picking a repo. */
	readonly query?: string;
}

/** How long to wait after typing before searching Hugging Face. */
const SEARCH_DELAY = 350;
const SEARCH_TIMEOUT = 15_000;

function errorMessage(e: unknown): string {
	return e instanceof Error ? e.message : String(e);
}

/** Models LocalCode can delete: installed in an Ollama on this computer or network. */
function isDeletable(model: LocalModel): boolean {
	return model.endpoint.kind === 'ollama' && !model.endpoint.shared && !model.endpoint.online;
}

function sizeText(model: LocalModel): string | undefined {
	return model.sizeBytes ? `${(model.sizeBytes / 1e9).toFixed(1)} GB` : undefined;
}

/** Whether `name` is installed. Ollama keeps the case of `hf.co/...` names, but compare loosely. */
function isInstalled(installed: readonly string[], name: string): boolean {
	return installed.some(i => i.toLowerCase() === name.toLowerCase());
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
	/** What the status bar tooltip shows now, so it is only replaced when that changes. */
	private tooltipKey: string | undefined;
	/** The status bar menu while it is open; its title shows the live progress. */
	private progressPick: vscode.QuickPick<vscode.QuickPickItem & { cancel: boolean }> | undefined;

	constructor(private readonly service: LocalModelService, private readonly log: vscode.LogOutputChannel) {
		this.statusItem.name = 'LocalCode Model Download';
	}

	/** Whether Ollama runs; if not, explains how to get it. */
	private async ensureOllama(): Promise<boolean> {
		if (await ollamaRunning()) {
			return true;
		}
		const download = 'Download Ollama';
		const retry = 'Retry';
		const choice = await vscode.window.showWarningMessage(
			'LocalCode installs local models with Ollama, which is not running.',
			{ detail: 'Install Ollama (free) and start it, then try again. Models you install run entirely on this computer.' },
			download, retry);
		if (choice === download) {
			await vscode.env.openExternal(vscode.Uri.parse(OLLAMA_DOWNLOAD_URL));
		} else if (choice === retry) {
			return this.ensureOllama();
		}
		return false;
	}

	async pickAndInstall(): Promise<void> {
		if (!(await this.ensureOllama())) {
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
			{ label: '$(search) Search Hugging Face…', detail: 'Any GGUF model on huggingface.co, including fine-tunes. Paste a link or user/repo, or search.', huggingFace: '' },
			{ label: '$(unlock) Uncensored / abliterated models…', detail: 'Hugging Face models with their refusal training removed.', huggingFace: UNCENSORED_QUERY },
		];
		const picked = await vscode.window.showQuickPick(items, {
			title: `Install a free local model — ${describeSystem(system)}`,
			placeHolder: '★ marks the best model for this computer in each group',
			matchOnDetail: true,
		});
		if (!picked) {
			return;
		}
		if (picked.huggingFace !== undefined) {
			await this.pickFromHuggingFace(picked.huggingFace, false);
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

	/**
	 * "Install from Hugging Face": search GGUF repos (or paste a link), choose a quantization that
	 * suits this computer, and download it through Ollama as `hf.co/<user>/<repo>:<quant>`.
	 */
	async pickFromHuggingFace(query = '', checkOllama = true): Promise<void> {
		if (checkOllama && !(await this.ensureOllama())) {
			return;
		}
		const picked = await this.pickHuggingFaceRepo(query);
		if (picked) {
			await this.pickHuggingFaceQuant(picked.repo, picked.quant);
		}
	}

	private pickHuggingFaceRepo(initialQuery: string): Promise<{ repo: HuggingFaceRepo; quant?: string } | undefined> {
		return new Promise(resolve => {
			const disposables: vscode.Disposable[] = [];
			const pick = vscode.window.createQuickPick<RepoPickItem>();
			disposables.push(pick);
			pick.title = 'Install from Hugging Face';
			pick.placeholder = 'Search GGUF models, or paste a Hugging Face link or user/repo';
			pick.matchOnDescription = false;
			let timer: ReturnType<typeof setTimeout> | undefined;
			let search: AbortController | undefined;
			let done = false;
			const shortcuts: RepoPickItem[] = [
				{ label: '$(unlock) Uncensored / abliterated models', detail: UNCENSORED_NOTE, query: UNCENSORED_QUERY, alwaysShow: true },
				{ label: '$(code) Coding models', detail: 'Popular GGUF coding models.', query: 'coder', alwaysShow: true },
			];
			const repoItem = (repo: HuggingFaceRepo): RepoPickItem => ({
				label: repo.splitOnly ? `$(circle-slash) ${repo.id}` : repo.id,
				description: `$(cloud-download) ${formatCount(repo.downloads)}  $(heart) ${formatCount(repo.likes)}`,
				detail: [
					repo.splitOnly ? 'Split into several files: Ollama can\'t download it yet' : undefined,
					repo.uncensored ? 'Uncensored' : undefined,
					repo.gated ? 'Needs access approval on Hugging Face; Ollama may not be able to download it' : undefined,
					repo.lastModified ? `Updated ${repo.lastModified.slice(0, 10)}` : undefined,
				].filter(Boolean).join(' · '),
				repo,
				alwaysShow: true, // Hugging Face already filtered; the quick pick's own filter would hide matches
			});
			const run = (value: string) => {
				if (timer) {
					clearTimeout(timer);
				}
				search?.abort();
				search = undefined;
				if (!value.trim()) {
					pick.busy = false;
					pick.items = shortcuts;
					return;
				}
				pick.busy = true;
				timer = setTimeout(async () => {
					const abort = new AbortController();
					search = abort;
					try {
						const repos = await searchHuggingFace(value, fetch, AbortSignal.any([abort.signal, AbortSignal.timeout(SEARCH_TIMEOUT)]));
						if (!abort.signal.aborted) {
							pick.items = repos.length ? repos.map(repoItem) : [{ label: 'No GGUF models found', detail: 'Ollama runs GGUF files. Try other words, or look for a "GGUF" version of the model.', alwaysShow: true }];
						}
					} catch (e) {
						if (!abort.signal.aborted) {
							this.log.warn(`Hugging Face search failed: ${errorMessage(e)}`);
							pick.items = [{ label: `$(error) Couldn't search Hugging Face`, detail: errorMessage(e), alwaysShow: true }];
						}
					} finally {
						if (search === abort) {
							pick.busy = false;
						}
					}
				}, SEARCH_DELAY);
			};
			const finish = (result: { repo: HuggingFaceRepo; quant?: string } | undefined) => {
				if (!done) {
					done = true;
					resolve(result);
				}
				pick.hide();
			};
			disposables.push(
				pick.onDidChangeValue(run),
				pick.onDidAccept(() => {
					const item = pick.selectedItems[0];
					if (item?.query !== undefined) {
						pick.value = item.query;
						run(item.query);
					} else if (item?.repo) {
						finish({ repo: item.repo, quant: parseHuggingFaceReference(pick.value)?.quant });
					}
				}),
				pick.onDidHide(() => {
					if (timer) {
						clearTimeout(timer);
					}
					search?.abort();
					finish(undefined);
					vscode.Disposable.from(...disposables).dispose();
				}),
			);
			pick.value = initialQuery;
			run(initialQuery);
			pick.show();
		});
	}

	private async pickHuggingFaceQuant(repo: HuggingFaceRepo, preferredQuant: string | undefined): Promise<void> {
		const system = systemInfo();
		const pick = vscode.window.createQuickPick<ModelPickItem>();
		pick.title = `${repo.id} — choose a size (${describeSystem(system)})`;
		pick.placeholder = 'Smaller quantizations use less memory; larger ones answer a little better. ★ suits this computer best.';
		pick.busy = true;
		pick.matchOnDetail = true;
		pick.show();
		let listed;
		let installed: string[];
		try {
			[listed, installed] = await Promise.all([
				listHuggingFaceQuants(repo.id, fetch, AbortSignal.timeout(SEARCH_TIMEOUT)),
				installedOllamaModels(),
			]);
		} catch (e) {
			pick.dispose();
			this.log.warn(`Listing ${repo.id} failed: ${errorMessage(e)}`);
			vscode.window.showErrorMessage(`Couldn't list the files of ${repo.id}: ${errorMessage(e)}`);
			return;
		}
		const quants = listed.quants;
		if (!quants.length) {
			pick.dispose();
			const open = 'Open on Hugging Face';
			const message = listed.splitQuants.length ? splitOnlyMessage(repo.id, listed.splitQuants) : `${repo.id} has no GGUF model file Ollama can download.`;
			if (await vscode.window.showWarningMessage(message, { detail: 'Ollama downloads models that come as one .gguf file. Search for another upload of this model; many uploaders offer single-file sizes.' }, open) === open) {
				await vscode.env.openExternal(vscode.Uri.parse(`${HUGGING_FACE_URL}/${repo.id}`));
			}
			return;
		}
		const usable = (fit: ModelFit) => fit === 'fits' || fit === 'tight';
		const items = suggestQuants(quants, system).map((q): ModelPickItem => {
			const done = isInstalled(installed, q.ollamaName);
			return {
				label: `${done ? '$(check)' : q.recommended ? '$(star-full)' : usable(q.fit) ? '$(cloud-download)' : '$(circle-slash)'} ${q.quant}`,
				description: `${q.sizeGB.toFixed(1)} GB${done ? ' · installed' : q.recommended ? ' · recommended' : ''}`,
				detail: `${FIT_TEXT[q.fit]}.${repo.uncensored ? ` ${UNCENSORED_NOTE}` : ''}`,
				name: q.ollamaName,
				fit: q.fit,
				role: 'chat',
			};
		});
		pick.items = items;
		const preferred = items.find(i => preferredQuant && i.name?.endsWith(`:${preferredQuant}`)) ?? items.find(i => i.label.includes('$(star-full)'));
		if (preferred) {
			pick.activeItems = [preferred];
		}
		pick.busy = false;
		const listeners: vscode.Disposable[] = [];
		const picked = await new Promise<ModelPickItem | undefined>(resolve => {
			listeners.push(
				pick.onDidAccept(() => resolve(pick.selectedItems[0])),
				pick.onDidHide(() => resolve(undefined)),
			);
		});
		vscode.Disposable.from(...listeners, pick).dispose();
		if (!picked?.name) {
			return;
		}
		if (isInstalled(installed, picked.name)) {
			vscode.window.showInformationMessage(`${picked.name} is already installed.`);
			return;
		}
		if (picked.fit === 'too-large' || picked.fit === 'no-disk') {
			const anyway = 'Install Anyway';
			if (await vscode.window.showWarningMessage(`${picked.name}: ${FIT_TEXT[picked.fit]}.`, { modal: true, detail: 'It may not run, or may slow down the whole computer.' }, anyway) !== anyway) {
				return;
			}
		}
		await this.install(picked.name, 'chat');
	}

	/**
	 * "Delete Local Model": removes an Ollama model after a confirmation that says how much disk it
	 * frees and what uses it. Without `modelId`, asks which one. Only Ollama models can be deleted
	 * this way (other servers have no API for it; shared models belong to another computer).
	 */
	async deleteModel(modelId?: unknown): Promise<boolean> {
		await this.service.whenReady();
		const deletable = this.service.models.filter(isDeletable);
		let model = typeof modelId === 'string' ? deletable.find(m => m.id === modelId) ?? deletable.find(m => m.name === modelId) : undefined;
		if (!model) {
			if (!deletable.length) {
				vscode.window.showInformationMessage(this.service.models.length
					? 'Only models installed with Ollama can be deleted from LocalCode. Delete other models in the app that downloaded them, such as LM Studio.'
					: 'No local models are installed.');
				return false;
			}
			const tab = this.service.autocompleteModel();
			const picked = await vscode.window.showQuickPick(deletable.map(m => ({
				label: m.name,
				description: [sizeText(m), m.parameterSize, m.id === tab?.id ? 'Tab autocomplete model' : undefined].filter(Boolean).join(' · '),
				model: m,
			})), { title: 'Delete a local model', placeHolder: 'Choose the model to delete. You can install it again later.' });
			model = picked?.model;
		}
		if (!model) {
			return false;
		}
		if (this.download && this.download.name.toLowerCase() === model.name.toLowerCase()) {
			vscode.window.showWarningMessage(`${model.name} is downloading. Cancel the download first.`);
			return false;
		}

		const cfg = vscode.workspace.getConfiguration('localcode');
		const tabSetting = cfg.get<string>('autocomplete.model', '').trim();
		const usedForTab = tabSetting === model.name || tabSetting === model.id || this.service.autocompleteModel()?.id === model.id;
		const autoPool = cfg.get<string[]>('auto.localModels', []);
		const inAutoPool = autoPool.includes(model.name);
		const lastModel = this.service.models.filter(m => !m.endpoint.shared && !m.endpoint.online).length === 1;
		const notes = [
			`This removes it from Ollama${model.sizeBytes ? ` and frees about ${sizeText(model)} of disk space` : ''}. You can install it again later.`,
			usedForTab ? 'It is your Tab autocomplete model; LocalCode will pick another one.' : undefined,
			inAutoPool ? 'It is removed from the models Auto may use.' : undefined,
			lastModel ? 'It is your only local model: chat will need an online or shared model, or a new local model.' : undefined,
		].filter(Boolean).join('\n\n');
		const confirm = 'Delete';
		if (await vscode.window.showWarningMessage(`Delete ${model.name}?`, { modal: true, detail: notes }, confirm) !== confirm) {
			return false;
		}

		try {
			await deleteOllamaModel(model.endpoint.baseUrl, model.name, fetch, AbortSignal.timeout(30_000));
		} catch (e) {
			const message = e instanceof Error ? e.message : String(e);
			this.log.error(`Deleting ${model.name} failed: ${message}`);
			vscode.window.showErrorMessage(`Couldn't delete ${model.name}: ${message}`);
			return false;
		}
		this.log.info(`Deleted ${model.name}`);
		if (tabSetting === model.name || tabSetting === model.id) {
			await cfg.update('autocomplete.model', undefined, vscode.ConfigurationTarget.Global);
		}
		if (inAutoPool) {
			await cfg.update('auto.localModels', autoPool.filter(n => n !== model.name), vscode.ConfigurationTarget.Global);
		}
		await this.service.refresh();
		this.flash(`$(trash) ${model.name} deleted`, `**${model.name}** was deleted${model.sizeBytes ? `, freeing about ${sizeText(model)}` : ''}.`, 6000);
		return true;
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

	/**
	 * Clicking the status bar entry: the live size and speed (updated while open), with Cancel and
	 * Keep downloading. Asks without a dialog.
	 */
	async cancelWithConfirmation(): Promise<void> {
		const download = this.download;
		if (!download) {
			return;
		}
		const pick = vscode.window.createQuickPick<vscode.QuickPickItem & { cancel: boolean }>();
		pick.items = [
			{ label: '$(circle-slash) Cancel download', cancel: true },
			{ label: '$(cloud-download) Keep downloading', cancel: false },
		];
		this.progressPick = pick;
		this.updateProgressPick();
		const cancel = await new Promise<boolean>(resolve => {
			pick.onDidAccept(() => resolve(!!pick.selectedItems[0]?.cancel));
			pick.onDidHide(() => resolve(false));
			pick.show();
		});
		this.progressPick = undefined;
		pick.dispose();
		if (cancel && this.download === download) {
			this.cancel();
		}
	}

	/** Shows the current download's percentage, size and speed in the open status bar menu. */
	private updateProgressPick(): void {
		if (!this.progressPick || !this.current.name) {
			return;
		}
		const percent = this.current.fraction !== undefined ? ` — ${Math.floor(this.current.fraction * 100)}%` : '';
		this.progressPick.title = `Downloading ${this.current.name}${percent}`;
		this.progressPick.placeholder = this.current.detail;
	}

	cancel(): void {
		if (this.download && !this.download.cancelled) {
			this.download.cancelled = true;
			this.download.abort.abort();
			this.current = { state: 'cancelled', name: this.download.name, detail: 'Cancelling…' };
			this.showProgress(this.download.name, undefined, 'Cancelling…');
		}
	}

	/**
	 * The minimal status bar entry: icon, small bar and percentage. Its hover has Cancel and stays the
	 * same for each phase (starting, downloading, cancelling): changing a tooltip redraws an open
	 * hover, so live numbers there made it blink. Size and speed are in the click menu instead.
	 */
	private showProgress(name: string, fraction: number | undefined, detail: string): void {
		const percent = fraction !== undefined ? Math.floor(fraction * 100) : undefined;
		const cells = 8;
		const filled = percent !== undefined ? Math.round((percent / 100) * cells) : 0;
		const text = percent !== undefined ? `$(cloud-download) ${'▰'.repeat(filled)}${'▱'.repeat(cells - filled)} ${percent}%` : `$(loading~spin) ${detail}`;
		if (this.statusItem.text !== text) {
			this.statusItem.text = text;
		}
		const phase = this.download?.cancelled ? 'Cancelling…' : percent !== undefined ? 'Click for size and speed.' : detail;
		const tooltipKey = `${name}\n${phase}`;
		if (this.tooltipKey !== tooltipKey) {
			this.tooltipKey = tooltipKey;
			const tooltip = new vscode.MarkdownString(`**Installing ${name}**\n\n${phase}\n\n[Cancel download](command:localcode.cancelInstall)`, true);
			tooltip.isTrusted = { enabledCommands: ['localcode.cancelInstall'] };
			this.statusItem.tooltip = tooltip;
			this.statusItem.command = 'localcode.cancelInstallWithConfirmation';
		}
		this.statusItem.show();
		this.updateProgressPick();
	}

	/** Shows a result in the same status bar entry for a few seconds, then hides it. */
	private flash(text: string, tooltip: string, ms: number): void {
		const md = new vscode.MarkdownString(tooltip, true);
		md.isTrusted = { enabledCommands: ['localcode.useForTab', 'localcode.installModel'] };
		this.tooltipKey = undefined;
		this.progressPick?.hide();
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
		if (!vscode.workspace.getConfiguration('localcode').get<boolean>('localModels.suggestOnStartup', true) || context.globalState.get(INSTALL_SUGGESTED_KEY)) {
			return;
		}
		await this.service.whenReady();
		if (this.service.models.length) {
			return;
		}
		await context.globalState.update(INSTALL_SUGGESTED_KEY, true);
		const install = 'Choose a Model…';
		if (await vscode.window.showInformationMessage('No local models found. Install a free model that suits this computer, so LocalCode also works offline?', install) === install) {
			await this.pickAndInstall();
		}
	}
}
