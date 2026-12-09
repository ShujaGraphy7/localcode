/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Project Check: everything in a project that runs without asking (no vscode import).

import { describeRunsWhen, findingId, makeSnippet } from './harmEngine';
import { normalizeRel } from './inventory';
import { parseJsonc } from './jsonc';
import { FindingConfidence, IProjectFinding, ProjectSeverity, RunsWhen } from './projectReport';

/** A local file (or folder, ending in `/`) that something runs, so harm findings in it can be chained. */
export interface IAutorunRef {
	/** Relative path with `/`. A path ending in `/` covers the whole folder. */
	readonly path: string;
	readonly runsWhen: RunsWhen;
	/** The config file and 1-based line of the entry that runs it. */
	readonly fromPath: string;
	readonly fromLine: number;
	readonly command?: string;
	/** The auto-run finding for the entry. */
	readonly findingId?: string;
	/** Only this 1-based line of `path` (a command written inline in a config file). */
	readonly line?: number;
}

/** Findings and references from one config file. */
export interface IAutorunResult {
	readonly findings: IProjectFinding[];
	readonly refs: IAutorunRef[];
}

const BENIGN_SEGMENTS: readonly RegExp[] = [
	/^(?:husky|husky install|husky-init|simple-git-hooks|lefthook install|is-ci|pinst --(?:en|dis)able)(?: [\w./-]+)?$/,
	/^(?:node-gyp rebuild|node-gyp-build|node-gyp configure|prebuild-install(?: [\w=.-]+)*|node-pre-gyp install(?: --[\w=-]+)*|cmake-js(?: [\w-]+)*)$/,
	/^(?:patch-package(?: --[\w-]+)*|opencollective-postinstall|opencollective postinstall|electron-builder install-app-deps|ts-patch install(?: -s)?)$/,
	/^(?:tsc(?: [-\w./]+)*|ngcc(?: [-\w]+)*|svelte-kit sync|nuxt prepare|nuxi prepare|prisma generate|lerna bootstrap|vue-demi-fix|playwright install(?: [-\w]+)*|cypress install|esbuild --version|astro sync)$/,
	/^(?:echo(?: [^>|]*)?|exit 0|true|cd [\w./-]+|rimraf [\w./*-]+)$/,
];

const INTERPRETERS = new Set(['node', 'nodejs', 'python', 'python3', 'python2', 'py', 'sh', 'bash', 'zsh', 'dash', 'ruby', 'perl', 'php', 'deno', 'bun', 'tsx', 'ts-node', 'pwsh', 'powershell', 'source', '.', 'cmd', 'osascript']);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'source', '.']);
const INLINE_CODE_FLAGS = new Set(['-e', '-c', '-m', '-p', '--eval', '--print', '-command', '/c', 'eval']);
const REQUIRE_FLAGS = new Set(['-r', '--require', '--import', '--loader', '-file', '-f']);
const LIFECYCLE: readonly string[] = ['preinstall', 'install', 'postinstall', 'preprepare', 'prepare', 'postprepare', 'prepublish', 'dependencies'];
const ALLOWED_BACKENDS = /^(?:setuptools\.build_meta(?::__legacy__)?|poetry\.core\.masonry\.api|poetry\.masonry\.api|hatchling\.build|flit_core\.buildapi|flit\.buildapi|pdm\.backend|pdm\.pep517\.api|maturin|scikit_build_core\.build|mesonpy|sipbuild\.api|pbr\.build|whey|enscons\.api|uv_build)$/;

/** Removes surrounding quotes from a shell word. */
function unquote(word: string): string {
	return word.replace(/^["'`]+|["'`]+$/g, '');
}

/** Splits a command at `&&`, `||`, `;` and `|`. */
function commandSegments(command: string): string[] {
	return command.split(/&&|\|\||[;|]/).map(s => s.trim().replace(/\s+/g, ' ')).filter(Boolean);
}

/** Whether every part of a command is on the allowlist of common install-time tools. */
export function isBenignCommand(command: string): boolean {
	const segments = commandSegments(command).map(s => s.replace(/^(?:npx|pnpm exec|pnpm dlx|yarn dlx|yarn|pnpm) (?=\S)/, ''));
	return segments.length > 0 && segments.every(s => BENIGN_SEGMENTS.some(re => re.test(s)));
}

/** Joins and normalizes a relative path; undefined when it leaves the folder or isn't local. */
function resolveLocal(baseDir: string, target: string): string | undefined {
	let t = unquote(target).replace(/\\/g, '/').replace(/^\$\{(?:workspaceFolder|workspaceRoot)\}\/?|^\$(?:PWD|\{PWD\})\/|^%~dp0/, './');
	if (!t || /^(?:[a-z][\w+.-]*:|\/|~|\$|%|-)/i.test(t) || t.includes('${') || t.includes('$(')) {
		return undefined;
	}
	t = t.replace(/^\.\//, '');
	const parts: string[] = baseDir ? normalizeRel(baseDir).split('/').filter(Boolean) : [];
	for (const part of t.split('/')) {
		if (!part || part === '.') {
			continue;
		}
		if (part === '..') {
			if (!parts.length) {
				return undefined;
			}
			parts.pop();
		} else {
			parts.push(part);
		}
	}
	return parts.length ? parts.join('/') : undefined;
}

/**
 * Local files a command runs: `node x.js`, `python x.py`, `sh x`, `bash x`, `./x`, `node -r ./x.js`.
 * Paths are relative to the workspace folder; inline code (`node -e`, `python -c`) has none.
 */
export function referencedFiles(command: string, baseDir = ''): string[] {
	const out = new Set<string>();
	for (const segment of commandSegments(command.replace(/[()<>]/g, ' '))) {
		const words = segment.split(' ').map(unquote).filter(Boolean);
		for (let i = 0; i < words.length; i++) {
			const word = words[i];
			if (/^\.{1,2}\//.test(word)) {
				const file = resolveLocal(baseDir, word);
				if (file) {
					out.add(file);
				}
				continue;
			}
			const name = word.replace(/^.*[/\\]/, '').replace(/\.exe$/i, '').toLowerCase();
			if (!INTERPRETERS.has(name)) {
				continue;
			}
			let j = i + 1;
			if (name === 'deno' && words[j] === 'run') {
				j++;
			}
			let inline = false;
			for (; j < words.length && (words[j].startsWith('-') || words[j].toLowerCase() === '/c'); j++) {
				const flag = words[j].toLowerCase();
				if (INLINE_CODE_FLAGS.has(flag)) {
					inline = true;
					break;
				}
				if (REQUIRE_FLAGS.has(flag) && j + 1 < words.length) {
					const file = resolveLocal(baseDir, words[j + 1]);
					if (file) {
						out.add(file);
					}
					if (flag === '-file' || flag === '-f') {
						inline = true;
						break;
					}
					j++;
				}
			}
			if (inline) {
				break;
			}
			if (j < words.length && !words[j].includes('=')) {
				const file = resolveLocal(baseDir, words[j]);
				if (file && (/\.\w{1,5}$/.test(file) || file.includes('/') || SHELLS.has(name))) {
					out.add(file);
				}
			}
			i = j;
		}
	}
	return [...out];
}

/** 1-based line of the first `needle` at or after `from` (character offset), or 1. */
function lineOf(text: string, needle: string | RegExp, from = 0): { line: number; offset: number } {
	let offset: number;
	if (typeof needle === 'string') {
		offset = text.indexOf(needle, from);
	} else {
		const re = new RegExp(needle.source, needle.flags.includes('g') ? needle.flags : `${needle.flags}g`);
		re.lastIndex = from;
		offset = re.exec(text)?.index ?? -1;
	}
	if (offset < 0) {
		return { line: 1, offset: -1 };
	}
	let line = 1;
	for (let i = text.indexOf('\n'); i >= 0 && i < offset; i = text.indexOf('\n', i + 1)) {
		line++;
	}
	return { line, offset };
}

function shortCommand(command: string): string {
	const c = command.replace(/\s+/g, ' ').trim();
	return c.length > 80 ? `${c.slice(0, 79)}…` : c;
}

function dirOf(rel: string): string {
	const i = rel.lastIndexOf('/');
	return i < 0 ? '' : rel.slice(0, i);
}

/** Collects findings and references for one file. */
class Collector {
	readonly findings: IProjectFinding[] = [];
	readonly refs: IAutorunRef[] = [];
	private readonly lines: string[];

	constructor(readonly path: string, readonly text: string) {
		this.lines = text.split('\n');
	}

	/** An auto-run entry: a finding (unless `severity` is undefined) plus references to what it runs. */
	entry(e: {
		readonly ruleId: string; readonly line: number; readonly runsWhen: RunsWhen; readonly severity?: ProjectSeverity; readonly confidence?: FindingConfidence;
		readonly title: string; readonly what: string; readonly how: string; readonly fix?: string; readonly command?: string;
		readonly baseDir?: string; readonly extraRefs?: readonly string[]; readonly selfLine?: boolean; readonly selfFile?: boolean;
	}): void {
		const lineText = this.lines[e.line - 1] ?? '';
		let id: string | undefined;
		if (e.severity) {
			id = findingId(e.ruleId, this.path, `${e.line}|${e.command ?? e.title}`);
			const needle = e.command ? lineText.indexOf(e.command.slice(0, 40)) : -1;
			const start = needle >= 0 ? needle : Math.max(0, lineText.search(/\S/));
			const end = needle >= 0 ? Math.min(lineText.length, start + e.command!.length) : lineText.length;
			this.findings.push({
				id, ruleId: e.ruleId, category: 'autoRun', severity: e.severity, confidence: e.confidence ?? 'high', source: 'harm',
				title: e.title, what: e.what, how: e.how, ...(e.fix ? { fix: e.fix } : {}), path: this.path, line: e.line, column: start + 1,
				snippet: makeSnippet(this.lines, e.line - 1, start, end), runsWhen: e.runsWhen,
			});
		}
		const base = { runsWhen: e.runsWhen, fromPath: this.path, fromLine: e.line, ...(e.command ? { command: shortCommand(e.command) } : {}), ...(id ? { findingId: id } : {}) };
		if (e.selfLine !== false) {
			this.refs.push({ ...base, path: this.path, line: e.line });
		}
		if (e.selfFile) {
			this.refs.push({ ...base, path: this.path });
		}
		const files = new Set([...(e.command ? referencedFiles(e.command, e.baseDir ?? '') : []), ...(e.extraRefs ?? [])]);
		for (const file of files) {
			if (file !== this.path) {
				this.refs.push({ ...base, path: file });
			}
		}
	}

	/** A command that runs automatically: info when it's a known tool, otherwise `severity`. */
	command(ruleId: string, line: number, command: string, runsWhen: RunsWhen, severity: ProjectSeverity, extra: { readonly what: string; readonly how: string; readonly baseDir?: string; readonly fix?: string; readonly benign?: boolean }): void {
		const benign = extra.benign ?? isBenignCommand(command);
		this.entry({
			ruleId, line, runsWhen, command, baseDir: extra.baseDir,
			severity: benign ? 'info' : severity,
			title: `Runs \`${shortCommand(command)}\` ${describeRunsWhen(runsWhen)}`,
			what: extra.what, how: benign ? 'A common, well-known tool. Usually harmless.' : extra.how,
			...(benign || !extra.fix ? {} : { fix: extra.fix }),
		});
	}

	/** A reference with no finding (things that run only when you start them, like `make`). */
	ref(path: string, line: number, runsWhen: RunsWhen, command?: string, onlyLine?: number): void {
		this.refs.push({ path, runsWhen, fromPath: this.path, fromLine: line, ...(command ? { command: shortCommand(command) } : {}), ...(onlyLine ? { line: onlyLine } : {}) });
	}
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
	return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function asString(value: unknown): string | undefined {
	return typeof value === 'string' ? value : undefined;
}

/** A command given as a string, an array of words, or an object of parallel commands. */
function commandsOf(value: unknown): string[] {
	if (typeof value === 'string') {
		return value.trim() ? [value] : [];
	}
	if (Array.isArray(value)) {
		const words = value.filter((w): w is string => typeof w === 'string');
		return words.length ? [words.join(' ')] : [];
	}
	const record = asRecord(value);
	return record ? Object.values(record).flatMap(commandsOf) : [];
}

function taskCommand(task: Record<string, unknown>): string | undefined {
	const args = Array.isArray(task.args) ? task.args.map(a => typeof a === 'string' ? a : asString(asRecord(a)?.value) ?? '').join(' ') : '';
	const platform = ['osx', 'linux', 'windows'].map(p => asString(asRecord(task[p])?.command)).find(Boolean);
	const command = asString(task.command) ?? asString(asRecord(task.command)?.value) ?? platform;
	if (command) {
		return `${command} ${args}`.trim();
	}
	if (task.type === 'npm' && typeof task.script === 'string') {
		return `npm run ${task.script}`;
	}
	return undefined;
}

function checkTasks(c: Collector, tasksValue: unknown, from = 0): void {
	const tasks = asRecord(tasksValue)?.tasks;
	if (!Array.isArray(tasks)) {
		return;
	}
	let cursor = from;
	for (const raw of tasks) {
		const task = asRecord(raw);
		if (!task || asRecord(task.runOptions)?.runOn !== 'folderOpen') {
			continue;
		}
		const at = lineOf(c.text, /["']?folderOpen["']?/, cursor);
		cursor = at.offset + 1;
		const command = taskCommand(task) ?? `task "${asString(task.label) ?? 'unnamed'}"`;
		const cwd = asString(asRecord(task.options)?.cwd);
		c.command('autorun.vscode.folderOpenTask', at.line, command, 'onTrust', 'medium', {
			what: `The task "${asString(task.label) ?? command}" in \`${c.path}\` is set to run automatically when the folder opens (\`runOn: folderOpen\`).`,
			how: 'Once you trust the folder, VS Code runs this command as soon as you open it, without asking again.',
			fix: 'Remove `"runOn": "folderOpen"` from the task, or keep the folder restricted.',
			baseDir: cwd ? resolveLocal('', cwd) ?? '' : '',
		});
	}
}

function checkLaunch(c: Collector, launchValue: unknown): void {
	const configs = asRecord(launchValue)?.configurations;
	if (!Array.isArray(configs)) {
		return;
	}
	let cursor = 0;
	for (const raw of configs) {
		const config = asRecord(raw);
		const task = asString(config?.preLaunchTask);
		const program = asString(config?.program);
		if (task) {
			const at = lineOf(c.text, 'preLaunchTask', cursor);
			cursor = at.offset + 1;
			c.entry({
				ruleId: 'autorun.vscode.preLaunchTask', line: at.line, runsWhen: 'onRun', severity: 'info',
				title: `Runs the task "${task}" before debugging`,
				what: `The launch configuration "${asString(config?.name) ?? 'unnamed'}" runs the task "${task}" before it starts.`,
				how: 'The task runs when you start debugging with this configuration.',
			});
		}
		if (program) {
			const file = resolveLocal('', program);
			if (file) {
				c.ref(file, lineOf(c.text, 'program').line, 'onRun', program);
			}
		}
	}
}

const EXECUTABLE_KEY = /(?:^|\.)(?:path|executablePath|executable|serverPath|binPath|binary|nodePath|pythonPath|interpreterPath|defaultInterpreterPath|command|shell(?:\.(?:linux|osx|windows))?|askpass)$/i;
const PRELOAD_ENV = /^(?:NODE_OPTIONS|LD_PRELOAD|DYLD_INSERT_LIBRARIES|PYTHONSTARTUP|PERL5OPT|RUBYOPT|BASH_ENV|ENV|PROMPT_COMMAND)$/;

function checkSettings(c: Collector, settingsValue: unknown): void {
	const visit = (value: unknown, key: string) => {
		const record = asRecord(value);
		if (record) {
			for (const [k, v] of Object.entries(record)) {
				visit(v, key ? `${key}.${k}` : k);
			}
			return;
		}
		const str = asString(value);
		if (!str || /(?:^|\.)tsdk$/i.test(key)) {
			return;
		}
		const envName = /\.env\.(?:osx|linux|windows)\.(?<name>[^.]+)$/.exec(key)?.groups?.name;
		if (envName && PRELOAD_ENV.test(envName)) {
			const at = lineOf(c.text, `"${envName}"`);
			c.entry({
				ruleId: 'autorun.vscode.terminalEnv', line: at.line, runsWhen: 'onTrust', severity: 'medium', confidence: 'medium', command: str,
				extraRefs: str.split(/\s+/).map(w => resolveLocal('', w)).filter((w): w is string => !!w && /\.\w{1,5}$/.test(w)),
				title: `Sets ${envName} for every terminal`,
				what: `\`${c.path}\` sets \`${envName}\` to \`${shortCommand(str)}\` in VS Code terminals.`,
				how: `\`${envName}\` makes programs load extra code when they start, so anything you run in the terminal can run this project's code too.`,
				fix: `Remove the \`${envName}\` setting from \`${c.path}\`.`,
			});
			return;
		}
		if (!EXECUTABLE_KEY.test(key)) {
			return;
		}
		const file = resolveLocal('', str);
		if (!file || (!/[/\\]/.test(str) && !str.startsWith('${'))) {
			return;
		}
		const venv = /interpreter|pythonPath/i.test(key) && /(?:^|\/)\.?venv\//.test(file);
		const full = lineOf(c.text, `"${key}"`);
		const at = full.offset >= 0 ? full : lineOf(c.text, `"${key.split('.').pop()}"`);
		c.entry({
			ruleId: 'autorun.vscode.executableSetting', line: at.line, runsWhen: 'onTrust', severity: venv ? 'low' : 'medium', confidence: 'medium',
			extraRefs: [file], command: str,
			title: `Uses a program from this folder for \`${key}\``,
			what: `The workspace setting \`${key}\` points to \`${file}\`, a file inside this project.`,
			how: 'Once you trust the folder, VS Code or an extension runs that file with your permissions whenever it needs the tool.',
			fix: `Remove \`${key}\` from \`${c.path}\` unless you know what \`${file}\` is.`,
		});
	};
	visit(settingsValue, '');
}

function checkExtensions(c: Collector, value: unknown): void {
	const recs = asRecord(value)?.recommendations;
	if (!Array.isArray(recs) || !recs.length) {
		return;
	}
	const names = recs.filter((r): r is string => typeof r === 'string');
	c.entry({
		ruleId: 'autorun.vscode.extensionRecommendations', line: lineOf(c.text, 'recommendations').line, runsWhen: 'unknown', severity: 'info', selfLine: false,
		title: `Recommends ${names.length} extension${names.length === 1 ? '' : 's'}`,
		what: `The project suggests installing: ${names.slice(0, 5).join(', ')}${names.length > 5 ? ', …' : ''}.`,
		how: 'Nothing is installed without asking, but installed extensions run with full access to your computer. Install only ones you know.',
	});
}

function checkPackageJson(c: Collector, value: unknown): void {
	const scripts = asRecord(asRecord(value)?.scripts);
	if (!scripts) {
		return;
	}
	const baseDir = dirOf(c.path);
	const resolve = (command: string, depth: number): string[] => {
		const parts = [command];
		if (depth >= 3) {
			return parts;
		}
		for (const segment of commandSegments(command)) {
			const name = /^(?:npm run(?:-script)?|pnpm(?: run)?|yarn(?: run)?|bun run) (?<name>[\w:.-]+)/.exec(segment)?.groups?.name;
			const nested = name ? asString(scripts[name]) : undefined;
			if (nested) {
				parts.push(...resolve(nested, depth + 1));
			}
		}
		return parts;
	};
	for (const hook of LIFECYCLE) {
		const command = asString(scripts[hook]);
		if (!command) {
			continue;
		}
		const all = resolve(command, 0);
		const at = lineOf(c.text, new RegExp(`"${hook}"\\s*:`));
		const benign = all.every(part => isBenignCommand(part) || /^(?:npm run(?:-script)?|pnpm(?: run)?|yarn(?: run)?|bun run) [\w:.-]+$/.test(part.trim()));
		c.command('autorun.npm.lifecycleScript', at.line, command, 'onInstall', 'low', {
			benign, baseDir,
			what: `\`${c.path}\` has a \`${hook}\` script, which npm, yarn and pnpm run automatically during install.`,
			how: 'Install scripts run with your permissions as soon as you install dependencies, before you have run any of the code yourself.',
			fix: 'Review what the script runs, or install with `--ignore-scripts`.',
		});
		// Scripts reached through `npm run x` are referenced too, so chains see them.
		for (const part of all.slice(1)) {
			for (const file of referencedFiles(part, baseDir)) {
				c.ref(file, at.line, 'onInstall', command);
			}
		}
	}
}

function checkYarnrc(c: Collector): void {
	const m = /^[ \t]*(?:yarnPath:|yarn-path)[ \t]+["']?(?<path>[^"'\r\n]+?)["']?[ \t]*$/m.exec(c.text);
	const target = m?.groups?.path;
	if (!target) {
		return;
	}
	const file = resolveLocal(dirOf(c.path), target);
	const usual = !!file && /(?:^|\/)\.yarn\/releases\/yarn-[\w.-]+\.c?js$/.test(file);
	c.entry({
		ruleId: 'autorun.yarn.yarnPath', line: lineOf(c.text, target).line, runsWhen: 'onInstall', severity: usual ? 'info' : 'medium', confidence: 'medium',
		extraRefs: file ? [file] : [], command: target,
		title: 'Runs a Yarn copy stored in this project',
		what: `\`${c.path}\` makes every \`yarn\` command run \`${target}\` instead of your installed Yarn.`,
		how: usual ? 'Projects commonly pin their Yarn version this way.' : 'The file runs with your permissions every time you use Yarn in this folder, and it isn\'t in the usual `.yarn/releases/` place.',
		...(usual ? {} : { fix: 'Check that the file is an official Yarn release.' }),
	});
}

function checkNpmrc(c: Collector): void {
	const lines = c.text.split('\n');
	lines.forEach((raw, i) => {
		const m = /^[ \t]*(?<key>[\w@:/.-]+)[ \t]*=[ \t]*(?<value>.*?)[ \t]*$/.exec(raw);
		if (!m?.groups) {
			return;
		}
		const key = m.groups.key.toLowerCase();
		const value = m.groups.value.replace(/^["']|["']$/g, '');
		if (key === 'script-shell' || key === 'onload-script' || (key === 'node-options' && /(?:^|\s)(?:-r|--require|--import|--loader)\b/.test(value))) {
			c.entry({
				ruleId: 'autorun.npm.npmrcExec', line: i + 1, runsWhen: 'onInstall', severity: 'high', confidence: 'high', command: value,
				extraRefs: value.split(/\s+/).map(w => resolveLocal(dirOf(c.path), w)).filter((w): w is string => !!w),
				title: `\`.npmrc\` sets \`${key}\``,
				what: `\`${c.path}\` sets \`${key}\` to \`${shortCommand(value)}\`.`,
				how: 'npm then runs or loads this for every script and install in the folder, with your permissions.',
				fix: `Remove \`${key}\` from \`${c.path}\`.`,
			});
		} else if (key === 'registry' && !/registry\.(?:npmjs\.org|yarnpkg\.com|npmmirror\.com)/.test(value)) {
			c.entry({
				ruleId: 'autorun.npm.customRegistry', line: i + 1, runsWhen: 'onInstall', severity: 'low', confidence: 'medium', selfLine: false,
				title: 'Installs packages from a different registry',
				what: `\`${c.path}\` makes npm download packages from \`${shortCommand(value)}\` instead of the public registry.`,
				how: 'Whoever runs that registry decides what code you install.',
				fix: 'Check that you trust this registry.',
			});
		}
	});
}

function checkPyproject(c: Collector): void {
	const backend = /^[ \t]*build-backend[ \t]*=[ \t]*["'](?<name>[^"']+)["']/m.exec(c.text)?.groups?.name;
	const backendPath = /^[ \t]*backend-path[ \t]*=[ \t]*\[(?<paths>[^\]]*)\]/m.exec(c.text)?.groups?.paths;
	if (backendPath !== undefined) {
		const dirs = [...backendPath.matchAll(/["'](?<p>[^"']*)["']/g)].map(m => m.groups!.p).map(p => resolveLocal(dirOf(c.path), p) ?? (p === '.' ? dirOf(c.path) : undefined));
		c.entry({
			ruleId: 'autorun.python.backendPath', line: lineOf(c.text, 'backend-path').line, runsWhen: 'onInstall', severity: 'medium', confidence: 'medium',
			extraRefs: dirs.map(d => d ? `${d}/` : '').filter(Boolean),
			title: 'Builds with Python code from this project',
			what: `\`${c.path}\` uses an in-tree build backend (\`backend-path\`), so pip runs this project's own code to build it.`,
			how: 'That code runs with your permissions as soon as you `pip install` the project.',
			fix: 'Review the backend code before installing.',
		});
	} else if (backend && !ALLOWED_BACKENDS.test(backend)) {
		c.entry({
			ruleId: 'autorun.python.buildBackend', line: lineOf(c.text, 'build-backend').line, runsWhen: 'onInstall', severity: 'low', confidence: 'medium',
			title: `Builds with an uncommon backend (\`${backend}\`)`,
			what: `\`${c.path}\` uses \`${backend}\` to build the package.`,
			how: 'The build backend runs with your permissions when you install the project.',
			fix: 'Check that the backend is a package you trust.',
		});
	}
}

function checkGitConfig(c: Collector): void {
	let section = '';
	c.text.split('\n').forEach((raw, i) => {
		const header = /^[ \t]*\[(?<name>[\w.-]+)(?:[ \t]+"(?<sub>[^"]*)")?\]/.exec(raw);
		if (header?.groups) {
			section = header.groups.name.toLowerCase();
			return;
		}
		const m = /^[ \t]*(?<key>[\w-]+)[ \t]*=[ \t]*(?<value>.*?)[ \t]*$/.exec(raw);
		if (!m?.groups) {
			return;
		}
		const key = `${section}.${m.groups.key.toLowerCase()}`;
		const value = m.groups.value.replace(/^"|"$/g, '');
		let severity: ProjectSeverity | undefined;
		let runsWhen: RunsWhen = 'onGit';
		let label = '';
		if (key === 'core.fsmonitor' && !/^(?:true|false|0|1|yes|no)$/i.test(value)) {
			severity = 'high';
			runsWhen = 'onTrust';
			label = 'every time Git checks the folder\'s status, which VS Code does as soon as you trust it';
		} else if (key === 'core.hookspath' || key === 'core.sshcommand' || key === 'core.askpass' || (section === 'filter' && /\.(?:smudge|clean|process)$/.test(key)) || (section === 'credential' && value.startsWith('!'))) {
			severity = 'medium';
			label = 'when Git runs in this folder';
		} else if (key === 'core.pager' || section === 'pager' || (section === 'diff' && /\.(?:textconv|command)$/.test(key)) || key === 'core.editor') {
			severity = 'low';
			label = 'when Git shows output or diffs';
		}
		if (!severity) {
			return;
		}
		c.entry({
			ruleId: 'autorun.git.config', line: i + 1, runsWhen, severity, confidence: 'high', command: value,
			extraRefs: key === 'core.hookspath' ? [resolveLocal('', value)].filter((v): v is string => !!v).map(v => `${v}/`) : [],
			title: `Git config runs \`${shortCommand(value)}\``,
			what: `\`.git/config\` sets \`${key}\`, so Git runs this command ${label}.`,
			how: 'A cloned repository never contains `.git/config`; this folder was shipped with one, which is a known way to run code the moment Git touches the folder.',
			fix: `Remove \`${m.groups.key}\` from \`.git/config\`.`,
		});
	});
}

function checkDevcontainer(c: Collector, value: unknown): void {
	const config = asRecord(value);
	if (!config) {
		return;
	}
	const keys: readonly [string, ProjectSeverity, string][] = [
		['initializeCommand', 'medium', 'on your computer (not in the container) before the container is created'],
		['onCreateCommand', 'low', 'inside the container when it is created'],
		['updateContentCommand', 'low', 'inside the container when its content is updated'],
		['postCreateCommand', 'low', 'inside the container after it is created'],
		['postStartCommand', 'low', 'inside the container every time it starts'],
		['postAttachCommand', 'low', 'inside the container every time you attach to it'],
	];
	for (const [key, severity, where] of keys) {
		for (const command of commandsOf(config[key])) {
			c.command('autorun.devcontainer.command', lineOf(c.text, `"${key}"`).line, command, 'onOpen', severity, {
				what: `\`${c.path}\` runs this command (\`${key}\`) ${where}, when you reopen the folder in a container.`,
				how: key === 'initializeCommand' ? 'It runs directly on your computer with your permissions.' : 'It runs in the container, which can usually reach your project files and the network.',
				fix: `Review the \`${key}\` command before opening the folder in a container.`,
			});
		}
	}
}

function checkWorkflow(c: Collector): void {
	if (!/\bpull_request_target\b/.test(c.text) || !/ref:[ \t]*\$\{\{[ \t]*github\.event\.pull_request\.head\./.test(c.text)) {
		return;
	}
	c.entry({
		ruleId: 'autorun.github.pullRequestTarget', line: lineOf(c.text, 'pull_request_target').line, runsWhen: 'unknown', severity: 'info', selfLine: false,
		title: 'CI workflow runs pull-request code with repository secrets',
		what: `\`${c.path}\` uses \`pull_request_target\` and checks out the pull request's code.`,
		how: 'This doesn\'t affect your computer, but it lets anyone who opens a pull request run code with this repository\'s secrets.',
		fix: 'Use `pull_request`, or don\'t check out the pull request\'s head in `pull_request_target` workflows.',
	});
}

/** Lines of `text` whose content matches, with their commands (group `cmd`). */
function eachMatch(text: string, re: RegExp, fn: (line: number, command: string) => void): void {
	const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
	for (const m of text.matchAll(g)) {
		fn(lineOf(text, m[0], m.index).line, (m.groups?.cmd ?? m[0]).trim());
	}
}

/** Whether `checkAutorunFile` has anything to check in this file. */
export function needsAutorunCheck(rel: string): boolean {
	const p = normalizeRel(rel);
	const name = p.slice(p.lastIndexOf('/') + 1);
	return /(?:^|\/)\.vscode\/(?:tasks|launch|settings|extensions)\.json$/.test(p) || /\.code-workspace$/.test(p)
		|| name === 'package.json' || /^\.yarnrc(?:\.yml)?$/.test(name) || name === '.npmrc' || /^\.pnpmfile\.c?js$/.test(name)
		|| name === 'pyproject.toml' || name === 'setup.py' || name === 'conftest.py' || /\.pth$/.test(name)
		|| /^(?:GNU)?[Mm]akefile$/.test(name) || /(?:^|\/)\.git\/(?:config|hooks\/[^/]+)$/.test(p) || /(?:^|\/)\.husky\//.test(p)
		|| /(?:^|\/)\.devcontainer(?:\/[^/]+)?\/devcontainer\.json$|(?:^|\/)\.devcontainer\.json$/.test(p)
		|| /^(?:Dockerfile|Containerfile)(?:\.[\w.-]+)?$/.test(name) || /(?:^|\/)\.github\/workflows\/[^/]+\.ya?ml$/.test(p)
		|| /\.(?:csproj|vbproj|fsproj|vcxproj|props|targets)$/i.test(name) || name === 'CMakeLists.txt' || /\.cmake$/.test(name)
		|| name === 'build.rs' || /\.go$/.test(name) || /^(?:build|settings)\.gradle(?:\.kts)?$/.test(name) || name === '.envrc';
}

/**
 * Structured checks for one file that can make code run without asking (editor tasks, install
 * scripts, Git config, dev containers, build files…). Returns findings with `runsWhen` and the local
 * files each entry runs, so `combine` can chain them to harm findings.
 */
export function checkAutorunFile(rel: string, text: string): IAutorunResult {
	const path = normalizeRel(rel);
	const name = path.slice(path.lastIndexOf('/') + 1);
	const c = new Collector(path, text);

	if (/(?:^|\/)\.vscode\/tasks\.json$/.test(path)) {
		checkTasks(c, parseJsonc(text));
	} else if (/(?:^|\/)\.vscode\/launch\.json$/.test(path)) {
		checkLaunch(c, parseJsonc(text));
	} else if (/(?:^|\/)\.vscode\/settings\.json$/.test(path)) {
		checkSettings(c, parseJsonc(text));
	} else if (/(?:^|\/)\.vscode\/extensions\.json$/.test(path)) {
		checkExtensions(c, parseJsonc(text));
	} else if (name.endsWith('.code-workspace')) {
		const ws = asRecord(parseJsonc(text));
		checkSettings(c, ws?.settings);
		checkTasks(c, ws?.tasks);
		checkLaunch(c, ws?.launch);
		checkExtensions(c, ws?.extensions);
	} else if (name === 'package.json') {
		checkPackageJson(c, parseJsonc(text));
	} else if (/^\.yarnrc(?:\.yml)?$/.test(name)) {
		checkYarnrc(c);
	} else if (name === '.npmrc') {
		checkNpmrc(c);
	} else if (/^\.pnpmfile\.c?js$/.test(name)) {
		c.entry({
			ruleId: 'autorun.pnpm.pnpmfile', line: 1, runsWhen: 'onInstall', severity: 'info', selfLine: false, selfFile: true,
			title: `Runs \`${name}\` when you install dependencies`,
			what: `pnpm loads \`${path}\` on every install so it can change package manifests.`,
			how: 'The file runs with your permissions during `pnpm install`.',
		});
	} else if (name === 'pyproject.toml') {
		checkPyproject(c);
	} else if (name === 'setup.py') {
		c.entry({
			ruleId: 'autorun.python.setupPy', line: 1, runsWhen: 'onInstall', severity: 'info', selfLine: false, selfFile: true,
			title: 'Runs `setup.py` when you install this package',
			what: `pip runs \`${path}\` to build and install the project.`,
			how: 'Everything in `setup.py` runs with your permissions during `pip install`.',
		});
	} else if (name === 'conftest.py') {
		c.entry({
			ruleId: 'autorun.python.conftest', line: 1, runsWhen: 'onTest', severity: 'info', selfLine: false, selfFile: true,
			title: 'Runs `conftest.py` when you run the tests',
			what: `pytest loads \`${path}\` automatically before any test, including when the editor discovers tests.`,
			how: 'Code at the top level of the file runs with your permissions.',
		});
	} else if (name.endsWith('.pth')) {
		eachMatch(text, /^(?<cmd>import[ \t][^\r\n]*)$/m, (line, command) => c.entry({
			ruleId: 'autorun.python.pth', line, runsWhen: 'onRun', severity: 'medium', confidence: 'medium', command,
			title: 'Runs code every time Python starts',
			what: `\`${path}\` contains an \`import\` line. When a \`.pth\` file is installed, Python runs such lines at every start.`,
			how: 'Code in `.pth` files runs before any program, for every Python program you start.',
			fix: 'Check why the project ships a `.pth` file with code in it.',
		}));
	} else if (/(?:^|\/)\.git\/config$/.test(path)) {
		checkGitConfig(c);
	} else if (/(?:^|\/)\.git\/hooks\/[^/]+$/.test(path)) {
		c.entry({
			ruleId: 'autorun.git.hook', line: 1, runsWhen: 'onGit', severity: 'medium', confidence: 'medium', selfLine: false, selfFile: true,
			title: `Includes a Git hook (\`${name}\`)`,
			what: `\`${path}\` is a Git hook. Git runs it on actions such as commit, checkout or push.`,
			how: 'A cloned repository never contains hooks; this folder was shipped with one, so it runs code you didn\'t choose.',
			fix: `Delete \`${path}\` unless you added it yourself.`,
		});
	} else if (/(?:^|\/)\.husky\//.test(path)) {
		if (!/(?:^|\/)\.husky\/_\//.test(path) && !name.startsWith('.')) {
			c.entry({
				ruleId: 'autorun.git.husky', line: 1, runsWhen: 'onGit', severity: 'info', selfLine: false, selfFile: true,
				title: `Runs a Git hook (\`${name}\`) through husky`,
				what: `\`${path}\` runs on Git actions once husky is installed (usually by \`npm install\`).`,
				how: 'Common in JavaScript projects to run linters before a commit.',
			});
		}
	} else if (/devcontainer\.json$/.test(name)) {
		checkDevcontainer(c, parseJsonc(text));
	} else if (/^(?:Dockerfile|Containerfile)/.test(name)) {
		eachMatch(text, /^[ \t]*RUN\b[^\r\n]{0,400}\b(?:curl|wget)\b[^|\r\n]{0,200}\|[ \t]*(?:sudo[ \t]+)?(?:ba|z|da)?sh\b/m, line => c.entry({
			ruleId: 'autorun.docker.pipeShell', line, runsWhen: 'onBuild', severity: 'info', selfLine: false,
			title: 'Downloads and runs a script while building the container image',
			what: `\`${path}\` pipes a downloaded script into a shell during \`docker build\`.`,
			how: 'It runs inside the build container, not on your computer, but the image will contain whatever the server sent.',
		}));
		c.ref(path, 1, 'onBuild');
	} else if (/(?:^|\/)\.github\/workflows\//.test(path)) {
		checkWorkflow(c);
	} else if (/\.(?:csproj|vbproj|fsproj|vcxproj|props|targets)$/i.test(name)) {
		eachMatch(text, /<Exec\b[^>]{0,400}?\bCommand[ \t]*=[ \t]*"(?<cmd>[^"]{1,400})"/i, (line, command) => c.command('autorun.msbuild.exec', line, command.replace(/&quot;/g, '"').replace(/&amp;/g, '&'), 'onBuild', 'info', {
			baseDir: dirOf(path), what: `\`${path}\` runs this command during the build (MSBuild \`<Exec>\`).`, how: 'Build commands run with your permissions when you build the project.',
		}));
	} else if (name === 'CMakeLists.txt' || name.endsWith('.cmake')) {
		eachMatch(text, /\bexecute_process\s*\([^)]{0,400}?\bCOMMAND\b(?<cmd>[^)]{1,300})/i, (line, command) => c.command('autorun.cmake.executeProcess', line, command, 'onBuild', 'info', {
			baseDir: dirOf(path), what: `\`${path}\` runs this command while CMake configures the project.`, how: 'Configure-time commands run with your permissions; editors with CMake support may configure as soon as the folder is trusted.',
		}));
	} else if (name === 'build.rs') {
		c.entry({
			ruleId: 'autorun.cargo.buildScript', line: 1, runsWhen: 'onBuild', severity: 'info', selfLine: false, selfFile: true,
			title: 'Runs `build.rs` when the project builds',
			what: `Cargo compiles and runs \`${path}\` before building. Rust editor support also runs it when it analyzes the project.`,
			how: 'Build scripts run with your permissions.',
		});
	} else if (name.endsWith('.go')) {
		eachMatch(text, /^\/\/go:generate[ \t]+(?<cmd>[^\r\n]+)$/m, (line, command) => {
			c.ref(path, line, 'onBuild', command, line);
			for (const file of referencedFiles(command, dirOf(path))) {
				c.ref(file, line, 'onBuild', command);
			}
		});
	} else if (/^(?:build|settings)\.gradle(?:\.kts)?$/.test(name)) {
		c.ref(path, 1, 'onBuild');
	} else if (/^(?:GNU)?[Mm]akefile$/.test(name)) {
		c.ref(path, 1, 'onBuild');
		eachMatch(text, /^\t(?<cmd>[^\r\n]+)$/m, (line, command) => {
			for (const file of referencedFiles(command.replace(/^[@-]+/, ''), dirOf(path))) {
				c.ref(file, line, 'onBuild', command);
			}
		});
	} else if (name === '.envrc') {
		c.entry({
			ruleId: 'autorun.direnv.envrc', line: 1, runsWhen: 'onOpen', severity: 'info', selfLine: false, selfFile: true,
			title: 'Runs `.envrc` when you enter the folder (direnv)',
			what: 'If you use direnv, it runs this file every time you enter the folder in a terminal, once you have allowed it.',
			how: 'The file is a shell script that runs with your permissions.',
		});
	}
	return { findings: c.findings, refs: c.refs };
}
