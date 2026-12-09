/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { formatWait } from './online';

/** A free model that could do the request instead of a paid one. */
export interface FreeAlternative {
	readonly name: string;
	/** Where it runs, e.g. `this computer`, `shared from Lab PC` or `Groq`. */
	readonly where: string;
	/** How long until it can answer (its free limit); 0 when it is ready now. */
	readonly waitMs: number;
}

/** Ways to get more free models, shown when a request would use a paid one. */
export interface FreeSetupHints {
	/** The free online models switch is off. */
	readonly freeOnlineOff: boolean;
	/** Free providers that need a free key the user has not added (e.g. Groq, Google Gemini). */
	readonly providersWithoutKey: readonly string[];
	/** No local or shared chat model is available. */
	readonly noLocalModel: boolean;
}

/** Why a paid model is about to be used. */
export type PaidReason = 'auto' | 'explicit';

const MAX_LISTED = 3;

/**
 * The detail text of the paid model confirmation: why the paid model is used, the free models that
 * could do the same request (with their wait), and how to get more free models.
 */
export function paidPromptDetail(reason: PaidReason, alternatives: readonly FreeAlternative[], hints: FreeSetupHints, now = Date.now()): string {
	const lines = [reason === 'auto'
		? 'No local or free online model could answer this request (none is running, they are busy or at their free limit, or they can\'t use the tools it needs).'
		: 'You chose a model on your own API key. Requests to it are billed to your account.'];
	if (alternatives.length) {
		lines.push('', 'Free models that can do the same task:');
		for (const a of alternatives.slice(0, MAX_LISTED)) {
			lines.push(`• ${a.name} (${a.where})${a.waitMs > 0 ? ` – free again ${formatWait(a.waitMs, now)}` : ' – ready now'}`);
		}
	} else {
		lines.push('', 'No free model can do this request right now.');
	}
	const setup: string[] = [];
	if (hints.noLocalModel) {
		setup.push('• Install a local model that runs on this computer for free ("LocalCode: Install Local Model").');
	}
	if (hints.freeOnlineOff) {
		setup.push('• Turn on free online models (Pollinations works without an account).');
	} else if (hints.providersWithoutKey.length) {
		setup.push(`• Add a free key for ${joinNames(hints.providersWithoutKey)} for more free models.`);
	}
	if (setup.length) {
		lines.push('', 'Get more free models:', ...setup);
	}
	return lines.join('\n');
}

/** The error text when the user declines a paid model: what was not used, and the free options. */
export function paidDeclinedMessage(modelName: string, provider: string, alternatives: readonly FreeAlternative[], hints: FreeSetupHints, now = Date.now()): string {
	const parts = [`LocalCode didn't use ${modelName} (${provider}, your paid API key).`];
	const ready = alternatives.find(a => a.waitMs <= 0);
	const next = alternatives[0];
	if (ready) {
		parts.push(`Choose ${ready.name} (${ready.where}) in the model picker to do this for free.`);
	} else if (next) {
		parts.push(`${next.name} (${next.where}) is free again ${formatWait(next.waitMs, now)}; try again then.`);
	}
	if (hints.noLocalModel) {
		parts.push('Install a free local model with "LocalCode: Install Local Model".');
	}
	if (hints.freeOnlineOff) {
		parts.push('Turn on free online models with "LocalCode: Enable Free Online Models".');
	} else if (hints.providersWithoutKey.length) {
		parts.push(`Add a free key for ${joinNames(hints.providersWithoutKey)} with "LocalCode: Manage Free AI Providers".`);
	}
	return parts.join(' ');
}

function joinNames(names: readonly string[]): string {
	return names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}`;
}

/**
 * Remembers the user's paid model answers per chat request, so one chat message (an agent run makes
 * many model calls) asks only once. Holds at most `limit` requests; the oldest are forgotten first.
 */
export class PaidApprovals {
	private readonly answers = new Map<string, { readonly approved: Set<string>; declined: boolean }>();

	constructor(private readonly limit = 100) { }

	/** True when `modelId` was approved for this request. */
	isApproved(requestId: string, modelId: string): boolean {
		return this.answers.get(requestId)?.approved.has(modelId) ?? false;
	}

	/** True when the user declined a paid model in this request. */
	isDeclined(requestId: string): boolean {
		return this.answers.get(requestId)?.declined ?? false;
	}

	approve(requestId: string, modelId: string): void {
		this.entry(requestId).approved.add(modelId);
	}

	decline(requestId: string): void {
		this.entry(requestId).declined = true;
	}

	private entry(requestId: string) {
		let entry = this.answers.get(requestId);
		if (!entry) {
			entry = { approved: new Set(), declined: false };
			this.answers.set(requestId, entry);
			while (this.answers.size > this.limit) {
				this.answers.delete(this.answers.keys().next().value!);
			}
		}
		return entry;
	}
}
