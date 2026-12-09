/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Pure helpers for the Anthropic (Claude) provider: mapping LocalCode chat messages to Messages API
 * params, choosing the effort level, validating streamed tool input, and keeping the original
 * assistant content blocks so thinking can be replayed unchanged within an agent loop.
 */

import type { BetaContentBlockParam, BetaMessageParam, BetaTool } from '@anthropic-ai/sdk/resources/beta/messages/messages';
import { ChatMessage, ToolCall, ToolDefinition } from './localModels';

/** Beta that allows `thinking.block_binding.prefix_mismatch_behavior` (preserved-thinking controls). */
export const THINKING_BINDING_BETA = 'thinking-binding-controls-2026-08-01';
/** Beta for server-side refusal fallbacks; the `fallbacks: "default"` form needs this version. */
export const SERVER_SIDE_FALLBACK_BETA = 'server-side-fallback-2026-07-01';
/** Used when the model list can't be read but the key works. */
export const DEFAULT_ANTHROPIC_MODEL = 'claude-opus-5-5';

/** Tools that change the workspace; their presence means agent/edit work. */
const EDIT_TOOL_PATTERN = /editFile|createFile|run_in_terminal/;

/** Request features that depend on the model generation. */
export interface AnthropicModelFeatures {
	/** Accepts `output_config.effort`. */
	readonly effort: boolean;
	/** Thinking is adaptive when `thinking` is omitted, so `{ type: 'adaptive', block_binding }` changes nothing else. */
	readonly blockBinding: boolean;
	/** Supports server-side `fallbacks: "default"`. */
	readonly fallbacks: boolean;
}

/** Strips a trailing snapshot date such as `-20260101`. */
function baseModelName(model: string): string {
	return model.replace(/-\d{8}$/, '');
}

/** Which optional request features to send for a model id. */
export function anthropicModelFeatures(model: string): AnthropicModelFeatures {
	const name = baseModelName(model);
	const fifthGeneration = /^claude-(opus|sonnet|haiku|fable|mythos)-5(-\d+)?$/.test(name);
	return {
		effort: fifthGeneration || /^claude-(opus-4-[5-8]|sonnet-4-6)$/.test(name),
		blockBinding: fifthGeneration,
		// Documented server-side fallback support; Claude Haiku 5.5 has none.
		fallbacks: /^claude-(opus-5|opus-5-5|sonnet-5-5|fable-5-1|fable-5-2)$/.test(name),
	};
}

/** `high` for agent/edit work (tools that edit files or run commands), `medium` for asking. */
export function chooseEffort(tools: readonly ToolDefinition[] | undefined): 'high' | 'medium' {
	return tools?.some(t => EDIT_TOOL_PATTERN.test(t.name)) ? 'high' : 'medium';
}

/** Tool definitions in Messages API form, with eager input streaming on each. */
export function toAnthropicTools(tools: readonly ToolDefinition[]): BetaTool[] {
	return tools.map(t => ({
		name: t.name,
		description: t.description,
		input_schema: t.parameters as BetaTool.InputSchema,
		eager_input_streaming: true,
	}));
}

/**
 * Strictly parses a streamed tool input. Eager input streaming turns off server-side validation,
 * so the JSON can be truncated or malformed; such input returns `undefined` and is never reported.
 * An empty buffer is a call with no arguments.
 */
export function parseToolInput(json: string): Record<string, unknown> | undefined {
	if (!json.trim()) {
		return {};
	}
	try {
		const value: unknown = JSON.parse(json);
		return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
	} catch {
		return undefined;
	}
}

/** Content block shape as streamed back, loosely typed so unknown block types (e.g. `fallback`) pass through. */
export interface RawContentBlock {
	readonly type: string;
	readonly [key: string]: unknown;
}

/**
 * Turns the content blocks of one response into params that can be sent back verbatim.
 * Tool calls that were not reported (invalid input) are left out. After a mid-output server-side
 * fallback, thinking and tool_use blocks before the last `fallback` block are omitted while the
 * `fallback` block stays where it appeared, as the API requires.
 */
export function toReplayBlocks(content: readonly RawContentBlock[], reportedToolIds: ReadonlySet<string>, toolInputs: ReadonlyMap<string, Record<string, unknown>>): BetaContentBlockParam[] {
	let lastFallback = -1;
	content.forEach((b, i) => {
		if (b.type === 'fallback') {
			lastFallback = i;
		}
	});
	const out: BetaContentBlockParam[] = [];
	content.forEach((b, i) => {
		const beforeFallback = i < lastFallback;
		switch (b.type) {
			case 'text':
				if (typeof b.text === 'string' && b.text) {
					out.push({ type: 'text', text: b.text });
				}
				break;
			case 'thinking':
				if (!beforeFallback) {
					out.push({ type: 'thinking', thinking: String(b.thinking ?? ''), signature: String(b.signature ?? '') });
				}
				break;
			case 'redacted_thinking':
				if (!beforeFallback) {
					out.push({ type: 'redacted_thinking', data: String(b.data ?? '') });
				}
				break;
			case 'tool_use': {
				const id = String(b.id);
				if (!beforeFallback && reportedToolIds.has(id)) {
					out.push({ type: 'tool_use', id, name: String(b.name), input: toolInputs.get(id) ?? {} });
				}
				break;
			}
			default:
				// `fallback` and other blocks go back exactly as received.
				out.push({ ...b } as unknown as BetaContentBlockParam);
		}
	});
	return out;
}

/** A reported tool call with the stream index of its `tool_use` content block. */
export interface IndexedToolCall {
	readonly index: number;
	readonly call: ToolCall;
}

/**
 * The tool calls to report: only those whose content block comes after the last `fallback` block,
 * since everything before a mid-output fallback is discarded (matches {@link toReplayBlocks}).
 */
export function callsAfterLastFallback(calls: readonly IndexedToolCall[], fallbackIndices: readonly number[]): ToolCall[] {
	const lastFallback = fallbackIndices.length ? Math.max(...fallbackIndices) : -1;
	return calls.filter(c => c.index > lastFallback).map(c => c.call);
}

/** Keeps only the `tool_use` blocks whose ids are in `keepIds`; other blocks are unchanged. */
function withAnsweredToolUses(blocks: readonly BetaContentBlockParam[], keepIds: ReadonlySet<string>): BetaContentBlockParam[] {
	return blocks.filter(b => b.type !== 'tool_use' || keepIds.has(b.id));
}

/** Looks up the original content blocks of an earlier response by its first tool call id. */
export type ReplayLookup = (firstToolCallId: string) => readonly BetaContentBlockParam[] | undefined;

/** Messages API params built from LocalCode chat messages. */
export interface AnthropicConversation {
	readonly system?: string;
	readonly messages: BetaMessageParam[];
}

function parseArguments(args: string): Record<string, unknown> {
	return parseToolInput(args) ?? {};
}

/**
 * Maps LocalCode chat messages to the Messages API: system messages go to the top-level `system`,
 * assistant tool calls become `tool_use` blocks (or the stored original blocks, when known), tool
 * results become `tool_result` blocks in a user message, consecutive messages of one role are
 * merged into one, and the conversation always starts with a user message.
 */
export function toAnthropicConversation(messages: readonly ChatMessage[], replay?: ReplayLookup): AnthropicConversation {
	const system: string[] = [];
	const out: { role: 'user' | 'assistant'; content: BetaContentBlockParam[] }[] = [];
	const push = (role: 'user' | 'assistant', blocks: readonly BetaContentBlockParam[]) => {
		if (!blocks.length) {
			return;
		}
		const last = out[out.length - 1];
		if (last?.role === role) {
			last.content.push(...blocks);
		} else {
			out.push({ role, content: [...blocks] });
		}
	};

	for (const m of messages) {
		switch (m.role) {
			case 'system':
				if (m.content) {
					system.push(m.content);
				}
				break;
			case 'user':
				push('user', [
					...(m.images ?? []).filter(i => /^image\/(jpeg|png|gif|webp)$/.test(i.mimeType)).map((i): BetaContentBlockParam => ({ type: 'image', source: { type: 'base64', media_type: i.mimeType as 'image/png', data: i.data } })),
					...(m.content ? [{ type: 'text' as const, text: m.content }] : []),
				]);
				break;
			case 'tool':
				push('user', [{ type: 'tool_result', tool_use_id: m.toolCallId ?? '', ...(m.content ? { content: m.content } : {}) }]);
				break;
			case 'assistant': {
				const stored = m.toolCalls?.length ? replay?.(m.toolCalls[0].id) : undefined;
				if (stored) {
					// Replay only the tool calls VS Code saw (and will answer); a `tool_use` without a result is rejected.
					push('assistant', withAnsweredToolUses(stored, new Set((m.toolCalls ?? []).map(c => c.id))));
					break;
				}
				const blocks: BetaContentBlockParam[] = m.content ? [{ type: 'text', text: m.content }] : [];
				for (const call of m.toolCalls ?? []) {
					blocks.push({ type: 'tool_use', id: call.id, name: call.name, input: parseArguments(call.arguments) });
				}
				push('assistant', blocks);
				break;
			}
		}
	}

	if (out[0]?.role !== 'user') {
		out.unshift({ role: 'user', content: [{ type: 'text', text: 'Continue.' }] });
	}
	return { ...(system.length ? { system: system.join('\n\n') } : {}), messages: out };
}

/** A small least-recently-used map; the oldest entry is dropped when full. */
export class LruMap<K, V> {
	private readonly entries = new Map<K, V>();

	constructor(private readonly capacity: number) { }

	get(key: K): V | undefined {
		const value = this.entries.get(key);
		if (value !== undefined) {
			this.entries.delete(key);
			this.entries.set(key, value);
		}
		return value;
	}

	set(key: K, value: V): void {
		this.entries.delete(key);
		this.entries.set(key, value);
		while (this.entries.size > this.capacity) {
			const oldest = this.entries.keys().next();
			if (oldest.done) {
				break;
			}
			this.entries.delete(oldest.value);
		}
	}

	get size(): number {
		return this.entries.size;
	}
}
