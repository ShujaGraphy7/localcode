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
	/** Free online models. */
	readonly online: readonly LocalModel[];
	/** `localcode.auto.localModels`: model names; empty means all. */
	readonly localPool: readonly string[];
	/** `localcode.auto.onlineModels`: model names; empty means all. */
	readonly onlinePool: readonly string[];
	/** False when offline or over the data limit. */
	readonly onlineAvailable: boolean;
	/** The request offers tools: models that cannot call tools are left out before pools apply. */
	readonly needsTools?: boolean;
}

type PoolModel = Pick<LocalModel, 'name'> & { readonly endpoint: Pick<LocalModel['endpoint'], 'shared'> };

/**
 * How a model is named in a pool: its name for models on this computer and online, and
 * `name @ host` for a model another computer shares, so choosing the local copy of a model does
 * not also allow sending code to another computer's copy.
 */
export function poolKey(model: PoolModel): string {
	return model.endpoint.shared ? `${model.name} @ ${model.endpoint.shared.hostName}` : model.name;
}

/**
 * The models whose name is in `names`. An empty list means all models, and so does a list
 * that matches none of them (a stale pool must never leave Auto without candidates).
 */
export function filterPool<T extends PoolModel>(models: readonly T[], names: readonly string[]): T[] {
	if (!names.length) {
		return [...models];
	}
	const wanted = new Set(names);
	const chosen = models.filter(m => wanted.has(poolKey(m)));
	return chosen.length ? chosen : [...models];
}

/** True when a non-empty pool matches none of the models, so `filterPool` falls back to all. */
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
