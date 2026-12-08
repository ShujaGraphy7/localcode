/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import * as cp from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { assertSafeProgram, capOutput, sanitizeEnv } from '../models/reTools/spawnPolicy';

export interface RunOptions {
	/** The file being analyzed (never run, and checked against the program). */
	readonly analyzedPath?: string;
	readonly timeoutMs: number;
	readonly maxOutputChars: number;
	/** Extra environment variables from the tool manifest. */
	readonly env?: Readonly<Record<string, string>>;
	/** Text written to the program's standard input (then closed). */
	readonly stdin?: string;
	readonly token?: vscode.CancellationToken;
}

export interface RunResult {
	readonly code: number | null;
	readonly stdout: string;
	readonly stderr: string;
	readonly timedOut: boolean;
	readonly cancelled: boolean;
}

/** One heavy analysis at a time (computers with 8 GB of memory are common). */
let queue: Promise<unknown> = Promise.resolve();

/**
 * Runs a reverse-engineering tool. This is the only place LocalCode starts these programs: no
 * shell, a clean environment, an empty temporary working folder, a timeout, an output limit, and
 * the whole process tree is killed on cancel or timeout.
 */
export function runTool(program: string, args: readonly string[], options: RunOptions): Promise<RunResult> {
	const run = queue.then(() => runNow(program, args, options), () => runNow(program, args, options));
	queue = run.catch(() => undefined);
	return run;
}

function runNow(program: string, args: readonly string[], options: RunOptions): Promise<RunResult> {
	const folders = (vscode.workspace.workspaceFolders ?? []).filter(f => f.uri.scheme === 'file').map(f => f.uri.fsPath);
	assertSafeProgram(program, options.analyzedPath, folders, process.platform !== 'linux');
	const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'localcode-re-'));
	return new Promise<RunResult>(resolve => {
		const child = cp.spawn(program, [...args], {
			cwd,
			env: sanitizeEnv(process.env, options.env),
			shell: false,
			windowsHide: true,
			// Own process group on macOS/Linux, so the whole tree can be killed.
			detached: process.platform !== 'win32',
			stdio: ['pipe', 'pipe', 'pipe'],
		});
		let stdout = '';
		let stderr = '';
		let timedOut = false;
		let cancelled = false;
		let finished = false;
		const limit = options.maxOutputChars * 4;
		child.stdout.on('data', (d: Buffer) => { if (stdout.length < limit) { stdout += d.toString('utf8'); } });
		child.stderr.on('data', (d: Buffer) => { if (stderr.length < limit) { stderr += d.toString('utf8'); } });
		const kill = () => killTree(child);
		const timer = setTimeout(() => { timedOut = true; kill(); }, options.timeoutMs);
		const cancel = options.token?.onCancellationRequested(() => { cancelled = true; kill(); });
		const done = (code: number | null) => {
			if (finished) {
				return;
			}
			finished = true;
			clearTimeout(timer);
			cancel?.dispose();
			fs.rm(cwd, { recursive: true, force: true }, () => undefined);
			resolve({ code, stdout: capOutput(stdout, options.maxOutputChars), stderr: capOutput(stderr, 4000), timedOut, cancelled });
		};
		child.on('error', err => { stderr += err.message; done(null); });
		child.on('close', code => done(code));
		if (options.stdin !== undefined) {
			child.stdin.end(options.stdin);
		} else {
			child.stdin.end();
		}
	});
}

function killTree(child: cp.ChildProcess): void {
	if (child.pid === undefined || child.exitCode !== null) {
		return;
	}
	try {
		if (process.platform === 'win32') {
			cp.spawn(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe'), ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, shell: false });
		} else {
			process.kill(-child.pid, 'SIGKILL');
		}
	} catch {
		child.kill('SIGKILL');
	}
}
