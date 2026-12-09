/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { fnv1a64 } from '../chunker';
import type { Dependency } from './dependencies';
import type { IProjectFinding, ProjectSeverity } from './projectReport';

/** OSV's batch query endpoint (POST). */
export const OSV_QUERYBATCH_URL = 'https://api.osv.dev/v1/querybatch';

/** OSV's endpoint for the full record of one vulnerability (GET). */
export function osvVulnUrl(id: string): string {
	return `https://api.osv.dev/v1/vulns/${encodeURIComponent(id)}`;
}

/** The public page of one vulnerability. */
export function osvPageUrl(id: string): string {
	return `https://osv.dev/vulnerability/${encodeURIComponent(id)}`;
}

/** OSV allows at most this many queries per batch request. */
const MAX_BATCH = 1000;

/** One query in a batch request: only a package name, its ecosystem and a version. */
export interface IOsvQuery {
	readonly package: { readonly name: string; readonly ecosystem: string };
	readonly version: string;
}

/** A batch request body and the dependency each query stands for (same order). */
export interface IOsvBatch {
	readonly body: { readonly queries: readonly IOsvQuery[] };
	readonly deps: readonly Dependency[];
}

/** The parts of an OSV vulnerability record (`/v1/vulns/{id}`) that findings use. */
export interface IOsvVulnerability {
	readonly id?: string;
	readonly summary?: string;
	readonly details?: string;
	readonly aliases?: readonly string[];
	readonly severity?: readonly { readonly type?: string; readonly score?: string }[];
	readonly database_specific?: { readonly severity?: unknown; readonly cwe_ids?: unknown };
	readonly affected?: readonly {
		readonly package?: { readonly ecosystem?: string; readonly name?: string };
		readonly ranges?: readonly { readonly type?: string; readonly events?: readonly Record<string, unknown>[] }[];
		readonly database_specific?: { readonly severity?: unknown };
		readonly ecosystem_specific?: { readonly severity?: unknown };
	}[];
	readonly references?: readonly { readonly type?: string; readonly url?: string }[];
}

/** The version as OSV expects it (Go and Packagist records leave out the leading `v`). */
function osvVersion(dep: Dependency): string {
	const version = dep.version ?? '';
	return dep.ecosystem === 'Go' || dep.ecosystem === 'Packagist' ? version.replace(/^v(?=\d)/, '') : version;
}

/**
 * Builds the request bodies for {@link OSV_QUERYBATCH_URL}. Private and versionless packages are
 * never included, duplicates are sent once, and each body holds at most `maxPerBatch` queries.
 */
export function buildQueryBatch(deps: readonly Dependency[], maxPerBatch = MAX_BATCH): IOsvBatch[] {
	const size = Math.max(1, Math.min(maxPerBatch, MAX_BATCH));
	const seen = new Set<string>();
	const unique: Dependency[] = [];
	for (const dep of deps) {
		if (dep.privateSource || !dep.version) {
			continue;
		}
		const key = `${dep.ecosystem}\u0000${dep.name}\u0000${dep.version}`;
		if (!seen.has(key)) {
			seen.add(key);
			unique.push(dep);
		}
	}
	const batches: IOsvBatch[] = [];
	for (let start = 0; start < unique.length; start += size) {
		const slice = unique.slice(start, start + size);
		batches.push({
			body: { queries: slice.map(d => ({ package: { name: d.name, ecosystem: d.ecosystem }, version: osvVersion(d) })) },
			deps: slice,
		});
	}
	return batches;
}

/** The vulnerability ids for each query of a batch response, in query order. Never throws. */
export function parseQueryBatch(json: unknown): string[][] {
	if (typeof json !== 'object' || json === null || !Array.isArray((json as { results?: unknown }).results)) {
		return [];
	}
	return ((json as { results: unknown[] }).results).map(result => {
		const vulns = typeof result === 'object' && result !== null ? (result as { vulns?: unknown }).vulns : undefined;
		if (!Array.isArray(vulns)) {
			return [];
		}
		return vulns
			.map(v => typeof v === 'object' && v !== null ? (v as { id?: unknown }).id : undefined)
			.filter((id): id is string => typeof id === 'string' && id.length > 0);
	});
}

const CVSS3_WEIGHTS: Record<string, Record<string, number>> = {
	AV: { N: 0.85, A: 0.62, L: 0.55, P: 0.2 },
	AC: { L: 0.77, H: 0.44 },
	UI: { N: 0.85, R: 0.62 },
	C: { H: 0.56, L: 0.22, N: 0 },
	I: { H: 0.56, L: 0.22, N: 0 },
	A: { H: 0.56, L: 0.22, N: 0 },
};

function roundUp(value: number): number {
	const scaled = Math.round(value * 100000);
	return scaled % 10000 === 0 ? scaled / 100000 : (Math.floor(scaled / 10000) + 1) / 10;
}

function vectorMetrics(vector: string): Map<string, string> {
	const metrics = new Map<string, string>();
	for (const part of vector.split('/')) {
		const [key, value] = part.split(':');
		if (key && value) {
			metrics.set(key, value);
		}
	}
	return metrics;
}

/** The CVSS 3.x base score of a vector (`CVSS:3.1/AV:N/AC:L/...`), or undefined if malformed. */
export function cvss3BaseScore(vector: string): number | undefined {
	if (!/^CVSS:3\.[01]\//.test(vector)) {
		return undefined;
	}
	const m = vectorMetrics(vector);
	const changed = m.get('S') === 'C';
	const pr = ({ N: 0.85, L: changed ? 0.68 : 0.62, H: changed ? 0.5 : 0.27 } as Record<string, number>)[m.get('PR') ?? ''];
	const w = (metric: string) => CVSS3_WEIGHTS[metric][m.get(metric) ?? ''];
	const [av, ac, ui, c, i, a] = ['AV', 'AC', 'UI', 'C', 'I', 'A'].map(w);
	if ([av, ac, ui, c, i, a, pr].some(v => v === undefined) || !m.has('S')) {
		return undefined;
	}
	const iss = 1 - (1 - c) * (1 - i) * (1 - a);
	const impact = changed ? 7.52 * (iss - 0.029) - 3.25 * Math.pow(iss - 0.02, 15) : 6.42 * iss;
	if (impact <= 0) {
		return 0;
	}
	const exploitability = 8.22 * av * ac * pr * ui;
	return roundUp(Math.min((changed ? 1.08 : 1) * (impact + exploitability), 10));
}

/** A rough severity for a CVSS 4.0 vector (its official score needs large lookup tables). */
function cvss4Severity(vector: string): ProjectSeverity | undefined {
	if (!/^CVSS:4\.0\//.test(vector)) {
		return undefined;
	}
	const m = vectorMetrics(vector);
	const impacts = ['VC', 'VI', 'VA', 'SC', 'SI', 'SA'].map(k => m.get(k));
	const high = impacts.slice(0, 3).filter(v => v === 'H').length;
	if (impacts.every(v => v === 'N' || v === undefined)) {
		return 'low';
	}
	const easy = m.get('AV') === 'N' && m.get('AC') === 'L' && m.get('AT') === 'N' && m.get('PR') === 'N';
	if (easy && high === 3 && m.get('UI') === 'N') {
		return 'critical';
	}
	if (high > 0 && (easy || m.get('AV') === 'N')) {
		return 'high';
	}
	return high > 0 ? 'medium' : 'low';
}

function scoreSeverity(score: number): ProjectSeverity {
	return score >= 9 ? 'critical' : score >= 7 ? 'high' : score >= 4 ? 'medium' : score > 0 ? 'low' : 'info';
}

function labelSeverity(label: unknown): ProjectSeverity | undefined {
	if (typeof label !== 'string') {
		return undefined;
	}
	switch (label.trim().toUpperCase()) {
		case 'CRITICAL': return 'critical';
		case 'HIGH': return 'high';
		case 'MODERATE':
		case 'MEDIUM': return 'medium';
		case 'LOW': return 'low';
	}
	return undefined;
}

/**
 * The severity of a vulnerability: the database's own label (CRITICAL / HIGH / MODERATE / LOW)
 * when present, otherwise the CVSS vector's score. Unknown severities count as medium.
 */
export function vulnSeverity(vuln: IOsvVulnerability): ProjectSeverity {
	const labelled = labelSeverity(vuln.database_specific?.severity)
		?? vuln.affected?.map(a => labelSeverity(a.database_specific?.severity) ?? labelSeverity(a.ecosystem_specific?.severity)).find(s => s);
	if (labelled) {
		return labelled;
	}
	for (const entry of vuln.severity ?? []) {
		const score = typeof entry.score === 'string' ? entry.score.trim() : '';
		const v3 = cvss3BaseScore(score);
		if (v3 !== undefined) {
			return scoreSeverity(v3);
		}
		const v4 = cvss4Severity(score);
		if (v4) {
			return v4;
		}
		if (/^\d+(?:\.\d+)?$/.test(score)) {
			return scoreSeverity(parseFloat(score));
		}
	}
	return 'medium';
}

/** Compares two version strings by their numeric and text parts (`1.10.0` > `1.9.2`, `1.0.0` > `1.0.0-rc1`). */
export function compareVersions(a: string, b: string): number {
	const parts = (v: string) => (v.replace(/^v(?=\d)/, '').match(/\d+|[A-Za-z]+/g) ?? []).map(p => /^\d/.test(p) ? Number(p) : p.toLowerCase());
	const left = parts(a);
	const right = parts(b);
	for (let i = 0; i < Math.max(left.length, right.length); i++) {
		const x = left[i];
		const y = right[i];
		if (x === y) {
			continue;
		}
		if (x === undefined) {
			return typeof y === 'number' ? -1 : 1;
		}
		if (y === undefined) {
			return typeof x === 'number' ? 1 : -1;
		}
		if (typeof x === 'number' && typeof y === 'number') {
			return x - y;
		}
		if (typeof x === 'number') {
			return 1;
		}
		if (typeof y === 'number') {
			return -1;
		}
		return x < y ? -1 : 1;
	}
	return 0;
}

function samePackage(dep: Dependency, name: string | undefined): boolean {
	if (!name) {
		return false;
	}
	const normalize = (n: string) => dep.ecosystem === 'PyPI' ? n.toLowerCase().replace(/[-_.]+/g, '-') : n.toLowerCase();
	return normalize(name) === normalize(dep.name);
}

/**
 * The first version that fixes `vuln` for `dep`: the `fixed` event of the range holding the
 * dependency's version, otherwise the lowest fixed version above it. Undefined if none is listed.
 */
export function fixedVersion(dep: Dependency, vuln: IOsvVulnerability): string | undefined {
	const version = osvVersion(dep);
	const affected = vuln.affected ?? [];
	const matching = affected.filter(a => samePackage(dep, a.package?.name));
	const fixes: string[] = [];
	for (const entry of matching.length ? matching : affected) {
		for (const range of entry.ranges ?? []) {
			if (range.type === 'GIT') {
				continue;
			}
			let introduced: string | undefined;
			for (const event of range.events ?? []) {
				if (typeof event.introduced === 'string') {
					introduced = event.introduced;
				} else if (typeof event.fixed === 'string') {
					const inRange = version && (introduced === undefined || introduced === '0' || compareVersions(version, introduced) >= 0) && compareVersions(version, event.fixed) < 0;
					if (inRange) {
						return event.fixed;
					}
					fixes.push(event.fixed);
				}
			}
		}
	}
	const above = fixes.filter(f => !version || compareVersions(f, version) > 0).sort(compareVersions);
	return above[0];
}

function firstParagraph(text: string | undefined, max: number): string | undefined {
	const paragraph = text?.trim().split(/\r?\n\s*\r?\n/)[0].replace(/\s+/g, ' ').trim();
	if (!paragraph) {
		return undefined;
	}
	return paragraph.length > max ? `${paragraph.slice(0, max - 1).trimEnd()}…` : paragraph;
}

/** A report finding for `dep` from its OSV vulnerability record. */
export function vulnFinding(dep: Dependency, vuln: IOsvVulnerability): IProjectFinding {
	const vulnId = typeof vuln.id === 'string' && vuln.id ? vuln.id : 'OSV';
	const aliases = (Array.isArray(vuln.aliases) ? vuln.aliases : []).filter((a): a is string => typeof a === 'string');
	const cves = aliases.filter(a => /^CVE-\d{4}-\d+$/.test(a));
	const summary = firstParagraph(vuln.summary, 200);
	const fixed = fixedVersion(dep, vuln);
	const version = dep.version ?? '';
	const cweIds = vuln.database_specific?.cwe_ids;
	const cwe = Array.isArray(cweIds) ? cweIds.find((c): c is string => typeof c === 'string') : undefined;
	const ids = [vulnId, ...cves.filter(c => c !== vulnId)].join(', ');
	return {
		id: fnv1a64(['osv', dep.file, `${dep.ecosystem}:${dep.name}@${version}`, vulnId].join('|')),
		ruleId: vulnId,
		category: 'vulnerability',
		severity: vulnSeverity(vuln),
		confidence: 'high',
		source: 'osv',
		title: summary ? `${dep.name} ${version}: ${summary}` : `Known vulnerability in ${dep.name} ${version}`,
		what: `\`${dep.name}\` ${version} has a known vulnerability (${ids})${summary ? `: ${summary}` : ''}.`,
		how: firstParagraph(vuln.details, 600) ?? 'Attackers look for projects that use package versions with published vulnerabilities, so code that uses this package may be exploitable.',
		fix: fixed
			? `Update \`${dep.name}\` to ${fixed} or later.`
			: `No fixed version is listed yet. Check the advisory for workarounds, or replace \`${dep.name}\`.`,
		path: dep.file,
		line: dep.line,
		cwe,
		references: [
			{ label: vulnId, url: osvPageUrl(vulnId) },
			...cves.filter(c => c !== vulnId).map(c => ({ label: c, url: `https://nvd.nist.gov/vuln/detail/${c}` })),
		],
	};
}
