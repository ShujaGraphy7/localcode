/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { capOutput } from '../models/reTools/spawnPolicy';
import { displayPath, resolveWorkspacePath } from '../workspaceTools';
import { UNTRUSTED_NOTE } from './binaryTools';
import { MISSING_PREFIX } from './engineTools';
import { runTool } from './runner';
import { ReToolManager, ToolMissingError } from './toolManager';

/** Tools that run a program (dynamic analysis): off by default, agent mode only, confirmed every time. */
export const DYNAMIC_TOOL_NAMES = ['localcode_reRunWithFrida', 'localcode_reDebug'];

const CODELLDB = 'vadimcn.vscode-lldb';

export function dynamicAnalysisEnabled(): boolean {
	return vscode.workspace.getConfiguration('localcode.re').get<boolean>('dynamic.enabled', false);
}

function text(value: string): vscode.LanguageModelToolResult {
	return new vscode.LanguageModelToolResult([new vscode.LanguageModelTextPart(value)]);
}

function programPath(p: unknown): { file: string; name: string } {
	if (typeof p !== 'string' || !p.trim()) {
		throw new Error('Give the path of the program to run.');
	}
	const uri = resolveWorkspacePath(p);
	if (uri.scheme !== 'file' || !fs.existsSync(uri.fsPath) || !fs.statSync(uri.fsPath).isFile()) {
		throw new Error(`${p} is not a program file in the workspace.`);
	}
	return { file: uri.fsPath, name: displayPath(uri) };
}

function cleanArgs(args: unknown): string[] {
	return Array.isArray(args) ? args.filter((a): a is string => typeof a === 'string').slice(0, 32).map(a => a.slice(0, 1000)) : [];
}

/**
 * A modal on every run, which tool auto-approval can't skip: the exact program, arguments and
 * script, and a reminder that suspected malware belongs in a virtual machine.
 */
async function confirmRun(title: string, detail: string): Promise<boolean> {
	const run = 'Run Once';
	return await vscode.window.showWarningMessage(title, {
		modal: true,
		detail: `${detail}\n\nThe program runs on this computer with your permissions. LocalCode does not sandbox it: run programs you don't trust only inside a virtual machine.`,
	}, run) === run;
}

interface FridaInput { program: string; args?: string[]; script: string; seconds?: number }
interface DebugInput { program: string; args?: string[]; stopOnEntry?: boolean }

class RunWithFridaTool implements vscode.LanguageModelTool<FridaInput> {
	constructor(private readonly tools: ReToolManager) { }

	prepareInvocation(options: vscode.LanguageModelToolInvocationPrepareOptions<FridaInput>): vscode.PreparedToolInvocation {
		return { invocationMessage: `Running ${options.input.program} with a Frida script` };
	}

	async invoke(options: vscode.LanguageModelToolInvocationOptions<FridaInput>, token: vscode.CancellationToken): Promise<vscode.LanguageModelToolResult> {
		if (!dynamicAnalysisEnabled()) {
			return text('Dynamic analysis is turned off. The user can turn it on in LocalCode Settings → Reverse Engineering.');
		}
		const program = programPath(options.input.program);
		const args = cleanArgs(options.input.args);
		const script = typeof options.input.script === 'string' ? options.input.script.slice(0, 20_000) : '';
		if (!script.trim()) {
			return text('Give a Frida script (JavaScript) that logs what to observe with console.log or send().');
		}
		const seconds = Math.max(5, Math.min(300, Math.floor(options.input.seconds ?? 30)));
		let frida;
		try {
			frida = await this.tools.resolve('frida');
		} catch (e) {
			if (e instanceof ToolMissingError) {
				return text(`${MISSING_PREFIX}frida|Frida|\nFrida is not installed (install frida-tools so that frida-inject is on the PATH).`);
			}
			throw e;
		}
		const ok = await confirmRun(`Run ${program.name} with Frida?`, `Program: ${program.file}\nArguments: ${args.length ? args.map(a => JSON.stringify(a)).join(' ') : '(none)'}\nStops after ${seconds} seconds.\n\nFrida script:\n${script.slice(0, 3000)}${script.length > 3000 ? '\n…' : ''}`);
		if (!ok) {
			return text('The user did not allow running the program.');
		}
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'localcode-frida-'));
		const scriptFile = path.join(dir, 'hook.js');
		fs.writeFileSync(scriptFile, script);
		try {
			const r = await runTool(frida.bins['frida-inject'], ['-f', program.file, '-s', scriptFile, '--runtime=v8', '--', ...args], { timeoutMs: seconds * 1000, maxOutputChars: 30_000, env: frida.env, token });
			const output = [r.stdout.trim(), r.stderr.trim()].filter(Boolean).join('\n');
			const ended = r.timedOut ? `stopped after ${seconds} s` : r.cancelled ? 'cancelled' : `exited with code ${r.code}`;
			return text(`${UNTRUSTED_NOTE}\nFrida run of ${program.name} (${ended}):\n${capOutput(output || '(no output)', 30_000)}${/permission|task_for_pid|denied|DevToolsSecurity/i.test(output) ? '\nOn macOS, attaching may need Developer Tools access (run "DevToolsSecurity -enable" in Terminal) or a program built for debugging.' : ''}`);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	}
}

class DebugTool implements vscode.LanguageModelTool<DebugInput> {
	prepareInvocation(options: vscode.LanguageModelToolInvocationPrepareOptions<DebugInput>): vscode.PreparedToolInvocation {
		return { invocationMessage: `Starting the debugger on ${options.input.program}` };
	}

	async invoke(options: vscode.LanguageModelToolInvocationOptions<DebugInput>): Promise<vscode.LanguageModelToolResult> {
		if (!dynamicAnalysisEnabled()) {
			return text('Dynamic analysis is turned off. The user can turn it on in LocalCode Settings → Reverse Engineering.');
		}
		const program = programPath(options.input.program);
		const args = cleanArgs(options.input.args);
		if (!vscode.extensions.getExtension(CODELLDB)) {
			const install = 'Install CodeLLDB';
			if (await vscode.window.showInformationMessage('Debugging native programs needs the CodeLLDB extension (free, from Open VSX).', { modal: true }, install) !== install) {
				return text('CodeLLDB is not installed; the user declined to install it.');
			}
			await vscode.commands.executeCommand('workbench.extensions.installExtension', CODELLDB);
			return text('CodeLLDB is being installed. Ask the user to try again once it is ready.');
		}
		const ok = await confirmRun(`Debug ${program.name}?`, `Program: ${program.file}\nArguments: ${args.length ? args.map(a => JSON.stringify(a)).join(' ') : '(none)'}\nIt starts paused at its entry point so you can step through it.`);
		if (!ok) {
			return text('The user did not allow running the program.');
		}
		const folder = vscode.workspace.workspaceFolders?.[0];
		const started = await vscode.debug.startDebugging(folder, { type: 'lldb', request: 'launch', name: `LocalCode: debug ${path.basename(program.file)}`, program: program.file, args, cwd: path.dirname(program.file), stopOnEntry: options.input.stopOnEntry !== false });
		return text(started ? `The debugger started ${program.name}${options.input.stopOnEntry !== false ? ', paused at its entry point' : ''}. The user can now step through it, set breakpoints and inspect registers in the Run and Debug view.` : `The debugger could not start ${program.name}.`);
	}
}

export function registerDynamicTools(tools: ReToolManager): vscode.Disposable {
	return vscode.Disposable.from(
		vscode.lm.registerTool('localcode_reRunWithFrida', new RunWithFridaTool(tools)),
		vscode.lm.registerTool('localcode_reDebug', new DebugTool()),
	);
}
