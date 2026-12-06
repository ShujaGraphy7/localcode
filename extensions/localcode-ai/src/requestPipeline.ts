/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createHash } from 'crypto';
import * as vscode from 'vscode';
import { compactMessages, isOverDailyLimit } from './models/bandwidth';
import { ChatMessage, ChatUsage, LocalModel } from './models/localModels';
import { redactSecrets, secretKinds, SecretFinding } from './models/secrets';
import { RequestKind, StatsStore } from './stats';

/** Thrown for an online model when today's data limit is used up. */
export class DataLimitError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'DataLimitError';
	}
}

/** How long an ask-mode answer is reused for the same conversation (agent steps). */
const DECISION_TTL_MS = 10 * 60 * 1000;

type SecretGuardMode = 'redact' | 'ask' | 'off';
type SecretDecision = 'redact' | 'send';

function config(): vscode.WorkspaceConfiguration {
	return vscode.workspace.getConfiguration('localcode');
}

function secretGuardMode(): SecretGuardMode {
	const mode = config().get<string>('secretGuard', 'redact');
	return mode === 'ask' || mode === 'off' ? mode : 'redact';
}

function messageChars(messages: readonly ChatMessage[]): number {
	return messages.reduce((n, m) => n + m.content.length + (m.toolCalls ?? []).reduce((c, call) => c + call.name.length + call.arguments.length, 0), 0);
}

function kindOf(model: LocalModel): RequestKind {
	return model.endpoint.online ? (model.endpoint.online.paid ? 'paid' : 'online') : model.endpoint.shared ? 'shared' : 'local';
}

/** Name of where `model` runs, as the user knows it. */
function destination(model: LocalModel): string {
	return model.endpoint.shared?.hostName ?? model.endpoint.label;
}

/** Same conversation: same first system message and first user message. */
function conversationKey(messages: readonly ChatMessage[]): string {
	const first = (role: ChatMessage['role']) => messages.find(m => m.role === role)?.content ?? '';
	return createHash('sha256').update(first('system')).update('\0').update(first('user')).digest('hex');
}

/**
 * Runs before and after every model request (one call per attempt, so Auto fallbacks are handled):
 * Secret guard for online and shared models, low-bandwidth trimming and the daily data limit for
 * online models, and usage counting for the savings meter.
 */
export class RequestPipeline {
	private readonly decisions = new Map<string, { readonly decision: SecretDecision; readonly expires: number }>();

	constructor(
		private readonly stats: StatsStore,
		private readonly log: vscode.LogOutputChannel,
	) { }

	/** True when today's online data limit is used up (Auto then skips online models). */
	overDataLimit(): boolean {
		return isOverDailyLimit(this.stats.today(), config().get<number>('lowBandwidth.dailyLimitMB', 0), new Date());
	}

	/**
	 * Returns the messages to send to `model`. May redact secrets (or ask first), trim context for
	 * low-bandwidth mode, and throws `DataLimitError` for online models over the daily limit.
	 * Throws `vscode.CancellationError` when the user cancels in Secret guard's ask mode.
	 */
	async prepare(model: LocalModel, messages: readonly ChatMessage[], token: vscode.CancellationToken): Promise<ChatMessage[]> {
		const online = !!model.endpoint.online;
		if (online && this.overDataLimit()) {
			const limit = config().get<number>('lowBandwidth.dailyLimitMB', 0);
			throw new DataLimitError(vscode.l10n.t("Today's data limit for online models ({0} MB) is used up. Local and shared models still work; the limit resets at midnight.", limit));
		}

		let out = [...messages];
		const mode = secretGuardMode();
		if ((online || model.endpoint.shared) && mode !== 'off') {
			out = await this.guard(model, out, mode, token);
		}

		if (online && config().get<boolean>('lowBandwidth.enabled', false)) {
			const before = messageChars(out);
			out = compactMessages(out);
			const after = messageChars(out);
			if (after < before) {
				this.log.info(`Low-bandwidth mode: trimmed the request to ${model.name} from ${before} to ${after} characters`);
			}
		}
		return out;
	}

	private async guard(model: LocalModel, messages: ChatMessage[], mode: SecretGuardMode, token: vscode.CancellationToken): Promise<ChatMessage[]> {
		const findings: SecretFinding[] = [];
		const redact = (text: string) => {
			const result = redactSecrets(text);
			findings.push(...result.findings);
			return result.text;
		};
		const redacted = messages.map(m => {
			const content = redact(m.content);
			const toolCalls = m.toolCalls?.map(c => {
				const args = redact(c.arguments);
				return args === c.arguments ? c : { ...c, arguments: args };
			});
			const callsChanged = toolCalls?.some((c, i) => c !== m.toolCalls?.[i]);
			return content === m.content && !callsChanged ? m : { ...m, content, ...(toolCalls ? { toolCalls } : {}) };
		});
		if (!findings.length) {
			return messages;
		}

		const kinds = secretKinds(findings);
		const label = destination(model);
		if (mode === 'ask' && await this.decide(messages, findings.length, kinds, label, token) === 'send') {
			this.log.warn(`Secret guard: sent ${findings.length} secret(s) (${kinds.join(', ')}) to ${label} unredacted, as chosen`);
			return messages;
		}
		vscode.window.setStatusBarMessage(findings.length === 1
			? vscode.l10n.t('Secret guard removed 1 secret before sending to {0}', label)
			: vscode.l10n.t('Secret guard removed {0} secrets before sending to {1}', findings.length, label), 5000);
		this.log.info(`Secret guard: redacted ${findings.length} secret(s) (${kinds.join(', ')}) before sending to ${label}`);
		return redacted;
	}

	private async decide(messages: readonly ChatMessage[], count: number, kinds: readonly string[], label: string, token: vscode.CancellationToken): Promise<SecretDecision> {
		const now = Date.now();
		for (const [key, entry] of this.decisions) {
			if (entry.expires <= now) {
				this.decisions.delete(key);
			}
		}
		const key = conversationKey(messages);
		const cached = this.decisions.get(key);
		if (cached) {
			return cached.decision;
		}
		const sendRedacted = vscode.l10n.t('Send Redacted');
		const sendAnyway = vscode.l10n.t('Send Anyway');
		const message = count === 1
			? vscode.l10n.t('This request contains 1 secret ({0}). Send it to {1}?', kinds.join(', '), label)
			: vscode.l10n.t('This request contains {0} secrets ({1}). Send it to {2}?', count, kinds.join(', '), label);
		const choice = await vscode.window.showWarningMessage(message, {
			modal: true,
			detail: vscode.l10n.t('Send Redacted replaces each secret with [REDACTED <kind>]. Change this in the Secret Guard setting.'),
		}, sendRedacted, sendAnyway);
		if (!choice || token.isCancellationRequested) {
			throw new vscode.CancellationError();
		}
		const decision: SecretDecision = choice === sendAnyway ? 'send' : 'redact';
		this.decisions.set(key, { decision, expires: now + DECISION_TTL_MS });
		return decision;
	}

	/** Records an answered request. `usage` comes from the provider; missing tokens are estimated from text lengths. */
	record(model: LocalModel, sent: readonly ChatMessage[], replyChars: number, usage: ChatUsage | undefined, offline: boolean, newTurn: boolean): void {
		const kind = kindOf(model);
		const record = {
			kind,
			newTurn,
			promptTokens: usage?.promptTokens ?? Math.ceil(messageChars(sent) / 3.5),
			completionTokens: usage?.completionTokens ?? Math.ceil(replyChars / 3.5),
			bytesSent: usage?.bytesSent ?? Buffer.byteLength(JSON.stringify(sent)),
			bytesReceived: usage?.bytesReceived ?? replyChars,
			offline,
		};
		this.stats.recordRequest(record);
		if (config().get<boolean>('lowBandwidth.enabled', false) && (kind === 'online' || kind === 'paid')) {
			const today = this.stats.today();
			const kb = (n: number) => (n / 1000).toFixed(1);
			this.log.info(`Low-bandwidth mode: ${model.name} used ${kb(record.bytesSent)} KB sent, ${kb(record.bytesReceived)} KB received; ${((today.bytesSent + today.bytesReceived) / 1_000_000).toFixed(2)} MB today`);
		}
	}

	/**
	 * Counts online traffic that `record` does not see: a request to an online model that failed or
	 * was cancelled after it was sent, and image downloads. Keeps the daily data limit honest.
	 */
	recordOnlineTraffic(bytesSent: number, bytesReceived: number): void {
		this.stats.recordTraffic(bytesSent, bytesReceived);
	}

	/** Redacts secrets from text that leaves the computer outside chat requests (image prompts) or goes to logs. */
	redact(text: string): string {
		return secretGuardMode() === 'off' ? text : redactSecrets(text).text;
	}
}
