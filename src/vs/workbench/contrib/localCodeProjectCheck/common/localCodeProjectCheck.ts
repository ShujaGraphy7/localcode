/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Project Check: the data exchanged between LocalCode's core UI and the LocalCode AI extension.
 * Keep the types in sync with extensions/localcode-ai/src/models/project/projectReport.ts
 * (that file's `PROJECT_CHECK_COMMANDS` is {@link LocalCodeProjectCheckCommands} here).
 */

import { localize } from '../../../../nls.js';

/** The extension's `localcode.project.*` commands. Core reaches the extension only through these. */
export const enum LocalCodeProjectCheckCommands {
	/** (IStartScanArgs) => { scanId: string } */
	StartScan = 'localcode.project.startScan',
	/** (IGetReportArgs) => IProjectReport | { unchanged: true } | { state: 'lost' } | undefined (no report yet) */
	GetReport = 'localcode.project.getReport',
	/** ({ scanId }) => void */
	CancelScan = 'localcode.project.cancelScan',
	/** ({ paths: string[] (uri strings) }) => { newFindings: IProjectFinding[] } */
	Recheck = 'localcode.project.recheck',
	/** ({ allow: boolean; remember: boolean }) => void */
	SetOsvConsent = 'localcode.project.setOsvConsent',
	/** ({ taskId: string; variant?: 'noScripts' }) => { ok: boolean; message?: string } */
	RunTask = 'localcode.project.runTask',
	/** ({ id: string; ignored: boolean }) => void */
	IgnoreFinding = 'localcode.project.ignoreFinding',
	/** () => string (Markdown of the last report) */
	ExportMarkdown = 'localcode.project.exportMarkdown',
}

export interface IStartScanArgs {
	readonly reason: 'firstOpen' | 'command' | 'rescan';
	/** Folder URIs as strings. */
	readonly folders: readonly string[];
	readonly trusted: boolean;
	/** Only detect the project and suggest tasks (used for "Trust Without Scanning"). */
	readonly detectOnly?: boolean;
}

export interface IGetReportArgs {
	/** Omit for the last stored report of this workspace. */
	readonly scanId?: string;
	/** Answer only when the report's revision is newer than this (long-poll). */
	readonly afterRevision?: number;
	/** How long to wait for a newer revision before answering `{ unchanged: true }`. */
	readonly waitMs?: number;
}

export type ProjectPhaseId = 'detect' | 'harm' | 'dependencies' | 'binaries' | 'bugs' | 'ai';
export type ProjectSeverity = 'critical' | 'high' | 'medium' | 'low' | 'info';
export type FindingConfidence = 'high' | 'medium' | 'low';
export type FindingCategory =
	| 'autoRun' | 'malicious' | 'obfuscation' | 'exfiltration' | 'persistence' | 'securityTampering'
	| 'secrets' | 'vulnerability' | 'dependency' | 'typosquat' | 'binary' | 'aiReview' | 'config';
export type FindingSource = 'harm' | 'OpenGrep' | 'Secrets' | 'osv' | 'typosquat' | 'binary' | 'ai';
export type SkipReason = 'offline' | 'needsConsent' | 'noConsent' | 'dataLimit' | 'lowPower' | 'noModel' | 'notInstalled' | 'disabled' | 'timeBudget' | 'nothingToCheck';
/** When flagged code would run, shown in plain words ("Runs when you trust this folder"). */
export type RunsWhen = 'onTrust' | 'onOpen' | 'onInstall' | 'onBuild' | 'onTest' | 'onGit' | 'onRun' | 'unknown';

export interface IProjectPhase {
	readonly id: ProjectPhaseId;
	readonly state: 'pending' | 'running' | 'done' | 'skipped' | 'failed' | 'cancelled';
	readonly skipped?: SkipReason;
	readonly message?: string;
	readonly done?: number;
	readonly total?: number;
	readonly findings: number;
	readonly durationMs?: number;
}

export interface ISnippet {
	/** 1-based line number of `lines[0]`. */
	readonly startLine: number;
	/** At most 5 lines of at most 240 characters each, secrets redacted. */
	readonly lines: readonly string[];
	/** The matched part: 1-based line, 0-based columns. */
	readonly highlight?: { readonly line: number; readonly start: number; readonly end: number };
}

export interface IProjectFinding {
	/** Stable across rescans: fnv1a64(ruleId|path|normalized match). */
	readonly id: string;
	readonly ruleId: string;
	readonly category: FindingCategory;
	readonly severity: ProjectSeverity;
	readonly confidence: FindingConfidence;
	readonly source: FindingSource;
	readonly title: string;
	/** What the code does, in plain words. */
	readonly what: string;
	/** How it could harm the computer, the data or the project. */
	readonly how: string;
	readonly fix?: string;
	/** File URI string. */
	readonly file?: string;
	/** Path relative to its workspace folder, with `/`. */
	readonly path?: string;
	readonly line?: number;
	readonly endLine?: number;
	readonly column?: number;
	readonly snippet?: ISnippet;
	readonly runsWhen?: RunsWhen;
	/** Set on AI review findings. */
	readonly unverified?: true;
	/** Ids of findings this one combines (composite rules). */
	readonly related?: readonly string[];
	readonly cwe?: string;
	readonly references?: readonly { readonly label: string; readonly url: string }[];
	readonly ignored?: true;
	/** New since the previous report (re-check). */
	readonly isNew?: true;
}

export interface IProjectInfo {
	readonly languages: readonly { readonly id: string; readonly name: string; readonly files: number }[];
	readonly frameworks: readonly { readonly id: string; readonly name: string; readonly evidence: string }[];
	readonly packageManagers: readonly string[];
	readonly testFramework?: string;
	readonly buildTools: readonly string[];
	readonly entryPoints: readonly { readonly path: string; readonly kind: string }[];
	readonly docker: boolean;
	readonly ci: readonly string[];
	/** Relative path of the README, if any. */
	readonly readme?: string;
	/** One sentence, e.g. "A Next.js web app in TypeScript, using pnpm and Vitest." */
	readonly summary: string;
	readonly codeFiles: number;
}

export type SuggestedTaskKind = 'install' | 'test' | 'dev' | 'build' | 'tour' | 'codebaseSearch' | 'writeTests' | 'review' | 'fixFindings';

export interface ISuggestedTask {
	readonly id: string;
	readonly kind: SuggestedTaskKind;
	readonly label: string;
	readonly detail: string;
	/** The exact shell command, shown before it runs. */
	readonly command?: string;
	/** The same install without lifecycle scripts, e.g. `npm ci --ignore-scripts`. */
	readonly noScriptsCommand?: string;
	/** Working folder relative to the workspace folder, when not the root. */
	readonly cwd?: string;
	readonly requiresTrust: boolean;
	readonly relatedFindings?: readonly string[];
}

export interface IDependencyInfo {
	readonly ecosystems: readonly { readonly id: string; readonly packages: number; readonly lockfile?: string }[];
	readonly vulnerable: number;
	readonly typosquats: number;
	/** Private, file, link or git packages, never sent online. */
	readonly privateSkipped: number;
}

export interface IProjectScore {
	/** 0–100. */
	readonly score: number;
	readonly verdict: 'looksSafe' | 'review' | 'dangerous';
	readonly reasons: readonly string[];
}

export interface IProjectReport {
	readonly version: 1;
	readonly scanId: string;
	readonly revision: number;
	readonly state: 'running' | 'done' | 'cancelled' | 'failed';
	readonly startedAt: number;
	readonly finishedAt?: number;
	readonly folders: readonly { readonly uri: string; readonly name: string }[];
	readonly phases: readonly IProjectPhase[];
	readonly project?: IProjectInfo;
	readonly dependencies?: IDependencyInfo;
	/** Most severe first, at most 300. */
	readonly findings: readonly IProjectFinding[];
	readonly findingCounts: Readonly<Record<ProjectSeverity, number>>;
	readonly tasks: readonly ISuggestedTask[];
	readonly score?: IProjectScore;
	readonly limits: {
		readonly filesScanned: number;
		readonly filesSkipped: number;
		readonly bytesScanned: number;
		readonly truncated: boolean;
		readonly notes: readonly string[];
	};
	readonly osvConsent: 'granted' | 'denied' | 'ask';
}

export const SEVERITY_ORDER: readonly ProjectSeverity[] = ['critical', 'high', 'medium', 'low', 'info'];

// ---- Core only below: not part of the extension contract. -------------------------------------

/** LocalCode's own Project Check commands (Command Palette, status bar). */
export const enum LocalCodeProjectCheckActionIds {
	Check = 'localcode.projectCheck.check',
	ShowReport = 'localcode.projectCheck.showReport',
}

/** Core settings of Project Check. Application scope and restricted, so a project can't change them. */
export const enum LocalCodeProjectCheckSettings {
	Enabled = 'localcode.projectCheck.enabled',
	MinCodeFiles = 'localcode.projectCheck.minCodeFiles',
	WatchForChanges = 'localcode.projectCheck.watchForChanges',
	NotifyMinSeverity = 'localcode.projectCheck.notifyMinSeverity',
}

/** Application storage: what was decided per folder set, so the popup shows once. */
export const PROJECT_CHECK_DECISIONS_KEY = 'localcode.projectCheck.decisions';
/** At most this many folder sets are remembered; the least recently decided go first. */
export const PROJECT_CHECK_DECISIONS_LIMIT = 500;

/** What the user chose in the popup. */
export type ProjectCheckDecision = 'scanned' | 'trusted' | 'restricted' | 'dismissed';

/** A remembered decision and when it was made (ms since epoch). */
export interface IProjectCheckDecisionEntry {
	readonly decision: ProjectCheckDecision;
	readonly time: number;
}

/** Decisions keyed by {@link decisionKey}. */
export type ProjectCheckDecisions = Readonly<Record<string, IProjectCheckDecisionEntry>>;

const DECISIONS: readonly ProjectCheckDecision[] = ['scanned', 'trusted', 'restricted', 'dismissed'];

/** The storage key of a window's folders: their URIs, sorted, so the folder order doesn't matter. */
export function decisionKey(folderUris: readonly string[]): string {
	return [...folderUris].sort().join('\n');
}

/** Reads stored decisions, dropping anything malformed. */
export function parseDecisions(raw: string | undefined): ProjectCheckDecisions {
	if (!raw) {
		return {};
	}
	let value: unknown;
	try {
		value = JSON.parse(raw);
	} catch {
		return {};
	}
	if (typeof value !== 'object' || value === null || Array.isArray(value)) {
		return {};
	}
	const result: Record<string, IProjectCheckDecisionEntry> = {};
	for (const [key, entry] of Object.entries(value)) {
		if (typeof entry === 'object' && entry !== null && DECISIONS.includes(entry.decision) && typeof entry.time === 'number') {
			result[key] = { decision: entry.decision, time: entry.time };
		}
	}
	return result;
}

/** Returns `decisions` with `key` set to `decision`, keeping only the `limit` most recent entries. */
export function withDecision(decisions: ProjectCheckDecisions, key: string, decision: ProjectCheckDecision, time: number, limit = PROJECT_CHECK_DECISIONS_LIMIT): ProjectCheckDecisions {
	const entries = Object.entries(decisions).filter(([existing]) => existing !== key);
	entries.push([key, { decision, time }]);
	entries.sort((a, b) => b[1].time - a[1].time);
	return Object.fromEntries(entries.slice(0, Math.max(1, limit)));
}

// ---- Startup gate --------------------------------------------------------------------------

/** Everything the startup gate looks at. */
export interface IProjectCheckGateInput {
	/** `localcode.projectCheck.enabled`. */
	readonly enabled: boolean;
	/** `--skip-welcome` (tests, automation). */
	readonly skipWelcome: boolean;
	/** Workspace trust is enabled (`security.workspace.trust.enabled`). */
	readonly trustEnabled: boolean;
	readonly trusted: boolean;
	readonly canSetTrust: boolean;
	/** URI schemes of the window's folders; empty for an empty window. */
	readonly folderSchemes: readonly string[];
	/** `security.workspace.trust.startupPrompt`. */
	readonly startupPrompt: string | undefined;
	/** A decision is stored for these folders. */
	readonly decided: boolean;
	readonly onboardingShowing: boolean;
	/** Code files counted so far, or `undefined` before counting (counting is the last check). */
	readonly codeFiles: number | undefined;
	readonly minCodeFiles: number;
}

/** `offer`, or why the popup is not offered. */
export type ProjectCheckGateResult =
	| 'offer'
	| 'disabled'
	| 'skipWelcome'
	| 'trustDisabled'
	| 'trusted'
	| 'cannotSetTrust'
	| 'emptyWindow'
	| 'unsupportedFolder'
	| 'startupPromptOn'
	| 'decided'
	| 'onboarding'
	| 'fewCodeFiles';

const GATE_SCHEMES: readonly string[] = ['file', 'vscode-remote'];

/**
 * Whether to offer Project Check when a window opens. With `codeFiles: undefined` every check
 * except the code file count runs, so the (cheap) count is only done when it matters.
 */
export function shouldOfferProjectCheck(input: IProjectCheckGateInput): ProjectCheckGateResult {
	if (!input.enabled) {
		return 'disabled';
	}
	if (input.skipWelcome) {
		return 'skipWelcome';
	}
	if (!input.trustEnabled) {
		return 'trustDisabled';
	}
	if (input.trusted) {
		return 'trusted';
	}
	if (!input.canSetTrust) {
		return 'cannotSetTrust';
	}
	if (input.folderSchemes.length === 0) {
		return 'emptyWindow';
	}
	if (input.folderSchemes.some(scheme => !GATE_SCHEMES.includes(scheme))) {
		return 'unsupportedFolder';
	}
	// The upstream trust prompt is back on: never show two dialogs.
	if (input.startupPrompt !== undefined && input.startupPrompt !== 'never') {
		return 'startupPromptOn';
	}
	if (input.decided) {
		return 'decided';
	}
	if (input.onboardingShowing) {
		return 'onboarding';
	}
	if (input.codeFiles !== undefined && input.codeFiles < Math.max(1, input.minCodeFiles)) {
		return 'fewCodeFiles';
	}
	return 'offer';
}

/** File extensions that count as code for the threshold. */
export const CODE_FILE_EXTENSIONS: readonly string[] = [
	'ts', 'tsx', 'mts', 'cts', 'js', 'jsx', 'mjs', 'cjs', 'vue', 'svelte',
	'py', 'rb', 'go', 'rs', 'java', 'kt', 'kts', 'scala', 'groovy', 'swift', 'm', 'mm',
	'c', 'cc', 'cpp', 'cxx', 'h', 'hh', 'hpp', 'cs', 'fs', 'vb', 'php', 'pl', 'pm', 'lua', 'r',
	'dart', 'ex', 'exs', 'erl', 'hs', 'clj', 'ml', 'jl', 'nim', 'zig', 'sol',
	'sh', 'bash', 'zsh', 'ps1', 'psm1', 'bat', 'cmd', 'sql',
];

/** Glob of {@link CODE_FILE_EXTENSIONS}. */
export const CODE_FILE_GLOB = `**/*.{${CODE_FILE_EXTENSIONS.join(',')}}`;

/** Folders never counted (dependencies and build output), whatever the project's settings say. */
export const CODE_COUNT_EXCLUDES: readonly string[] = [
	'**/node_modules/**', '**/.git/**', '**/dist/**', '**/vendor/**', '**/build/**', '**/out/**', '**/target/**', '**/venv/**', '**/.venv/**',
];

// ---- Re-check on changes -------------------------------------------------------------------

const RECHECK_FILE_NAMES = new Set([
	// Node
	'package.json', 'package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'yarn.lock', 'bun.lockb', 'bun.lock',
	'.npmrc', '.yarnrc', '.yarnrc.yml', '.pnpmfile.cjs',
	// Python
	'Pipfile', 'Pipfile.lock', 'pyproject.toml', 'poetry.lock', 'setup.py', 'setup.cfg', 'conftest.py',
	// Rust, Go, Ruby, PHP
	'Cargo.toml', 'Cargo.lock', 'build.rs', 'go.mod', 'go.sum', 'Gemfile', 'Gemfile.lock', 'composer.json', 'composer.lock',
	// Builds and environments
	'Makefile', 'makefile', 'GNUmakefile', 'CMakeLists.txt', 'build.gradle', 'build.gradle.kts', 'settings.gradle', 'settings.gradle.kts',
	'Directory.Build.props', 'Directory.Build.targets', '.envrc', '.devcontainer.json', '.gitmodules', '.gitattributes',
	'docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml',
]);

const VSCODE_CONFIG_FILES = new Set(['tasks.json', 'launch.json', 'settings.json', 'extensions.json']);

/**
 * Folders (relative to a workspace folder, `''` is the folder itself) whose direct children can
 * hold files {@link isRecheckPath} accepts. The watcher watches each one that exists.
 */
export const RECHECK_WATCH_FOLDERS: readonly string[] = ['', '.vscode', '.git', '.git/hooks', '.husky', '.devcontainer', '.github/workflows'];

/**
 * Whether a change to `relativePath` (relative to its workspace folder) can change what runs
 * without asking, or the dependencies: manifests, lockfiles, editor configs, git config and
 * hooks, husky, devcontainer, CI workflows, package manager configs and build files.
 */
export function isRecheckPath(relativePath: string): boolean {
	const path = relativePath.replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/^\/+/, '');
	const segments = path.split('/').filter(segment => segment.length > 0);
	if (segments.length === 0 || segments.includes('node_modules')) {
		return false;
	}
	const name = segments[segments.length - 1];
	const first = segments[0];
	if (first === '.vscode') {
		return segments.length === 2 && VSCODE_CONFIG_FILES.has(name);
	}
	if (first === '.git') {
		return (segments.length === 2 && name === 'config') || (segments.length === 3 && segments[1] === 'hooks');
	}
	if (first === '.husky' || first === '.devcontainer') {
		return segments.length >= 2;
	}
	if (first === '.github') {
		return segments.length === 3 && segments[1] === 'workflows';
	}
	return RECHECK_FILE_NAMES.has(name)
		|| /^requirements[\w.-]*\.txt$/i.test(name)
		|| /^Dockerfile/.test(name)
		|| /\.(pth|csproj|fsproj|vbproj)$/.test(name);
}

// ---- Report helpers ------------------------------------------------------------------------

/** 0 for critical, 4 for info. */
export function severityRank(severity: ProjectSeverity): number {
	const rank = SEVERITY_ORDER.indexOf(severity);
	return rank < 0 ? SEVERITY_ORDER.length : rank;
}

/** Whether `severity` is `minimum` or more severe. */
export function isAtLeast(severity: ProjectSeverity, minimum: ProjectSeverity): boolean {
	return severityRank(severity) <= severityRank(minimum);
}

/** The phases after which "See Results Now" is offered; OpenGrep and AI review keep going. */
export const FAST_PHASES: readonly ProjectPhaseId[] = ['detect', 'harm', 'dependencies', 'binaries'];

/** All phases, in the order they run. */
export const ALL_PHASES: readonly ProjectPhaseId[] = ['detect', 'harm', 'dependencies', 'binaries', 'bugs', 'ai'];

/** Whether a phase is finished (done, skipped, failed or cancelled). */
export function isPhaseFinished(phase: IProjectPhase | undefined): boolean {
	return !phase || (phase.state !== 'pending' && phase.state !== 'running');
}

/** Whether the fast phases are finished, so results can be shown. */
export function fastPhasesDone(report: IProjectReport): boolean {
	return report.state !== 'running' || FAST_PHASES.every(id => isPhaseFinished(report.phases.find(phase => phase.id === id)));
}

/** Findings that run without asking (on trust, on open, or from an auto-run config), not ignored. */
export function autoRunFindings(report: IProjectReport): IProjectFinding[] {
	return report.findings.filter(finding => !finding.ignored && (finding.category === 'autoRun' || finding.runsWhen === 'onTrust' || finding.runsWhen === 'onOpen'));
}

/** The `count` most severe findings that are not ignored and above info. */
export function topFindings(report: IProjectReport, count: number): IProjectFinding[] {
	return report.findings
		.filter(finding => !finding.ignored && finding.severity !== 'info')
		.map((finding, index) => ({ finding, index }))
		.sort((a, b) => severityRank(a.finding.severity) - severityRank(b.finding.severity) || a.index - b.index)
		.slice(0, count)
		.map(entry => entry.finding);
}

/** Filters of the report's finding list. */
export interface IFindingFilter {
	readonly query: string;
	/** Empty: every category. */
	readonly categories: ReadonlySet<FindingCategory>;
	readonly showIgnored: boolean;
}

/** Findings matching the filter; the query matches every word against title, path, rule and text. */
export function filterFindings(findings: readonly IProjectFinding[], filter: IFindingFilter): IProjectFinding[] {
	const words = filter.query.toLowerCase().split(/\s+/).filter(word => word.length > 0);
	return findings.filter(finding => {
		if (finding.ignored && !filter.showIgnored) {
			return false;
		}
		if (filter.categories.size > 0 && !filter.categories.has(finding.category)) {
			return false;
		}
		if (words.length === 0) {
			return true;
		}
		const haystack = [finding.title, finding.path ?? '', finding.ruleId, finding.what, finding.how, finding.category].join('\n').toLowerCase();
		return words.every(word => haystack.includes(word));
	});
}

/** A usable answer of {@link LocalCodeProjectCheckCommands.GetReport}. */
export type ProjectReportAnswer =
	| { readonly kind: 'report'; readonly report: IProjectReport }
	| { readonly kind: 'unchanged' }
	| { readonly kind: 'lost' }
	| { readonly kind: 'none' };

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null;
}

/** Checks an answer of `getReport`; `undefined` when it is unusable. */
export function parseReportAnswer(value: unknown): ProjectReportAnswer | undefined {
	if (value === undefined || value === null) {
		return { kind: 'none' };
	}
	if (!isRecord(value)) {
		return undefined;
	}
	if (value.version === 1 && typeof value.scanId === 'string' && typeof value.revision === 'number' && Array.isArray(value.phases) && Array.isArray(value.findings) && Array.isArray(value.tasks)) {
		return { kind: 'report', report: value as unknown as IProjectReport };
	}
	if (value.unchanged === true) {
		return { kind: 'unchanged' };
	}
	if (value.state === 'lost') {
		return { kind: 'lost' };
	}
	return undefined;
}

// ---- Chat ----------------------------------------------------------------------------------

function findingLocation(finding: IProjectFinding): string {
	if (!finding.path) {
		return localize('lcpc.query.project', "this project");
	}
	return finding.line ? `${finding.path}:${finding.line}` : finding.path;
}

/** The chat question of "Explain" (asked in Ask mode). */
export function explainQuery(finding: IProjectFinding): string {
	return localize('lcpc.query.explain', "Explain this Project Check finding: \"{0}\" in {1}. What does this code do, could it harm my computer or data, and when would it run? Only explain it: don't run or change anything.", finding.title, findingLocation(finding));
}

/** The chat request of "Fix with LocalCode" (Edit mode). */
export function fixQuery(finding: IProjectFinding): string {
	return finding.fix
		? localize('lcpc.query.fixWithHint', "Fix this Project Check finding: \"{0}\" in {1}. Suggested fix: {2} Make the smallest safe change, and don't run anything from the project.", finding.title, findingLocation(finding), finding.fix)
		: localize('lcpc.query.fix', "Fix this Project Check finding: \"{0}\" in {1}. Make the smallest safe change, and don't run anything from the project.", finding.title, findingLocation(finding));
}

// ---- Labels --------------------------------------------------------------------------------

/** "Critical", "High", … */
export function severityLabel(severity: ProjectSeverity): string {
	switch (severity) {
		case 'critical': return localize('lcpc.severity.critical', "Critical");
		case 'high': return localize('lcpc.severity.high', "High");
		case 'medium': return localize('lcpc.severity.medium', "Medium");
		case 'low': return localize('lcpc.severity.low', "Low");
		default: return localize('lcpc.severity.info', "Info");
	}
}

/** "Looks Safe", "Review", "Dangerous". */
export function verdictLabel(verdict: IProjectScore['verdict']): string {
	switch (verdict) {
		case 'looksSafe': return localize('lcpc.verdict.safe', "Looks Safe");
		case 'review': return localize('lcpc.verdict.review', "Needs Review");
		default: return localize('lcpc.verdict.dangerous', "Dangerous");
	}
}

/** When flagged code would run, in plain words. */
export function runsWhenLabel(runsWhen: RunsWhen | undefined): string | undefined {
	switch (runsWhen) {
		case 'onTrust': return localize('lcpc.runs.trust', "Runs when you trust this folder");
		case 'onOpen': return localize('lcpc.runs.open', "Runs when the folder opens (after trust)");
		case 'onInstall': return localize('lcpc.runs.install', "Runs when you install dependencies");
		case 'onBuild': return localize('lcpc.runs.build', "Runs when you build");
		case 'onTest': return localize('lcpc.runs.test', "Runs when you run the tests");
		case 'onGit': return localize('lcpc.runs.git', "Runs when you use git in this folder");
		case 'onRun': return localize('lcpc.runs.run', "Runs when you run the project");
		default: return undefined;
	}
}

/** Name of a scan phase. */
export function phaseLabel(id: ProjectPhaseId): string {
	switch (id) {
		case 'detect': return localize('lcpc.phase.detect', "Detecting project");
		case 'harm': return localize('lcpc.phase.harm', "Harm check");
		case 'dependencies': return localize('lcpc.phase.dependencies', "Dependencies");
		case 'binaries': return localize('lcpc.phase.binaries', "Bundled binaries");
		case 'bugs': return localize('lcpc.phase.bugs', "Bugs and vulnerabilities");
		default: return localize('lcpc.phase.ai', "AI review");
	}
}

/** Why a phase was skipped. */
export function skipReasonLabel(reason: SkipReason | undefined): string {
	switch (reason) {
		case 'offline': return localize('lcpc.skip.offline', "Skipped: offline");
		case 'needsConsent': return localize('lcpc.skip.needsConsent', "Waiting for your permission");
		case 'noConsent': return localize('lcpc.skip.noConsent', "Skipped: online check not allowed");
		case 'dataLimit': return localize('lcpc.skip.dataLimit', "Skipped: data limit reached");
		case 'lowPower': return localize('lcpc.skip.lowPower', "Skipped: low power mode");
		case 'noModel': return localize('lcpc.skip.noModel', "Skipped: no local model installed");
		case 'notInstalled': return localize('lcpc.skip.notInstalled', "Skipped: OpenGrep isn't installed");
		case 'disabled': return localize('lcpc.skip.disabled', "Skipped: turned off in settings");
		case 'timeBudget': return localize('lcpc.skip.timeBudget', "Stopped: time limit reached");
		case 'nothingToCheck': return localize('lcpc.skip.nothing', "Nothing to check");
		default: return localize('lcpc.skip.generic', "Skipped");
	}
}

/** Name of a finding category (filter chips). */
export function categoryLabel(category: FindingCategory): string {
	switch (category) {
		case 'autoRun': return localize('lcpc.category.autoRun', "Runs Without Asking");
		case 'malicious': return localize('lcpc.category.malicious', "Harmful Code");
		case 'obfuscation': return localize('lcpc.category.obfuscation', "Hidden Code");
		case 'exfiltration': return localize('lcpc.category.exfiltration', "Sends Data Out");
		case 'persistence': return localize('lcpc.category.persistence', "Persistence");
		case 'securityTampering': return localize('lcpc.category.tampering', "Disables Security");
		case 'secrets': return localize('lcpc.category.secrets', "Secrets");
		case 'vulnerability': return localize('lcpc.category.vulnerability', "Vulnerabilities");
		case 'dependency': return localize('lcpc.category.dependency', "Dependencies");
		case 'typosquat': return localize('lcpc.category.typosquat', "Look-Alike Packages");
		case 'binary': return localize('lcpc.category.binary', "Binaries");
		case 'aiReview': return localize('lcpc.category.ai', "AI Review");
		default: return localize('lcpc.category.config', "Configuration");
	}
}
