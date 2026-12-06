/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { execFile } from 'child_process';
import * as os from 'os';
import { NORMAL_POLICY, PowerDecision, PowerPolicy, PowerSavingSetting, PowerSignals, decidePowerPolicy, samePowerPolicy } from './models/powerPolicy';

const REEVALUATE_MS = 15_000;
const MEMORY_POLL_MS = 30_000;
const BATTERY_POLL_MS = 60_000;
const LOW_FREE_MEMORY_BYTES = 1.5 * 1024 * 1024 * 1024;

type PowerApi = typeof vscode.env.power;

/**
 * Watches battery, heat and memory (with `localcode.powerSaving`) and publishes the power policy
 * the rest of LocalCode follows.
 */
export class PowerMonitor implements vscode.Disposable {
	private readonly emitter = new vscode.EventEmitter<PowerPolicy>();
	readonly onDidChange = this.emitter.event;

	private readonly disposables: vscode.Disposable[] = [this.emitter];
	private signals: { -readonly [K in keyof PowerSignals]: PowerSignals[K] } = {};
	private decision: PowerDecision = { policy: NORMAL_POLICY };
	private setting: PowerSavingSetting = readSetting();
	private disposed = false;

	constructor(private readonly log: vscode.LogOutputChannel) {
		this.disposables.push(vscode.workspace.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration('localcode.powerSaving')) {
				this.setting = readSetting();
				this.evaluate(true);
			}
		}));
		this.watchPowerApi();
		this.watchMemory();
		this.addInterval(() => this.evaluate(), REEVALUATE_MS);
		this.evaluate();
	}

	get policy(): PowerPolicy {
		return this.decision.policy;
	}

	private watchPowerApi(): void {
		const power = powerApi();
		if (!power) {
			this.log.info('Power state API is not available; battery and heat are unknown.');
			return;
		}
		const subscribe = <T>(event: () => vscode.Event<T>, apply: (value: T) => void) => {
			try {
				this.disposables.push(event()(value => {
					apply(value);
					this.evaluate();
				}));
			} catch {
				// event not available in this host
			}
		};
		subscribe(() => power.onDidChangeOnBatteryPower, value => { this.signals.onBattery = value; });
		subscribe(() => power.onDidChangeThermalState, value => { this.signals.thermal = value; });
		subscribe(() => power.onDidChangeSpeedLimit, value => { this.signals.speedLimit = value; });

		const readBattery = async () => {
			const value = await safeCall(() => power.isOnBatteryPower());
			if (value !== undefined && value !== this.signals.onBattery) {
				this.signals.onBattery = value;
				this.evaluate();
			}
		};
		void readBattery();
		void (async () => {
			const thermal = await safeCall(() => power.getCurrentThermalState());
			if (thermal !== undefined && this.signals.thermal === undefined) {
				this.signals.thermal = thermal;
				this.evaluate();
			}
		})();
		if (process.platform === 'linux') {
			// Linux has no battery change event.
			this.addInterval(() => void readBattery(), BATTERY_POLL_MS);
		}
	}

	private watchMemory(): void {
		const check = async () => {
			const low = await isMemoryLow();
			if (low !== this.signals.memoryLow) {
				this.signals.memoryLow = low;
				this.evaluate();
			}
		};
		void check();
		this.addInterval(() => void check(), MEMORY_POLL_MS);
	}

	private addInterval(fn: () => void, ms: number): void {
		const handle = setInterval(fn, ms);
		this.disposables.push({ dispose: () => clearInterval(handle) });
	}

	/** Re-decides the policy; fires `onDidChange` only when it changes. */
	private evaluate(settingChanged = false): void {
		if (this.disposed) {
			return;
		}
		const before = this.decision.policy;
		// A setting change applies at once, without the hysteresis delay.
		this.decision = decidePowerPolicy(this.setting, this.signals, settingChanged ? undefined : this.decision, Date.now());
		const after = this.decision.policy;
		if (samePowerPolicy(before, after)) {
			return;
		}
		if (after.lowPower) {
			this.log.info(`Power saving on: ${after.reason}${after.pauseTab ? ' (Tab paused)' : ''}`);
		} else {
			this.log.info('Power saving off');
		}
		this.emitter.fire(after);
	}

	dispose(): void {
		this.disposed = true;
		for (const d of this.disposables.splice(0)) {
			d.dispose();
		}
	}
}

function readSetting(): PowerSavingSetting {
	const value = vscode.workspace.getConfiguration('localcode').get<string>('powerSaving', 'auto');
	return value === 'on' || value === 'off' ? value : 'auto';
}

/** The proposed `vscode.env.power` API, or undefined when this host does not provide it. */
function powerApi(): PowerApi | undefined {
	try {
		return vscode.env.power ?? undefined;
	} catch {
		return undefined;
	}
}

async function safeCall<T>(fn: () => Thenable<T>): Promise<T | undefined> {
	try {
		return await fn();
	} catch {
		return undefined;
	}
}

/** macOS: kernel memory pressure level (2 = warning, 4 = critical). Elsewhere: little free memory. */
async function isMemoryLow(): Promise<boolean | undefined> {
	if (process.platform !== 'darwin') {
		// os.freemem() counts the macOS file cache as used, so it is only used on other platforms.
		return os.freemem() < LOW_FREE_MEMORY_BYTES;
	}
	return new Promise(resolve => {
		execFile('sysctl', ['-n', 'kern.memorystatus_vm_pressure_level'], { timeout: 2000 }, (error, stdout) => {
			const level = error ? NaN : parseInt(String(stdout).trim(), 10);
			resolve(Number.isNaN(level) ? undefined : level >= 2);
		});
	});
}
