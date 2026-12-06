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
	readonly requests: { readonly local: number; readonly shared: number; readonly online: number };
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
	readonly requests: number;
	readonly percent: { readonly local: number; readonly shared: number; readonly online: number; readonly offline: number };
	readonly promptTokens: number;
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

/** Estimates the money saved compared with paid AI tools. All numbers are estimates. */
export function estimateSavings(totals: SavingsInput, now: number): SavingsEstimate {
	const elapsed = Math.max(0, now - totals.firstUse);
	const requests = totals.requests.local + totals.requests.shared + totals.requests.online;
	const apiCost = totals.promptTokens / 1_000_000 * INPUT_PRICE_PER_MILLION + totals.completionTokens / 1_000_000 * OUTPUT_PRICE_PER_MILLION;
	const months = Math.max(1, Math.ceil(elapsed / MONTH_MS));
	const subscriptionCost = months * SUBSCRIPTION_PER_MONTH;
	return {
		days: Math.max(1, Math.ceil(elapsed / DAY_MS)),
		months,
		requests,
		percent: {
			local: percent(totals.requests.local, requests),
			shared: percent(totals.requests.shared, requests),
			online: percent(totals.requests.online, requests),
			offline: percent(totals.offlineRequests, requests),
		},
		promptTokens: totals.promptTokens,
		completionTokens: totals.completionTokens,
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
