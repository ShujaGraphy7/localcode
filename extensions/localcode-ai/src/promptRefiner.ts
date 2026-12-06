/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { LocalModel } from './models/localModels';
import { parseParamBillions } from './models/fim';
import { LocalModelService } from './modelService';
import { redactSecrets } from './models/secrets';

const REFINER_SYSTEM = [
	'You rewrite a developer\'s request to a coding assistant so it is clear, specific and complete.',
	'Rules: keep exactly the same intent and scope; do not add new requirements, features or assumptions; never mention functions, libraries, behavior or edge cases the request does not mention; do not answer, solve or ask about the request; keep file, function and variable names exactly as written.',
	'Usually this means fixing grammar, naming the file the developer has open when the request refers to it, and splitting a compound request into explicit steps.',
	'If the request is already clear, return it unchanged.',
	'Keep the user\'s language; never translate the request.',
	'Reply with only the rewritten request, no preamble, no quotes, no code.',
].join('\n');

/**
 * Rewrites the user's request into a clearer prompt before the coding model sees it, using a fast
 * local model (never an online one), within a small time budget. Returns the original prompt
 * whenever refinement is off, not useful, too slow, or produces something suspicious.
 */
export class PromptRefiner {
	constructor(private readonly service: LocalModelService, private readonly log: vscode.LogOutputChannel) { }

	/** Whether refine() would do anything: enabled, a suitable local model, and a short request that is not trivial. */
	wouldRefine(prompt: string): boolean {
		const cfg = vscode.workspace.getConfiguration('localcode.promptRefinement');
		const trimmed = prompt.trim();
		return cfg.get<boolean>('enabled', true)
			&& trimmed.length >= 15 && trimmed.length <= 600 && trimmed.split(/\s+/).length >= 3
			&& !!this.pickModel(cfg.get<string>('model', '').trim());
	}

	async refine(prompt: string, activeFile: string | undefined, token: vscode.CancellationToken): Promise<string> {
		const cfg = vscode.workspace.getConfiguration('localcode.promptRefinement');
		const trimmed = prompt.trim();
		const model = this.wouldRefine(prompt) ? this.pickModel(cfg.get<string>('model', '').trim()) : undefined;
		if (!model) {
			return prompt;
		}
		const budget = Math.max(1000, cfg.get<number>('timeoutMs', 5000));
		const abort = new AbortController();
		const timer = setTimeout(() => abort.abort(), budget);
		const sub = token.onCancellationRequested(() => abort.abort());
		const started = Date.now();
		try {
			const context = activeFile ? `The developer has ${activeFile} open in the editor.\n` : '';
			let out = '';
			for await (const chunk of this.service.providerFor(model).chat({
				model,
				messages: [
					{ role: 'system', content: REFINER_SYSTEM },
					{ role: 'user', content: `${context}Request:\n${trimmed}` },
				],
				temperature: 0.2,
				maxTokens: 300,
				contextLength: 4096,
				signal: abort.signal,
			})) {
				if (chunk.type === 'text') {
					out += chunk.text;
				}
			}
			const refined = cleanRefinement(out);
			// Long rewrites are where small models start inventing requirements; questions back are not requests.
			if (!refined || refined.length > trimmed.length * 2 + 80 || /```/.test(refined) || /\?\s*$/.test(refined) || /^(please provide|could you|can you clarify)/i.test(refined)) {
				this.log.info(`Prompt refinement discarded (${Date.now() - started} ms)`);
				return prompt;
			}
			this.log.info(`Prompt refined by ${model.name} in ${Date.now() - started} ms:\n  before: ${redactSecrets(trimmed).text}\n  after:  ${redactSecrets(refined).text}`);
			return refined;
		} catch {
			this.log.info(`Prompt refinement skipped (${abort.signal.aborted ? `over ${budget} ms` : 'error'})`);
			return prompt;
		} finally {
			clearTimeout(timer);
			sub.dispose();
		}
	}

	/**
	 * The configured model, else the smallest local model of 7B or more. Smaller models tested
	 * poorly: they answer the request or ask questions instead of rewriting it.
	 */
	private pickModel(configured: string): LocalModel | undefined {
		const models = this.service.models;
		if (configured) {
			return models.find(m => m.name === configured || m.id === configured);
		}
		return models
			.map(m => ({ m, b: parseParamBillions(m.parameterSize, m.name) }))
			.filter(x => x.b !== undefined && x.b >= 7 && x.b <= 40 && !/base|embed/i.test(x.m.name))
			.sort((a, b) => a.b! - b.b!)[0]?.m;
	}
}

function cleanRefinement(text: string): string {
	return text
		.replace(/<think>[\s\S]*?<\/think>/g, '')
		.trim()
		.replace(/^(rewritten request|request|refined request)\s*:\s*/i, '')
		.replace(/^["'“]|["'”]$/g, '')
		.trim();
}
