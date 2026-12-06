/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { LocalModel } from './localModels';

/** The three Auto entries: hybrid (local and online), local (with shared) and online only. */
export type AutoMode = 'hybrid' | 'local' | 'online';

/** What Auto can choose from, before pools are applied. */
export interface AutoCandidateInput {
	/** Chat-capable models on this machine. */
	readonly local: readonly LocalModel[];
	/** Models other computers on the local network share; they count as local. */
	readonly shared: readonly LocalModel[];
	/** Online models: free ones, and paid ones on the user's own key (used only when in the pool). */
	readonly online: readonly LocalModel[];
	/** `localcode.auto.localModels`: model names; empty means all. */
	readonly localPool: readonly string[];
	/** `localcode.auto.onlineModels`: pool keys (see {@link poolKey}); empty means all free models. */
	readonly onlinePool: readonly string[];
	/** False when offline or over the data limit. */
	readonly onlineAvailable: boolean;
	/** The request offers tools: models that cannot call tools are left out before pools apply. */
	readonly needsTools?: boolean;
}

type PoolModel = Pick<LocalModel, 'name'> & { readonly endpoint: Pick<LocalModel['endpoint'], 'shared' | 'online'> };

/** True for online models on the user's own paid API key. */
function isPaid(model: PoolModel): boolean {
	return model.endpoint.online?.paid === true;
}

/**
 * How a model is named in a pool: its name for models on this computer and free online ones,
 * `name @ host` for a model another computer shares, so choosing the local copy of a model does
 * not also allow sending code to another computer's copy, and `providerId:name` for a paid model
 * (e.g. `openai:gpt-5-mini`), so a bare name (such as one saved before paid models existed, or a
 * free model of the same name) never selects a model billed to the user's key.
 */
export function poolKey(model: PoolModel): string {
	if (model.endpoint.shared) {
		return `${model.name} @ ${model.endpoint.shared.hostName}`;
	}
	const online = model.endpoint.online;
	if (online?.paid) {
		return `${online.providerId}:${model.name}`;
	}
	return model.name;
}

/**
 * The models whose pool key is in `names`. An empty list means all free models, and so does a list
 * that matches none of them (a stale pool must never leave Auto without candidates). Paid models
 * (the user's own API key) are only ever included when named explicitly.
 */
export function filterPool<T extends PoolModel>(models: readonly T[], names: readonly string[]): T[] {
	const free = models.filter(m => !isPaid(m));
	if (!names.length) {
		return free;
	}
	const wanted = new Set(names);
	const chosen = models.filter(m => wanted.has(poolKey(m)));
	return chosen.length ? chosen : free;
}

/** True when a non-empty pool matches none of the models, so `filterPool` falls back to all free ones. */
export function isStalePool(models: readonly PoolModel[], names: readonly string[]): boolean {
	return names.length > 0 && models.length > 0 && !models.some(m => names.includes(poolKey(m)));
}

/** The unranked candidates for one Auto mode. Online comes first, then shared, then local. */
export function candidatesFor(mode: AutoMode, input: AutoCandidateInput): LocalModel[] {
	// Capability first, then the pool: a pool of models that can't call tools must not leave a
	// tool request (agent, edit) without candidates.
	const capable = (models: readonly LocalModel[]) => input.needsTools ? models.filter(m => m.toolCalling !== false) : models;
	const locals = filterPool(capable([...input.shared, ...input.local]), input.localPool);
	const online = input.onlineAvailable ? filterPool(capable(input.online), input.onlinePool) : [];
	switch (mode) {
		case 'local':
			return locals;
		case 'online':
			return online;
		default:
			return [...online, ...locals];
	}
}
