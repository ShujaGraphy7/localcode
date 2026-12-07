/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Installing models from Hugging Face. Ollama downloads GGUF files straight from a Hugging Face
 * repo when given `hf.co/<user>/<repo>:<quantization>`, so this module only searches the Hugging
 * Face API, lists a repo's quantizations with their sizes, and builds that name.
 */

import { FetchLike, LocalModelError } from './localModels';
import { ModelFit, SystemInfo, fitModel } from './modelCatalog';

export const HUGGING_FACE_URL = 'https://huggingface.co';

/** Search text of the "Uncensored / abliterated" shortcut. */
export const UNCENSORED_QUERY = 'abliterated';

/** Shown next to uncensored models (English; the extension is the source). */
export const UNCENSORED_NOTE = 'Uncensored and abliterated models have their refusal training removed, so they answer requests other models decline. You are responsible for how you use them.';

/** A Hugging Face repo with GGUF files. */
export interface HuggingFaceRepo {
	/** `user/repo` */
	readonly id: string;
	readonly downloads: number;
	readonly likes: number;
	/** ISO date of the last change. */
	readonly lastModified?: string;
	/** Tagged or named uncensored / abliterated. */
	readonly uncensored: boolean;
	/** The repo needs access approval; Ollama can't download it without extra setup. */
	readonly gated: boolean;
}

/** One quantization of a repo, downloadable with {@link ollamaName}. */
export interface HuggingFaceQuant {
	/** Upper case, e.g. `Q4_K_M`. */
	readonly quant: string;
	readonly file: string;
	readonly sizeGB: number;
	/** `hf.co/<user>/<repo>:<quant>` */
	readonly ollamaName: string;
}

export interface HuggingFaceQuantSuggestion extends HuggingFaceQuant {
	readonly fit: ModelFit;
	readonly recommended: boolean;
}

interface ApiModel {
	readonly id?: string;
	readonly downloads?: number;
	readonly likes?: number;
	readonly lastModified?: string;
	readonly gated?: boolean | string;
	readonly tags?: readonly string[];
}

interface ApiTreeEntry {
	readonly type?: string;
	readonly path?: string;
	readonly size?: number;
	readonly lfs?: { readonly size?: number };
}

const REPO_ID = /^[\w.\-]+\/[\w.\-]+$/;
const UNCENSORED = /abliterat|uncensor/i;

/**
 * Reads a repo (and optional quantization) from what a user pastes: a Hugging Face URL, an
 * `hf.co/user/repo:Q4_K_M` name, or `user/repo`. Returns `undefined` for anything else (such as
 * search words).
 */
export function parseHuggingFaceReference(text: string): { repo: string; quant?: string } | undefined {
	let value = text.trim();
	const url = /^(?:https?:\/\/)?(?:www\.)?(?:huggingface\.co|hf\.co)\/(?<rest>.+)$/i.exec(value);
	if (url?.groups) {
		value = url.groups.rest;
	} else if (/\s|^https?:/i.test(value)) {
		return undefined;
	}
	const match = /^(?<user>[\w.\-]+)\/(?<name>[\w.\-]+?)(?::(?<tag>[\w.\-]+))?(?:\/(?:tree|blob|resolve)\/[^/]+\/(?<file>[^?#]+))?(?:[?#].*)?\/?$/.exec(value);
	if (!match?.groups) {
		return undefined;
	}
	const { user, name, tag, file } = match.groups;
	const quant = tag ?? (file ? quantOf(file) : undefined);
	return { repo: `${user}/${name}`, ...(quant ? { quant: quant.toUpperCase() } : {}) };
}

/** The quantization in a GGUF file name (the last match), e.g. `Q4_K_M` in `Model-7B.Q4_K_M.gguf`. */
export function quantOf(file: string): string | undefined {
	const base = file.split('/').pop()!.replace(/\.gguf$/i, '');
	const matches = [...base.matchAll(/(?<![A-Za-z0-9])(?<quant>I?Q\d(?:_[A-Za-z0-9]+)*|BF16|F16|F32)(?![A-Za-z0-9])/gi)];
	return matches.length ? matches[matches.length - 1].groups!.quant.toUpperCase() : undefined;
}

/** The name Ollama downloads a Hugging Face GGUF repo by. */
export function ollamaName(repo: string, quant?: string): string {
	return quant ? `hf.co/${repo}:${quant}` : `hf.co/${repo}`;
}

function toRepo(model: ApiModel): HuggingFaceRepo | undefined {
	if (!model.id || !REPO_ID.test(model.id)) {
		return undefined;
	}
	return {
		id: model.id,
		downloads: model.downloads ?? 0,
		likes: model.likes ?? 0,
		...(model.lastModified ? { lastModified: model.lastModified } : {}),
		uncensored: UNCENSORED.test(model.id) || (model.tags ?? []).some(t => UNCENSORED.test(t)),
		gated: !!model.gated,
	};
}

async function getJson<T>(fetchFn: FetchLike, url: string, signal?: AbortSignal): Promise<T> {
	const res = await fetchFn(url, { headers: { Accept: 'application/json' }, signal });
	if (!res.ok) {
		throw new LocalModelError(res.status === 404 ? 'Hugging Face has no such model.' : `Hugging Face answered ${res.status}.`, res.status);
	}
	return await res.json() as T;
}

/**
 * Searches Hugging Face for repos with GGUF files (the format Ollama runs), most downloaded first.
 * A pasted URL or `user/repo` looks that repo up instead.
 */
export async function searchHuggingFace(query: string, fetchFn: FetchLike, signal?: AbortSignal, limit = 20): Promise<HuggingFaceRepo[]> {
	const reference = parseHuggingFaceReference(query);
	if (reference) {
		const repo = toRepo(await getJson<ApiModel>(fetchFn, `${HUGGING_FACE_URL}/api/models/${reference.repo}`, signal));
		return repo ? [repo] : [];
	}
	const params = new URLSearchParams({ search: query.trim(), filter: 'gguf', sort: 'downloads', direction: '-1', limit: String(limit) });
	const models = await getJson<ApiModel[]>(fetchFn, `${HUGGING_FACE_URL}/api/models?${params}`, signal);
	return (Array.isArray(models) ? models : []).map(toRepo).filter((r): r is HuggingFaceRepo => !!r);
}

/**
 * The quantizations Ollama can download from a repo: single-file GGUFs in the repo's top folder.
 * Split files (`-00001-of-00003`) and vision projectors (`mmproj`) are left out. Smallest first.
 */
export async function listHuggingFaceQuants(repo: string, fetchFn: FetchLike, signal?: AbortSignal): Promise<HuggingFaceQuant[]> {
	if (!REPO_ID.test(repo)) {
		throw new LocalModelError('Use a Hugging Face model like user/repo.');
	}
	const entries = await getJson<ApiTreeEntry[]>(fetchFn, `${HUGGING_FACE_URL}/api/models/${repo}/tree/main`, signal);
	const quants = new Map<string, HuggingFaceQuant>();
	for (const entry of Array.isArray(entries) ? entries : []) {
		const file = entry.path ?? '';
		if (entry.type !== 'file' || !/\.gguf$/i.test(file) || /mmproj/i.test(file) || /-\d{5}-of-\d{5}\.gguf$/i.test(file)) {
			continue;
		}
		const quant = quantOf(file);
		const bytes = entry.lfs?.size ?? entry.size ?? 0;
		if (quant && bytes > 0 && !quants.has(quant)) {
			quants.set(quant, { quant, file, sizeGB: bytes / 1e9, ollamaName: ollamaName(repo, quant) });
		}
	}
	return [...quants.values()].sort((a, b) => a.sizeGB - b.sizeGB);
}

/** Preferred quantizations, best balance of quality, speed and memory first. */
const QUANT_PREFERENCE = ['Q4_K_M', 'Q5_K_M', 'Q6_K', 'Q8_0', 'Q4_K_S', 'IQ4_XS', 'Q4_0', 'Q3_K_L', 'Q3_K_M', 'IQ3_M', 'Q2_K'];

/** Each quantization's fit on this computer; the preferred one that fits comfortably is recommended. */
export function suggestQuants(quants: readonly HuggingFaceQuant[], system: SystemInfo): HuggingFaceQuantSuggestion[] {
	const rows = quants.map(q => ({ ...q, fit: fitModel(q, system), recommended: false }));
	const rank = (quant: string) => {
		const i = QUANT_PREFERENCE.indexOf(quant);
		return i < 0 ? QUANT_PREFERENCE.length : i;
	};
	const best = rows.filter(r => r.fit === 'fits').sort((a, b) => rank(a.quant) - rank(b.quant))[0];
	if (best) {
		best.recommended = true;
	}
	return rows;
}

/** `85.6k`, `1.2M` */
export function formatCount(n: number): string {
	return n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n);
}
