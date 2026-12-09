/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { estimateSavings, formatMoney, shareText } from '../models/savings';

const DAY = 24 * 60 * 60 * 1000;
const now = Date.UTC(2026, 11, 6, 12);

suite('LocalCode - savings meter', () => {

	test('API-equivalent cost, subscription months and shares of requests', () => {
		const estimate = estimateSavings({
			firstUse: now - 45 * DAY,
			requests: { local: 300, shared: 20, online: 80 },
			offlineRequests: 40,
			promptTokens: 4_000_000,
			completionTokens: 500_000,
		}, now);
		assert.deepStrictEqual(estimate, {
			days: 45,
			months: 2,
			requests: 400,
			paidRequests: 0,
			percent: { local: 75, shared: 5, online: 20, offline: 10 },
			promptTokens: 4_000_000,
			completionTokens: 500_000,
			apiCost: 19.5,
			subscriptionCost: 40,
			saved: 40,
		});
	});

	test('first day counts as one day and one month; heavy use is priced by tokens', () => {
		const estimate = estimateSavings({ firstUse: now - 1000, requests: { local: 1, shared: 0, online: 0 }, offlineRequests: 0, promptTokens: 10_000_000, completionTokens: 1_000_000 }, now);
		assert.deepStrictEqual([estimate.days, estimate.months, estimate.apiCost, estimate.saved], [1, 1, 45, 45]);
	});

	test('requests on your own API keys count as requests but not as savings', () => {
		const estimate = estimateSavings({
			firstUse: now - 45 * DAY,
			requests: { local: 60, shared: 0, online: 20, paid: 20 },
			offlineRequests: 0,
			promptTokens: 10_000_000,
			completionTokens: 1_000_000,
		}, now);
		const allPaid = estimateSavings({ firstUse: now - 45 * DAY, requests: { local: 0, shared: 0, online: 0, paid: 5 }, offlineRequests: 0, promptTokens: 1_000_000, completionTokens: 100_000 }, now);
		assert.deepStrictEqual(
			{ requests: estimate.requests, paid: estimate.paidRequests, tokens: [estimate.promptTokens, estimate.completionTokens], apiCost: estimate.apiCost, allPaid: [allPaid.apiCost, allPaid.subscriptionCost, allPaid.saved] },
			{ requests: 100, paid: 20, tokens: [8_000_000, 800_000], apiCost: 36, allPaid: [0, 0, 0] });
	});

	test('money formatting', () => {
		assert.deepStrictEqual([formatMoney(0.4237), formatMoney(7.5), formatMoney(12.4), formatMoney(1240.2)], ['$0.42', '$7.50', '$12', '$1,240']);
	});

	test('shareable text', () => {
		const estimate = estimateSavings({ firstUse: now - 45 * DAY, requests: { local: 1200, shared: 0, online: 300 }, offlineRequests: 0, promptTokens: 1000, completionTokens: 1000 }, now);
		assert.strictEqual(shareText(estimate), 'I\'ve used LocalCode for 45 days: 1,500 AI requests, 80% on my own computer, about $40 saved compared with paid AI coding tools. Free and open source: https://github.com/ShujaGraphy7/localcode');
	});
});
