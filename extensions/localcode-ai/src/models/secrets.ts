/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** One secret found in a text. */
export interface SecretFinding {
	/** Kind of secret, e.g. `aws-key`, `private-key`, `password`. */
	readonly kind: string;
}

interface Detector {
	readonly pattern: RegExp;
	/** Returns the replacement and the finding, or undefined to keep the match as it is. */
	readonly replace: (match: string, groups: Record<string, string | undefined>) => { readonly text: string; readonly kind: string } | undefined;
}

const REDACTED = '[REDACTED';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function redacted(kind: string): string {
	return `${REDACTED} ${kind}]`;
}

/** A whole token of a known format: everything matched is replaced. */
function token(pattern: RegExp, kind: string): Detector {
	return { pattern, replace: () => ({ text: redacted(kind), kind }) };
}

/** Values that are clearly not real secrets: examples, templates and references to the environment. */
function isPlaceholder(value: string): boolean {
	const v = value.trim().toLowerCase();
	return !v
		|| v.startsWith(REDACTED.toLowerCase())
		|| /^(?:changeme|change_me|change-me|password|passwd|secret|token|placeholder|example|dummy|sample|test|testing|none|null|nil|undefined|true|false|redacted|todo|your[-_ a-z]*|my[-_]?(?:password|secret|token|key))$/.test(v)
		|| v.includes('xxx')
		|| /^\*+$/.test(v)
		|| /^(?<char>.)\k<char>*$/.test(v)
		|| (v.startsWith('<') && v.endsWith('>'))
		|| v.includes('${')
		|| v.includes('{{')
		|| v.startsWith('$')
		|| v.startsWith('%')
		|| v.startsWith('process.env')
		|| v.startsWith('os.environ')
		|| v.startsWith('os.getenv')
		|| v.startsWith('env(')
		|| v.startsWith('env.');
}

/**
 * Secrets have a digit, mixed case or a symbol; names like `expired_token` or `localcode.share.code`
 * (lower-case words joined by `-`, `_`, `.`) are identifiers, not secrets.
 */
function looksRandom(value: string): boolean {
	return /\d/.test(value) || (/[a-z]/.test(value) && /[A-Z]/.test(value)) || /[^\w.\-:/]/.test(value);
}

/** Splits an identifier into lower-case words joined by `_` (`awsSecretAccessKey` -> `aws_secret_access_key`). */
function normalizeKey(key: string): string {
	return key
		.replace(/(?<lower>[a-z0-9])(?<upper>[A-Z])/g, '$<lower>_$<upper>')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '_')
		.replace(/^_+|_+$/g, '');
}

/** Assignment key names that hold secrets; the secret word must end the name (so `tokenizer` and `passwordField` don't count). */
const SECRET_KEY_END = /(?:^|_)(?<word>password|passwd|pwd|secret|token|api_?key|apikey|access_?key|private_?key|secret_?key|auth_?key)$/;
/** `.env` names: the secret word may be any segment (`DB_PASSWORD_PROD`), but must be a whole segment (`TOKENIZER_PATH` doesn't count). */
const SECRET_KEY_SEGMENT = /(?:^|_)(?<word>password|passwd|pwd|secret|token|api_?key|apikey|access_?key|private_?key)(?:_|$)/;

function kindForKey(normalized: string, word: string): string {
	if (normalized.includes('aws') && (word.includes('secret') || word.includes('access'))) {
		return 'aws-secret';
	}
	if (word === 'password' || word === 'passwd' || word === 'pwd') {
		return 'password';
	}
	if (word === 'token') {
		return 'token';
	}
	if (word === 'secret') {
		return 'secret';
	}
	if (word.startsWith('private')) {
		return 'private-key';
	}
	return 'api-key';
}

const DETECTORS: readonly Detector[] = [
	// PEM private keys: the BEGIN and END lines stay so the reader still sees what was there.
	{
		// The body may also be JSON-escaped (`\n` as two characters), e.g. inside tool-call arguments.
		pattern: /-----BEGIN (?<label>[A-Z0-9 ]{0,40}PRIVATE KEY)-----[A-Za-z0-9+/=\s:,.\\-]*?-----END \k<label>-----/g,
		replace: (m, g) => {
			const newline = /\\[nr]/.test(m) && !/\n/.test(m) ? '\\n' : '\n';
			return { text: `-----BEGIN ${g.label}-----${newline}${redacted('private-key')}${newline}-----END ${g.label}-----`, kind: 'private-key' };
		},
	},
	// scheme://user:password@host: only the password goes.
	{
		pattern: /\b(?<prefix>[a-zA-Z][a-zA-Z0-9+.-]{1,20}:\/\/[^\s:/@'"`<>]{1,256}:)(?<password>[^\s/@'"`<>]{1,256})@/g,
		replace: (_m, g) => {
			const password = g.password ?? '';
			if (isPlaceholder(password) || /^\d{1,5}$/.test(password)) {
				return undefined;
			}
			return { text: `${g.prefix}${redacted('password')}@`, kind: 'password' };
		},
	},
	token(/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, 'aws-key'),
	token(/\b(?:gh[pousr]_[A-Za-z0-9]{30,255}|github_pat_[A-Za-z0-9_]{22,255})\b/g, 'github-token'),
	token(/\bsk-ant-[A-Za-z0-9_-]{20,}/g, 'anthropic-key'),
	token(/\bsk-(?:proj-|svcacct-|admin-)?(?=[A-Za-z0-9_-]{0,200}\d)[A-Za-z0-9_-]{20,}/g, 'openai-key'),
	token(/\bAIza[0-9A-Za-z_-]{35}/g, 'google-key'),
	token(/\bxox[abposr]-[A-Za-z0-9-]{10,}/g, 'slack-token'),
	token(/\b(?:sk|rk)_live_[A-Za-z0-9]{16,}/g, 'stripe-key'),
	token(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, 'jwt'),
	// .env lines: KEY=value with an UPPER_SNAKE key that names a secret.
	{
		// An optional diff marker (+ or -) at the start: `.env` lines inside `git diff` output.
		pattern: /^(?<prefix>[+-]?[ \t]*(?:export[ \t]+)?(?<key>[A-Z][A-Z0-9_]*)=)(?<value>[^\r\n]*)/gm,
		replace: (_m, g) => {
			const key = normalizeKey(g.key ?? '');
			const word = SECRET_KEY_SEGMENT.exec(key)?.groups?.word;
			let value = (g.value ?? '').trim();
			const quoted = /^(?<quote>["'])(?<inner>.*)\k<quote>$/.exec(value);
			const quote = quoted?.groups?.quote ?? '';
			value = quoted?.groups?.inner ?? value;
			if (!word || isPlaceholder(value) || /^[#=]/.test(value) || /^\d{1,6}$/.test(value)) {
				return undefined;
			}
			const kind = kindForKey(key, word);
			return { text: `${g.prefix}${quote}${redacted(kind)}${quote}`, kind };
		},
	},
	// key = "value", key: 'value', "key": "value", key => 'value', --key=value
	{
		pattern: /(?<![\w$])(?<key>["']?[A-Za-z_$][\w$.-]{0,80}["']?)(?<separator>[ \t]*(?::=|=>|[:=])[ \t]*)(?<value>"[^"\n]*"|'[^'\n]*'|`[^`\n]*`|[^\s,;'"`(){}[\]<>]+)/g,
		replace: (_m, g) => {
			const key = normalizeKey(g.key ?? '');
			const word = SECRET_KEY_END.exec(key)?.groups?.word;
			if (!word) {
				return undefined;
			}
			const raw = g.value ?? '';
			const quote = /^["'`]/.test(raw) ? raw[0] : '';
			const value = quote ? raw.slice(1, -1) : raw;
			if (value.length < 8 || /\s/.test(value) || isPlaceholder(value) || !looksRandom(value) || UUID.test(value) || /^[a-z][a-z0-9+.-]*:/i.test(value)) {
				return undefined;
			}
			// Unquoted values are often code (`token: CancellationToken`, `opts?.token`, regular expressions,
			// paths): only values with a digit or a symbol that are not member access look like literals.
			if (!quote && (!/[\d#%&*+=@^|~-]/.test(value) || /^[A-Z][\w$]*$/.test(value) || /^[A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*)+$/.test(value) || /^[/.!]/.test(value))) {
				return undefined;
			}
			const kind = kindForKey(key, word);
			return { text: `${g.key}${g.separator}${quote}${redacted(kind)}${quote}`, kind };
		},
	},
];

/**
 * Replaces API keys, passwords, private keys and `.env` values with `[REDACTED <kind>]`. Key names
 * stay visible so the model still understands the code. Every pattern is linear, so large texts are fine.
 */
export function redactSecrets(text: string): { readonly text: string; readonly findings: readonly SecretFinding[] } {
	const findings: SecretFinding[] = [];
	let out = text;
	for (const detector of DETECTORS) {
		detector.pattern.lastIndex = 0;
		out = out.replace(detector.pattern, (...args: (string | number | Record<string, string | undefined> | undefined)[]) => {
			const match = args[0] as string;
			const groups = args[args.length - 1];
			const result = detector.replace(match, typeof groups === 'object' && groups ? groups : {});
			if (!result) {
				return match;
			}
			findings.push({ kind: result.kind });
			return result.text;
		});
	}
	return { text: out, findings };
}

/** Secrets in a text with their positions (for the security scan). */
export function findSecrets(text: string): { readonly kind: string; readonly index: number; readonly length: number }[] {
	const found: { kind: string; index: number; length: number }[] = [];
	for (const detector of DETECTORS) {
		const pattern = new RegExp(detector.pattern.source, detector.pattern.flags.includes('g') ? detector.pattern.flags : `${detector.pattern.flags}g`);
		for (const m of text.matchAll(pattern)) {
			const result = detector.replace(m[0], m.groups ?? {});
			if (result && !found.some(f => m.index! < f.index + f.length && f.index < m.index! + m[0].length)) {
				found.push({ kind: result.kind, index: m.index!, length: m[0].length });
			}
		}
	}
	return found.sort((a, b) => a.index - b.index);
}

/** Distinct kinds in `findings`, in the order first found. */
export function secretKinds(findings: readonly SecretFinding[]): string[] {
	return [...new Set(findings.map(f => f.kind))];
}
