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

/** Problems panel `source` of each kind of finding. */
const DIAGNOSTIC_SOURCES: Readonly<Record<Finding['source'], string>> = { OpenGrep: 'OpenGrep', Secrets: 'LocalCode Secrets' };
/** Diagnostics that offer "Fix with LocalCode". */
const FIXABLE_SOURCES: ReadonlySet<string> = new Set(Object.values(DIAGNOSTIC_SOURCES));

/** Options for {@link SecurityScanner.collect}. */
export interface ICollectOptions {
	readonly token?: vscode.CancellationToken;
	/** Stop by this time (`Date.now()` milliseconds). */
	readonly deadline?: number;
	/** Keep only findings at or above this severity (default: all). */
	readonly minSeverity?: FindingSeverity;
	/** Ignore `nosemgrep` comments in the scanned code. */
	readonly disableNosem?: boolean;
	/** Also look for secrets (default true). */
	readonly secrets?: boolean;
	/** Default: the `localcode.security.engine` setting. */
	readonly engine?: 'auto' | 'opengrep' | 'secretsOnly';
	/** Glob patterns OpenGrep skips; default: the `localcode.security.exclude` setting. */
	readonly exclude?: readonly string[];
	readonly progress?: (message: string) => void;
}

/** What {@link SecurityScanner.collect} found. */
export interface ICollectResult {
	readonly findings: Finding[];
	/** Engines that ran, e.g. "OpenGrep + Secret guard". */
	readonly engine: string;
	/** Why the scan was partial (OpenGrep missing, failed or out of time), or ''. */
	readonly note: string;
	/** OpenGrep is not installed. */
	readonly missing?: true;
}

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

	/** Scans the workspace, shows the findings in the Problems panel and returns them with a summary. */
	async scan(token?: vscode.CancellationToken, progress?: (message: string) => void): Promise<{ findings: Finding[]; summary: string; engine: string }> {
		const folders = (vscode.workspace.workspaceFolders ?? []).filter(f => f.uri.scheme === 'file');
		if (!folders.length) {
			return { findings: [], summary: 'Open a folder to scan it.', engine: '' };
		}
		const result = await this.collect(folders, { token, progress, minSeverity: cfg().get<FindingSeverity>('minSeverity', 'warning') });
		this.publish(result.findings);
		this.last = { findings: result.findings, engine: result.engine, when: Date.now() };
		return { findings: result.findings, summary: `${summarizeFindings(result.findings, result.engine)}${result.note ? `\n\n${result.note}` : ''}`, engine: result.engine };
	}

	/**
	 * Finds security bugs (OpenGrep, when installed) and secrets in `folders` without showing them
	 * anywhere. Findings carry absolute file paths. Stops at `deadline` (a `Date.now()` time) or on
	 * cancellation with what it has.
	 */
	async collect(folders: readonly { readonly uri: vscode.Uri; readonly name: string }[], options: ICollectOptions = {}): Promise<ICollectResult> {
		const { token, progress, deadline } = options;
		const engineSetting = options.engine ?? cfg().get<'auto' | 'opengrep' | 'secretsOnly'>('engine', 'auto');
		const excludes = options.exclude ?? cfg().get<string[]>('exclude', []);
		const remaining = () => deadline === undefined ? 15 * 60_000 : deadline - Date.now();
		const findings: Finding[] = [];
		const engines: string[] = [];
		let note = '';
		let missing = false;
		if (engineSetting !== 'secretsOnly') {
			try {
				const opengrep = await this.tools.resolve('opengrep');
				const rules = await this.tools.resolve('opengrep-rules');
				const root = path.dirname(rules.bins.root);
				const configs = RULE_FOLDERS.map(f => path.join(root, f)).filter(f => fs.existsSync(f));
				let timedOut = false;
				for (const folder of folders) {
					if (token?.isCancellationRequested || remaining() < 1000) {
						timedOut = remaining() < 1000;
						break;
					}
					progress?.(`Scanning ${folder.name} with OpenGrep…`);
					const exclude = excludes.flatMap(e => ['--exclude', e]);
					// `--disable-nosem`: a project can't hide code from the scan with `nosemgrep` comments.
					const flags = ['scan', '--json', '--metrics=off', '--disable-version-check', ...(options.disableNosem ? ['--disable-nosem'] : []), '--timeout', '10', '--max-target-bytes', '1000000'];
					const r = await runTool(opengrep.bins.opengrep, [...flags, ...exclude, ...configs.flatMap(c => ['--config', c]), folder.uri.fsPath], { timeoutMs: Math.max(1000, remaining()), maxOutputChars: 20_000_000, env: opengrep.env, token });
					const found = parseSemgrepJson(r.stdout).map(f => ({ ...f, file: path.isAbsolute(f.file) ? f.file : path.join(folder.uri.fsPath, f.file) }));
					if (!found.length && r.code !== 0 && r.code !== 1) {
						this.log.warn(`OpenGrep: ${r.stderr.slice(0, 500)}`);
					}
					findings.push(...found);
				}
				engines.push('OpenGrep');
				if (timedOut) {
					note = 'OpenGrep stopped at the time limit, so not every file was checked.';
				}
			} catch (e) {
				if (e instanceof ToolMissingError) {
					missing = true;
					note = `OpenGrep is not installed, so only secrets were checked. Install it for a full scan (${e.size ?? 'download'}).`;
				} else {
					note = `OpenGrep failed: ${e instanceof Error ? e.message : String(e)}`;
				}
			}
		}
		if (options.secrets !== false) {
			progress?.('Checking for secrets in code…');
			findings.push(...await this.scanSecrets(folders, token, deadline));
			engines.push('Secret guard');
		}
		return {
			findings: options.minSeverity ? filterFindings(findings, options.minSeverity) : findings,
			engine: engines.join(' + '),
			note,
			...(missing ? { missing } : {}),
		};
	}

	private async scanSecrets(folders: readonly { readonly uri: vscode.Uri }[], token?: vscode.CancellationToken, deadline?: number): Promise<Finding[]> {
		const out: Finding[] = [];
		for (const folder of folders) {
			const files = await vscode.workspace.findFiles(new vscode.RelativePattern(folder.uri, '**/*'), SKIP_DIRS, 20_000, token);
			for (const uri of files) {
				if (token?.isCancellationRequested || (deadline !== undefined && Date.now() > deadline)) {
					return out;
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
		}
		return out;
	}

	private scanSecretsIn(doc: vscode.TextDocument): void {
		if (doc.uri.scheme !== 'file') {
			return;
		}
		const text = doc.getText();
		const secrets = findSecrets(text).map(s => secretFinding(doc.uri.fsPath, text, s.index, s.length, s.kind));
		const others = (this.diagnostics.get(doc.uri) ?? []).filter(d => d.source !== DIAGNOSTIC_SOURCES.Secrets);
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
	d.source = DIAGNOSTIC_SOURCES[f.source];
	d.code = f.url ? { value: f.cwe ?? f.ruleId, target: vscode.Uri.parse(f.url) } : f.cwe ?? f.ruleId;
	return d;
}

/** "Fix with LocalCode" on a security finding: opens the agent with the finding. */
class FixAction implements vscode.CodeActionProvider {
	provideCodeActions(document: vscode.TextDocument, _range: vscode.Range, context: vscode.CodeActionContext): vscode.CodeAction[] {
		return context.diagnostics.filter(d => d.source !== undefined && FIXABLE_SOURCES.has(d.source)).map(d => {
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
