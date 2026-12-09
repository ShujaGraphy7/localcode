/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Project Check: which files a project has and which to read first (no vscode import).

/** What a file is to Project Check. */
export type FileKind = 'code' | 'manifest' | 'lockfile' | 'autorunConfig' | 'binaryCandidate' | 'other';

/** The kind of a file and, for source files, its language id. */
export interface IFileClass {
	readonly kind: FileKind;
	readonly language?: string;
}

/** Language ids by file extension (lower case, without the dot). */
const LANGUAGE_BY_EXTENSION: Readonly<Record<string, string>> = {
	ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript',
	js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
	py: 'python', pyw: 'python',
	rb: 'ruby', go: 'go', rs: 'rust',
	java: 'java', kt: 'kotlin', kts: 'kotlin', scala: 'scala', groovy: 'groovy', gradle: 'groovy',
	c: 'c', h: 'c', cc: 'cpp', cpp: 'cpp', cxx: 'cpp', hpp: 'cpp', hh: 'cpp', hxx: 'cpp',
	m: 'objective-c', mm: 'objective-cpp', swift: 'swift',
	cs: 'csharp', fs: 'fsharp', fsx: 'fsharp', vb: 'vb',
	php: 'php', pl: 'perl', pm: 'perl', lua: 'lua', dart: 'dart',
	sh: 'shellscript', bash: 'shellscript', zsh: 'shellscript', fish: 'shellscript',
	ps1: 'powershell', psm1: 'powershell', bat: 'bat', cmd: 'bat',
	r: 'r', jl: 'julia', ex: 'elixir', exs: 'elixir', erl: 'erlang', hrl: 'erlang',
	clj: 'clojure', cljs: 'clojure', hs: 'haskell', ml: 'ocaml', elm: 'elm',
	vue: 'vue', svelte: 'svelte', astro: 'astro', sol: 'solidity', zig: 'zig', nim: 'nim',
};

/** Extensions (lower case, without the dot) that count as code files. */
export const CODE_EXTENSIONS: readonly string[] = Object.keys(LANGUAGE_BY_EXTENSION);

/** Display names of the language ids used by `classifyPath`. */
export const LANGUAGE_NAMES: Readonly<Record<string, string>> = {
	typescript: 'TypeScript', javascript: 'JavaScript', python: 'Python', ruby: 'Ruby', go: 'Go', rust: 'Rust',
	java: 'Java', kotlin: 'Kotlin', scala: 'Scala', groovy: 'Groovy', c: 'C', cpp: 'C++',
	'objective-c': 'Objective-C', 'objective-cpp': 'Objective-C++', swift: 'Swift', csharp: 'C#', fsharp: 'F#', vb: 'Visual Basic',
	php: 'PHP', perl: 'Perl', lua: 'Lua', dart: 'Dart', shellscript: 'Shell', powershell: 'PowerShell', bat: 'Batch',
	r: 'R', julia: 'Julia', elixir: 'Elixir', erlang: 'Erlang', clojure: 'Clojure', haskell: 'Haskell', ocaml: 'OCaml',
	elm: 'Elm', vue: 'Vue', svelte: 'Svelte', astro: 'Astro', solidity: 'Solidity', zig: 'Zig', nim: 'Nim',
};

/** Folders that hold dependencies or build output; never walked (`.git` gets special handling). */
export const SKIP_DIRS: readonly string[] = [
	'node_modules', 'bower_components', 'jspm_packages', '.git', '.hg', '.svn', 'dist', 'out', 'build', 'target', '.next', '.nuxt',
	'.svelte-kit', '.turbo', '.parcel-cache', '.cache', 'vendor', 'venv', '.venv', '.tox', '.nox', '.mypy_cache',
	'.pytest_cache', '.ruff_cache', '__pycache__', 'Pods', 'DerivedData', 'coverage', '.nyc_output', '.gradle', '.idea',
	'.terraform', '.dart_tool', '.pub-cache', 'obj',
];

/** Folders whose files can run without asking; always read, never excluded. */
export const ALWAYS_READ_DIRS: readonly string[] = ['.vscode', '.husky', '.devcontainer', '.github'];

const SKIP_DIR_SET = new Set(SKIP_DIRS);
const ALWAYS_READ_SET = new Set(ALWAYS_READ_DIRS);

const MANIFESTS = new Set([
	'package.json', 'pyproject.toml', 'setup.cfg', 'Pipfile', 'Cargo.toml', 'go.mod', 'Gemfile', 'composer.json', 'pom.xml',
	'pubspec.yaml', 'mix.exs', 'deno.json', 'deno.jsonc', 'bunfig.toml', 'environment.yml', 'Package.swift', 'Podfile',
]);
const LOCKFILES = new Set([
	'package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lockb', 'bun.lock', 'poetry.lock', 'Pipfile.lock',
	'uv.lock', 'pdm.lock', 'Cargo.lock', 'go.sum', 'Gemfile.lock', 'composer.lock', 'pubspec.lock', 'mix.lock', 'Podfile.lock', 'Package.resolved',
]);
const AUTORUN_NAMES = new Set([
	'.yarnrc.yml', '.yarnrc', '.npmrc', '.pnpmfile.cjs', '.pnpmfile.js', 'setup.py', 'conftest.py', 'Makefile', 'makefile', 'GNUmakefile',
	'Dockerfile', 'Containerfile', '.devcontainer.json', 'CMakeLists.txt', 'build.rs', 'build.gradle', 'build.gradle.kts', 'settings.gradle',
	'settings.gradle.kts', '.envrc', 'Directory.Build.props', 'Directory.Build.targets', 'Rakefile', 'Taskfile.yml', 'justfile', '.gitlab-ci.yml',
]);
const BINARY_EXTENSIONS = new Set([
	'exe', 'dll', 'so', 'dylib', 'bin', 'o', 'a', 'lib', 'obj', 'jar', 'war', 'class', 'pyc', 'pyo', 'node', 'wasm', 'dex', 'apk', 'aab',
	'ipa', 'msi', 'scr', 'com', 'sys', 'elf', 'ko', 'deb', 'rpm', 'dmg', 'pkg', 'appimage',
]);

/** Lower-case extension of a path, without the dot ('' when none). */
function extensionOf(name: string): string {
	const dot = name.lastIndexOf('.');
	return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

/** Path with `/` separators and no leading `./`. */
export function normalizeRel(rel: string): string {
	return rel.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');
}

/** What a file is, from its path relative to the workspace folder. */
export function classifyPath(rel: string): IFileClass {
	const path = normalizeRel(rel);
	const parts = path.split('/');
	const name = parts[parts.length - 1];
	const ext = extensionOf(name);
	const language = LANGUAGE_BY_EXTENSION[ext];
	const withLanguage = (kind: FileKind): IFileClass => language ? { kind, language } : { kind };
	const top = parts.length > 1 ? parts[parts.length - 2] : '';

	if (path === '.git/config' || (parts.length === 3 && parts[0] === '.git' && parts[1] === 'hooks' && !name.endsWith('.sample'))) {
		return { kind: 'autorunConfig' };
	}
	if (parts.includes('.vscode') && /^(?:tasks|launch|settings|extensions)\.json$/.test(name)) {
		return { kind: 'autorunConfig' };
	}
	if (ext === 'code-workspace' || parts.includes('.husky') || (parts.includes('.devcontainer') && /(?:^|\.)devcontainer\.json$|^Dockerfile/.test(name))) {
		return withLanguage('autorunConfig');
	}
	if (parts.length >= 3 && parts[parts.length - 3] === '.github' && top === 'workflows' && /\.ya?ml$/.test(name)) {
		return { kind: 'autorunConfig' };
	}
	if (AUTORUN_NAMES.has(name) || /^(?:Dockerfile|Containerfile)\./.test(name) || /\.(?:csproj|vbproj|fsproj|vcxproj|props|targets|cmake|pth)$/i.test(name)) {
		return withLanguage('autorunConfig');
	}
	if (MANIFESTS.has(name) || /^requirements[\w.-]*\.(?:txt|in)$/.test(name)) {
		return { kind: 'manifest' };
	}
	if (LOCKFILES.has(name)) {
		return { kind: 'lockfile' };
	}
	if (BINARY_EXTENSIONS.has(ext)) {
		return { kind: 'binaryCandidate' };
	}
	if (language) {
		return { kind: 'code', language };
	}
	return { kind: 'other' };
}

/** Whether a folder (relative path) is walked. Root-level `.git` is handled separately by the walker. */
export function isSkippedDir(relDir: string): boolean {
	const parts = normalizeRel(relDir).split('/');
	if (parts.some(p => ALWAYS_READ_SET.has(p))) {
		return false;
	}
	return parts.some(p => SKIP_DIR_SET.has(p));
}

/** One file found by the walk. */
export interface IInventoryFile {
	readonly rel: string;
	readonly size: number;
	readonly kind: FileKind;
	readonly language?: string;
}

const KIND_RANK: Record<FileKind, number> = { autorunConfig: 0, manifest: 1, lockfile: 2, code: 3, binaryCandidate: 4, other: 5 };

/** Auto-run configs and manifests first, then lockfiles, then code (smallest first), then the rest. */
export function prioritize<T extends { readonly rel: string; readonly size: number; readonly kind: FileKind }>(entries: readonly T[]): T[] {
	return [...entries].sort((a, b) => KIND_RANK[a.kind] - KIND_RANK[b.kind] || a.size - b.size || a.rel.localeCompare(b.rel));
}

/** Converts a simple glob (`*`, `**`, `?`) into an anchored regex. A pattern without `/` matches any path segment. */
export function globToRegExp(glob: string): RegExp {
	const g = normalizeRel(glob.trim()).replace(/\/+$/, '');
	let out = '';
	for (let i = 0; i < g.length; i++) {
		const ch = g[i];
		if (ch === '*') {
			if (g[i + 1] === '*') {
				i++;
				if (g[i + 1] === '/') {
					i++;
					out += '(?:[^/]*/)*';
				} else {
					out += '.*';
				}
			} else {
				out += '[^/]*';
			}
		} else if (ch === '?') {
			out += '[^/]';
		} else {
			out += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
		}
	}
	return g.includes('/') ? new RegExp(`^${out}(?:/.*)?$`) : new RegExp(`(?:^|/)${out}(?:/|$)`);
}

/** The subset of `fs.promises` the walker needs. */
export interface IWalkFs {
	readdir(path: string): Promise<string[]>;
	lstat(path: string): Promise<{ isFile(): boolean; isDirectory(): boolean; isSymbolicLink(): boolean; readonly size: number }>;
	readlink(path: string): Promise<string>;
}

/** Limits and hooks for `walkProject`. */
export interface IWalkOptions {
	readonly maxFiles: number;
	readonly maxFileSizeKB: number;
	/** Total bytes of text files kept; default 64 MB. */
	readonly maxTotalBytes?: number;
	readonly exclude?: readonly string[];
	/** Lets the event loop run; called about every 15 ms. */
	readonly yieldNow: () => Promise<void>;
	readonly now?: () => number;
	readonly isCancelled?: () => boolean;
}

/** What `walkProject` found. */
export interface IWalkResult {
	readonly files: IInventoryFile[];
	readonly symlinksOutside: { readonly rel: string; readonly target: string }[];
	readonly skipped: number;
	readonly truncated: boolean;
}

export const DEFAULT_MAX_TOTAL_BYTES = 64 * 1024 * 1024;
/** Lockfiles are kept up to this size even when `maxFileSizeKB` is smaller. */
export const LOCKFILE_MAX_BYTES = 16 * 1024 * 1024;

/** Resolves `.` and `..` in a `/`-separated path; keeps a leading `/` or drive. */
function normalizeAbsolute(path: string): string {
	const p = path.replace(/\\/g, '/');
	const prefix = /^(?:[a-zA-Z]:)?\//.exec(p)?.[0] ?? '';
	const out: string[] = [];
	for (const part of p.slice(prefix.length).split('/')) {
		if (!part || part === '.') {
			continue;
		}
		if (part === '..') {
			out.pop();
		} else {
			out.push(part);
		}
	}
	return prefix + out.join('/');
}

function joinPath(root: string, rel: string): string {
	return rel ? `${root.replace(/[\\/]+$/, '')}/${rel}` : root;
}

/**
 * Walks a folder breadth-first with its own reads (so editor excludes can't hide files). Never follows
 * symbolic links; reports links whose target is outside the folder. Of `.git` only `config` and
 * `hooks/*` are listed. Files are returned in `prioritize` order, cut to `maxFiles` and the byte budget;
 * auto-run configs and manifests are always kept.
 */
export async function walkProject(fs: IWalkFs, root: string, options: IWalkOptions): Promise<IWalkResult> {
	const now = options.now ?? (() => Date.now());
	const maxTotal = options.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES;
	const maxFileBytes = options.maxFileSizeKB * 1024;
	const excludes = (options.exclude ?? []).filter(g => g.trim()).map(globToRegExp);
	const rootNorm = normalizeAbsolute(root);
	const visitLimit = Math.max(options.maxFiles * 4, 2000);
	const found: IInventoryFile[] = [];
	const symlinksOutside: { rel: string; target: string }[] = [];
	let skipped = 0;
	let truncated = false;
	let visited = 0;
	let lastYield = now();

	const isExcluded = (rel: string, kind?: FileKind) => {
		if (!excludes.length || kind === 'autorunConfig' || rel.split('/').some(p => ALWAYS_READ_SET.has(p))) {
			return false;
		}
		return excludes.some(re => re.test(rel));
	};

	const queue: string[] = [''];
	while (queue.length) {
		if (options.isCancelled?.()) {
			truncated = true;
			break;
		}
		const dir = queue.shift()!;
		let names: string[];
		try {
			names = await fs.readdir(joinPath(root, dir));
		} catch {
			skipped++;
			continue;
		}
		names.sort();
		for (const name of names) {
			if (now() - lastYield >= 15) {
				await options.yieldNow();
				lastYield = now();
			}
			if (++visited > visitLimit) {
				truncated = true;
				queue.length = 0;
				break;
			}
			const rel = dir ? `${dir}/${name}` : name;
			let stat: Awaited<ReturnType<IWalkFs['lstat']>>;
			try {
				stat = await fs.lstat(joinPath(root, rel));
			} catch {
				skipped++;
				continue;
			}
			if (stat.isSymbolicLink()) {
				try {
					const target = await fs.readlink(joinPath(root, rel));
					const t = target.replace(/\\/g, '/');
					const absolute = /^(?:[a-zA-Z]:)?\//.test(t) ? normalizeAbsolute(t) : normalizeAbsolute(`${rootNorm}/${dir}/${t}`);
					if (absolute !== rootNorm && !absolute.startsWith(`${rootNorm}/`)) {
						symlinksOutside.push({ rel, target });
					}
				} catch {
					skipped++;
				}
				continue;
			}
			if (stat.isDirectory()) {
				if (name === '.git') {
					await addGitFiles(rel);
				} else if (!isSkippedDir(rel) && !isExcluded(rel)) {
					queue.push(rel);
				} else {
					skipped++;
				}
				continue;
			}
			if (!stat.isFile()) {
				continue;
			}
			const cls = classifyPath(rel);
			if (isExcluded(rel, cls.kind)) {
				skipped++;
				continue;
			}
			// Binaries are inspected by their headers, so they are kept whatever their size; lockfiles
			// of real projects are often several MB and are only parsed, so they get a larger limit.
			const limit = cls.kind === 'lockfile' ? Math.max(maxFileBytes, LOCKFILE_MAX_BYTES) : maxFileBytes;
			if (stat.size > limit && cls.kind !== 'binaryCandidate') {
				skipped++;
				truncated = true;
				continue;
			}
			found.push({ rel, size: stat.size, ...cls });
		}
	}

	async function addGitFiles(gitRel: string): Promise<void> {
		const add = async (rel: string) => {
			try {
				const stat = await fs.lstat(joinPath(root, rel));
				if (stat.isFile() && stat.size <= maxFileBytes) {
					found.push({ rel, size: stat.size, kind: 'autorunConfig' });
				} else if (stat.isSymbolicLink()) {
					symlinksOutside.push({ rel, target: await fs.readlink(joinPath(root, rel)) });
				}
			} catch {
				// Not there.
			}
		};
		await add(`${gitRel}/config`);
		try {
			for (const hook of (await fs.readdir(joinPath(root, `${gitRel}/hooks`))).sort()) {
				if (!hook.endsWith('.sample')) {
					await add(`${gitRel}/hooks/${hook}`);
				}
			}
		} catch {
			// No hooks folder.
		}
	}

	const files: IInventoryFile[] = [];
	let total = 0;
	let counted = 0;
	for (const file of prioritize(found)) {
		const always = file.kind === 'autorunConfig' || file.kind === 'manifest';
		const textBytes = file.kind === 'binaryCandidate' ? 0 : file.size;
		if (!always && (counted >= options.maxFiles || total + textBytes > maxTotal)) {
			skipped++;
			truncated = true;
			continue;
		}
		files.push(file);
		total += textBytes;
		if (!always) {
			counted++;
		}
	}
	return { files, symlinksOutside, skipped, truncated };
}
