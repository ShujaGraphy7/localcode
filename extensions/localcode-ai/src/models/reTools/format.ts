/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Turns reverse-engineering tools' JSON output into compact text for the model (no vscode import).

/** The JSON value in a tool's output, skipping log lines before it. */
export function parseJsonOutput<T>(output: string): T | undefined {
	const start = output.search(/[[{]/);
	if (start < 0) {
		return undefined;
	}
	const open = output[start];
	const end = output.lastIndexOf(open === '[' ? ']' : '}');
	if (end <= start) {
		return undefined;
	}
	try {
		return JSON.parse(output.slice(start, end + 1)) as T;
	} catch {
		return undefined;
	}
}

const hex = (n: number) => `0x${n.toString(16)}`;

/** Names and addresses accepted as rizin targets (no command separators, pipes or redirections). */
const RIZIN_TARGET = /^(0x[0-9a-f]{1,16}|[a-z_.$?][\w.$?:-]{0,200})$/i;

export function isSafeRizinTarget(target: string): boolean {
	return RIZIN_TARGET.test(target.trim());
}

interface RizinFunction { offset?: number; addr?: number; name?: string; size?: number; nargs?: number; signature?: string; nbbs?: number }

/** `aflj` → one line per function, filtered and paged. */
export function formatRizinFunctions(output: string, query: string | undefined, offset: number, limit: number): string {
	const list = parseJsonOutput<RizinFunction[]>(output);
	if (!list) {
		return 'rizin found no functions (the file may be packed, not code, or a format rizin does not analyze).';
	}
	const q = query?.toLowerCase();
	const matching = list.filter(f => !q || (f.name ?? '').toLowerCase().includes(q));
	const lines = matching.slice(offset, offset + limit).map(f => `${hex(f.offset ?? f.addr ?? 0)} ${f.name ?? '?'} (${f.size ?? 0} bytes${f.nbbs ? `, ${f.nbbs} blocks` : ''}${f.nargs ? `, ${f.nargs} args` : ''})`);
	const header = `${matching.length} functions${q ? ` matching "${query}"` : ''} of ${list.length}. sym.imp.* are imported library functions; fcn.*/func.* have no symbol name.`;
	const more = offset + limit < matching.length ? `\n… ${matching.length - offset - limit} more (use offset ${offset + limit})` : '';
	return `${header}\n${lines.join('\n')}${more}`;
}

interface RizinXref { from?: number; addr?: number; to?: number; type?: string; opcode?: string; fcn_name?: string; refname?: string; name?: string }

/** `axtj` / `axfj` → references to or from a target. */
export function formatRizinXrefs(output: string, target: string, direction: 'to' | 'from'): string {
	const list = parseJsonOutput<RizinXref[]>(output) ?? [];
	if (!list.length) {
		return `No references ${direction} ${target} found.`;
	}
	const lines = list.slice(0, 200).map(x => direction === 'to'
		? `${hex(x.from ?? 0)}${x.fcn_name ? ` in ${x.fcn_name}` : ''} ${x.type ?? ''}: ${x.opcode ?? ''}`.trim()
		: `${hex(x.from ?? 0)} → ${hex(x.to ?? x.addr ?? 0)}${x.name || x.refname ? ` ${x.name ?? x.refname}` : ''} ${x.type ?? ''}: ${x.opcode ?? ''}`.trim());
	return `References ${direction} ${target} (${list.length}):\n${lines.join('\n')}${list.length > 200 ? `\n… ${list.length - 200} more` : ''}`;
}

/** rizin errors that mean the target isn't known. */
export function rizinTargetMissing(output: string): boolean {
	return /Cannot find function|Invalid address|Cannot find flag|No function at|not found/i.test(output) && output.length < 2000;
}

interface CapaRule { meta?: { name?: string; namespace?: string; attack?: { tactic?: string; technique?: string; id?: string }[]; mbc?: { objective?: string; behavior?: string }[] }; matches?: unknown }
interface CapaOutput { meta?: { analysis?: { format?: string; arch?: string; os?: string } }; rules?: Record<string, CapaRule> }

/** capa `-j` → capabilities grouped by ATT&CK tactic. */
export function formatCapa(output: string): string {
	const result = parseJsonOutput<CapaOutput>(output);
	if (!result?.rules) {
		return 'capa did not return results.';
	}
	const rules = Object.entries(result.rules);
	const byTactic = new Map<string, string[]>();
	const other: string[] = [];
	for (const [name, rule] of rules) {
		const attack = rule.meta?.attack ?? [];
		if (attack.length) {
			for (const a of attack) {
				const key = a.tactic ?? 'Other';
				byTactic.set(key, [...(byTactic.get(key) ?? []), `${name} (${a.technique ?? ''}${a.id ? ` ${a.id}` : ''})`]);
			}
		} else {
			other.push(name);
		}
	}
	const analysis = result.meta?.analysis;
	const lines = [`capa found ${rules.length} capabilities${analysis ? ` (${[analysis.format, analysis.arch, analysis.os].filter(Boolean).join(', ')})` : ''}.`];
	for (const [tactic, names] of byTactic) {
		lines.push(`ATT&CK ${tactic}:`, ...[...new Set(names)].slice(0, 30).map(n => `  - ${n}`));
	}
	if (other.length) {
		lines.push('Other capabilities:', ...other.slice(0, 60).map(n => `  - ${n}`));
	}
	return lines.join('\n');
}

interface FlossOutput { strings?: { decoded_strings?: { string?: string; address?: number }[]; stack_strings?: { string?: string; function?: number }[]; tight_strings?: { string?: string; function?: number }[] } }

/** FLOSS `-j` → strings the program builds or decodes at run time. */
export function formatFloss(output: string): string {
	const result = parseJsonOutput<FlossOutput>(output);
	const s = result?.strings;
	if (!s) {
		return 'FLOSS did not return results.';
	}
	const section = (title: string, items: { string?: string }[] | undefined) => items?.length ? [`${title} (${items.length}):`, ...items.slice(0, 80).map(i => `  ${JSON.stringify(i.string ?? '')}`)] : [];
	const lines = [...section('Decoded strings', s.decoded_strings), ...section('Stack strings', s.stack_strings), ...section('Tight strings', s.tight_strings)];
	return lines.length ? lines.join('\n') : 'FLOSS found no hidden (stack, tight or decoded) strings.';
}

interface YaraMatch { identifier?: string; rule?: string; namespace?: string; meta?: unknown; patterns?: { identifier?: string; matches?: { offset?: number; data?: string }[] }[] }
interface YaraOutput { matches?: YaraMatch[]; rules?: YaraMatch[] }

/** yara-x `--output-format json` → matched rules with their descriptions. */
export function formatYara(output: string): string {
	const result = parseJsonOutput<YaraOutput | YaraOutput[]>(output);
	const files = Array.isArray(result) ? result : result ? [result] : [];
	const matches = files.flatMap(f => f.rules ?? f.matches ?? []);
	if (!matches.length) {
		return 'No YARA rules matched (this does not prove the file is clean).';
	}
	const describe = (meta: unknown): string => {
		const pairs: [string, unknown][] = Array.isArray(meta) ? (meta as [string, unknown][]) : meta && typeof meta === 'object' ? Object.entries(meta) : [];
		const get = (k: string) => pairs.find(([key]) => key === k)?.[1];
		return [get('description'), get('author') ? `by ${get('author')}` : undefined].filter(Boolean).join(' ');
	};
	return [`${matches.length} YARA rules matched:`, ...matches.slice(0, 50).map(m => `  - ${m.rule ?? m.identifier ?? '?'}${describe(m.meta) ? `: ${describe(m.meta)}` : ''}`)].join('\n');
}

interface DieValue { type?: string; name?: string; version?: string; info?: string; string?: string }
interface DieOutput { detects?: { filetype?: string; values?: DieValue[] }[] }

/** Detect It Easy `-j` → compilers, linkers, packers and protectors. */
export function formatDie(output: string): string {
	const result = parseJsonOutput<DieOutput>(output);
	const detects = result?.detects ?? [];
	const lines = detects.flatMap(d => (d.values ?? []).filter(v => v.type !== 'Unknown' && v.name !== 'Unknown').map(v => `  ${d.filetype ? `[${d.filetype}] ` : ''}${v.type ?? ''}: ${v.name ?? v.string ?? ''}${v.version ? ` ${v.version}` : ''}${v.info ? ` (${v.info})` : ''}`));
	return lines.length ? `Detect It Easy:\n${lines.join('\n')}` : 'Detect It Easy recognized no compiler, packer or protector.';
}

/** The C function whose name contains `name`, by brace matching (wasm2c output). */
export function extractCFunction(source: string, name: string): string | undefined {
	const escaped = name.replace(/[^\w$]/g, '');
	if (!escaped) {
		return undefined;
	}
	const re = new RegExp(`^[^\\n;{}]*\\b\\w*${escaped}\\w*\\s*\\([^;{]*\\)\\s*\\{`, 'm');
	const m = re.exec(source);
	if (!m) {
		return undefined;
	}
	let depth = 0;
	for (let i = m.index + m[0].length - 1; i < source.length; i++) {
		if (source[i] === '{') {
			depth++;
		} else if (source[i] === '}' && --depth === 0) {
			return source.slice(m.index, i + 1);
		}
	}
	return source.slice(m.index);
}

/** The parts of a finished tool run the formatters need. */
export interface ToolRunOutput {
	readonly code: number | null;
	readonly stdout: string;
	readonly stderr: string;
}

/** Lines pycdc prints before any source (its banner and the file name). */
const PYCDC_HEADER = /^#\s*(Source Generated with Decompyle\+\+|File: |Internal filename: |Bytecode version: )/;

/**
 * How pycdc did: `complete` source, `partial` source (bytecode it doesn't fully support, common for
 * new Python versions), or `failed` (no source at all).
 */
export function pycdcOutcome(run: ToolRunOutput): 'complete' | 'partial' | 'failed' {
	const source = run.stdout.split(/\r?\n/).filter(line => line.trim() && !PYCDC_HEADER.test(line.trim()));
	if (!source.length) {
		return 'failed';
	}
	return run.code !== 0 || /Decompyle incomplete/i.test(run.stdout) || /Unsupported (opcode|Node type|argument)/i.test(run.stderr) ? 'partial' : 'complete';
}

/**
 * The answer for a compiled Python file: pycdc's source when it is complete, otherwise the
 * disassembly from pycdas (after pycdc's partial source when there is some). `pycdcFailure`
 * explains a failed pycdc run; `pycdas` is undefined when it wasn't run or isn't installed.
 */
export function formatPythonRecovery(name: string, pycdc: ToolRunOutput, pycdcFailure: string, pycdas: ToolRunOutput | undefined): string {
	const outcome = pycdcOutcome(pycdc);
	const source = pycdc.stdout.trim();
	if (outcome === 'complete') {
		return `Python source recovered from ${name} by pycdc (may be incomplete for new Python versions):\n${source}`;
	}
	// pycdas exits with 0 even for files it can't read ("Bad MAGIC!", then "(Python -1.-1)" and "<NULL>").
	const disassembly = pycdas && pycdas.code === 0 && pycdas.stdout.trim() && !/Bad MAGIC/i.test(pycdas.stderr) && !/\(Python -1\.-1\)/.test(pycdas.stdout) ? pycdas.stdout.trim() : undefined;
	if (outcome === 'partial') {
		return disassembly
			? `pycdc could only partly decompile ${name} (bytecode it doesn't fully support). Its partial source comes first, then the complete bytecode disassembly from pycdas; fill the gaps from the disassembly and say which parts are your reconstruction.\n${source}\n---- pycdas disassembly ----\n${disassembly}`
			: `pycdc could only partly decompile ${name} (bytecode it doesn't fully support); missing parts are marked in the source:\n${source}`;
	}
	return disassembly
		? `pycdc could not decompile ${name} (${pycdcFailure}), so here is its bytecode disassembly from pycdas; explain it as Python yourself and say that it is your reconstruction.\n${disassembly}`
		: pycdcFailure;
}
