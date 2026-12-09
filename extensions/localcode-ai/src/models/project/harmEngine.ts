/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Project Check: runs the harm rules on files and combines weak signals into findings (no vscode import).

import { fnv1a64 } from '../chunker';
import { redactSecrets } from '../secrets';
import type { IAutorunRef } from './autorunChecks';
import { COMPOSITE_RULES, CompositeRule, HARM_RULES, HarmRule, HarmSignal } from './harmRules';
import { analyzeObfuscation, revealHiddenCharacters } from './obfuscation';
import { FindingConfidence, IProjectFinding, ISnippet, ProjectSeverity, RunsWhen, SEVERITY_ORDER } from './projectReport';

/** Lines are cut to this length before any regex runs. */
export const MAX_LINE_LENGTH = 4000;
const SNIPPET_WIDTH = 240;
const MAX_FINDINGS_PER_RULE = 3;
const MAX_MATCHES_PER_RULE = 20;
const MAX_EVIDENCE_PER_SIGNAL = 3;

/** Tests, fixtures, docs and examples: findings there drop one confidence step. */
export const LOW_TRUST_PATH = /(?:^|\/)(?:tests?|__tests__|spec|specs|fixtures?|__fixtures__|__mocks__|testdata|test-data|examples?|samples?|docs?|documentation|demos?)(?:\/|$)|\.(?:test|spec)\.\w+$|_test\.(?:go|py)$|(?:^|\/)test_[^/]*\.py$/i;
/** Container builds and CI run in a sandbox: findings there drop two severity steps. */
const SANDBOXED_PATH = /(?:^|\/)(?:Dockerfile|Containerfile)(?:\.[\w.-]+)?$|(?:^|\/)\.github\/workflows\/|(?:^|\/)\.gitlab-ci\.yml$|(?:^|\/)\.circleci\/|(?:^|\/)azure-pipelines\.ya?ml$/i;
/** Prose, data and lockfiles are not scanned. */
const NOT_SCANNED = /\.(?:md|markdown|mdx|rst|txt|adoc|svg|map|csv|tsv|lock|log)$|(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|go\.sum|composer\.lock|poetry\.lock|Pipfile\.lock|Cargo\.lock|Gemfile\.lock|LICENSE|NOTICE|CHANGELOG)$/i;
/** Signals that make a low-severity file worth escalating when something runs it automatically. */
const RISKY_SIGNALS: readonly HarmSignal[] = ['sensitiveRead', 'exfil', 'reverseShell', 'miner', 'persistence', 'tamper', 'download', 'envHarvest'];
/** Moments when code runs without the user choosing to run it. */
const AUTOMATIC: ReadonlySet<RunsWhen> = new Set<RunsWhen>(['onTrust', 'onOpen', 'onInstall', 'onGit']);
const RUNS_WHEN_RANK: Record<RunsWhen, number> = { onTrust: 0, onOpen: 1, onInstall: 2, onGit: 3, onBuild: 4, onTest: 5, onRun: 6, unknown: 7 };

/** Where a signal was seen. */
export interface ISignalEvidence {
	readonly ruleId: string;
	/** 1-based. */
	readonly line: number;
	readonly snippet: ISnippet;
	/** The finding raised for it, if the rule raises findings. */
	readonly findingId?: string;
}

/** What one file's scan found. */
export interface IFileScan {
	readonly path: string;
	readonly file?: string;
	readonly findings: readonly IProjectFinding[];
	readonly signals: Readonly<Partial<Record<HarmSignal, readonly ISignalEvidence[]>>>;
}

/** Plain-words "when it runs", e.g. "when you install dependencies". */
export function describeRunsWhen(runsWhen: RunsWhen): string {
	switch (runsWhen) {
		case 'onTrust': return 'when you trust this folder';
		case 'onOpen': return 'when you open this folder';
		case 'onInstall': return 'when you install dependencies';
		case 'onBuild': return 'when you build the project';
		case 'onTest': return 'when you run the tests';
		case 'onGit': return 'when Git runs in this folder';
		case 'onRun': return 'when you run or debug the project';
		default: return 'at some point';
	}
}

/** Severity `steps` levels lower (never below info). */
export function lowerSeverity(severity: ProjectSeverity, steps = 1): ProjectSeverity {
	return SEVERITY_ORDER[Math.min(SEVERITY_ORDER.length - 1, SEVERITY_ORDER.indexOf(severity) + steps)];
}

/** Severity `steps` levels higher (never above critical). */
export function raiseSeverity(severity: ProjectSeverity, steps = 1): ProjectSeverity {
	return SEVERITY_ORDER[Math.max(0, SEVERITY_ORDER.indexOf(severity) - steps)];
}

function lowerConfidence(confidence: FindingConfidence): FindingConfidence {
	return confidence === 'high' ? 'medium' : 'low';
}

/** Stable finding id: fnv1a64(ruleId|path|normalized match). */
export function findingId(ruleId: string, path: string, match: string): string {
	return fnv1a64(`${ruleId}|${path}|${match.replace(/\s+/g, ' ').trim().toLowerCase()}`);
}

function clip(line: string): string {
	return line.length > SNIPPET_WIDTH ? `${line.slice(0, SNIPPET_WIDTH - 1)}…` : line;
}

/**
 * At most 5 lines around a match (2 before, 2 after), each at most 240 characters, with secrets
 * redacted and invisible or direction characters shown as `<U+XXXX>`. `start`/`end` are 0-based
 * columns of the match in `lines[index]`.
 */
export function makeSnippet(lines: readonly string[], index: number, start: number, end: number): ISnippet {
	const first = Math.max(0, index - 2);
	const last = Math.min(lines.length - 1, index + 2);
	const out: string[] = [];
	let highlight: ISnippet['highlight'];
	for (let i = first; i <= last; i++) {
		const raw = (lines[i] ?? '').replace(/\r$/, '');
		if (i !== index) {
			out.push(clip(redactSecrets(revealHiddenCharacters(raw.length > 4 * SNIPPET_WIDTH ? raw.slice(0, 4 * SNIPPET_WIDTH) : raw)).text));
			continue;
		}
		const s = Math.min(start, raw.length);
		const e = Math.max(s, Math.min(end, raw.length));
		const before = revealHiddenCharacters(raw.slice(Math.max(0, s - SNIPPET_WIDTH), s));
		const match = revealHiddenCharacters(raw.slice(s, Math.min(e, s + SNIPPET_WIDTH)));
		const after = revealHiddenCharacters(raw.slice(e, e + SNIPPET_WIDTH));
		let hs = before.length;
		let text = before + match + after;
		// Keep the match in view: start the window shortly before it.
		if (hs + match.length > SNIPPET_WIDTH - 1) {
			const cut = Math.max(0, hs - 40);
			text = `…${text.slice(cut)}`;
			hs = hs - cut + 1;
		}
		text = clip(text);
		const redacted = redactSecrets(text).text;
		if (redacted !== text) {
			const at = redacted.indexOf(match);
			text = redacted;
			hs = at;
		}
		const he = Math.min(text.length, hs + match.length);
		if (hs >= 0 && he > hs) {
			highlight = { line: i + 1, start: hs, end: he };
		}
		out.push(text);
	}
	return highlight ? { startLine: first + 1, lines: out, highlight } : { startLine: first + 1, lines: out };
}

const GLOBAL_CACHE = new WeakMap<RegExp, RegExp>();

function globalOf(re: RegExp): RegExp {
	let g = GLOBAL_CACHE.get(re);
	if (!g) {
		g = new RegExp(re.source, `${re.flags.replace(/[gyd]/g, '')}gd`);
		GLOBAL_CACHE.set(re, g);
	}
	return g;
}

function lineIndexAt(lineStarts: readonly number[], offset: number): number {
	let lo = 0;
	let hi = lineStarts.length - 1;
	while (lo < hi) {
		const mid = (lo + hi + 1) >> 1;
		if (lineStarts[mid] <= offset) {
			lo = mid;
		} else {
			hi = mid - 1;
		}
	}
	return lo;
}

/** Options for `scanFileText`. */
export interface IScanFileOptions {
	/** File URI string, copied to findings. */
	readonly file?: string;
	/** Also run the obfuscation heuristics (default true). */
	readonly obfuscation?: boolean;
}

/**
 * Runs the line rules (and the obfuscation heuristics) on one file. Lines are cut to 4k characters
 * before matching; at most 3 findings per rule and file.
 */
export function scanFileText(rel: string, text: string, rules: readonly HarmRule[] = HARM_RULES, options: IScanFileOptions = {}): IFileScan {
	const path = rel.replace(/\\/g, '/').replace(/^\.\//, '');
	const signals: Partial<Record<HarmSignal, ISignalEvidence[]>> = {};
	const findings: IProjectFinding[] = [];
	const fileProp = options.file ? { file: options.file } : {};
	if (NOT_SCANNED.test(path)) {
		return { path, ...fileProp, findings, signals };
	}
	const lowTrust = LOW_TRUST_PATH.test(path);
	const sandboxed = SANDBOXED_PATH.test(path);
	const rawLines = text.split('\n');
	const lines = rawLines.some(l => l.length > MAX_LINE_LENGTH) ? rawLines.map(l => l.length > MAX_LINE_LENGTH ? l.slice(0, MAX_LINE_LENGTH) : l) : rawLines;
	const capped = lines === rawLines ? text : lines.join('\n');
	const lower = capped.toLowerCase();
	const lineStarts: number[] = [];
	for (let i = 0, offset = 0; i < lines.length; i++) {
		lineStarts.push(offset);
		offset += lines[i].length + 1;
	}
	const seen = new Set<string>();

	const addEvidence = (signal: HarmSignal, evidence: ISignalEvidence) => {
		const list = signals[signal] ??= [];
		if (list.length < MAX_EVIDENCE_PER_SIGNAL && !list.some(e => e.ruleId === evidence.ruleId && e.line === evidence.line)) {
			list.push(evidence);
		}
	};

	for (const rule of rules) {
		if ((rule.paths && !rule.paths.test(path)) || !rule.hints.some(h => lower.includes(h))) {
			continue;
		}
		const re = globalOf(rule.pattern);
		re.lastIndex = 0;
		let matches = 0;
		let raised = 0;
		let m: RegExpExecArray | null;
		while ((m = re.exec(capped)) && matches < MAX_MATCHES_PER_RULE) {
			if (!m[0].length) {
				re.lastIndex++;
				continue;
			}
			const index = lineIndexAt(lineStarts, m.index);
			const lineText = lines[index];
			if (rule.unless?.test(lineText)) {
				continue;
			}
			matches++;
			const span = m.indices?.groups?.hit ?? m.indices?.groups?.file ?? m.indices?.[0] ?? [m.index, m.index + m[0].length];
			const start = span[0] - lineStarts[index];
			const end = Math.min(lineText.length, span[1] - lineStarts[index]);
			const snippet = makeSnippet(rawLines, index, start, end);
			let id: string | undefined;
			if (!rule.signalOnly && raised < MAX_FINDINGS_PER_RULE) {
				// The whole line, not just the match: some matches are only the tail (`| sh` of
				// `curl … | sh`), so two different commands in one file would share an id.
				const candidate = findingId(rule.id, path, lineText);
				const lineKey = `${rule.id}:${index}`;
				if (!seen.has(candidate) && !seen.has(lineKey)) {
					seen.add(candidate);
					seen.add(lineKey);
					raised++;
					id = candidate;
					findings.push({
						id, ruleId: rule.id, category: rule.category,
						severity: sandboxed ? lowerSeverity(rule.severity, 2) : rule.severity,
						confidence: lowTrust ? lowerConfidence(rule.confidence) : rule.confidence,
						source: 'harm', title: rule.title, what: rule.what, how: rule.how,
						...(rule.fix ? { fix: rule.fix } : {}), ...fileProp, path, line: index + 1, column: start + 1, snippet,
						...(rule.cwe ? { cwe: rule.cwe } : {}),
					});
				}
			}
			for (const signal of rule.signals) {
				addEvidence(signal, { ruleId: rule.id, line: index + 1, snippet, ...(id ? { findingId: id } : {}) });
			}
		}
		re.lastIndex = 0;
	}

	if (options.obfuscation !== false) {
		for (const hit of analyzeObfuscation(path, text)) {
			const id = findingId(hit.ruleId, path, '');
			const snippet = makeSnippet(rawLines, hit.line - 1, hit.column, hit.column + hit.length);
			findings.push({
				id, ruleId: hit.ruleId, category: 'obfuscation', severity: hit.severity,
				confidence: lowTrust ? lowerConfidence(hit.confidence) : hit.confidence,
				source: 'harm', title: hit.title, what: hit.what, how: hit.how, fix: hit.fix, ...fileProp, path,
				line: hit.line, column: hit.column + 1, snippet, cwe: 'CWE-506',
			});
			if (hit.obfuscated) {
				addEvidence('obfuscated', { ruleId: hit.ruleId, line: hit.line, snippet, findingId: id });
			}
		}
	}
	return { path, ...fileProp, findings, signals };
}

function compositeFires(rule: CompositeRule, signals: IFileScan['signals']): ISignalEvidence[] | undefined {
	const required = rule.all.map(s => signals[s]);
	if (required.some(list => !list?.length)) {
		return undefined;
	}
	let any: readonly ISignalEvidence[] | undefined;
	if (rule.anyOf) {
		any = rule.anyOf.map(s => signals[s]).find(list => list?.length);
		if (!any) {
			return undefined;
		}
	}
	const lists = (any ? [...required, any] : required).map(list => list ?? []);
	// When one rule gives every signal (e.g. `curl | sh` is both download and exec), its own finding says it all.
	const single = lists[0].some(e => lists.every(list => list.some(o => o.ruleId === e.ruleId)));
	return single ? undefined : lists.flat();
}

const sevRank = (s: ProjectSeverity) => SEVERITY_ORDER.indexOf(s);

/** Composite findings for one file. */
function compositeFindings(scan: IFileScan, rules: readonly CompositeRule[]): IProjectFinding[] {
	const fired: { rule: CompositeRule; evidence: ISignalEvidence[] }[] = [];
	for (const rule of rules) {
		const evidence = compositeFires(rule, scan.signals);
		if (evidence) {
			fired.push({ rule, evidence });
		}
	}
	const kept = fired.filter(({ rule }) => !fired.some(other => other.rule !== rule && (
		other.rule.supersedes?.includes(rule.id)
		|| (sevRank(other.rule.severity) <= sevRank(rule.severity) && rule.all.every(s => other.rule.all.includes(s)) && other.rule.all.length > rule.all.length)
	)));
	const lowTrust = LOW_TRUST_PATH.test(scan.path);
	const sandboxed = SANDBOXED_PATH.test(scan.path);
	return kept.map(({ rule, evidence }) => {
		const first = [...evidence].sort((a, b) => a.line - b.line)[0];
		const related = [...new Set(evidence.map(e => e.findingId).filter((id): id is string => !!id))];
		return {
			id: findingId(rule.id, scan.path, ''), ruleId: rule.id, category: rule.category,
			severity: sandboxed ? lowerSeverity(rule.severity, 2) : rule.severity,
			confidence: lowTrust ? lowerConfidence(rule.confidence) : rule.confidence,
			source: 'harm' as const, title: rule.title, what: rule.what, how: rule.how,
			...(rule.fix ? { fix: rule.fix } : {}), ...(scan.file ? { file: scan.file } : {}), path: scan.path,
			line: first.line, snippet: first.snippet, ...(related.length ? { related } : {}), ...(rule.cwe ? { cwe: rule.cwe } : {}),
		};
	});
}

function refCovers(ref: IAutorunRef, finding: IProjectFinding, path: string): boolean {
	const target = ref.path;
	const pathMatches = target.endsWith('/') ? path.startsWith(target) : path === target;
	return pathMatches && (ref.line === undefined || finding.line === ref.line);
}

/**
 * Combines per-file scans: adds composite findings (several weak signals in one file), marks when
 * flagged code runs (from auto-run references), and raises `harm.autoRunChain` when something that
 * runs automatically leads to risky code.
 */
export function combine(files: readonly IFileScan[], autorunRefs: readonly IAutorunRef[], rules: readonly CompositeRule[] = COMPOSITE_RULES): IProjectFinding[] {
	const out: IProjectFinding[] = [];
	for (const scan of files) {
		const findings: IProjectFinding[] = [...scan.findings, ...compositeFindings(scan, rules)];
		const refs = autorunRefs.filter(r => r.path.endsWith('/') ? scan.path.startsWith(r.path) : r.path === scan.path);
		if (!refs.length) {
			out.push(...findings);
			continue;
		}
		const runsWhen = new Map<string, RunsWhen>();
		const chains: IProjectFinding[] = [];
		for (const ref of refs) {
			const covered = findings.filter(f => refCovers(ref, f, scan.path));
			for (const f of covered) {
				const current = runsWhen.get(f.id);
				if (current === undefined || RUNS_WHEN_RANK[ref.runsWhen] < RUNS_WHEN_RANK[current]) {
					runsWhen.set(f.id, ref.runsWhen);
				}
			}
			const worst = covered.filter(f => f.severity !== 'info').sort((a, b) => sevRank(a.severity) - sevRank(b.severity))[0];
			if (!worst) {
				continue;
			}
			const automatic = AUTOMATIC.has(ref.runsWhen);
			const risky = RISKY_SIGNALS.some(s => scan.signals[s]?.some(e => ref.line === undefined || e.line === ref.line));
			let severity: ProjectSeverity | undefined;
			if (worst.severity === 'critical' || worst.severity === 'high') {
				severity = automatic ? 'critical' : 'high';
			} else if (worst.severity === 'medium') {
				severity = automatic ? 'high' : 'medium';
			} else if (risky) {
				severity = 'medium';
			}
			if (!severity) {
				continue;
			}
			const when = describeRunsWhen(ref.runsWhen);
			const via = ref.command ? `\`${ref.command}\`` : `\`${scan.path}\``;
			const target = ref.fromPath === scan.path && ref.line !== undefined ? 'which' : `which runs \`${scan.path}\`, which`;
			chains.push({
				id: findingId('harm.autoRunChain', `${ref.fromPath}:${ref.fromLine}`, `${scan.path}|${worst.ruleId}`),
				ruleId: 'harm.autoRunChain', category: 'autoRun', severity,
				confidence: worst.confidence === 'low' ? 'medium' : 'high',
				source: 'harm',
				title: `Risky code runs automatically ${when}`,
				what: `\`${ref.fromPath}\` (line ${ref.fromLine}) runs ${via} ${when}, ${target} ${worst.title.charAt(0).toLowerCase()}${worst.title.slice(1)}.`,
				how: `${worst.how} You don't have to run anything yourself: it happens ${when}.`,
				fix: ref.runsWhen === 'onInstall'
					? 'Don\'t install dependencies until you have reviewed this code. If you must, install without scripts (for example `npm ci --ignore-scripts`).'
					: 'Don\'t trust this folder until you have reviewed this code and removed the entry that runs it.',
				...(scan.file ? { file: scan.file } : {}), path: scan.path, line: worst.line,
				...(worst.snippet ? { snippet: worst.snippet } : {}),
				runsWhen: ref.runsWhen,
				related: ref.findingId ? [ref.findingId, worst.id] : [worst.id],
				...(worst.cwe ? { cwe: worst.cwe } : {}),
			});
		}
		for (const f of findings) {
			const when = runsWhen.get(f.id);
			out.push(when && !f.runsWhen ? { ...f, runsWhen: when } : f);
		}
		const chainIds = new Set<string>();
		for (const chain of chains) {
			if (!chainIds.has(chain.id)) {
				chainIds.add(chain.id);
				out.push(chain);
			}
		}
	}
	return out;
}
