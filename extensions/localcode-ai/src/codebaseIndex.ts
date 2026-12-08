/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { chunkEmbeddingText, chunkFile, skipReason } from './models/chunker';
import { Bm25Index, ChunkMeta, FileRecord, SearchHit, VectorStore, fuseResults } from './models/codeIndex';
import { embed, listEmbeddingModels } from './models/embeddingClient';
import { EMBEDDING_CATALOG, EmbeddingSpec, embeddingEndpointAllowed, formatForEmbedding, maxChunkChars, specFor } from './models/embeddingModels';
import { LocalEndpoint } from './models/localModels';
import { EndpointConfig, ModelRegistry } from './models/modelDiscovery';
import { PowerMonitor } from './powerMonitor';

export type IndexState = 'off' | 'noModel' | 'indexing' | 'paused' | 'ready' | 'error';

const CHUNKER_VERSION = 1;
const BATCH = 32;
const DEFAULT_EXCLUDES = ['node_modules', '.git', 'dist', 'out', 'build', 'target', '.next', '.nuxt', 'vendor', '__pycache__', '.venv', 'venv', '.gradle', 'coverage', '.cache', 'Pods', 'DerivedData', '.localcode'];

interface SavedIndex {
	version: 1;
	model: string;
	dims: number;
	chunkerVersion: number;
	files: Record<string, FileRecord>;
	metas: (ChunkMeta | null)[];
}

let current: CodebaseIndexer | undefined;

/** The workspace's codebase index, once created. */
export function codebaseIndexer(): CodebaseIndexer | undefined {
	return current;
}

function cfg(): vscode.WorkspaceConfiguration {
	return vscode.workspace.getConfiguration('localcode.codebase');
}

/**
 * Indexes the workspace with a local embedding model for codebase search: chunks files at
 * declarations, embeds new or changed chunks in the background (paused while saving power or while
 * a chat request runs), keeps a keyword index next to the vectors, and updates on file changes.
 */
export class CodebaseIndexer implements vscode.Disposable {
	private state_: IndexState = 'off';
	private detail = '';
	private progress = 0;
	private endpoint: LocalEndpoint | undefined;
	private spec: EmbeddingSpec | undefined;
	private store: VectorStore | undefined;
	private metas: (ChunkMeta | null)[] = [];
	private byHash = new Map<string, number>();
	private files = new Map<string, FileRecord>();
	private bm25 = new Bm25Index();
	private readonly queue = new Set<string>();
	private running = false;
	private paused = false;
	private holds = 0;
	private cancel: vscode.CancellationTokenSource | undefined;
	private saveTimer: ReturnType<typeof setTimeout> | undefined;
	private queueTimer: ReturnType<typeof setTimeout> | undefined;
	private readonly disposables: vscode.Disposable[] = [];
	private readonly status = vscode.window.createStatusBarItem('localcode.codebase', vscode.StatusBarAlignment.Right, 97);
	private readonly changed = new vscode.EventEmitter<void>();
	readonly onDidChange = this.changed.event;

	constructor(private readonly context: vscode.ExtensionContext, private readonly power: PowerMonitor, private readonly log: vscode.LogOutputChannel) {
		current = this;
		this.status.name = 'LocalCode Codebase Index';
		this.status.command = 'localcode.codebase.menu';
		const watcher = vscode.workspace.createFileSystemWatcher('**/*');
		this.disposables.push(
			watcher,
			watcher.onDidChange(u => this.enqueue(u)),
			watcher.onDidCreate(u => this.enqueue(u)),
			watcher.onDidDelete(u => this.enqueue(u)),
			vscode.workspace.onDidChangeConfiguration(e => {
				if (e.affectsConfiguration('localcode.codebase')) {
					void this.restart();
				}
			}),
			power.onDidChange(() => !power.policy.lowPower && this.kick()),
		);
		setTimeout(() => void this.restart(), 10_000);
	}

	get state(): IndexState {
		return this.state_;
	}

	get ready(): boolean {
		return (this.state_ === 'ready' || this.state_ === 'indexing' || this.state_ === 'paused') && !!this.store?.size;
	}

	stats(): { state: IndexState; detail: string; model?: string; files: number; chunks: number; progress: number } {
		return { state: this.state_, detail: this.detail, model: this.spec?.name, files: this.files.size, chunks: this.metas.filter(Boolean).length, progress: this.progress };
	}

	private setState(state: IndexState, detail = ''): void {
		this.state_ = state;
		this.detail = detail;
		const text: Record<IndexState, string> = {
			off: '', noModel: '$(warning) Codebase index: no model', indexing: `$(sync~spin) Indexing ${Math.round(this.progress * 100)}%`,
			paused: '$(debug-pause) Indexing paused', ready: '', error: '$(error) Codebase index',
		};
		this.status.text = text[state];
		this.status.tooltip = detail || undefined;
		if (text[state]) {
			this.status.show();
		} else {
			this.status.hide();
		}
		this.changed.fire();
	}

	/** Pauses indexing while `work` runs (so the chat model and the embedding model don't compete). */
	hold<T>(work: Thenable<T>): Thenable<T> {
		this.holds++;
		const release = () => { this.holds--; this.kick(); };
		work.then(release, release);
		return work;
	}

	private storageDir(): string | undefined {
		return this.context.storageUri ? path.join(this.context.storageUri.fsPath, 'codebase') : undefined;
	}

	private folders(): vscode.WorkspaceFolder[] {
		return (vscode.workspace.workspaceFolders ?? []).filter(f => f.uri.scheme === 'file');
	}

	/** Picks the embedding model and endpoint, loads the saved index and starts indexing. */
	async restart(): Promise<void> {
		this.cancel?.cancel();
		if (!cfg().get<boolean>('enabled', true) || !this.folders().length || !this.storageDir()) {
			this.setState('off');
			return;
		}
		const found = await this.findModel();
		if (!found) {
			this.setState('noModel', 'No embedding model installed. Run "LocalCode: Set Up Codebase Search" to install one (nomic-embed-text, 274 MB).');
			return;
		}
		this.endpoint = found.endpoint;
		const spec = { ...specFor(found.model), name: found.model };
		if (this.spec?.name !== spec.name) {
			this.reset();
		}
		this.spec = spec;
		if (!this.store) {
			this.load();
		}
		this.log.info(`Codebase index: ${spec.name} at ${found.endpoint.label}`);
		for (const folder of this.folders()) {
			for (const uri of await vscode.workspace.findFiles(new vscode.RelativePattern(folder, '**/*'), this.excludeGlob(), cfg().get<number>('maxFiles', 5000))) {
				this.queue.add(uri.fsPath);
			}
		}
		// Files that no longer exist are removed.
		for (const p of this.files.keys()) {
			if (!fs.existsSync(p)) {
				this.queue.add(p);
			}
		}
		this.kick();
	}

	private excludeGlob(): string {
		const extra = cfg().get<string[]>('exclude', []).filter(g => /^[\w*?./{},\-[\]!]+$/.test(g));
		return `{${[...DEFAULT_EXCLUDES.map(d => `**/${d}/**`), ...extra].join(',')}}`;
	}

	private async findModel(): Promise<{ endpoint: LocalEndpoint; model: string } | undefined> {
		const conf = vscode.workspace.getConfiguration('localcode');
		const endpoints = ModelRegistry.resolveEndpoints(conf.get<EndpointConfig[]>('endpoints', []), conf.get<boolean>('autoDetect', true));
		const allowRemote = cfg().get<boolean>('allowRemoteEndpoint', false);
		const wanted = cfg().get<string>('embeddingModel', '').trim();
		for (const endpoint of endpoints.filter(e => embeddingEndpointAllowed(e, allowRemote))) {
			const models = await listEmbeddingModels(endpoint, fetch, AbortSignal.timeout(3000));
			const pick = wanted
				? models.find(m => m === wanted || m.replace(/:latest$/, '') === wanted)
				: EMBEDDING_CATALOG.map(s => models.find(m => s.match.test(m))).find(Boolean) ?? models[0];
			if (pick) {
				return { endpoint, model: pick };
			}
		}
		return undefined;
	}

	private reset(): void {
		this.store = undefined;
		this.metas = [];
		this.byHash.clear();
		this.files.clear();
		this.bm25 = new Bm25Index();
	}

	private load(): void {
		const dir = this.storageDir();
		if (!dir || !this.spec) {
			return;
		}
		try {
			const saved = JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8')) as SavedIndex;
			if (saved.version !== 1 || saved.model !== this.spec.name || saved.chunkerVersion !== CHUNKER_VERSION) {
				return;
			}
			const store = VectorStore.deserialize(fs.readFileSync(path.join(dir, 'vectors.bin')));
			if (store.size !== saved.metas.length) {
				return;
			}
			this.store = store;
			this.metas = saved.metas;
			this.files = new Map(Object.entries(saved.files));
			this.metas.forEach((m, id) => m && this.byHash.set(m.hash, id));
			// The keyword index isn't saved: rebuild it from the files in the background.
			setTimeout(() => this.rebuildKeywords(), 2000);
			this.log.info(`Codebase index loaded: ${this.files.size} files, ${this.byHash.size} chunks`);
		} catch {
			// no saved index (or a damaged one): build a new one
		}
	}

	private rebuildKeywords(): void {
		for (const [file] of this.files) {
			try {
				const content = fs.readFileSync(file, 'utf8');
				for (const chunk of chunkFile(file, content, maxChunkChars(this.spec!))) {
					const id = this.byHash.get(chunk.hash);
					if (id !== undefined) {
						this.bm25.add(id, `${this.relative(file)} ${chunk.symbol ?? ''} ${chunk.text}`);
					}
				}
			} catch {
				// file changed or vanished: the watcher re-indexes it
			}
		}
	}

	private scheduleSave(): void {
		if (this.saveTimer) {
			clearTimeout(this.saveTimer);
		}
		this.saveTimer = setTimeout(() => this.save(), 30_000);
	}

	private save(): void {
		const dir = this.storageDir();
		if (!dir || !this.store || !this.spec) {
			return;
		}
		// Compact when more than a fifth of the chunks were removed.
		const dead = this.metas.filter(m => !m).length;
		if (dead > this.metas.length / 5) {
			const store = new VectorStore(this.store.dims);
			const metas: ChunkMeta[] = [];
			const bm = new Bm25Index();
			this.metas.forEach((m, id) => {
				if (m) {
					store.add(this.store!.vector(id));
					metas.push(m);
				}
			});
			this.store = store;
			this.metas = metas;
			this.byHash = new Map(metas.map((m, id) => [m.hash, id]));
			this.bm25 = bm;
			setTimeout(() => this.rebuildKeywords(), 0);
		}
		fs.mkdirSync(dir, { recursive: true });
		const index: SavedIndex = { version: 1, model: this.spec.name, dims: this.store.dims, chunkerVersion: CHUNKER_VERSION, files: Object.fromEntries(this.files), metas: this.metas };
		fs.writeFileSync(path.join(dir, 'vectors.bin.tmp'), this.store.serialize());
		fs.writeFileSync(path.join(dir, 'index.json.tmp'), JSON.stringify(index));
		fs.renameSync(path.join(dir, 'vectors.bin.tmp'), path.join(dir, 'vectors.bin'));
		fs.renameSync(path.join(dir, 'index.json.tmp'), path.join(dir, 'index.json'));
	}

	private enqueue(uri: vscode.Uri): void {
		if (uri.scheme !== 'file' || this.state_ === 'off' || this.state_ === 'noModel' || DEFAULT_EXCLUDES.some(d => uri.path.includes(`/${d}/`))) {
			return;
		}
		this.queue.add(uri.fsPath);
		if (this.queueTimer) {
			clearTimeout(this.queueTimer);
		}
		this.queueTimer = setTimeout(() => this.kick(), 2000);
	}

	pause(paused: boolean): void {
		this.paused = paused;
		if (paused) {
			this.setState('paused', 'Paused. Resume from the status bar or LocalCode Settings.');
		} else {
			this.kick();
		}
	}

	async rebuild(): Promise<void> {
		this.cancel?.cancel();
		this.reset();
		const dir = this.storageDir();
		if (dir) {
			fs.rmSync(dir, { recursive: true, force: true });
		}
		await this.restart();
	}

	private kick(): void {
		if (this.running || !this.spec || !this.endpoint || this.paused || !this.queue.size) {
			if (!this.running && this.spec && !this.queue.size && this.state_ !== 'paused') {
				this.progress = 1;
				this.setState('ready', `${this.files.size} files indexed with ${this.spec.name}`);
			}
			return;
		}
		void this.work();
	}

	private async work(): Promise<void> {
		this.running = true;
		const cancel = this.cancel = new vscode.CancellationTokenSource();
		const total = this.queue.size;
		const maxBytes = cfg().get<number>('maxFileSizeKB', 512) * 1024;
		let done = 0;
		try {
			while (this.queue.size && !cancel.token.isCancellationRequested) {
				// Saving power: only small update batches; while chatting: wait.
				if (this.holds > 0 || this.paused) {
					break;
				}
				if (this.power.policy.lowPower && total > 50) {
					this.setState('paused', 'Paused while saving power (on battery). Indexing continues when plugged in.');
					break;
				}
				const batch: { file: string; metas: ChunkMeta[]; texts: string[] }[] = [];
				let inputs = 0;
				while (this.queue.size && inputs < BATCH) {
					const file = this.queue.values().next().value!;
					this.queue.delete(file);
					done++;
					const prepared = this.prepare(file, maxBytes);
					if (prepared) {
						batch.push(prepared);
						inputs += prepared.texts.length;
					}
				}
				const texts = batch.flatMap(b => b.texts);
				const vectors = texts.length ? await embed(this.endpoint!, this.spec!.name, texts.map(t => formatForEmbedding(this.spec!, 'doc', t)), fetch, { keepAlive: '1m', ctxTokens: this.spec!.ctxTokens, signal: AbortSignal.timeout(120_000) }) : [];
				let v = 0;
				for (const b of batch) {
					for (const meta of b.metas) {
						// One vector per chunk sent, even when an identical chunk was just added.
						const vector = vectors[v++];
						if (!this.byHash.has(meta.hash)) {
							if (!this.store) {
								this.store = new VectorStore(vector.length);
							}
							const id = this.store.add(vector);
							this.metas[id] = meta;
							this.byHash.set(meta.hash, id);
						}
					}
				}
				this.progress = total ? done / total : 1;
				this.setState('indexing', `Indexing with ${this.spec!.name}: ${done} of ${total} files`);
				this.scheduleSave();
				await new Promise(r => setTimeout(r, this.power.policy.lowPower ? 2000 : 0));
			}
		} catch (e) {
			const message = e instanceof Error ? e.message : String(e);
			this.log.warn(`Codebase index: ${message}`);
			this.setState('error', `Indexing stopped: ${message}`);
		} finally {
			this.running = false;
			if (this.state_ !== 'error' && this.state_ !== 'paused') {
				this.kick();
			}
		}
	}

	/** Chunks one changed file; returns the chunks that still need embeddings (or removes a deleted file). */
	private prepare(file: string, maxBytes: number): { file: string; metas: ChunkMeta[]; texts: string[] } | undefined {
		let stat: fs.Stats | undefined;
		try {
			stat = fs.statSync(file);
		} catch {
			stat = undefined;
		}
		const old = this.files.get(file);
		if (!stat || !stat.isFile()) {
			if (old) {
				this.drop(file, old);
			}
			return undefined;
		}
		if (old && old.mtime === stat.mtimeMs && old.size === stat.size) {
			return undefined;
		}
		let bytes: Buffer;
		try {
			bytes = fs.readFileSync(file);
		} catch {
			return undefined;
		}
		if (skipReason(file, bytes, maxBytes)) {
			if (old) {
				this.drop(file, old);
			}
			return undefined;
		}
		const rel = this.relative(file);
		const chunks = chunkFile(file, bytes.toString('utf8'), maxChunkChars(this.spec!));
		if (old) {
			// Chunks that disappeared are removed; unchanged ones keep their vectors.
			const keep = new Set(chunks.map(c => c.hash));
			for (const hash of old.chunks.filter(h => !keep.has(h))) {
				this.forget(hash);
			}
		}
		this.files.set(file, { mtime: stat.mtimeMs, size: stat.size, chunks: chunks.map(c => c.hash) });
		const metas: ChunkMeta[] = [];
		const texts: string[] = [];
		for (const chunk of chunks) {
			const meta: ChunkMeta = { path: file, startLine: chunk.startLine, endLine: chunk.endLine, ...(chunk.symbol ? { symbol: chunk.symbol } : {}), hash: chunk.hash };
			const existing = this.byHash.get(chunk.hash);
			if (existing !== undefined) {
				this.metas[existing] = meta;
			} else {
				metas.push(meta);
				texts.push(chunkEmbeddingText(rel, chunk, maxChunkChars(this.spec!)));
			}
		}
		// Keyword index for all chunks of the file (new ones get their id after embedding).
		setTimeout(() => {
			for (const chunk of chunks) {
				const id = this.byHash.get(chunk.hash);
				if (id !== undefined) {
					this.bm25.add(id, `${rel} ${chunk.symbol ?? ''} ${chunk.text}`);
				}
			}
		}, 0);
		return { file, metas, texts };
	}

	private drop(file: string, record: FileRecord): void {
		record.chunks.forEach(h => this.forget(h));
		this.files.delete(file);
	}

	private forget(hash: string): void {
		const id = this.byHash.get(hash);
		if (id !== undefined) {
			this.metas[id] = null;
			this.byHash.delete(hash);
			this.bm25.remove(id);
		}
	}

	private relative(file: string): string {
		return vscode.workspace.asRelativePath(file, (vscode.workspace.workspaceFolders?.length ?? 0) > 1);
	}

	/** Code chunks relevant to a question, by meaning and keywords. */
	async search(query: string, limit = 8, token?: vscode.CancellationToken): Promise<SearchHit[]> {
		if (!this.ready || !this.store || !this.spec || !this.endpoint) {
			return [];
		}
		let vectorHits: { id: number; score: number }[] = [];
		try {
			const [q] = await embed(this.endpoint, this.spec.name, [formatForEmbedding(this.spec, 'query', query)], fetch, { keepAlive: '5m', signal: AbortSignal.timeout(token?.isCancellationRequested ? 1 : 4000) });
			vectorHits = this.store.search(q, 50, id => !!this.metas[id]);
		} catch (e) {
			// The embedding model is slow to load: keywords only this time.
			this.log.info(`Codebase search without vectors: ${e instanceof Error ? e.message : String(e)}`);
		}
		const keywordHits = this.bm25.search(query, 50);
		return fuseResults(vectorHits, keywordHits, id => this.metas[id] ?? undefined, query, { limit, vecWeight: this.spec.vecWeight, bm25Weight: this.spec.bm25Weight });
	}

	/** Search results as prompt text (current file contents, within a character budget). */
	async contextFor(query: string, budgetChars: number, limit: number, token?: vscode.CancellationToken): Promise<{ text: string; hits: SearchHit[] }> {
		const hits = await this.search(query, limit, token);
		const parts: string[] = [];
		let used = 0;
		const kept: SearchHit[] = [];
		for (const hit of hits) {
			let lines: string[];
			try {
				lines = fs.readFileSync(hit.meta.path, 'utf8').split(/\r?\n/);
			} catch {
				continue;
			}
			const start = Math.max(1, hit.meta.startLine);
			const end = Math.min(lines.length, hit.meta.endLine);
			const lang = path.extname(hit.meta.path).slice(1);
			const block = `${this.relative(hit.meta.path)}:${start}-${end}${hit.meta.symbol ? ` (${hit.meta.symbol})` : ''}\n\`\`\`${lang}\n${lines.slice(start - 1, end).join('\n')}\n\`\`\``;
			if (used + block.length > budgetChars && kept.length) {
				break;
			}
			parts.push(block.slice(0, budgetChars));
			used += block.length;
			kept.push(hit);
		}
		return { text: parts.join('\n\n'), hits: kept };
	}

	dispose(): void {
		this.cancel?.cancel();
		if (this.saveTimer) {
			clearTimeout(this.saveTimer);
			this.save();
		}
		this.status.dispose();
		this.changed.dispose();
		this.disposables.forEach(d => d.dispose());
		if (current === this) {
			current = undefined;
		}
	}
}

/** `localcode_codebaseSearch` (#codebase): code relevant to a question, found by meaning. */
export class CodebaseSearchTool implements vscode.LanguageModelTool<{ query: string; maxResults?: number }> {
	async invoke(options: vscode.LanguageModelToolInvocationOptions<{ query: string; maxResults?: number }>, token: vscode.CancellationToken): Promise<vscode.LanguageModelToolResult> {
		const indexer = codebaseIndexer();
		const query = typeof options.input.query === 'string' ? options.input.query : '';
		let text: string;
		if (!indexer?.ready) {
			text = indexer?.state === 'noModel' ? 'Codebase search is not set up (no embedding model). Use localcode_searchText instead.' : `The codebase index is not ready yet (${Math.round((indexer?.stats().progress ?? 0) * 100)}%). Use localcode_searchText instead.`;
		} else {
			const result = await indexer.contextFor(query, 6000, Math.max(1, Math.min(12, options.input.maxResults ?? 8)), token);
			text = result.text || `Nothing in the codebase matches "${query}". Try other words or localcode_searchText.`;
		}
		return new vscode.LanguageModelToolResult([new vscode.LanguageModelTextPart(text)]);
	}
}
