/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { PowerMonitor } from './powerMonitor';
import { LocalModelService } from './modelService';

const PREFIX_CHARS = 4000;
const SUFFIX_CHARS = 1500;
/**
 * While the user types a word, the editor waits ~750ms for an inline completion before it opens the
 * suggest widget and cancels the request (`editor.quickSuggestions` "offWhenInlineCompletions").
 * Answer within this budget so ghost text can appear at all.
 */
const RESPONSE_BUDGET_MS = 600;

/**
 * Tab autocomplete: ghost-text completions from a local fill-in-the-middle model.
 * Debounced, cancellable, and cached so re-renders don't hit the model twice.
 */
export class LocalInlineCompletionProvider implements vscode.InlineCompletionItemProvider {

	private cache: { key: string; text: string } | undefined;
	private failures = 0;
	private lastWarmUp = 0;

	constructor(private readonly service: LocalModelService, private readonly power: PowerMonitor, private readonly log: vscode.LogOutputChannel) { }

	/** Loads the Tab model into memory (at most every 30s) so completions fit the editor's time budget. */
	warmUp(): void {
		const model = this.service.autocompleteModel();
		if (!model || Date.now() - this.lastWarmUp < 30_000) {
			return;
		}
		this.lastWarmUp = Date.now();
		this.log.trace(`autocomplete warming up ${model.name}`);
		void this.service.providerFor(model).warmUp(model, this.power.policy.keepAlive);
	}

	async provideInlineCompletionItems(document: vscode.TextDocument, position: vscode.Position, context: vscode.InlineCompletionContext, token: vscode.CancellationToken): Promise<vscode.InlineCompletionItem[] | undefined> {
		const cfg = vscode.workspace.getConfiguration('localcode.autocomplete');
		const requested = Date.now();
		this.log.trace(`autocomplete requested ${document.uri.scheme}:${position.line + 1}:${position.character + 1} trigger=${context.triggerKind}`);
		if (!cfg.get<boolean>('enabled', true)) {
			this.log.trace('autocomplete skipped: disabled');
			return undefined;
		}
		const policy = this.power.policy;
		if (policy.pauseTab) {
			this.log.trace('autocomplete skipped: paused to save power');
			return undefined;
		}
		const model = this.service.autocompleteModel();
		if (!model) {
			this.log.trace('autocomplete skipped: no model');
			return undefined;
		}

		// Smaller windows while saving power: less prompt to process per keystroke.
		const prefixChars = policy.lowPower ? PREFIX_CHARS / 2 : PREFIX_CHARS;
		const suffixChars = policy.lowPower ? SUFFIX_CHARS / 2 : SUFFIX_CHARS;
		const offset = document.offsetAt(position);
		const full = document.getText();
		const prefix = full.slice(Math.max(0, offset - prefixChars), offset);
		const suffix = full.slice(offset, offset + suffixChars);
		const lineSuffix = document.lineAt(position.line).text.slice(position.character);

		// Don't complete in the middle of a word or when the rest of the line has real code.
		if (/\w$/.test(prefix) && /^\w/.test(lineSuffix)) {
			this.log.trace('autocomplete skipped: inside a word');
			return undefined;
		}
		if (lineSuffix.trim() && !/^[\s)\]}>;,'"`]*$/.test(lineSuffix)) {
			this.log.trace('autocomplete skipped: code after the cursor');
			return undefined;
		}

		const key = `${model.id}|${document.uri}|${prefix.slice(-500)}|${suffix.slice(0, 200)}`;
		if (this.cache?.key === key) {
			return this.items(this.cache.text, position);
		}

		// Debounce: wait, and bail out if the user kept typing (VS Code cancels the token).
		if (context.triggerKind === vscode.InlineCompletionTriggerKind.Automatic) {
			const debounceMs = Math.max(cfg.get<number>('debounceMs', 100), policy.debounceMs ?? 0);
			await new Promise(r => setTimeout(r, debounceMs));
			if (token.isCancellationRequested) {
				this.log.trace('autocomplete skipped: cancelled during debounce');
				return undefined;
			}
		}

		const abort = new AbortController();
		const started = Date.now();
		const sub = token.onCancellationRequested(() => abort.abort());
		try {
			const text = await this.service.providerFor(model).complete({
				model,
				prefix,
				suffix,
				maxTokens: Math.min(cfg.get<number>('maxTokens', 64), policy.maxTokens ?? Infinity),
				keepAlive: policy.keepAlive,
				stop: stopSequences(document.languageId, prefix),
				signal: abort.signal,
				deadline: requested + RESPONSE_BUDGET_MS,
			});
			this.failures = 0;
			if (token.isCancellationRequested || !text.trim()) {
				this.log.trace(`autocomplete ${token.isCancellationRequested ? 'cancelled' : 'empty'} after ${Date.now() - started}ms`);
				return undefined;
			}
			this.log.trace(`autocomplete ${model.name} ${Date.now() - started}ms`);
			this.cache = { key, text };
			return this.items(text, position);
		} catch (e) {
			if (abort.signal.aborted) {
				this.log.trace(`autocomplete cancelled by the editor after ${Date.now() - started}ms`);
				this.warmUp(); // the model may have been unloaded; reload it without a cancellation signal
			} else if (++this.failures <= 3) {
				this.log.warn(`autocomplete with ${model.name} failed: ${e instanceof Error ? e.message : e}`);
			}
			return undefined;
		} finally {
			sub.dispose();
		}
	}

	private items(text: string, position: vscode.Position): vscode.InlineCompletionItem[] {
		return [new vscode.InlineCompletionItem(text, new vscode.Range(position, position))];
	}
}

/** Keep completions to the current block: stop at a blank line after content in most languages. */
/**
 * A blank line ends the completion. Small FIM models otherwise keep writing unrelated code up to
 * maxTokens, and the editor cancels completions that take longer than ~750ms to arrive.
 */
function stopSequences(_languageId: string, _prefix: string): string[] {
	return ['\n\n'];
}
