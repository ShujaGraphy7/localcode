/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { LocalModelError } from './localModels';

/** Counts the bytes read from a response body; pass one to the readers below to measure traffic. */
export interface ByteCounter {
	bytes: number;
}

/** Yields decoded lines from a byte stream, handling chunk boundaries. Adds the bytes read to `counter`. */
export async function* readLines(body: ReadableStream<Uint8Array>, signal?: AbortSignal, counter?: ByteCounter): AsyncIterable<string> {
	const reader = body.getReader();
	const decoder = new TextDecoder();
	let buffer = '';
	try {
		while (true) {
			if (signal?.aborted) {
				return;
			}
			const { done, value } = await reader.read();
			if (done) {
				break;
			}
			if (counter) {
				counter.bytes += value.byteLength;
			}
			buffer += decoder.decode(value, { stream: true });
			let newline: number;
			while ((newline = buffer.indexOf('\n')) >= 0) {
				const line = buffer.slice(0, newline).replace(/\r$/, '');
				buffer = buffer.slice(newline + 1);
				yield line;
			}
		}
		buffer += decoder.decode();
		if (buffer.length) {
			yield buffer;
		}
	} finally {
		reader.releaseLock();
	}
}

/** Newline-delimited JSON (Ollama). */
export async function* readNdjson<T>(body: ReadableStream<Uint8Array>, signal?: AbortSignal, counter?: ByteCounter): AsyncIterable<T> {
	for await (const line of readLines(body, signal, counter)) {
		const trimmed = line.trim();
		if (trimmed) {
			yield JSON.parse(trimmed) as T;
		}
	}
}

/** Server-sent events `data:` payloads (OpenAI-compatible). Stops at `[DONE]`. */
export async function* readSseData<T>(body: ReadableStream<Uint8Array>, signal?: AbortSignal, counter?: ByteCounter): AsyncIterable<T> {
	for await (const line of readLines(body, signal, counter)) {
		if (!line.startsWith('data:')) {
			continue;
		}
		const data = line.slice(5).trim();
		if (data === '[DONE]') {
			return;
		}
		if (data) {
			yield JSON.parse(data) as T;
		}
	}
}

export async function ensureOk(response: Response, what: string): Promise<Response> {
	if (!response.ok) {
		let detail = '';
		try {
			detail = (await response.text()).slice(0, 500);
		} catch {
			// ignore
		}
		throw new LocalModelError(`${what} failed (${response.status})${detail ? `: ${detail}` : ''}`, response.status);
	}
	return response;
}

/** AbortSignal that fires after `ms` or when `parent` aborts. */
export function timeoutSignal(ms: number, parent?: AbortSignal): AbortSignal {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), ms);
	parent?.addEventListener('abort', () => controller.abort(), { once: true });
	controller.signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
	return controller.signal;
}
