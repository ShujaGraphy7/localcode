/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ToolCall, ToolDefinition } from './localModels';
import { matchBrace, parseToolCallsFromText } from './toolCallParser';

/**
 * Sits between a model's text stream and the UI when tools are offered. Local models often
 * emit tool calls as JSON text; we don't want that JSON flashing up in the chat as prose.
 *
 * - If the reply *starts* like structured output (`{`, a ``` fence or `<tool_call>`), text is
 *   held back until the end and then split into prose + tool calls.
 * - Otherwise text streams through immediately, except that a block which could be a tool call
 *   (a line starting with a fence, `{` or `<tool_call>`) is held until it closes, then dropped if it
 *   is a tool call and shown if it is not.
 */
export class ToolAwareTextStream {
	private full = '';
	private emitted = 0;
	private mode: 'undecided' | 'stream' | 'buffer' = 'undecided';
	/** In stream mode: start of a block that might be a tool call and is not shown yet. */
	private heldStart: number | undefined;

	constructor(private readonly tools: readonly ToolDefinition[]) { }

	/** Feed a text delta; returns the text that may be shown now (possibly empty). */
	push(delta: string): string {
		this.full += delta;
		if (this.mode === 'undecided') {
			const trimmed = this.full.trimStart();
			if (!trimmed) {
				return '';
			}
			if (trimmed.length < 12 && /^(`{1,3}|<|\{)/.test(trimmed) && !trimmed.includes('\n')) {
				return ''; // too early to tell: "```" could be code or a JSON fence
			}
			this.mode = this.looksStructured(trimmed) ? 'buffer' : 'stream';
		}
		return this.mode === 'stream' ? this.drainStream() : '';
	}

	private drainStream(): string {
		if (!this.tools.length) {
			const out = this.full.slice(this.emitted);
			this.emitted = this.full.length;
			return out;
		}
		let out = '';
		while (true) {
			if (this.heldStart === undefined) {
				const candidate = /(?<=^|\n)[ \t]*(```|\{|<tool_call>)/g;
				candidate.lastIndex = this.emitted;
				const m = candidate.exec(this.full);
				if (!m) {
					// Keep back a trailing partial line that could still become a block start.
					const lastBreak = this.full.lastIndexOf('\n');
					const tail = this.full.slice(lastBreak + 1).trimStart();
					const safeEnd = tail && /^(`{1,2}|<[a-z_]*)$/.test(tail) ? lastBreak + 1 : this.full.length;
					const end = Math.max(this.emitted, safeEnd);
					out += this.full.slice(this.emitted, end);
					this.emitted = end;
					return out;
				}
				const blockStart = m.index;
				out += this.full.slice(this.emitted, blockStart);
				this.emitted = blockStart;
				this.heldStart = blockStart;
			}
			const end = this.blockEnd(this.heldStart);
			if (end < 0) {
				return out; // block still open
			}
			const block = this.full.slice(this.heldStart, end);
			if (!parseToolCallsFromText(block, this.tools).calls.length) {
				out += block;
			}
			this.emitted = end;
			this.heldStart = undefined;
		}
	}

	/** End (exclusive) of the block starting at `start`, or -1 while it is still open. */
	private blockEnd(start: number): number {
		const rest = this.full.slice(start);
		const lead = rest.length - rest.trimStart().length;
		const at = start + lead;
		if (this.full.startsWith('```', at)) {
			const bodyStart = this.full.indexOf('\n', at);
			const close = bodyStart < 0 ? -1 : this.full.indexOf('```', bodyStart);
			return close < 0 ? -1 : close + 3;
		}
		if (this.full.startsWith('<tool_call>', at)) {
			const close = this.full.indexOf('</tool_call>', at);
			return close < 0 ? -1 : close + '</tool_call>'.length;
		}
		const close = matchBrace(this.full, at);
		return close < 0 ? -1 : close + 1;
	}

	/** Call once the model is done. Returns remaining text to show and the extracted tool calls. */
	finish(): { text: string; calls: ToolCall[] } {
		const { calls, prose } = this.tools.length ? parseToolCallsFromText(this.full, this.tools) : { calls: [], prose: this.full };
		if (this.mode === 'stream') {
			const rest = this.full.slice(this.emitted);
			const restParsed = this.tools.length ? parseToolCallsFromText(rest, this.tools) : undefined;
			return { text: restParsed?.calls.length ? restParsed.prose : rest, calls };
		}
		// buffered or undecided: nothing shown yet
		return { text: calls.length ? prose : this.full, calls };
	}

	private looksStructured(trimmed: string): boolean {
		if (!this.tools.length) {
			return false;
		}
		if (trimmed.startsWith('{') || trimmed.startsWith('<tool_call>')) {
			return true;
		}
		// A fence counts only if it is a json/tool fence or its body starts with '{'
		return /^```(json|tool_call)?\s*\n?\s*\{/.test(trimmed) || /^```(json|tool_call)\b/.test(trimmed);
	}
}
