/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';

const MAX_FILE_CHARS = 60_000;
const MAX_SEARCH_FILES = 3000;
const MAX_MATCHES = 80;
export const EXCLUDE = '{**/node_modules/**,**/.git/**,**/dist/**,**/out/**,**/build/**,**/.next/**,**/target/**,**/*.min.js,**/*.map,**/*.lock,**/package-lock.json}';

/** Resolves a model-supplied path to a URI inside the workspace, or throws a readable error. */
export function resolveWorkspacePath(p: string): vscode.Uri {
	const folders = vscode.workspace.workspaceFolders;
	if (!folders?.length) {
		throw new Error('No folder is open. Open a folder (File > Open Folder) to let the agent work with files.');
	}
	const cleaned = p.trim().replace(/^["'`]|["'`]$/g, '');
	if (cleaned.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(cleaned)) {
		const uri = vscode.Uri.file(cleaned);
		if (!folders.some(f => isInside(uri, f.uri))) {
			throw new Error(`Path ${cleaned} is outside the workspace.`);
		}
		return uri;
	}
	// Models on Windows often write "src\\app.js"; URIs need forward slashes.
	const rel = cleaned.replace(/\\/g, '/').replace(/^\.\/?/, '');
	// Allow "folderName/..." to address a specific root in multi-root workspaces
	const [first, ...rest] = rel.split('/');
	const named = folders.find(f => f.name === first);
	if (named && folders.length > 1) {
		return vscode.Uri.joinPath(named.uri, ...rest);
	}
	const uri = rel ? vscode.Uri.joinPath(folders[0].uri, rel) : folders[0].uri;
	if (!isInside(uri, folders[0].uri)) {
		throw new Error(`Path ${cleaned} is outside the workspace.`);
	}
	return uri;
}

function isInside(uri: vscode.Uri, folder: vscode.Uri): boolean {
	// Windows and macOS file systems are usually case-insensitive; compare accordingly.
	const fold = (s: string) => (process.platform === 'linux' ? s : s.toLowerCase()).replace(/\/+$/, '');
	const a = fold(uri.path);
	const b = fold(folder.path);
	return uri.scheme === folder.scheme && (a === b || a.startsWith(b + '/'));
}

export function displayPath(uri: vscode.Uri): string {
	return vscode.workspace.asRelativePath(uri, (vscode.workspace.workspaceFolders?.length ?? 0) > 1);
}

/** Reads a file, preferring the open (possibly unsaved or agent-edited) document. */
export async function readText(uri: vscode.Uri): Promise<string> {
	const open = vscode.workspace.textDocuments.find(d => d.uri.toString() === uri.toString());
	if (open) {
		return open.getText();
	}
	const doc = await vscode.workspace.openTextDocument(uri);
	return doc.getText();
}

const text = (s: string) => new vscode.LanguageModelToolResult([new vscode.LanguageModelTextPart(s)]);

class ReadFileTool implements vscode.LanguageModelTool<{ path: string; startLine?: number; endLine?: number }> {
	prepareInvocation(options: vscode.LanguageModelToolInvocationPrepareOptions<{ path: string }>) {
		return { invocationMessage: `Reading ${options.input.path}` };
	}
	async invoke(options: vscode.LanguageModelToolInvocationOptions<{ path: string; startLine?: number; endLine?: number }>) {
		const uri = resolveWorkspacePath(options.input.path);
		const content = await readText(uri);
		const lines = content.split('\n');
		const start = Math.max(1, options.input.startLine ?? 1);
		const end = Math.min(lines.length, options.input.endLine ?? lines.length);
		let body = lines.slice(start - 1, end).map((l, i) => `${start + i}: ${l}`).join('\n');
		let note = '';
		if (body.length > MAX_FILE_CHARS) {
			body = body.slice(0, MAX_FILE_CHARS);
			note = `\n[truncated — file has ${lines.length} lines; request a smaller startLine/endLine range]`;
		}
		return text(`File: ${displayPath(uri)} (lines ${start}-${end} of ${lines.length})\n${body}${note}`);
	}
}

const MAX_BATCH_FILES = 8;
const MAX_BATCH_CHARS = 16_000;

/** Reads several files in one call; each is capped so one big file can't crowd out the others. */
class ReadFilesTool implements vscode.LanguageModelTool<{ paths: string[] }> {
	prepareInvocation(options: vscode.LanguageModelToolInvocationPrepareOptions<{ paths: string[] }>) {
		const paths = Array.isArray(options.input.paths) ? options.input.paths : [];
		return { invocationMessage: `Reading ${paths.slice(0, MAX_BATCH_FILES).join(', ')}` };
	}
	async invoke(options: vscode.LanguageModelToolInvocationOptions<{ paths: string[] }>) {
		const paths = (Array.isArray(options.input.paths) ? options.input.paths : [String(options.input.paths ?? '')]).filter(p => typeof p === 'string' && p.trim());
		if (!paths.length) {
			return text('Error: give at least one path in "paths".');
		}
		const each = Math.floor(MAX_BATCH_CHARS / Math.min(paths.length, MAX_BATCH_FILES));
		const parts = await Promise.all(paths.slice(0, MAX_BATCH_FILES).map(async p => {
			try {
				const uri = resolveWorkspacePath(p);
				const lines = (await readText(uri)).split('\n');
				let body = lines.map((l, i) => `${i + 1}: ${l}`).join('\n');
				const cut = body.length > each;
				if (cut) {
					body = body.slice(0, each);
				}
				return `File: ${displayPath(uri)} (${lines.length} lines)\n${body}${cut ? `\n[truncated — use localcode_readFile with startLine/endLine for the rest]` : ''}`;
			} catch (e) {
				return `File: ${p}\nError: ${e instanceof Error ? e.message : String(e)}`;
			}
		}));
		const skipped = paths.length > MAX_BATCH_FILES ? `\n[only the first ${MAX_BATCH_FILES} files were read; ask again for ${paths.slice(MAX_BATCH_FILES).join(', ')}]` : '';
		return text(parts.join('\n\n') + skipped);
	}
}

class ListDirTool implements vscode.LanguageModelTool<{ path: string }> {
	prepareInvocation(options: vscode.LanguageModelToolInvocationPrepareOptions<{ path: string }>) {
		return { invocationMessage: `Listing ${options.input.path || '.'}` };
	}
	async invoke(options: vscode.LanguageModelToolInvocationOptions<{ path: string }>) {
		const uri = resolveWorkspacePath(options.input.path || '.');
		const entries = await vscode.workspace.fs.readDirectory(uri);
		const hidden = new Set(['.git', 'node_modules', '.DS_Store']);
		const lines = entries
			.filter(([name]) => !hidden.has(name))
			.sort((a, b) => (b[1] & vscode.FileType.Directory) - (a[1] & vscode.FileType.Directory) || a[0].localeCompare(b[0]))
			.map(([name, type]) => (type & vscode.FileType.Directory ? `${name}/` : name));
		return text(`${displayPath(uri) || '.'}:\n${lines.join('\n') || '(empty)'}`);
	}
}

class FindFilesTool implements vscode.LanguageModelTool<{ pattern: string }> {
	prepareInvocation(options: vscode.LanguageModelToolInvocationPrepareOptions<{ pattern: string }>) {
		return { invocationMessage: `Finding files matching ${options.input.pattern}` };
	}
	async invoke(options: vscode.LanguageModelToolInvocationOptions<{ pattern: string }>, token: vscode.CancellationToken) {
		let pattern = options.input.pattern.trim();
		if (!pattern.includes('/') && !pattern.startsWith('**')) {
			pattern = `**/${pattern}`;
		}
		const files = await vscode.workspace.findFiles(pattern, EXCLUDE, 200, token);
		return text(files.length ? files.map(displayPath).sort().join('\n') : `No files match ${pattern}`);
	}
}

class SearchTextTool implements vscode.LanguageModelTool<{ query: string; isRegex?: boolean; include?: string }> {
	prepareInvocation(options: vscode.LanguageModelToolInvocationPrepareOptions<{ query: string }>) {
		return { invocationMessage: `Searching for "${options.input.query}"` };
	}
	async invoke(options: vscode.LanguageModelToolInvocationOptions<{ query: string; isRegex?: boolean; include?: string }>, token: vscode.CancellationToken) {
		const { query, isRegex, include } = options.input;
		let re: RegExp;
		try {
			re = new RegExp(isRegex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
		} catch (e) {
			return text(`Invalid regular expression: ${e instanceof Error ? e.message : e}`);
		}
		const files = await vscode.workspace.findFiles(include || '**/*', EXCLUDE, MAX_SEARCH_FILES, token);
		const matches: string[] = [];
		for (const file of files) {
			if (token.isCancellationRequested || matches.length >= MAX_MATCHES) {
				break;
			}
			let content: string;
			try {
				const bytes = await vscode.workspace.fs.readFile(file);
				if (bytes.byteLength > 1_000_000 || bytes.subarray(0, 1000).includes(0)) {
					continue; // skip large and binary files
				}
				content = new TextDecoder().decode(bytes);
			} catch {
				continue;
			}
			const lines = content.split('\n');
			for (let i = 0; i < lines.length && matches.length < MAX_MATCHES; i++) {
				if (re.test(lines[i])) {
					matches.push(`${displayPath(file)}:${i + 1}: ${lines[i].trim().slice(0, 200)}`);
				}
			}
		}
		return text(matches.length ? matches.join('\n') + (matches.length >= MAX_MATCHES ? '\n[more matches omitted — refine the query]' : '') : `No matches for "${query}"`);
	}
}

export function registerWorkspaceTools(): vscode.Disposable {
	return vscode.Disposable.from(
		vscode.lm.registerTool('localcode_readFile', new ReadFileTool()),
		vscode.lm.registerTool('localcode_readFiles', new ReadFilesTool()),
		vscode.lm.registerTool('localcode_listDir', new ListDirTool()),
		vscode.lm.registerTool('localcode_findFiles', new FindFilesTool()),
		vscode.lm.registerTool('localcode_searchText', new SearchTextTool()),
	);
}

export const READ_ONLY_TOOL_NAMES = ['localcode_readFile', 'localcode_readFiles', 'localcode_listDir', 'localcode_findFiles', 'localcode_searchText'];
