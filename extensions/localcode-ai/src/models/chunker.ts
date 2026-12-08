/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Splits source files into chunks at declarations, for codebase search (no vscode import).

export interface Chunk {
	/** 1-based, inclusive. */
	readonly startLine: number;
	readonly endLine: number;
	/** The declaration the chunk starts with, e.g. "class Foo" or "def refresh". */
	readonly symbol?: string;
	readonly text: string;
	readonly hash: string;
}

const BINARY_EXT = /\.(png|jpe?g|gif|bmp|ico|webp|tiff?|psd|mp[34]|mov|avi|mkv|wav|flac|ogg|zip|gz|tgz|bz2|xz|7z|rar|jar|war|apk|ipa|dmg|iso|exe|dll|so|dylib|o|a|lib|class|pyc|pyo|wasm|node|bin|dat|db|sqlite3?|woff2?|ttf|otf|eot|pdf|docx?|xlsx?|pptx?)$/i;
const SKIP_NAME = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|Cargo\.lock|poetry\.lock|composer\.lock|Gemfile\.lock|go\.sum)$|\.min\.(js|css)$|\.map$/i;
const SECRET_NAME = /(^|\/)(\.env(\..*)?|.*\.pem|.*\.key|id_rsa.*|id_ed25519.*|.*\.p12|.*\.pfx|credentials.*\.json|.*\.keystore)$/i;
const DATA_EXT = /\.(json|csv|tsv|svg|xml|ya?ml)$/i;

/** Why a file isn't indexed, or undefined to index it. */
export function skipReason(path: string, bytes: Uint8Array, maxBytes: number): string | undefined {
	if (SECRET_NAME.test(path)) {
		return 'secret file';
	}
	if (BINARY_EXT.test(path)) {
		return 'binary';
	}
	if (SKIP_NAME.test(path)) {
		return 'generated or lock file';
	}
	if (bytes.length > maxBytes) {
		return 'too large';
	}
	if (DATA_EXT.test(path) && bytes.length > 100 * 1024) {
		return 'large data file';
	}
	const head = bytes.subarray(0, 8192);
	if (head.includes(0)) {
		return 'binary';
	}
	const text = new TextDecoder().decode(bytes.subarray(0, 16384));
	const lines = text.split('\n').slice(0, 50);
	if (lines.some(l => l.length > 2000) || (lines.length > 3 && text.length / lines.length > 300)) {
		return 'minified';
	}
	if (/@generated|DO NOT EDIT|auto-generated/i.test(lines.slice(0, 5).join('\n'))) {
		return 'generated';
	}
	return undefined;
}

/** Lines that start a declaration, by language family. */
function declarationPattern(path: string): RegExp | undefined {
	const ext = path.split('.').pop()?.toLowerCase() ?? '';
	if (/^(ts|tsx|js|jsx|mjs|cjs)$/.test(ext)) {
		return /^(export\s+)?(default\s+)?(async\s+)?(function\*?|class|interface|type|enum|const|let|namespace|abstract\s+class)\s+[\w$]+/;
	}
	if (ext === 'py') {
		return /^(async\s+)?(def|class)\s+\w+|^@\w+/;
	}
	if (ext === 'go') {
		return /^(func|type)\s+/;
	}
	if (ext === 'rs') {
		return /^(pub(\([^)]*\))?\s+)?(async\s+)?(fn|struct|enum|impl|trait|mod)\b/;
	}
	if (/^(java|kt|kts|cs|scala|swift|dart)$/.test(ext)) {
		return /^(\s{0,4})(public|private|protected|internal|static|final|abstract|override|open|data|sealed|class|interface|enum|record|fun|func|struct|object|void)\b.*[({]?\s*$/;
	}
	if (/^(c|h|cc|cpp|cxx|hpp|hh|m|mm)$/.test(ext)) {
		return /^[A-Za-z_][\w\s*&:<>,]*\(.*\)\s*(const)?\s*\{?\s*$|^(struct|class|enum|namespace|typedef)\b/;
	}
	if (/^(rb)$/.test(ext)) {
		return /^\s{0,2}(def|class|module)\s+/;
	}
	if (/^(php)$/.test(ext)) {
		return /^\s*(public|private|protected|static)?\s*(function|class|interface|trait)\s+/;
	}
	if (/^(md|mdx|markdown)$/.test(ext)) {
		return /^#{1,3}\s/;
	}
	return undefined;
}

/** FNV-1a 64-bit hash as hex (stable chunk identity across rebuilds). */
export function fnv1a64(text: string): string {
	let h = 0xcbf29ce484222325n;
	for (let i = 0; i < text.length; i++) {
		h ^= BigInt(text.charCodeAt(i));
		h = (h * 0x100000001b3n) & 0xffffffffffffffffn;
	}
	return h.toString(16).padStart(16, '0');
}

/**
 * Splits a file into chunks of about `targetLines` lines that start at declarations (or blank
 * lines), never longer than `maxChars`. Chunks cover every line of the file.
 */
export function chunkFile(path: string, content: string, maxChars: number, targetLines = 60): Chunk[] {
	const lines = content.replace(/\r\n?/g, '\n').split('\n');
	if (lines.length && lines[lines.length - 1] === '') {
		lines.pop();
	}
	if (!lines.length) {
		return [];
	}
	const decl = declarationPattern(path);
	// Candidate split points: declarations at the top level, or blank lines.
	const isBoundary = (i: number) => {
		const line = lines[i];
		if (decl) {
			return decl.test(line) && !/^\s{5,}/.test(line);
		}
		return i > 0 && lines[i - 1].trim() === '' && line.trim() !== '';
	};
	const chunks: Chunk[] = [];
	let start = 0;
	let chars = 0;
	const push = (end: number) => {
		const text = lines.slice(start, end + 1).join('\n');
		// Prefer functions, classes and types over plain variables as the chunk's label.
		const decls = decl ? lines.slice(start, end + 1).filter(l => decl.test(l)) : [];
		const first = decls.find(l => !/^(export\s+)?(const|let|var)\s/.test(l.trim())) ?? decls[0];
		const symbol = first?.trim().replace(/\s*[{(:].*$/, '').slice(0, 120);
		chunks.push({ startLine: start + 1, endLine: end + 1, ...(symbol ? { symbol } : {}), text, hash: fnv1a64(`${path}\n${text}`) });
		start = end + 1;
		chars = 0;
	};
	for (let i = 0; i < lines.length; i++) {
		const lineChars = lines[i].length + 1;
		const size = i - start;
		const atBoundary = i > start && isBoundary(i);
		if (size > 0 && (chars + lineChars > maxChars || (atBoundary && size >= targetLines * 0.5) || size >= targetLines * 2)) {
			push(i - 1);
		}
		chars += lineChars;
	}
	if (start < lines.length) {
		// Merge a short tail into the previous chunk when it still fits.
		const tail = lines.length - start;
		const prev = chunks[chunks.length - 1];
		if (prev && tail < 8 && prev.text.length + chars <= maxChars) {
			chunks.pop();
			start = prev.startLine - 1;
		}
		push(lines.length - 1);
	}
	return chunks;
}

/** The text sent to the embedding model for a chunk: path and symbol first, then the code. */
export function chunkEmbeddingText(path: string, chunk: Chunk, maxChars: number): string {
	const header = `file: ${path}\n${chunk.symbol ? `symbol: ${chunk.symbol}\n` : ''}`;
	return (header + chunk.text).slice(0, maxChars);
}
