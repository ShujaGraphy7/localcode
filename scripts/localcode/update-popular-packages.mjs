/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Regenerates extensions/localcode-ai/popular-packages.json, the offline list of popular package
// names that Project Check compares dependencies against to spot typosquats.
//
// Usage:
//   node scripts/localcode/update-popular-packages.mjs
//   node scripts/localcode/update-popular-packages.mjs --from <dir>
//
// With --from, nothing is downloaded: <dir> must hold `top.js` (npm-high-impact's lib/top.js),
// `pypi.json` (top-pypi-packages-30-days.min.json) and `crates-<page>.json` (crates.io API pages).
// Downloaded data is only ever parsed as text or JSON, never executed.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const NPM_URL = 'https://raw.githubusercontent.com/wooorm/npm-high-impact/main/lib/top.js';
const PYPI_URL = 'https://hugovk.dev/top-pypi-packages/top-pypi-packages-30-days.min.json';
const CRATES_URL = page => `https://crates.io/api/v1/crates?sort=downloads&per_page=100&page=${page}`;
const USER_AGENT = 'LocalCode-popular-packages-script';

const LIMITS = { npm: 5000, PyPI: 5000, crates: 1500 };

const NPM_NAME = /^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/;
const PYPI_NAME = /^[a-z0-9][a-z0-9._-]*$/;
const CRATE_NAME = /^[a-z0-9][a-z0-9_-]*$/;

/**
 * @param {string} url
 * @returns {Promise<string>}
 */
async function download(url) {
	const response = await fetch(url, { headers: { 'User-Agent': USER_AGENT }, redirect: 'follow' });
	if (!response.ok) {
		throw new Error(`${url}: HTTP ${response.status}`);
	}
	return response.text();
}

/**
 * Takes the quoted names out of npm-high-impact's `top.js` without running it.
 * @param {string} text
 * @returns {string[]}
 */
function parseNpm(text) {
	const names = [];
	for (const match of text.matchAll(/'(?<name>[^'\n]+)'/g)) {
		names.push(match.groups.name.toLowerCase());
	}
	return names;
}

/**
 * @param {string} text
 * @returns {string[]}
 */
function parsePypi(text) {
	const data = JSON.parse(text);
	return (data.rows ?? []).map(row => String(row.project ?? '').toLowerCase());
}

/**
 * @param {string[]} texts
 * @returns {string[]}
 */
function parseCrates(texts) {
	const names = [];
	for (const text of texts) {
		const data = JSON.parse(text);
		for (const crate of data.crates ?? []) {
			names.push(String(crate.name ?? '').toLowerCase());
		}
	}
	return names;
}

/**
 * Keeps the first `limit` distinct valid names, in popularity order.
 * @param {string[]} names
 * @param {RegExp} valid
 * @param {number} limit
 * @returns {string[]}
 */
function clean(names, valid, limit) {
	const seen = new Set();
	for (const name of names) {
		if (seen.size >= limit) {
			break;
		}
		if (name.length <= 214 && valid.test(name)) {
			seen.add(name);
		}
	}
	return [...seen];
}

async function main() {
	const args = process.argv.slice(2);
	const fromIndex = args.indexOf('--from');
	const from = fromIndex >= 0 ? args[fromIndex + 1] : undefined;

	let npmText;
	let pypiText;
	const crateTexts = [];
	const cratePages = Math.ceil(LIMITS.crates / 100);
	if (from) {
		npmText = fs.readFileSync(path.join(from, 'top.js'), 'utf8');
		pypiText = fs.readFileSync(path.join(from, 'pypi.json'), 'utf8');
		for (let page = 1; page <= cratePages; page++) {
			const file = path.join(from, `crates-${page}.json`);
			if (fs.existsSync(file)) {
				crateTexts.push(fs.readFileSync(file, 'utf8'));
			}
		}
	} else {
		npmText = await download(NPM_URL);
		pypiText = await download(PYPI_URL);
		for (let page = 1; page <= cratePages; page++) {
			crateTexts.push(await download(CRATES_URL(page)));
			// crates.io asks crawlers for at most one request per second.
			await new Promise(resolve => setTimeout(resolve, 1000));
		}
	}

	const result = {
		version: 1,
		npm: clean(parseNpm(npmText), NPM_NAME, LIMITS.npm),
		PyPI: clean(parsePypi(pypiText), PYPI_NAME, LIMITS.PyPI),
		'crates.io': clean(parseCrates(crateTexts), CRATE_NAME, LIMITS.crates),
	};

	const output = [
		'{',
		`\t"version": ${result.version},`,
		`\t"npm": ${JSON.stringify(result.npm)},`,
		`\t"PyPI": ${JSON.stringify(result.PyPI)},`,
		`\t"crates.io": ${JSON.stringify(result['crates.io'])}`,
		'}',
		'',
	].join('\n');

	const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
	const target = path.join(root, 'extensions', 'localcode-ai', 'popular-packages.json');
	fs.writeFileSync(target, output);
	console.log(`Wrote ${target}: npm ${result.npm.length}, PyPI ${result.PyPI.length}, crates.io ${result['crates.io'].length} (${output.length} bytes)`);
}

main().catch(err => {
	console.error(err);
	process.exit(1);
});
