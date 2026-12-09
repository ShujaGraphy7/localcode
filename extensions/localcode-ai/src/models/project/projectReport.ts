/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Project Check: the data exchanged between LocalCode's core UI and this extension.
 * Keep in sync with src/vs/workbench/contrib/localCodeProjectCheck/common/localCodeProjectCheck.ts.
 */

export const PROJECT_CHECK_COMMANDS = {
	/** (IStartScanArgs) => { scanId: string } */
	startScan: 'localcode.project.startScan',
	/** (IGetReportArgs) => IProjectReport | { unchanged: true } | { state: 'lost' } | undefined (no report yet) */
	getReport: 'localcode.project.getReport',
	/** ({ scanId }) => void */
	cancelScan: 'localcode.project.cancelScan',
	/** ({ paths: string[] (uri strings) }) => { newFindings: IProjectFinding[] } */
	recheck: 'localcode.project.recheck',
	/** ({ allow: boolean; remember: boolean }) => void */
	setOsvConsent: 'localcode.project.setOsvConsent',
	/** ({ taskId: string; variant?: 'noScripts' }) => { ok: boolean; message?: string } */
	runTask: 'localcode.project.runTask',
	/** ({ id: string; ignored: boolean }) => void */
	ignoreFinding: 'localcode.project.ignoreFinding',
	/** () => string (Markdown of the last report) */
	exportMarkdown: 'localcode.project.exportMarkdown',
} as const;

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
