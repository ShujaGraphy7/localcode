/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { MCP_PRESETS, McpPreset, installQuery, missingRequirements, presetServer } from './models/mcpPresets';
import { findOnPath } from './re/toolManager';

/** Programs a preset needs, found on the PATH. */
function detect(preset: McpPreset): Record<string, string | undefined> {
	const found: Record<string, string | undefined> = {};
	for (const group of preset.needs) {
		for (const bin of group) {
			found[bin] = findOnPath(bin)[0];
		}
	}
	return found;
}

/** Whether a preset's MCP server already provides tools in this window. */
function connected(preset: McpPreset): boolean {
	const names = preset.id === 'ida' ? ['ida-pro', 'ida'] : [preset.id];
	return vscode.lm.tools.some(t => t.source instanceof vscode.LanguageModelToolMCPSource && names.some(n => t.source instanceof vscode.LanguageModelToolMCPSource && (t.source.label.toLowerCase().includes(n) || t.source.name.toLowerCase().includes(n))));
}

/**
 * "LocalCode: Add Reverse Engineering Tools (MCP)": checks what each preset needs, explains the
 * steps the user does once, and opens the editor's own MCP install page, which writes the user's
 * MCP configuration (LocalCode does not edit it itself).
 */
export async function showMcpPresets(): Promise<void> {
	const items = MCP_PRESETS.map(preset => {
		const found = detect(preset);
		const missing = missingRequirements(preset, found);
		const isConnected = connected(preset);
		return {
			label: `${isConnected ? '$(pass-filled)' : missing.length ? '$(circle-large-outline)' : '$(add)'} ${preset.label}`,
			description: `${preset.free ? 'free' : 'needs IDA Pro (paid)'}${isConnected ? ' · connected' : missing.length ? ` · needs ${missing.join(', ')}` : ' · ready to add'}`,
			detail: preset.summary,
			preset,
			found,
			missing,
		};
	});
	const picked = await vscode.window.showQuickPick(items, { title: 'Reverse-engineering tools for the agent (MCP)', placeHolder: 'Choose a tool to connect. The agent then uses it in agent mode and /re.' });
	if (!picked) {
		return;
	}
	const { preset, found, missing } = picked;
	const steps = preset.steps.map((s, i) => `${i + 1}. ${s}`).join('\n');
	if (missing.length) {
		const open = 'Open Instructions';
		if (await vscode.window.showInformationMessage(`${preset.label} needs ${missing.join(' and ')} first.`, { modal: true, detail: `${steps}\n\nThen choose this again.` }, open) === open) {
			await vscode.env.openExternal(vscode.Uri.parse(preset.homepage));
		}
		return;
	}
	let bridge: string | undefined;
	if (preset.needsBridgeFile) {
		const go = 'Choose bridge_mcp_ghidra.py…';
		if (await vscode.window.showInformationMessage(`Set up ${preset.label}`, { modal: true, detail: steps }, go) !== go) {
			return;
		}
		const file = await vscode.window.showOpenDialog({ canSelectMany: false, filters: { Python: ['py'] }, openLabel: 'Use This Bridge', title: 'Choose bridge_mcp_ghidra.py from the GhidraMCP download' });
		if (!file?.[0]) {
			return;
		}
		bridge = file[0].fsPath;
	}
	const server = presetServer(preset, found, bridge);
	if (!server) {
		vscode.window.showErrorMessage(`Couldn't set up ${preset.label}.`);
		return;
	}
	// The editor shows the server with an Install button and asks to trust it on first start.
	await vscode.env.openExternal(vscode.Uri.parse(`${vscode.env.uriScheme}:mcp/install?${installQuery(server)}`));
	vscode.window.showInformationMessage(`Click Install on the ${server.name} MCP server page. ${preset.id === 'radare2' ? '' : 'Keep the program open while you chat. '}Then use it in agent mode or with /re.`);
}
