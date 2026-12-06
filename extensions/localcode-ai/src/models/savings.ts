/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Estimated price of one million prompt (input) tokens on a typical paid coding model, in US dollars.
 * This is a reference estimate, not a quote from any provider.
 */
export const INPUT_PRICE_PER_MILLION = 3;

/**
 * Estimated price of one million generated (output) tokens on a typical paid coding model, in US dollars.
 * This is a reference estimate, not a quote from any provider.
 */
export const OUTPUT_PRICE_PER_MILLION = 15;

/** Estimated monthly price of a typical paid AI code editor plan, in US dollars. An estimate. */
export const SUBSCRIPTION_PER_MONTH = 20;

/** Where LocalCode's project lives; part of the shareable text. */
export const PROJECT_URL = 'https://github.com/ShujaGraphy7/localcode';

const DAY_MS = 24 * 60 * 60 * 1000;
/** A month for the subscription comparison: 30 days. */
const MONTH_MS = 30 * DAY_MS;

/** Usage totals the estimate is based on (the shape `StatsStore.totals()` returns). */
export interface SavingsInput {
	/** Epoch milliseconds of the first recorded request. */
	readonly firstUse: number;
	/** `paid` counts requests on the user's own API keys; totals stored before it existed lack it. */
	readonly requests: { readonly local: number; readonly shared: number; readonly online: number; readonly paid?: number };
	readonly offlineRequests: number;
	readonly promptTokens: number;
	readonly completionTokens: number;
}

/** Estimated savings. Percentages are whole numbers of all requests. */
export interface SavingsEstimate {
	/** Days since first use, at least 1. */
	readonly days: number;
	/** Months since first use, rounded up, at least 1. */
	readonly months: number;
	/** All AI requests, including those on the user's own API keys. */
	readonly requests: number;
	/** Requests on the user's own paid API keys; they save nothing. */
	readonly paidRequests: number;
	readonly percent: { readonly local: number; readonly shared: number; readonly online: number; readonly offline: number };
	/**
	 * Prompt tokens of free requests. The totals do not separate paid tokens, so this is an
	 * estimate: all tokens scaled by the share of requests that were free.
	 */
	readonly promptTokens: number;
	/** Completion tokens of free requests, estimated the same way as `promptTokens`. */
	readonly completionTokens: number;
	/** What the same tokens would cost on a paid API, in dollars. */
	readonly apiCost: number;
	/** What a paid AI editor plan would have cost over the same months, in dollars. */
	readonly subscriptionCost: number;
	/** The headline number: the larger of the two comparisons. */
	readonly saved: number;
}

function percent(part: number, whole: number): number {
	return whole > 0 ? Math.round(part / whole * 100) : 0;
}

/**
 * Estimates the money saved compared with paid AI tools. All numbers are estimates. Requests on
 * the user's own paid API keys save nothing: their tokens are left out of the API comparison (by
 * the share of requests that were paid, since the totals do not separate paid tokens), and with
 * no free request at all there is no plan saved either.
 */
export function estimateSavings(totals: SavingsInput, now: number): SavingsEstimate {
	const elapsed = Math.max(0, now - totals.firstUse);
	const paidRequests = totals.requests.paid ?? 0;
	const freeRequests = totals.requests.local + totals.requests.shared + totals.requests.online;
	const requests = freeRequests + paidRequests;
	const freeShare = requests > 0 ? freeRequests / requests : 1;
	const promptTokens = Math.round(totals.promptTokens * freeShare);
	const completionTokens = Math.round(totals.completionTokens * freeShare);
	const apiCost = promptTokens / 1_000_000 * INPUT_PRICE_PER_MILLION + completionTokens / 1_000_000 * OUTPUT_PRICE_PER_MILLION;
	const months = Math.max(1, Math.ceil(elapsed / MONTH_MS));
	const subscriptionCost = requests > 0 && !freeRequests ? 0 : months * SUBSCRIPTION_PER_MONTH;
	return {
		days: Math.max(1, Math.ceil(elapsed / DAY_MS)),
		months,
		requests,
		paidRequests,
		percent: {
			local: percent(totals.requests.local, requests),
			shared: percent(totals.requests.shared, requests),
			online: percent(totals.requests.online, requests),
			offline: percent(totals.offlineRequests, requests),
		},
		promptTokens,
		completionTokens,
		apiCost,
		subscriptionCost,
		saved: Math.max(apiCost, subscriptionCost),
	};
}

/** `$0.42`, `$7.50`, `$12`, `$1,240`: cents only below $10. */
export function formatMoney(dollars: number): string {
	const digits = dollars < 10 ? 2 : 0;
	return `$${dollars.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

/** Text the user can paste anywhere to tell others about LocalCode. */
export function shareText(estimate: SavingsEstimate): string {
	const days = estimate.days === 1 ? '1 day' : `${estimate.days.toLocaleString('en-US')} days`;
	const requests = estimate.requests === 1 ? '1 AI request' : `${estimate.requests.toLocaleString('en-US')} AI requests`;
	return `I've used LocalCode for ${days}: ${requests}, ${estimate.percent.local}% on my own computer, about ${formatMoney(estimate.saved)} saved compared with paid AI coding tools. Free and open source: ${PROJECT_URL}`;
}
