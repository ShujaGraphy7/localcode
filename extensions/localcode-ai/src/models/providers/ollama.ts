/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ChatChunk, ChatMessage, ChatRequest, FetchLike, FimRequest, LocalEndpoint, LocalModel, LocalModelError, ModelProcessError, ModelProvider, ToolsUnsupportedError, looksLikeModelProcessFailure, looksLikeToolsUnsupported } from '../localModels';
import { cleanFimCompletion, fimTemplateFor } from '../fim';
import { visionFromName } from '../modelCapabilities';
import { ensureOk, readNdjson, timeoutSignal } from '../streaming';

interface OllamaTagsResponse {
	models?: {
		name: string;
		model?: string;
		size?: number;
		details?: { family?: string; families?: string[]; parameter_size?: string; quantization_level?: string };
	}[];
}

interface OllamaToolCall {
	id?: string;
	function: { name: string; arguments: unknown };
}

interface OllamaChatChunk {
	message?: { role: string; content?: string; thinking?: string; tool_calls?: OllamaToolCall[] };
	done?: boolean;
	done_reason?: string;
	error?: string;
	prompt_eval_count?: number;
	eval_count?: number;
}

/** Talks to Ollama's native API (default http://127.0.0.1:11434). */
export class OllamaProvider implements ModelProvider {
	readonly kind = 'ollama';

	constructor(private readonly fetchFn: FetchLike) { }

	async listModels(endpoint: LocalEndpoint, signal?: AbortSignal): Promise<LocalModel[]> {
		try {
			const res = await this.fetchFn(`${endpoint.baseUrl}/api/tags`, { signal: timeoutSignal(3000, signal) });
			if (!res.ok) {
				return [];
			}
			const body = await res.json() as OllamaTagsResponse;
			return (body.models ?? [])
				.filter(m => !isEmbeddingModel(m.name, m.details?.family))
				.map(m => ({
					id: `${endpoint.id}/${m.name}`,
					name: m.name,
					endpoint,
					family: m.details?.family,
					parameterSize: m.details?.parameter_size,
					quantization: m.details?.quantization_level,
					sizeBytes: m.size,
					vision: visionFromName(m.name, m.details?.families ?? []),
				}));
		} catch {
			return [];
		}
	}

	async *chat(request: ChatRequest): AsyncIterable<ChatChunk> {
		const body: Record<string, unknown> = {
			model: request.model.name,
			messages: request.messages.map(toOllamaMessage),
			stream: true,
			options: {
				...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
				...(request.maxTokens !== undefined ? { num_predict: request.maxTokens } : {}),
				...(request.contextLength !== undefined ? { num_ctx: request.contextLength } : {}),
			},
			keep_alive: request.keepAlive ?? '30m',
		};
		if (request.tools?.length) {
			body.tools = request.tools.map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }));
		}

		const json = JSON.stringify(body);
		const bytesSent = Buffer.byteLength(json);
		const res = await this.fetchFn(`${request.model.endpoint.baseUrl}/api/chat`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: json,
			signal: request.signal,
		});
		if (!res.ok) {
			const text = await res.text().catch(() => '');
			if (request.tools?.length && looksLikeToolsUnsupported(res.status, text)) {
				throw new ToolsUnsupportedError(request.model.name);
			}
			if (looksLikeModelProcessFailure(res.status, text)) {
				throw new ModelProcessError(`Ollama chat failed (${res.status}): ${text.slice(0, 500)}`, res.status);
			}
			throw new LocalModelError(`Ollama chat failed (${res.status}): ${text.slice(0, 500)}`, res.status);
		}
		if (!res.body) {
			throw new LocalModelError('Ollama returned an empty body');
		}

		let callIndex = 0;
		const received = { bytes: 0 };
		for await (const chunk of readNdjson<OllamaChatChunk>(countBytes(res.body, received), request.signal)) {
			if (chunk.error) {
				throw new LocalModelError(`Ollama: ${chunk.error}`);
			}
			const content = chunk.message?.content;
			if (content) {
				yield { type: 'text', text: content };
			}
			for (const call of chunk.message?.tool_calls ?? []) {
				const args = call.function.arguments;
				yield {
					type: 'toolCall',
					call: {
						id: call.id ?? `call_${callIndex++}`,
						name: call.function.name,
						arguments: typeof args === 'string' ? args : JSON.stringify(args ?? {}),
					},
				};
			}
			if (chunk.done) {
				yield {
					type: 'done',
					reason: chunk.done_reason,
					usage: { bytesSent, bytesReceived: received.bytes, ...(chunk.prompt_eval_count !== undefined ? { promptTokens: chunk.prompt_eval_count } : {}), ...(chunk.eval_count !== undefined ? { completionTokens: chunk.eval_count } : {}) },
				};
				return;
			}
		}
		yield { type: 'done', usage: { bytesSent, bytesReceived: received.bytes } };
	}

	async warmUp(model: LocalModel, keepAlive = '30m'): Promise<void> {
		try {
			// An empty prompt makes Ollama load the model without generating anything.
			const res = await this.fetchFn(`${model.endpoint.baseUrl}/api/generate`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ model: model.name, keep_alive: keepAlive }),
			});
			await res.text();
		} catch {
			// best effort
		}
	}

	async complete(request: FimRequest): Promise<string> {
		const base = request.model.endpoint.baseUrl;
		const template = fimTemplateFor(request.model.name, request.model.family);
		const options = {
			temperature: 0.1,
			num_predict: request.maxTokens ?? 128,
			stop: [...(request.stop ?? []), ...(template?.stop ?? [])],
		};

		const stream = request.deadline !== undefined;
		// Prefer a raw FIM prompt for known models: deterministic and works with any Modelfile template.
		const body = template
			? { model: request.model.name, prompt: template.build(request.prefix, request.suffix), raw: true, stream, options, keep_alive: request.keepAlive ?? '30m' }
			: { model: request.model.name, prompt: request.prefix, suffix: request.suffix, stream, options, keep_alive: request.keepAlive ?? '30m' };

		const abort = new AbortController();
		const onParentAbort = () => abort.abort();
		request.signal?.addEventListener('abort', onParentAbort, { once: true });
		try {
			const res = await ensureOk(await this.fetchFn(`${base}/api/generate`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(body),
				signal: abort.signal,
			}), 'Ollama completion');
			if (!stream || !res.body) {
				const json = await res.json() as { response?: string };
				return cleanFimCompletion(json.response ?? '', request.suffix, options.stop);
			}
			let text = '';
			for await (const chunk of readNdjson<{ response?: string; done?: boolean }>(res.body, abort.signal)) {
				text += chunk.response ?? '';
				if (chunk.done) {
					break;
				}
				if (Date.now() >= request.deadline!) {
					// Out of time: stop generating and keep only complete lines.
					abort.abort();
					const lastBreak = text.lastIndexOf('\n');
					text = lastBreak > 0 ? text.slice(0, lastBreak) : text;
					break;
				}
			}
			return cleanFimCompletion(text, request.suffix, options.stop);
		} finally {
			request.signal?.removeEventListener('abort', onParentAbort);
		}
	}
}

/** Passes a response body through unchanged while adding its size to `counter.bytes`. */
function countBytes(body: ReadableStream<Uint8Array>, counter: { bytes: number }): ReadableStream<Uint8Array> {
	return body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
		transform: (chunk, controller) => {
			counter.bytes += chunk.byteLength;
			controller.enqueue(chunk);
		},
	}));
}

function toOllamaMessage(m: ChatMessage): Record<string, unknown> {
	const out: Record<string, unknown> = { role: m.role, content: m.content };
	if (m.toolCalls?.length) {
		out.tool_calls = m.toolCalls.map(c => ({ function: { name: c.name, arguments: safeJson(c.arguments) } }));
	}
	if (m.role === 'tool' && m.name) {
		out.tool_name = m.name;
	}
	if (m.images?.length) {
		out.images = m.images.map(i => i.data);
	}
	return out;
}

function safeJson(s: string): unknown {
	try {
		return JSON.parse(s);
	} catch {
		return {};
	}
}

export function isEmbeddingModel(name: string, family?: string): boolean {
	const n = `${name} ${family ?? ''}`.toLowerCase();
	return /embed|bge-|nomic-bert|minilm|e5-|gte-|rerank/.test(n);
}
