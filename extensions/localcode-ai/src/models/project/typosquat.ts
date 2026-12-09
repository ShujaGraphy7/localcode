/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { fnv1a64 } from '../chunker';
import type { Dependency, Ecosystem } from './dependencies';
import type { IProjectFinding } from './projectReport';

/** The shape of the bundled `popular-packages.json`: names in popularity order. */
export interface IPopularPackages {
	readonly version: number;
	readonly npm: readonly string[];
	readonly PyPI: readonly string[];
	readonly 'crates.io': readonly string[];
}

type PopularEcosystem = 'npm' | 'PyPI' | 'crates.io';

/** Only this many of the most popular names are compared at edit distance 2 (fewer false hits). */
const DISTANCE_TWO_TOP = 1500;

/** Legitimate packages whose names are close to a popular one. Stored as `a|b` with a < b. */
const KNOWN_PAIRS = new Set([
	['react', 'preact'], ['color', 'colors'], ['uuid', 'uid'], ['request', 'requests'], ['mysql', 'mysql2'],
	['yaml', 'yamljs'], ['chalk', 'chalks'], ['debug', 'debux'], ['express', 'expresso'], ['ethers', 'ether'],
	['jsdom', 'jsdoc'], ['vite', 'vitest'], ['nock', 'mock'], ['husky', 'husk'], ['axios', 'axio'],
	['pyyaml', 'ruamel-yaml'], ['pillow', 'pilow'], ['typer', 'typed'], ['attrs', 'attr'], ['jinja2', 'jinja'],
	['pymysql', 'mysql'], ['psycopg', 'psycopg2'], ['pytest', 'pytest-cov'], ['httpx', 'http'],
	['serde', 'serde-json'], ['rand', 'rang'], ['tokio', 'tokio-util'], ['clap', 'clap-v3'],
].map(([a, b]) => a < b ? `${a}|${b}` : `${b}|${a}`));

interface IIndex {
	readonly exact: Set<string>;
	/** Names grouped by length. */
	readonly byLength: Map<number, { name: string; original: string; rank: number }[]>;
	/** Separator-free form → popular name as published. */
	readonly collapsed: Map<string, string>;
}

const indexes = new WeakMap<IPopularPackages, Map<PopularEcosystem, IIndex>>();

/** Name form used for comparisons within an ecosystem. */
function canonical(ecosystem: PopularEcosystem, name: string): string {
	const lower = name.toLowerCase();
	if (ecosystem === 'PyPI') {
		return lower.replace(/[-_.]+/g, '-');
	}
	if (ecosystem === 'crates.io') {
		return lower.replace(/_/g, '-');
	}
	return lower;
}

function collapse(name: string): string {
	return name.replace(/[-_.]/g, '');
}

function indexFor(popular: IPopularPackages, ecosystem: PopularEcosystem): IIndex {
	let perEcosystem = indexes.get(popular);
	if (!perEcosystem) {
		perEcosystem = new Map();
		indexes.set(popular, perEcosystem);
	}
	let index = perEcosystem.get(ecosystem);
	if (!index) {
		index = { exact: new Set(), byLength: new Map(), collapsed: new Map() };
		const names = popular[ecosystem];
		for (let rank = 0; rank < names.length; rank++) {
			const name = canonical(ecosystem, names[rank]);
			if (index.exact.has(name)) {
				continue;
			}
			index.exact.add(name);
			const bucket = index.byLength.get(name.length) ?? [];
			bucket.push({ name, original: names[rank], rank });
			index.byLength.set(name.length, bucket);
			const collapsed = collapse(name);
			if (!index.collapsed.has(collapsed)) {
				index.collapsed.set(collapsed, names[rank]);
			}
		}
		perEcosystem.set(ecosystem, index);
	}
	return index;
}

/**
 * Optimal string alignment distance (Levenshtein plus swaps of two neighbouring characters).
 * Returns `max + 1` as soon as the distance is known to exceed `max`.
 */
export function osaDistance(a: string, b: string, max = Number.MAX_SAFE_INTEGER): number {
	if (Math.abs(a.length - b.length) > max) {
		return max + 1;
	}
	let previous2: number[] = [];
	let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
	for (let i = 1; i <= a.length; i++) {
		const current = [i];
		let rowMin = i;
		for (let j = 1; j <= b.length; j++) {
			const cost = a[i - 1] === b[j - 1] ? 0 : 1;
			let value = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost);
			if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
				value = Math.min(value, previous2[j - 2] + 1);
			}
			current.push(value);
			rowMin = Math.min(rowMin, value);
		}
		if (rowMin > max) {
			return max + 1;
		}
		previous2 = previous;
		previous = current;
	}
	return Math.min(previous[b.length], max + 1);
}

function isKnownPair(a: string, b: string): boolean {
	return KNOWN_PAIRS.has(a < b ? `${a}|${b}` : `${b}|${a}`);
}

/**
 * Near names that are usually separate projects rather than typos: names that differ only in
 * digits (`polling`/`polling2`, `-cu11`/`-cu12`), only in their first character
 * (`stable`/`table`, `jquery`/`mquery`), or only in one short name part (`mypy-boto3-eks`/`mypy-boto3-ecs`).
 */
function isLikelyDistinct(a: string, b: string): boolean {
	const noDigits = (s: string) => s.replace(/\d+/g, '');
	if (/\d/.test(a + b) && noDigits(a) === noDigits(b)) {
		return true;
	}
	const partsA = a.split(/[-_./]/);
	const partsB = b.split(/[-_./]/);
	if (partsA.length > 1 && partsA.length === partsB.length) {
		const differing = partsA.map((_, i) => i).filter(i => partsA[i] !== partsB[i]);
		if (differing.length === 1 && Math.min(partsA[differing[0]].length, partsB[differing[0]].length) <= 3) {
			return true;
		}
	}
	return a.slice(1) === b.slice(1) || a.slice(1) === b || a === b.slice(1);
}

/** The part of an npm name after the scope (`@types/node` → `node`). */
function unscoped(name: string): string {
	const slash = name.indexOf('/');
	return name.startsWith('@') && slash > 0 ? name.slice(slash + 1) : name;
}

/**
 * The popular package that `name` looks like a misspelling of, or undefined. Exact popular
 * names, known legitimate pairs, short names and `@types/<popular>` are never flagged.
 */
export function typosquatTarget(ecosystem: Ecosystem, name: string, popular: IPopularPackages): string | undefined {
	if (ecosystem !== 'npm' && ecosystem !== 'PyPI' && ecosystem !== 'crates.io') {
		return undefined;
	}
	const index = indexFor(popular, ecosystem);
	const candidate = canonical(ecosystem, name);
	if (index.exact.has(candidate)) {
		return undefined;
	}
	const scoped = ecosystem === 'npm' && candidate.startsWith('@');
	if (scoped && index.exact.has(unscoped(candidate))) {
		// `@types/lodash`, `@company/lodash`: a scope in front of a popular name is fine.
		return undefined;
	}

	// Separator swaps: `crossenv` for `cross-env`, `cross_env`, `cross.env`.
	const collapsedTarget = index.collapsed.get(collapse(candidate));
	if (collapsedTarget && canonical(ecosystem, collapsedTarget) !== candidate && unscoped(candidate).length >= 4 && !isKnownPair(candidate, canonical(ecosystem, collapsedTarget))) {
		return collapsedTarget;
	}

	const length = unscoped(candidate).length;
	if (length < 5) {
		return undefined;
	}
	const max = length >= 9 ? 2 : 1;
	let best: { original: string; distance: number; rank: number } | undefined;
	for (let len = candidate.length - max; len <= candidate.length + max; len++) {
		for (const entry of index.byLength.get(len) ?? []) {
			if (entry.name.startsWith('@') !== scoped || unscoped(entry.name).length < 5) {
				continue;
			}
			const distance = osaDistance(candidate, entry.name, max);
			if (distance > max || (distance === 2 && entry.rank >= DISTANCE_TWO_TOP) || isLikelyDistinct(candidate, entry.name)) {
				continue;
			}
			if (isKnownPair(candidate, entry.name)) {
				continue;
			}
			if (!best || distance < best.distance || (distance === best.distance && entry.rank < best.rank)) {
				best = { original: entry.original, distance, rank: entry.rank };
			}
		}
	}
	return best?.original;
}

const REGISTRY_PAGES: Record<PopularEcosystem, (name: string) => string> = {
	'npm': name => `https://www.npmjs.com/package/${name}`,
	'PyPI': name => `https://pypi.org/project/${name}/`,
	'crates.io': name => `https://crates.io/crates/${name}`,
};

/**
 * Flags dependencies whose names look like misspellings of popular packages. Direct dependencies
 * are medium severity, transitive ones low. One finding per package name and file.
 */
export function findTyposquats(deps: readonly Dependency[], popular: IPopularPackages): IProjectFinding[] {
	const findings = new Map<string, IProjectFinding>();
	const targets = new Map<string, string | undefined>();
	for (const dep of deps) {
		const cacheKey = `${dep.ecosystem}\u0000${dep.name}`;
		if (!targets.has(cacheKey)) {
			targets.set(cacheKey, typosquatTarget(dep.ecosystem, dep.name, popular));
		}
		const target = targets.get(cacheKey);
		if (!target) {
			continue;
		}
		const id = fnv1a64(['typosquat', dep.file, `${dep.ecosystem}:${dep.name}`].join('|'));
		const existing = findings.get(id);
		if (existing && (existing.severity === 'medium' || !dep.direct)) {
			continue;
		}
		const pages = REGISTRY_PAGES[dep.ecosystem as PopularEcosystem];
		findings.set(id, {
			id,
			ruleId: 'typosquat',
			category: 'typosquat',
			severity: dep.direct ? 'medium' : 'low',
			confidence: 'medium',
			source: 'typosquat',
			title: `Package name close to \`${target}\``,
			what: `\`${dep.name}\` looks like a misspelling of the popular package \`${target}\`.`,
			how: 'Attackers publish packages whose names are one typo away from popular ones (typosquatting), hoping someone installs them by mistake. These packages often run code during install that steals credentials, tokens or SSH keys, or installs malware.',
			fix: `Check that you really meant \`${dep.name}\`. If not, replace it with \`${target}\`, delete the installed copy and reinstall.`,
			path: dep.file,
			line: dep.line,
			runsWhen: 'onInstall',
			references: [
				{ label: dep.name, url: pages(dep.name) },
				{ label: target, url: pages(target) },
			],
		});
	}
	return [...findings.values()];
}

/** Validates the parsed `popular-packages.json`; undefined when the shape is wrong. */
export function parsePopularPackages(json: unknown): IPopularPackages | undefined {
	if (typeof json !== 'object' || json === null) {
		return undefined;
	}
	const value = json as Record<string, unknown>;
	const isNameList = (list: unknown): list is string[] => Array.isArray(list) && list.every(n => typeof n === 'string');
	if (typeof value.version !== 'number' || !isNameList(value.npm) || !isNameList(value.PyPI) || !isNameList(value['crates.io'])) {
		return undefined;
	}
	return { version: value.version, npm: value.npm, PyPI: value.PyPI, 'crates.io': value['crates.io'] };
}
