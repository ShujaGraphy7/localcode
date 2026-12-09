/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { IDependencyInfo } from './projectReport';

/** Package ecosystems, named as OSV names them. */
export type Ecosystem = 'npm' | 'PyPI' | 'crates.io' | 'Go' | 'RubyGems' | 'Packagist';

/** One package found in a manifest or lockfile. */
export interface Dependency {
	readonly ecosystem: Ecosystem;
	readonly name: string;
	/** Exact version, when the file pins one (ranges leave it out). */
	readonly version?: string;
	/** Declared by the project itself rather than pulled in by another package. */
	readonly direct: boolean;
	/** From a file, link, workspace, git, URL or non-public registry source: never sent online. */
	readonly privateSource: boolean;
	/** Path of the file it was found in, relative to the workspace folder. */
	readonly file: string;
	/** 1-based line in that file. */
	readonly line?: number;
}

const LOCKFILES = new Set(['package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock', 'poetry.lock', 'Cargo.lock', 'Gemfile.lock', 'composer.lock', 'go.mod']);
const MANIFESTS = new Set(['package.json', 'pyproject.toml']);
const REQUIREMENTS = /^requirements(?:[-_.][\w.-]*)?\.txt$/i;
const EXACT_SEMVER = /^[=v]?(?<version>\d+\.\d+\.\d+(?:[-+][\w.+-]*)?)$/;

function baseName(rel: string): string {
	const slash = rel.lastIndexOf('/');
	return slash >= 0 ? rel.slice(slash + 1) : rel;
}

/** Whether `rel` is a manifest or lockfile that {@link parseDependencyFile} understands. */
export function isDependencyFile(rel: string): boolean {
	const base = baseName(rel);
	return LOCKFILES.has(base) || MANIFESTS.has(base) || REQUIREMENTS.test(base);
}

/** Whether `rel` is a lockfile (pins exact versions of every package). */
export function isLockfile(rel: string): boolean {
	return LOCKFILES.has(baseName(rel));
}

/**
 * Parses a manifest or lockfile, choosing the parser by file name. Never throws: unknown or
 * malformed files give an empty list.
 */
export function parseDependencyFile(rel: string, text: string): Dependency[] {
	const base = baseName(rel);
	try {
		switch (base) {
			case 'package.json': return parsePackageJson(rel, text);
			case 'package-lock.json':
			case 'npm-shrinkwrap.json': return parsePackageLock(rel, text);
			case 'pnpm-lock.yaml': return parsePnpmLock(rel, text);
			case 'yarn.lock': return parseYarnLock(rel, text);
			case 'poetry.lock': return parsePoetryLock(rel, text);
			case 'pyproject.toml': return parsePyproject(rel, text);
			case 'Cargo.lock': return parseCargoLock(rel, text);
			case 'go.mod': return parseGoMod(rel, text);
			case 'Gemfile.lock': return parseGemfileLock(rel, text);
			case 'composer.lock': return parseComposerLock(rel, text);
		}
		if (REQUIREMENTS.test(base)) {
			return parseRequirements(rel, text);
		}
	} catch {
		// Malformed input: report nothing rather than fail the scan.
	}
	return [];
}

// ---------------------------------------------------------------------------------------------
// Helpers

/** Maps character offsets to 1-based line numbers. */
class LineIndex {
	private readonly starts: number[] = [0];

	constructor(text: string) {
		for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) {
			this.starts.push(i + 1);
		}
	}

	lineAt(offset: number): number {
		let low = 0;
		let high = this.starts.length - 1;
		while (low < high) {
			const mid = (low + high + 1) >> 1;
			if (this.starts[mid] <= offset) {
				low = mid;
			} else {
				high = mid - 1;
			}
		}
		return low + 1;
	}
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
	return typeof value === 'string' ? value : undefined;
}

function exactVersion(spec: string): string | undefined {
	return EXACT_SEMVER.exec(spec.trim())?.groups?.version;
}

function stripQuotes(value: string): string {
	const trimmed = value.trim();
	if (trimmed.length >= 2 && (trimmed[0] === '"' || trimmed[0] === '\'') && trimmed[trimmed.length - 1] === trimmed[0]) {
		return trimmed.slice(1, -1);
	}
	return trimmed;
}

/** Splits `name@version` (the name may be scoped: `@scope/name@1.0.0`). */
function splitAt(spec: string): { name: string; rest: string } | undefined {
	const at = spec.indexOf('@', 1);
	if (at <= 0) {
		return undefined;
	}
	return { name: spec.slice(0, at), rest: spec.slice(at + 1) };
}

/** PEP 503 name normalization. */
function normalizePython(name: string): string {
	return name.toLowerCase().replace(/[-_.]+/g, '-');
}

function hostOf(url: string): string | undefined {
	const match = /^[a-z][\w+.-]*:\/\/(?:[^@/]*@)?(?<host>[^/:?#]+)/i.exec(url.trim());
	return match?.groups?.host.toLowerCase();
}

// ---------------------------------------------------------------------------------------------
// npm

const NPM_REGISTRY_HOSTS = new Set(['registry.npmjs.org', 'registry.yarnpkg.com', 'registry.npmjs.com']);

/** Whether a package.json version spec points somewhere other than the registry. */
function isPrivateNpmSpec(spec: string): boolean {
	return /^(?:file:|link:|workspace:|portal:|git\+|git:|github:|gitlab:|bitbucket:|gist:|https?:)/i.test(spec)
		|| /^[\w.-]+\/[\w.-]+(?:#.*)?$/.test(spec);
}

function parsePackageJson(rel: string, text: string): Dependency[] {
	const json: unknown = JSON.parse(text);
	if (!isRecord(json)) {
		return [];
	}
	const result: Dependency[] = [];
	const lines = text.split('\n');
	for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
		const section = json[field];
		if (!isRecord(section)) {
			continue;
		}
		const sectionLine = lines.findIndex(l => l.includes(`"${field}"`));
		for (const [key, value] of Object.entries(section)) {
			let spec = asString(value) ?? '';
			let name = key;
			if (spec.startsWith('npm:')) {
				const alias = splitAt(spec.slice(4));
				name = alias?.name ?? spec.slice(4);
				spec = alias?.rest ?? '';
			}
			const privateSource = isPrivateNpmSpec(spec);
			const index = lines.findIndex((l, i) => i >= sectionLine && l.includes(`"${key}"`));
			result.push({
				ecosystem: 'npm',
				name,
				version: privateSource ? undefined : exactVersion(spec),
				direct: true,
				privateSource,
				file: rel,
				line: index >= 0 ? index + 1 : undefined,
			});
		}
	}
	return result;
}

function isPrivateResolved(resolved: string | undefined): boolean {
	if (!resolved) {
		return false;
	}
	const host = hostOf(resolved);
	return !host || !NPM_REGISTRY_HOSTS.has(host);
}

function parsePackageLock(rel: string, text: string): Dependency[] {
	const json: unknown = JSON.parse(text);
	if (!isRecord(json)) {
		return [];
	}
	const lines = new LineIndex(text);
	const keyLines = new Map<string, number>();
	for (const match of text.matchAll(/^[ \t]*"(?<key>[^"\n]+)":[ \t]*\{/gm)) {
		const key = match.groups!.key;
		if (!keyLines.has(key)) {
			keyLines.set(key, lines.lineAt(match.index));
		}
	}
	const result: Dependency[] = [];
	const packages = json.packages;
	if (isRecord(packages)) {
		const root = isRecord(packages['']) ? packages[''] : {};
		const directNames = new Set<string>();
		for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
			const section = root[field];
			if (isRecord(section)) {
				Object.keys(section).forEach(n => directNames.add(n));
			}
		}
		for (const [key, value] of Object.entries(packages)) {
			const marker = key.lastIndexOf('node_modules/');
			if (marker < 0 || !isRecord(value)) {
				continue;
			}
			const name = asString(value.name) ?? key.slice(marker + 'node_modules/'.length);
			const version = asString(value.version);
			const privateSource = value.link === true || isPrivateResolved(asString(value.resolved)) || (version !== undefined && isPrivateNpmSpec(version));
			result.push({
				ecosystem: 'npm',
				name,
				version: privateSource ? undefined : version,
				direct: key === `node_modules/${name}` && directNames.has(name),
				privateSource,
				file: rel,
				line: keyLines.get(key),
			});
		}
		return result;
	}
	const walk = (deps: unknown) => {
		if (!isRecord(deps)) {
			return;
		}
		for (const [name, value] of Object.entries(deps)) {
			if (!isRecord(value)) {
				continue;
			}
			const version = asString(value.version);
			const privateSource = isPrivateResolved(asString(value.resolved)) || (version !== undefined && isPrivateNpmSpec(version));
			result.push({ ecosystem: 'npm', name, version: privateSource ? undefined : version, direct: false, privateSource, file: rel, line: keyLines.get(name) });
			walk(value.dependencies);
		}
	};
	walk(json.dependencies);
	return result;
}

/** Parses a pnpm package key (`/name/1.0.0`, `/name@1.0.0(peer@2)`, `name@1.0.0`) into name and version. */
function parsePnpmKey(rawKey: string, v5: boolean): { name: string; version: string } | undefined {
	let key = stripQuotes(rawKey);
	const paren = key.indexOf('(');
	if (paren > 0) {
		key = key.slice(0, paren);
	}
	if (key.startsWith('/')) {
		key = key.slice(1);
		if (v5) {
			// v5: name/version_peers
			const slash = key.lastIndexOf('/');
			if (slash <= 0) {
				return undefined;
			}
			return { name: key.slice(0, slash), version: key.slice(slash + 1).replace(/_.*$/, '') };
		}
	}
	const split = splitAt(key);
	if (!split) {
		return undefined;
	}
	return { name: split.name, version: split.rest.replace(/_.*$/, '') };
}

function parsePnpmLock(rel: string, text: string): Dependency[] {
	const lines = text.split(/\r?\n/);
	const found = new Map<string, Dependency>();
	const directNames = new Set<string>();
	let section = '';
	let v5 = false;
	let importerDeps = false;
	let current: { id: string; dep: Dependency } | undefined;

	const flush = () => {
		if (current) {
			found.set(current.id, current.dep);
			current = undefined;
		}
	};

	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		if (!line.trim() || line.trimStart().startsWith('#')) {
			continue;
		}
		const indent = line.length - line.trimStart().length;
		const trimmed = line.trim();
		if (indent === 0) {
			flush();
			section = trimmed.replace(/:.*$/, '');
			const lockfileVersion = /^lockfileVersion:\s*['"]?(?<version>[\d.]+)/.exec(trimmed)?.groups?.version;
			if (lockfileVersion) {
				v5 = parseFloat(lockfileVersion) < 6;
			}
			continue;
		}
		if (section === 'importers') {
			if (indent === 4) {
				importerDeps = /^(?:dependencies|devDependencies|optionalDependencies):/.test(trimmed);
			} else if (indent === 6 && importerDeps) {
				const name = stripQuotes(trimmed.replace(/:.*$/, ''));
				directNames.add(name);
			}
		} else if (section === 'dependencies' || section === 'devDependencies' || section === 'optionalDependencies') {
			if (indent === 2) {
				directNames.add(stripQuotes(trimmed.replace(/:.*$/, '')));
			}
		} else if (section === 'packages' || section === 'snapshots') {
			if (indent === 2 && trimmed.endsWith(':')) {
				flush();
				const key = trimmed.slice(0, -1);
				const parsed = parsePnpmKey(key, v5);
				if (!parsed) {
					continue;
				}
				const privateSource = !/^\d/.test(parsed.version) || /(?:file:|link:|github\.com\/|codeload\.)/.test(key);
				const id = `${parsed.name}@${parsed.version}`;
				const existing = found.get(id);
				current = {
					id,
					dep: existing ?? {
						ecosystem: 'npm',
						name: parsed.name,
						version: privateSource ? undefined : parsed.version,
						direct: false,
						privateSource,
						file: rel,
						line: i + 1,
					},
				};
			} else if (current && /^resolution:/.test(trimmed)) {
				const tarball = /tarball:\s*(?<url>[^,}\s]+)/.exec(trimmed)?.groups?.url;
				if (/directory:|repo:|type:\s*git/.test(trimmed) || (tarball !== undefined && isPrivateResolved(tarball))) {
					current.dep = { ...current.dep, version: undefined, privateSource: true };
				}
			}
		}
	}
	flush();
	return [...found.values()].map(d => directNames.has(d.name) ? { ...d, direct: true } : d);
}

function parseYarnLock(rel: string, text: string): Dependency[] {
	const lines = text.split(/\r?\n/);
	const result: Dependency[] = [];
	let entry: { name: string; spec: string; line: number; version?: string; resolved?: string; resolution?: string } | undefined;

	const flush = () => {
		if (!entry) {
			return;
		}
		const e = entry;
		entry = undefined;
		if (e.resolution !== undefined) {
			// Berry: `name@npm:1.0.0`, `name@workspace:.`, `name@patch:...`, `name@https://...`.
			const protocol = splitAt(e.resolution)?.rest ?? '';
			if (protocol.startsWith('workspace:') || protocol.startsWith('patch:')) {
				return;
			}
			const privateSource = !protocol.startsWith('npm:');
			result.push({ ecosystem: 'npm', name: e.name, version: privateSource ? undefined : e.version, direct: false, privateSource, file: rel, line: e.line });
			return;
		}
		const privateSource = isPrivateNpmSpec(e.spec) || isPrivateResolved(e.resolved);
		result.push({ ecosystem: 'npm', name: e.name, version: privateSource ? undefined : e.version, direct: false, privateSource, file: rel, line: e.line });
	};

	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		if (!line.trim() || line.startsWith('#')) {
			continue;
		}
		if (!/^\s/.test(line)) {
			flush();
			if (!line.endsWith(':') || line.startsWith('__metadata')) {
				continue;
			}
			const first = line.slice(0, -1).split(',')[0].trim().replace(/^"|"$/g, '');
			const split = splitAt(first);
			if (split) {
				entry = { name: split.name, spec: split.rest.replace(/^npm:/, ''), line: i + 1 };
			}
			continue;
		}
		if (!entry) {
			continue;
		}
		const field = /^ {2}(?<key>version|resolved|resolution):?\s+(?<value>.+)$/.exec(line);
		if (field?.groups) {
			const value = stripQuotes(field.groups.value);
			if (field.groups.key === 'version') {
				entry.version = value;
			} else if (field.groups.key === 'resolved') {
				entry.resolved = value;
			} else {
				entry.resolution = value;
			}
		}
	}
	flush();
	return result;
}

// ---------------------------------------------------------------------------------------------
// Python

const PYPI_HOSTS = new Set(['pypi.org', 'pypi.python.org', 'files.pythonhosted.org', 'test.pypi.org']);

/** Parses one PEP 508 requirement (`name[extra]==1.0 ; marker`, `name @ https://...`). */
function parsePep508(requirement: string): { name: string; version?: string; privateSource: boolean } | undefined {
	const match = /^\s*(?<name>[A-Za-z0-9][A-Za-z0-9._-]*)\s*(?:\[[^\]]*\])?\s*(?<spec>[^;]*)/.exec(requirement);
	if (!match?.groups) {
		return undefined;
	}
	const spec = match.groups.spec.trim();
	if (spec.startsWith('@')) {
		return { name: normalizePython(match.groups.name), privateSource: true };
	}
	const pin = /^===?\s*(?<version>[A-Za-z0-9.+!_-]+)$/.exec(spec);
	return { name: normalizePython(match.groups.name), version: pin?.groups?.version, privateSource: false };
}

function parseRequirements(rel: string, text: string): Dependency[] {
	const raw = text.split(/\r?\n/);
	const entries: { text: string; line: number }[] = [];
	for (let i = 0; i < raw.length; i++) {
		let content = raw[i];
		const line = i + 1;
		while (content.endsWith('\\') && i + 1 < raw.length) {
			content = content.slice(0, -1) + ' ' + raw[++i];
		}
		content = content.replace(/(?:^|\s)#.*$/, '').trim();
		if (content) {
			entries.push({ text: content, line });
		}
	}
	let allPrivate = false;
	const result: Dependency[] = [];
	for (const { text: entry, line } of entries) {
		const index = /^(?:-i|--index-url|--extra-index-url)(?:\s+|=)(?<url>\S+)/.exec(entry);
		if (index?.groups) {
			const host = hostOf(index.groups.url);
			if (!host || !PYPI_HOSTS.has(host)) {
				allPrivate = true;
			}
			continue;
		}
		const editable = /^(?:-e|--editable)(?:\s+|=)(?<target>\S+)/.exec(entry);
		const target = editable?.groups?.target ?? (/^(?:git\+|hg\+|svn\+|bzr\+|https?:|file:)/i.test(entry) ? entry.split(/\s/)[0] : undefined);
		if (target !== undefined) {
			const egg = /[#&]egg=(?<name>[A-Za-z0-9][A-Za-z0-9._-]*)/.exec(target)?.groups?.name;
			if (egg) {
				result.push({ ecosystem: 'PyPI', name: normalizePython(egg), direct: true, privateSource: true, file: rel, line });
			}
			continue;
		}
		if (entry.startsWith('-') || entry.startsWith('.') || entry.startsWith('/')) {
			continue;
		}
		const parsed = parsePep508(entry.replace(/\s--hash[=\s]\S+/g, ''));
		if (parsed) {
			result.push({ ecosystem: 'PyPI', name: parsed.name, version: parsed.privateSource ? undefined : parsed.version, direct: true, privateSource: parsed.privateSource, file: rel, line });
		}
	}
	return allPrivate ? result.map(d => ({ ...d, version: undefined, privateSource: true })) : result;
}

/** A `key = value` line from a TOML subset: strings, inline tables and (possibly multi-line) arrays. */
interface ITomlEntry {
	readonly table: string;
	readonly key: string;
	readonly value: string;
	readonly line: number;
	/** True when the entry starts an array-of-tables block (`[[package]]`). */
	readonly arrayStart?: true;
}

/**
 * Reads the small part of TOML that dependency files need. Values are left as raw text; arrays
 * spanning lines are joined. Comments outside strings are dropped.
 */
function readToml(text: string): ITomlEntry[] {
	const lines = text.split(/\r?\n/);
	const entries: ITomlEntry[] = [];
	let table = '';
	for (let i = 0; i < lines.length; i++) {
		const line = stripTomlComment(lines[i]).trim();
		if (!line) {
			continue;
		}
		const header = /^\[(?<array>\[)?\s*(?<name>[^\]]+?)\s*\]\]?$/.exec(line);
		if (header?.groups) {
			table = header.groups.name.split('.').map(p => stripQuotes(p)).join('.');
			if (header.groups.array) {
				entries.push({ table, key: '', value: '', line: i + 1, arrayStart: true });
			}
			continue;
		}
		const kv = /^(?<key>"[^"]*"|'[^']*'|[\w.-]+)\s*=\s*(?<value>.*)$/.exec(line);
		if (!kv?.groups) {
			continue;
		}
		let value = kv.groups.value;
		const start = i;
		const open = value.startsWith('[') ? '[' : value.startsWith('{') ? '{' : undefined;
		if (open) {
			const close = open === '[' ? ']' : '}';
			let depth = bracketDepth(value, open, close);
			while (depth > 0 && i + 1 < lines.length) {
				const next = stripTomlComment(lines[++i]);
				value += ' ' + next.trim();
				depth += bracketDepth(next, open, close);
			}
		} else if (value.startsWith('"""') || value.startsWith('\'\'\'')) {
			const quote = value.slice(0, 3);
			while (value.indexOf(quote, 3) < 0 && i + 1 < lines.length) {
				value += '\n' + lines[++i];
			}
		}
		entries.push({ table, key: stripQuotes(kv.groups.key), value, line: start + 1 });
	}
	return entries;
}

function stripTomlComment(line: string): string {
	let quote: string | undefined;
	for (let i = 0; i < line.length; i++) {
		const ch = line[i];
		if (quote) {
			if (ch === '\\' && quote === '"') {
				i++;
			} else if (ch === quote) {
				quote = undefined;
			}
		} else if (ch === '"' || ch === '\'') {
			quote = ch;
		} else if (ch === '#') {
			return line.slice(0, i);
		}
	}
	return line;
}

function bracketDepth(text: string, open: string, close: string): number {
	let depth = 0;
	let quote: string | undefined;
	for (let i = 0; i < text.length; i++) {
		const ch = text[i];
		if (quote) {
			if (ch === '\\' && quote === '"') {
				i++;
			} else if (ch === quote) {
				quote = undefined;
			}
		} else if (ch === '"' || ch === '\'') {
			quote = ch;
		} else if (ch === open) {
			depth++;
		} else if (ch === close) {
			depth--;
		}
	}
	return depth;
}

/** The string items of a TOML array value. */
function tomlStrings(value: string): string[] {
	return [...value.matchAll(/"(?<double>(?:[^"\\]|\\.)*)"|'(?<single>[^']*)'/g)].map(m => m.groups!.double ?? m.groups!.single);
}

/** The keys and raw values of a TOML inline table (`{ version = "1", git = "..." }`). */
function tomlInlineTable(value: string): Map<string, string> {
	const result = new Map<string, string>();
	for (const match of value.matchAll(/(?<key>[\w-]+)\s*=\s*(?<value>"(?:[^"\\]|\\.)*"|'[^']*'|\[[^\]]*\]|[^,}\s]+)/g)) {
		result.set(match.groups!.key, match.groups!.value);
	}
	return result;
}

function parsePoetryLock(rel: string, text: string): Dependency[] {
	const result: Dependency[] = [];
	let current: { name?: string; version?: string; line: number; privateSource: boolean } | undefined;
	const flush = () => {
		if (current?.name) {
			result.push({ ecosystem: 'PyPI', name: normalizePython(current.name), version: current.privateSource ? undefined : current.version, direct: false, privateSource: current.privateSource, file: rel, line: current.line });
		}
		current = undefined;
	};
	for (const entry of readToml(text)) {
		if (entry.arrayStart) {
			if (entry.table === 'package') {
				flush();
				current = { line: entry.line, privateSource: false };
			}
			continue;
		}
		if (!current) {
			continue;
		}
		if (entry.table === 'package') {
			if (entry.key === 'name') {
				current.name = stripQuotes(entry.value);
			} else if (entry.key === 'version') {
				current.version = stripQuotes(entry.value);
			} else if (entry.key === 'source' && entry.value.startsWith('{')) {
				const source = tomlInlineTable(entry.value);
				current.privateSource ||= isPrivatePoetrySource(source.get('type'), source.get('url'));
			}
		} else if (entry.table === 'package.source') {
			if (entry.key === 'type') {
				current.privateSource ||= isPrivatePoetrySource(entry.value, undefined);
			} else if (entry.key === 'url') {
				current.privateSource ||= isPrivatePoetrySource(undefined, entry.value);
			}
		} else if (entry.table !== 'package.dependencies' && entry.table !== 'package.extras' && entry.table !== 'package.files') {
			flush();
		}
	}
	flush();
	return result;
}

/** A poetry `source`: git, directory, file and url types, and indexes other than PyPI, are private. */
function isPrivatePoetrySource(rawType: string | undefined, rawUrl: string | undefined): boolean {
	const type = rawType !== undefined ? stripQuotes(rawType) : undefined;
	if (type && type !== 'legacy') {
		return true;
	}
	if (rawUrl !== undefined) {
		const host = hostOf(stripQuotes(rawUrl));
		return !host || !PYPI_HOSTS.has(host);
	}
	return false;
}

function parsePyproject(rel: string, text: string): Dependency[] {
	const result: Dependency[] = [];
	for (const entry of readToml(text)) {
		const pep621 = (entry.table === 'project' && entry.key === 'dependencies') || entry.table === 'project.optional-dependencies' || (entry.table === 'dependency-groups');
		if (pep621) {
			for (const requirement of tomlStrings(entry.value)) {
				const parsed = parsePep508(requirement);
				if (parsed) {
					result.push({ ecosystem: 'PyPI', name: parsed.name, version: parsed.version, direct: true, privateSource: parsed.privateSource, file: rel, line: entry.line });
				}
			}
			continue;
		}
		const poetry = entry.table === 'tool.poetry.dependencies' || entry.table === 'tool.poetry.dev-dependencies' || /^tool\.poetry\.group\.[^.]+\.dependencies$/.test(entry.table);
		if (!poetry || entry.key.toLowerCase() === 'python') {
			continue;
		}
		let version: string | undefined;
		let privateSource = false;
		if (entry.value.startsWith('{')) {
			const table = tomlInlineTable(entry.value);
			privateSource = table.has('path') || table.has('git') || table.has('url') || table.has('source');
			version = table.has('version') ? stripQuotes(table.get('version')!) : undefined;
		} else if (entry.value.startsWith('"') || entry.value.startsWith('\'')) {
			version = stripQuotes(entry.value);
		}
		const pin = version !== undefined ? /^(?:==)?\s*(?<version>\d[A-Za-z0-9.+!_-]*)$/.exec(version)?.groups?.version : undefined;
		result.push({ ecosystem: 'PyPI', name: normalizePython(entry.key), version: privateSource ? undefined : pin, direct: true, privateSource, file: rel, line: entry.line });
	}
	return result;
}

// ---------------------------------------------------------------------------------------------
// Rust, Go, Ruby, PHP

function parseCargoLock(rel: string, text: string): Dependency[] {
	interface ICrate { name?: string; version?: string; source?: string; dependencies: string[]; line: number }
	const crates: ICrate[] = [];
	let current: ICrate | undefined;
	for (const entry of readToml(text)) {
		if (entry.arrayStart) {
			current = entry.table === 'package' ? { dependencies: [], line: entry.line } : undefined;
			if (current) {
				crates.push(current);
			}
			continue;
		}
		if (!current || entry.table !== 'package') {
			continue;
		}
		if (entry.key === 'name') {
			current.name = stripQuotes(entry.value);
		} else if (entry.key === 'version') {
			current.version = stripQuotes(entry.value);
		} else if (entry.key === 'source') {
			current.source = stripQuotes(entry.value);
		} else if (entry.key === 'dependencies') {
			current.dependencies = tomlStrings(entry.value).map(d => d.split(' ')[0]);
		}
	}
	// Packages without a source are the project's own (workspace members or path crates).
	const directNames = new Set(crates.filter(c => !c.source).flatMap(c => c.dependencies));
	const result: Dependency[] = [];
	for (const crate of crates) {
		if (!crate.name || !crate.source) {
			continue;
		}
		const privateSource = !/^(?:registry\+https:\/\/github\.com\/rust-lang\/crates\.io-index|sparse\+https:\/\/index\.crates\.io\/)$/.test(crate.source);
		result.push({ ecosystem: 'crates.io', name: crate.name, version: privateSource ? undefined : crate.version, direct: directNames.has(crate.name), privateSource, file: rel, line: crate.line });
	}
	return result;
}

function parseGoMod(rel: string, text: string): Dependency[] {
	const lines = text.split(/\r?\n/);
	const requires: Dependency[] = [];
	const replaced = new Set<string>();
	let block: 'require' | 'replace' | undefined;
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i].trim();
		if (block && line === ')') {
			block = undefined;
			continue;
		}
		const opener = /^(?<kind>require|replace)\s*\($/.exec(line);
		if (opener?.groups) {
			block = opener.groups.kind as 'require' | 'replace';
			continue;
		}
		const single = /^(?<kind>require|replace)\s+(?<rest>.+)$/.exec(line);
		const kind = single?.groups ? single.groups.kind : block;
		const rest = single?.groups ? single.groups.rest : line;
		if (kind === 'require') {
			const match = /^(?<path>\S+)\s+(?<version>v\S+)(?<comment>\s*\/\/.*)?$/.exec(rest);
			if (match?.groups) {
				requires.push({
					ecosystem: 'Go',
					name: match.groups.path,
					version: match.groups.version,
					direct: !/\/\/\s*indirect/.test(match.groups.comment ?? ''),
					privateSource: false,
					file: rel,
					line: i + 1,
				});
			}
		} else if (kind === 'replace') {
			const match = /^(?<path>\S+)(?:\s+v\S+)?\s+=>/.exec(rest);
			if (match?.groups) {
				replaced.add(match.groups.path);
			}
		}
	}
	return requires.map(d => replaced.has(d.name) ? { ...d, version: undefined, privateSource: true } : d);
}

const GEM_PLATFORM = /-(?:x86|x64|arm|aarch64|universal|java|mingw|mswin|i386|i686|darwin|linux|ppc|s390)[\w.-]*$/;

function parseGemfileLock(rel: string, text: string): Dependency[] {
	const lines = text.split(/\r?\n/);
	const result: Dependency[] = [];
	const directNames = new Set<string>();
	let section = '';
	let privateSection = false;
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		if (!line.trim()) {
			continue;
		}
		if (!/^\s/.test(line)) {
			section = line.trim();
			privateSection = section === 'GIT' || section === 'PATH' || section === 'PLUGIN SOURCE';
			continue;
		}
		if (section === 'GEM') {
			const remote = /^\s{2}remote:\s*(?<url>\S+)/.exec(line);
			if (remote?.groups) {
				const host = hostOf(remote.groups.url);
				privateSection = host !== 'rubygems.org' && host !== 'index.rubygems.org';
				continue;
			}
		}
		if (section === 'GEM' || section === 'GIT' || section === 'PATH' || section === 'PLUGIN SOURCE') {
			const spec = /^ {4}(?<name>[^\s(]+) \((?<version>[^)]+)\)$/.exec(line);
			if (spec?.groups) {
				const version = spec.groups.version.replace(GEM_PLATFORM, '');
				result.push({ ecosystem: 'RubyGems', name: spec.groups.name, version: privateSection ? undefined : version, direct: false, privateSource: privateSection, file: rel, line: i + 1 });
			}
		} else if (section === 'DEPENDENCIES') {
			const dep = /^ {2}(?<name>[^\s(!]+)/.exec(line);
			if (dep?.groups) {
				directNames.add(dep.groups.name);
			}
		}
	}
	const seen = new Set<string>();
	return result.filter(d => {
		const key = `${d.name}@${d.version}`;
		if (seen.has(key)) {
			return false;
		}
		seen.add(key);
		return true;
	}).map(d => directNames.has(d.name) ? { ...d, direct: true } : d);
}

function parseComposerLock(rel: string, text: string): Dependency[] {
	const json: unknown = JSON.parse(text);
	if (!isRecord(json)) {
		return [];
	}
	const lines = new LineIndex(text);
	const nameLines = new Map<string, number>();
	for (const match of text.matchAll(/"name":\s*"(?<name>[^"\n]+)"/g)) {
		const name = match.groups!.name;
		if (!nameLines.has(name)) {
			nameLines.set(name, lines.lineAt(match.index));
		}
	}
	const result: Dependency[] = [];
	for (const field of ['packages', 'packages-dev']) {
		const list = json[field];
		if (!Array.isArray(list)) {
			continue;
		}
		for (const pkg of list) {
			if (!isRecord(pkg)) {
				continue;
			}
			const name = asString(pkg.name);
			if (!name) {
				continue;
			}
			const version = asString(pkg.version);
			const dist = isRecord(pkg.dist) ? pkg.dist : {};
			const source = isRecord(pkg.source) ? pkg.source : {};
			const notification = asString(pkg['notification-url']);
			const privateSource = dist.type === 'path' || source.type === 'path'
				|| (version?.startsWith('dev-') ?? false)
				|| (notification !== undefined && hostOf(notification) !== 'packagist.org');
			result.push({ ecosystem: 'Packagist', name, version: privateSource ? undefined : version, direct: false, privateSource, file: rel, line: nameLines.get(name) });
		}
	}
	return result;
}

// ---------------------------------------------------------------------------------------------
// Merging and summaries

/**
 * Merges duplicates: the same package and version found more than once becomes one entry, and a
 * versionless entry (a manifest range) folds into the pinned versions of the same package.
 * `direct` and `privateSource` carry over from any merged entry.
 */
export function dedupeDependencies(deps: readonly Dependency[]): Dependency[] {
	const byVersion = new Map<string, Dependency>();
	for (const dep of deps) {
		const key = `${dep.ecosystem}\u0000${dep.name}\u0000${dep.version ?? ''}`;
		const existing = byVersion.get(key);
		byVersion.set(key, existing ? {
			...existing,
			direct: existing.direct || dep.direct,
			privateSource: existing.privateSource || dep.privateSource,
		} : dep);
	}
	const versioned = new Map<string, Dependency[]>();
	for (const dep of byVersion.values()) {
		if (dep.version !== undefined) {
			const key = `${dep.ecosystem}\u0000${dep.name}`;
			const list = versioned.get(key) ?? [];
			list.push(dep);
			versioned.set(key, list);
		}
	}
	const result: Dependency[] = [];
	const merged = new Map<Dependency, Dependency>();
	for (const dep of byVersion.values()) {
		if (dep.version !== undefined) {
			continue;
		}
		const pinned = versioned.get(`${dep.ecosystem}\u0000${dep.name}`);
		if (!pinned) {
			result.push(dep);
			continue;
		}
		for (const p of pinned) {
			const base = merged.get(p) ?? p;
			merged.set(p, {
				...base,
				version: base.privateSource || dep.privateSource ? undefined : base.version,
				direct: base.direct || dep.direct,
				privateSource: base.privateSource || dep.privateSource,
			});
		}
	}
	const pinnedResult: Dependency[] = [];
	for (const dep of byVersion.values()) {
		if (dep.version !== undefined) {
			pinnedResult.push(merged.get(dep) ?? dep);
		}
	}
	return [...pinnedResult, ...result];
}

/** Per-ecosystem package counts for the report, with the first lockfile seen for each. */
export function summarizeEcosystems(deps: readonly Dependency[]): IDependencyInfo['ecosystems'] {
	const summary = new Map<Ecosystem, { names: Set<string>; lockfile?: string }>();
	for (const dep of deps) {
		let entry = summary.get(dep.ecosystem);
		if (!entry) {
			entry = { names: new Set() };
			summary.set(dep.ecosystem, entry);
		}
		entry.names.add(dep.name);
		if (!entry.lockfile && isLockfile(dep.file)) {
			entry.lockfile = dep.file;
		}
	}
	return [...summary.entries()]
		.map(([id, { names, lockfile }]) => lockfile ? { id, packages: names.size, lockfile } : { id, packages: names.size })
		.sort((a, b) => b.packages - a.packages || a.id.localeCompare(b.id));
}

/** Number of distinct packages that are never sent online (private, file, link or git). */
export function countPrivate(deps: readonly Dependency[]): number {
	return new Set(deps.filter(d => d.privateSource).map(d => `${d.ecosystem}\u0000${d.name}`)).size;
}
