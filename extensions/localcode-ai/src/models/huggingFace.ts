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
	/** Every size is split into several files, which Ollama can't download (yet). */
	readonly splitOnly: boolean;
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
	readonly siblings?: readonly { readonly rfilename?: string }[];
}

interface ApiTreeEntry {
	readonly type?: string;
	readonly path?: string;
	readonly size?: number;
	readonly lfs?: { readonly size?: number };
}

const REPO_ID = /^[\w.\-]+\/[\w.\-]+$/;
const SPLIT_PART = /-\d{5}-of-\d{5}\.gguf$/i;
/** GGUF files that aren't models: vision projectors, speculative-decoding heads, adapters, control vectors. */
const NOT_A_MODEL = /(^|[-_./])(mmproj|mtp|lora|adapter|draft)([-_.]|$)|refusal[-_]?direction|control[-_]?vector/i;

/**
 * What a repo file is to Ollama: a `single` model file it can download by size (top folder, one
 * file), a `split` part (`-00001-of-00003`, not downloadable), or nothing (`undefined`).
 */
export function classifyGguf(path: string): { kind: 'single' | 'split'; quant: string } | undefined {
	const name = path.split('/').pop() ?? '';
	if (!/\.gguf$/i.test(name) || NOT_A_MODEL.test(name)) {
		return undefined;
	}
	const quant = quantOf(name);
	if (!quant) {
		return undefined;
	}
	if (SPLIT_PART.test(name)) {
		return { kind: 'split', quant };
	}
	return path.includes('/') ? undefined : { kind: 'single', quant };
}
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
	const matches = [...base.matchAll(/(?<![A-Za-z0-9])(?<quant>[IT]?Q\d(?:_[A-Za-z0-9]+)*|BF16|F16|F32)(?![A-Za-z0-9])/gi)];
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
		splitOnly: isSplitOnly((model.siblings ?? []).map(f => f.rfilename ?? '')),
	};
}

/** Whether a repo's files hold only split models (and at least one). */
function isSplitOnly(files: readonly string[]): boolean {
	const kinds = files.map(classifyGguf);
	return kinds.some(k => k?.kind === 'split') && !kinds.some(k => k?.kind === 'single');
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
	// The file lists (siblings) show which repos have only split files.
	for (const field of ['downloads', 'likes', 'lastModified', 'gated', 'tags', 'siblings']) {
		params.append('expand[]', field);
	}
	const models = await getJson<ApiModel[]>(fetchFn, `${HUGGING_FACE_URL}/api/models?${params}`, signal);
	const repos = (Array.isArray(models) ? models : []).map(toRepo).filter((r): r is HuggingFaceRepo => !!r);
	// Installable repos first; each group keeps Hugging Face's order (most downloaded first).
	return [...repos.filter(r => !r.splitOnly), ...repos.filter(r => r.splitOnly)];
}

/**
 * The quantizations Ollama can download from a repo (`quants`, smallest first): single-file GGUF
 * models in the repo's top folder. `splitQuants` names the sizes only available split into several
 * files (`-00001-of-00003`), which Ollama can't download. Files that aren't models are left out.
 */
export async function listHuggingFaceQuants(repo: string, fetchFn: FetchLike, signal?: AbortSignal): Promise<{ quants: HuggingFaceQuant[]; splitQuants: string[] }> {
	if (!REPO_ID.test(repo)) {
		throw new LocalModelError('Use a Hugging Face model like user/repo.');
	}
	// Recursive, so split sizes kept in folders (`IQ3_S/model-IQ3_S-00001-of-00002.gguf`) are seen.
	const entries = await getJson<ApiTreeEntry[]>(fetchFn, `${HUGGING_FACE_URL}/api/models/${repo}/tree/main?recursive=true`, signal);
	const quants = new Map<string, HuggingFaceQuant>();
	const splitQuants = new Set<string>();
	for (const entry of Array.isArray(entries) ? entries : []) {
		const file = entry.path ?? '';
		const kind = entry.type === 'file' ? classifyGguf(file) : undefined;
		const bytes = entry.lfs?.size ?? entry.size ?? 0;
		if (kind?.kind === 'split') {
			splitQuants.add(kind.quant);
		} else if (kind?.kind === 'single' && bytes > 0 && !quants.has(kind.quant)) {
			quants.set(kind.quant, { quant: kind.quant, file, sizeGB: bytes / 1e9, ollamaName: ollamaName(repo, kind.quant) });
		}
	}
	return {
		quants: [...quants.values()].sort((a, b) => a.sizeGB - b.sizeGB),
		splitQuants: [...splitQuants].filter(q => !quants.has(q)).sort(),
	};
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

/** Why a repo can't be installed when it only has split files (English; the extension is the source). */
export function splitOnlyMessage(repo: string, splitQuants: readonly string[]): string {
	const sizes = splitQuants.length ? ` (${splitQuants.slice(0, 6).join(', ')}${splitQuants.length > 6 ? ', …' : ''})` : '';
	return `${repo} only has sizes split into several files${sizes}, which Ollama can't download yet. Search for an upload of this model in one file.`;
}

/** `85.6k`, `1.2M` */
export function formatCount(n: number): string {
	return n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n);
}
