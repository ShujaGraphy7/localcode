/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { detectFileType } from '../models/binary/fileType';
import { parsePe } from '../models/binary/pe';
import { ByteSource, Reader } from '../models/binary/reader';
import { extractCFunction, formatCapa, formatDie, formatFloss, formatPythonRecovery, formatRizinFunctions, formatRizinXrefs, formatYara, isSafeRizinTarget, pycdcOutcome, rizinTargetMissing } from '../models/reTools/format';
import { capOutput } from '../models/reTools/spawnPolicy';
import { displayPath, resolveWorkspacePath } from '../workspaceTools';
import { UNTRUSTED_NOTE } from './binaryTools';
import { RunResult, runNodeScript, runTool } from './runner';
import { ReToolManager, ToolMissingError } from './toolManager';

/** Engine tools that need a downloaded or installed program (read-only: they never run the analyzed file). */
export const ENGINE_TOOL_NAMES = ['localcode_reFunctions', 'localcode_reDisassemble', 'localcode_reDecompile', 'localcode_reXrefs', 'localcode_reDecompileFile', 'localcode_reTriage'];

/** Result prefix that asks the chat to show an Install button: `RE_MISSING:<id>|<label>|<size>`. */
export const MISSING_PREFIX = 'RE_MISSING:';

function config(): vscode.WorkspaceConfiguration {
	return vscode.workspace.getConfiguration('localcode.re');
}

function text(value: string): vscode.LanguageModelToolResult {
	return new vscode.LanguageModelToolResult([new vscode.LanguageModelTextPart(value)]);
}

function analyzedFile(p: unknown): { uri: vscode.Uri; file: string; name: string } {
	if (typeof p !== 'string' || !p.trim()) {
		throw new Error('Give the path of the file to analyze.');
	}
	const uri = resolveWorkspacePath(p);
	if (uri.scheme !== 'file' || !fs.existsSync(uri.fsPath) || !fs.statSync(uri.fsPath).isFile()) {
		throw new Error(`${p} is not a file on this computer.`);
	}
	return { uri, file: uri.fsPath, name: displayPath(uri) };
}

/** The result text for a tool that isn't installed: the chat turns its first line into an Install button. */
export function missingToolMessage(e: ToolMissingError): string {
	return `${MISSING_PREFIX}${e.toolId}|${e.label}|${e.size ?? ''}\n${e.message} Do not try to install it yourself; the user can click Install.`;
}

/** Wraps a tool body: missing tools become an install request, output is marked as untrusted data. */
async function guarded(body: () => Promise<string>): Promise<vscode.LanguageModelToolResult> {
	try {
		return text(`${UNTRUSTED_NOTE}\n${await body()}`);
	} catch (e) {
		if (e instanceof ToolMissingError) {
			return text(missingToolMessage(e));
		}
		throw e;
	}
}

function explainFailure(tool: string, r: RunResult): string {
	if (r.timedOut) {
		return `${tool} took too long and was stopped (raise localcode.re.timeoutSeconds for big files).`;
	}
	if (r.cancelled) {
		return `${tool} was cancelled.`;
	}
	return `${tool} failed${r.code !== null ? ` (exit code ${r.code})` : ''}: ${(r.stderr || r.stdout).trim().slice(0, 600) || 'no output'}`;
}

/** A per-file cache folder for decompiler output, keyed by path, size and modification time. */
function cacheDir(storage: string, file: string, tool: string): string {
	const stat = fs.statSync(file);
	const key = crypto.createHash('sha256').update(`${file}\0${stat.size}\0${stat.mtimeMs}`).digest('hex').slice(0, 24);
	return path.join(storage, 're-cache', key, tool);
}

export class EngineTools {
	/** Whether a rizin program has the Ghidra decompiler plugin (`pdg`), checked once per program per session. */
	private readonly ghidra = new Map<string, Promise<boolean>>();

	constructor(private readonly tools: ReToolManager, private readonly storage: string) { }

	private timeout(multiplier = 1): number {
		return config().get<number>('timeoutSeconds', 120) * 1000 * multiplier;
	}

	private maxOutput(): number {
		return config().get<number>('maxOutputChars', 16_000);
	}

	/** Runs rizin with analysis and fixed command templates (targets are validated). */
	private async rizin(file: string, commands: string[], token?: vscode.CancellationToken): Promise<string> {
		const t = await this.tools.resolve('rizin');
		const analysis = config().get<'quick' | 'full'>('analysisDepth', 'quick') === 'full' ? 'aaa' : 'aa';
		const args = ['-q', '-e', 'scr.color=0', '-e', 'scr.interactive=false', '-e', 'scr.utf8=false', '-e', 'bin.relocs.apply=true', '-e', 'cfg.sandbox=true', '-c', [analysis, ...commands].join('; '), file];
		const r = await runTool(t.bins.rizin, args, { analyzedPath: file, timeoutMs: this.timeout(analysis === 'aaa' ? 3 : 1), maxOutputChars: this.maxOutput() * 4, env: t.env, token });
		if (r.code !== 0 && !r.stdout) {
			throw new Error(explainFailure('rizin', r));
		}
		return r.stdout;
	}

	/** Lists rizin's core plugins (on an empty in-memory file) and looks for rz-ghidra's. */
	private hasGhidra(rizin: string, env: Readonly<Record<string, string>>, token?: vscode.CancellationToken): Promise<boolean> {
		let found = this.ghidra.get(rizin);
		if (!found) {
			found = (async () => {
				try {
					const r = await runTool(rizin, ['-q', '-e', 'scr.color=0', '-c', 'Lc', 'malloc://512'], { timeoutMs: 20_000, maxOutputChars: 20_000, env, token });
					if (r.cancelled || r.timedOut) {
						// A check that didn't finish says nothing: check again next time.
						this.ghidra.delete(rizin);
					}
					return /^\s*ghidra\b/im.test(r.stdout);
				} catch {
					return false;
				}
			})();
			this.ghidra.set(rizin, found);
		}
		return found;
	}

	private target(value: unknown): string {
		const target = typeof value === 'string' ? value.trim() : '';
		if (!isSafeRizinTarget(target)) {
			throw new Error('Give a function name (e.g. main, sym.decrypt, fcn.00401000) or an address like 0x401000.');
		}
		return target;
	}

	functions(input: { path: string; query?: string; offset?: number; limit?: number }, token?: vscode.CancellationToken): Promise<vscode.LanguageModelToolResult> {
		return guarded(async () => {
			const f = analyzedFile(input.path);
			const out = await this.rizin(f.file, ['aflj'], token);
			return `Functions in ${f.name}:\n${formatRizinFunctions(out, typeof input.query === 'string' ? input.query : undefined, Math.max(0, input.offset ?? 0), Math.min(500, Math.max(1, input.limit ?? 100)))}`;
		});
	}

	disassemble(input: { path: string; target: string; maxInstructions?: number }, token?: vscode.CancellationToken): Promise<vscode.LanguageModelToolResult> {
		return guarded(async () => {
			const f = analyzedFile(input.path);
			const target = this.target(input.target);
			let out = await this.rizin(f.file, [`pdf @ ${target}`], token);
			if (!out.trim() || rizinTargetMissing(out)) {
				// Not the start of a known function: disassemble a fixed number of instructions there.
				out = await this.rizin(f.file, [`pd ${Math.min(500, Math.max(10, input.maxInstructions ?? 200))} @ ${target}`], token);
			}
			return `Disassembly of ${target} in ${f.name}:\n${capOutput(out.trim() || `rizin found nothing at ${target}.`, this.maxOutput())}`;
		});
	}

	decompile(input: { path: string; target: string }, token?: vscode.CancellationToken): Promise<vscode.LanguageModelToolResult> {
		return guarded(async () => {
			const f = analyzedFile(input.path);
			const target = this.target(input.target);
			const rizin = await this.tools.resolve('rizin');
			const ghidra = await this.hasGhidra(rizin.bins.rizin, rizin.env, token);
			if (ghidra) {
				const out = await this.rizin(f.file, [`pdg @ ${target}`], token);
				if (out.trim() && !/does not exist|Invalid command|Unknown command/i.test(out) && !rizinTargetMissing(out)) {
					return `Decompiled ${target} in ${f.name} (Ghidra decompiler; names and types are guesses):\n${capOutput(out.trim(), this.maxOutput())}`;
				}
			}
			// No decompiler plugin (or it failed): give the disassembly and a summary of calls and strings to explain from.
			const fallback = await this.rizin(f.file, [`pdsf @ ${target}`, 'echo ----', `pdf @ ${target}`], token);
			const why = ghidra ? `The Ghidra decompiler could not decompile ${target}` : 'No decompiler plugin is installed for rizin';
			return `${why}, so here is ${target}'s summary (calls, strings, references) and disassembly; explain it as pseudo-C yourself and say that it is your reconstruction.\n${capOutput(fallback.trim() || `rizin found no function at ${target}.`, this.maxOutput())}`;
		});
	}

	xrefs(input: { path: string; target: string; direction?: 'to' | 'from' }, token?: vscode.CancellationToken): Promise<vscode.LanguageModelToolResult> {
		return guarded(async () => {
			const f = analyzedFile(input.path);
			const target = this.target(input.target);
			const direction = input.direction === 'from' ? 'from' : 'to';
			const out = await this.rizin(f.file, [`${direction === 'to' ? 'axtj' : 'axfj'} @ ${target}`], token);
			return formatRizinXrefs(out, target, direction);
		});
	}

	/** Decompiles a whole file with the decompiler for its kind (Android/Java, .NET, WebAssembly, Python, JavaScript). */
	decompileFile(input: { path: string; item?: string; query?: string }, token?: vscode.CancellationToken): Promise<vscode.LanguageModelToolResult> {
		return guarded(async () => {
			const f = analyzedFile(input.path);
			const fd = fs.openSync(f.file, 'r');
			let kind: string;
			let dotnet = false;
			try {
				const size = fs.fstatSync(fd).size;
				const source = new ByteSource(size, (o, l) => { const b = Buffer.alloc(l); const n = fs.readSync(fd, b, 0, l, o); return b.subarray(0, n); });
				const type = detectFileType(new Reader(source));
				kind = type.kind;
				if (kind === 'pe') {
					try {
						dotnet = !!parsePe(new Reader(source)).dotnet;
					} catch {
						dotnet = false;
					}
				}
			} finally {
				fs.closeSync(fd);
			}
			const item = typeof input.item === 'string' && input.item.trim() ? input.item.trim() : undefined;
			const query = typeof input.query === 'string' && input.query.trim() ? input.query.trim() : undefined;
			if (kind === 'apk' || kind === 'dex' || kind === 'jar' || kind === 'class') {
				return this.jadx(f, item, query, token);
			}
			if (kind === 'pe' && dotnet) {
				return this.ilspy(f, item, token);
			}
			if (kind === 'wasm') {
				return this.wabt(f, item, token);
			}
			if (kind === 'pyc') {
				return this.python(f, token);
			}
			if (/\.(m?js|cjs)$/i.test(f.file)) {
				return this.webcrack(f, item, token);
			}
			return `${f.name} is not an Android, Java, .NET, WebAssembly, Python or JavaScript file. For native programs use localcode_reFunctions and localcode_reDecompile.`;
		});
	}

	/** pycdc's source; pycdas's disassembly when pycdc fails or leaves gaps. */
	private async python(f: { file: string; name: string }, token?: vscode.CancellationToken): Promise<string> {
		const t = await this.tools.resolve('pycdc');
		const options = { analyzedPath: f.file, timeoutMs: this.timeout(), maxOutputChars: this.maxOutput(), env: t.env, token };
		const r = await runTool(t.bins.pycdc, [f.file], options);
		const disassemble = pycdcOutcome(r) !== 'complete' && !r.cancelled && t.bins.pycdas;
		const d = disassemble ? await runTool(t.bins.pycdas, [f.file], options) : undefined;
		return capOutput(formatPythonRecovery(f.name, r, explainFailure('pycdc', r), d), this.maxOutput() * 2);
	}

	private async jadx(f: { file: string; name: string }, item: string | undefined, query: string | undefined, token?: vscode.CancellationToken): Promise<string> {
		const jadx = await this.tools.resolve('jadx');
		const java = await this.tools.resolve('temurin-jre');
		const out = cacheDir(this.storage, f.file, 'jadx');
		if (!fs.existsSync(path.join(out, '.done'))) {
			fs.rmSync(out, { recursive: true, force: true });
			const heap = Math.max(512, Math.min(2048, Math.floor(os.totalmem() / 1024 / 1024 / 4)));
			const r = await runTool(java.bins.java, [`-Xmx${heap}m`, '-cp', jadx.bins.jar, 'jadx.cli.JadxCLI', '-d', out, '--show-bad-code', '-j', '2', '--log-level', 'error', f.file], { analyzedPath: f.file, timeoutMs: this.timeout(5), maxOutputChars: 4000, env: java.env, token });
			if (!fs.existsSync(path.join(out, 'sources'))) {
				throw new Error(explainFailure('jadx', r));
			}
			fs.writeFileSync(path.join(out, '.done'), '');
		}
		const sources = path.join(out, 'sources');
		const files = listFiles(sources, 20_000).map(p => path.relative(sources, p).split(path.sep).join('/'));
		if (item) {
			const wanted = item.replace(/\./g, '/').replace(/\.java$/, '');
			const match = files.find(p => p === `${wanted}.java`) ?? files.find(p => p.endsWith(`/${wanted.split('/').pop()}.java`));
			if (!match) {
				return `No class ${item} in ${f.name}. Classes include: ${files.slice(0, 40).join(', ')}`;
			}
			return `Decompiled ${match} from ${f.name} (jadx):\n${capOutput(fs.readFileSync(path.join(sources, match), 'utf8'), this.maxOutput())}`;
		}
		const manifest = path.join(out, 'resources', 'AndroidManifest.xml');
		const lines = [`jadx decompiled ${f.name}: ${files.length} Java files. Ask for one with item (a class name like com.example.MainActivity).`];
		if (fs.existsSync(manifest)) {
			lines.push('AndroidManifest.xml (permissions, components):', capOutput(fs.readFileSync(manifest, 'utf8'), 4000));
		}
		if (query) {
			const q = query.toLowerCase();
			const hits: string[] = [];
			for (const p of files) {
				if (hits.length >= 60) {
					break;
				}
				const content = fs.readFileSync(path.join(sources, p), 'utf8').split('\n');
				content.forEach((line, i) => hits.length < 60 && line.toLowerCase().includes(q) && hits.push(`${p}:${i + 1}: ${line.trim().slice(0, 160)}`));
			}
			lines.push(`Lines containing "${query}":`, ...(hits.length ? hits : ['(none)']));
		} else {
			const packages = new Map<string, number>();
			for (const p of files) {
				const pkg = p.split('/').slice(0, -1).join('.') || '(default package)';
				packages.set(pkg, (packages.get(pkg) ?? 0) + 1);
			}
			lines.push('Packages (files):', ...[...packages].sort((a, b) => b[1] - a[1]).slice(0, 60).map(([pkg, n]) => `  ${pkg} (${n})`));
		}
		return lines.join('\n');
	}

	private async ilspy(f: { file: string; name: string }, item: string | undefined, token?: vscode.CancellationToken): Promise<string> {
		const ilspy = await this.tools.resolve('ilspy');
		const dotnet = await this.tools.resolve('dotnet-runtime');
		const env = { ...dotnet.env, ...(dotnet.dir ? { DOTNET_ROOT: dotnet.dir } : {}), DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_NOLOGO: '1' };
		const args = item ? [ilspy.bins.dll, '-t', item, f.file] : [ilspy.bins.dll, '-l', 'cisde', f.file];
		const r = await runTool(dotnet.bins.dotnet, args, { analyzedPath: f.file, timeoutMs: this.timeout(2), maxOutputChars: this.maxOutput(), env, token });
		if (r.code !== 0) {
			return explainFailure('ILSpy', r);
		}
		return item
			? `Decompiled ${item} from ${f.name} (ILSpy, C#):\n${r.stdout}`
			: `Types in ${f.name} (ILSpy). Ask for one with item (its full name, e.g. MyApp.Program):\n${r.stdout}`;
	}

	private async wabt(f: { file: string; name: string }, item: string | undefined, token?: vscode.CancellationToken): Promise<string> {
		const wabt = await this.tools.resolve('wabt');
		if (!item) {
			const r = await runTool(wabt.bins['wasm-objdump'] ?? wabt.bins.wasm2wat, ['-x', f.file], { analyzedPath: f.file, timeoutMs: this.timeout(), maxOutputChars: this.maxOutput(), token });
			return r.code === 0 ? `WebAssembly details of ${f.name} (wasm-objdump). Ask for a function with item (an export or function name) to get it as C:\n${r.stdout}` : explainFailure('wasm-objdump', r);
		}
		const r = await runTool(wabt.bins.wasm2c, [f.file], { analyzedPath: f.file, timeoutMs: this.timeout(), maxOutputChars: 5_000_000, token });
		if (r.code !== 0) {
			return explainFailure('wasm2c', r);
		}
		const fn = extractCFunction(r.stdout, item);
		return fn ? `Function ${item} of ${f.name} as C (wasm2c; machine-generated, names are mangled):\n${capOutput(fn, this.maxOutput())}` : `No function named like "${item}" in the wasm2c output of ${f.name}.`;
	}

	private async webcrack(f: { file: string; name: string }, item: string | undefined, token?: vscode.CancellationToken): Promise<string> {
		const t = await this.tools.resolve('webcrack');
		const out = cacheDir(this.storage, f.file, 'webcrack');
		if (!fs.existsSync(path.join(out, '.done'))) {
			fs.rmSync(out, { recursive: true, force: true });
			const options = { analyzedPath: f.file, timeoutMs: this.timeout(), maxOutputChars: 4000, env: t.env, token };
			const r = t.runWith === 'node'
				? await runNodeScript(t.bins.webcrack, [f.file, '-o', out], { ...options, toolsFolder: this.tools.toolsFolder })
				: await runTool(t.bins.webcrack, [f.file, '-o', out], options);
			if (!fs.existsSync(out)) {
				return explainFailure('webcrack', r);
			}
			fs.writeFileSync(path.join(out, '.done'), '');
		}
		const files = listFiles(out, 5000).map(p => path.relative(out, p).split(path.sep).join('/')).filter(p => p !== '.done');
		if (item) {
			const match = files.find(p => p === item) ?? files.find(p => p.endsWith(item));
			return match ? `${match} from ${f.name} (webcrack):\n${capOutput(fs.readFileSync(path.join(out, match), 'utf8'), this.maxOutput())}` : `No module ${item}. Modules: ${files.slice(0, 60).join(', ')}`;
		}
		return `webcrack unpacked ${f.name} into ${files.length} files. Ask for one with item:\n${files.slice(0, 200).join('\n')}`;
	}

	/** Runs the installed triage engines: capa, FLOSS, YARA-X and Detect It Easy. */
	triage(input: { path: string; engines?: string[] }, token?: vscode.CancellationToken): Promise<vscode.LanguageModelToolResult> {
		return guarded(async () => {
			const f = analyzedFile(input.path);
			const wanted = Array.isArray(input.engines) && input.engines.length ? input.engines : ['die', 'capa', 'yara', 'floss'];
			const sections: string[] = [`Triage of ${f.name}:`];
			const missing: string[] = [];
			const run = async (id: string, fn: () => Promise<string>) => {
				try {
					sections.push(await fn());
				} catch (e) {
					if (e instanceof ToolMissingError) {
						missing.push(`${MISSING_PREFIX}${e.toolId}|${e.label}|${e.size ?? ''}`);
					} else {
						sections.push(`${id}: ${e instanceof Error ? e.message : String(e)}`);
					}
				}
			};
			if (wanted.includes('die')) {
				await run('die', async () => {
					const t = await this.tools.resolve('die');
					const r = await runTool(t.bins.diec, ['-j', f.file], { analyzedPath: f.file, timeoutMs: this.timeout(), maxOutputChars: 20_000, token });
					return r.code === 0 ? formatDie(r.stdout) : explainFailure('Detect It Easy', r);
				});
			}
			if (wanted.includes('capa')) {
				await run('capa', async () => {
					const t = await this.tools.resolve('capa');
					const r = await runTool(t.bins.capa, ['-j', '-q', f.file], { analyzedPath: f.file, timeoutMs: this.timeout(3), maxOutputChars: 5_000_000, token });
					return r.code === 0 ? formatCapa(r.stdout) : explainFailure('capa', r);
				});
			}
			if (wanted.includes('yara')) {
				await run('yara', async () => {
					const yr = await this.tools.resolve('yara-x');
					const custom = config().get<string>('yaraRulesFolder');
					const rules = custom || (await this.tools.resolve('yara-forge')).bins.rules;
					const r = await runTool(yr.bins.yr, ['scan', '--output-format', 'json', '--print-meta', '--disable-console-logs', rules, f.file], { analyzedPath: f.file, timeoutMs: this.timeout(2), maxOutputChars: 200_000, token });
					return r.code === 0 || r.stdout ? formatYara(r.stdout) : explainFailure('YARA-X', r);
				});
			}
			if (wanted.includes('floss')) {
				await run('floss', async () => {
					const t = await this.tools.resolve('floss');
					const r = await runTool(t.bins.floss, ['-j', '-q', '--no', 'static', f.file], { analyzedPath: f.file, timeoutMs: this.timeout(3), maxOutputChars: 2_000_000, token });
					return r.code === 0 ? formatFloss(r.stdout) : explainFailure('FLOSS', r);
				});
			}
			if (missing.length) {
				sections.push(`Not installed (the user can install them): ${missing.map(m => m.split('|')[1]).join(', ')}`, ...missing);
			}
			return capOutput(sections.join('\n\n'), this.maxOutput());
		});
	}
}

function listFiles(dir: string, max: number): string[] {
	const out: string[] = [];
	const walk = (d: string) => {
		if (out.length >= max || !fs.existsSync(d)) {
			return;
		}
		for (const e of fs.readdirSync(d, { withFileTypes: true })) {
			const full = path.join(d, e.name);
			if (e.isDirectory()) {
				walk(full);
			} else if (e.isFile() && out.length < max) {
				out.push(full);
			}
		}
	};
	walk(dir);
	return out.sort();
}

export function registerEngineTools(engines: EngineTools): vscode.Disposable {
	const tool = <T>(fn: (input: T, token: vscode.CancellationToken) => Promise<vscode.LanguageModelToolResult>): vscode.LanguageModelTool<T> => ({
		invoke: (options, token) => fn(options.input, token),
	});
	return vscode.Disposable.from(
		vscode.lm.registerTool('localcode_reFunctions', tool((i: { path: string; query?: string; offset?: number; limit?: number }, t) => engines.functions(i, t))),
		vscode.lm.registerTool('localcode_reDisassemble', tool((i: { path: string; target: string; maxInstructions?: number }, t) => engines.disassemble(i, t))),
		vscode.lm.registerTool('localcode_reDecompile', tool((i: { path: string; target: string }, t) => engines.decompile(i, t))),
		vscode.lm.registerTool('localcode_reXrefs', tool((i: { path: string; target: string; direction?: 'to' | 'from' }, t) => engines.xrefs(i, t))),
		vscode.lm.registerTool('localcode_reDecompileFile', tool((i: { path: string; item?: string; query?: string }, t) => engines.decompileFile(i, t))),
		vscode.lm.registerTool('localcode_reTriage', tool((i: { path: string; engines?: string[] }, t) => engines.triage(i, t))),
	);
}
