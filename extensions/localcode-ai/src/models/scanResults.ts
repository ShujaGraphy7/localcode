/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Security scan findings: OpenGrep/Semgrep JSON and secrets, and how they are summarized (no vscode import).

export type FindingSeverity = 'error' | 'warning' | 'info';

export interface Finding {
	readonly file: string;
	/** 1-based. */
	readonly line: number;
	readonly column: number;
	readonly endLine: number;
	readonly endColumn: number;
	readonly ruleId: string;
	readonly severity: FindingSeverity;
	readonly message: string;
	readonly source: 'OpenGrep' | 'Secrets';
	readonly cwe?: string;
	readonly url?: string;
}

interface SemgrepJson {
	results?: { check_id?: string; path?: string; start?: { line?: number; col?: number }; end?: { line?: number; col?: number }; extra?: { message?: string; severity?: string; metadata?: { cwe?: string | string[]; references?: string[]; source?: string } } }[];
}

/** OpenGrep (or Semgrep) `--json` output. */
export function parseSemgrepJson(output: string): Finding[] {
	const start = output.indexOf('{');
	if (start < 0) {
		return [];
	}
	let json: SemgrepJson;
	try {
		json = JSON.parse(output.slice(start)) as SemgrepJson;
	} catch {
		return [];
	}
	return (json.results ?? []).filter(r => r.path && r.start?.line).map(r => {
		const sev = (r.extra?.severity ?? '').toUpperCase();
		const cwe = r.extra?.metadata?.cwe;
		return {
			file: r.path!,
			line: r.start!.line!,
			column: r.start?.col ?? 1,
			endLine: r.end?.line ?? r.start!.line!,
			endColumn: r.end?.col ?? (r.start?.col ?? 1) + 1,
			ruleId: (r.check_id ?? 'rule').split('.').slice(-3).join('.'),
			severity: sev === 'ERROR' || sev === 'CRITICAL' || sev === 'HIGH' ? 'error' : sev === 'WARNING' || sev === 'MEDIUM' ? 'warning' : 'info',
			message: (r.extra?.message ?? '').replace(/\s+/g, ' ').trim(),
			source: 'OpenGrep' as const,
			...(cwe ? { cwe: (Array.isArray(cwe) ? cwe[0] : cwe).split(':')[0] } : {}),
			...(r.extra?.metadata?.source || r.extra?.metadata?.references?.[0] ? { url: r.extra?.metadata?.source ?? r.extra?.metadata?.references?.[0] } : {}),
		};
	});
}

/** A secret found in a file, as a finding (line and column from a text offset). */
export function secretFinding(file: string, text: string, index: number, length: number, kind: string): Finding {
	const before = text.slice(0, index);
	const line = before.split('\n').length;
	const column = index - before.lastIndexOf('\n');
	const inside = text.slice(index, index + length).split('\n');
	return {
		file, line, column,
		endLine: line + inside.length - 1,
		endColumn: inside.length > 1 ? inside[inside.length - 1].length + 1 : column + length,
		ruleId: `secret.${kind}`,
		severity: 'error',
		message: `A ${kind.replace(/-/g, ' ')} appears to be written in the code. Move it to an environment variable or a secret store, and replace (rotate) it if it was ever committed.`,
		source: 'Secrets',
	};
}

const RANK: Record<FindingSeverity, number> = { error: 0, warning: 1, info: 2 };

/** Findings at or above a minimum severity, most severe first. */
export function filterFindings(findings: readonly Finding[], minSeverity: FindingSeverity): Finding[] {
	return findings.filter(f => RANK[f.severity] <= RANK[minSeverity]).sort((a, b) => RANK[a.severity] - RANK[b.severity] || a.file.localeCompare(b.file) || a.line - b.line);
}

/** A short Markdown summary for chat (/scan) and the model. */
export function summarizeFindings(findings: readonly Finding[], engine: string, limit = 40): string {
	if (!findings.length) {
		return `No security problems found (${engine}). A scan can't prove code is safe, but nothing matched its rules.`;
	}
	const counts = { error: 0, warning: 0, info: 0 };
	findings.forEach(f => counts[f.severity]++);
	const lines = [`${findings.length} findings (${engine}): ${counts.error} high, ${counts.warning} medium, ${counts.info} low.`];
	for (const f of findings.slice(0, limit)) {
		lines.push(`- [${f.severity === 'error' ? 'high' : f.severity === 'warning' ? 'medium' : 'low'}] ${f.file}:${f.line} — ${f.message}${f.cwe ? ` (${f.cwe})` : ''} [${f.ruleId}]`);
	}
	if (findings.length > limit) {
		lines.push(`… ${findings.length - limit} more in the Problems panel.`);
	}
	return lines.join('\n');
}
