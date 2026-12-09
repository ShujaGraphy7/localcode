/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { FetchLike, LocalModelError } from './localModels';
import { readNdjson } from './streaming';

/** A free model LocalCode can install through Ollama. Sizes are the download sizes in the Ollama library. */
export interface CatalogModel {
	readonly name: string;
	/** `chat` models handle chat and agent mode (they call tools); `tab` models do Tab autocomplete. */
	readonly role: 'chat' | 'tab';
	readonly sizeGB: number;
	/** Relative quality within its role, used to pick the recommendation. */
	readonly quality: number;
	readonly note: string;
}

export const LOCAL_MODEL_CATALOG: readonly CatalogModel[] = [
	{ name: 'qwen3-coder:30b', role: 'chat', sizeGB: 18.56, quality: 92, note: 'Strong coding agent; fast for its size (mixture of experts).' },
	{ name: 'devstral:24b', role: 'chat', sizeGB: 14.33, quality: 86, note: 'Built for agentic coding across many files.' },
	{ name: 'qwen2.5-coder:32b', role: 'chat', sizeGB: 19.85, quality: 85, note: 'Very capable coder; needs a lot of memory.' },
	{ name: 'gpt-oss:20b', role: 'chat', sizeGB: 13.79, quality: 80, note: 'Good reasoning and tool use.' },
	{ name: 'qwen3:14b', role: 'chat', sizeGB: 9.28, quality: 76, note: 'Balanced reasoning and coding.' },
	{ name: 'qwen2.5-coder:14b', role: 'chat', sizeGB: 8.99, quality: 75, note: 'Reliable coder and agent for 16 GB+ machines.' },
	{ name: 'qwen3:8b', role: 'chat', sizeGB: 5.23, quality: 65, note: 'Good all-rounder for 16 GB machines.' },
	{ name: 'qwen2.5-coder:7b', role: 'chat', sizeGB: 4.68, quality: 62, note: 'Solid coder for 8-16 GB machines.' },
	{ name: 'qwen3:4b', role: 'chat', sizeGB: 2.5, quality: 50, note: 'Light and quick; fine for simple questions.' },
	{ name: 'qwen2.5-coder:3b', role: 'chat', sizeGB: 1.93, quality: 45, note: 'For 8 GB machines; simple edits.' },
	{ name: 'llama3.2:3b', role: 'chat', sizeGB: 2.02, quality: 40, note: 'Small general model for low-memory machines.' },
	{ name: 'qwen2.5-coder:1.5b', role: 'tab', sizeGB: 0.99, quality: 90, note: 'Best Tab autocomplete for most machines.' },
	{ name: 'qwen2.5-coder:3b', role: 'tab', sizeGB: 1.93, quality: 85, note: 'Better Tab suggestions, a little slower.' },
	{ name: 'starcoder2:3b', role: 'tab', sizeGB: 1.71, quality: 70, note: 'Alternative Tab model trained on many languages.' },
	{ name: 'codegemma:2b', role: 'tab', sizeGB: 1.55, quality: 60, note: 'Alternative Tab model.' },
	{ name: 'qwen2.5-coder:0.5b', role: 'tab', sizeGB: 0.4, quality: 50, note: 'Tiny and very fast, for low-memory machines.' },
];

export interface SystemInfo {
	readonly totalRamGB: number;
	readonly freeDiskGB?: number;
	/** Apple silicon shares memory with the GPU, so larger models run well. */
	readonly appleSilicon: boolean;
}

export type ModelFit = 'fits' | 'tight' | 'too-large' | 'no-disk';

/**
 * Whether a model runs well here. A model needs about 1.25x its download size in memory plus about
 * 1 GB for context; the OS and other apps keep the rest. On Apple silicon (memory shared with the
 * GPU) a model fits comfortably within about 70% of memory and tightly up to 80%; elsewhere 60% and
 * 70%, since large models then run on the CPU and other apps compete for memory.
 */
export function fitModel(model: Pick<CatalogModel, 'sizeGB'>, system: SystemInfo): ModelFit {
	if (system.freeDiskGB !== undefined && system.freeDiskGB < model.sizeGB + 2) {
		return 'no-disk';
	}
	const need = model.sizeGB * 1.25 + 1;
	const [comfortable, tight] = system.appleSilicon ? [0.7, 0.8] : [0.6, 0.7];
	return need <= system.totalRamGB * comfortable ? 'fits' : need <= system.totalRamGB * tight ? 'tight' : 'too-large';
}

export interface ModelSuggestion {
	readonly model: CatalogModel;
	readonly fit: ModelFit;
	readonly installed: boolean;
	readonly recommended: boolean;
}

/**
 * Catalog models for this machine: per role, the best model that fits comfortably is recommended.
 * Ordered by role (chat first), then usable before not usable, then quality.
 */
export function suggestModels(system: SystemInfo, installed: readonly string[], catalog: readonly CatalogModel[] = LOCAL_MODEL_CATALOG): ModelSuggestion[] {
	const isInstalled = (name: string) => installed.includes(name);
	const usable = (fit: ModelFit) => fit === 'fits' || fit === 'tight';
	const rows = catalog.map(model => ({ model, fit: fitModel(model, system), installed: isInstalled(model.name), recommended: false }));
	for (const role of ['chat', 'tab'] as const) {
		const best = rows.filter(r => r.model.role === role && r.fit === 'fits').sort((a, b) => b.model.quality - a.model.quality)[0];
		if (best) {
			best.recommended = true;
		}
	}
	return rows.sort((a, b) =>
		(a.model.role === b.model.role ? 0 : a.model.role === 'chat' ? -1 : 1)
		|| Number(usable(b.fit)) - Number(usable(a.fit))
		|| b.model.quality - a.model.quality);
}

// ---- Downloading through Ollama -----------------------------------------------------------

export interface PullProgress {
	readonly status: string;
	/** 0..1 across all layers, when known. */
	readonly fraction?: number;
	readonly completedBytes: number;
	readonly totalBytes: number;
}

interface PullEvent {
	readonly status?: string;
	readonly digest?: string;
	readonly total?: number;
	readonly completed?: number;
	readonly error?: string;
}

/**
 * Downloads a model with Ollama's streaming `/api/pull`, reporting combined progress over all
 * layers. Aborting the signal closes the connection, which makes Ollama stop the download
 * (already downloaded parts are kept, so a later pull resumes).
 */
export async function pullOllamaModel(baseUrl: string, name: string, fetchFn: FetchLike, signal: AbortSignal, onProgress: (progress: PullProgress) => void): Promise<void> {
	const res = await fetchFn(`${baseUrl}/api/pull`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ model: name, stream: true }),
		signal,
	});
	if (!res.ok || !res.body) {
		throw new LocalModelError(`Ollama could not download ${name} (${res.status}): ${(await res.text().catch(() => '')).slice(0, 300)}`, res.status);
	}
	const layers = new Map<string, { total: number; completed: number }>();
	for await (const event of readNdjson<PullEvent>(res.body, signal)) {
		if (event.error) {
			throw new LocalModelError(`Ollama could not download ${name}: ${event.error}`);
		}
		if (event.digest && event.total) {
			layers.set(event.digest, { total: event.total, completed: event.completed ?? 0 });
		}
		const totalBytes = [...layers.values()].reduce((n, l) => n + l.total, 0);
		const completedBytes = [...layers.values()].reduce((n, l) => n + l.completed, 0);
		onProgress({ status: event.status ?? '', fraction: totalBytes ? completedBytes / totalBytes : undefined, completedBytes, totalBytes });
		if (event.status === 'success') {
			return;
		}
	}
	if (!signal.aborted) {
		throw new LocalModelError(`The download of ${name} ended unexpectedly. Is Ollama still running?`);
	}
}

/**
 * Deletes an installed model with Ollama's `DELETE /api/delete`, freeing its disk space. Layers that
 * other installed models share stay on disk.
 */
export async function deleteOllamaModel(baseUrl: string, name: string, fetchFn: FetchLike, signal?: AbortSignal): Promise<void> {
	const res = await fetchFn(`${baseUrl}/api/delete`, {
		method: 'DELETE',
		headers: { 'Content-Type': 'application/json' },
		// `model` is the current field; older Ollama versions read `name`.
		body: JSON.stringify({ model: name, name }),
		signal,
	});
	if (!res.ok) {
		const text = (await res.text().catch(() => '')).slice(0, 300);
		throw new LocalModelError(res.status === 404 ? `${name} is not installed in Ollama.` : `Ollama could not delete ${name} (${res.status}): ${text}`, res.status);
	}
}
