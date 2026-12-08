/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Embedding requests to Ollama and OpenAI-compatible servers (LM Studio…), for codebase search.

import { normalizeVector } from './embeddingModels';
import { FetchLike, LocalEndpoint, LocalModelError } from './localModels';
import { isEmbeddingModel } from './providers/ollama';

/** Embedding models a server has (the models the chat picker hides). */
export async function listEmbeddingModels(endpoint: LocalEndpoint, fetchFn: FetchLike, signal?: AbortSignal): Promise<string[]> {
	try {
		if (endpoint.kind === 'ollama') {
			const res = await fetchFn(`${endpoint.baseUrl}/api/tags`, { signal });
			if (!res.ok) {
				return [];
			}
			const body = await res.json() as { models?: { name: string; details?: { family?: string } }[] };
			return (body.models ?? []).filter(m => isEmbeddingModel(m.name, m.details?.family)).map(m => m.name);
		}
		if (endpoint.kind === 'openai-compatible') {
			const res = await fetchFn(`${endpoint.baseUrl}/v1/models`, { headers: endpoint.apiKey ? { Authorization: `Bearer ${endpoint.apiKey}` } : {}, signal });
			if (!res.ok) {
				return [];
			}
			const body = await res.json() as { data?: { id: string }[] };
			return (body.data ?? []).map(m => m.id).filter(id => isEmbeddingModel(id));
		}
	} catch {
		// server not reachable
	}
	return [];
}

/** Embeddings for a batch of texts, each normalized to length 1. */
export async function embed(endpoint: LocalEndpoint, model: string, inputs: readonly string[], fetchFn: FetchLike, options: { signal?: AbortSignal; keepAlive?: string; ctxTokens?: number } = {}): Promise<Float32Array[]> {
	if (!inputs.length) {
		return [];
	}
	if (endpoint.kind === 'ollama') {
		const res = await fetchFn(`${endpoint.baseUrl}/api/embed`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ model, input: inputs, truncate: true, keep_alive: options.keepAlive ?? '5m', ...(options.ctxTokens ? { options: { num_ctx: options.ctxTokens } } : {}) }),
			signal: options.signal,
		});
		if (!res.ok) {
			const text = await res.text().catch(() => '');
			throw new LocalModelError(res.status === 404 || /not found/i.test(text) ? `The embedding model ${model} is not installed in Ollama.` : `Embedding failed (${res.status}): ${text.slice(0, 200)}`, res.status);
		}
		const body = await res.json() as { embeddings?: number[][] };
		if (!body.embeddings || body.embeddings.length !== inputs.length) {
			throw new LocalModelError('The embedding server returned an unexpected answer.');
		}
		return body.embeddings.map(normalizeVector);
	}
	const res = await fetchFn(`${endpoint.baseUrl}/v1/embeddings`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json', ...(endpoint.apiKey ? { Authorization: `Bearer ${endpoint.apiKey}` } : {}) },
		body: JSON.stringify({ model, input: inputs, encoding_format: 'float' }),
		signal: options.signal,
	});
	if (!res.ok) {
		throw new LocalModelError(`Embedding failed (${res.status}): ${(await res.text().catch(() => '')).slice(0, 200)}`, res.status);
	}
	const body = await res.json() as { data?: { index: number; embedding: number[] }[] };
	const data = [...(body.data ?? [])].sort((a, b) => a.index - b.index);
	if (data.length !== inputs.length) {
		throw new LocalModelError('The embedding server returned an unexpected answer.');
	}
	return data.map(d => normalizeVector(d.embedding));
}
