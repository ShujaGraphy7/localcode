/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Project Check: merging, sorting, diffing and exporting findings (no vscode import).

import { Finding } from '../scanResults';
import { describeRunsWhen, findingId } from './harmEngine';
import { FindingConfidence, IProjectFinding, IProjectPhase, IProjectReport, ISnippet, ProjectSeverity, SEVERITY_ORDER } from './projectReport';

/** Reports keep at most this many findings. */
export const MAX_FINDINGS = 300;

const CONFIDENCE_ORDER: readonly FindingConfidence[] = ['high', 'medium', 'low'];
const sevRank = (s: ProjectSeverity) => SEVERITY_ORDER.indexOf(s);

/** Most severe first, then most confident, rule findings before AI ones, then by path and line. */
export function compareFindings(a: IProjectFinding, b: IProjectFinding): number {
	return sevRank(a.severity) - sevRank(b.severity)
		|| CONFIDENCE_ORDER.indexOf(a.confidence) - CONFIDENCE_ORDER.indexOf(b.confidence)
		|| Number(a.source === 'ai') - Number(b.source === 'ai')
		|| (a.path ?? '').localeCompare(b.path ?? '')
		|| (a.line ?? 0) - (b.line ?? 0)
		|| a.id.localeCompare(b.id);
}

/**
 * Merges finding lists: one finding per id (the more severe one, keeping `runsWhen` and `ignored`
 * from either), sorted with `compareFindings`, cut to `cap`.
 */
export function mergeFindings(lists: readonly (readonly IProjectFinding[])[], cap = MAX_FINDINGS): IProjectFinding[] {
	const byId = new Map<string, IProjectFinding>();
	for (const list of lists) {
		for (const f of list) {
			const existing = byId.get(f.id);
			if (!existing) {
				byId.set(f.id, f);
				continue;
			}
			const [keep, other] = sevRank(f.severity) < sevRank(existing.severity) ? [f, existing] : [existing, f];
			byId.set(f.id, {
				...keep,
				...(keep.runsWhen || !other.runsWhen ? {} : { runsWhen: other.runsWhen }),
				...(keep.ignored || other.ignored ? { ignored: true as const } : {}),
			});
		}
	}
	return [...byId.values()].sort(compareFindings).slice(0, cap);
}

/** Marks findings whose id is in `ignoredIds` as ignored (and clears the mark on others). */
export function applyIgnored(findings: readonly IProjectFinding[], ignoredIds: ReadonlySet<string>): IProjectFinding[] {
	return findings.map(f => {
		if (ignoredIds.has(f.id)) {
			return f.ignored ? f : { ...f, ignored: true as const };
		}
		if (!f.ignored) {
			return f;
		}
		const { ignored: _ignored, ...rest } = f;
		return rest;
	});
}

/** Number of findings per severity, ignored ones left out. */
export function findingCounts(findings: readonly IProjectFinding[]): Record<ProjectSeverity, number> {
	const counts: Record<ProjectSeverity, number> = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
	for (const f of findings) {
		if (!f.ignored) {
			counts[f.severity]++;
		}
	}
	return counts;
}

/** Findings in `current` that weren't in `baseline`, not ignored, at or above `minSeverity`; marked `isNew`. */
export function diffNew(baseline: readonly IProjectFinding[], current: readonly IProjectFinding[], minSeverity: ProjectSeverity): IProjectFinding[] {
	const known = new Set(baseline.map(f => f.id));
	return current
		.filter(f => !known.has(f.id) && !f.ignored && sevRank(f.severity) <= sevRank(minSeverity))
		.map(f => ({ ...f, isNew: true as const }));
}

const SEVERITY_LABEL: Record<ProjectSeverity, string> = { critical: 'Critical', high: 'High', medium: 'Medium', low: 'Low', info: 'Info' };
const VERDICT_LABEL: Record<NonNullable<IProjectReport['score']>['verdict'], string> = { looksSafe: 'Looks safe', review: 'Review', dangerous: 'Dangerous' };

/** Longest run of backticks in any of `texts`. */
function longestBacktickRun(texts: readonly string[]): number {
	let longest = 0;
	for (const text of texts) {
		for (const m of text.matchAll(/`+/g)) {
			longest = Math.max(longest, m[0].length);
		}
	}
	return longest;
}

/** Inline code that can't be broken out of by backticks in `text`. */
function code(text: string): string {
	const ticks = '`'.repeat(longestBacktickRun([text]) + 1);
	return ticks.length > 1 || text.startsWith('`') || text.endsWith('`') ? `${ticks} ${text} ${ticks}` : `${ticks}${text}${ticks}`;
}

/** Plain text from the project or an AI, made inert in Markdown (no links, HTML or headings). */
function plain(text: string): string {
	return text.replace(/\r?\n/g, ' ').replace(/[\\<>[\]*_#|!]/g, '\\$&');
}

/** A fenced code block of a snippet, with line numbers; the fence is longer than any backtick run inside. */
function snippetBlock(snippet: ISnippet): string {
	const width = String(snippet.startLine + snippet.lines.length - 1).length;
	const lines = snippet.lines.map((l, i) => `${String(snippet.startLine + i).padStart(width)}  ${l}`);
	const fence = '`'.repeat(Math.max(3, longestBacktickRun(snippet.lines) + 1));
	return [fence, ...lines, fence].join('\n');
}

function findingMarkdown(f: IProjectFinding): string {
	const where = f.path ? `${code(`${f.path}${f.line ? `:${f.line}` : ''}`)} · ` : '';
	const meta = [f.category, `${f.confidence} confidence`, f.unverified ? 'AI review, unverified' : f.source];
	if (f.runsWhen && f.runsWhen !== 'unknown') {
		meta.push(`runs ${describeRunsWhen(f.runsWhen)}`);
	}
	if (f.cwe) {
		meta.push(f.cwe);
	}
	const parts = [
		`#### ${plain(f.title)}${f.ignored ? ' (ignored)' : ''}${f.isNew ? ' (new)' : ''}`,
		'',
		`${where}${meta.join(' · ')}`,
		'',
		`**What:** ${f.source === 'ai' ? plain(f.what) : f.what}`,
		'',
		`**How it could harm:** ${f.source === 'ai' ? plain(f.how) : f.how}`,
	];
	if (f.fix) {
		parts.push('', `**Fix:** ${f.source === 'ai' ? plain(f.fix) : f.fix}`);
	}
	if (f.snippet?.lines.length) {
		parts.push('', snippetBlock(f.snippet));
	}
	for (const ref of f.references ?? []) {
		if (/^https:\/\//.test(ref.url)) {
			parts.push('', `- [${plain(ref.label)}](<${ref.url.replace(/[<>\s]/g, encodeURIComponent)}>)`);
		}
	}
	return parts.join('\n');
}

function phaseLine(p: IProjectPhase): string {
	const state = p.state === 'skipped' && p.skipped ? `skipped (${p.skipped})` : p.state;
	return `- ${p.id}: ${state}, ${p.findings} finding${p.findings === 1 ? '' : 's'}${p.durationMs !== undefined ? `, ${(p.durationMs / 1000).toFixed(1)} s` : ''}${p.message ? ` — ${plain(p.message)}` : ''}`;
}

/** The whole report as Markdown (for "Export Markdown"). Text from the project is escaped. */
export function reportToMarkdown(report: IProjectReport): string {
	const out: string[] = [];
	const names = report.folders.map(f => f.name).join(', ') || 'Project';
	out.push(`# Project Check: ${plain(names)}`, '');
	out.push(`Scanned ${new Date(report.startedAt).toISOString()} · ${report.state}`, '');
	if (report.score) {
		out.push(`**Verdict:** ${VERDICT_LABEL[report.score.verdict]} · score ${report.score.score}/100`, '');
		for (const reason of report.score.reasons) {
			out.push(`- ${plain(reason)}`);
		}
		out.push('');
	}
	const c = report.findingCounts;
	out.push(`**Findings:** ${c.critical} critical, ${c.high} high, ${c.medium} medium, ${c.low} low, ${c.info} info.`, '');
	if (report.project) {
		out.push('## Project', '', plain(report.project.summary), '');
		if (report.project.languages.length) {
			out.push(`Languages: ${report.project.languages.map(l => `${plain(l.name)} (${l.files})`).join(', ')}`, '');
		}
	}

	const active = report.findings.filter(f => !f.ignored);
	const autoRun = active.filter(f => f.category === 'autoRun');
	if (autoRun.length) {
		out.push('## Runs Without Asking', '');
		for (const f of autoRun) {
			out.push(`- ${SEVERITY_LABEL[f.severity]}: ${plain(f.title)}${f.path ? ` (${code(f.path)})` : ''}`);
		}
		out.push('');
	}

	out.push('## Findings', '');
	if (!report.findings.length) {
		out.push('Nothing was found. A scan can\'t prove code is safe, but nothing matched.', '');
	}
	for (const severity of SEVERITY_ORDER) {
		const group = report.findings.filter(f => f.severity === severity);
		if (!group.length) {
			continue;
		}
		out.push(`### ${SEVERITY_LABEL[severity]} (${group.length})`, '');
		for (const f of group) {
			out.push(findingMarkdown(f), '');
		}
	}

	if (report.dependencies) {
		const d = report.dependencies;
		out.push('## Dependencies', '');
		out.push(`${d.ecosystems.map(e => `${plain(e.id)}: ${e.packages} packages`).join(', ') || 'No packages found'}. ${d.vulnerable} vulnerable, ${d.typosquats} possible typosquats, ${d.privateSkipped} private packages not checked online.`, '');
	}
	if (report.tasks.length) {
		out.push('## Suggested Tasks', '');
		for (const t of report.tasks) {
			out.push(`- ${plain(t.label)}${t.command ? `: ${code(t.command)}` : ''}${t.requiresTrust ? ' (needs a trusted folder)' : ''}`);
		}
		out.push('');
	}
	out.push('## Scan Details', '');
	out.push(`${report.limits.filesScanned} files scanned, ${report.limits.filesSkipped} skipped, ${Math.round(report.limits.bytesScanned / 1024)} KB read${report.limits.truncated ? ' (limits reached, not every file was checked)' : ''}.`, '');
	for (const note of report.limits.notes) {
		out.push(`- ${plain(note)}`);
	}
	for (const phase of report.phases) {
		out.push(phaseLine(phase));
	}
	return `${out.join('\n').replace(/\n{3,}/g, '\n\n').trim()}\n`;
}

/** An OpenGrep or secrets `Finding` as a Project Check finding. */
export function fromScanFinding(f: Finding, fileUri?: string): IProjectFinding {
	const secrets = f.source === 'Secrets';
	const path = f.file.replace(/\\/g, '/').replace(/^\.\//, '');
	const severity: ProjectSeverity = secrets ? 'high' : f.severity === 'error' ? 'high' : f.severity === 'warning' ? 'medium' : 'low';
	const kind = f.ruleId.replace(/^secret\./, '').replace(/-/g, ' ');
	const firstSentence = f.message.split(/(?<=\.)\s/)[0] ?? f.message;
	const title = secrets ? `Secret written in the code (${kind})` : firstSentence.length > 100 ? `${firstSentence.slice(0, 99)}…` : firstSentence || f.ruleId;
	return {
		id: findingId(`${f.source}:${f.ruleId}`, path, String(f.line)),
		ruleId: f.ruleId,
		category: secrets ? 'secrets' : 'vulnerability',
		severity,
		confidence: 'medium',
		source: f.source,
		title,
		what: f.message,
		how: secrets
			? 'Anyone with a copy of the project can use this secret to reach the account or service it belongs to.'
			: 'If an attacker can reach this code with their own input, they may be able to misuse it.',
		...(secrets ? { fix: 'Move it to an environment variable or a secret store, and replace (rotate) it if it was ever shared.' } : {}),
		...(fileUri ? { file: fileUri } : {}),
		path, line: f.line, endLine: f.endLine, column: f.column,
		...(f.cwe ? { cwe: f.cwe } : {}),
		...(f.url ? { references: [{ label: 'Rule documentation', url: f.url }] } : {}),
	};
}
