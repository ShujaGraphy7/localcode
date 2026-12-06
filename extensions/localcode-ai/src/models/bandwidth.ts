/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ChatMessage } from './localModels';

/** Lines kept at the start and at the end of a shortened tool result or code block. */
const KEEP_LINES = 20;
/** Lines kept on each side in the second, stricter trimming pass. */
const KEEP_LINES_STRICT = 8;

function messageSize(m: ChatMessage): number {
	return m.content.length + (m.toolCalls ?? []).reduce((n, c) => n + c.name.length + c.arguments.length, 0);
}

function totalSize(messages: readonly ChatMessage[]): number {
	return messages.reduce((n, m) => n + messageSize(m), 0);
}

/** Keeps the first and last `keep` lines of `lines`, with a marker for what was cut in between. */
function headTail(lines: readonly string[], keep: number): string[] {
	if (lines.length <= keep * 2 + 1) {
		return [...lines];
	}
	return [...lines.slice(0, keep), `[… ${lines.length - keep * 2} lines trimmed …]`, ...lines.slice(-keep)];
}

/** Shortens every fenced code block in `text` that is longer than `keep * 2 + 1` lines. */
function trimCodeBlocks(text: string, keep: number): string {
	const lines = text.split('\n');
	const out: string[] = [];
	let fence: string | undefined;
	let body: string[] = [];
	for (const line of lines) {
		const marker = /^[ \t]*(?<fence>`{3,}|~{3,})/.exec(line)?.groups?.fence;
		if (fence === undefined) {
			out.push(line);
			if (marker) {
				fence = marker;
				body = [];
			}
		} else if (marker && marker[0] === fence[0] && marker.length >= fence.length && line.trim() === marker) {
			out.push(...headTail(body, keep), line);
			fence = undefined;
		} else {
			body.push(line);
		}
	}
	if (fence !== undefined) {
		// Unterminated block: keep it as it is.
		out.push(...body);
	}
	return out.join('\n');
}

function trimMessage(m: ChatMessage, keep: number): ChatMessage {
	const content = m.role === 'tool' ? headTail(m.content.split('\n'), keep).join('\n') : trimCodeBlocks(m.content, keep);
	return content === m.content ? m : { ...m, content };
}

/**
 * Removes tool results whose call is gone and tool calls whose result is gone, so providers never
 * see a `tool` message without the assistant `toolCalls` entry it answers (or the reverse).
 */
function pairToolMessages(messages: readonly ChatMessage[]): ChatMessage[] {
	const answered = new Set<string>();
	const called = new Set<string>();
	for (const m of messages) {
		if (m.role === 'assistant') {
			for (const c of m.toolCalls ?? []) {
				called.add(c.id);
			}
		} else if (m.role === 'tool' && m.toolCallId !== undefined && called.has(m.toolCallId)) {
			answered.add(m.toolCallId);
		}
	}
	const out: ChatMessage[] = [];
	for (const m of messages) {
		if (m.role === 'tool') {
			if (m.toolCallId !== undefined && answered.has(m.toolCallId)) {
				out.push(m);
			}
		} else if (m.role === 'assistant' && m.toolCalls?.length) {
			const toolCalls = m.toolCalls.filter(c => answered.has(c.id));
			if (toolCalls.length === m.toolCalls.length) {
				out.push(m);
			} else if (toolCalls.length || m.content) {
				out.push({ ...m, toolCalls: toolCalls.length ? toolCalls : undefined });
			}
		} else {
			out.push(m);
		}
	}
	return out;
}

/**
 * Shrinks a conversation to about `budgetChars` characters for slow or metered connections.
 * System messages and the last user message (with everything after it, such as the current agent
 * step's tool calls and results) are kept. Older turns are dropped oldest first, each with its tool
 * calls and results, and then long tool results and fenced code blocks are cut to their first and
 * last lines with a `[… N lines trimmed …]` marker.
 */
export function compactMessages(messages: readonly ChatMessage[], budgetChars = 24000): ChatMessage[] {
	if (totalSize(messages) <= budgetChars) {
		return [...messages];
	}
	let lastUser = -1;
	for (let i = messages.length - 1; i >= 0; i--) {
		if (messages[i].role === 'user') {
			lastUser = i;
			break;
		}
	}
	// Without a user message, the last message is the one to keep.
	const tailStart = lastUser >= 0 ? lastUser : Math.max(0, messages.length - 1);

	// History turns (each starts at a user message), oldest first.
	const turns: number[][] = [];
	for (let i = 0; i < tailStart; i++) {
		if (messages[i].role === 'system') {
			continue;
		}
		if (messages[i].role === 'user' || !turns.length) {
			turns.push([]);
		}
		turns[turns.length - 1].push(i);
	}

	const dropped = new Set<number>();
	let size = totalSize(messages);
	for (const turn of turns) {
		if (size <= budgetChars) {
			break;
		}
		for (const i of turn) {
			dropped.add(i);
			size -= messageSize(messages[i]);
		}
	}
	let out = pairToolMessages(messages.filter((_, i) => !dropped.has(i)));

	// Shorten long blocks: first in older messages, then everywhere except system messages.
	const firstTail = out.findIndex(m => m === messages[tailStart]);
	for (const [keep, onlyHistory] of [[KEEP_LINES, true], [KEEP_LINES, false], [KEEP_LINES_STRICT, false]] as const) {
		if (totalSize(out) <= budgetChars) {
			break;
		}
		out = out.map((m, i) => m.role === 'system' || (onlyHistory && firstTail >= 0 && i >= firstTail) ? m : trimMessage(m, keep));
	}
	return out;
}

/** Online data used on one local day. */
export interface DailyUsage {
	/** Local date, `YYYY-MM-DD`. */
	readonly date: string;
	readonly bytesSent: number;
	readonly bytesReceived: number;
	readonly requests: number;
}

/** Local calendar date of `date` as `YYYY-MM-DD`. */
export function dayKey(date: Date): string {
	const pad = (n: number) => String(n).padStart(2, '0');
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Today's counters: `daily` when it is from today, otherwise zero (the day rolled over at local midnight). */
export function rollDaily(daily: DailyUsage | undefined, now: Date): DailyUsage {
	const date = dayKey(now);
	return daily?.date === date ? daily : { date, bytesSent: 0, bytesReceived: 0, requests: 0 };
}

/** Adds one request's traffic to today's counters, rolling over first when the day changed. */
export function addDailyUsage(daily: DailyUsage | undefined, now: Date, bytesSent: number, bytesReceived: number): DailyUsage {
	const today = rollDaily(daily, now);
	return { date: today.date, bytesSent: today.bytesSent + bytesSent, bytesReceived: today.bytesReceived + bytesReceived, requests: today.requests + 1 };
}

/** True when `limitMB` is set (above 0) and today's traffic reached it. */
export function isOverDailyLimit(daily: DailyUsage | undefined, limitMB: number, now: Date): boolean {
	const today = rollDaily(daily, now);
	return limitMB > 0 && today.bytesSent + today.bytesReceived >= limitMB * 1_000_000;
}
