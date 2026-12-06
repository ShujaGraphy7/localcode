/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { FetchLike, LocalEndpoint, LocalModel, ModelProvider, ProviderKind, endpointId, normalizeBaseUrl } from './localModels';
import { OllamaProvider } from './providers/ollama';
import { OpenAICompatibleProvider } from './providers/openaiCompatible';
import { AnthropicProvider } from './providers/anthropic';
import { autocompleteScore, parseParamBillions } from './fim';

export interface EndpointConfig {
	readonly kind: ProviderKind;
	readonly baseUrl: string;
	readonly label?: string;
	readonly apiKey?: string;
}

/** Well-known local runtimes probed automatically, with no configuration. */
export const DEFAULT_ENDPOINTS: readonly EndpointConfig[] = [
	{ kind: 'ollama', baseUrl: 'http://127.0.0.1:11434', label: 'Ollama' },
	{ kind: 'openai-compatible', baseUrl: 'http://127.0.0.1:1234', label: 'LM Studio' },
	{ kind: 'openai-compatible', baseUrl: 'http://127.0.0.1:8080', label: 'llama.cpp' },
	{ kind: 'openai-compatible', baseUrl: 'http://127.0.0.1:8000', label: 'vLLM' },
	{ kind: 'openai-compatible', baseUrl: 'http://127.0.0.1:1337', label: 'Jan' },
	{ kind: 'openai-compatible', baseUrl: 'http://127.0.0.1:5001', label: 'KoboldCpp' },
	{ kind: 'openai-compatible', baseUrl: 'http://127.0.0.1:4891', label: 'GPT4All' },
];

export interface DiscoveryResult {
	readonly models: LocalModel[];
	/** Endpoints that answered (even with zero models). */
	readonly reachable: LocalEndpoint[];
}

export class ModelRegistry {
	private readonly providers: Record<ProviderKind, ModelProvider>;

	constructor(fetchFn: FetchLike) {
		this.providers = {
			'ollama': new OllamaProvider(fetchFn),
			'openai-compatible': new OpenAICompatibleProvider(fetchFn),
			'anthropic': new AnthropicProvider(),
		};
	}

	providerFor(model: LocalModel): ModelProvider {
		return this.providers[model.endpoint.kind];
	}

	/** Resolves user + default endpoint configs into unique endpoints (user config wins on duplicates). */
	static resolveEndpoints(userConfigs: readonly EndpointConfig[], includeDefaults: boolean): LocalEndpoint[] {
		const out = new Map<string, LocalEndpoint>();
		const add = (c: EndpointConfig) => {
			const baseUrl = normalizeBaseUrl(c.baseUrl);
			if (!/^https?:\/\//.test(baseUrl)) {
				return;
			}
			const id = endpointId(c.kind, baseUrl);
			out.set(id, { id, kind: c.kind, baseUrl, label: c.label ?? labelFromUrl(baseUrl), apiKey: c.apiKey });
		};
		if (includeDefaults) {
			DEFAULT_ENDPOINTS.forEach(add);
		}
		userConfigs.forEach(add);
		return [...out.values()];
	}

	/** Probes all endpoints in parallel. Unreachable ones are silently skipped. */
	async discover(endpoints: readonly LocalEndpoint[], signal?: AbortSignal): Promise<DiscoveryResult> {
		const results = await Promise.all(endpoints.map(async e => ({ e, models: await this.providers[e.kind].listModels(e, signal) })));
		const models: LocalModel[] = [];
		const reachable: LocalEndpoint[] = [];
		for (const { e, models: list } of results) {
			if (list.length) {
				reachable.push(e);
				models.push(...list);
			}
		}
		return { models, reachable };
	}
}

/**
 * Models under half a billion parameters (e.g. 160M GPT-2 style models) cannot hold a useful
 * conversation, so they are left out of the chat model picker. Models of unknown size stay.
 */
export function isTooSmallForChat(model: LocalModel): boolean {
	const b = parseParamBillions(model.parameterSize, model.name);
	return b !== undefined && b < 0.5;
}

/** Size limit for the default model pickers (power saving). */
export interface PickOptions {
	/** Prefer models of at most this many billion parameters; larger ones are used only if nothing smaller fits. */
	readonly maxBillions?: number;
}

/**
 * Chat models within `maxBillions`, or all models when no usable one (3B or more) is small enough
 * or no limit is set: a 1B model answering chat would be worse than a slower answer.
 */
function withinSize(models: readonly LocalModel[], options: PickOptions | undefined): readonly LocalModel[] {
	const max = options?.maxBillions;
	if (max === undefined) {
		return models;
	}
	const small = models.filter(m => {
		const b = parseParamBillions(m.parameterSize, m.name) ?? Infinity;
		return b >= 3 && b <= max;
	});
	return small.length ? small : models;
}

/** Default chat/agent model: prefer larger instruct/coder models; avoid base FIM-only models. */
export function pickDefaultChatModel(allModels: readonly LocalModel[], options?: PickOptions): LocalModel | undefined {
	const models = withinSize(allModels, options);
	const score = (m: LocalModel) => {
		const n = m.name.toLowerCase();
		let s = 0;
		if (/coder|code/.test(n)) {
			s += 3;
		}
		if (/instruct|chat|qwen|llama3|gemma|mistral|gpt-oss|phi/.test(n)) {
			s += 2;
		}
		const b = parseParamBillions(m.parameterSize, m.name) ?? 0;
		if (b < 1) {
			s -= 5; // tiny models produce poor chat answers
		}
		s += Math.min(b, 32) / 4;
		return s;
	};
	return [...models].sort((a, b) => score(b) - score(a))[0];
}

export function pickDefaultAutocompleteModel(models: readonly LocalModel[], options?: PickOptions): LocalModel | undefined {
	const ranked = [...models]
		.map(m => ({ m, s: autocompleteScore(m.name, m.family, m.parameterSize) }))
		.filter(x => x.s > 0)
		.sort((a, b) => b.s - a.s);
	const max = options?.maxBillions;
	const small = max === undefined ? [] : ranked.filter(x => (parseParamBillions(x.m.parameterSize, x.m.name) ?? Infinity) <= max);
	return (small[0] ?? ranked[0])?.m;
}

function labelFromUrl(url: string): string {
	try {
		const u = new URL(url);
		return `${u.hostname}:${u.port || (u.protocol === 'https:' ? 443 : 80)}`;
	} catch {
		return url;
	}
}
