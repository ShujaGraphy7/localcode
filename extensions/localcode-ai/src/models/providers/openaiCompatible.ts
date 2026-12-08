/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ChatChunk, ChatMessage, ChatRequest, FetchLike, FimRequest, LocalEndpoint, LocalModel, LocalModelError, ModelProvider, ToolsUnsupportedError, looksLikeToolsUnsupported, toRateLimitedError } from '../localModels';
import { cleanFimCompletion, fimTemplateFor } from '../fim';
import { ByteCounter, ensureOk, readSseData, timeoutSignal } from '../streaming';
import { isEmbeddingModel } from './ollama';
import { visionFromName } from '../modelCapabilities';

interface OpenAIModelsResponse {
	data?: { id: string; owned_by?: string }[];
}

/** Token counts some servers add to a stream chunk (usually the last one). */
interface OpenAIUsage {
	prompt_tokens?: number;
	completion_tokens?: number;
}

interface OpenAIStreamChunk {
	choices?: {
		delta?: {
			content?: string | null;
			tool_calls?: { index: number; id?: string; function?: { name?: string; arguments?: string } }[];
		};
		finish_reason?: string | null;
	}[];
	usage?: OpenAIUsage | null;
	/** Groq reports usage here. */
	x_groq?: { usage?: OpenAIUsage | null };
	error?: { message?: string };
}

/**
 * Any server speaking the OpenAI REST dialect on localhost:
 * LM Studio (:1234), llama.cpp server (:8080), vLLM (:8000), Jan (:1337), LocalAI, KoboldCpp, etc.
 */
export class OpenAICompatibleProvider implements ModelProvider {
	readonly kind = 'openai-compatible';

	constructor(private readonly fetchFn: FetchLike) { }

	private headers(endpoint: LocalEndpoint): Record<string, string> {
		const h: Record<string, string> = { 'Content-Type': 'application/json' };
		if (endpoint.apiKey) {
			h['Authorization'] = `Bearer ${endpoint.apiKey}`;
		}
		return h;
	}

	async listModels(endpoint: LocalEndpoint, signal?: AbortSignal): Promise<LocalModel[]> {
		try {
			const res = await this.fetchFn(`${endpoint.baseUrl}/v1/models`, { headers: this.headers(endpoint), signal: timeoutSignal(3000, signal) });
			if (!res.ok) {
				return [];
			}
			const body = await res.json() as OpenAIModelsResponse;
			return (body.data ?? [])
				.filter(m => !isEmbeddingModel(m.id))
				.map(m => ({ id: `${endpoint.id}/${m.id}`, name: m.id, endpoint, vision: visionFromName(m.id) }));
		} catch {
			return [];
		}
	}

	async *chat(request: ChatRequest): AsyncIterable<ChatChunk> {
		const body: Record<string, unknown> = {
			model: request.model.name,
			messages: request.messages.map(toOpenAIMessage),
			stream: true,
			...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
			...(request.maxTokens !== undefined ? { max_tokens: request.maxTokens } : {}),
		};
		if (request.tools?.length) {
			body.tools = request.tools.map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }));
		}

		const bodyText = JSON.stringify(body);
		const res = await this.fetchFn(`${request.model.endpoint.baseUrl}${request.model.endpoint.chatPath ?? '/v1/chat/completions'}`, {
			method: 'POST',
			headers: this.headers(request.model.endpoint),
			body: bodyText,
			signal: request.signal,
		});
		if (!res.ok) {
			const text = await res.text().catch(() => '');
			if (request.tools?.length && looksLikeToolsUnsupported(res.status, text)) {
				throw new ToolsUnsupportedError(request.model.name);
			}
			const limited = toRateLimitedError(res.status, text, res.headers.get('retry-after'));
			if (limited) {
				throw limited;
			}
			throw new LocalModelError(`Chat request failed (${res.status}): ${text.slice(0, 500)}`, res.status);
		}
		if (!res.body) {
			throw new LocalModelError('Server returned an empty body');
		}

		// Tool call arguments stream in fragments keyed by index; accumulate then emit at the end.
		const pending = new Map<number, { id: string; name: string; args: string }>();
		let finishReason: string | undefined;
		const received: ByteCounter = { bytes: 0 };
		let tokens: OpenAIUsage | undefined;

		for await (const chunk of readSseData<OpenAIStreamChunk>(res.body, request.signal, received)) {
			if (chunk.error) {
				throw new LocalModelError(chunk.error.message ?? 'Unknown server error');
			}
			const usage = chunk.usage ?? chunk.x_groq?.usage;
			if (usage) {
				tokens = usage;
			}
			const choice = chunk.choices?.[0];
			if (!choice) {
				continue;
			}
			if (choice.delta?.content) {
				yield { type: 'text', text: choice.delta.content };
			}
			for (const tc of choice.delta?.tool_calls ?? []) {
				const entry = pending.get(tc.index) ?? { id: tc.id ?? `call_${tc.index}`, name: '', args: '' };
				if (tc.id) {
					entry.id = tc.id;
				}
				if (tc.function?.name) {
					entry.name += tc.function.name;
				}
				if (tc.function?.arguments) {
					entry.args += tc.function.arguments;
				}
				pending.set(tc.index, entry);
			}
			if (choice.finish_reason) {
				finishReason = choice.finish_reason;
			}
		}

		for (const [, c] of [...pending.entries()].sort((a, b) => a[0] - b[0])) {
			yield { type: 'toolCall', call: { id: c.id, name: c.name, arguments: c.args || '{}' } };
		}
		yield {
			type: 'done',
			reason: finishReason,
			usage: {
				...(typeof tokens?.prompt_tokens === 'number' ? { promptTokens: tokens.prompt_tokens } : {}),
				...(typeof tokens?.completion_tokens === 'number' ? { completionTokens: tokens.completion_tokens } : {}),
				bytesSent: Buffer.byteLength(bodyText),
				bytesReceived: received.bytes,
			},
		};
	}

	async warmUp(_model: LocalModel): Promise<void> {
		// OpenAI-compatible servers (LM Studio, llama.cpp, vLLM, ...) manage model loading themselves.
	}

	async complete(request: FimRequest): Promise<string> {
		const template = fimTemplateFor(request.model.name, request.model.family);
		const stop = [...(request.stop ?? []), ...(template?.stop ?? [])];
		const body: Record<string, unknown> = {
			model: request.model.name,
			max_tokens: request.maxTokens ?? 128,
			temperature: 0.1,
			stream: false,
			stop: stop.slice(0, 4), // OpenAI dialect caps stop sequences at 4; the rest are trimmed client-side
		};
		if (template) {
			body.prompt = template.build(request.prefix, request.suffix);
		} else {
			body.prompt = request.prefix;
			body.suffix = request.suffix;
		}

		const res = await ensureOk(await this.fetchFn(`${request.model.endpoint.baseUrl}/v1/completions`, {
			method: 'POST',
			headers: this.headers(request.model.endpoint),
			body: JSON.stringify(body),
			signal: request.signal,
		}), 'Completion');
		const json = await res.json() as { choices?: { text?: string }[] };
		return cleanFimCompletion(json.choices?.[0]?.text ?? '', request.suffix, stop);
	}
}

function toOpenAIMessage(m: ChatMessage): Record<string, unknown> {
	if (m.role === 'tool') {
		return { role: 'tool', content: m.content, tool_call_id: m.toolCallId ?? '' };
	}
	const content = m.images?.length && m.role === 'user'
		? [{ type: 'text', text: m.content }, ...m.images.map(i => ({ type: 'image_url', image_url: { url: `data:${i.mimeType};base64,${i.data}` } }))]
		: m.content;
	const out: Record<string, unknown> = { role: m.role, content };
	if (m.toolCalls?.length) {
		out.tool_calls = m.toolCalls.map(c => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.arguments } }));
	}
	return out;
}
