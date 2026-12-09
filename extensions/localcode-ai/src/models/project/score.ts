/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Project Check: the score and verdict (no vscode import).

import { FindingCategory, IProjectFinding, IProjectScore, ProjectSeverity, SEVERITY_ORDER } from './projectReport';

/** Points subtracted from 100 per finding. */
export const SEVERITY_PENALTY: Readonly<Record<ProjectSeverity, number>> = { critical: 40, high: 20, medium: 7, low: 2, info: 0 };
/** At most this many points are subtracted per category. */
export const CATEGORY_CAP = 45;
/** Categories where one high, high-confidence finding makes the project dangerous. */
const DANGEROUS_CATEGORIES: ReadonlySet<FindingCategory> = new Set<FindingCategory>(['autoRun', 'malicious', 'exfiltration', 'persistence']);

/** Findings that count: not ignored, and not from the (unverified) AI review. */
function counted(findings: readonly IProjectFinding[]): IProjectFinding[] {
	return findings.filter(f => !f.ignored && !f.unverified && f.source !== 'ai');
}

/**
 * Starts at 100 and subtracts per finding (critical 40, high 20, medium 7, low 2), at most 45 per
 * category. Dangerous when anything is critical, or high with high confidence in auto-run, malicious,
 * exfiltration or persistence code; Review when anything is high or medium; Looks safe otherwise.
 */
export function scoreFindings(findings: readonly IProjectFinding[]): IProjectScore {
	const list = counted(findings);
	const byCategory = new Map<FindingCategory, number>();
	for (const f of list) {
		byCategory.set(f.category, (byCategory.get(f.category) ?? 0) + SEVERITY_PENALTY[f.severity]);
	}
	let penalty = 0;
	for (const points of byCategory.values()) {
		penalty += Math.min(CATEGORY_CAP, points);
	}
	const score = Math.max(0, 100 - penalty);
	const critical = list.filter(f => f.severity === 'critical');
	const severeHigh = list.filter(f => f.severity === 'high' && f.confidence === 'high' && DANGEROUS_CATEGORIES.has(f.category));
	const reviewable = list.filter(f => f.severity === 'high' || f.severity === 'medium');
	const verdict: IProjectScore['verdict'] = critical.length || severeHigh.length ? 'dangerous' : reviewable.length ? 'review' : 'looksSafe';

	const reasons: string[] = [];
	const top = [...list].sort((a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity));
	const titles = new Set<string>();
	for (const f of top) {
		if (f.severity === 'low' || f.severity === 'info' || titles.size >= 3) {
			break;
		}
		if (!titles.has(f.title)) {
			titles.add(f.title);
			reasons.push(`${f.severity === 'critical' ? 'Critical' : f.severity === 'high' ? 'High' : 'Medium'}: ${f.title}${f.path ? ` (${f.path}${f.line ? `:${f.line}` : ''})` : ''}`);
		}
	}
	if (!reasons.length) {
		reasons.push(list.length ? 'Only low-risk notes were found.' : 'Nothing risky was found.');
	}
	return { score, verdict, reasons };
}
