/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { FetchLike, RateLimitedError, toRateLimitedError } from './localModels';

export interface GeneratedImage {
	readonly bytes: Uint8Array;
	/** File extension matching the returned format, e.g. `jpg`. */
	readonly extension: string;
}

export interface ImageOptions {
	/** Pollinations key: uses the keyed API (choice of models, no watermark, no 45 s wait). */
	readonly apiKey?: string;
	/** Image model for the keyed API, e.g. `black-forest-labs/flux.1-schnell`. */
	readonly model?: string;
}

/**
 * Free image generation through Pollinations. Without a key: the keyless API, one image every
 * 45 seconds per IP, with a small watermark. With a free key: the keyed API and its image models,
 * paid from the account's free credit balance. When the service is briefly at capacity it answers
 * 503 "retry after 10s", so short waits are retried here.
 */
export class FreeImageGenerator {
	static readonly MIN_INTERVAL_MS = 45_000;
	static readonly KEYED_MIN_INTERVAL_MS = 2_000;
	private lastRequestAt = 0;
	private interval = FreeImageGenerator.MIN_INTERVAL_MS;

	constructor(private readonly fetchFn: FetchLike, private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void> = defaultSleep) { }

	/** Milliseconds until the free limit allows another image. */
	waitTime(now = Date.now()): number {
		return Math.max(0, this.lastRequestAt + this.interval - now);
	}

	async generate(prompt: string, width: number, height: number, options: ImageOptions = {}, signal?: AbortSignal, onWait?: (ms: number) => void): Promise<GeneratedImage> {
		const size = (v: number) => Math.min(1024, Math.max(64, Math.round(v / 8) * 8));
		const query = `width=${size(width)}&height=${size(height)}&seed=${Math.floor(Math.random() * 1_000_000)}`;
		const encoded = encodeURIComponent(prompt.slice(0, 1000));
		const url = options.apiKey
			? `https://gen.pollinations.ai/image/${encoded}?model=${encodeURIComponent(options.model || 'black-forest-labs/flux.1-schnell')}&${query}`
			: `https://image.pollinations.ai/prompt/${encoded}?${query}`;
		const init: RequestInit = { signal, headers: options.apiKey ? { 'Authorization': `Bearer ${options.apiKey}` } : undefined };
		this.interval = options.apiKey ? FreeImageGenerator.KEYED_MIN_INTERVAL_MS : FreeImageGenerator.MIN_INTERVAL_MS;
		for (let attempt = 0; attempt < 4; attempt++) {
			const wait = this.waitTime();
			if (wait > 0) {
				onWait?.(wait);
				await this.sleep(wait, signal);
			}
			this.lastRequestAt = Date.now();
			const res = await this.fetchFn(url, init);
			const type = res.headers.get('content-type') ?? '';
			if (res.ok && type.startsWith('image/')) {
				return { bytes: new Uint8Array(await res.arrayBuffer()), extension: type.includes('png') ? 'png' : type.includes('webp') ? 'webp' : 'jpg' };
			}
			const body = await res.text().catch(() => '');
			const limited = toRateLimitedError(res.status, body, res.headers.get('retry-after'));
			if (!limited || limited.retryAfterMs > 60_000) {
				throw limited ?? new Error(`Image service error (${res.status}): ${body.slice(0, 200)}`);
			}
			// Respect the wait the service asked for (longer than our own pacing when it is busy).
			this.lastRequestAt = Date.now() + limited.retryAfterMs - this.interval;
		}
		throw new RateLimitedError('The free image service is busy. Try again in a minute.', 503, 60_000);
	}
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
	return new Promise(resolve => {
		const timer = setTimeout(resolve, ms);
		signal?.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
	});
}
