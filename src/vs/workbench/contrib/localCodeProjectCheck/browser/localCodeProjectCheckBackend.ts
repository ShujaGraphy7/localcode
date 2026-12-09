/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { raceTimeout } from '../../../../base/common/async.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IGetReportArgs, IProjectFinding, IStartScanArgs, LocalCodeProjectCheckCommands, parseReportAnswer, ProjectReportAnswer } from '../common/localCodeProjectCheck.js';

/** Answer of {@link ILocalCodeProjectCheckBackend.getReport}: the extension's answer, or why there is none. */
export type ProjectReportResult = ProjectReportAnswer | { readonly kind: 'timeout' } | { readonly kind: 'unavailable' };

/** Result of running a suggested task. */
export interface IRunTaskResult {
	readonly ok: boolean;
	readonly message?: string;
}

export const ILocalCodeProjectCheckBackend = createDecorator<ILocalCodeProjectCheckBackend>('localCodeProjectCheckBackend');

/**
 * The LocalCode AI extension's `localcode.project.*` commands. Every call has a time limit and
 * failures become safe results, so Project Check's UI works (with "Scan unavailable") without it.
 */
export interface ILocalCodeProjectCheckBackend {
	readonly _serviceBrand: undefined;
	/** Starts a scan; `undefined` when the extension is missing or doesn't answer. */
	startScan(args: IStartScanArgs): Promise<{ readonly scanId: string } | undefined>;
	/** Long-polls the report: answers when its revision passes `afterRevision`, or after `waitMs`. */
	getReport(args: IGetReportArgs, timeoutMs: number): Promise<ProjectReportResult>;
	cancelScan(scanId: string): Promise<void>;
	/** Re-checks changed files; the findings that are new since the last report, or `undefined`. */
	recheck(paths: readonly string[]): Promise<readonly IProjectFinding[] | undefined>;
	setOsvConsent(allow: boolean, remember: boolean): Promise<boolean>;
	runTask(taskId: string, variant?: 'noScripts'): Promise<IRunTaskResult>;
	ignoreFinding(id: string, ignored: boolean): Promise<boolean>;
	/** The last report as Markdown, or `undefined`. */
	exportMarkdown(): Promise<string | undefined>;
}

const START_TIMEOUT = 15_000;
const SHORT_TIMEOUT = 5_000;
const RECHECK_TIMEOUT = 60_000;
const RUN_TASK_TIMEOUT = 15_000;
const EXPORT_TIMEOUT = 15_000;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null;
}

/** Marker for a call that ran out of time. */
const TIMED_OUT = Symbol('timedOut');

/** Calls the extension through {@link ICommandService}; modelled on the onboarding backend. */
export class LocalCodeProjectCheckBackend implements ILocalCodeProjectCheckBackend {

	declare readonly _serviceBrand: undefined;

	constructor(
		@ICommandService private readonly commandService: ICommandService,
		@ILogService private readonly logService: ILogService,
	) { }

	/** Runs a command. Resolves {@link TIMED_OUT} after `timeoutMs`; rejects when the command fails. */
	private async run<T>(id: LocalCodeProjectCheckCommands, timeoutMs: number, ...args: unknown[]): Promise<T | undefined | typeof TIMED_OUT> {
		let timedOut = false;
		try {
			const result = await raceTimeout(this.commandService.executeCommand<T>(id, ...args), timeoutMs, () => {
				timedOut = true;
				this.logService.warn(`[LocalCode project check] ${id} timed out after ${timeoutMs} ms`);
			});
			return timedOut ? TIMED_OUT : result;
		} catch (error) {
			this.logService.warn(`[LocalCode project check] ${id} failed: ${toErrorMessage(error)}`);
			throw error;
		}
	}

	async startScan(args: IStartScanArgs): Promise<{ readonly scanId: string } | undefined> {
		try {
			const result = await this.run<{ scanId: string }>(LocalCodeProjectCheckCommands.StartScan, START_TIMEOUT, args);
			return isRecord(result) && typeof result.scanId === 'string' && result.scanId ? { scanId: result.scanId } : undefined;
		} catch {
			return undefined;
		}
	}

	async getReport(args: IGetReportArgs, timeoutMs: number): Promise<ProjectReportResult> {
		try {
			const result = await this.run<unknown>(LocalCodeProjectCheckCommands.GetReport, timeoutMs, args);
			if (result === TIMED_OUT) {
				return { kind: 'timeout' };
			}
			const answer = parseReportAnswer(result);
			if (!answer) {
				this.logService.warn(`[LocalCode project check] ${LocalCodeProjectCheckCommands.GetReport} returned no usable answer`);
				return { kind: 'unavailable' };
			}
			return answer;
		} catch {
			return { kind: 'unavailable' };
		}
	}

	async cancelScan(scanId: string): Promise<void> {
		try {
			await this.run<void>(LocalCodeProjectCheckCommands.CancelScan, SHORT_TIMEOUT, { scanId });
		} catch {
			// logged by run()
		}
	}

	async recheck(paths: readonly string[]): Promise<readonly IProjectFinding[] | undefined> {
		try {
			const result = await this.run<{ newFindings: IProjectFinding[] }>(LocalCodeProjectCheckCommands.Recheck, RECHECK_TIMEOUT, { paths });
			return isRecord(result) && Array.isArray(result.newFindings) ? result.newFindings : undefined;
		} catch {
			return undefined;
		}
	}

	async setOsvConsent(allow: boolean, remember: boolean): Promise<boolean> {
		try {
			return (await this.run<void>(LocalCodeProjectCheckCommands.SetOsvConsent, SHORT_TIMEOUT, { allow, remember })) !== TIMED_OUT;
		} catch {
			return false;
		}
	}

	async runTask(taskId: string, variant?: 'noScripts'): Promise<IRunTaskResult> {
		try {
			const result = await this.run<IRunTaskResult>(LocalCodeProjectCheckCommands.RunTask, RUN_TASK_TIMEOUT, variant ? { taskId, variant } : { taskId });
			if (isRecord(result) && typeof result.ok === 'boolean') {
				return { ok: result.ok, message: typeof result.message === 'string' && result.message ? result.message : undefined };
			}
			return { ok: false };
		} catch (error) {
			return { ok: false, message: toErrorMessage(error) };
		}
	}

	async ignoreFinding(id: string, ignored: boolean): Promise<boolean> {
		try {
			return (await this.run<void>(LocalCodeProjectCheckCommands.IgnoreFinding, SHORT_TIMEOUT, { id, ignored })) !== TIMED_OUT;
		} catch {
			return false;
		}
	}

	async exportMarkdown(): Promise<string | undefined> {
		try {
			const result = await this.run<string>(LocalCodeProjectCheckCommands.ExportMarkdown, EXPORT_TIMEOUT);
			return typeof result === 'string' && result ? result : undefined;
		} catch {
			return undefined;
		}
	}
}
