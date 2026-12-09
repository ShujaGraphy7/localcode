/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { promises as fs } from 'fs';
import { LocalModelService, pickLocalModel } from '../modelService';
import { LocalModel } from '../models/localModels';
import { IReviewCandidate, parseAiFindings, rankFilesForReview, reviewPrompt } from '../models/project/aiReview';
import { IProjectFinding, SkipReason } from '../models/project/projectReport';
import { PowerMonitor } from '../powerMonitor';

const PER_FILE_MS = 20_000;
const TOTAL_MS = 90_000;
const LOW_POWER_FILES = 2;

/** A file the AI review may look at. */
export interface IAiReviewCandidate extends IReviewCandidate {
	readonly uri: vscode.Uri;
	readonly language: string;
}

/** What the AI review found, or why it didn't run. */
export interface IAiReviewResult {
	readonly findings: IProjectFinding[];
	readonly skipped?: SkipReason;
	readonly message?: string;
	readonly reviewed: number;
	readonly total: number;
}

/**
 * Reviews the riskiest files with a model on this computer (never a shared or online model, so no
 * project code leaves the computer). Findings are capped at medium and marked unverified. Fewer files
 * while saving power; nothing at critical heat. 20 s per file, 90 s in total.
 */
export class AiReviewer {
	constructor(
		private readonly service: LocalModelService,
		private readonly power: PowerMonitor,
		private readonly log: vscode.LogOutputChannel,
	) { }

	/** Why a review can't run now, or undefined. */
	blocked(): SkipReason | undefined {
		const cfg = vscode.workspace.getConfiguration('localcode.projectCheck.aiReview');
		if (!cfg.get<boolean>('enabled', true)) {
			return 'disabled';
		}
		if (this.power.policy.pauseTab) {
			return 'lowPower';
		}
		return this.model() ? undefined : 'noModel';
	}

	private model(): LocalModel | undefined {
		const configured = vscode.workspace.getConfiguration('localcode.projectCheck.aiReview').get<string>('model', '').trim();
		const policy = this.power.policy;
		return pickLocalModel(this.service, configured, { minB: 3, maxB: policy.lowPower && policy.maxLocalB ? policy.maxLocalB : 40 });
	}

	async review(candidates: readonly IAiReviewCandidate[], token: vscode.CancellationToken, deadline: number, onProgress?: (done: number, total: number) => void): Promise<IAiReviewResult> {
		const skipped = this.blocked();
		const model = skipped ? undefined : this.model();
		if (skipped || !model) {
			return { findings: [], skipped: skipped ?? 'noModel', reviewed: 0, total: 0 };
		}
		const cfg = vscode.workspace.getConfiguration('localcode.projectCheck.aiReview');
		const policy = this.power.policy;
		const max = Math.max(0, Math.min(policy.lowPower ? LOW_POWER_FILES : Number.MAX_SAFE_INTEGER, cfg.get<number>('maxFiles', 5)));
		const files = rankFilesForReview(candidates, max);
		if (!files.length) {
			return { findings: [], skipped: 'nothingToCheck', reviewed: 0, total: 0 };
		}
		const end = Math.min(deadline, Date.now() + TOTAL_MS);
		const findings: IProjectFinding[] = [];
		let reviewed = 0;
		onProgress?.(0, files.length);
		for (const file of files) {
			const left = end - Date.now();
			if (token.isCancellationRequested || left < 2000) {
				break;
			}
			let text: string;
			try {
				text = await fs.readFile(file.uri.fsPath, 'utf8');
			} catch {
				continue;
			}
			const abort = new AbortController();
			const timer = setTimeout(() => abort.abort(), Math.min(PER_FILE_MS, left));
			const subscription = token.onCancellationRequested(() => abort.abort());
			const started = Date.now();
			try {
				let output = '';
				for await (const chunk of this.service.providerFor(model).chat({
					model,
					messages: [{ role: 'user', content: reviewPrompt(file.rel, text, file.language) }],
					temperature: 0.1,
					maxTokens: 900,
					contextLength: 8192,
					keepAlive: policy.keepAlive,
					signal: abort.signal,
				})) {
					if (chunk.type === 'text') {
						output += chunk.text;
					}
				}
				findings.push(...parseAiFindings(output, file.rel, text).map(f => ({ ...f, file: file.uri.toString() })));
				reviewed++;
				this.log.info(`Project Check: AI review of ${file.rel} with ${model.name} in ${Date.now() - started} ms`);
			} catch {
				this.log.info(`Project Check: AI review of ${file.rel} stopped (${abort.signal.aborted ? 'time limit' : 'error'})`);
			} finally {
				clearTimeout(timer);
				subscription.dispose();
			}
			onProgress?.(reviewed, files.length);
		}
		return {
			findings,
			reviewed,
			total: files.length,
			...(reviewed < files.length ? { message: `${model.name} reviewed ${reviewed} of ${files.length} files.` } : { message: `Reviewed by ${model.name} on this computer.` }),
		};
	}
}
