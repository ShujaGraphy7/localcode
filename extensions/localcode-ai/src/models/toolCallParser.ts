/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ToolCall, ToolDefinition } from './localModels';

/**
 * Many local models (e.g. qwen2.5-coder via Ollama) "call" tools by writing JSON into the
 * message text instead of using the native tool_calls field. Models without native tool
 * support are prompted to do the same. This extracts those calls.
 *
 * Recognized shapes (anywhere in the text, optionally inside ```json fences or <tool_call> tags):
 *   {"name": "read_file", "arguments": {...}}
 *   {"tool": "read_file", "args": {...}}          (also "parameters"/"input")
 *   {"function": {"name": "...", "arguments": ...}}
 */
export interface ParsedToolText {
	readonly calls: ToolCall[];
	/** The text with tool-call JSON removed (what to show the user as prose). */
	readonly prose: string;
}

export function parseToolCallsFromText(text: string, tools: readonly ToolDefinition[]): ParsedToolText {
	const known = new Set(tools.map(t => t.name));
	const calls: ToolCall[] = [];
	const removeRanges: [number, number][] = [];

	for (const { start, end, json } of findJsonObjects(text)) {
		const call = toToolCall(json, known, calls.length);
		if (call) {
			calls.push(call);
			removeRanges.push(expandToWrapper(text, start, end));
		}
	}

	let prose = text;
	for (const [s, e] of removeRanges.sort((a, b) => b[0] - a[0])) {
		prose = prose.slice(0, s) + prose.slice(e);
	}
	return { calls, prose: prose.replace(/\n{3,}/g, '\n\n').trim() };
}

function toToolCall(value: unknown, known: Set<string>, index: number): ToolCall | undefined {
	if (!value || typeof value !== 'object') {
		return undefined;
	}
	const o = value as Record<string, unknown>;
	const fn = (o.function && typeof o.function === 'object' ? o.function : o) as Record<string, unknown>;
	const name = (fn.name ?? fn.tool ?? fn.tool_name) as unknown;
	if (typeof name !== 'string' || !known.has(name)) {
		return undefined;
	}
	const args = fn.arguments ?? fn.args ?? fn.parameters ?? fn.input ?? {};
	return {
		id: `text_call_${index}`,
		name,
		arguments: typeof args === 'string' ? args : JSON.stringify(args),
	};
}

/** Finds balanced top-level `{...}` spans that parse as JSON (string-aware brace matching). */
function* findJsonObjects(text: string): Iterable<{ start: number; end: number; json: unknown }> {
	let i = 0;
	while (i < text.length) {
		const start = text.indexOf('{', i);
		if (start < 0) {
			return;
		}
		const end = matchBrace(text, start);
		if (end < 0) {
			i = start + 1;
			continue;
		}
		try {
			yield { start, end: end + 1, json: parseLenient(text.slice(start, end + 1)) };
			i = end + 1;
		} catch {
			i = start + 1;
		}
	}
}

/**
 * JSON.parse, retried with raw newlines and tabs inside string literals escaped: local models often
 * put multi-line code into tool arguments without escaping it.
 */
function parseLenient(json: string): unknown {
	try {
		return JSON.parse(json);
	} catch (e) {
		let out = '';
		let inString = false;
		for (let i = 0; i < json.length; i++) {
			const ch = json[i];
			if (inString && ch === '\\') {
				out += ch + (json[++i] ?? '');
				continue;
			}
			if (ch === '"') {
				inString = !inString;
			} else if (inString && (ch === '\n' || ch === '\r' || ch === '\t')) {
				out += ch === '\n' ? '\\n' : ch === '\r' ? '\\r' : '\\t';
				continue;
			}
			out += ch;
		}
		if (out === json) {
			throw e;
		}
		return JSON.parse(out);
	}
}

/** Index of the `}` that closes the `{` at `start`, ignoring braces inside strings; -1 if not closed yet. */
export function matchBrace(text: string, start: number): number {
	let depth = 0;
	let inString = false;
	for (let i = start; i < text.length; i++) {
		const ch = text[i];
		if (inString) {
			if (ch === '\\') {
				i++;
			} else if (ch === '"') {
				inString = false;
			}
			continue;
		}
		if (ch === '"') {
			inString = true;
		} else if (ch === '{') {
			depth++;
		} else if (ch === '}') {
			depth--;
			if (depth === 0) {
				return i;
			}
		}
	}
	return -1;
}

/** If the JSON sits inside a ``` fence or <tool_call> tags, remove the wrapper too. */
function expandToWrapper(text: string, start: number, end: number): [number, number] {
	const before = text.slice(0, start);
	const after = text.slice(end);
	const fence = /```(?:json|tool_call)?\s*$/.exec(before);
	const fenceClose = /^\s*```/.exec(after);
	if (fence && fenceClose) {
		return [start - fence[0].length, end + fenceClose[0].length];
	}
	const tag = /<tool_call>\s*$/.exec(before);
	const tagClose = /^\s*<\/tool_call>/.exec(after);
	if (tag && tagClose) {
		return [start - tag[0].length, end + tagClose[0].length];
	}
	return [start, end];
}

/** System-prompt section that teaches a model without native tools how to call ours. */
export function textToolInstructions(tools: readonly ToolDefinition[]): string {
	const list = tools.map(t => `- ${t.name}: ${t.description}\n  arguments schema: ${JSON.stringify(t.parameters)}`).join('\n');
	return [
		'You can use tools. To call a tool, reply with ONLY a JSON object on its own, like:',
		'```json',
		'{"name": "<tool name>", "arguments": { ... }}',
		'```',
		'Call one tool per message, then wait for the result. When the task is finished, reply in plain text without any tool JSON.',
		'Available tools:',
		list,
	].join('\n');
}
