/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as cp from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { DOWNLOAD_HOSTS, ToolAsset } from '../models/reTools/manifest';
import { isSafeEntry, stripPath } from '../models/reTools/spawnPolicy';

export interface DownloadProgress {
	readonly received: number;
	readonly total: number;
}

/** The download URL, rewritten to a mirror folder when one is configured. */
export function downloadUrl(asset: ToolAsset, mirror: string | undefined): string {
	if (!mirror) {
		return asset.url;
	}
	return `${mirror.replace(/\/+$/, '')}/${asset.url.split('/').pop()}`;
}

function checkHost(url: string, mirror: string | undefined): void {
	const u = new URL(url);
	if (u.protocol !== 'https:' && !(mirror && url.startsWith(mirror))) {
		throw new Error(`Downloads must use HTTPS (${u.host}).`);
	}
	const mirrorHost = mirror ? new URL(mirror).host : undefined;
	if (!DOWNLOAD_HOSTS.includes(u.hostname) && u.host !== mirrorHost) {
		throw new Error(`Downloads from ${u.host} are not allowed.`);
	}
}

/**
 * Downloads to `dest`, resuming a previous partial download (`dest.part`) with an HTTP Range
 * request, and checks the hash. A wrong hash deletes the file.
 */
export async function download(asset: ToolAsset, dest: string, mirror: string | undefined, signal: AbortSignal, onProgress: (p: DownloadProgress) => void): Promise<void> {
	const url = downloadUrl(asset, mirror);
	checkHost(url, mirror);
	const part = `${dest}.part`;
	const algorithm = asset.sha512 ? 'sha512' : 'sha256';
	const expected = (asset.sha512 ?? asset.sha256 ?? '').toLowerCase();
	const hash = crypto.createHash(algorithm);
	let have = 0;
	if (fs.existsSync(part)) {
		have = fs.statSync(part).size;
		if (have > asset.size) {
			fs.rmSync(part);
			have = 0;
		} else if (have) {
			// Hash what is already on disk before appending.
			await new Promise<void>((resolve, reject) => fs.createReadStream(part).on('data', d => hash.update(d)).on('end', resolve).on('error', reject));
		}
	}
	if (have < asset.size) {
		const res = await fetch(url, { headers: have ? { Range: `bytes=${have}-` } : {}, redirect: 'follow', signal });
		if (res.url) {
			checkHost(res.url.replace(/^http:/, 'https:'), mirror);
		}
		if (have && res.status === 200) {
			// The server ignored the Range request: start over.
			fs.rmSync(part, { force: true });
			return download(asset, dest, mirror, signal, onProgress);
		}
		if (!res.ok || !res.body) {
			throw new Error(`The download failed (HTTP ${res.status}).`);
		}
		const out = fs.createWriteStream(part, { flags: have ? 'a' : 'w' });
		try {
			const reader = res.body.getReader();
			let received = have;
			let lastReport = 0;
			for (; ;) {
				const { done, value } = await reader.read();
				if (done) {
					break;
				}
				received += value.length;
				if (received > asset.size) {
					throw new Error('The download is larger than expected.');
				}
				hash.update(value);
				if (!out.write(value)) {
					await new Promise<void>(r => out.once('drain', () => r()));
				}
				const now = Date.now();
				if (now - lastReport > 250) {
					lastReport = now;
					onProgress({ received, total: asset.size });
				}
			}
			onProgress({ received, total: asset.size });
		} finally {
			await new Promise<void>(r => out.end(() => r()));
		}
	}
	const actual = hash.digest('hex');
	if (actual !== expected) {
		fs.rmSync(part, { force: true });
		throw new Error('The downloaded file did not match its expected checksum, so nothing was installed. Try again; if it keeps happening, the download may have been tampered with.');
	}
	fs.renameSync(part, dest);
}

function exec(program: string, args: string[], timeoutMs = 300_000): Promise<string> {
	return new Promise((resolve, reject) => {
		cp.execFile(program, args, { timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, windowsHide: true, shell: false }, (err, stdout, stderr) => {
			if (err) {
				reject(new Error(`${path.basename(program)} failed: ${stderr || err.message}`.slice(0, 500)));
			} else {
				resolve(stdout);
			}
		});
	});
}

function systemTar(): string {
	return process.platform === 'win32' ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : '/usr/bin/tar';
}

/** Rejects symbolic links that point outside the folder. */
function checkTree(root: string): void {
	const realRoot = fs.realpathSync(root);
	const walk = (dir: string, depth: number) => {
		if (depth > 64) {
			throw new Error('The archive is nested too deeply.');
		}
		for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
			const full = path.join(dir, entry.name);
			if (entry.isSymbolicLink()) {
				const target = fs.realpathSync(full);
				if (target !== realRoot && !target.startsWith(realRoot + path.sep)) {
					throw new Error(`The archive contains a link that points outside it (${entry.name}).`);
				}
			} else if (entry.isDirectory()) {
				walk(full, depth + 1);
			}
		}
	};
	walk(root, 0);
}

/** Unpacks a downloaded asset into `dest` (an empty folder). */
export async function extract(archive: string, asset: ToolAsset, dest: string, tempDir: string): Promise<void> {
	fs.mkdirSync(dest, { recursive: true });
	const strip = asset.strip ?? 0;
	if (asset.archive === 'file') {
		fs.copyFileSync(archive, path.join(dest, asset.fileName ?? path.basename(archive)));
		return;
	}
	if (asset.archive === 'pkg') {
		if (process.platform !== 'darwin') {
			throw new Error('macOS installer packages can only be unpacked on macOS.');
		}
		const expanded = path.join(tempDir, `pkg-${Date.now()}`);
		await exec('/usr/sbin/pkgutil', ['--expand-full', archive, expanded]);
		const payload = fs.readdirSync(expanded).map(n => path.join(expanded, n, 'Payload')).find(p => fs.existsSync(p));
		if (!payload) {
			throw new Error('The installer package has no payload.');
		}
		const source = path.join(payload, asset.payload ?? '');
		fs.cpSync(source, dest, { recursive: true, verbatimSymlinks: true });
		fs.rmSync(expanded, { recursive: true, force: true });
		checkTree(dest);
		return;
	}
	// zip, tar.gz and tar.xz: the system tar (bsdtar on macOS and Windows 10+) lists and extracts all of them.
	const tar = systemTar();
	const listing = (await exec(tar, ['-tf', archive])).split(/\r?\n/).filter(Boolean);
	for (const name of listing) {
		if (!isSafeEntry(name)) {
			throw new Error(`The archive contains an unsafe path (${name.slice(0, 120)}).`);
		}
	}
	if (!listing.some(n => stripPath(n, strip))) {
		throw new Error('The archive is empty.');
	}
	await exec(tar, ['-xf', archive, '-C', dest, ...(strip ? [`--strip-components=${strip}`] : [])]);
	checkTree(dest);
}

/** macOS: remove the quarantine flag; both: make the listed programs executable. */
export async function postInstall(dir: string, steps: readonly string[], bins: readonly string[]): Promise<void> {
	if (process.platform === 'darwin' && steps.includes('clearQuarantine')) {
		await exec('/usr/bin/xattr', ['-dr', 'com.apple.quarantine', dir]).catch(() => undefined);
	}
	if (process.platform !== 'win32' && steps.includes('chmod')) {
		for (const bin of bins) {
			const file = path.join(dir, bin);
			if (fs.existsSync(file)) {
				fs.chmodSync(file, 0o755);
			}
		}
	}
}
