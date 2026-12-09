/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { isNodeScriptPath } from './spawnPolicy';

/**
 * The manifest of reverse-engineering tools LocalCode can download (`re-tools.json`): pinned
 * versions, per-platform download URLs with hashes, and where the programs are inside each archive.
 */

export type PlatformKey = 'darwin-arm64' | 'darwin-x64' | 'win32-x64';
export type ArchiveKind = 'zip' | 'tar.gz' | 'tar.xz' | 'pkg' | 'file';
export type ToolGroup = 'disassembler' | 'decompiler' | 'triage' | 'dynamic' | 'security' | 'runtime' | 'rules';

export interface ToolAsset {
	readonly url: string;
	readonly sha256?: string;
	readonly sha512?: string;
	readonly size: number;
	readonly archive: ArchiveKind;
	/** Leading folders to remove from archive paths. */
	readonly strip?: number;
	/** For `pkg`: the folder inside the payload to keep (e.g. `usr/local`). */
	readonly payload?: string;
	/** For `file`: the name to save the download as. */
	readonly fileName?: string;
}

export interface ToolDetect {
	readonly bin: string;
	readonly args: readonly string[];
	/** First capture group is the version. */
	readonly regex: string;
	readonly min: string;
}

export interface ToolEntry {
	readonly label: string;
	readonly version: string;
	readonly license: string;
	readonly homepage: string;
	readonly group: ToolGroup;
	readonly description: string;
	readonly dependsOn?: readonly string[];
	/** Program (or file) names to their path inside the installed folder, per OS. */
	readonly bins: Readonly<Record<string, Readonly<Partial<Record<'darwin' | 'win32', string>>>>>;
	/**
	 * `node`: the programs are JavaScript files run with LocalCode's own Node runtime
	 * (`ELECTRON_RUN_AS_NODE`), never a system `node` or a shell. Only for the downloaded copy; a copy
	 * found on the PATH runs as a normal program.
	 */
	readonly runWith?: 'node';
	/** Extra environment variables when running the tool; `{dir}` is the install folder. */
	readonly env?: Readonly<Record<string, string>>;
	/** How to recognize a copy already installed on the computer (on the PATH). */
	readonly detect?: ToolDetect;
	readonly assets: Readonly<Partial<Record<PlatformKey, ToolAsset>>>;
	/** Why there is no download for a platform. */
	readonly unavailable?: Readonly<Partial<Record<PlatformKey, string>>>;
	/** The Intel Mac build also runs on Apple silicon through Rosetta 2. */
	readonly rosetta?: boolean;
	readonly postInstall?: readonly ('clearQuarantine' | 'chmod')[];
}

export interface ToolManifest {
	readonly version: 1;
	readonly tools: Readonly<Record<string, ToolEntry>>;
}

/** Hosts downloads may come from (plus a mirror the user configures). */
export const DOWNLOAD_HOSTS = ['github.com', 'codeload.github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com', 'api.nuget.org', 'builds.dotnet.microsoft.com'];

export function platformKey(platform: string, arch: string): PlatformKey | undefined {
	if (platform === 'darwin' && (arch === 'arm64' || arch === 'x64')) {
		return `darwin-${arch}`;
	}
	if (platform === 'win32' && arch === 'x64') {
		return 'win32-x64';
	}
	return undefined;
}

export type AssetChoice =
	| { readonly kind: 'asset'; readonly asset: ToolAsset; readonly key: PlatformKey; readonly viaRosetta: boolean }
	| { readonly kind: 'unavailable'; readonly reason: string; readonly needsRosetta?: boolean };

/** The download for this computer; Intel Mac builds on Apple silicon need Rosetta 2. */
export function selectAsset(tool: ToolEntry, key: PlatformKey | undefined, rosettaInstalled: boolean): AssetChoice {
	if (!key) {
		return { kind: 'unavailable', reason: 'Not available for this kind of computer.' };
	}
	const direct = tool.assets[key];
	if (direct) {
		return { kind: 'asset', asset: direct, key, viaRosetta: false };
	}
	if (key === 'darwin-arm64' && tool.rosetta && tool.assets['darwin-x64']) {
		return rosettaInstalled
			? { kind: 'asset', asset: tool.assets['darwin-x64'], key: 'darwin-x64', viaRosetta: true }
			: { kind: 'unavailable', reason: 'Needs Rosetta 2 on Apple silicon. Install it by running "softwareupdate --install-rosetta" in Terminal, then try again.', needsRosetta: true };
	}
	return { kind: 'unavailable', reason: tool.unavailable?.[key] ?? 'No download for this computer.' };
}

/** Problems with a manifest (empty when it is valid). */
export function validateManifest(manifest: ToolManifest): string[] {
	const problems: string[] = [];
	const keys: PlatformKey[] = ['darwin-arm64', 'darwin-x64', 'win32-x64'];
	if (manifest.version !== 1) {
		problems.push('manifest version must be 1');
	}
	for (const [id, tool] of Object.entries(manifest.tools)) {
		if (!/^[a-z0-9-]+$/.test(id)) {
			problems.push(`${id}: bad id`);
		}
		for (const dep of tool.dependsOn ?? []) {
			if (!manifest.tools[dep]) {
				problems.push(`${id}: depends on unknown tool ${dep}`);
			}
			if (manifest.tools[dep]?.dependsOn?.includes(id)) {
				problems.push(`${id}: circular dependency with ${dep}`);
			}
		}
		if (tool.runWith !== undefined && tool.runWith !== 'node') {
			problems.push(`${id}: unknown runWith ${String(tool.runWith)}`);
		}
		for (const [bin, paths] of Object.entries(tool.bins)) {
			for (const binPath of Object.values(paths)) {
				if (!binPath) {
					continue;
				}
				const problem = /^([/\\]|[a-zA-Z]:)/.test(binPath) || binPath.split(/[/\\]/).includes('..') ? `${id}: bin ${bin} must be a path inside the tool's folder`
					: tool.runWith === 'node' && !isNodeScriptPath(binPath) ? `${id}: bin ${bin} must be a .cjs, .mjs or .js file to run with Node`
						: tool.runWith !== 'node' && isNodeScriptPath(binPath) ? `${id}: bin ${bin} is a script; set runWith to "node"`
							: undefined;
				if (problem && !problems.includes(problem)) {
					problems.push(problem);
				}
			}
		}
		for (const key of keys) {
			const asset = tool.assets[key];
			const coveredByRosetta = key === 'darwin-arm64' && tool.rosetta && tool.assets['darwin-x64'];
			if (!asset && !coveredByRosetta && !tool.unavailable?.[key]) {
				problems.push(`${id}: no asset or reason for ${key}`);
			}
			if (!asset) {
				continue;
			}
			let host = '';
			try {
				const url = new URL(asset.url);
				host = url.hostname;
				if (url.protocol !== 'https:') {
					problems.push(`${id} ${key}: not HTTPS`);
				}
			} catch {
				problems.push(`${id} ${key}: bad URL`);
			}
			if (host && !DOWNLOAD_HOSTS.includes(host)) {
				problems.push(`${id} ${key}: host ${host} is not allowed`);
			}
			if (!(asset.sha256 && /^[0-9a-f]{64}$/.test(asset.sha256)) && !(asset.sha512 && /^[0-9a-f]{128}$/.test(asset.sha512))) {
				problems.push(`${id} ${key}: needs a sha256 or sha512 hash`);
			}
			if (!(asset.size > 0)) {
				problems.push(`${id} ${key}: needs a size`);
			}
			if (asset.archive === 'file' && !asset.fileName) {
				problems.push(`${id} ${key}: file downloads need a fileName`);
			}
			for (const [bin, paths] of Object.entries(tool.bins)) {
				const os = key.startsWith('win32') ? 'win32' : 'darwin';
				if (!paths[os]) {
					problems.push(`${id}: bin ${bin} has no path for ${os}`);
				}
			}
		}
	}
	return problems;
}

/** Dependencies first, then the tool itself. */
export function installOrder(manifest: ToolManifest, id: string): string[] {
	const order: string[] = [];
	const visit = (tid: string, depth: number) => {
		if (depth > 8 || order.includes(tid)) {
			return;
		}
		for (const dep of manifest.tools[tid]?.dependsOn ?? []) {
			visit(dep, depth + 1);
		}
		order.push(tid);
	};
	visit(id, 0);
	return order;
}

/** Version numbers like 1.2.3, compared part by part (missing parts are 0). */
export function compareVersions(a: string, b: string): number {
	const pa = a.split(/[.+_-]/).map(n => parseInt(n, 10) || 0);
	const pb = b.split(/[.+_-]/).map(n => parseInt(n, 10) || 0);
	for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
		const d = (pa[i] ?? 0) - (pb[i] ?? 0);
		if (d) {
			return d;
		}
	}
	return 0;
}

/** The version a detection command printed, or undefined. Java 8 prints "1.8.0": that is version 8. */
export function parseDetectedVersion(output: string, detect: ToolDetect): string | undefined {
	const m = new RegExp(detect.regex).exec(output);
	if (!m) {
		return undefined;
	}
	const v = m[1] ?? m[0];
	return /^1\.\d+/.test(v) && detect.bin === 'java' ? v.split('.')[1] : v;
}

/** Download size, e.g. "≈ 36 MB". */
export function formatDownloadSize(bytes: number): string {
	return bytes >= 1e9 ? `≈ ${(bytes / 1e9).toFixed(1)} GB` : bytes >= 1e6 ? `≈ ${Math.round(bytes / 1e6)} MB` : `≈ ${Math.max(1, Math.round(bytes / 1e3))} KB`;
}
