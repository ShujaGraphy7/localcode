/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Project Check: detects what kind of project a folder holds and suggests next steps (no vscode import).

import { detectTestFramework } from '../slashCommands';
import { IProjectFinding, IProjectInfo, ISuggestedTask, ProjectSeverity, SEVERITY_ORDER } from './projectReport';

/** A file found in the project. */
export interface IDetectFile {
	/** Path relative to the workspace folder, with `/`. */
	readonly rel: string;
	readonly size: number;
	/** Language id, when the inventory already knows it. */
	readonly language?: string;
}

/** What `detectProject` looks at. */
export interface IDetectInput {
	readonly files: readonly IDetectFile[];
	/** The text of a small file (manifests, lockfiles), or undefined when it was not read. */
	readonly readText: (rel: string) => string | undefined;
}

/** Options for `suggestTasks`. */
export interface ISuggestTasksOptions {
	readonly trusted: boolean;
	/** Install (lifecycle) scripts were found, so offer an install that skips them. */
	readonly hasLifecycleScripts: boolean;
	readonly codebaseIndexReady: boolean;
	/** The root package.json `scripts`. */
	readonly scripts?: Readonly<Record<string, string>>;
	/** Lockfiles found at the root (see `findLockfiles`). When left out, npm installs with `npm install`. */
	readonly lockfiles?: readonly string[];
}

const LANGUAGES: Readonly<Record<string, readonly [id: string, name: string]>> = {
	ts: ['typescript', 'TypeScript'], tsx: ['typescriptreact', 'TypeScript'], mts: ['typescript', 'TypeScript'], cts: ['typescript', 'TypeScript'],
	js: ['javascript', 'JavaScript'], jsx: ['javascriptreact', 'JavaScript'], mjs: ['javascript', 'JavaScript'], cjs: ['javascript', 'JavaScript'],
	py: ['python', 'Python'], pyw: ['python', 'Python'], ipynb: ['jupyter', 'Jupyter Notebook'],
	rs: ['rust', 'Rust'], go: ['go', 'Go'], java: ['java', 'Java'], kt: ['kotlin', 'Kotlin'], kts: ['kotlin', 'Kotlin'], scala: ['scala', 'Scala'], groovy: ['groovy', 'Groovy'],
	cs: ['csharp', 'C#'], fs: ['fsharp', 'F#'], vb: ['vb', 'Visual Basic'],
	c: ['c', 'C'], h: ['c', 'C'], cpp: ['cpp', 'C++'], cc: ['cpp', 'C++'], cxx: ['cpp', 'C++'], hpp: ['cpp', 'C++'], hh: ['cpp', 'C++'], hxx: ['cpp', 'C++'], m: ['objective-c', 'Objective-C'], mm: ['objective-cpp', 'Objective-C++'],
	swift: ['swift', 'Swift'], dart: ['dart', 'Dart'], rb: ['ruby', 'Ruby'], php: ['php', 'PHP'], lua: ['lua', 'Lua'], pl: ['perl', 'Perl'], pm: ['perl', 'Perl'], r: ['r', 'R'],
	ex: ['elixir', 'Elixir'], exs: ['elixir', 'Elixir'], erl: ['erlang', 'Erlang'], hs: ['haskell', 'Haskell'], clj: ['clojure', 'Clojure'], ml: ['ocaml', 'OCaml'], zig: ['zig', 'Zig'], nim: ['nim', 'Nim'], jl: ['julia', 'Julia'],
	vue: ['vue', 'Vue'], svelte: ['svelte', 'Svelte'], astro: ['astro', 'Astro'],
	sh: ['shellscript', 'Shell'], bash: ['shellscript', 'Shell'], zsh: ['shellscript', 'Shell'], ps1: ['powershell', 'PowerShell'], psm1: ['powershell', 'PowerShell'], bat: ['bat', 'Batch'], cmd: ['bat', 'Batch'],
	sql: ['sql', 'SQL'], tf: ['terraform', 'Terraform'], sol: ['solidity', 'Solidity'], gd: ['gdscript', 'GDScript'],
	html: ['html', 'HTML'], css: ['css', 'CSS'], scss: ['scss', 'SCSS'], less: ['less', 'Less'],
};

/** Language ids that are text or data, not code. */
const NOT_CODE = new Set(['json', 'jsonc', 'markdown', 'yaml', 'toml', 'xml', 'plaintext', 'ini', 'csv', 'properties', 'dotenv', 'ignore', 'log', 'restructuredtext', 'html', 'css', 'scss', 'less']);

/** Display names for language ids that the inventory may set. */
const LANGUAGE_NAMES: Readonly<Record<string, string>> = Object.fromEntries(Object.values(LANGUAGES).map(([id, name]) => [id, name]));
/** One id per display name (TypeScript and TSX files count as TypeScript). */
const CANONICAL_IDS = new Map<string, string>();
for (const [id, name] of Object.values(LANGUAGES)) {
	if (!CANONICAL_IDS.has(name)) {
		CANONICAL_IDS.set(name, id);
	}
}

const IGNORED_DIRS = /(^|\/)(node_modules|\.git|vendor|dist|build|out|target|\.venv|venv|__pycache__|\.next|Pods|Library|bin|obj)\//;

interface IFrameworkRule {
	readonly id: string;
	readonly name: string;
	/** Noun used in the summary ("web app"); left out for tooling that doesn't describe the project. */
	readonly kind?: string;
	readonly deps?: readonly string[];
	readonly depPrefix?: string;
	readonly files?: RegExp;
	/** Text that must appear in a manifest (`file` is matched against the path). */
	readonly manifest?: { readonly file: RegExp; readonly text: RegExp };
	/** Ids that make this rule redundant (React inside Next.js). */
	readonly hiddenBy?: readonly string[];
}

/** In priority order: the first match with a `kind` describes the project in the summary. */
const FRAMEWORKS: readonly IFrameworkRule[] = [
	{ id: 'next', name: 'Next.js', kind: 'web app', deps: ['next'], files: /^next\.config\.(js|mjs|cjs|ts)$/ },
	{ id: 'nuxt', name: 'Nuxt', kind: 'web app', deps: ['nuxt'], files: /^nuxt\.config\.(js|mjs|ts)$/ },
	{ id: 'remix', name: 'Remix', kind: 'web app', depPrefix: '@remix-run/', files: /^remix\.config\.(js|mjs)$/ },
	{ id: 'astro', name: 'Astro', kind: 'website', deps: ['astro'], files: /^astro\.config\.(js|mjs|ts)$/ },
	{ id: 'sveltekit', name: 'SvelteKit', kind: 'web app', deps: ['@sveltejs/kit'], files: /^svelte\.config\.(js|mjs)$/ },
	{ id: 'angular', name: 'Angular', kind: 'web app', deps: ['@angular/core'], files: /^angular\.json$/ },
	{ id: 'expo', name: 'Expo', kind: 'mobile app', deps: ['expo'] },
	{ id: 'react-native', name: 'React Native', kind: 'mobile app', deps: ['react-native'], hiddenBy: ['expo'] },
	{ id: 'electron', name: 'Electron', kind: 'desktop app', deps: ['electron'] },
	{ id: 'nest', name: 'NestJS', kind: 'API server', deps: ['@nestjs/core'] },
	{ id: 'django', name: 'Django', kind: 'web app', deps: ['django'], files: /(^|\/)manage\.py$/ },
	{ id: 'fastapi', name: 'FastAPI', kind: 'API server', deps: ['fastapi'] },
	{ id: 'flask', name: 'Flask', kind: 'web app', deps: ['flask'] },
	{ id: 'streamlit', name: 'Streamlit', kind: 'data app', deps: ['streamlit'] },
	{ id: 'spring', name: 'Spring Boot', kind: 'app', manifest: { file: /(^|\/)(pom\.xml|build\.gradle(\.kts)?)$/, text: /spring-boot|org\.springframework/ } },
	{ id: 'rails', name: 'Ruby on Rails', kind: 'web app', manifest: { file: /(^|\/)Gemfile$/, text: /^\s*gem\s+['"]rails['"]/m }, files: /^config\/application\.rb$/ },
	{ id: 'laravel', name: 'Laravel', kind: 'web app', files: /^artisan$/, manifest: { file: /(^|\/)composer\.json$/, text: /"laravel\/framework"/ } },
	{ id: 'flutter', name: 'Flutter', kind: 'app', manifest: { file: /(^|\/)pubspec\.yaml$/, text: /^\s*flutter\s*:/m } },
	{ id: 'unity', name: 'Unity', kind: 'game project', files: /(^|\/)ProjectSettings\/ProjectVersion\.txt$/ },
	{ id: 'unreal', name: 'Unreal Engine', kind: 'game project', files: /\.uproject$/ },
	{ id: 'express', name: 'Express', kind: 'server', deps: ['express'], hiddenBy: ['nest'] },
	{ id: 'fastify', name: 'Fastify', kind: 'server', deps: ['fastify'], hiddenBy: ['nest'] },
	{ id: 'koa', name: 'Koa', kind: 'server', deps: ['koa'] },
	{ id: 'react', name: 'React', kind: 'web app', deps: ['react'], hiddenBy: ['next', 'remix', 'expo', 'react-native'] },
	{ id: 'vue', name: 'Vue', kind: 'web app', deps: ['vue'], hiddenBy: ['nuxt'] },
	{ id: 'svelte', name: 'Svelte', kind: 'web app', deps: ['svelte'], hiddenBy: ['sveltekit'] },
	{ id: 'dotnet', name: '.NET', kind: 'project', files: /\.(csproj|fsproj|vbproj|sln)$/, hiddenBy: ['unity'] },
	{ id: 'terraform', name: 'Terraform', kind: 'infrastructure project', files: /\.tf$/ },
	{ id: 'go', name: 'Go modules', files: /^go\.mod$/ },
	{ id: 'cargo', name: 'Cargo', files: /^Cargo\.toml$/ },
	{ id: 'jupyter', name: 'Jupyter notebooks', files: /\.ipynb$/ },
];

const BUILD_TOOLS: readonly { readonly name: string; readonly deps?: readonly string[]; readonly files?: RegExp }[] = [
	{ name: 'tsc', deps: ['typescript'], files: /^tsconfig\.json$/ },
	{ name: 'Vite', deps: ['vite'], files: /^vite\.config\.(js|mjs|cjs|ts|mts)$/ },
	{ name: 'webpack', deps: ['webpack'], files: /^webpack\.config\.(js|mjs|cjs|ts)$/ },
	{ name: 'esbuild', deps: ['esbuild'] },
	{ name: 'Rollup', deps: ['rollup'], files: /^rollup\.config\.(js|mjs|cjs|ts)$/ },
	{ name: 'Turborepo', deps: ['turbo'], files: /^turbo\.json$/ },
	{ name: 'Nx', deps: ['nx'], files: /^nx\.json$/ },
	{ name: 'Make', files: /^(GNUmakefile|Makefile|makefile)$/ },
	{ name: 'CMake', files: /^CMakeLists\.txt$/ },
	{ name: 'Gradle', files: /^(build\.gradle(\.kts)?|settings\.gradle(\.kts)?|gradlew)$/ },
	{ name: 'Maven', files: /^pom\.xml$/ },
	{ name: 'MSBuild', files: /\.(csproj|fsproj|vbproj|vcxproj|sln)$/ },
];

const CI: readonly { readonly name: string; readonly files: RegExp }[] = [
	{ name: 'GitHub Actions', files: /^\.github\/workflows\/[^/]+\.ya?ml$/ },
	{ name: 'GitLab CI', files: /^\.gitlab-ci\.ya?ml$/ },
	{ name: 'Azure Pipelines', files: /^(azure-pipelines\.ya?ml|\.azure-pipelines\/.+\.ya?ml)$/ },
	{ name: 'CircleCI', files: /^\.circleci\/config\.ya?ml$/ },
	{ name: 'Jenkins', files: /^Jenkinsfile$/ },
	{ name: 'Travis CI', files: /^\.travis\.ya?ml$/ },
	{ name: 'Bitbucket Pipelines', files: /^bitbucket-pipelines\.ya?ml$/ },
];

/** Root lockfiles and manifests that pick a package manager, in order. */
const PACKAGE_MANAGER_FILES: readonly { readonly file: RegExp; readonly manager: string; readonly lockfile?: true }[] = [
	{ file: /^pnpm-lock\.yaml$/, manager: 'pnpm', lockfile: true },
	{ file: /^yarn\.lock$/, manager: 'yarn', lockfile: true },
	{ file: /^bun\.lockb?$/, manager: 'bun', lockfile: true },
	{ file: /^package-lock\.json$/, manager: 'npm', lockfile: true },
	{ file: /^poetry\.lock$/, manager: 'poetry', lockfile: true },
	{ file: /^uv\.lock$/, manager: 'uv', lockfile: true },
	{ file: /^Pipfile(\.lock)?$/, manager: 'pipenv' },
	{ file: /^Cargo\.(lock|toml)$/, manager: 'cargo' },
	{ file: /^go\.mod$/, manager: 'go' },
	{ file: /^Gemfile(\.lock)?$/, manager: 'bundler' },
	{ file: /^composer\.(lock|json)$/, manager: 'composer' },
	{ file: /^pubspec\.yaml$/, manager: 'pub' },
	{ file: /\.(csproj|fsproj|vbproj|sln)$/, manager: 'dotnet' },
];

const LOCKFILE = /^(package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|poetry\.lock|uv\.lock|Pipfile\.lock|Cargo\.lock|Gemfile\.lock|composer\.lock|pubspec\.lock|go\.sum|packages\.lock\.json)$/;

/** Root lockfiles among the project's paths, for `suggestTasks`. */
export function findLockfiles(paths: readonly string[]): string[] {
	return paths.filter(p => LOCKFILE.test(p)).sort();
}

function extension(rel: string): string {
	const base = baseName(rel);
	const dot = base.lastIndexOf('.');
	return dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
}

function baseName(rel: string): string {
	return rel.slice(rel.lastIndexOf('/') + 1);
}

function depth(rel: string): number {
	return rel.split('/').length - 1;
}

function parseJson(text: string | undefined): Record<string, unknown> | undefined {
	if (!text) {
		return undefined;
	}
	try {
		const value: unknown = JSON.parse(text);
		return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
	} catch {
		return undefined;
	}
}

function stringRecord(value: unknown): Record<string, string> {
	const out: Record<string, string> = {};
	if (value && typeof value === 'object' && !Array.isArray(value)) {
		for (const [key, v] of Object.entries(value)) {
			if (typeof v === 'string') {
				out[key] = v;
			}
		}
	}
	return out;
}

/** Python package names from requirements.txt, Pipfile or pyproject.toml text (lowercase). */
function pythonDeps(text: string): string[] {
	const out: string[] = [];
	const patterns = [
		/^\s*["']?(?<name>[A-Za-z][A-Za-z0-9._-]*)(\[[^\]]*\])?\s*(==|>=|<=|~=|!=|>|<|=|"|'|,|;|$)/gm,
		/["'](?<name>[A-Za-z][A-Za-z0-9._-]*)\s*(\[[^\]]*\])?\s*(==|>=|<=|~=|!=|>|<|;|["'])/g,
	];
	for (const pattern of patterns) {
		for (const m of text.matchAll(pattern)) {
			out.push(m.groups!.name.toLowerCase().replace(/_/g, '-'));
		}
	}
	return out;
}

const ECOSYSTEM: Readonly<Record<string, string>> = {
	npm: 'js', pnpm: 'js', yarn: 'js', 'yarn berry': 'js', bun: 'js',
	pip: 'python', poetry: 'python', uv: 'python', pipenv: 'python',
	cargo: 'rust', go: 'go', bundler: 'ruby', composer: 'php', 'flutter pub': 'dart', 'dart pub': 'dart', dotnet: 'dotnet',
};

const LANGUAGE_ECOSYSTEM: Readonly<Record<string, string>> = {
	TypeScript: 'js', JavaScript: 'js', Vue: 'js', Svelte: 'js', Astro: 'js', Python: 'python', 'Jupyter Notebook': 'python',
	Rust: 'rust', Go: 'go', Ruby: 'ruby', PHP: 'php', Dart: 'dart', 'C#': 'dotnet', 'F#': 'dotnet', 'Visual Basic': 'dotnet',
};

/** Detects languages, frameworks, package managers and the rest of `IProjectInfo`. */
export function detectProject(input: IDetectInput): IProjectInfo {
	const files = input.files.filter(f => !IGNORED_DIRS.test(f.rel));
	const paths = files.map(f => f.rel);
	const pathSet = new Set(paths);
	const rootFiles = paths.filter(p => !p.includes('/'));

	// Languages
	const languageCounts = new Map<string, { id: string; name: string; files: number }>();
	let codeFiles = 0;
	for (const f of files) {
		const known = LANGUAGES[extension(f.rel)];
		const id = f.language ?? known?.[0];
		if (!id || NOT_CODE.has(id)) {
			continue;
		}
		codeFiles++;
		const name = LANGUAGE_NAMES[id] ?? known?.[1] ?? id;
		const entry = languageCounts.get(name) ?? { id: CANONICAL_IDS.get(name) ?? id, name, files: 0 };
		entry.files++;
		languageCounts.set(name, entry);
	}
	const languages = [...languageCounts.values()].sort((a, b) => b.files - a.files || (a.name < b.name ? -1 : 1));

	// Manifests (shallowest first, so the root manifest wins)
	const manifests = paths.filter(p => /(^|\/)(package\.json|requirements[^/]*\.txt|Pipfile|pyproject\.toml|pom\.xml|build\.gradle(\.kts)?|Gemfile|composer\.json|pubspec\.yaml)$/.test(p) && depth(p) <= 3)
		.sort((a, b) => depth(a) - depth(b) || (a < b ? -1 : 1));
	const texts = new Map<string, string>();
	for (const m of manifests) {
		const text = input.readText(m);
		if (text !== undefined) {
			texts.set(m, text);
		}
	}
	const deps = new Map<string, string>();
	const addDep = (name: string, from: string) => {
		if (!deps.has(name)) {
			deps.set(name, from);
		}
	};
	let rootPackage: Record<string, unknown> | undefined;
	for (const [file, text] of texts) {
		const base = baseName(file);
		if (base === 'package.json') {
			const json = parseJson(text);
			if (file === 'package.json') {
				rootPackage = json;
			}
			for (const key of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
				for (const name of Object.keys(stringRecord(json?.[key]))) {
					addDep(name, file);
				}
			}
		} else if (/^(requirements[^/]*\.txt|Pipfile|pyproject\.toml)$/.test(base)) {
			for (const name of pythonDeps(text)) {
				addDep(name, file);
			}
		}
	}

	// Frameworks
	const frameworks: { id: string; name: string; evidence: string; kind?: string }[] = [];
	for (const rule of FRAMEWORKS) {
		let evidence: string | undefined;
		const dep = rule.deps?.find(d => deps.has(d)) ?? (rule.depPrefix ? [...deps.keys()].find(d => d.startsWith(rule.depPrefix!)) : undefined);
		if (dep) {
			evidence = `${dep} in ${deps.get(dep)}`;
		}
		if (!evidence && rule.manifest) {
			const hit = [...texts].find(([file, text]) => rule.manifest!.file.test(file) && rule.manifest!.text.test(text));
			if (hit) {
				evidence = hit[0];
			}
		}
		if (!evidence && rule.files) {
			const hit = paths.filter(p => rule.files!.test(p)).sort((a, b) => depth(a) - depth(b) || (a < b ? -1 : 1))[0];
			if (hit) {
				evidence = hit;
			}
		}
		if (evidence) {
			frameworks.push({ id: rule.id, name: rule.name, evidence, kind: rule.kind });
		}
	}
	const visibleFrameworks = frameworks.filter(f => !FRAMEWORKS.find(r => r.id === f.id)!.hiddenBy?.some(h => frameworks.some(o => o.id === h)));

	// Package managers (root files)
	const packageManagers: string[] = [];
	const addManager = (m: string) => {
		if (!packageManagers.includes(m)) {
			packageManagers.push(m);
		}
	};
	const hasJsLock = rootFiles.some(p => /^(pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|package-lock\.json)$/.test(p));
	for (const rule of PACKAGE_MANAGER_FILES) {
		for (const p of rootFiles) {
			if (!rule.file.test(p)) {
				continue;
			}
			if (rule.manager === 'yarn') {
				addManager(isYarnBerry(input, pathSet) ? 'yarn berry' : 'yarn');
			} else if (rule.manager === 'pub') {
				addManager(visibleFrameworks.some(f => f.id === 'flutter') ? 'flutter pub' : 'dart pub');
			} else {
				addManager(rule.manager);
			}
		}
	}
	if (rootPackage && !hasJsLock) {
		const declared = typeof rootPackage.packageManager === 'string' ? /^(?<name>npm|pnpm|yarn|bun)@(?<version>\d+)/.exec(rootPackage.packageManager)?.groups : undefined;
		addManager(declared ? (declared.name === 'yarn' && Number(declared.version) >= 2 ? 'yarn berry' : declared.name) : 'npm');
	}
	if (!packageManagers.some(m => m === 'poetry' || m === 'uv' || m === 'pipenv') && rootFiles.some(p => /^(requirements\.txt|pyproject\.toml|setup\.py)$/.test(p))) {
		addManager('pip');
	}

	// The top language's package manager first
	const topEcosystem = LANGUAGE_ECOSYSTEM[languages[0]?.name ?? ''];
	packageManagers.sort((a, b) => Number(ECOSYSTEM[b] === topEcosystem) - Number(ECOSYSTEM[a] === topEcosystem));

	// Test framework, build tools
	const testFramework = detectTestFramework([...deps.keys()], paths);
	const buildTools = BUILD_TOOLS.filter(t => t.deps?.some(d => deps.has(d)) || (t.files && rootFiles.some(p => t.files!.test(p)))).map(t => t.name);

	// Entry points
	const entryPoints: { path: string; kind: string }[] = [];
	const addEntry = (path: string, kind: string) => {
		const normalized = path.replace(/^\.\//, '');
		if (pathSet.has(normalized) && !entryPoints.some(e => e.path === normalized)) {
			entryPoints.push({ path: normalized, kind });
		}
	};
	if (rootPackage) {
		if (typeof rootPackage.main === 'string') {
			addEntry(rootPackage.main, 'main');
		}
		const bin = typeof rootPackage.bin === 'string' ? { cli: rootPackage.bin } : stringRecord(rootPackage.bin);
		for (const target of Object.values(bin)) {
			addEntry(target, 'command-line tool');
		}
		const start = stringRecord(rootPackage.scripts).start;
		for (const token of start?.split(/\s+/) ?? []) {
			addEntry(token, 'start script');
		}
	}
	const ENTRY_FILES: readonly [RegExp, string][] = [
		[/^src\/main\.(ts|tsx|js|jsx|mjs|py|rs|go|c|cc|cpp|kt|swift)$/, 'main'],
		[/^src\/index\.(ts|tsx|js|jsx|mjs)$/, 'main'],
		[/^index\.(ts|js|mjs)$/, 'main'],
		[/^(server|app)\.(ts|js|mjs)$/, 'server'],
		[/^src\/(server|app)\.(ts|js|mjs)$/, 'server'],
		[/^(src\/)?app\/page\.(tsx|jsx|ts|js)$/, 'home page'],
		[/^(src\/)?pages\/index\.(tsx|jsx|ts|js|vue)$/, 'home page'],
		[/^src\/App\.(tsx|jsx|vue|svelte)$/, 'root component'],
		[/^manage\.py$/, 'Django management'],
		[/^(app|main)\.py$/, 'main'],
		[/^(app|src\/[^/]+)\/main\.py$/, 'main'],
		[/^[^/]+\/wsgi\.py$/, 'web server'],
		[/^main\.go$/, 'main'],
		[/^cmd\/[^/]+\/main\.go$/, 'command'],
		[/^src\/lib\.rs$/, 'library'],
		[/^(src\/)?([^/]+\/)?Program\.cs$/, 'main'],
		[/^lib\/main\.dart$/, 'main'],
		[/^config\/routes\.rb$/, 'routes'],
		[/^routes\/web\.php$/, 'routes'],
		[/^src\/main\/java\/.+Application\.java$/, 'main'],
	];
	for (const [pattern, kind] of ENTRY_FILES) {
		for (const p of paths.filter(x => pattern.test(x)).sort().slice(0, 4)) {
			addEntry(p, kind);
		}
	}

	// Docker, CI, README
	const docker = paths.some(p => /(^|\/)(Dockerfile|Containerfile)(\.[^/]+)?$|(^|\/)(docker-)?compose(\.[^/]+)?\.ya?ml$/.test(p) && depth(p) <= 2);
	const ci = CI.filter(c => paths.some(p => c.files.test(p))).map(c => c.name);
	const readme = rootFiles.filter(p => /^readme(\.(md|markdown|rst|txt|adoc))?$/i.test(p)).sort((a, b) => a.length - b.length || (a < b ? -1 : 1))[0];

	const info = {
		languages,
		frameworks: visibleFrameworks.map(({ id, name, evidence }) => ({ id, name, evidence })),
		packageManagers,
		testFramework,
		buildTools,
		entryPoints: entryPoints.slice(0, 10),
		docker,
		ci,
		readme,
		codeFiles,
	};
	return { ...info, summary: summarize(info, visibleFrameworks) };
}

function isYarnBerry(input: IDetectInput, paths: ReadonlySet<string>): boolean {
	if (paths.has('.yarnrc.yml')) {
		return true;
	}
	return /^__metadata:/m.test(input.readText('yarn.lock')?.slice(0, 2000) ?? '');
}

function article(word: string): string {
	return /^[aeiou]/i.test(word) && !/^(uni|use|eu)/i.test(word) ? 'An' : 'A';
}

function plainTool(name: string): string {
	return name.replace(/\s*\(.*\)$/, '');
}

function summarize(info: Omit<IProjectInfo, 'summary'>, frameworks: readonly { name: string; kind?: string }[]): string {
	if (!info.codeFiles) {
		return 'A folder with no recognized code.';
	}
	const language = info.languages[0]?.name;
	const main = frameworks.find(f => f.kind);
	const subject = main ? `${main.name} ${main.kind}` : `${language} project`;
	const using = [info.packageManagers[0], info.testFramework && plainTool(info.testFramework)].filter((x): x is string => !!x);
	const inLanguage = main && language ? ` in ${language}` : '';
	const usingText = using.length ? `, using ${using.join(' and ')}` : '';
	return `${article(subject)} ${subject}${inLanguage}${usingText}.`;
}

// ---- suggested tasks ----------------------------------------------------------------------------

const MAX_TASKS = 8;
const NPM_DEFAULT_TEST = /no test specified/;

/** Quotes a path for a shell command when it has spaces or shell characters. */
function quotePath(path: string): string {
	return /^[\w./@:+=-]+$/.test(path) ? path : `"${path.replace(/(["\\$`])/g, '\\$1')}"`;
}

interface IInstallCommand {
	readonly command: string;
	readonly noScripts?: string;
	readonly detail?: string;
}

function installCommand(manager: string, lockfiles: readonly string[] | undefined): IInstallCommand | undefined {
	const has = (name: string) => lockfiles?.includes(name) ?? false;
	switch (manager) {
		case 'npm': return has('package-lock.json') || has('npm-shrinkwrap.json')
			? { command: 'npm ci', noScripts: 'npm ci --ignore-scripts' }
			: { command: 'npm install', noScripts: 'npm install --ignore-scripts' };
		case 'pnpm': return { command: 'pnpm install --frozen-lockfile', noScripts: 'pnpm install --frozen-lockfile --ignore-scripts' };
		case 'yarn': return { command: 'yarn install --frozen-lockfile', noScripts: 'yarn install --frozen-lockfile --ignore-scripts' };
		case 'yarn berry': return { command: 'yarn install --immutable', noScripts: 'YARN_ENABLE_SCRIPTS=0 yarn install --immutable' };
		case 'bun': return { command: has('bun.lock') || has('bun.lockb') ? 'bun install --frozen-lockfile' : 'bun install', noScripts: `${has('bun.lock') || has('bun.lockb') ? 'bun install --frozen-lockfile' : 'bun install'} --ignore-scripts` };
		case 'pip': return {
			command: 'pip install -r requirements.txt',
			noScripts: 'pip install --only-binary=:all: -r requirements.txt',
			detail: 'Create a virtual environment first (python -m venv .venv, then activate it) so the packages stay inside this project.',
		};
		case 'poetry': return { command: 'poetry install' };
		case 'uv': return { command: 'uv sync' };
		case 'pipenv': return { command: has('Pipfile.lock') ? 'pipenv sync' : 'pipenv install' };
		case 'cargo': return { command: 'cargo build', detail: 'This also runs any build.rs scripts in the project and its dependencies.' };
		case 'go': return { command: 'go mod download' };
		case 'bundler': return { command: 'bundle install' };
		case 'composer': return { command: 'composer install', noScripts: 'composer install --no-scripts' };
		case 'dotnet': return { command: 'dotnet restore' };
		case 'flutter pub': return { command: 'flutter pub get' };
		case 'dart pub': return { command: 'dart pub get' };
		default: return undefined;
	}
}

/** `npm run <script>` in the right package manager. */
function runScript(manager: string, script: string): string {
	switch (manager) {
		case 'pnpm': return script === 'test' || script === 'start' ? `pnpm ${script}` : `pnpm run ${script}`;
		case 'yarn':
		case 'yarn berry': return `yarn ${script}`;
		case 'bun': return `bun run ${script}`;
		default: return script === 'test' || script === 'start' ? `npm ${script}` : `npm run ${script}`;
	}
}

function hasFramework(info: IProjectInfo, id: string): boolean {
	return info.frameworks.some(f => f.id === id);
}

function entry(info: IProjectInfo, pattern: RegExp): string | undefined {
	return info.entryPoints.find(e => pattern.test(e.path))?.path;
}

function testCommand(info: IProjectInfo, manager: string | undefined, scripts: Readonly<Record<string, string>>): string | undefined {
	const ecosystem = manager ? ECOSYSTEM[manager] : undefined;
	if (ecosystem === 'js' && scripts.test && !NPM_DEFAULT_TEST.test(scripts.test)) {
		return runScript(manager!, 'test');
	}
	const framework = info.testFramework ?? '';
	if (framework === 'pytest') {
		return manager === 'poetry' ? 'poetry run pytest' : manager === 'uv' ? 'uv run pytest' : 'pytest';
	}
	if (hasFramework(info, 'django')) {
		return 'python manage.py test';
	}
	if (framework.startsWith('Go ') || manager === 'go') {
		return 'go test ./...';
	}
	if (framework.startsWith('Rust') || manager === 'cargo') {
		return 'cargo test';
	}
	if (hasFramework(info, 'flutter')) {
		return 'flutter test';
	}
	if (manager === 'dotnet') {
		return 'dotnet test';
	}
	if (hasFramework(info, 'rails')) {
		return 'bin/rails test';
	}
	if (hasFramework(info, 'laravel')) {
		return 'php artisan test';
	}
	if (info.buildTools.includes('Maven')) {
		return 'mvn test';
	}
	if (info.buildTools.includes('Gradle')) {
		return 'gradle test';
	}
	return undefined;
}

function pythonModule(path: string): string {
	return path.replace(/\.py$/, '').replace(/\//g, '.');
}

function devCommand(info: IProjectInfo, manager: string | undefined, scripts: Readonly<Record<string, string>>): { command: string; detail: string } | undefined {
	if (manager && ECOSYSTEM[manager] === 'js') {
		if (scripts.dev) {
			return { command: runScript(manager, 'dev'), detail: 'Starts the development server from the "dev" script in package.json.' };
		}
		if (scripts.start) {
			return { command: runScript(manager, 'start'), detail: 'Runs the "start" script in package.json.' };
		}
	}
	const python = manager === 'poetry' ? 'poetry run ' : manager === 'uv' ? 'uv run ' : '';
	if (hasFramework(info, 'django')) {
		const manage = entry(info, /(^|\/)manage\.py$/) ?? 'manage.py';
		return { command: `${python}python ${quotePath(manage)} runserver`, detail: 'Starts the Django development server.' };
	}
	if (hasFramework(info, 'fastapi')) {
		const main = entry(info, /\.py$/);
		if (main) {
			return { command: `${python}uvicorn ${quotePath(`${pythonModule(main)}:app`)} --reload`, detail: `Starts the FastAPI app from ${main} with automatic reload. Change "app" if the app object has another name.` };
		}
	}
	if (hasFramework(info, 'flask')) {
		return { command: `${python}flask run`, detail: 'Starts the Flask development server.' };
	}
	if (hasFramework(info, 'streamlit')) {
		const main = entry(info, /\.py$/);
		if (main) {
			return { command: `${python}streamlit run ${quotePath(main)}`, detail: 'Opens the Streamlit app in the browser.' };
		}
	}
	if (hasFramework(info, 'flutter')) {
		return { command: 'flutter run', detail: 'Builds the app and runs it on a connected device or emulator.' };
	}
	if (hasFramework(info, 'rails')) {
		return { command: 'bin/rails server', detail: 'Starts the Rails development server.' };
	}
	if (hasFramework(info, 'laravel')) {
		return { command: 'php artisan serve', detail: 'Starts the Laravel development server.' };
	}
	if (manager === 'cargo' && info.entryPoints.some(e => e.path === 'src/main.rs')) {
		return { command: 'cargo run', detail: 'Builds and runs the program.' };
	}
	if (manager === 'go') {
		if (info.entryPoints.some(e => e.path === 'main.go')) {
			return { command: 'go run .', detail: 'Builds and runs the program.' };
		}
		const command = entry(info, /^cmd\/[^/]+\/main\.go$/);
		if (command) {
			return { command: `go run ${quotePath(`./${command.slice(0, -'/main.go'.length)}`)}`, detail: 'Builds and runs the main command.' };
		}
	}
	if (manager === 'dotnet' && entry(info, /Program\.cs$/)) {
		return { command: 'dotnet run', detail: 'Builds and runs the program.' };
	}
	return undefined;
}

function buildCommand(info: IProjectInfo, manager: string | undefined, scripts: Readonly<Record<string, string>>): string | undefined {
	if (manager && ECOSYSTEM[manager] === 'js' && scripts.build) {
		return runScript(manager, 'build');
	}
	if (manager === 'cargo') {
		return 'cargo build --release';
	}
	if (manager === 'go') {
		return 'go build ./...';
	}
	if (manager === 'dotnet') {
		return 'dotnet build';
	}
	if (info.buildTools.includes('Maven')) {
		return 'mvn package';
	}
	if (info.buildTools.includes('Gradle')) {
		return 'gradle build';
	}
	if (info.buildTools.includes('CMake')) {
		return 'cmake -S . -B build && cmake --build build';
	}
	if (info.buildTools.includes('Make')) {
		return 'make';
	}
	return undefined;
}

function severityRank(severity: ProjectSeverity): number {
	return SEVERITY_ORDER.indexOf(severity);
}

/** Next steps for the project, most useful first, at most 8. */
export function suggestTasks(info: IProjectInfo, findings: readonly IProjectFinding[], opts: ISuggestTasksOptions): ISuggestedTask[] {
	const tasks: ISuggestedTask[] = [];
	const scripts = opts.scripts ?? {};
	const manager = info.packageManagers[0];

	const serious = findings.filter(f => !f.ignored && severityRank(f.severity) <= severityRank('medium'))
		.sort((a, b) => severityRank(a.severity) - severityRank(b.severity));
	if (serious.length) {
		const top = serious.slice(0, 10);
		tasks.push({
			id: 'fixFindings', kind: 'fixFindings', label: 'Fix Top Findings', command: '/fix', requiresTrust: false,
			detail: top.length === 1 ? 'Ask LocalCode to fix the most serious finding.' : `Ask LocalCode to fix the ${top.length} most serious findings, starting with the riskiest.`,
			relatedFindings: top.map(f => f.id),
		});
	}

	const install = manager ? installCommand(manager, opts.lockfiles) : undefined;
	if (install) {
		const scriptsNote = opts.hasLifecycleScripts && install.noScripts ? ' Install scripts were found in this project; Install Without Scripts skips them.' : '';
		tasks.push({
			id: 'install', kind: 'install', label: 'Install Dependencies', command: install.command, requiresTrust: true,
			noScriptsCommand: opts.hasLifecycleScripts ? install.noScripts : undefined,
			detail: `Downloads the packages this project needs with ${manager}.${install.detail ? ` ${install.detail}` : ''}${scriptsNote}`,
		});
	}

	tasks.push({ id: 'tour', kind: 'tour', label: 'Take a Project Tour', command: '/tour', requiresTrust: false, detail: 'LocalCode explains how the project is organized, where it starts and where to begin.' });

	const dev = devCommand(info, manager, scripts);
	if (dev) {
		tasks.push({ id: 'dev', kind: 'dev', label: 'Start the App', command: dev.command, requiresTrust: true, detail: dev.detail });
	}
	const test = testCommand(info, manager, scripts);
	if (test) {
		tasks.push({ id: 'test', kind: 'test', label: 'Run Tests', command: test, requiresTrust: true, detail: info.testFramework ? `Runs the ${plainTool(info.testFramework)} tests.` : 'Runs the project\'s tests.' });
	}
	const build = buildCommand(info, manager, scripts);
	if (build) {
		tasks.push({ id: 'build', kind: 'build', label: 'Build', command: build, requiresTrust: true, detail: 'Builds the project.' });
	}
	if (!opts.codebaseIndexReady && info.codeFiles > 0) {
		tasks.push({ id: 'codebaseSearch', kind: 'codebaseSearch', label: 'Set Up Codebase Search', requiresTrust: false, detail: 'Builds a local search index so chat can find code by what it does.' });
	}
	if (info.codeFiles > 0) {
		tasks.push({ id: 'writeTests', kind: 'writeTests', label: 'Write Tests', command: '/tests', requiresTrust: false, detail: info.testFramework ? `Ask LocalCode to write ${plainTool(info.testFramework)} tests for the current file.` : 'Ask LocalCode to write tests for the current file.' });
		tasks.push({ id: 'review', kind: 'review', label: 'Review Changes', command: '/review', requiresTrust: true, detail: 'Ask LocalCode to review your uncommitted changes. This uses git, so the folder must be trusted.' });
	}

	// Before trusting, tasks that can run now come first.
	const kept = tasks.slice(0, MAX_TASKS);
	return opts.trusted ? kept : [...kept.filter(t => !t.requiresTrust), ...kept.filter(t => t.requiresTrust)];
}
