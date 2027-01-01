/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { AUTO_LOCAL_ID, AUTO_MODEL_ID, AUTO_ONLINE_ID } from './lmProvider';
import { HelperRoute } from './models/agentAssist';
import { codebaseIndexer } from './codebaseIndex';

/** Name of the tool the main agent calls to start helper agents. */
export const HELPER_TOOL = 'localcode_runHelpers';

const HELPER_STEPS = 8;
const MAX_TOOL_OUTPUT = 8000;
const MAX_FINDINGS = 3500;

/** The tool the main agent sees; `maxHelpers` is `localcode.agent.maxHelpers`. */
export function helperTool(maxHelpers: number): vscode.LanguageModelChatTool {
	return {
		name: HELPER_TOOL,
		description: `Start up to ${maxHelpers} helper agents that run at the same time. Each gets one search or reading job (for example "find where the login form is submitted and what validates the password"), uses its own fresh context to search and read files, and returns only its findings: file paths, line numbers, the relevant code and what should change. Helpers never edit files. Use them to explore several parts of the project at once; then make the edits yourself.`,
		inputSchema: {
			type: 'object',
			properties: {
				tasks: { type: 'array', items: { type: 'string' }, description: `One self-contained job per helper (1-${maxHelpers}). Say exactly what to find.` },
			},
			required: ['tasks'],
		},
	};
}

/** What a batch of helpers needs from the chat request it works for. */
export interface HelperBatch {
	readonly tasks: readonly string[];
	/** The main request's id; helper calls use `<id>:h<n>` so their answers count for the request. */
	readonly requestId: string;
	/** The model the user picked for the main agent. */
	readonly mainModel: vscode.LanguageModelChat;
	/** The model Auto chose for the main agent, if known (helpers share it to avoid loading another). */
	readonly mainRoutedModelId?: string;
	/** Read-only tools the helpers may use. */
	readonly tools: readonly vscode.LanguageModelChatTool[];
	/** The project map from smart start, if any, so helpers don't have to browse folders. */
	readonly projectMap?: string;
	readonly toolInvocationToken: vscode.ChatParticipantToolToken | undefined;
	readonly stream: vscode.ChatResponseStream;
	readonly log: vscode.LogOutputChannel;
}

/**
 * Runs helper agents at the same time and returns their findings as one text for the main agent.
 * Helpers use the Auto entry that matches the user's choice (Auto (Local) stays local), never paid
 * models, and only read. A helper that fails reports that instead of failing the whole request.
 */
export async function runHelpers(batch: HelperBatch, maxHelpers: number, token: vscode.CancellationToken): Promise<string> {
	const tasks = batch.tasks.map(t => String(t).trim()).filter(Boolean).slice(0, maxHelpers);
	if (!tasks.length) {
		return 'Error: give at least one job in "tasks".';
	}
	const model = await helperModel(batch.mainModel);
	if (!model) {
		return 'Error: no model is available for helper agents. Do the search yourself with the read and search tools.';
	}
	const preferModelId = batch.mainRoutedModelId ?? (batch.mainModel.id.startsWith('localcode-auto') ? undefined : batch.mainModel.id);
	batch.stream.progress(tasks.length === 1 ? `Starting a helper agent: ${short(tasks[0])}` : `Starting ${tasks.length} helper agents at the same time…`);
	const results = await Promise.all(tasks.map((task, index) => runOne(batch, model, task, {
		index,
		preferModelId,
		// Extra helpers go online only when the user picked Auto (local first, then free online).
		allowOnlineOverflow: batch.mainModel.id === AUTO_MODEL_ID,
	}, token).catch(e => `Error: ${e instanceof Error ? e.message : String(e)}`)));
	return results.map((r, i) => `## Helper ${i + 1}: ${tasks[i]}\n${r}`).join('\n\n');
}

/** The Auto entry matching the main model's choice: Auto (Local) and Auto (Online) keep their limits. */
async function helperModel(main: vscode.LanguageModelChat): Promise<vscode.LanguageModelChat | undefined> {
	const wanted = main.id === AUTO_LOCAL_ID || main.vendor === 'localcode-shared' ? [AUTO_LOCAL_ID]
		: main.id === AUTO_ONLINE_ID ? [AUTO_ONLINE_ID]
			: [AUTO_MODEL_ID, AUTO_LOCAL_ID];
	for (const id of wanted) {
		const [model] = await vscode.lm.selectChatModels({ vendor: 'localcode', id });
		if (model) {
			return model;
		}
	}
	return main.vendor.startsWith('localcode') ? main : undefined;
}

async function runOne(batch: HelperBatch, model: vscode.LanguageModelChat, task: string, route: HelperRoute, token: vscode.CancellationToken): Promise<string> {
	const system = [
		'You are a helper agent for a coding agent. You only search and read the user\'s project; you never edit files.',
		'Do your one job quickly: search (localcode_searchText, localcode_findFiles, codebase search) before reading, read several files at once with localcode_readFiles, and stop as soon as you know the answer.',
		'Then reply with your findings only: the file paths and line numbers, the exact relevant code (short), and what should change. No greetings, no plans, no code for new features.',
		batch.projectMap ? `Project files (folder: files):\n${batch.projectMap}` : '',
	].filter(Boolean).join('\n');
	const messages: vscode.LanguageModelChatMessage[] = [
		new vscode.LanguageModelChatMessage(vscode.LanguageModelChatMessageRole.System, system),
		vscode.LanguageModelChatMessage.User(`Job: ${task}`),
	];
	const modelOptions = { localcodeRequestId: `${batch.requestId}:h${route.index}`, localcodeHelper: route };
	for (let step = 0; step < HELPER_STEPS; step++) {
		const last = step === HELPER_STEPS - 1;
		if (last) {
			messages.push(vscode.LanguageModelChatMessage.User('Stop searching now and reply with your findings.'));
		}
		const sent = model.sendRequest(messages, { tools: last ? undefined : [...batch.tools], justification: 'LocalCode helper agent', modelOptions }, token);
		const response = await (codebaseIndexer()?.hold(sent) ?? sent);
		const text: vscode.LanguageModelTextPart[] = [];
		const calls: vscode.LanguageModelToolCallPart[] = [];
		for await (const part of response.stream) {
			if (part instanceof vscode.LanguageModelTextPart) {
				text.push(part);
			} else if (part instanceof vscode.LanguageModelToolCallPart) {
				calls.push(part);
			}
		}
		if (token.isCancellationRequested) {
			return 'Stopped.';
		}
		if (!calls.length) {
			const findings = text.map(p => p.value).join('').trim();
			return findings ? cap(findings, MAX_FINDINGS) : 'The helper found nothing to report.';
		}
		messages.push(vscode.LanguageModelChatMessage.Assistant([...text, ...calls]));
		const allowed = new Set(batch.tools.map(t => t.name));
		const results = await Promise.all(calls.map(async call => {
			let out: string;
			if (!allowed.has(call.name)) {
				out = `Error: helpers can only use ${[...allowed].join(', ')}.`;
			} else {
				try {
					batch.log.info(`helper ${route.index + 1} tool ${call.name} ${JSON.stringify(call.input).slice(0, 200)}`);
					const result = await vscode.lm.invokeTool(call.name, { input: call.input as object, toolInvocationToken: batch.toolInvocationToken }, token);
					out = result.content.map(c => (c instanceof vscode.LanguageModelTextPart ? c.value : '')).join('\n') || '(no output)';
				} catch (e) {
					out = `Error: ${e instanceof Error ? e.message : String(e)}`;
				}
			}
			return new vscode.LanguageModelToolResultPart(call.callId, [new vscode.LanguageModelTextPart(cap(out, MAX_TOOL_OUTPUT))]);
		}));
		messages.push(vscode.LanguageModelChatMessage.User(results));
	}
	return 'The helper ran out of steps without findings.';
}

function cap(s: string, max: number): string {
	return s.length > max ? `${s.slice(0, max)}\n[cut]` : s;
}

function short(s: string): string {
	return s.length > 70 ? `${s.slice(0, 70)}…` : s;
}
