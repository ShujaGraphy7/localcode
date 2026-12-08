/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Embedding models for codebase search: which one to use and how to format text for it (no vscode import).

import { LocalEndpoint } from './localModels';
import { SystemInfo } from './modelCatalog';
import { isLoopbackUrl } from './sharing';

export interface EmbeddingSpec {
	/** Ollama name, e.g. `nomic-embed-text`. */
	readonly name: string;
	/** Matches this model under other names (LM Studio ids, tags). */
	readonly match: RegExp;
	readonly sizeMB: number;
	readonly dims: number;
	/** Longest input in tokens. */
	readonly ctxTokens: number;
	readonly queryPrefix: string;
	readonly docPrefix: string;
	/** Weights of vector and keyword results when ranking (weaker models lean on keywords). */
	readonly vecWeight: number;
	readonly bm25Weight: number;
	readonly note: string;
}

export const EMBEDDING_CATALOG: readonly EmbeddingSpec[] = [
	{ name: 'nomic-embed-text', match: /nomic-embed-text/i, sizeMB: 274, dims: 768, ctxTokens: 2048, queryPrefix: 'search_query: ', docPrefix: 'search_document: ', vecWeight: 1, bm25Weight: 1, note: 'Recommended: good code search, small download.' },
	{ name: 'qwen3-embedding:0.6b', match: /qwen3-embedding/i, sizeMB: 640, dims: 1024, ctxTokens: 8192, queryPrefix: 'Instruct: Given a code search query, retrieve relevant code snippets\nQuery: ', docPrefix: '', vecWeight: 1.2, bm25Weight: 0.8, note: 'Best quality, for computers with 16 GB or more.' },
	{ name: 'embeddinggemma', match: /embeddinggemma/i, sizeMB: 622, dims: 768, ctxTokens: 2048, queryPrefix: 'task: code retrieval | query: ', docPrefix: 'title: none | text: ', vecWeight: 1, bm25Weight: 1, note: 'Alternative from Google (Gemma license).' },
	{ name: 'all-minilm', match: /all-minilm|minilm/i, sizeMB: 46, dims: 384, ctxTokens: 256, queryPrefix: '', docPrefix: '', vecWeight: 0.7, bm25Weight: 1.3, note: 'Tiny: for slow connections or 8 GB computers; weaker on code.' },
];

/** The catalog entry for a model name; unknown models get no prefixes and equal weights. */
export function specFor(model: string): EmbeddingSpec {
	return EMBEDDING_CATALOG.find(s => s.match.test(model)) ?? { name: model, match: /$^/, sizeMB: 0, dims: 0, ctxTokens: 512, queryPrefix: '', docPrefix: '', vecWeight: 1, bm25Weight: 1, note: '' };
}

/** Text as the model expects it for a query or a document. */
export function formatForEmbedding(spec: EmbeddingSpec, kind: 'query' | 'doc', text: string): string {
	return (kind === 'query' ? spec.queryPrefix : spec.docPrefix) + text;
}

/** Longest chunk in characters for a model (about 3 characters per token, at most 2400). */
export function maxChunkChars(spec: EmbeddingSpec): number {
	return Math.min(2400, Math.floor(spec.ctxTokens * 3));
}

/** The model to suggest installing for this computer. */
export function recommendEmbeddingModel(system: SystemInfo, lowBandwidth: boolean): EmbeddingSpec {
	if (lowBandwidth || system.totalRamGB < 8) {
		return EMBEDDING_CATALOG.find(s => s.name === 'all-minilm')!;
	}
	return EMBEDDING_CATALOG[0];
}

/**
 * Whether code may be sent to an embedding endpoint: only a server on this computer, unless the
 * user allowed others (another computer on the network or an online service would receive the code).
 */
export function embeddingEndpointAllowed(endpoint: LocalEndpoint, allowRemote: boolean): boolean {
	if (allowRemote) {
		return true;
	}
	return !endpoint.online && !endpoint.shared && isLoopbackUrl(endpoint.baseUrl);
}

/** Scales a vector to length 1 (so a dot product is the cosine similarity). */
export function normalizeVector(values: ArrayLike<number>): Float32Array {
	const v = Float32Array.from(values);
	let sum = 0;
	for (let i = 0; i < v.length; i++) {
		sum += v[i] * v[i];
	}
	const norm = Math.sqrt(sum) || 1;
	for (let i = 0; i < v.length; i++) {
		v[i] /= norm;
	}
	return v;
}
