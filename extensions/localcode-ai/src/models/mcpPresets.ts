/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Ready-made MCP server setups for reverse-engineering tools (no vscode import).

export interface McpServerConfig {
	readonly name: string;
	readonly type: 'stdio';
	readonly command: string;
	readonly args: string[];
}

export interface McpPreset {
	readonly id: 'radare2' | 'ghidra' | 'ida';
	readonly label: string;
	readonly summary: string;
	readonly homepage: string;
	/** Free and open source, or needs a paid product. */
	readonly free: boolean;
	/** Programs that must be on the PATH (any one of each group). */
	readonly needs: readonly (readonly string[])[];
	/** Steps the user does once, in plain words. */
	readonly steps: readonly string[];
	/** Whether a file the user picks is needed (GhidraMCP's bridge script). */
	readonly needsBridgeFile?: boolean;
}

export const MCP_PRESETS: readonly McpPreset[] = [
	{
		id: 'radare2',
		label: 'radare2 (r2mcp)',
		summary: 'Free disassembler and debugger framework; the agent can analyze, disassemble and decompile binaries through it.',
		homepage: 'https://github.com/radareorg/radare2-mcp',
		free: true,
		needs: [['r2', 'radare2'], ['r2pm']],
		steps: [
			'Install radare2 (macOS: brew install radare2; Windows: the zip from github.com/radareorg/radare2/releases, added to PATH).',
			'In a terminal, install the MCP server: r2pm -ci r2mcp',
		],
	},
	{
		id: 'ghidra',
		label: 'Ghidra (GhidraMCP)',
		summary: 'The NSA\'s free reverse-engineering suite; the agent can list functions, decompile, rename and comment in the program you have open in Ghidra.',
		homepage: 'https://github.com/LaurieWired/GhidraMCP',
		free: true,
		needs: [['python3', 'python', 'py']],
		needsBridgeFile: true,
		steps: [
			'Install Java 21 and Ghidra (ghidra-sre.org).',
			'Download GhidraMCP from its releases page; in Ghidra choose File → Install Extensions, add the zip, restart, and enable it under File → Configure → Developer.',
			'Install the Python packages: pip install mcp requests',
			'Choose bridge_mcp_ghidra.py from the GhidraMCP download when LocalCode asks for it.',
			'Keep Ghidra open with a program loaded while you chat.',
		],
	},
	{
		id: 'ida',
		label: 'IDA Pro (ida-pro-mcp)',
		summary: 'Connects the agent to IDA Pro: decompile, list functions, rename and comment in the database you have open.',
		homepage: 'https://github.com/mrexodia/ida-pro-mcp',
		free: false,
		needs: [['ida-pro-mcp', 'uvx']],
		steps: [
			'Requires IDA Pro (paid) with the Hex-Rays decompiler for decompiling.',
			'Install the server: pip install ida-pro-mcp, then run ida-pro-mcp --install to add the IDA plugin.',
			'Open your database in IDA and start the plugin (Edit → Plugins → MCP).',
		],
	},
];

/** The MCP server definition for a preset, from what was found on the computer. */
export function presetServer(preset: McpPreset, found: { readonly [bin: string]: string | undefined }, bridgeFile?: string): McpServerConfig | undefined {
	switch (preset.id) {
		case 'radare2':
			return found.r2pm ? { name: 'radare2', type: 'stdio', command: found.r2pm, args: ['-r', 'r2mcp'] } : undefined;
		case 'ghidra': {
			const python = found.python3 ?? found.python ?? found.py;
			return python && bridgeFile ? { name: 'ghidra', type: 'stdio', command: python, args: [bridgeFile, '--ghidra-server', 'http://127.0.0.1:8080/'] } : undefined;
		}
		case 'ida':
			return found['ida-pro-mcp'] ? { name: 'ida-pro', type: 'stdio', command: found['ida-pro-mcp'], args: [] }
				: found.uvx ? { name: 'ida-pro', type: 'stdio', command: found.uvx, args: ['ida-pro-mcp'] } : undefined;
	}
}

/** Which of a preset's requirement groups are missing. */
export function missingRequirements(preset: McpPreset, found: { readonly [bin: string]: string | undefined }): string[] {
	return preset.needs.filter(group => !group.some(bin => found[bin])).map(group => group.join(' or '));
}

/** The query of a `<scheme>:mcp/install?…` link; the editor shows its own Install page for it. */
export function installQuery(server: McpServerConfig): string {
	return encodeURIComponent(JSON.stringify({ name: server.name, type: server.type, command: server.command, args: server.args }));
}
