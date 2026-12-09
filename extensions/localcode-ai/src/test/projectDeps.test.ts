/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { countPrivate, dedupeDependencies, Dependency, isDependencyFile, parseDependencyFile, summarizeEcosystems } from '../models/project/dependencies';
import { buildQueryBatch, compareVersions, cvss3BaseScore, IOsvVulnerability, parseQueryBatch, vulnFinding, vulnSeverity } from '../models/project/osv';
import { findTyposquats, IPopularPackages, osaDistance, parsePopularPackages, typosquatTarget } from '../models/project/typosquat';

/** Short form of a dependency for snapshots: `name@version` plus flags and line. */
function brief(deps: readonly Dependency[]): string[] {
	return deps.map(d => `${d.ecosystem}:${d.name}@${d.version ?? '-'}${d.direct ? ' direct' : ''}${d.privateSource ? ' private' : ''} L${d.line ?? '?'}`);
}

function parse(rel: string, lines: string[]): string[] {
	return brief(parseDependencyFile(rel, lines.join('\n')));
}

suite('LocalCode - project dependencies', () => {

	test('package.json: dependency kinds and private sources', () => {
		assert.deepStrictEqual(parse('web/package.json', [
			'{',
			'  "name": "app",',
			'  "dependencies": {',
			'    "lodash": "4.17.10",',
			'    "react": "^18.2.0",',
			'    "local-lib": "file:../lib",',
			'    "linked": "link:../linked",',
			'    "ws-pkg": "workspace:*",',
			'    "from-git": "git+https://example.invalid/repo.git",',
			'    "shorthand": "someone/repo#v1",',
			'    "tarball": "https://example.invalid/pkg.tgz",',
			'    "alias": "npm:left-pad@1.3.0"',
			'  },',
			'  "devDependencies": { "mocha": "10.2.0" },',
			'  "optionalDependencies": { "fsevents": "~2.3.0" },',
			'  "peerDependencies": { "vue": ">=3" }',
			'}',
		]), [
			'npm:lodash@4.17.10 direct L4',
			'npm:react@- direct L5',
			'npm:local-lib@- direct private L6',
			'npm:linked@- direct private L7',
			'npm:ws-pkg@- direct private L8',
			'npm:from-git@- direct private L9',
			'npm:shorthand@- direct private L10',
			'npm:tarball@- direct private L11',
			'npm:left-pad@1.3.0 direct L12',
			'npm:mocha@10.2.0 direct L14',
			'npm:fsevents@- direct L15',
			'npm:vue@- direct L16',
		]);
	});

	test('package-lock.json v3 and v1', () => {
		const v3 = parse('package-lock.json', [
			'{',
			'  "name": "app",',
			'  "lockfileVersion": 3,',
			'  "packages": {',
			'    "": { "name": "app", "dependencies": { "lodash": "^4.17.10", "lib": "file:lib" } },',
			'    "node_modules/lodash": {',
			'      "version": "4.17.10",',
			'      "resolved": "https://registry.npmjs.org/lodash/-/lodash-4.17.10.tgz"',
			'    },',
			'    "node_modules/debug": {',
			'      "version": "4.3.4",',
			'      "resolved": "https://registry.npmjs.org/debug/-/debug-4.3.4.tgz"',
			'    },',
			'    "node_modules/debug/node_modules/ms": {',
			'      "version": "2.1.2"',
			'    },',
			'    "node_modules/internal": {',
			'      "version": "1.0.0",',
			'      "resolved": "https://npm.corp.example.invalid/internal/-/internal-1.0.0.tgz"',
			'    },',
			'    "node_modules/lib": { "resolved": "lib", "link": true },',
			'    "lib": { "version": "0.0.1" }',
			'  }',
			'}',
		]);
		const v1 = parse('npm-shrinkwrap.json', [
			'{',
			'  "lockfileVersion": 1,',
			'  "dependencies": {',
			'    "express": {',
			'      "version": "4.17.1",',
			'      "resolved": "https://registry.npmjs.org/express/-/express-4.17.1.tgz",',
			'      "dependencies": {',
			'        "qs": { "version": "6.7.0" }',
			'      }',
			'    },',
			'    "mine": { "version": "git+ssh://git@example.invalid/mine.git#abc" }',
			'  }',
			'}',
		]);
		assert.deepStrictEqual({ v3, v1 }, {
			v3: [
				'npm:lodash@4.17.10 direct L6',
				'npm:debug@4.3.4 L10',
				'npm:ms@2.1.2 L14',
				'npm:internal@- private L17',
				'npm:lib@- direct private L21',
			],
			v1: [
				'npm:express@4.17.1 L4',
				'npm:qs@6.7.0 L8',
				'npm:mine@- private L11',
			],
		});
	});

	test('pnpm-lock.yaml v5, v6 and v9', () => {
		const v5 = parse('pnpm-lock.yaml', [
			'lockfileVersion: 5.4',
			'',
			'specifiers:',
			'  lodash: ^4.17.10',
			'',
			'dependencies:',
			'  lodash: 4.17.10',
			'',
			'packages:',
			'',
			'  /lodash/4.17.10:',
			'    resolution: {integrity: sha512-abc}',
			'    dev: false',
			'',
			'  /@babel/core/7.20.0_supports-color@5.5.0:',
			'    resolution: {integrity: sha512-def}',
			'',
			'  /linkify-it/3.0.3:',
			'    resolution: {integrity: sha512-ghi}',
		]);
		const v6 = parse('pnpm-lock.yaml', [
			'lockfileVersion: \'6.0\'',
			'',
			'importers:',
			'  .:',
			'    dependencies:',
			'      react:',
			'        specifier: ^18.2.0',
			'        version: 18.2.0',
			'',
			'packages:',
			'',
			'  /react@18.2.0:',
			'    resolution: {integrity: sha512-abc}',
			'',
			'  /@types/react@18.0.0(@types/node@20.0.0):',
			'    resolution: {integrity: sha512-def}',
			'',
			'  /private-pkg@1.0.0:',
			'    resolution: {tarball: https://npm.corp.example.invalid/private-pkg-1.0.0.tgz}',
			'',
			'  github.com/someone/repo/abc123:',
			'    resolution: {tarball: https://codeload.github.com/someone/repo/tar.gz/abc123}',
		]);
		const v9 = parse('pnpm-lock.yaml', [
			'lockfileVersion: \'9.0\'',
			'',
			'importers:',
			'',
			'  .:',
			'    devDependencies:',
			'      \'@types/node\':',
			'        specifier: ^20.0.0',
			'        version: 20.11.0',
			'',
			'packages:',
			'',
			'  \'@types/node@20.11.0\':',
			'    resolution: {integrity: sha512-abc}',
			'',
			'  undici-types@5.26.5:',
			'    resolution: {integrity: sha512-def}',
			'',
			'  local@file:packages/local:',
			'    resolution: {directory: packages/local, type: directory}',
			'',
			'snapshots:',
			'',
			'  \'@types/node@20.11.0\':',
			'    dependencies:',
			'      undici-types: 5.26.5',
			'',
			'  undici-types@5.26.5: {}',
		]);
		assert.deepStrictEqual({ v5, v6, v9 }, {
			v5: ['npm:lodash@4.17.10 direct L11', 'npm:@babel/core@7.20.0 L15', 'npm:linkify-it@3.0.3 L18'],
			v6: ['npm:react@18.2.0 direct L12', 'npm:@types/react@18.0.0 L15', 'npm:private-pkg@- private L18'],
			v9: ['npm:@types/node@20.11.0 direct L13', 'npm:undici-types@5.26.5 L16', 'npm:local@- private L19'],
		});
	});

	test('yarn.lock v1 and berry', () => {
		const v1 = parse('yarn.lock', [
			'# THIS IS AN AUTOGENERATED FILE. DO NOT EDIT THIS FILE DIRECTLY.',
			'# yarn lockfile v1',
			'',
			'',
			'"@babel/code-frame@^7.0.0", "@babel/code-frame@^7.10.4":',
			'  version "7.12.13"',
			'  resolved "https://registry.yarnpkg.com/@babel/code-frame/-/code-frame-7.12.13.tgz#abc"',
			'  dependencies:',
			'    "@babel/highlight" "^7.12.13"',
			'',
			'lodash@^4.17.10:',
			'  version "4.17.10"',
			'  resolved "https://registry.yarnpkg.com/lodash/-/lodash-4.17.10.tgz#def"',
			'',
			'internal@^1.0.0:',
			'  version "1.0.0"',
			'  resolved "https://npm.corp.example.invalid/internal-1.0.0.tgz"',
			'',
			'"mine@github:someone/mine":',
			'  version "0.1.0"',
			'  resolved "https://codeload.github.com/someone/mine/tar.gz/abc"',
		]);
		const berry = parse('yarn.lock', [
			'__metadata:',
			'  version: 6',
			'  cacheKey: 8',
			'',
			'"app@workspace:.":',
			'  version: 0.0.0-use.local',
			'  resolution: "app@workspace:."',
			'  languageName: unknown',
			'',
			'"lodash@npm:^4.17.10, lodash@npm:^4.17.20":',
			'  version: 4.17.21',
			'  resolution: "lodash@npm:4.17.21"',
			'  checksum: abc',
			'',
			'"resolve@patch:resolve@^1.20.0#~builtin<compat/resolve>":',
			'  version: 1.22.1',
			'  resolution: "resolve@patch:resolve@npm%3A1.22.1#~builtin<compat/resolve>::version=1.22.1"',
			'',
			'"mine@https://example.invalid/mine.git#commit=abc":',
			'  version: 0.1.0',
			'  resolution: "mine@https://example.invalid/mine.git#commit=abc"',
		]);
		assert.deepStrictEqual({ v1, berry }, {
			v1: ['npm:@babel/code-frame@7.12.13 L5', 'npm:lodash@4.17.10 L11', 'npm:internal@- private L15', 'npm:mine@- private L19'],
			berry: ['npm:lodash@4.17.21 L10', 'npm:mine@- private L19'],
		});
	});

	test('requirements.txt: pins, ranges, editable and URL installs', () => {
		const plain = parse('requirements.txt', [
			'# Core',
			'requests==2.31.0',
			'Django>=4.2,<5  # web',
			'python_dateutil[extra]===2.8.2 ; python_version >= "3.8"',
			'numpy',
			'-r dev-requirements.txt',
			'-e git+https://example.invalid/lib.git#egg=my_lib',
			'-e .',
			'pkg @ https://example.invalid/pkg-1.0.tar.gz',
			'git+https://example.invalid/other.git#egg=Other.Lib',
			'urllib3==1.26.5 \\',
			'    --hash=sha256:abc',
		]);
		const privateIndex = parse('requirements-dev.txt', [
			'--index-url https://pypi.corp.example.invalid/simple',
			'requests==2.31.0',
		]);
		const pypiIndex = parse('requirements-dev.txt', [
			'-i https://pypi.org/simple',
			'requests==2.31.0',
		]);
		assert.deepStrictEqual({ plain, privateIndex, pypiIndex }, {
			plain: [
				'PyPI:requests@2.31.0 direct L2',
				'PyPI:django@- direct L3',
				'PyPI:python-dateutil@2.8.2 direct L4',
				'PyPI:numpy@- direct L5',
				'PyPI:my-lib@- direct private L7',
				'PyPI:pkg@- direct private L9',
				'PyPI:other-lib@- direct private L10',
				'PyPI:urllib3@1.26.5 direct L11',
			],
			privateIndex: ['PyPI:requests@- direct private L2'],
			pypiIndex: ['PyPI:requests@2.31.0 direct L2'],
		});
	});

	test('poetry.lock and pyproject.toml', () => {
		const lock = parse('poetry.lock', [
			'# This file is automatically @generated by Poetry.',
			'',
			'[[package]]',
			'name = "requests"',
			'version = "2.31.0"',
			'description = "Python HTTP for Humans."',
			'optional = false',
			'python-versions = ">=3.7"',
			'files = [',
			'    {file = "requests-2.31.0.tar.gz", hash = "sha256:abc"},',
			']',
			'',
			'[package.dependencies]',
			'certifi = ">=2017.4.17"',
			'',
			'[[package]]',
			'name = "Internal_Lib"',
			'version = "1.0.0"',
			'',
			'[package.source]',
			'type = "legacy"',
			'url = "https://pypi.corp.example.invalid/simple"',
			'reference = "corp"',
			'',
			'[[package]]',
			'name = "mirror-ok"',
			'version = "0.2.0"',
			'',
			'[package.source]',
			'type = "legacy"',
			'url = "https://pypi.org/simple"',
			'',
			'[[package]]',
			'name = "from-git"',
			'version = "0.1.0"',
			'source = { type = "git", url = "https://example.invalid/x.git", reference = "main" }',
			'',
			'[metadata]',
			'lock-version = "2.0"',
		]);
		const pyproject = parse('pyproject.toml', [
			'[build-system]',
			'requires = ["setuptools>=61"]',
			'',
			'[project]',
			'name = "demo"',
			'dependencies = [',
			'    "httpx==0.27.0",  # pinned',
			'    "rich>=13",',
			'    "local @ file:///tmp/local",',
			']',
			'',
			'[project.optional-dependencies]',
			'test = ["pytest==8.0.0"]',
			'',
			'[tool.poetry.dependencies]',
			'python = "^3.10"',
			'flask = "2.3.3"',
			'click = "^8.1"',
			'mylib = { path = "../mylib", develop = true }',
			'fastapi = { version = "0.110.0", extras = ["all"] }',
			'',
			'[tool.poetry.group.dev.dependencies]',
			'black = "==24.1.0"',
		]);
		assert.deepStrictEqual({ lock, pyproject }, {
			lock: [
				'PyPI:requests@2.31.0 L3',
				'PyPI:internal-lib@- private L16',
				'PyPI:mirror-ok@0.2.0 L25',
				'PyPI:from-git@- private L33',
			],
			pyproject: [
				'PyPI:httpx@0.27.0 direct L6',
				'PyPI:rich@- direct L6',
				'PyPI:local@- direct private L6',
				'PyPI:pytest@8.0.0 direct L13',
				'PyPI:flask@2.3.3 direct L17',
				'PyPI:click@- direct L18',
				'PyPI:mylib@- direct private L19',
				'PyPI:fastapi@0.110.0 direct L20',
				'PyPI:black@24.1.0 direct L23',
			],
		});
	});

	test('Cargo.lock, go.mod, Gemfile.lock and composer.lock', () => {
		const cargo = parse('Cargo.lock', [
			'version = 3',
			'',
			'[[package]]',
			'name = "app"',
			'version = "0.1.0"',
			'dependencies = [',
			' "serde",',
			' "private-crate",',
			']',
			'',
			'[[package]]',
			'name = "serde"',
			'version = "1.0.190"',
			'source = "registry+https://github.com/rust-lang/crates.io-index"',
			'checksum = "abc"',
			'',
			'[[package]]',
			'name = "itoa"',
			'version = "1.0.9"',
			'source = "sparse+https://index.crates.io/"',
			'',
			'[[package]]',
			'name = "private-crate"',
			'version = "0.3.0"',
			'source = "git+https://example.invalid/private-crate#abc"',
		]);
		const goMod = parse('go.mod', [
			'module example.invalid/app',
			'',
			'go 1.21',
			'',
			'require github.com/gin-gonic/gin v1.9.0',
			'',
			'require (',
			'\tgolang.org/x/text v0.3.7 // indirect',
			'\tgithub.com/corp/internal v1.0.0',
			')',
			'',
			'replace github.com/corp/internal => ../internal',
		]);
		const gems = parse('Gemfile.lock', [
			'GIT',
			'  remote: https://example.invalid/private_gem.git',
			'  revision: abc',
			'  specs:',
			'    private_gem (0.1.0)',
			'',
			'GEM',
			'  remote: https://rubygems.org/',
			'  specs:',
			'    nokogiri (1.13.0-x86_64-darwin)',
			'      racc (~> 1.4)',
			'    racc (1.6.0)',
			'    rails (7.0.4)',
			'',
			'PLATFORMS',
			'  x86_64-darwin',
			'',
			'DEPENDENCIES',
			'  nokogiri',
			'  private_gem!',
			'  rails (~> 7.0)',
		]);
		const composer = parse('composer.lock', [
			'{',
			'    "packages": [',
			'        {',
			'            "name": "monolog/monolog",',
			'            "version": "2.9.1",',
			'            "notification-url": "https://packagist.org/downloads/"',
			'        },',
			'        {',
			'            "name": "corp/tools",',
			'            "version": "dev-main",',
			'            "dist": { "type": "path", "url": "../tools" }',
			'        }',
			'    ],',
			'    "packages-dev": [',
			'        { "name": "phpunit/phpunit", "version": "9.6.0" }',
			'    ]',
			'}',
		]);
		assert.deepStrictEqual({ cargo, goMod, gems, composer }, {
			cargo: ['crates.io:serde@1.0.190 direct L11', 'crates.io:itoa@1.0.9 L17', 'crates.io:private-crate@- direct private L22'],
			goMod: ['Go:github.com/gin-gonic/gin@v1.9.0 direct L5', 'Go:golang.org/x/text@v0.3.7 L8', 'Go:github.com/corp/internal@- direct private L9'],
			gems: ['RubyGems:private_gem@- direct private L5', 'RubyGems:nokogiri@1.13.0 direct L10', 'RubyGems:racc@1.6.0 L12', 'RubyGems:rails@7.0.4 direct L13'],
			composer: ['Packagist:monolog/monolog@2.9.1 L4', 'Packagist:corp/tools@- private L9', 'Packagist:phpunit/phpunit@9.6.0 L15'],
		});
	});

	test('malformed and unknown files give no dependencies', () => {
		assert.deepStrictEqual([
			parseDependencyFile('package.json', '{ not json'),
			parseDependencyFile('package-lock.json', '[1, 2]'),
			parseDependencyFile('composer.lock', 'null'),
			parseDependencyFile('README.md', 'lodash==1.0.0'),
			parseDependencyFile('pnpm-lock.yaml', 'packages:\n  ???:\n'),
			[isDependencyFile('a/b/requirements-test.txt'), isDependencyFile('src/package.json'), isDependencyFile('notes.txt')],
		], [[], [], [], [], [], [true, true, false]]);
	});

	test('dedupe merges manifest ranges into lockfile pins, and summaries count packages', () => {
		const deps = dedupeDependencies([
			...parseDependencyFile('package.json', '{ "dependencies": { "lodash": "^4.17.0", "left-pad": "1.3.0", "local": "file:../local" } }'),
			...parseDependencyFile('yarn.lock', 'lodash@^4.17.0:\n  version "4.17.10"\n\nleft-pad@1.3.0:\n  version "1.3.0"\n\nms@^2.0.0:\n  version "2.1.3"\n'),
			...parseDependencyFile('requirements.txt', 'requests==2.31.0\nrequests==2.31.0\n'),
		]);
		assert.deepStrictEqual({
			deps: deps.map(d => `${d.file} ${brief([d])[0]}`),
			ecosystems: summarizeEcosystems(deps),
			privateCount: countPrivate(deps),
		}, {
			deps: [
				'package.json npm:left-pad@1.3.0 direct L1',
				'yarn.lock npm:lodash@4.17.10 direct L1',
				'yarn.lock npm:ms@2.1.3 L7',
				'requirements.txt PyPI:requests@2.31.0 direct L1',
				'package.json npm:local@- direct private L1',
			],
			ecosystems: [{ id: 'npm', packages: 4, lockfile: 'yarn.lock' }, { id: 'PyPI', packages: 1 }],
			privateCount: 1,
		});
	});
});

suite('LocalCode - typosquat check', () => {

	const popular: IPopularPackages = {
		version: 1,
		npm: ['lodash', 'react', 'preact', 'express', 'cross-env', 'color', 'colors', 'webpack-dev-server', '@babel/core', '@typescript-eslint/parser'],
		PyPI: ['requests', 'urllib3', 'python-dateutil', 'beautifulsoup4'],
		'crates.io': ['serde', 'serde_json', 'tokio'],
	};
	const dep = (ecosystem: Dependency['ecosystem'], name: string, direct = true): Dependency => ({ ecosystem, name, version: '1.0.0', direct, privateSource: false, file: 'deps.txt', line: 3 });

	test('optimal string alignment distance', () => {
		assert.deepStrictEqual([
			osaDistance('requests', 'requests'),
			osaDistance('reqeusts', 'requests'),
			osaDistance('lodahs', 'lodash'),
			osaDistance('expres', 'express'),
			osaDistance('kitten', 'sitting'),
			osaDistance('ca', 'abc'),
			osaDistance('abcdefgh', 'zzzzzzzz', 2),
		], [0, 1, 1, 1, 3, 3, 3]);
	});

	test('misspellings of popular packages are flagged', () => {
		assert.deepStrictEqual([
			typosquatTarget('PyPI', 'reqeusts', popular),
			typosquatTarget('npm', 'lodahs', popular),
			typosquatTarget('npm', 'crossenv', popular),
			typosquatTarget('npm', 'cross_env', popular),
			typosquatTarget('npm', 'expresss', popular),
			typosquatTarget('npm', 'webpack-dev-sever', popular),
			typosquatTarget('npm', 'wepback-dev-servr', popular),
			typosquatTarget('npm', '@typescript-eslint/parsr', popular),
			typosquatTarget('PyPI', 'python-datutil', popular),
			typosquatTarget('PyPI', 'beautifulsop4', popular),
			typosquatTarget('crates.io', 'sedre_json', popular),
		], ['requests', 'lodash', 'cross-env', 'cross-env', 'express', 'webpack-dev-server', 'webpack-dev-server', '@typescript-eslint/parser', 'python-dateutil', 'beautifulsoup4', 'serde_json']);
	});

	test('exact names, known pairs, scopes, short names and other ecosystems are not flagged', () => {
		assert.deepStrictEqual([
			typosquatTarget('npm', 'lodash', popular),
			typosquatTarget('npm', 'preact', popular),
			typosquatTarget('npm', 'colors', popular),
			typosquatTarget('PyPI', 'Requests', popular),
			typosquatTarget('PyPI', 'python_dateutil', popular),
			typosquatTarget('crates.io', 'serde-json', popular),
			typosquatTarget('npm', '@types/lodash', popular),
			typosquatTarget('npm', '@company/express', popular),
			typosquatTarget('npm', 'reat', popular),
			typosquatTarget('npm', 'requests', popular),
			typosquatTarget('npm', 'lodash-utils', popular),
			typosquatTarget('PyPI', 'beautifulsoup', popular),
			typosquatTarget('PyPI', 'urllib2', popular),
			typosquatTarget('Go', 'github.com/lodahs/x', popular),
			typosquatTarget('RubyGems', 'lodahs', popular),
		].filter(t => t !== undefined), []);
	});

	test('findings: direct is medium, transitive low, one per package and file', () => {
		const findings = findTyposquats([dep('PyPI', 'reqeusts'), dep('PyPI', 'reqeusts'), dep('npm', 'lodahs', false), dep('npm', 'lodash')], popular);
		assert.deepStrictEqual(findings.map(f => ({ ...f, id: f.id.length })), [
			{
				id: 16,
				ruleId: 'typosquat',
				category: 'typosquat',
				severity: 'medium',
				confidence: 'medium',
				source: 'typosquat',
				title: 'Package name close to `requests`',
				what: '`reqeusts` looks like a misspelling of the popular package `requests`.',
				how: 'Attackers publish packages whose names are one typo away from popular ones (typosquatting), hoping someone installs them by mistake. These packages often run code during install that steals credentials, tokens or SSH keys, or installs malware.',
				fix: 'Check that you really meant `reqeusts`. If not, replace it with `requests`, delete the installed copy and reinstall.',
				path: 'deps.txt',
				line: 3,
				runsWhen: 'onInstall',
				references: [
					{ label: 'reqeusts', url: 'https://pypi.org/project/reqeusts/' },
					{ label: 'requests', url: 'https://pypi.org/project/requests/' },
				],
			},
			{
				id: 16,
				ruleId: 'typosquat',
				category: 'typosquat',
				severity: 'low',
				confidence: 'medium',
				source: 'typosquat',
				title: 'Package name close to `lodash`',
				what: '`lodahs` looks like a misspelling of the popular package `lodash`.',
				how: 'Attackers publish packages whose names are one typo away from popular ones (typosquatting), hoping someone installs them by mistake. These packages often run code during install that steals credentials, tokens or SSH keys, or installs malware.',
				fix: 'Check that you really meant `lodahs`. If not, replace it with `lodash`, delete the installed copy and reinstall.',
				path: 'deps.txt',
				line: 3,
				runsWhen: 'onInstall',
				references: [
					{ label: 'lodahs', url: 'https://www.npmjs.com/package/lodahs' },
					{ label: 'lodash', url: 'https://www.npmjs.com/package/lodash' },
				],
			},
		]);
	});

	test('the shipped popular-packages.json loads with the expected shape and sizes', () => {
		const json: unknown = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'popular-packages.json'), 'utf8'));
		const shipped = parsePopularPackages(json);
		assert.ok(shipped);
		const unique = (list: readonly string[]) => new Set(list).size === list.length;
		assert.deepStrictEqual({
			version: shipped.version,
			npm: shipped.npm.length >= 4000,
			pypi: shipped.PyPI.length >= 4000,
			crates: shipped['crates.io'].length >= 1000,
			unique: unique(shipped.npm) && unique(shipped.PyPI) && unique(shipped['crates.io']),
			lowercase: [...shipped.npm, ...shipped.PyPI, ...shipped['crates.io']].every(n => n === n.toLowerCase()),
			wellKnown: [shipped.npm.includes('lodash'), shipped.PyPI.includes('requests'), shipped['crates.io'].includes('serde')],
			flagged: [typosquatTarget('PyPI', 'reqeusts', shipped), typosquatTarget('npm', 'lodahs', shipped), typosquatTarget('npm', 'crossenv', shipped)],
			invalid: [parsePopularPackages(null), parsePopularPackages({ version: 1, npm: [1] })],
		}, {
			version: 1,
			npm: true,
			pypi: true,
			crates: true,
			unique: true,
			lowercase: true,
			wellKnown: [true, true, true],
			flagged: ['requests', 'lodash', 'cross-env'],
			invalid: [undefined, undefined],
		});
	});
});

suite('LocalCode - OSV dependency check', () => {

	const lodash: Dependency = { ecosystem: 'npm', name: 'lodash', version: '4.17.10', direct: true, privateSource: false, file: 'package-lock.json', line: 6 };

	test('batch queries skip private and versionless packages, dedupe and split', () => {
		const deps: Dependency[] = [
			lodash,
			{ ...lodash, file: 'yarn.lock' },
			{ ecosystem: 'npm', name: 'internal', version: '1.0.0', direct: false, privateSource: true, file: 'package-lock.json' },
			{ ecosystem: 'PyPI', name: 'django', direct: true, privateSource: false, file: 'requirements.txt' },
			{ ecosystem: 'Go', name: 'golang.org/x/text', version: 'v0.3.7', direct: false, privateSource: false, file: 'go.mod' },
			{ ecosystem: 'Packagist', name: 'symfony/http-kernel', version: 'v5.4.0', direct: false, privateSource: false, file: 'composer.lock' },
			{ ecosystem: 'crates.io', name: 'serde', version: '1.0.190', direct: false, privateSource: false, file: 'Cargo.lock' },
		];
		const batches = buildQueryBatch(deps, 2);
		assert.deepStrictEqual(batches.map(b => ({ queries: b.body.queries, files: b.deps.map(d => d.file) })), [
			{
				queries: [
					{ package: { name: 'lodash', ecosystem: 'npm' }, version: '4.17.10' },
					{ package: { name: 'golang.org/x/text', ecosystem: 'Go' }, version: '0.3.7' },
				],
				files: ['package-lock.json', 'go.mod'],
			},
			{
				queries: [
					{ package: { name: 'symfony/http-kernel', ecosystem: 'Packagist' }, version: '5.4.0' },
					{ package: { name: 'serde', ecosystem: 'crates.io' }, version: '1.0.190' },
				],
				files: ['composer.lock', 'Cargo.lock'],
			},
		]);
	});

	test('batch responses map to vulnerability ids per query', () => {
		assert.deepStrictEqual([
			parseQueryBatch({ results: [{ vulns: [{ id: 'GHSA-p6mc-m468-83gw', modified: '2024-01-01T00:00:00Z' }, { id: 'GHSA-jf85-cpcp-j695' }] }, {}, { vulns: [{ nope: 1 }] }] }),
			parseQueryBatch({ error: 'bad' }),
			parseQueryBatch(null),
		], [[['GHSA-p6mc-m468-83gw', 'GHSA-jf85-cpcp-j695'], [], []], [], []]);
	});

	test('vulnerability record becomes a finding with severity, fixed version and links', () => {
		const vuln: IOsvVulnerability = {
			id: 'GHSA-jf85-cpcp-j695',
			summary: 'Prototype Pollution in lodash',
			details: 'Versions of `lodash` before 4.17.12 are vulnerable to Prototype Pollution.\n\nThe function `defaultsDeep` allows a malicious user to modify the prototype of `Object`.',
			aliases: ['CVE-2019-10744'],
			database_specific: { severity: 'CRITICAL', cwe_ids: ['CWE-1321', 'CWE-20'] },
			affected: [
				{ package: { ecosystem: 'npm', name: 'lodash-es' }, ranges: [{ type: 'SEMVER', events: [{ introduced: '0' }, { fixed: '4.17.99' }] }] },
				{ package: { ecosystem: 'npm', name: 'lodash' }, ranges: [{ type: 'SEMVER', events: [{ introduced: '0' }, { fixed: '4.17.12' }] }] },
			],
		};
		const finding = vulnFinding(lodash, vuln);
		assert.deepStrictEqual({ ...finding, id: finding.id.length }, {
			id: 16,
			ruleId: 'GHSA-jf85-cpcp-j695',
			category: 'vulnerability',
			severity: 'critical',
			confidence: 'high',
			source: 'osv',
			title: 'lodash 4.17.10: Prototype Pollution in lodash',
			what: '`lodash` 4.17.10 has a known vulnerability (GHSA-jf85-cpcp-j695, CVE-2019-10744): Prototype Pollution in lodash.',
			how: 'Versions of `lodash` before 4.17.12 are vulnerable to Prototype Pollution.',
			fix: 'Update `lodash` to 4.17.12 or later.',
			path: 'package-lock.json',
			line: 6,
			cwe: 'CWE-1321',
			references: [
				{ label: 'GHSA-jf85-cpcp-j695', url: 'https://osv.dev/vulnerability/GHSA-jf85-cpcp-j695' },
				{ label: 'CVE-2019-10744', url: 'https://nvd.nist.gov/vuln/detail/CVE-2019-10744' },
			],
		});
	});

	test('severity from labels and CVSS vectors; fix from the matching range', () => {
		const withRanges: IOsvVulnerability = {
			id: 'PYSEC-0000-1',
			affected: [{
				package: { ecosystem: 'PyPI', name: 'Django' },
				ranges: [
					{ type: 'GIT', events: [{ introduced: '0' }, { fixed: 'abcdef' }] },
					{ type: 'ECOSYSTEM', events: [{ introduced: '3.0' }, { fixed: '3.2.20' }, { introduced: '4.0' }, { fixed: '4.1.10' }, { introduced: '4.2' }, { fixed: '4.2.3' }] },
				],
			}],
		};
		const django: Dependency = { ecosystem: 'PyPI', name: 'django', version: '4.1.2', direct: true, privateSource: false, file: 'requirements.txt' };
		assert.deepStrictEqual({
			labels: ['HIGH', 'MODERATE', 'LOW', 'weird'].map(severity => vulnSeverity({ database_specific: { severity } })),
			affectedLabel: vulnSeverity({ affected: [{ ecosystem_specific: { severity: 'HIGH' } }] }),
			cvss3: [
				cvss3BaseScore('CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H'),
				cvss3BaseScore('CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:C/C:H/I:H/A:H'),
				cvss3BaseScore('CVSS:3.0/AV:N/AC:L/PR:N/UI:R/S:C/C:L/I:L/A:N'),
				cvss3BaseScore('CVSS:3.1/AV:L/AC:H/PR:H/UI:R/S:U/C:N/I:N/A:N'),
				cvss3BaseScore('CVSS:3.1/AV:N'),
			],
			vectorSeverity: [
				vulnSeverity({ severity: [{ type: 'CVSS_V3', score: 'CVSS:3.1/AV:N/AC:L/PR:N/UI:R/S:C/C:L/I:L/A:N' }] }),
				vulnSeverity({ severity: [{ type: 'CVSS_V4', score: 'CVSS:4.0/AV:N/AC:L/AT:N/PR:N/UI:N/VC:H/VI:H/VA:H/SC:N/SI:N/SA:N' }] }),
				vulnSeverity({}),
			],
			fixes: [
				vulnFinding(django, withRanges).fix,
				vulnFinding({ ...django, version: '4.2.1' }, withRanges).fix,
				vulnFinding({ ...django, version: '5.0' }, withRanges).fix,
			],
			order: [compareVersions('1.10.0', '1.9.2') > 0, compareVersions('1.0.0', '1.0.0-rc1') > 0, compareVersions('v2.0', '2.0') === 0, compareVersions('2.0.0a1', '2.0.0') < 0],
		}, {
			labels: ['high', 'medium', 'low', 'medium'],
			affectedLabel: 'high',
			cvss3: [9.8, 10, 6.1, 0, undefined],
			vectorSeverity: ['medium', 'critical', 'medium'],
			fixes: [
				'Update `django` to 4.1.10 or later.',
				'Update `django` to 4.2.3 or later.',
				'No fixed version is listed yet. Check the advisory for workarounds, or replace `django`.',
			],
			order: [true, true, true, true],
		});
	});
});
