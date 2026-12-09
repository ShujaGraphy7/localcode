/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { extractStrings } from '../models/binary/strings';
import { formatInspection, formatScan, hexDump, inspectBinary } from '../models/binary/summary';
import { BINARY_EXTENSIONS, openBinary } from './binaryTools';

const SCHEME = 'localcode-re';
const HEX_PAGE = 64 * 1024;

/**
 * Read-only reports about binary files: `localcode-re:/<path>.txt?view=report` (overview, sections,
 * imports, exports, strings, embedded data) and `?view=hex&offset=N` (a 64 KB hex page).
 */
class BinaryReportProvider implements vscode.TextDocumentContentProvider {
	provideTextDocumentContent(uri: vscode.Uri): string {
		const params = new URLSearchParams(uri.query);
		const file = vscode.Uri.file(params.get('file') ?? '');
		const binary = openBinary(file);
		try {
			if (params.get('view') === 'hex') {
				const offset = Math.max(0, Math.min(Number(params.get('offset')) || 0, Math.max(0, binary.source.size - 1)));
				const length = Math.min(HEX_PAGE, binary.source.size - offset);
				const header = `Hex view of ${binary.name}: bytes ${offset}–${offset + length - 1} of ${binary.source.size}. Run "LocalCode: Show Binary as Hex" to go to another offset.\n\n`;
				return header + (length > 0 ? hexDump(binary.source.read(offset, length), offset) : '(empty)');
			}
			const inspection = inspectBinary(binary.source, binary.name);
			const strings = extractStrings(binary.source, { limit: 300 });
			return [
				formatInspection(inspection, 'all', 0, 500),
				'',
				`Strings (first ${strings.strings.length}${strings.more ? '; ask chat or use the binaryStrings tool for more' : ''}):`,
				...strings.strings.map(s => `  ${s.offset.toString(16).padStart(8, '0')} ${s.encoding === 'utf16' ? 'W ' : '  '}${s.text}`),
				'',
				formatScan(binary.source, inspection),
				'',
				'Ask about this file in chat with /re (attach it with the paperclip or drag it into the chat).',
			].join('\n');
		} finally {
			binary.close();
		}
	}
}

function reportUri(file: vscode.Uri, view: 'report' | 'hex', offset = 0): vscode.Uri {
	const name = file.path.split('/').pop() ?? 'binary';
	const query = new URLSearchParams({ file: file.fsPath, view, ...(view === 'hex' ? { offset: String(offset) } : {}) }).toString();
	return vscode.Uri.from({ scheme: SCHEME, path: `/${name}${view === 'hex' ? ` @${offset.toString(16)}` : ''}.txt`, query });
}

async function pickFile(arg: unknown): Promise<vscode.Uri | undefined> {
	if (arg instanceof vscode.Uri) {
		return arg;
	}
	const picked = await vscode.window.showOpenDialog({ canSelectMany: false, openLabel: 'Inspect', title: 'Inspect a binary file' });
	return picked?.[0];
}

export function registerInspectorView(): vscode.Disposable {
	return vscode.Disposable.from(
		vscode.workspace.registerTextDocumentContentProvider(SCHEME, new BinaryReportProvider()),
		vscode.commands.registerCommand('localcode.re.openBinary', async (arg?: unknown) => {
			const file = await pickFile(arg);
			if (!file) {
				return;
			}
			try {
				await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(reportUri(file, 'report')), { preview: false });
			} catch (e) {
				vscode.window.showErrorMessage(`Couldn't inspect ${file.path.split('/').pop()}: ${e instanceof Error ? e.message : String(e)}`);
			}
		}),
		vscode.commands.registerCommand('localcode.re.analyze', async (arg?: unknown) => {
			const file = await pickFile(arg);
			if (file) {
				await vscode.commands.executeCommand('workbench.action.chat.open', { query: '/re What does this program do? ', isPartialQuery: true, attachFiles: [file] });
			}
		}),
		vscode.commands.registerCommand('localcode.re.showHex', async (arg?: unknown, offsetArg?: unknown) => {
			const file = await pickFile(arg);
			if (!file) {
				return;
			}
			let offset = typeof offsetArg === 'number' ? offsetArg : undefined;
			if (offset === undefined) {
				const typed = await vscode.window.showInputBox({ title: 'Show binary as hex', prompt: 'Offset to start at (decimal, or hex like 0x4000)', value: '0', validateInput: v => /^(0x[0-9a-f]+|\d+)$/i.test(v.trim()) ? undefined : 'Enter a number like 4096 or 0x1000' });
				if (typed === undefined) {
					return;
				}
				offset = Number(typed.trim());
			}
			try {
				await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(reportUri(file, 'hex', offset)), { preview: false });
			} catch (e) {
				vscode.window.showErrorMessage(`Couldn't read ${file.path.split('/').pop()}: ${e instanceof Error ? e.message : String(e)}`);
			}
		}),
	);
}

/** For the Explorer menu `when` clause: the extensions treated as binaries. */
export const EXPLORER_BINARY_PATTERN = BINARY_EXTENSIONS.source;
