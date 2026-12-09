/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** How LocalCode should behave right now to spare battery, memory and heat. */
export interface PowerPolicy {
	/** True while saving power. */
	readonly lowPower: boolean;
	/** Why power is being saved, for the status bar, e.g. "on battery". */
	readonly reason?: string;
	/** Largest context window to request from local models. */
	readonly contextLength?: number;
	/** Largest local chat model (billions of parameters) Auto and the default should use. */
	readonly maxLocalB?: number;
	/** Largest Tab autocomplete model (billions of parameters). */
	readonly maxTabB?: number;
	/** How long Ollama keeps a model loaded after a request. */
	readonly keepAlive: string;
	/** Pause after typing before Tab asks for a suggestion. */
	readonly debounceMs?: number;
	/** Longest Tab suggestion in tokens. */
	readonly maxTokens?: number;
	/** Stop Tab suggestions entirely (critical heat). */
	readonly pauseTab: boolean;
}

/** Normal operation: no limits. */
export const NORMAL_POLICY: PowerPolicy = { lowPower: false, keepAlive: '30m', pauseTab: false };

/** The `localcode.powerSaving` setting. */
export type PowerSavingSetting = 'auto' | 'on' | 'off';

/** What the computer reports right now; missing values mean unknown. */
export interface PowerSignals {
	readonly onBattery?: boolean;
	readonly thermal?: 'unknown' | 'nominal' | 'fair' | 'serious' | 'critical';
	readonly memoryLow?: boolean;
	/** CPU speed limit in percent; below 100 means the system is throttling. */
	readonly speedLimit?: number;
}

/** A power policy plus the hysteresis state needed to decide the next one. */
export interface PowerDecision {
	readonly policy: PowerPolicy;
	/** While low power is held only by hysteresis: when conditions became normal (ms). */
	readonly normalSince?: number;
}

/** How long conditions must stay normal before leaving low power. */
export const POWER_HYSTERESIS_MS = 60_000;

/** Limits used while saving power. */
const LOW_POWER_LIMITS = { lowPower: true, contextLength: 8192, maxLocalB: 8, maxTabB: 1.5, keepAlive: '5m', debounceMs: 250, maxTokens: 32 } as const;

function lowPowerPolicy(reason: string, pauseTab: boolean): PowerPolicy {
	return { ...LOW_POWER_LIMITS, reason, pauseTab };
}

/** True when the thermal state or CPU speed limit says the computer is hot. */
function isHot(signals: PowerSignals): boolean {
	return signals.thermal === 'serious' || signals.thermal === 'critical' || (signals.speedLimit !== undefined && signals.speedLimit < 80);
}

/**
 * Decides how LocalCode should behave for the power setting and current signals.
 * In `auto`, low power is kept until conditions have been normal for {@link POWER_HYSTERESIS_MS}.
 */
export function decidePowerPolicy(setting: PowerSavingSetting, signals: PowerSignals, previous: PowerDecision | undefined, now: number): PowerDecision {
	const pauseTab = signals.thermal === 'critical';
	if (setting === 'off') {
		return { policy: NORMAL_POLICY };
	}
	if (setting === 'on') {
		return { policy: lowPowerPolicy('always on (setting)', pauseTab) };
	}
	const reasons: string[] = [];
	if (signals.onBattery) {
		reasons.push('on battery');
	}
	if (signals.memoryLow) {
		reasons.push('memory is low');
	}
	if (isHot(signals)) {
		reasons.push('the computer is hot');
	}
	if (reasons.length) {
		return { policy: lowPowerPolicy(reasons.join(', '), pauseTab) };
	}
	if (previous?.policy.lowPower) {
		const normalSince = previous.normalSince ?? now;
		if (now - normalSince < POWER_HYSTERESIS_MS) {
			return { policy: lowPowerPolicy(previous.policy.reason ?? 'saving power', false), normalSince };
		}
	}
	return { policy: NORMAL_POLICY };
}

/** True when two policies would make LocalCode behave differently. */
export function samePowerPolicy(a: PowerPolicy, b: PowerPolicy): boolean {
	return a.lowPower === b.lowPower && a.reason === b.reason && a.contextLength === b.contextLength && a.maxLocalB === b.maxLocalB
		&& a.maxTabB === b.maxTabB && a.keepAlive === b.keepAlive && a.debounceMs === b.debounceMs && a.maxTokens === b.maxTokens && a.pauseTab === b.pauseTab;
}
