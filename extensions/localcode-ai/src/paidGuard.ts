/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { LocalModel } from './models/localModels';
import { ONLINE_PROVIDERS } from './models/online';
import { FreeAlternative, FreeSetupHints, PaidApprovals, PaidReason, paidDeclinedMessage, paidPromptDetail } from './models/paidConfirm';
import { OnlineModelService } from './onlineModels';

/** What a paid model confirmation is about. */
export interface PaidRequest {
	readonly model: LocalModel;
	/** `localcodeRequestId` of the chat request; without one, every call asks. */
	readonly requestId: string | undefined;
	readonly reason: PaidReason;
	/** Free models (local, shared or free online) that can do the request, best first. */
	readonly alternatives: readonly LocalModel[];
	/** True when there is no local or shared chat model at all. */
	readonly noLocalModel: boolean;
	readonly token: vscode.CancellationToken;
}

/** The user's answer: use the paid model, use a free one instead, or neither. */
export type PaidDecision =
	| { readonly kind: 'paid' }
	| { readonly kind: 'free'; readonly model: LocalModel }
	| { readonly kind: 'declined'; readonly message: string };

/** Thrown when the user declines a paid model; the message lists the free options. */
export class PaidModelDeclinedError extends Error { }

/** True when `model` is billed to the user's own API key. */
export function isPaidModel(model: LocalModel): boolean {
	return model.endpoint.online?.paid === true;
}

/**
 * Asks before a request is sent to a paid model (the user's own API key), at most once per chat
 * message, and suggests free models that can do the same task. `localcode.paidModels.confirm`
 * turns the question off.
 */
export class PaidModelGuard {
	private readonly approvals = new PaidApprovals();
	/** Open questions, so parallel calls of one request share one dialog. */
	private readonly pending = new Map<string, Promise<PaidDecision>>();

	constructor(private readonly online: OnlineModelService, private readonly log: vscode.LogOutputChannel) { }

	private get enabled(): boolean {
		return vscode.workspace.getConfiguration('localcode').get<boolean>('paidModels.confirm', true);
	}

	async confirm(request: PaidRequest): Promise<PaidDecision> {
		const { model, requestId } = request;
		if (!this.enabled || (requestId && this.approvals.isApproved(requestId, model.id))) {
			return { kind: 'paid' };
		}
		if (requestId && this.approvals.isDeclined(requestId)) {
			return { kind: 'declined', message: await this.declinedMessage(request) };
		}
		const key = `${requestId ?? ''}\n${model.id}`;
		let answer = requestId ? this.pending.get(key) : undefined;
		if (!answer) {
			answer = this.ask(request).finally(() => this.pending.delete(key));
			if (requestId) {
				this.pending.set(key, answer);
			}
		}
		return answer;
	}

	private async ask(request: PaidRequest): Promise<PaidDecision> {
		const { model, requestId } = request;
		const alternatives = this.describe(request.alternatives);
		const hints = await this.setupHints(request.noLocalModel);
		const provider = model.endpoint.label;
		const usePaid: vscode.MessageItem = { title: vscode.l10n.t('Use {0} (Paid)', model.name) };
		const free = request.alternatives[0];
		const useFree: vscode.MessageItem | undefined = free && { title: alternatives[0].waitMs > 0 ? vscode.l10n.t('Wait for {0} (Free)', free.name) : vscode.l10n.t('Use {0} (Free)', free.name) };
		const setUp: vscode.MessageItem = { title: vscode.l10n.t('Set Up Free Models') };
		// The free choice comes first, so it is the default button.
		const buttons = [...(useFree ? [useFree] : []), usePaid, ...(hints.freeOnlineOff || hints.providersWithoutKey.length || hints.noLocalModel ? [setUp] : [])];
		const choice = await vscode.window.showWarningMessage(
			vscode.l10n.t('Use {0} on your {1} API key? This request will be billed to your account.', model.name, provider),
			{ modal: true, detail: paidPromptDetail(request.reason, alternatives, hints) },
			...buttons);
		if (request.token.isCancellationRequested) {
			return { kind: 'declined', message: 'Cancelled.' };
		}
		if (choice === usePaid) {
			this.log.info(`Paid model approved for this request: ${model.name} (${provider})`);
			if (requestId) {
				this.approvals.approve(requestId, model.id);
			}
			return { kind: 'paid' };
		}
		if (choice === useFree && free) {
			return { kind: 'free', model: free };
		}
		if (requestId) {
			this.approvals.decline(requestId);
		}
		if (choice === setUp) {
			void vscode.commands.executeCommand(hints.noLocalModel && !hints.freeOnlineOff && !hints.providersWithoutKey.length ? 'localcode.installModel' : 'localcode.online.manageProviders');
		}
		this.log.info(`Paid model declined: ${model.name} (${provider})`);
		return { kind: 'declined', message: paidDeclinedMessage(model.name, provider, alternatives, hints) };
	}

	private async declinedMessage(request: PaidRequest): Promise<string> {
		return paidDeclinedMessage(request.model.name, request.model.endpoint.label, this.describe(request.alternatives), await this.setupHints(request.noLocalModel));
	}

	private describe(models: readonly LocalModel[]): FreeAlternative[] {
		return models.map(m => ({
			name: m.name,
			where: m.endpoint.shared ? `shared from ${m.endpoint.shared.hostName}` : m.endpoint.online ? m.endpoint.label : 'this computer',
			waitMs: m.endpoint.online ? this.online.waitTime(m) : 0,
		}));
	}

	private async setupHints(noLocalModel: boolean): Promise<FreeSetupHints> {
		const providersWithoutKey: string[] = [];
		if (this.online.enabled) {
			for (const spec of ONLINE_PROVIDERS) {
				if (!spec.paid && !spec.keyless && this.online.isProviderEnabled(spec.id) && !(await this.online.getKey(spec.id))) {
					providersWithoutKey.push(spec.label);
				}
			}
		}
		return { freeOnlineOff: !this.online.enabled, providersWithoutKey, noLocalModel };
	}
}
