/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { promises as fs, readFileSync } from 'fs';
import * as path from 'path';
import { codebaseIndexer } from '../codebaseIndex';
import { rangeEntropy } from '../models/binary/entropy';
import { inspectBinary } from '../models/binary/summary';
import { IAutorunRef, checkAutorunFile, needsAutorunCheck } from '../models/project/autorunChecks';
import { binaryFinding, looksExecutableMagic } from '../models/project/binaries';
import { Dependency, countPrivate, dedupeDependencies, isDependencyFile, parseDependencyFile, summarizeEcosystems } from '../models/project/dependencies';
import { detectProject, findLockfiles, suggestTasks } from '../models/project/detect';
import { IFileScan, LOW_TRUST_PATH, combine, findingId, makeSnippet, scanFileText } from '../models/project/harmEngine';
import { IInventoryFile, IWalkFs, walkProject } from '../models/project/inventory';
import { parseJsonc } from '../models/project/jsonc';
import { IGetReportArgs, IProjectFinding, IProjectInfo, IProjectReport, IStartScanArgs, ISuggestedTask, ProjectPhaseId, ProjectSeverity, SEVERITY_ORDER, SkipReason } from '../models/project/projectReport';
import { applyIgnored, diffNew, findingCounts, fromScanFinding, mergeFindings } from '../models/project/report';
import { ScanSession, SessionAnswer } from '../models/project/scanSession';
import { scoreFindings } from '../models/project/score';
import { ITourContext, fileTree, pickKeyFiles, tourContextBlock } from '../models/project/tour';
import { IPopularPackages, findTyposquats, parsePopularPackages } from '../models/project/typosquat';
import { secretFinding } from '../models/scanResults';
import { findSecrets } from '../models/secrets';
import { openBinary } from '../re/binaryTools';
import { SecurityScanner } from '../securityScan';
import { AiReviewer, IAiReviewCandidate } from './aiReviewer';
import { IOsvResult, OsvClient, osvKey } from './osvClient';
import { IStoredRefs, ProjectStore } from './projectStore';

/** Files that are read only far enough to see whether they are really programs. */
const MEDIA = /\.(?:png|jpe?g|gif|bmp|ico|icns|webp|tiff?|psd|pdf|woff2?|ttf|otf|eot|mp3|mp4|m4a|wav|ogg|flac|mov|avi|mkv|webm|zip|gz|tgz|bz2|xz|7z|rar|tar|zst|iso|sqlite|db|parquet|npy|pt|onnx|safetensors|ckpt)$/i;
/** Files where a "secret" is a placeholder or a hash, not a leaked credential. */
const NO_SECRETS = /\.(?:example|sample|template|lock|md|markdown|txt|svg|map|snap)$|(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|go\.sum|Cargo\.lock|poetry\.lock|Gemfile\.lock|composer\.lock)$/i;
const MAX_BINARIES = 1000;
const MAX_SECRETS_PER_FILE = 3;
const MAX_KEPT_RUNS = 4;
const ENTROPY_SAMPLE = 1024 * 1024;
const MAX_RECHECK_TARGETS = 50;
const TOUR_QUERIES = [
	'Where does the program start (main entry point)?',
	'How do requests or data flow through the application?',
	'Where are the data models and how is data stored?',
	'Where is the configuration and how is it loaded?',
];

const yieldNow = () => new Promise<void>(resolve => setImmediate(resolve));

const walkFs: IWalkFs = {
	readdir: p => fs.readdir(p),
	lstat: p => fs.lstat(p),
	readlink: p => fs.readlink(p),
};

let current: ProjectScanner | undefined;

/** The Project Check scanner of this window, once the extension has started. */
export function projectScanner(): ProjectScanner | undefined {
	return current;
}

/** What the scanner needs. */
export interface IProjectScannerDeps {
	readonly extensionPath: string;
	readonly store: ProjectStore;
	readonly osv: OsvClient;
	readonly ai: AiReviewer;
	readonly security: SecurityScanner;
	readonly log: vscode.LogOutputChannel;
}

/** One workspace folder of a scan. */
interface IFolderRun {
	readonly uri: vscode.Uri;
	readonly name: string;
	readonly root: string;
	files: IInventoryFile[];
	/** Text of auto-run configs, manifests and lockfiles (read once, reused by every phase). */
	readonly texts: Map<string, string>;
	refs: IAutorunRef[];
	scans: IFileScan[];
	/** Files without a program extension whose header says they are programs. */
	readonly hiddenBinaries: string[];
	symlinks: { readonly rel: string; readonly target: string }[];
	skipped: number;
	truncated: boolean;
}

/** Inputs of `suggestTasks` that come from the first folder. */
interface ITaskInputs {
	readonly scripts?: Record<string, string>;
	readonly lockfiles: string[];
	readonly hasLifecycleScripts: boolean;
}

/** A running (or finished) scan. */
interface IRun {
	readonly session: ScanSession;
	readonly cts: vscode.CancellationTokenSource;
	readonly folders: IFolderRun[];
	readonly key: string;
	readonly detectOnly: boolean;
	readonly budgetMs: number;
	taskInputs?: ITaskInputs;
	deps: Dependency[];
	readonly osvChecked: Set<string>;
}

/** Result of one phase. */
interface IPhaseOutcome {
	readonly state?: 'done' | 'skipped';
	readonly skipped?: SkipReason;
	readonly message?: string;
	readonly findings?: number;
}

interface IScanSettings {
	readonly maxFiles: number;
	readonly maxFileSizeKB: number;
	readonly budgetMs: number;
	readonly exclude: string[];
	readonly deepScan: 'auto' | 'always' | 'never';
}

function settings(): IScanSettings {
	const cfg = vscode.workspace.getConfiguration('localcode.projectCheck');
	const num = (key: string, fallback: number, min: number, max: number) => {
		const value = cfg.get<number>(key, fallback);
		return typeof value === 'number' && Number.isFinite(value) ? Math.max(min, Math.min(max, Math.floor(value))) : fallback;
	};
	const deepScan = cfg.get<string>('deepScan', 'auto');
	return {
		maxFiles: num('maxFiles', 5000, 100, 200_000),
		maxFileSizeKB: num('maxFileSizeKB', 512, 16, 16_384),
		budgetMs: num('timeBudgetSeconds', 60, 10, 3600) * 1000,
		exclude: (cfg.get<unknown[]>('exclude', []) ?? []).filter((e): e is string => typeof e === 'string'),
		deepScan: deepScan === 'always' || deepScan === 'never' ? deepScan : 'auto',
	};
}

function fileUri(folder: { readonly uri: vscode.Uri }, rel: string): string {
	return vscode.Uri.joinPath(folder.uri, ...rel.split('/')).toString();
}

/** Adds the file URI to findings that only have a relative path. */
function withFile(findings: readonly IProjectFinding[], folder: { readonly uri: vscode.Uri }): IProjectFinding[] {
	return findings.map(f => f.file || !f.path ? f : { ...f, file: fileUri(folder, f.path) });
}

function errorMessage(e: unknown): string {
	return e instanceof Error ? e.message : String(e);
}

function worstSeverity(findings: readonly IProjectFinding[]): ProjectSeverity | undefined {
	return findings.reduce<ProjectSeverity | undefined>((worst, f) => worst === undefined || SEVERITY_ORDER.indexOf(f.severity) < SEVERITY_ORDER.indexOf(worst) ? f.severity : worst, undefined);
}

/** Reads the first bytes of a file. */
async function readHead(file: string, length: number): Promise<Uint8Array> {
	const handle = await fs.open(file, 'r');
	try {
		const buffer = Buffer.alloc(length);
		const { bytesRead } = await handle.read(buffer, 0, length, 0);
		return buffer.subarray(0, bytesRead);
	} finally {
		await handle.close();
	}
}

/** A link inside the project that points outside it. */
function symlinkFinding(folder: IFolderRun, link: { readonly rel: string; readonly target: string }): IProjectFinding {
	return {
		id: findingId('harm.symlinkOutside', link.rel, link.target),
		ruleId: 'harm.symlinkOutside',
		category: 'config',
		severity: 'medium',
		confidence: 'high',
		source: 'harm',
		title: 'Link to a location outside the project',
		what: `\`${link.rel}\` is a symbolic link to \`${link.target}\`, outside this folder.`,
		how: 'Tools that follow links (editors, build scripts, archive and copy tools) can read or overwrite what it points to, such as your SSH keys, shell settings or other projects.',
		fix: 'Remove the link unless you know why the project needs it.',
		file: fileUri(folder, link.rel),
		path: link.rel,
	};
}

/** Secrets written in a file, as findings with a (redacted) snippet. */
function secretFindings(folder: { readonly uri: vscode.Uri }, rel: string, text: string): IProjectFinding[] {
	if (NO_SECRETS.test(rel)) {
		return [];
	}
	const found = findSecrets(text);
	if (!found.length) {
		return [];
	}
	const lines = text.split('\n');
	// Tests and fixtures are full of sample passwords and tokens: keep them as low-confidence notes.
	const lowTrust = LOW_TRUST_PATH.test(rel);
	return found.slice(0, MAX_SECRETS_PER_FILE).map(s => {
		const f = secretFinding(rel, text, s.index, s.length, s.kind);
		const finding = fromScanFinding(f, fileUri(folder, rel));
		const snippet = makeSnippet(lines, f.line - 1, f.column - 1, f.line === f.endLine ? f.endColumn - 1 : f.column - 1 + s.length);
		return lowTrust ? { ...finding, severity: 'low', confidence: 'low', snippet } : { ...finding, snippet };
	});
}

/**
 * Project Check scans: one bounded walk per folder, then the harm check, dependencies, bundled
 * binaries, OpenGrep and the local AI review, each with its own time budget. Progress is published as
 * report revisions for core to long-poll. Nothing from the project is ever run.
 */
export class ProjectScanner implements vscode.Disposable {
	private readonly runs = new Map<string, IRun>();
	private latest: IRun | undefined;
	private popular: IPopularPackages | null | undefined;

	constructor(private readonly deps: IProjectScannerDeps) {
		current = this;
	}

	// ---- commands -------------------------------------------------------------------------------

	/** `localcode.project.startScan`: starts a scan in the background and returns its id at once. */
	async startScan(args: Partial<IStartScanArgs> | undefined): Promise<{ scanId: string }> {
		await this.deps.store.load();
		const folderUris = (Array.isArray(args?.folders) ? args.folders.filter((f): f is string => typeof f === 'string') : [])
			.map(f => vscode.Uri.parse(f));
		const folders = folderUris.length ? folderUris : (vscode.workspace.workspaceFolders ?? []).map(f => f.uri);
		const key = folders.map(f => f.toString()).sort().join('\n');
		for (const run of this.runs.values()) {
			if (run.key === key) {
				this.retire(run);
			}
		}
		const scanId = `scan-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
		const detectOnly = args?.detectOnly === true;
		const config = settings();
		const folderRuns: IFolderRun[] = folders.map(uri => ({
			uri,
			name: vscode.workspace.getWorkspaceFolder(uri)?.name ?? path.basename(uri.path),
			root: uri.fsPath,
			files: [],
			texts: new Map(),
			refs: [],
			scans: [],
			hiddenBinaries: [],
			symlinks: [],
			skipped: 0,
			truncated: false,
		}));
		// eslint-disable-next-line prefer-const
		let run: IRun;
		const session = new ScanSession({
			scanId,
			folders: folderRuns.map(f => ({ uri: f.uri.toString(), name: f.name })),
			osvConsent: this.deps.osv.consent(),
			ignored: this.deps.store.ignored,
			phases: detectOnly ? ['detect'] : undefined,
			tasks: (findings, project) => this.tasksFor(run, findings, project),
		});
		run = {
			session,
			cts: new vscode.CancellationTokenSource(),
			folders: folderRuns,
			key,
			detectOnly,
			budgetMs: config.budgetMs,
			deps: [],
			osvChecked: new Set(),
		};
		this.runs.set(scanId, run);
		this.latest = run;
		// Keep a few finished scans so late long-polls still get their final report.
		for (const old of [...this.runs.values()].filter(r => r !== run && !r.session.isRunning).slice(0, Math.max(0, this.runs.size - MAX_KEPT_RUNS))) {
			this.retire(old);
		}
		void this.execute(run, config);
		return { scanId };
	}

	/** `localcode.project.getReport`: long-polls a scan, or returns the last stored report. */
	async getReport(args: Partial<IGetReportArgs> | undefined): Promise<SessionAnswer | { state: 'lost' } | undefined> {
		const scanId = typeof args?.scanId === 'string' ? args.scanId : undefined;
		if (!scanId) {
			return this.lastReport();
		}
		const run = this.runs.get(scanId);
		if (!run) {
			return { state: 'lost' };
		}
		const after = typeof args?.afterRevision === 'number' ? args.afterRevision : undefined;
		const wait = typeof args?.waitMs === 'number' ? args.waitMs : 0;
		return run.session.waitFor(after, wait);
	}

	cancelScan(args: { scanId?: unknown } | undefined): void {
		const run = typeof args?.scanId === 'string' ? this.runs.get(args.scanId) : undefined;
		run?.cts.cancel();
	}

	/**
	 * The newest finished report: the stored one (which re-checks and late OSV results update), or a
	 * scan that finished but isn't saved yet; else the running scan's report.
	 */
	async lastReport(): Promise<IProjectReport | undefined> {
		await this.deps.store.load();
		const stored = this.deps.store.report;
		const latest = this.latest?.session;
		if (latest && latest.state === 'done' && stored?.scanId !== latest.scanId && !(this.latest!.detectOnly && stored)) {
			return latest.snapshot();
		}
		return stored ?? latest?.snapshot();
	}

	/** `localcode.project.ignoreFinding`. */
	async ignoreFinding(args: { id?: unknown; ignored?: unknown } | undefined): Promise<void> {
		if (typeof args?.id !== 'string') {
			return;
		}
		const ignored = args.ignored !== false;
		for (const run of this.runs.values()) {
			run.session.setIgnored(args.id, ignored);
		}
		await this.deps.store.setIgnored(args.id, ignored);
	}

	/** After `setOsvConsent`: updates running scans and checks dependencies that waited for consent. */
	async osvConsentChanged(): Promise<void> {
		const consent = this.deps.osv.consent();
		await Promise.all([...this.runs.values()].map(run => this.applyOsvConsent(run, consent).catch(e => this.deps.log.warn(`Project Check: OSV check failed (${errorMessage(e)})`))));
	}

	private async applyOsvConsent(run: IRun, consent: IProjectReport['osvConsent']): Promise<void> {
		run.session.setOsvConsent(consent);
		const phase = run.session.phase('dependencies');
		if (phase.skipped !== 'needsConsent' && phase.skipped !== 'noConsent') {
			return;
		}
		if (consent === 'denied') {
			run.session.setPhase('dependencies', { skipped: 'noConsent', message: undefined });
			return;
		}
		if (consent !== 'granted' || !run.deps.length) {
			return;
		}
		run.session.setPhase('dependencies', { skipped: undefined, message: 'Looking up known vulnerabilities at osv.dev…' });
		if (run.session.isRunning) {
			await this.runOsv(run, run.deps, run.cts.token, Date.now() + run.budgetMs);
			return;
		}
		// The scan already finished: check now and update the stored report.
		const cts = new vscode.CancellationTokenSource();
		try {
			await this.runOsv(run, run.deps, cts.token, Date.now() + run.budgetMs);
		} finally {
			cts.dispose();
		}
		if (this.runs.get(run.session.scanId) === run && run.session.state === 'done') {
			await this.save(run);
		}
	}

	/**
	 * `localcode.project.recheck`: re-checks changed files (harm and auto-run checks, with the files
	 * their entries run), changed dependency files offline, and OSV for package versions not checked
	 * before. Merges into the stored report and returns the findings that are new.
	 */
	async recheck(args: { paths?: unknown } | undefined): Promise<{ newFindings: IProjectFinding[] }> {
		await this.deps.store.load();
		const base = await this.lastReport();
		if (!base || !Array.isArray(args?.paths)) {
			return { newFindings: [] };
		}
		const uris = args.paths.filter((p): p is string => typeof p === 'string').map(p => vscode.Uri.parse(p)).filter(u => u.scheme === 'file');
		const folders = base.folders.map(f => ({ uri: vscode.Uri.parse(f.uri), name: f.name }));
		const storedRefs = new Map(this.deps.store.refs.map(r => [r.folder, r.refs]));
		const replacedFiles = new Set<string>();
		const fresh: IProjectFinding[] = [];
		const newRefs: IStoredRefs[] = [];
		const newDeps: Dependency[] = [];
		const depFolders = new Map<string, { readonly uri: vscode.Uri }>();
		const osvChecked = this.deps.store.osvChecked;
		for (const folder of folders) {
			const rels = uris.map(u => path.relative(folder.uri.fsPath, u.fsPath)).filter(r => r && !r.startsWith('..') && !path.isAbsolute(r)).map(r => r.split(path.sep).join('/'));
			const changed = new Set(rels);
			const oldRefs = storedRefs.get(folder.uri.toString()) ?? [];
			if (!changed.size) {
				newRefs.push({ folder: folder.uri.toString(), refs: oldRefs });
				continue;
			}
			const texts = new Map<string, string | undefined>();
			const read = async (rel: string) => {
				if (!texts.has(rel)) {
					texts.set(rel, await this.readText(path.join(folder.uri.fsPath, ...rel.split('/'))));
				}
				return texts.get(rel);
			};
			const refs = oldRefs.filter(r => !changed.has(r.fromPath));
			for (const rel of changed) {
				const text = await read(rel);
				if (text !== undefined && needsAutorunCheck(rel)) {
					const result = checkAutorunFile(rel, text);
					fresh.push(...withFile(result.findings, folder));
					refs.push(...result.refs);
				}
			}
			newRefs.push({ folder: folder.uri.toString(), refs });
			const targets = new Set(changed);
			for (const ref of refs) {
				if (changed.has(ref.fromPath) && !ref.path.endsWith('/') && targets.size < MAX_RECHECK_TARGETS) {
					targets.add(ref.path);
				}
			}
			const scans: IFileScan[] = [];
			for (const rel of targets) {
				replacedFiles.add(fileUri(folder, rel));
				const text = await read(rel);
				if (text === undefined) {
					continue;
				}
				scans.push(scanFileText(rel, text, undefined, { file: fileUri(folder, rel) }));
				fresh.push(...secretFindings(folder, rel, text));
			}
			fresh.push(...withFile(combine(scans, refs.filter(r => targets.has(r.path) || [...targets].some(t => r.path.endsWith('/') && t.startsWith(r.path)))), folder));
			const deps: Dependency[] = [];
			for (const rel of changed) {
				const text = isDependencyFile(rel) ? await read(rel) : undefined;
				if (text !== undefined) {
					deps.push(...parseDependencyFile(rel, text));
				}
			}
			if (deps.length) {
				const unique = dedupeDependencies(deps);
				const popular = this.popularPackages();
				if (popular) {
					fresh.push(...withFile(findTyposquats(unique, popular), folder));
				}
				for (const dep of unique.filter(d => !osvChecked.has(osvKey(d)))) {
					newDeps.push(dep);
					if (!depFolders.has(dep.file)) {
						depFolders.set(dep.file, folder);
					}
				}
			}
		}
		const replaced = (f: IProjectFinding) => !!f.file && replacedFiles.has(f.file) && (f.source === 'harm' || f.source === 'Secrets' || f.source === 'typosquat');
		const checked = new Set(osvChecked);
		if (newDeps.length && !await this.deps.osv.blocked(newDeps)) {
			const cts = new vscode.CancellationTokenSource();
			try {
				const result = await this.deps.osv.check(newDeps, cts.token, Date.now() + 30_000);
				fresh.push(...result.findings.map(f => {
					const folder = f.path ? depFolders.get(f.path) : undefined;
					return folder && !f.file ? { ...f, file: fileUri(folder, f.path!) } : f;
				}));
				result.checked.forEach(k => checked.add(k));
			} finally {
				cts.dispose();
			}
		}
		const ignored = this.deps.store.ignored;
		const known = new Set(base.findings.map(f => f.id));
		// Marked so the report page shows a "New" badge until the next full scan.
		const findings = applyIgnored(mergeFindings([base.findings.filter(f => !replaced(f)), fresh]), ignored)
			.map(f => known.has(f.id) || f.isNew ? f : { ...f, isNew: true as const });
		const report: IProjectReport = {
			...base,
			revision: base.revision + 1,
			findings,
			findingCounts: findingCounts(findings),
			...(base.score ? { score: scoreFindings(findings) } : {}),
		};
		await this.deps.store.saveReport(report, { refs: newRefs, osvChecked: checked });
		return { newFindings: diffNew(base.findings, findings, 'info') };
	}

	/** One-line summary of the last report, for the settings editor. */
	async lastSummary(): Promise<{ when: number; verdict: string; findings: number } | undefined> {
		const report = await this.lastReport();
		if (!report || report.state === 'running') {
			return undefined;
		}
		const c = report.findingCounts;
		return { when: report.finishedAt ?? report.startedAt, verdict: report.score?.verdict ?? 'none', findings: c.critical + c.high + c.medium + c.low + c.info };
	}

	/**
	 * The project context for `/tour`, marked as untrusted: facts (from the last report or a quick
	 * detection), file tree, README and key-file excerpts, and codebase search hits when the index is ready.
	 */
	async tourContext(token: vscode.CancellationToken): Promise<string | undefined> {
		const folder = vscode.workspace.workspaceFolders?.find(f => f.uri.scheme === 'file');
		if (!folder) {
			return undefined;
		}
		const walk = await walkProject(walkFs, folder.uri.fsPath, { maxFiles: 3000, maxFileSizeKB: 512, yieldNow, isCancelled: () => token.isCancellationRequested });
		const paths = walk.files.map(f => f.rel).filter(p => !p.startsWith('.git/'));
		const report = await this.lastReport();
		let info: IProjectInfo | undefined = report?.folders[0]?.uri === folder.uri.toString() ? report.project : undefined;
		if (!info) {
			const texts = new Map<string, string>();
			for (const file of walk.files) {
				if (file.kind === 'manifest' || file.kind === 'lockfile' || file.kind === 'autorunConfig') {
					const text = await this.readText(path.join(folder.uri.fsPath, ...file.rel.split('/')));
					if (text !== undefined) {
						texts.set(file.rel, text);
					}
				}
			}
			info = detectProject({ files: walk.files, readText: rel => texts.get(rel) });
		}
		const excerpt = async (rel: string, max: number) => (await this.readText(path.join(folder.uri.fsPath, ...rel.split('/'))))?.slice(0, max);
		const readme = info.readme ? await excerpt(info.readme, 4000) : undefined;
		const keyFiles: { path: string; excerpt: string }[] = [];
		for (const rel of pickKeyFiles(info, paths).filter(p => p !== info!.readme)) {
			const text = await excerpt(rel, 1500);
			if (text !== undefined) {
				keyFiles.push({ path: rel, excerpt: text });
			}
		}
		const searchHits: { query: string; text: string }[] = [];
		const indexer = codebaseIndexer();
		if (indexer?.state === 'ready') {
			for (const query of TOUR_QUERIES) {
				if (token.isCancellationRequested) {
					break;
				}
				try {
					const { text } = await indexer.contextFor(query, 1500, 2, token);
					if (text) {
						searchHits.push({ query, text });
					}
				} catch {
					// Search is optional.
				}
			}
		}
		const ctx: ITourContext = { info, tree: fileTree(paths), readme, keyFiles, searchHits };
		return tourContextBlock(ctx);
	}

	dispose(): void {
		for (const run of this.runs.values()) {
			this.retire(run);
		}
		if (current === this) {
			current = undefined;
		}
	}

	// ---- scan -----------------------------------------------------------------------------------

	/** Cancels a scan replaced by a newer one; answers its waiting long-polls and forgets it. */
	private retire(run: IRun): void {
		run.cts.cancel();
		run.session.finish('cancelled');
		run.session.dispose();
		run.cts.dispose();
		this.runs.delete(run.session.scanId);
	}

	private tasksFor(run: IRun, findings: readonly IProjectFinding[], project: IProjectInfo | undefined): ISuggestedTask[] {
		if (!project) {
			return [];
		}
		const inputs = run.taskInputs;
		return suggestTasks(project, findings, {
			trusted: vscode.workspace.isTrusted,
			hasLifecycleScripts: inputs?.hasLifecycleScripts ?? false,
			codebaseIndexReady: !!codebaseIndexer()?.ready,
			...(inputs?.scripts ? { scripts: inputs.scripts } : {}),
			lockfiles: inputs?.lockfiles ?? [],
		});
	}

	private async execute(run: IRun, config: IScanSettings): Promise<void> {
		const { session } = run;
		const token = run.cts.token;
		const budget = config.budgetMs;
		try {
			await this.phase(run, 'detect', budget, deadline => this.detect(run, config, deadline));
			if (!run.detectOnly) {
				await this.phase(run, 'harm', budget, deadline => this.harm(run, deadline));
				await this.phase(run, 'dependencies', budget, deadline => this.dependencies(run, deadline));
				await this.phase(run, 'binaries', budget, deadline => this.binaries(run, deadline));
				await this.phase(run, 'bugs', budget * (config.deepScan === 'always' ? 4 : 2), deadline => this.bugs(run, config, deadline));
				await this.phase(run, 'ai', budget, deadline => this.aiReview(run, deadline));
			}
			session.finish(token.isCancellationRequested ? 'cancelled' : 'done');
		} catch (e) {
			this.deps.log.error(`Project Check failed: ${errorMessage(e)}`);
			session.finish('failed');
		}
		// A detect-only scan ("Trust Without Scanning") never replaces a full report.
		if (session.state === 'done' && this.runs.get(session.scanId) === run && (!run.detectOnly || !this.deps.store.report)) {
			await this.save(run);
		}
	}

	private async save(run: IRun): Promise<void> {
		await this.deps.store.saveReport(run.session.snapshot(), {
			refs: run.folders.map(f => ({ folder: f.uri.toString(), refs: f.refs })),
			osvChecked: [...this.deps.store.osvChecked, ...run.osvChecked],
		});
	}

	private async phase(run: IRun, id: ProjectPhaseId, budgetMs: number, fn: (deadline: number) => Promise<IPhaseOutcome>): Promise<void> {
		const { session } = run;
		if (run.cts.token.isCancellationRequested) {
			return;
		}
		const started = Date.now();
		session.setPhase(id, { state: 'running' });
		try {
			const outcome = await fn(started + budgetMs);
			const durationMs = Date.now() - started;
			if (run.cts.token.isCancellationRequested) {
				session.setPhase(id, { state: 'cancelled', durationMs });
				return;
			}
			session.setPhase(id, {
				state: outcome.state ?? 'done',
				skipped: outcome.skipped,
				message: outcome.message,
				findings: outcome.findings ?? session.phase(id).findings,
				durationMs,
			});
		} catch (e) {
			this.deps.log.warn(`Project Check: ${id} failed: ${errorMessage(e)}`);
			session.setPhase(id, { state: 'failed', message: errorMessage(e), durationMs: Date.now() - started });
		}
	}

	/** Text of a file, or undefined when it is unreadable or binary (a NUL byte in the first 8 KB). */
	private async readText(file: string): Promise<string | undefined> {
		try {
			const buffer = await fs.readFile(file);
			if (buffer.subarray(0, 8192).includes(0)) {
				return undefined;
			}
			const text = buffer.toString('utf8');
			return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
		} catch {
			return undefined;
		}
	}

	private async detect(run: IRun, config: IScanSettings, deadline: number): Promise<IPhaseOutcome> {
		const token = run.cts.token;
		for (const folder of run.folders) {
			if (folder.uri.scheme !== 'file') {
				run.session.addNote(`${folder.name} is not on this computer, so it was not scanned.`);
				continue;
			}
			const walk = await walkProject(walkFs, folder.root, {
				maxFiles: config.maxFiles,
				maxFileSizeKB: config.maxFileSizeKB,
				exclude: config.exclude,
				yieldNow,
				isCancelled: () => token.isCancellationRequested || Date.now() > deadline,
			});
			folder.files = walk.files;
			folder.symlinks = walk.symlinksOutside;
			folder.skipped = walk.skipped;
			folder.truncated = walk.truncated;
			for (const file of walk.files) {
				if (token.isCancellationRequested) {
					break;
				}
				if (file.kind === 'autorunConfig' || file.kind === 'manifest' || file.kind === 'lockfile') {
					const text = await this.readText(path.join(folder.root, ...file.rel.split('/')));
					if (text !== undefined) {
						folder.texts.set(file.rel, text);
					}
				}
			}
		}
		const files = run.folders.flatMap(f => f.files);
		run.session.setLimits({
			filesScanned: files.length,
			filesSkipped: run.folders.reduce((n, f) => n + f.skipped, 0),
			truncated: run.folders.some(f => f.truncated),
		});
		if (run.folders.some(f => f.truncated)) {
			run.session.addNote('The project is larger than the scan limits, so not every file was checked (see maxFiles, maxFileSizeKB and timeBudgetSeconds in the Project Check settings).');
		}
		const primary = run.folders[0];
		if (!primary) {
			return { state: 'skipped', skipped: 'nothingToCheck' };
		}
		const project = detectProject({ files: primary.files, readText: rel => primary.texts.get(rel) });
		const pkg = parseJsonc(primary.texts.get('package.json') ?? '') as { scripts?: unknown } | undefined;
		const scripts = pkg && typeof pkg.scripts === 'object' && pkg.scripts !== null
			? Object.fromEntries(Object.entries(pkg.scripts as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === 'string'))
			: undefined;
		run.taskInputs = {
			...(scripts ? { scripts } : {}),
			lockfiles: findLockfiles(primary.files.map(f => f.rel)),
			hasLifecycleScripts: !!scripts && ['preinstall', 'install', 'postinstall', 'prepare'].some(s => s in scripts),
		};
		run.session.setProject(project);
		if (run.folders.length > 1) {
			run.session.addNote(`Project details and suggested tasks are for ${primary.name}, the first folder.`);
		}
		return { message: project.summary, findings: 0 };
	}

	private async harm(run: IRun, deadline: number): Promise<IPhaseOutcome> {
		const { session } = run;
		const token = run.cts.token;
		const total = run.folders.reduce((n, f) => n + f.files.filter(x => x.kind !== 'binaryCandidate').length, 0);
		const finished: IProjectFinding[] = [];
		let done = 0;
		let bytes = 0;
		let timedOut = false;
		let lastYield = Date.now();
		let lastPublish = Date.now();
		session.setPhase('harm', { done: 0, total });
		for (const folder of run.folders) {
			const scans: IFileScan[] = [];
			const refs: IAutorunRef[] = [];
			const extra: IProjectFinding[] = folder.symlinks.map(link => symlinkFinding(folder, link));
			for (const file of folder.files) {
				if (file.kind === 'binaryCandidate') {
					continue;
				}
				if (token.isCancellationRequested) {
					break;
				}
				if (Date.now() > deadline) {
					timedOut = true;
					break;
				}
				if (Date.now() - lastYield > 15) {
					await yieldNow();
					lastYield = Date.now();
				}
				const absolute = path.join(folder.root, ...file.rel.split('/'));
				done++;
				if (MEDIA.test(file.rel)) {
					try {
						if (looksExecutableMagic(await readHead(absolute, 4))) {
							folder.hiddenBinaries.push(file.rel);
						}
					} catch {
						// unreadable
					}
					continue;
				}
				const text = folder.texts.get(file.rel) ?? await this.readText(absolute);
				if (text === undefined) {
					try {
						if (looksExecutableMagic(await readHead(absolute, 4))) {
							folder.hiddenBinaries.push(file.rel);
						}
					} catch {
						// unreadable
					}
					continue;
				}
				bytes += text.length;
				const uri = fileUri(folder, file.rel);
				const scan = scanFileText(file.rel, text, undefined, { file: uri });
				if (scan.findings.length || Object.keys(scan.signals).length) {
					scans.push(scan);
				}
				if (needsAutorunCheck(file.rel)) {
					const result = checkAutorunFile(file.rel, text);
					extra.push(...withFile(result.findings, folder));
					refs.push(...result.refs);
				}
				extra.push(...secretFindings(folder, file.rel, text));
				session.setPhase('harm', { done, total });
				if (Date.now() - lastPublish > 500) {
					lastPublish = Date.now();
					session.setFindings('harm', [...finished, ...scans.flatMap(s => s.findings), ...extra]);
				}
			}
			folder.scans = scans;
			folder.refs = refs;
			finished.push(...withFile(combine(scans, refs), folder), ...extra);
			session.setFindings('harm', finished);
			if (token.isCancellationRequested || timedOut) {
				break;
			}
		}
		session.setLimits({ bytesScanned: bytes });
		if (timedOut) {
			session.setLimits({ truncated: true });
			session.addNote(`The harm check stopped at its time limit after ${done} of ${total} files.`);
		}
		const findings = finished.filter(f => f.severity !== 'info').length;
		return { findings, message: timedOut ? `Stopped at the time limit (${done} of ${total} files)` : undefined };
	}

	private popularPackages(): IPopularPackages | undefined {
		if (this.popular === undefined) {
			try {
				this.popular = parsePopularPackages(JSON.parse(readFileSync(path.join(this.deps.extensionPath, 'popular-packages.json'), 'utf8'))) ?? null;
			} catch (e) {
				this.deps.log.warn(`Project Check: popular-packages.json could not be read (${errorMessage(e)})`);
				this.popular = null;
			}
		}
		return this.popular ?? undefined;
	}

	private async dependencies(run: IRun, deadline: number): Promise<IPhaseOutcome> {
		const popular = this.popularPackages();
		const typosquats: IProjectFinding[] = [];
		const all: Dependency[] = [];
		for (const folder of run.folders) {
			const parsed: Dependency[] = [];
			for (const file of folder.files) {
				const text = isDependencyFile(file.rel) ? folder.texts.get(file.rel) : undefined;
				if (text !== undefined) {
					parsed.push(...parseDependencyFile(file.rel, text));
				}
			}
			const deps = dedupeDependencies(parsed);
			if (popular) {
				typosquats.push(...withFile(findTyposquats(deps, popular), folder));
			}
			all.push(...deps);
		}
		run.deps = all;
		if (!all.length) {
			return { state: 'skipped', skipped: 'nothingToCheck' };
		}
		run.session.setFindings('typosquat', typosquats);
		run.session.setDependencies({ ecosystems: summarizeEcosystems(all), vulnerable: 0, typosquats: typosquats.length, privateSkipped: countPrivate(all) });
		const result = await this.runOsv(run, all, run.cts.token, deadline);
		return {
			findings: typosquats.length + result.findings.length,
			...(result.skipped && result.skipped !== 'nothingToCheck' ? { skipped: result.skipped } : {}),
			message: result.message ?? (result.skipped === 'nothingToCheck' ? 'No exact package versions to look up online.' : undefined),
		};
	}

	/** The OSV part of the dependency phase (also run later when consent arrives). */
	private async runOsv(run: IRun, deps: readonly Dependency[], token: vscode.CancellationToken, deadline: number): Promise<IOsvResult> {
		const result = await this.deps.osv.check(deps, token, deadline);
		result.checked.forEach(k => run.osvChecked.add(k));
		const findings = result.findings.map(f => {
			const folder = run.folders.find(x => x.files.some(file => file.rel === f.path)) ?? run.folders[0];
			return folder && f.path && !f.file ? { ...f, file: fileUri(folder, f.path) } : f;
		});
		if (findings.length) {
			run.session.setFindings('osv', findings);
		}
		const typosquats = run.session.findings('typosquat').length;
		run.session.setDependencies({ ecosystems: summarizeEcosystems(run.deps), vulnerable: result.vulnerable, typosquats, privateSkipped: countPrivate(run.deps) });
		const phase = run.session.phase('dependencies');
		if (phase.state === 'done') {
			// A late check (after consent): update the finished phase in place.
			run.session.setPhase('dependencies', {
				skipped: result.skipped && result.skipped !== 'nothingToCheck' ? result.skipped : undefined,
				message: result.message,
				findings: typosquats + findings.length,
			});
		}
		return { ...result, findings };
	}

	private async binaries(run: IRun, deadline: number): Promise<IPhaseOutcome> {
		const token = run.cts.token;
		const candidates = run.folders.flatMap(folder => [
			...folder.files.filter(f => f.kind === 'binaryCandidate').map(f => f.rel),
			...folder.hiddenBinaries,
		].map(rel => ({ folder, rel }))).slice(0, MAX_BINARIES);
		if (!candidates.length) {
			return { state: 'skipped', skipped: 'nothingToCheck' };
		}
		const findings: IProjectFinding[] = [];
		let done = 0;
		let lastYield = Date.now();
		run.session.setPhase('binaries', { done: 0, total: candidates.length });
		for (const { folder, rel } of candidates) {
			if (token.isCancellationRequested || Date.now() > deadline) {
				break;
			}
			if (Date.now() - lastYield > 15) {
				await yieldNow();
				lastYield = Date.now();
			}
			try {
				const binary = openBinary(vscode.Uri.joinPath(folder.uri, ...rel.split('/')));
				try {
					const inspection = inspectBinary(binary.source, rel);
					const sample = rangeEntropy(binary.source, 0, Math.min(binary.source.size, ENTROPY_SAMPLE));
					const finding = binaryFinding(rel, inspection, sample);
					if (finding) {
						findings.push({ ...finding, file: fileUri(folder, rel) });
					}
				} finally {
					binary.close();
				}
			} catch (e) {
				this.deps.log.info(`Project Check: could not inspect ${rel} (${errorMessage(e)})`);
			}
			done++;
			run.session.setPhase('binaries', { done });
		}
		run.session.setFindings('binaries', findings);
		return { findings: findings.filter(f => f.severity !== 'info').length, message: done < candidates.length ? `Checked ${done} of ${candidates.length} files` : undefined };
	}

	private async bugs(run: IRun, config: IScanSettings, deadline: number): Promise<IPhaseOutcome> {
		if (config.deepScan === 'never') {
			return { state: 'skipped', skipped: 'disabled' };
		}
		const folders = run.folders.filter(f => f.uri.scheme === 'file');
		const result = await this.deps.security.collect(folders, {
			token: run.cts.token,
			deadline,
			secrets: false,
			disableNosem: true,
			engine: 'opengrep',
			exclude: config.exclude,
			progress: message => run.session.setPhase('bugs', { message }),
		});
		if (result.missing) {
			return { state: 'skipped', skipped: 'notInstalled', message: 'Install OpenGrep to look for security bugs.' };
		}
		const findings: IProjectFinding[] = [];
		for (const f of result.findings) {
			const folder = folders.find(x => !path.relative(x.root, f.file).startsWith('..'));
			if (!folder) {
				continue;
			}
			const rel = path.relative(folder.root, f.file).split(path.sep).join('/');
			findings.push(fromScanFinding({ ...f, file: rel }, fileUri(folder, rel)));
		}
		run.session.setFindings('bugs', findings);
		return { findings: findings.length, message: result.note || undefined };
	}

	private async aiReview(run: IRun, deadline: number): Promise<IPhaseOutcome> {
		const candidates: IAiReviewCandidate[] = [];
		for (const folder of run.folders) {
			const byRel = new Map(folder.files.map(f => [f.rel, f]));
			for (const scan of folder.scans) {
				const file = byRel.get(scan.path);
				if (!file || file.kind === 'lockfile') {
					continue;
				}
				candidates.push({
					rel: scan.path,
					size: file.size,
					signals: Object.keys(scan.signals),
					severityHint: worstSeverity(scan.findings.filter(f => f.severity !== 'info')),
					uri: vscode.Uri.joinPath(folder.uri, ...scan.path.split('/')),
					language: file.language ?? 'text',
				});
			}
		}
		const result = await this.deps.ai.review(candidates, run.cts.token, deadline, (done, total) => run.session.setPhase('ai', { done, total }));
		if (result.skipped) {
			return { state: 'skipped', skipped: result.skipped, ...(result.message ? { message: result.message } : {}) };
		}
		run.session.setFindings('ai', result.findings);
		return { findings: result.findings.length, message: result.message };
	}
}
