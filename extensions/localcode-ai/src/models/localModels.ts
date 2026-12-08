/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Core types for LocalCode's local-model layer. Everything in `common/` is free of
 * VS Code service dependencies so it can run in the renderer, a utility process or
 * electron-main, and can be unit tested with a fake `fetch`.
 */

export type ProviderKind = 'ollama' | 'openai-compatible' | 'anthropic';

export interface LocalEndpoint {
	/** Stable id, e.g. `ollama@http://127.0.0.1:11434` */
	readonly id: string;
	readonly kind: ProviderKind;
	/** Human label shown in the model picker, e.g. "Ollama" or "LM Studio" */
	readonly label: string;
	readonly baseUrl: string;
	readonly apiKey?: string;
	/** Path of the chat completions endpoint for OpenAI-compatible servers (default `/v1/chat/completions`). */
	readonly chatPath?: string;
	/** Set for free online providers; absent for servers on this machine or network. */
	readonly online?: OnlineEndpointInfo;
	/** Set for models another LocalCode computer on the local network shares (Classroom sharing). */
	readonly shared?: SharedEndpointInfo;
}

export interface SharedEndpointInfo {
	/** Stable id of the sharing computer (from its beacon). */
	readonly hostId: string;
	/** Name of the sharing computer, shown in the model picker. */
	readonly hostName: string;
}

export interface OnlineEndpointInfo {
	/** Provider id, e.g. `pollinations` */
	readonly providerId: string;
	/** Minimum time between two requests to the same model, from the provider's free limits. */
	readonly minIntervalMs: number;
	/** True for providers that work without any account or key. */
	readonly keyless: boolean;
	/** True for paid providers that use the user's own API key (Anthropic, OpenAI); never free. */
	readonly paid?: boolean;
}

export interface LocalModel {
	/** Globally unique: `${endpoint.id}/${name}` */
	readonly id: string;
	/** Model name as the runtime knows it (sent back in requests) */
	readonly name: string;
	readonly endpoint: LocalEndpoint;
	readonly family?: string;
	readonly parameterSize?: string;
	readonly quantization?: string;
	readonly sizeBytes?: number;
	/** Context window advertised by the server, when known (online catalogs report it). */
	readonly contextLength?: number;
	/** Largest output the model can produce in one reply, when the server reports it (Anthropic's model list does). */
	readonly maxOutputTokens?: number;
	/** False when the catalog says the model cannot call tools. Unknown (undefined) is treated as yes. */
	readonly toolCalling?: boolean;
	/** The model can take images (vision). */
	readonly vision?: boolean;
}

export type ChatRole = 'system' | 'user' | 'assistant' | 'tool';

export interface ToolCall {
	readonly id: string;
	readonly name: string;
	/** Raw JSON arguments string as produced by the model */
	readonly arguments: string;
}

export interface ChatMessage {
	readonly role: ChatRole;
	readonly content: string;
	readonly toolCalls?: readonly ToolCall[];
	/** For role === 'tool': the id of the call this message answers */
	readonly toolCallId?: string;
	readonly name?: string;
	/** Images (base64) for vision models. */
	readonly images?: readonly ChatImage[];
}

export interface ChatImage {
	readonly mimeType: string;
	/** Base64-encoded bytes. */
	readonly data: string;
}

export interface ToolDefinition {
	readonly name: string;
	readonly description: string;
	/** JSON schema for the arguments object */
	readonly parameters: object;
}

export interface ChatRequest {
	readonly model: LocalModel;
	readonly messages: readonly ChatMessage[];
	readonly tools?: readonly ToolDefinition[];
	readonly temperature?: number;
	readonly maxTokens?: number;
	/** Context window to request from runtimes that need it set explicitly (Ollama `num_ctx`). */
	readonly contextLength?: number;
	/** How long the runtime keeps the model loaded after the request (Ollama `keep_alive`, e.g. `30m`). */
	readonly keepAlive?: string;
	readonly signal?: AbortSignal;
}

/** Token and traffic counts of one request, reported with the final `done` chunk. */
export interface ChatUsage {
	/** Tokens in the prompt, when the server reports them. */
	readonly promptTokens?: number;
	/** Tokens generated, when the server reports them. */
	readonly completionTokens?: number;
	/** Bytes of the request body sent. */
	readonly bytesSent: number;
	/** Bytes of the response body received. */
	readonly bytesReceived: number;
}

export type ChatChunk =
	| { readonly type: 'text'; readonly text: string }
	| { readonly type: 'toolCall'; readonly call: ToolCall }
	| { readonly type: 'done'; readonly reason?: string; readonly usage?: ChatUsage };

export interface FimRequest {
	readonly model: LocalModel;
	readonly prefix: string;
	readonly suffix: string;
	readonly maxTokens?: number;
	readonly stop?: readonly string[];
	/** How long the runtime keeps the model loaded after the request (Ollama `keep_alive`). */
	readonly keepAlive?: string;
	readonly signal?: AbortSignal;
	/**
	 * Epoch milliseconds by which an answer is needed. Providers that stream stop generating at the
	 * deadline and return the complete lines produced so far.
	 */
	readonly deadline?: number;
}

export interface ModelProvider {
	readonly kind: ProviderKind;
	/** Returns [] (never throws) when the endpoint is unreachable. */
	listModels(endpoint: LocalEndpoint, signal?: AbortSignal): Promise<LocalModel[]>;
	chat(request: ChatRequest): AsyncIterable<ChatChunk>;
	/** Fill-in-the-middle completion used by Tab autocomplete. */
	complete(request: FimRequest): Promise<string>;
	/**
	 * Loads the model into memory so the next request answers quickly. Best effort, never throws.
	 * Tab autocomplete needs this: the editor cancels completions after ~750ms, which is shorter
	 * than a cold model load, so without it a model that was unloaded never comes back.
	 */
	warmUp(model: LocalModel, keepAlive?: string): Promise<void>;
}

/** Minimal fetch signature so callers can inject node/electron/test implementations. */
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export function endpointId(kind: ProviderKind, baseUrl: string): string {
	return `${kind}@${normalizeBaseUrl(baseUrl)}`;
}

export function normalizeBaseUrl(url: string): string {
	return url.trim().replace(/\/+$/, '').replace(/\/v1$/, '');
}

export class LocalModelError extends Error {
	constructor(message: string, readonly status?: number) {
		super(message);
		this.name = 'LocalModelError';
	}
}

/** Errors that mean "no network", as opposed to a provider refusing or failing a request. */
export function isNetworkError(error: unknown): boolean {
	const text = `${error instanceof Error ? `${error.message} ${(error as { cause?: { code?: string; message?: string } }).cause?.code ?? ''} ${(error as { cause?: { message?: string } }).cause?.message ?? ''}` : String(error)}`;
	return /fetch failed|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ENETUNREACH|EHOSTUNREACH|ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT|network/i.test(text);
}

/** A free service refused the request because of its rate limit or capacity; try again later. */
export class RateLimitedError extends LocalModelError {
	constructor(message: string, status: number, readonly retryAfterMs: number) {
		super(message, status);
		this.name = 'RateLimitedError';
	}
}

/**
 * Recognizes rate-limit and capacity answers (429, 503, and 402 "free limit") and reads how long
 * to wait from a `Retry-After` header or a "retry after 16s" message.
 */
export function toRateLimitedError(status: number, body: string, retryAfterHeader?: string | null): RateLimitedError | undefined {
	const outOfCredit = status === 402 && /pollen|balance|credit|quota|insufficient/i.test(body);
	const limited = status === 429 || status === 503 || outOfCredit || (status === 402 && /limit/i.test(body));
	if (!limited) {
		return undefined;
	}
	let seconds = retryAfterHeader && /^\d+$/.test(retryAfterHeader.trim()) ? Number(retryAfterHeader.trim()) : undefined;
	const m = /retry (?:after|in) (?<seconds>\d+(?:\.\d+)?)\s*s/i.exec(body);
	if (seconds === undefined && m?.groups) {
		seconds = Number(m.groups.seconds);
	}
	// An empty free balance refills slowly: leave that provider alone for an hour.
	return new RateLimitedError(`Rate limited (${status}): ${body.slice(0, 300)}`, status, Math.round((seconds ?? (outOfCredit ? 3600 : 30)) * 1000));
}

/** Thrown when a model rejects native tool calling; callers fall back to JSON-in-text tools. */
export class ToolsUnsupportedError extends LocalModelError {
	constructor(model: string) {
		super(`Model "${model}" does not support native tool calling`);
		this.name = 'ToolsUnsupportedError';
	}
}

/**
 * The runtime's model process stopped or couldn't get the memory it needs before answering (for
 * Ollama: the runner crashed or the model didn't fit). Thrown before any reply arrives, so callers
 * can retry, for example with a smaller context window.
 */
export class ModelProcessError extends LocalModelError {
	constructor(message: string, status?: number) {
		super(message, status);
		this.name = 'ModelProcessError';
	}
}

/** Ollama answers that mean its model process crashed or ran out of memory (Windows says `wsarecv`). */
export function looksLikeModelProcessFailure(status: number | undefined, message: string): boolean {
	return status === 500 && /forcibly closed|wsarecv|connection reset|broken pipe|unexpected EOF|runner process (has )?(terminated|no longer running)|exit status|error was encountered while running the model|out of memory|insufficient memory|requires more system memory/i.test(message);
}

export function looksLikeToolsUnsupported(status: number | undefined, message: string): boolean {
	return (status === 400 || status === 500) && /does not support tools|tool(s)? (is|are) not supported|tool_choice|function calling/i.test(message);
}
