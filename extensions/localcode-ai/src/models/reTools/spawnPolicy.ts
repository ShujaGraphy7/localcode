/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Safety rules for running reverse-engineering tools and unpacking their downloads (pure helpers;
 * the runner and extractor apply them).
 */

/** Environment variables that let other code load into a process; removed before running tools. */
const UNSAFE_ENV = /^(DYLD_|LD_|NODE_OPTIONS$|NODE_PATH$|ELECTRON_|PYTHON|JAVA_TOOL_OPTIONS$|_JAVA_OPTIONS$|JDK_JAVA_OPTIONS$|CLASSPATH$|DOTNET_STARTUP_HOOKS$|DOTNET_ADDITIONAL_DEPS$|COR_|CORECLR_|COMPLUS_|RIZIN_|R2_|RZ_)/i;

/**
 * The environment for a tool: the current one without variables that inject code, plus the tool's
 * own variables (which are set by LocalCode, not the user's shell).
 */
export function sanitizeEnv(env: Readonly<Record<string, string | undefined>>, extra: Readonly<Record<string, string>> = {}): Record<string, string> {
	const out: Record<string, string> = {};
	for (const [key, value] of Object.entries(env)) {
		if (value !== undefined && !UNSAFE_ENV.test(key)) {
			out[key] = value;
		}
	}
	return { ...out, ...extra };
}

/** Folder-separator-agnostic, case-folded path for comparisons. */
function normalize(path: string, caseInsensitive: boolean): string {
	const p = path.replace(/\\/g, '/').replace(/\/+$/, '');
	return caseInsensitive ? p.toLowerCase() : p;
}

/**
 * Throws unless the program to run is a known tool: never the analyzed file and never anything
 * inside the workspace (a repository could plant a fake tool).
 */
export function assertSafeProgram(program: string, analyzedPath: string | undefined, workspaceFolders: readonly string[], caseInsensitive: boolean, ownRuntime?: string): void {
	const prog = normalize(program, caseInsensitive);
	if (analyzedPath && prog === normalize(analyzedPath, caseInsensitive)) {
		throw new Error('Refusing to run the file being analyzed.');
	}
	for (const folder of workspaceFolders) {
		const f = normalize(folder, caseInsensitive);
		if (prog === f || prog.startsWith(`${f}/`)) {
			throw new Error('Refusing to run a program from inside the workspace.');
		}
	}
	if (/\.(bat|cmd|ps1|vbs|js|cjs|mjs|sh)$/i.test(prog)) {
		throw new Error('Refusing to run a script as a tool.');
	}
	if (ownRuntime && prog === normalize(ownRuntime, caseInsensitive)) {
		// LocalCode's own runtime runs any JavaScript it is given; only runNodeScript may start it.
		throw new Error('Refusing to run LocalCode itself as a tool.');
	}
}

/** Scripts LocalCode runs with its own Node runtime (`ELECTRON_RUN_AS_NODE`). */
const NODE_SCRIPT = /\.(cjs|mjs|js)$/i;

/**
 * Throws unless `script` is a JavaScript file inside LocalCode's own tools folder: never the
 * analyzed file, never anything in the workspace, and no `..` (callers pass real paths, so a link
 * can't point elsewhere). Running a script with LocalCode's runtime is as powerful as running any
 * program, so it is only allowed for scripts LocalCode downloaded and verified itself.
 */
export function assertSafeNodeScript(script: string, toolsFolder: string, analyzedPath: string | undefined, workspaceFolders: readonly string[], caseInsensitive: boolean): void {
	const file = normalize(script, caseInsensitive);
	const root = normalize(toolsFolder, caseInsensitive);
	if (!root || file.split('/').some(part => part === '..' || part === '.')) {
		throw new Error('Refusing to run a script outside LocalCode\'s tools folder.');
	}
	if (analyzedPath && file === normalize(analyzedPath, caseInsensitive)) {
		throw new Error('Refusing to run the file being analyzed.');
	}
	for (const folder of workspaceFolders) {
		const f = normalize(folder, caseInsensitive);
		if (file === f || file.startsWith(`${f}/`)) {
			throw new Error('Refusing to run a program from inside the workspace.');
		}
	}
	if (!file.startsWith(`${root}/`)) {
		throw new Error('Refusing to run a script outside LocalCode\'s tools folder.');
	}
	if (!NODE_SCRIPT.test(file)) {
		throw new Error('Only JavaScript files can be run with LocalCode\'s Node runtime.');
	}
}

/** Whether a manifest program path names a script for LocalCode's Node runtime. */
export function isNodeScriptPath(binPath: string): boolean {
	return NODE_SCRIPT.test(binPath);
}

/** Whether an archive entry is safe to extract (no absolute paths, drive letters, `..` or alternate data streams). */
export function isSafeEntry(name: string): boolean {
	if (!name || name.includes('\0')) {
		return false;
	}
	const n = name.replace(/\\/g, '/');
	if (n.startsWith('/') || /^[a-zA-Z]:/.test(n) || n.includes(':')) {
		return false;
	}
	return !n.split('/').some(part => part === '..');
}

/** An archive path with the first `strip` folders removed (undefined when nothing is left). */
export function stripPath(name: string, strip: number): string | undefined {
	const parts = name.replace(/\\/g, '/').split('/').filter(Boolean);
	const rest = parts.slice(strip);
	return rest.length ? rest.join('/') : undefined;
}

/** Keeps the head and tail of long tool output. */
export function capOutput(text: string, max: number): string {
	if (text.length <= max) {
		return text;
	}
	const head = Math.floor(max * 0.75);
	const tail = max - head;
	return `${text.slice(0, head)}\n… (${text.length - max} characters left out) …\n${text.slice(-tail)}`;
}
