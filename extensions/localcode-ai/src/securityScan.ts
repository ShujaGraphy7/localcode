/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { Finding, FindingSeverity, filterFindings, parseSemgrepJson, secretFinding, summarizeFindings } from './models/scanResults';
import { findSecrets } from './models/secrets';
import { runTool } from './re/runner';
import { ReToolManager, ToolMissingError } from './re/toolManager';

/** Rule folders of opengrep-rules used for scanning (languages, plus generic secret rules). */
const RULE_FOLDERS = ['python', 'javascript', 'typescript', 'java', 'go', 'ruby', 'php', 'csharp', 'c', 'rust', 'kotlin', 'scala', 'swift', 'bash', 'dockerfile', 'elixir', 'apex', 'clojure', 'html', 'solidity', 'generic'];
const SKIP_DIRS = '{**/node_modules/**,**/.git/**,**/dist/**,**/out/**,**/build/**,**/vendor/**,**/target/**,**/.venv/**,**/venv/**,**/*.min.js,**/*.map}';

let currentScanner: SecurityScanner | undefined;

export function securityScanner(): SecurityScanner | undefined {
	return currentScanner;
}

function cfg(): vscode.WorkspaceConfiguration {
	return vscode.workspace.getConfiguration('localcode.security');
}

/**
 * Scans the workspace for security bugs (OpenGrep with community rules, when installed) and
 * secrets written in code (LocalCode's Secret guard detectors). Results go to the Problems panel
 * with a "Fix with LocalCode" action. Scanning only reads files, so it also works in untrusted folders.
 */
export class SecurityScanner implements vscode.Disposable {
	private readonly diagnostics = vscode.languages.createDiagnosticCollection('localcode-security');
	private readonly disposables: vscode.Disposable[] = [];
	private last: { findings: Finding[]; engine: string; when: number } | undefined;

	constructor(private readonly tools: ReToolManager, private readonly log: vscode.LogOutputChannel) {
		currentScanner = this;
		this.disposables.push(
			this.diagnostics,
			vscode.languages.registerCodeActionsProvider({ scheme: 'file' }, new FixAction(), { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }),
			vscode.workspace.onDidSaveTextDocument(doc => cfg().get<boolean>('scanOnSave', false) && this.scanSecretsIn(doc)),
		);
	}

	lastScan(): { findings: number; engine: string; when: number } | undefined {
		return this.last && { findings: this.last.findings.length, engine: this.last.engine, when: this.last.when };
	}

	/** Scans the workspace; returns the findings and a summary. */
	async scan(token?: vscode.CancellationToken, progress?: (message: string) => void): Promise<{ findings: Finding[]; summary: string; engine: string }> {
		const folders = (vscode.workspace.workspaceFolders ?? []).filter(f => f.uri.scheme === 'file');
		if (!folders.length) {
			return { findings: [], summary: 'Open a folder to scan it.', engine: '' };
		}
		const minSeverity = cfg().get<FindingSeverity>('minSeverity', 'warning');
		const engineSetting = cfg().get<'auto' | 'opengrep' | 'secretsOnly'>('engine', 'auto');
		const findings: Finding[] = [];
		const engines: string[] = [];
		let note = '';
		if (engineSetting !== 'secretsOnly') {
			try {
				const opengrep = await this.tools.resolve('opengrep');
				const rules = await this.tools.resolve('opengrep-rules');
				const root = path.dirname(rules.bins.root);
				const configs = RULE_FOLDERS.map(f => path.join(root, f)).filter(f => fs.existsSync(f));
				for (const folder of folders) {
					progress?.(`Scanning ${folder.name} with OpenGrep…`);
					const exclude = cfg().get<string[]>('exclude', []).flatMap(e => ['--exclude', e]);
					const r = await runTool(opengrep.bins.opengrep, ['scan', '--json', '--metrics=off', '--disable-version-check', '--timeout', '10', '--max-target-bytes', '1000000', ...exclude, ...configs.flatMap(c => ['--config', c]), folder.uri.fsPath], { timeoutMs: 15 * 60_000, maxOutputChars: 20_000_000, env: opengrep.env, token });
					const found = parseSemgrepJson(r.stdout).map(f => ({ ...f, file: path.isAbsolute(f.file) ? f.file : path.join(folder.uri.fsPath, f.file) }));
					if (!found.length && r.code !== 0 && r.code !== 1) {
						this.log.warn(`OpenGrep: ${r.stderr.slice(0, 500)}`);
					}
					findings.push(...found);
				}
				engines.push('OpenGrep');
			} catch (e) {
				if (e instanceof ToolMissingError) {
					note = `OpenGrep is not installed, so only secrets were checked. Install it for a full scan (${e.size ?? 'download'}).`;
				} else {
					note = `OpenGrep failed: ${e instanceof Error ? e.message : String(e)}`;
				}
			}
		}
		progress?.('Checking for secrets in code…');
		findings.push(...await this.scanSecrets(token));
		engines.push('Secret guard');
		const shown = filterFindings(findings, minSeverity);
		this.publish(shown);
		const engine = engines.join(' + ');
		this.last = { findings: shown, engine, when: Date.now() };
		return { findings: shown, summary: `${summarizeFindings(shown, engine)}${note ? `\n\n${note}` : ''}`, engine };
	}

	private async scanSecrets(token?: vscode.CancellationToken): Promise<Finding[]> {
		const files = await vscode.workspace.findFiles('**/*', SKIP_DIRS, 20_000, token);
		const out: Finding[] = [];
		for (const uri of files) {
			if (token?.isCancellationRequested) {
				break;
			}
			const name = uri.path.split('/').pop() ?? '';
			if (/\.(example|sample|template|lock)$/i.test(name) || /\.(png|jpe?g|gif|ico|pdf|zip|gz|exe|dll|so|dylib|woff2?|ttf|class|jar|pyc|wasm)$/i.test(name)) {
				continue;
			}
			try {
				const stat = fs.statSync(uri.fsPath);
				if (stat.size > 1024 * 1024) {
					continue;
				}
				const text = fs.readFileSync(uri.fsPath, 'utf8');
				if (text.includes('\0')) {
					continue;
				}
				for (const s of findSecrets(text)) {
					out.push(secretFinding(uri.fsPath, text, s.index, s.length, s.kind));
				}
			} catch {
				// unreadable file
			}
		}
		return out;
	}

	private scanSecretsIn(doc: vscode.TextDocument): void {
		if (doc.uri.scheme !== 'file') {
			return;
		}
		const text = doc.getText();
		const secrets = findSecrets(text).map(s => secretFinding(doc.uri.fsPath, text, s.index, s.length, s.kind));
		const others = (this.diagnostics.get(doc.uri) ?? []).filter(d => d.source !== 'LocalCode Secrets');
		this.diagnostics.set(doc.uri, [...others, ...secrets.map(toDiagnostic)]);
	}

	private publish(findings: readonly Finding[]): void {
		this.diagnostics.clear();
		const byFile = new Map<string, vscode.Diagnostic[]>();
		for (const f of findings) {
			byFile.set(f.file, [...(byFile.get(f.file) ?? []), toDiagnostic(f)]);
		}
		for (const [file, diags] of byFile) {
			this.diagnostics.set(vscode.Uri.file(file), diags);
		}
	}

	clear(): void {
		this.diagnostics.clear();
	}

	dispose(): void {
		this.disposables.forEach(d => d.dispose());
		if (currentScanner === this) {
			currentScanner = undefined;
		}
	}
}

function toDiagnostic(f: Finding): vscode.Diagnostic {
	const range = new vscode.Range(Math.max(0, f.line - 1), Math.max(0, f.column - 1), Math.max(0, f.endLine - 1), Math.max(0, f.endColumn - 1));
	const d = new vscode.Diagnostic(range, f.message || f.ruleId, f.severity === 'error' ? vscode.DiagnosticSeverity.Error : f.severity === 'warning' ? vscode.DiagnosticSeverity.Warning : vscode.DiagnosticSeverity.Information);
	d.source = f.source === 'Secrets' ? 'LocalCode Secrets' : 'OpenGrep';
	d.code = f.url ? { value: f.cwe ?? f.ruleId, target: vscode.Uri.parse(f.url) } : f.cwe ?? f.ruleId;
	return d;
}

/** "Fix with LocalCode" on a security finding: opens the agent with the finding. */
class FixAction implements vscode.CodeActionProvider {
	provideCodeActions(document: vscode.TextDocument, _range: vscode.Range, context: vscode.CodeActionContext): vscode.CodeAction[] {
		return context.diagnostics.filter(d => d.source === 'OpenGrep' || d.source === 'LocalCode Secrets').map(d => {
			const action = new vscode.CodeAction('Fix with LocalCode', vscode.CodeActionKind.QuickFix);
			const where = `${vscode.workspace.asRelativePath(document.uri)}:${d.range.start.line + 1}`;
			action.command = { command: 'workbench.action.chat.open', title: 'Fix with LocalCode', arguments: [{ query: `/fix Security finding at ${where}: ${d.message}`, attachFiles: [document.uri] }] };
			action.diagnostics = [d];
			return action;
		});
	}
}

/** "LocalCode: Scan for Security Problems". */
export async function runSecurityScanCommand(scanner: SecurityScanner, tools: ReToolManager): Promise<void> {
	const result = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Security scan', cancellable: true }, (progress, token) => scanner.scan(token, message => progress.report({ message })));
	const showProblems = 'Show Problems';
	const install = 'Install OpenGrep';
	const status = await tools.getStatus('opengrep');
	const actions = [showProblems, ...(status.state === 'missing' ? [install] : [])];
	const choice = await vscode.window.showInformationMessage(result.findings.length ? `Security scan: ${result.findings.length} findings (${result.engine}).` : `Security scan: no problems found (${result.engine}).`, ...actions);
	if (choice === showProblems) {
		await vscode.commands.executeCommand('workbench.actions.view.problems');
	} else if (choice === install) {
		if (await tools.install('opengrep')) {
			await runSecurityScanCommand(scanner, tools);
		}
	}
}
