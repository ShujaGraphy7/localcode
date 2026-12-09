/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import Anthropic from '@anthropic-ai/sdk';
import type { BetaContentBlockParam, BetaMessageStreamParams, BetaRawMessageStreamEvent, BetaThinkingConfigAdaptive } from '@anthropic-ai/sdk/resources/beta/messages/messages';
import type { ModelInfo } from '@anthropic-ai/sdk/resources/models';
import { ChatChunk, ChatRequest, FimRequest, LocalEndpoint, LocalModel, LocalModelError, ModelProvider, RateLimitedError } from '../localModels';
import { DEFAULT_ANTHROPIC_MODEL, IndexedToolCall, LruMap, RawContentBlock, SERVER_SIDE_FALLBACK_BETA, THINKING_BINDING_BETA, anthropicModelFeatures, callsAfterLastFallback, chooseEffort, parseToolInput, toAnthropicConversation, toAnthropicTools, toReplayBlocks } from '../anthropicMessages';

/** Output budget for a streamed reply when neither the request nor the model list sets one. */
const DEFAULT_MAX_TOKENS = 32_000;
/** Upper bound for any reply's output budget, whatever the model list reports. */
const MAX_TOKENS_CAP = 128_000;
/** How many agent-loop responses keep their original content blocks for replay. */
const REPLAY_CAPACITY = 64;

/**
 * Body params SDK 0.82.0 does not type yet. They are sent through the SDK's documented mechanism for
 * undocumented params: extra keys on the params object are forwarded in the JSON body unchanged.
 */
interface UntypedBodyParams {
	/** Server-side refusal fallback (beta `server-side-fallback-2026-07-01`). */
	fallbacks?: 'default';
	thinking?: BetaThinkingConfigAdaptive & {
		/** Preserved-thinking controls (beta `thinking-binding-controls-2026-08-01`). */
		block_binding?: { prefix_mismatch_behavior: 'drop_block' | 'error' };
	};
}

/** Refusal details as streamed on `message_delta`; the category set is wider than SDK 0.82.0 types. */
interface StopDetails {
	readonly category?: string | null;
}

/** The parts of a streamed reply the provider reads; satisfied by the SDK's `BetaMessageStream`. */
export interface AnthropicStreamLike extends AsyncIterable<BetaRawMessageStreamEvent> {
	finalMessage(): Promise<{ content: readonly unknown[] }>;
}

/** The parts of the SDK client the provider uses, so tests can supply a fake. */
export interface AnthropicClientLike {
	readonly beta: { readonly messages: { stream(params: BetaMessageStreamParams, options?: { signal?: AbortSignal }): AnthropicStreamLike } };
	readonly models: { list(params?: { limit?: number }, options?: { signal?: AbortSignal; timeout?: number }): AsyncIterable<ModelInfo> };
}

function createClient(endpoint: LocalEndpoint): AnthropicClientLike {
	return new Anthropic({ apiKey: endpoint.apiKey ?? '', baseURL: endpoint.baseUrl || 'https://api.anthropic.com' });
}

/**
 * Output budget for one reply: the request's own limit, else the model's reported output limit, else
 * a default; never above the model's limit (when known) or {@link MAX_TOKENS_CAP}.
 */
export function outputBudget(requested: number | undefined, modelLimit: number | undefined): number {
	return Math.min(requested ?? modelLimit ?? DEFAULT_MAX_TOKENS, modelLimit ?? MAX_TOKENS_CAP, MAX_TOKENS_CAP);
}

/** Maps typed SDK errors to LocalCode's errors; aborts and connection errors pass through unchanged. */
export function toLocalCodeError(error: unknown): unknown {
	if (!(error instanceof Anthropic.APIError) || error instanceof Anthropic.APIUserAbortError || error instanceof Anthropic.APIConnectionError) {
		return error;
	}
	const status = error.status ?? 0;
	if (error instanceof Anthropic.RateLimitError || status === 429 || status === 529 || error.type === 'overloaded_error') {
		const retryAfter = error.headers?.get('retry-after')?.trim();
		const seconds = retryAfter && /^\d+(\.\d+)?$/.test(retryAfter) ? Number(retryAfter) : 30;
		return new RateLimitedError(`Anthropic is ${status === 429 ? 'rate limiting requests' : 'overloaded'} (${status}): ${error.message.slice(0, 300)}`, status || 429, Math.round(seconds * 1000));
	}
	if (error instanceof Anthropic.AuthenticationError) {
		return new LocalModelError('Anthropic rejected the API key. Check the key in Manage Free AI Providers.', 401);
	}
	if (error instanceof Anthropic.PermissionDeniedError) {
		return new LocalModelError(`Your Anthropic API key can't use this model or feature (403): ${error.message.slice(0, 300)}`, 403);
	}
	return new LocalModelError(`Anthropic request failed (${status}): ${error.message.slice(0, 500)}`, status || undefined);
}

/** Claude models through the Anthropic Messages API with the user's own API key (official SDK). */
export class AnthropicProvider implements ModelProvider {
	readonly kind = 'anthropic' as const;

	/** Original assistant content (thinking + text + tool_use) of recent responses, by first tool call id. */
	private readonly replay = new LruMap<string, readonly BetaContentBlockParam[]>(REPLAY_CAPACITY);
	constructor(private readonly clientFor: (endpoint: LocalEndpoint) => AnthropicClientLike = createClient) { }

	async listModels(endpoint: LocalEndpoint, signal?: AbortSignal): Promise<LocalModel[]> {
		if (!endpoint.apiKey) {
			return [];
		}
		const models: LocalModel[] = [];
		const toModel = (name: string, contextLength?: number, maxOutputTokens?: number): LocalModel => ({ id: `${endpoint.id}/${name}`, name, endpoint, family: 'claude', toolCalling: true, ...(contextLength ? { contextLength } : {}), ...(maxOutputTokens ? { maxOutputTokens } : {}) });
		try {
			for await (const info of this.clientFor(endpoint).models.list({ limit: 100 }, { signal, timeout: 10_000 })) {
				models.push(toModel(info.id, info.max_input_tokens ?? undefined, info.max_tokens ?? undefined));
			}
			return models;
		} catch (error) {
			if (models.length) {
				return models;
			}
			// The key was accepted but the listing broke (server error): offer the default model.
			const keyWorks = error instanceof Anthropic.APIError && !(error instanceof Anthropic.APIConnectionError) && (error.status ?? 0) >= 500;
			return keyWorks ? [toModel(DEFAULT_ANTHROPIC_MODEL)] : [];
		}
	}

	async *chat(request: ChatRequest): AsyncIterable<ChatChunk> {
		const modelName = request.model.name;
		const features = anthropicModelFeatures(modelName);
		const conversation = toAnthropicConversation(request.messages, id => this.replay.get(id));
		const betas: string[] = [];
		const params: BetaMessageStreamParams & UntypedBodyParams = {
			model: modelName,
			max_tokens: outputBudget(request.maxTokens, request.model.maxOutputTokens),
			messages: conversation.messages,
			...(conversation.system ? { system: conversation.system } : {}),
		};
		if (request.tools?.length) {
			params.tools = toAnthropicTools(request.tools);
			params.tool_choice = { type: 'auto' };
		}
		if (features.effort) {
			params.output_config = { effort: chooseEffort(request.tools) };
		}
		if (features.blockBinding) {
			// Adaptive is what these models run when `thinking` is omitted; the object only adds the
			// mismatch setting so earlier text-only turns drop stale thinking instead of failing.
			params.thinking = { type: 'adaptive', block_binding: { prefix_mismatch_behavior: 'drop_block' } };
			betas.push(THINKING_BINDING_BETA);
		}
		if (features.fallbacks) {
			params.fallbacks = 'default';
			betas.push(SERVER_SIDE_FALLBACK_BETA);
		}
		if (betas.length) {
			params.betas = betas;
		}

		const bytesSent = Buffer.byteLength(JSON.stringify(params));
		let bytesReceived = 0;
		let promptTokens: number | undefined;
		let completionTokens: number | undefined;
		let stopReason: string | undefined;
		let stopDetails: StopDetails | null | undefined;
		const toolBlocks = new Map<number, { id: string; name: string; json: string }>();
		const parsedCalls: IndexedToolCall[] = [];
		const fallbackIndices: number[] = [];
		const inputs = new Map<string, Record<string, unknown>>();
		let content: readonly unknown[] = [];

		try {
			const stream = this.clientFor(request.model.endpoint).beta.messages.stream(params, { signal: request.signal });
			for await (const event of stream) {
				switch (event.type) {
					case 'message_start': {
						const usage = event.message.usage;
						promptTokens = usage.input_tokens + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0);
						break;
					}
					case 'content_block_start':
						if (event.content_block.type === 'tool_use') {
							toolBlocks.set(event.index, { id: event.content_block.id, name: event.content_block.name, json: '' });
						} else if ((event.content_block as { type: string }).type === 'fallback') {
							fallbackIndices.push(event.index);
						}
						break;
					case 'content_block_delta':
						if (event.delta.type === 'text_delta') {
							bytesReceived += Buffer.byteLength(event.delta.text);
							yield { type: 'text', text: event.delta.text };
						} else if (event.delta.type === 'input_json_delta') {
							bytesReceived += Buffer.byteLength(event.delta.partial_json);
							const block = toolBlocks.get(event.index);
							if (block) {
								block.json += event.delta.partial_json;
							}
						}
						break;
					case 'content_block_stop': {
						const block = toolBlocks.get(event.index);
						if (block) {
							const input = parseToolInput(block.json);
							if (input) {
								inputs.set(block.id, input);
								parsedCalls.push({ index: event.index, call: { id: block.id, name: block.name, arguments: JSON.stringify(input) } });
							} else {
								console.warn(`[LocalCode] Skipped a Claude tool call to "${block.name}" with invalid JSON input.`);
							}
						}
						break;
					}
					case 'message_delta':
						stopReason = event.delta.stop_reason ?? stopReason;
						stopDetails = (event.delta as { stop_details?: StopDetails | null }).stop_details ?? stopDetails;
						if (event.usage.input_tokens !== null && event.usage.input_tokens !== undefined) {
							promptTokens = event.usage.input_tokens + (event.usage.cache_creation_input_tokens ?? 0) + (event.usage.cache_read_input_tokens ?? 0);
						}
						completionTokens = event.usage.output_tokens;
						break;
				}
			}
			content = (await stream.finalMessage()).content;
		} catch (error) {
			if (error instanceof Anthropic.AnthropicError && !(error instanceof Anthropic.APIError)) {
				// The SDK could not read a tool input at all (eager streaming sends it unvalidated).
				throw new LocalModelError(`Claude sent a tool call that could not be read. Try again. ${error.message.slice(0, 200)}`);
			}
			throw toLocalCodeError(error);
		}

		const usage = {
			...(promptTokens !== undefined ? { promptTokens } : {}),
			...(completionTokens !== undefined ? { completionTokens } : {}),
			bytesSent,
			bytesReceived,
		};

		if (stopReason === 'refusal') {
			// A refusal can cut a tool call off mid-input: never report that turn's tools.
			const category = stopDetails?.category;
			yield { type: 'text', text: `\n\n${category ? `Claude declined this request (${category}).` : 'Claude declined this request.'}` };
			yield { type: 'done', reason: 'refusal', usage };
			return;
		}
		if (stopReason === 'max_tokens' && toolBlocks.size) {
			// A tool input cut off at the limit can still parse; don't run it.
			yield { type: 'text', text: '\n\nClaude\'s reply reached the output token limit before a tool call was complete.' };
			yield { type: 'done', reason: 'max_tokens', usage };
			return;
		}

		// Tool calls made before a mid-output fallback are discarded, as in `toReplayBlocks`.
		const calls = callsAfterLastFallback(parsedCalls, fallbackIndices);
		if (calls.length) {
			const reported = new Set(calls.map(c => c.id));
			this.replay.set(calls[0].id, toReplayBlocks(content as RawContentBlock[], reported, inputs));
		}
		for (const call of calls) {
			yield { type: 'toolCall', call };
		}
		yield { type: 'done', reason: stopReason, usage };
	}

	async complete(_request: FimRequest): Promise<string> {
		throw new LocalModelError('Claude models do not support fill-in-the-middle completion. Choose a local model for Tab autocomplete.');
	}

	async warmUp(_model: LocalModel): Promise<void> {
		// Hosted models need no loading.
	}
}
