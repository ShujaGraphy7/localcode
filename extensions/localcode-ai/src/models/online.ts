/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { LocalEndpoint, LocalModel, ProviderKind } from './localModels';
import { parseParamBillions } from './fim';

/**
 * Free online model providers. Keyless ones work with no account at all (rate-limited per IP);
 * the others have permanent free tiers that need a free API key, which the user adds once.
 * Only free models are listed, except for the paid providers (`paid: true`), which use the user's
 * own API key and bill their account. No VS Code dependency, so this is unit tested directly.
 */
export interface OnlineProviderSpec {
	readonly id: string;
	readonly label: string;
	readonly baseUrl: string;
	readonly chatPath?: string;
	readonly catalogUrl: string;
	/** Works without any account or key. */
	readonly keyless: boolean;
	/** Uses the user's own paid API key; requests are billed by the provider. Never used by Auto unless chosen. */
	readonly paid?: boolean;
	/** API spoken by the provider (default `openai-compatible`). */
	readonly kind?: ProviderKind;
	/** Where to get a free key. */
	readonly keyUrl?: string;
	/** An endpoint that answers 2xx for a valid key and 401/403 otherwise. */
	readonly keyCheckUrl?: string;
	/** One line shown in the provider manager. */
	readonly summary: string;
	/** Minimum time between two requests to the same model, from the provider's free limits. */
	readonly minIntervalMs: number;
	parseCatalog(body: unknown): OnlineCatalogEntry[];
	/** A different API used once a key is added (Pollinations: many more models, no watermark). */
	readonly withKey?: {
		readonly baseUrl: string;
		readonly catalogUrl: string;
		readonly minIntervalMs: number;
		parseCatalog(body: unknown): OnlineCatalogEntry[];
	};
}

/** What applies to a provider once the presence of a key is known. */
export interface EffectiveProvider {
	readonly kind: ProviderKind;
	readonly baseUrl: string;
	readonly chatPath?: string;
	readonly catalogUrl: string;
	readonly minIntervalMs: number;
	readonly keyless: boolean;
	readonly paid: boolean;
	parseCatalog(body: unknown): OnlineCatalogEntry[];
}

/** The endpoint, catalog and limits that apply with or without a key. */
export function effectiveProvider(spec: OnlineProviderSpec, hasKey: boolean): EffectiveProvider {
	const kind = spec.kind ?? 'openai-compatible';
	const paid = spec.paid === true;
	if (hasKey && spec.withKey) {
		return { ...spec.withKey, kind, chatPath: spec.chatPath, keyless: false, paid };
	}
	return { kind, baseUrl: spec.baseUrl, chatPath: spec.chatPath, catalogUrl: spec.catalogUrl, minIntervalMs: spec.minIntervalMs, keyless: spec.keyless && !hasKey, paid, parseCatalog: spec.parseCatalog };
}

/** Version of the Anthropic API sent with raw requests (key checks). */
export const ANTHROPIC_VERSION = '2023-06-01';

/** Headers that authenticate a catalog or key-check request with a provider's key. */
export function authHeaders(spec: OnlineProviderSpec, key: string): Record<string, string> {
	return spec.kind === 'anthropic'
		? { 'x-api-key': key, 'anthropic-version': ANTHROPIC_VERSION }
		: { 'Authorization': `Bearer ${key}` };
}

export interface OnlineCatalogEntry {
	readonly name: string;
	readonly contextLength?: number;
	/** Output token limit, when the provider's model list reports it (Anthropic). */
	readonly maxOutputTokens?: number;
	readonly toolCalling?: boolean;
	/** Size in billions when the catalog reveals it another way (e.g. an alias like `gpt-oss-20b`). */
	readonly sizeB?: number;
}

/** Largest "<n>b" found in a list of names, e.g. aliases `["openai", "gpt-oss-20b"]` gives 20. */
function sizeFromNames(names: readonly string[]): number | undefined {
	let largest: number | undefined;
	for (const name of names) {
		for (const m of name.matchAll(/(?<![a-z0-9.])(?<size>\d+(?:\.\d+)?)\s*b(?![a-z])/gi)) {
			largest = Math.max(largest ?? 0, Number(m.groups!.size));
		}
	}
	return largest;
}

interface OpenAIListBody {
	readonly data?: readonly Record<string, unknown>[];
}

const NOT_CHAT = /(embed|bge|guard|whisper|tts|speech|audio|stable-diffusion|sdxl|imagen|image|clef|solaria|summari[sz]e|translate|transcri|moderation|orpheus|playai|distil|aqa|live)/i;

function list(body: unknown): readonly Record<string, unknown>[] {
	return (body as OpenAIListBody | undefined)?.data ?? [];
}

function num(v: unknown): number | undefined {
	return typeof v === 'number' && v > 0 ? v : undefined;
}

/** OpenAI models that are not for chat completions: audio, images, search, embeddings, Responses-only models. */
const OPENAI_NOT_CHAT = /(audio|realtime|tts|transcribe|image|embed|moderation|search|instruct|deep-research|computer-use|codex|-pro(?:-|$))/i;
/** A dated snapshot suffix, e.g. `-2024-08-06` or `-0613`. */
const DATED_SNAPSHOT = /-(?:\d{4}-\d{2}-\d{2}|\d{4})$/;

/**
 * OpenAI's `GET /v1/models` lists every model; keep the chat models (`gpt-*`, `o1`, `o3`, ...,
 * `chatgpt-*`) and drop dated snapshots whose undated alias is also listed.
 */
function parseOpenAICatalog(body: unknown): OnlineCatalogEntry[] {
	const ids = list(body).map(m => m.id).filter((id): id is string => typeof id === 'string');
	const all = new Set(ids);
	return ids
		.filter(id => /^(?:gpt-|o\d|chatgpt-)/i.test(id) && !OPENAI_NOT_CHAT.test(id))
		.filter(id => {
			const alias = id.replace(DATED_SNAPSHOT, '');
			return alias === id || !all.has(alias);
		})
		.sort()
		.map(name => ({ name }));
}

export const ONLINE_PROVIDERS: readonly OnlineProviderSpec[] = [
	{
		id: 'pollinations',
		label: 'Pollinations',
		summary: 'Works without an account (one model, images with a watermark). A free key adds dozens of top models (GPT, DeepSeek, Kimi, GLM, Grok) and FLUX images, paid from a free credit balance.',
		baseUrl: 'https://text.pollinations.ai',
		catalogUrl: 'https://text.pollinations.ai/models',
		keyless: true,
		keyUrl: 'https://enter.pollinations.ai',
		keyCheckUrl: 'https://gen.pollinations.ai/account/profile',
		withKey: {
			baseUrl: 'https://gen.pollinations.ai',
			catalogUrl: 'https://gen.pollinations.ai/v1/models',
			minIntervalMs: 1_000,
			parseCatalog: body => list(body)
				.filter(m => {
					const id = m.id as string;
					const health = (m.health as Record<string, unknown> | undefined)?.status;
					return typeof id === 'string' && m.category === 'text' && m.community !== true && m.paid_only !== true
						&& health !== 'degraded' && !NOT_CHAT.test(id) && !/midijourney/i.test(id);
				})
				.map(m => ({
					name: m.id as string,
					contextLength: num(m.context_length),
					toolCalling: m.tools === undefined ? undefined : m.tools === true,
					sizeB: sizeFromNames(Array.isArray(m.aliases) ? m.aliases as string[] : []),
				})),
		},
		// Anonymous use allows one request at a time per IP.
		minIntervalMs: 3_000,
		parseCatalog: body => (Array.isArray(body) ? body as Record<string, unknown>[] : [])
			.filter(m => typeof m.name === 'string' && (m.tier === undefined || m.tier === 'anonymous'))
			.filter(m => !Array.isArray(m.output_modalities) || (m.output_modalities as string[]).includes('text'))
			.map(m => ({
				name: m.name as string,
				toolCalling: m.tools === undefined ? undefined : m.tools === true,
				sizeB: sizeFromNames(Array.isArray(m.aliases) ? m.aliases as string[] : []),
			})),
	},
	{
		id: 'ovhcloud',
		label: 'OVHcloud',
		summary: 'Off by default. Without an account OVHcloud now allows only one request per model per year.',
		baseUrl: 'https://oai.endpoints.kepler.ai.cloud.ovh.net',
		catalogUrl: 'https://oai.endpoints.kepler.ai.cloud.ovh.net/v1/models',
		keyless: true,
		// Anonymous tier: one request per model per year (`x-ratelimit-limit-year: 1`), so the
		// provider is in `localcode.online.disabledProviders` by default.
		minIntervalMs: 30_000,
		parseCatalog: body => list(body)
			.filter(m => typeof m.id === 'string' && !NOT_CHAT.test(m.id as string) && num(m.context_length) && num(m.max_completion_tokens))
			.map(m => ({ name: m.id as string, contextLength: num(m.context_length) })),
	},
	{
		id: 'openrouter',
		label: 'OpenRouter',
		baseUrl: 'https://openrouter.ai/api',
		catalogUrl: 'https://openrouter.ai/api/v1/models',
		keyless: false,
		keyUrl: 'https://openrouter.ai/settings/keys',
		keyCheckUrl: 'https://openrouter.ai/api/v1/key',
		summary: 'Free key: about 15 free models (Gemma, Nemotron, ERNIE and more), about 50 requests per day.',
		minIntervalMs: 3_000,
		parseCatalog: body => list(body)
			.filter(m => {
				const id = m.id as string;
				const pricing = m.pricing as Record<string, string> | undefined;
				const free = id.endsWith(':free') || (pricing?.prompt === '0' && pricing?.completion === '0');
				const out = ((m.architecture as Record<string, unknown> | undefined)?.output_modalities as string[] | undefined) ?? ['text'];
				return typeof id === 'string' && free && id !== 'openrouter/free' && out.length === 1 && out[0] === 'text';
			})
			.map(m => ({
				name: m.id as string,
				contextLength: num(m.context_length),
				toolCalling: Array.isArray(m.supported_parameters) ? (m.supported_parameters as string[]).includes('tools') : undefined,
			})),
	},
	{
		id: 'groq',
		label: 'Groq',
		baseUrl: 'https://api.groq.com/openai',
		catalogUrl: 'https://api.groq.com/openai/v1/models',
		keyless: false,
		keyUrl: 'https://console.groq.com/keys',
		keyCheckUrl: 'https://api.groq.com/openai/v1/models',
		summary: 'Free key: very fast open models (Llama, gpt-oss, Qwen) with per-minute and daily limits.',
		minIntervalMs: 2_000,
		parseCatalog: body => list(body)
			.filter(m => typeof m.id === 'string' && m.active !== false && !NOT_CHAT.test(m.id as string))
			.map(m => ({ name: m.id as string, contextLength: num(m.context_window) })),
	},
	{
		id: 'gemini',
		label: 'Google Gemini',
		baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
		chatPath: '/chat/completions',
		catalogUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/models',
		keyless: false,
		keyUrl: 'https://aistudio.google.com/apikey',
		keyCheckUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/models',
		summary: 'Free key: Gemini Flash and Pro models with per-minute and daily limits.',
		minIntervalMs: 6_000,
		parseCatalog: body => list(body)
			.map(m => String(m.id ?? '').replace(/^models\//, ''))
			.filter(id => /^gemini/i.test(id) && !NOT_CHAT.test(id))
			.map(name => ({ name })),
	},
	// Paid providers: the user's own API key, billed per use. Contacted only once a key is saved,
	// listed whether or not the free online models are on, and never used by Auto unless chosen.
	{
		id: 'anthropic',
		label: 'Anthropic (Claude)',
		kind: 'anthropic',
		paid: true,
		baseUrl: 'https://api.anthropic.com',
		// The models come from the Anthropic provider's `listModels`; this parser is a fallback.
		catalogUrl: 'https://api.anthropic.com/v1/models',
		keyless: false,
		keyUrl: 'https://console.anthropic.com/settings/keys',
		keyCheckUrl: 'https://api.anthropic.com/v1/models',
		summary: 'Your own API key, paid per use by Anthropic. Claude models in LocalCode\'s chat.',
		minIntervalMs: 0,
		parseCatalog: body => list(body)
			.map(m => m.id)
			.filter((id): id is string => typeof id === 'string' && /^claude/i.test(id))
			.map(name => ({ name, toolCalling: true })),
	},
	{
		id: 'openai',
		label: 'OpenAI',
		paid: true,
		baseUrl: 'https://api.openai.com',
		catalogUrl: 'https://api.openai.com/v1/models',
		keyless: false,
		keyUrl: 'https://platform.openai.com/api-keys',
		keyCheckUrl: 'https://api.openai.com/v1/models',
		summary: 'Your own API key, paid per use by OpenAI. GPT and o-series models in LocalCode\'s chat.',
		minIntervalMs: 0,
		parseCatalog: parseOpenAICatalog,
	},
];

/**
 * When a free limit lifts, for messages: "in 45 s", "in 12 min", "in 3 h", or for waits longer
 * than a day the date, "on 1 Jan".
 */
export function formatWait(ms: number, now = Date.now()): string {
	const seconds = Math.max(1, Math.ceil(ms / 1000));
	if (seconds < 90) {
		return `in ${seconds} s`;
	}
	if (seconds < 90 * 60) {
		return `in ${Math.round(seconds / 60)} min`;
	}
	if (seconds < 24 * 3600) {
		return `in ${Math.round(seconds / 3600)} h`;
	}
	return `on ${new Date(now + ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}`;
}

export function onlineEndpoint(spec: OnlineProviderSpec, apiKey: string | undefined): LocalEndpoint {
	const effective = effectiveProvider(spec, !!apiKey);
	return {
		id: `online@${spec.id}`,
		kind: effective.kind,
		label: spec.label,
		baseUrl: effective.baseUrl,
		chatPath: effective.chatPath,
		apiKey,
		online: { providerId: spec.id, minIntervalMs: effective.minIntervalMs, keyless: effective.keyless, ...(effective.paid ? { paid: true } : {}) },
	};
}

export function toOnlineModels(endpoint: LocalEndpoint, entries: readonly OnlineCatalogEntry[]): LocalModel[] {
	return entries.map(e => ({
		id: `${endpoint.id}/${e.name}`,
		name: e.name,
		endpoint,
		contextLength: e.contextLength,
		...(e.maxOutputTokens ? { maxOutputTokens: e.maxOutputTokens } : {}),
		toolCalling: e.toolCalling,
		parameterSize: e.sizeB ? `${e.sizeB}B` : undefined,
	}));
}

// ---- Routing ------------------------------------------------------------------------------

/** Rough size, in billions of parameters, used to rank models of very different origins. */
export function estimateBillions(model: LocalModel): number | undefined {
	const fromRuntime = parseParamBillions(model.parameterSize, '');
	if (fromRuntime !== undefined) {
		return fromRuntime;
	}
	// Names like "gpt-oss-120b", "Qwen3.5-397B-A17B", "gemma-4-26b-a4b-it": the largest "<n>b".
	const largest = sizeFromNames([model.name]);
	if (largest !== undefined) {
		return largest;
	}
	// Frontier models that do not publish a size: rough tiers so they rank sensibly.
	const n = model.name.toLowerCase();
	const small = /nano|lite|tiny/.test(n);
	const mid = /mini|flash|lightning|haiku|fast/.test(n);
	if (/gemini.*pro|gpt-[5-9]|claude|grok|kimi|glm-5|mistral-large|minimax-m3|nemotron-3-ultra|muse/.test(n) && !small && !mid) {
		return 300;
	}
	if (small) {
		return 20;
	}
	if (mid && /gemini|deepseek|gpt-|glm|grok|minimax|claude|nemotron|kimi/.test(n)) {
		return 100;
	}
	if (/gemini|deepseek/.test(n)) {
		return 150;
	}
	return undefined;
}

/** Smallest local model (billions of parameters) that is still useful for chat while saving power. */
const MIN_CHAT_B = 3;

export interface RouteTask {
	/** The request offers tools: the model must be able to call them. */
	readonly needsTools: boolean;
	/** Agent or edit work, which takes many model calls (it offers edit or terminal tools). */
	readonly manySteps: boolean;
	/**
	 * Power saving: local models larger than this (billions of parameters) rank below everything
	 * else but stay as a last fallback.
	 */
	readonly maxLocalB?: number;
	/** Power saving with online models on: prefer online and shared models to spare this computer. */
	readonly offloadCompute?: boolean;
}

/** Extra signals for ranking beyond the models themselves. */
export interface RouteSignals {
	/** Epoch milliseconds until which a model is cooling down after a rate limit or failure. */
	readonly cooldownUntil?: ReadonlyMap<string, number>;
	/** How busy each model's server is, 0 (idle) to 1 (full), for shared computers. */
	readonly load?: ReadonlyMap<string, number>;
}

/**
 * Orders the chat models from best to worst for a task. Larger models rank higher; models that
 * cannot call tools are dropped for tool tasks; models whose free limit allows only a request or
 * two per minute rank below local models for agent and edit work, which makes many calls.
 * Busy shared computers rank lower, so requests spread across them. Models still in a cooldown
 * go last.
 */
export function rankModelsForTask(models: readonly LocalModel[], task: RouteTask, signals: RouteSignals | ReadonlyMap<string, number> = {}, now = Date.now()): LocalModel[] {
	const { cooldownUntil = new Map<string, number>(), load = new Map<string, number>() } = signals instanceof Map ? { cooldownUntil: signals } : signals as RouteSignals;
	// Power saving only steers away from big local models when a usable smaller one (3B or more)
	// exists; a 1B model answering chat would be worse than a slow answer.
	const isLocal = (m: LocalModel) => !m.endpoint.online && !m.endpoint.shared;
	const capLocal = task.maxLocalB !== undefined && models.some(m => {
		const b = isLocal(m) ? estimateBillions(m) ?? 7 : 0;
		return b >= MIN_CHAT_B && b <= task.maxLocalB!;
	});
	const score = (m: LocalModel): number => {
		const online = m.endpoint.online;
		const b = estimateBillions(m) ?? (online ? 60 : 7);
		let s = Math.log2(1 + Math.min(b, 1000)) * 10;
		if (/coder|code/i.test(m.name)) {
			s += 4;
		}
		if (online) {
			// Keyless tiers are shared and less reliable; paid models (only here when chosen) are not penalised.
			s += online.keyless && !online.paid ? -6 : 4;
			if (task.manySteps && online.minIntervalMs >= 20_000) {
				s -= 100;
			}
		}
		const local = isLocal(m);
		if (local && capLocal && b > task.maxLocalB!) {
			s -= 200;
		}
		if (!local && task.offloadCompute) {
			s += 15;
		}
		s -= 8 * Math.min(1, Math.max(0, load.get(m.id) ?? 0));
		if ((cooldownUntil.get(m.id) ?? 0) > now) {
			s -= 1000;
		}
		return s;
	};
	return models
		.filter(m => !(task.needsTools && m.toolCalling === false))
		.map(m => ({ m, s: score(m) }))
		.sort((a, b) => b.s - a.s)
		.map(x => x.m);
}
