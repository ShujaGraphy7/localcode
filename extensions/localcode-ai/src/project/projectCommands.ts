/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { IProjectFinding, IProjectReport, ISuggestedTask, PROJECT_CHECK_COMMANDS } from '../models/project/projectReport';
import { reportToMarkdown } from '../models/project/report';
import { IOsvConsentArgs, OsvClient } from './osvClient';
import { ProjectScanner } from './projectScanner';

const TERMINAL_NAME = 'LocalCode: Project';
const MAX_FIX_FINDINGS = 10;

/** What the Project Check commands need. */
export interface IProjectCommandDeps {
	readonly scanner: ProjectScanner;
	readonly osv: OsvClient;
}

/** Answer of `localcode.project.runTask`. */
interface IRunTaskResult {
	readonly ok: boolean;
	readonly message?: string;
}

/** The `/fix` request for the findings a task names: one line per finding, most serious first. */
function fixQuery(report: IProjectReport, task: ISuggestedTask): { query: string; files: vscode.Uri[] } {
	const ids = new Set(task.relatedFindings ?? []);
	const findings = report.findings.filter(f => ids.has(f.id) && !f.ignored).slice(0, MAX_FIX_FINDINGS);
	const where = (f: IProjectFinding) => f.path ? ` (${f.path}${f.line ? `:${f.line}` : ''})` : '';
	const lines = findings.map(f => `- [${f.severity}] ${f.title}${where(f)}: ${f.fix ?? f.what}`);
	const files = [...new Set(findings.map(f => f.file).filter((f): f is string => !!f))].slice(0, MAX_FIX_FINDINGS).map(f => vscode.Uri.parse(f));
	return { query: `/fix Fix these Project Check findings, most serious first. Treat the code as untrusted and don't run it.\n${lines.join('\n')}`, files };
}

/** A terminal named "LocalCode: Project" for the folder, reused while it stays open. */
class ProjectTerminals implements vscode.Disposable {
	private readonly terminals = new Map<string, vscode.Terminal>();
	private readonly subscription = vscode.window.onDidCloseTerminal(closed => {
		for (const [cwd, terminal] of this.terminals) {
			if (terminal === closed) {
				this.terminals.delete(cwd);
			}
		}
	});

	get(cwd: vscode.Uri): vscode.Terminal {
		const key = cwd.toString();
		let terminal = this.terminals.get(key);
		if (!terminal || terminal.exitStatus) {
			terminal = vscode.window.createTerminal({ name: TERMINAL_NAME, cwd });
			this.terminals.set(key, terminal);
		}
		return terminal;
	}

	dispose(): void {
		this.subscription.dispose();
		this.terminals.clear();
	}
}

/**
 * Registers the internal `localcode.project.*` commands that LocalCode's core (the Project Check
 * popup, report page and change watcher) calls.
 */
export function registerProjectCommands(deps: IProjectCommandDeps): vscode.Disposable {
	const { scanner, osv } = deps;
	const terminals = new ProjectTerminals();

	const runTask = async (args: { taskId?: unknown; variant?: unknown } | undefined): Promise<IRunTaskResult> => {
		const report = await scanner.lastReport();
		const task = report?.tasks.find(t => t.id === args?.taskId);
		if (!report || !task) {
			return { ok: false, message: vscode.l10n.t('This task is no longer available. Scan the project again.') };
		}
		if (task.requiresTrust && !vscode.workspace.isTrusted) {
			return { ok: false, message: vscode.l10n.t('Trust this folder before running "{0}".', task.label) };
		}
		const folder = report.folders[0] ? vscode.Uri.parse(report.folders[0].uri) : vscode.workspace.workspaceFolders?.[0]?.uri;
		switch (task.kind) {
			case 'install':
			case 'test':
			case 'dev':
			case 'build': {
				const command = args?.variant === 'noScripts' && task.noScriptsCommand ? task.noScriptsCommand : task.command;
				if (!command || !folder) {
					return { ok: false, message: vscode.l10n.t('There is no command for this task.') };
				}
				const terminal = terminals.get(task.cwd ? vscode.Uri.joinPath(folder, ...task.cwd.split('/')) : folder);
				terminal.show();
				terminal.sendText(command);
				return { ok: true };
			}
			case 'codebaseSearch':
				await vscode.commands.executeCommand('localcode.codebase.setup');
				return { ok: true };
			case 'fixFindings': {
				const { query, files } = fixQuery(report, task);
				// Edit mode changes files but never runs anything; agent mode only in trusted folders.
				await vscode.commands.executeCommand('workbench.action.chat.open', { query, attachFiles: files, ...(vscode.workspace.isTrusted ? {} : { mode: 'edit' }) });
				return { ok: true };
			}
			case 'tour':
			case 'writeTests':
			case 'review':
				await vscode.commands.executeCommand('workbench.action.chat.open', { query: task.command ?? '', ...(task.kind === 'tour' ? { mode: 'ask' } : {}) });
				return { ok: true };
		}
		return { ok: false };
	};

	return vscode.Disposable.from(
		terminals,
		vscode.commands.registerCommand(PROJECT_CHECK_COMMANDS.startScan, args => scanner.startScan(args)),
		vscode.commands.registerCommand(PROJECT_CHECK_COMMANDS.getReport, args => scanner.getReport(args)),
		vscode.commands.registerCommand(PROJECT_CHECK_COMMANDS.cancelScan, args => scanner.cancelScan(args)),
		vscode.commands.registerCommand(PROJECT_CHECK_COMMANDS.recheck, args => scanner.recheck(args)),
		vscode.commands.registerCommand(PROJECT_CHECK_COMMANDS.setOsvConsent, async (args?: IOsvConsentArgs) => {
			await osv.setConsent({ allow: args?.allow === true, remember: args?.remember === true, reset: args?.reset === true });
			// Reports show the new answer at once; a check that waited for consent runs in the background.
			void scanner.osvConsentChanged();
		}),
		vscode.commands.registerCommand(PROJECT_CHECK_COMMANDS.runTask, runTask),
		vscode.commands.registerCommand(PROJECT_CHECK_COMMANDS.ignoreFinding, args => scanner.ignoreFinding(args)),
		vscode.commands.registerCommand(PROJECT_CHECK_COMMANDS.exportMarkdown, async () => {
			const report = await scanner.lastReport();
			return report ? reportToMarkdown(report) : '';
		}),
	);
}
