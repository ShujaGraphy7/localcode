/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { StatsStore } from './stats';
import { SharedModelService } from './sharedModels';
import { RequestPipeline } from './requestPipeline';
import * as os from 'os';
import * as cp from 'child_process';
import { extractCode, findEditRange } from './models/edits';
import { READ_ONLY_TOOL_NAMES, displayPath, readText, resolveWorkspacePath } from './workspaceTools';
import { extractFileBlocks, groupToolCalls, isWholeFileReplacement, looksLikeChangeRequest } from './models/agentAssist';
import { smartStartContext } from './agentContext';
import { HELPER_TOOL, helperTool, runHelpers } from './helperAgents';
import { LocalModelService } from './modelService';
import { OnlineModelService } from './onlineModels';
import { PromptRefiner } from './promptRefiner';
import { AnswerInfo, RouteNotifier, isAutoModelId } from './lmProvider';
import { FreeImageGenerator } from './models/imageGen';
import { explanationLanguage, languageInstruction } from './models/language';
import { ConceptTrailerFilter, tutorInstructions } from './models/learn';
import { ExternalTool, ExternalToolSelection, externalToolBudget, externalToolsPrompt, findHiddenTools, schemaCharBudget, selectExternalTools, wrapExternalOutput } from './models/toolSelection';
import { parseParamBillions } from './models/fim';
import { ReToolSetting, reInstructions, shouldOfferReTools } from './models/reMode';
import { BINARY_TOOL_NAMES, looksBinary } from './re/binaryTools';
import { ENGINE_TOOL_NAMES, MISSING_PREFIX } from './re/engineTools';
import { DYNAMIC_TOOL_NAMES, dynamicAnalysisEnabled } from './re/dynamicTools';
import { codebaseIndexer } from './codebaseIndex';
import { WEB_TOOL_NAMES, webSearchEnabled, webTools } from './webTools';
import { securityScanner } from './securityScan';
import { projectScanner } from './project/projectScanner';
import { mentionsProject } from './models/codeIndex';
import { IMAGE_TYPES, MAX_IMAGES, MAX_IMAGE_BYTES, visionFromName } from './models/modelCapabilities';
import { AnswerSample, ChatResultInfo, MAX_DIFF_CHARS, SlashCommand, SlashCommandContext, capDiff, detectTestFramework, formatAnswerInfo, formatCommitMessage, isAnswerOnlyCommand, isSlashCommand, selectFollowups, slashCommandPrompt } from './models/slashCommands';

type Mode = 'ask' | 'edit' | 'agent' | 'editor' | 'terminal';

/** Per-request facts the tool runner needs beyond the chat request itself. */
interface RunContext {
	/** The project map from smart start, shared with helper agents. */
	readonly projectMap?: string;
	/** The model Auto chose most recently for this request, if any. */
	readonly routedModelId: () => string | undefined;
	/** Workspace-relative files whose full content was already given to the model. */
	readonly seenFiles: readonly string[];
}

const EDIT_TOOL = 'localcode_editFile';
const CREATE_TOOL = 'localcode_createFile';
const READ_TOOL = 'localcode_readFile';
const IMAGE_TOOL = 'localcode_generateImage';
/** Terminal tools provided by the editor core (they render their own confirmation UI). */
const TERMINAL_TOOLS = ['run_in_terminal', 'get_terminal_output'];

const internalTools: vscode.LanguageModelChatTool[] = [
	{
		name: EDIT_TOOL,
		description: 'Edit an existing file by replacing an exact snippet. old_string must be copied from the current file contents (include 2-3 surrounding lines so it is unique). Make one focused change per call.',
		inputSchema: {
			type: 'object',
			properties: {
				path: { type: 'string', description: 'Workspace-relative file path' },
				old_string: { type: 'string', description: 'Exact existing text to replace' },
				new_string: { type: 'string', description: 'Replacement text' },
			},
			required: ['path', 'old_string', 'new_string'],
		},
	},
	{
		name: CREATE_TOOL,
		description: 'Create a new file with the given content. Fails if the file already exists (use localcode_editFile instead).',
		inputSchema: {
			type: 'object',
			properties: {
				path: { type: 'string', description: 'Workspace-relative file path' },
				content: { type: 'string', description: 'Full file content' },
			},
			required: ['path', 'content'],
		},
	},
];

/** Offered in edit and agent mode when free online models are enabled. */
const imageTool: vscode.LanguageModelChatTool = {
	name: IMAGE_TOOL,
	description: 'Generate an image from a text description with a free online image model and save it in the workspace (for icons, illustrations, placeholder art). Rate limited, so generate only the images the request needs.',
	inputSchema: {
		type: 'object',
		properties: {
			prompt: { type: 'string', description: 'Detailed description of the image' },
			path: { type: 'string', description: 'Workspace-relative path to save it, e.g. assets/hero.jpg' },
			width: { type: 'number', description: 'Width in pixels (64-1024, default 512)' },
			height: { type: 'number', description: 'Height in pixels (64-1024, default 512)' },
		},
		required: ['prompt', 'path'],
	},
};

const FIND_TOOLS_TOOL = 'localcode_findTools';
const CODEBASE_TOOL = 'localcode_codebaseSearch';
const READ_FILES_TOOL = 'localcode_readFiles';
/** Tools that only read, so several calls in one step can run at the same time. */
const PARALLEL_TOOLS = new Set([...READ_ONLY_TOOL_NAMES, CODEBASE_TOOL, HELPER_TOOL]);

/** Offered when some installed MCP or extension tools were left out to keep the tool list short. */
const findToolsTool: vscode.LanguageModelChatTool = {
	name: FIND_TOOLS_TOOL,
	description: 'Find more tools from the MCP servers and extensions the user installed. Describe what you need (e.g. "decompile a function", "query the database"); matching tools become available.',
	inputSchema: {
		type: 'object',
		properties: { need: { type: 'string', description: 'What the tool should do' } },
		required: ['need'],
	},
};

function toChatTool(tool: ExternalTool): vscode.LanguageModelChatTool {
	return { name: tool.name, description: tool.description, inputSchema: tool.inputSchema };
}

/** Moves a hidden external tool into the offered tools for the rest of the request. */
function adoptExternalTool(tool: ExternalTool, external: ExternalToolSelection, tools: vscode.LanguageModelChatTool[]): void {
	const index = external.hidden.indexOf(tool);
	if (index >= 0) {
		external.hidden.splice(index, 1);
		external.offered.push(tool);
		tools.push(toChatTool(tool));
	}
}

export class LocalChatParticipants implements vscode.Disposable {
	private readonly requestIds = new WeakMap<vscode.ChatRequest, string>();
	private readonly disposables: vscode.Disposable[] = [];
	private readonly images = new FreeImageGenerator(fetch);

	constructor(
		private readonly service: LocalModelService,
		private readonly online: OnlineModelService,
		private readonly shared: SharedModelService,
		private readonly refiner: PromptRefiner,
		private readonly routes: RouteNotifier,
		private readonly stats: StatsStore,
		private readonly pipeline: RequestPipeline,
		private readonly log: vscode.LogOutputChannel,
	) {
		const modes: [string, Mode][] = [
			['localcode.ask', 'ask'],
			['localcode.edit', 'edit'],
			['localcode.agent', 'agent'],
			['localcode.editor', 'editor'],
			['localcode.terminal', 'terminal'],
		];
		for (const [id, mode] of modes) {
			const p = vscode.chat.createChatParticipant(id, (req, ctx, stream, token) => this.handle(mode, req, ctx, stream, token));
			p.iconPath = new vscode.ThemeIcon('sparkle');
			p.titleProvider = { provideChatTitle: ctx => titleFrom(ctx) };
			p.helpTextPrefix = 'LocalCode runs entirely on models installed on this machine. Pick a model in the model picker below the input.';
			if (mode === 'ask' || mode === 'edit' || mode === 'agent') {
				p.followupProvider = { provideFollowups: result => followupsFor(id, result) };
				p.additionalWelcomeMessage = starterPrompts();
			}
			this.disposables.push(p);
		}
	}

	/** A stable id per chat request, sent to the model provider so its events can be matched to this request. */
	private requestIdFor(request: vscode.ChatRequest): string {
		let id = this.requestIds.get(request);
		if (!id) {
			id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
			this.requestIds.set(request, id);
		}
		return id;
	}

	private async handle(mode: Mode, request: vscode.ChatRequest, context: vscode.ChatContext, stream: vscode.ChatResponseStream, token: vscode.CancellationToken): Promise<vscode.ChatResult> {
		await this.service.whenReady();
		if (!this.service.models.length && !this.online.models.length && !this.shared.models.length) {
			stream.markdown(noModelsMessage());
			stream.button({ command: 'localcode.refreshModels', title: 'Retry' });
			return {};
		}
		if (request.model.vendor !== 'localcode' && request.model.vendor !== 'localcode-online' && request.model.vendor !== 'localcode-shared') {
			stream.warning(`LocalCode runs local models, models shared by computers on your network, and free online models. Select one in the model picker (currently: ${request.model.name}).`);
			return {};
		}

		try {
			const editorData = request.location2;
			if (mode === 'editor' && editorData instanceof vscode.ChatRequestEditorData) {
				if (vscode.workspace.getConfiguration('localcode').get<boolean>('learnMode.enabled', false)) {
					// Inline edit writes the code; in Learn mode the student writes it.
					stream.markdown('Learn mode is on, so LocalCode doesn\'t write the code for you here. Ask in the chat panel (`Cmd/Ctrl+L`) for hints, or turn Learn mode off with **LocalCode: Toggle Learn Mode**.');
					return {};
				}
				return await this.inlineEdit(request, editorData, stream, token);
			}
			return await this.chatLoop(mode, request, context, stream, token);
		} catch (e) {
			const info: ChatResultInfo = { mode, command: request.command, learn: isLearnMode(mode, request) };
			if (token.isCancellationRequested) {
				return { metadata: { ...info, stopped: true } };
			}
			const message = e instanceof Error ? e.message : String(e);
			this.log.error(`[${mode}] ${message}`);
			return { errorDetails: { message: friendlyError(message, request.model.name) }, metadata: { ...info, failed: true } };
		}
	}

	dispose(): void {
		this.disposables.forEach(d => d.dispose());
	}

	// ---- Ask / Edit / Agent (chat panel) -------------------------------------------------------

	private async chatLoop(mode: Mode, request: vscode.ChatRequest, context: vscode.ChatContext, stream: vscode.ChatResponseStream, token: vscode.CancellationToken): Promise<vscode.ChatResult> {
		const learn = isLearnMode(mode, request);
		const command = mode !== 'terminal' && isSlashCommand(request.command) ? request.command : undefined;
		// /explain, /review and /commit answer only: no edit or terminal tools, even in edit or agent mode.
		const answerOnly = !!command && isAnswerOnlyCommand(command);
		const cfg = vscode.workspace.getConfiguration('localcode');
		const offerRe = shouldOfferReTools({ command, setting: cfg.get<ReToolSetting>('re.agentTools', 'auto'), prompt: request.prompt, binaryAttached: attachedBinaries(request).length > 0, terminal: mode === 'terminal' });
		const { tools, external } = this.toolsFor(mode, request, learn, answerOnly, offerRe);
		let prompt = request.prompt;
		let includeActiveFile = mode !== 'terminal';
		if (command) {
			const slash = await this.slashCommandContext(command, request, tools, learn, token);
			if (token.isCancellationRequested) {
				return { metadata: { mode, command, learn } satisfies ChatResultInfo };
			}
			if (slash.untrusted) {
				stream.markdown('This folder is not trusted, so LocalCode does not run git here (a repository can be set up to run programs). Trust the folder (**Workspaces: Manage Workspace Trust**), or select the code to review.');
				return { metadata: { mode, command, learn } satisfies ChatResultInfo };
			}
			if (slash.noChanges) {
				stream.markdown(command === 'commit'
					? 'There are no staged or uncommitted changes to write a commit message for (or this folder is not a git repository).'
					: 'There is nothing to review: no code is selected, no file is open and there are no uncommitted changes.');
				return { metadata: { mode, command, learn } satisfies ChatResultInfo };
			}
			prompt = slashCommandPrompt(command, slash.context);
			// The commit message is about the diff and the tour about the project, not the open file.
			includeActiveFile = includeActiveFile && command !== 'commit' && command !== 'tour';
		} else if (mode !== 'terminal') {
			const active = implicitActiveEditor(request);
			if (this.refiner.wouldRefine(prompt)) {
				stream.progress('Refining your request…');
				prompt = await this.refiner.refine(prompt, active ? displayPath(active.document.uri) : undefined, token);
			}
		}
		this.explainMissingEditTools(mode, learn, answerOnly, command, tools, request.prompt, stream);
		// Smart start: a project map and the related files up front, so small models edit instead of browsing.
		let smart: { text: string; files: readonly string[] } = { text: '', files: [] };
		if ((mode === 'agent' || mode === 'edit') && !command && !learn && vscode.workspace.getConfiguration('localcode.agent').get<boolean>('smartStart', true)) {
			stream.progress('Finding the files related to your request…');
			const budget = Math.floor((request.model.maxInputTokens || 16_384) * 0.3 * 3);
			smart = await smartStartContext(prompt, new Set(attachedFiles(request, includeActiveFile)), budget, token);
			this.log.info(`[${mode}] smart start: ${smart.files.length} related files${smart.files.length ? ` (${smart.files.join(', ')})` : ''}`);
		}
		const projectMap = /^Project files \(folder: files\):\n([\s\S]*?)(?:\n\n|$)/.exec(smart.text)?.[1];
		const messages: vscode.LanguageModelChatMessage[] = [
			new vscode.LanguageModelChatMessage(vscode.LanguageModelChatMessageRole.System, withLanguage(systemPrompt(answerOnly && !learn ? 'ask' : mode, tools.map(t => t.name), learn, [externalToolsPrompt(external.offered, external.hidden.length), offerRe ? reInstructions({ learn, allowSolutions: cfg.get<boolean>('learnMode.allowSolutions', true), detail: cfg.get<'stepByStep' | 'concise'>('reMode.detail', 'stepByStep') }) : ''].filter(Boolean).join('\n')))),
			...historyToMessages(context),
			vscode.LanguageModelChatMessage.User([
				new vscode.LanguageModelTextPart(withLanguageReminder(await buildUserPrompt(request, includeActiveFile, withSmartStart(smart.text, await this.codebaseContext(mode, request, prompt, stream, token))))),
				...await attachedImages(request, stream),
			]),
		];
		const listeners: vscode.Disposable[] = [];
		// Show which model Auto (any of the Auto modes) chose (once per model, as progress text).
		let lastRouted: string | undefined;
		// Events carry the request id we send in the model options, so other chats' calls are ignored.
		const requestId = this.requestIdFor(request);
		if (isAutoModelId(request.model.id)) {
			listeners.push(this.routes.onDidRoute(({ model: m, requestId: id }) => {
				if (id === requestId && m.id !== lastRouted) {
					lastRouted = m.id;
					const where = m.endpoint.shared ? `shared from ${m.endpoint.shared.hostName}` : m.endpoint.online?.paid ? `${m.endpoint.label}, your API key, paid` : m.endpoint.online ? `${m.endpoint.label}, free online` : `${m.endpoint.label}, local`;
					stream.progress(`Auto: ${m.name} (${where})`);
				}
			}));
		}
		// Every model call of this request (an agent run makes many), for the answer info line.
		const answers: AnswerSample[] = [];
		listeners.push(this.routes.onDidAnswer(info => info.requestId === requestId && answers.push(toAnswerSample(info))));
		try {
			const result = command === 'commit' && !learn
				? await this.writeCommitMessage(mode, request, messages, stream, token)
				: await this.runSteps(mode, request, prompt, tools, external, messages, stream, token, learn, command, { projectMap, routedModelId: () => lastRouted, seenFiles: smart.files });
			const info = (result.metadata ?? {}) as ChatResultInfo;
			if (token.isCancellationRequested) {
				return result;
			}
			if ((mode === 'ask' || mode === 'agent') && !info.failed && !info.stopped) {
				// Keep any slash command, including /learn, so a retry stays in the same mode.
				const original = request.command ? `/${request.command} ${request.prompt}`.trim() : request.prompt;
				stream.button({ title: vscode.l10n.t('Retry with Another Model'), command: 'localcode.retryWithModel', arguments: [original] });
			}
			const details = vscode.workspace.getConfiguration('localcode').get<boolean>('chat.answerInfo', true) ? formatAnswerInfo(answers) : undefined;
			return details ? { ...result, details } : result;
		} finally {
			listeners.forEach(l => l.dispose());
		}
	}

	/** Builds what a slash command prompt needs: edit ability, selection, git diff, test framework. */
	private async slashCommandContext(command: SlashCommand, request: vscode.ChatRequest, tools: vscode.LanguageModelChatTool[], learn: boolean, token: vscode.CancellationToken): Promise<{ context: SlashCommandContext; noChanges?: boolean; untrusted?: boolean }> {
		const active = implicitActiveEditor(request);
		const hasSelection = (!!active && !active.selection.isEmpty) || request.references.some(r => r.value instanceof vscode.Location && !r.value.range.isEmpty);
		const hasCode = !!active || request.references.some(r => r.value instanceof vscode.Uri || r.value instanceof vscode.Location);
		const base = { userText: request.prompt, canEdit: tools.some(t => t.name === EDIT_TOOL), learn, hasSelection };
		const folder = workspaceFolderFor(active);
		// A repository's git config can run programs (fsmonitor, external diff): only in trusted folders.
		const usesGit = command === 'commit' || (command === 'review' && !hasSelection);
		if (usesGit && folder && !vscode.workspace.isTrusted) {
			return command === 'review' && hasCode ? { context: base } : { context: base, untrusted: true };
		}
		if (command === 'commit') {
			const staged = folder ? await gitDiff(folder, ['--cached'], token) : undefined;
			const diff = staged?.trim() ? staged : folder ? await gitDiff(folder, ['HEAD'], token) : undefined;
			return diff?.trim() ? { context: { ...base, diff: capDiff(diff) } } : { context: base, noChanges: true };
		}
		if (command === 'review' && !hasSelection) {
			const diff = folder ? await gitDiff(folder, ['HEAD'], token) : undefined;
			if (diff?.trim()) {
				return { context: { ...base, diff: capDiff(diff) } };
			}
			return hasCode ? { context: base } : { context: base, noChanges: true };
		}
		if (command === 'tests' && folder) {
			return { context: { ...base, ...await findTestSetup(folder) } };
		}
		if (command === 'scan') {
			const scanner = securityScanner();
			if (!scanner) {
				return { context: { ...base, findings: 'The security scanner is not available.' } };
			}
			const result = await scanner.scan(token);
			return { context: { ...base, findings: result.summary } };
		}
		if (command === 'tour') {
			// Reads files only (never runs anything), so it works in untrusted folders too.
			const tour = await projectScanner()?.tourContext(token);
			return { context: tour ? { ...base, tour } : base };
		}
		return { context: base };
	}

	/** `/commit`: one model call, then the cleaned message in a fenced block (it has a copy button). */
	private async writeCommitMessage(mode: Mode, request: vscode.ChatRequest, messages: vscode.LanguageModelChatMessage[], stream: vscode.ChatResponseStream, token: vscode.CancellationToken): Promise<vscode.ChatResult> {
		stream.progress('Writing a commit message…');
		const response = await request.model.sendRequest(messages, { justification: 'LocalCode chat', modelOptions: { localcodeRequestId: this.requestIdFor(request) } }, token);
		let reply = '';
		for await (const chunk of response.text) {
			reply += chunk;
		}
		const message = formatCommitMessage(reply);
		if (!token.isCancellationRequested) {
			const fence = message.includes('```') ? '````' : '```';
			stream.markdown(message ? `${fence}text\n${message}\n${fence}\n` : 'The model did not return a commit message. Try again or pick another model.');
		}
		return { metadata: { mode, command: 'commit', stopped: token.isCancellationRequested } satisfies ChatResultInfo };
	}

	private async runSteps(mode: Mode, request: vscode.ChatRequest, prompt: string, tools: vscode.LanguageModelChatTool[], external: ExternalToolSelection, messages: vscode.LanguageModelChatMessage[], stream: vscode.ChatResponseStream, token: vscode.CancellationToken, learn: boolean, command?: SlashCommand, run: RunContext = { routedModelId: () => undefined, seenFiles: [] }): Promise<vscode.ChatResult> {

		const maxSteps = mode === 'agent' ? vscode.workspace.getConfiguration('localcode').get<number>('agent.maxSteps', 25) : 8;
		const editedFiles = new Set<string>();
		// Files whose current content the model has seen in this request. Edits to other files are
		// refused once (with the content attached) because local models otherwise guess old_string.
		const readFiles = new Set<string>([...attachedFiles(request, mode !== 'terminal'), ...run.seenFiles]);
		// Everything the model said (not the hidden completeness check), for turning code blocks into edits.
		let replyText = '';
		let nudges = 0;
		let verified = false;
		let stopped = false;
		// While true, the model's text is not shown: it is answering the completeness check below.
		let checking = false;
		// Learn mode: hides the trailing "Concepts: …" line of each model turn and collects the concepts.
		const concepts = new Set<string>();
		const showText = (text: string) => {
			if (text) {
				stream.markdown(text);
			}
		};

		for (let step = 0; step < maxSteps; step++) {
			const sent = request.model.sendRequest(messages, { tools: tools.length ? tools : undefined, justification: 'LocalCode chat', modelOptions: { localcodeRequestId: this.requestIdFor(request) } }, token);
			// The codebase index pauses while the model answers (both models in memory at once is slow).
			const response = await (codebaseIndexer()?.hold(sent) ?? sent);
			const textParts: vscode.LanguageModelTextPart[] = [];
			const calls: vscode.LanguageModelToolCallPart[] = [];
			const trailer = learn ? new ConceptTrailerFilter() : undefined;
			for await (const part of response.stream) {
				if (part instanceof vscode.LanguageModelTextPart) {
					if (!checking) {
						showText(trailer ? trailer.push(part.value) : part.value);
						replyText += part.value;
					}
					textParts.push(part);
				} else if (part instanceof vscode.LanguageModelToolCallPart) {
					calls.push(part);
				}
			}
			if (trailer) {
				const rest = trailer.finish();
				if (!checking) {
					showText(rest.text);
				}
				rest.concepts.forEach(c => concepts.add(c));
			}
			if (token.isCancellationRequested) {
				stopped = true;
				break;
			}
			if (!calls.length) {
				// Local models often end their turn silently right after a tool result, before the
				// request is finished (e.g. a function implemented but not exported). Ask them to continue.
				const said = textParts.map(p => p.value).join('').trim();
				if (step > 0 && !said && nudges < MAX_CONTINUE_NUDGES && !learn && (mode === 'agent' || mode === 'edit')) {
					nudges++;
					this.log.info(`[${mode}] model stopped without a reply; asking it to continue (${nudges}/${MAX_CONTINUE_NUDGES})`);
					messages.push(vscode.LanguageModelChatMessage.User(continuePrompt(prompt)));
					continue;
				}
				// Small models also claim to be done when they are not. Once per request, show them the
				// edited files and the request again; they fix what is missing or answer DONE (not shown).
				if (mode === 'agent' && [...editedFiles].some(f => !isImagePath(f)) && !verified) {
					verified = true;
					checking = true;
					stream.progress('Checking that every part of the request is done…');
					if (textParts.length) {
						messages.push(vscode.LanguageModelChatMessage.Assistant(textParts));
					}
					messages.push(vscode.LanguageModelChatMessage.User(await completenessCheckPrompt(prompt, editedFiles)));
					continue;
				}
				break;
			}
			if (checking) {
				this.log.info(`[${mode}] completeness check found unfinished work`);
				checking = false;
			}

			messages.push(vscode.LanguageModelChatMessage.Assistant([...textParts, ...calls]));
			const results: vscode.LanguageModelToolResultPart[] = [];
			const offered = new Set(tools.map(t => t.name));
			const runCall = async (call: vscode.LanguageModelToolCallPart): Promise<string> => {
				if (call.name === FIND_TOOLS_TOOL) {
					return this.findTools(String((call.input as { need?: unknown })?.need ?? ''), external, tools);
				}
				// A tool left out only to keep the list short (small models guess names): offer it now.
				const hidden = !offered.has(call.name) ? external.hidden.find(t => t.name === call.name) : undefined;
				if (hidden) {
					adoptExternalTool(hidden, external, tools);
					offered.add(hidden.name);
				}
				// Only run tools offered for this request (Learn mode offers no edit or terminal tools).
				return offered.has(call.name)
					? await this.runTool(call, request, stream, token, editedFiles, readFiles, external, run)
					: `Error: the tool ${call.name} is not available here. Use only the tools you were given.`;
			};
			// Reads and searches in the same step run at the same time; edits and commands run alone, in order.
			for (const batch of groupToolCalls(calls, c => PARALLEL_TOOLS.has(c.name))) {
				const texts = await Promise.all(batch.map(runCall));
				batch.forEach((call, i) => results.push(new vscode.LanguageModelToolResultPart(call.callId, [new vscode.LanguageModelTextPart(texts[i])])));
			}
			messages.push(vscode.LanguageModelChatMessage.User(results));

			if (step === maxSteps - 1) {
				stopped = true;
				stream.warning(`Stopped after ${maxSteps} tool steps. Send "continue" to keep going, or raise \`localcode.agent.maxSteps\`.`);
			}
		}
		if (concepts.size) {
			this.stats.recordConcepts([...concepts]);
		}
		if (!stopped && !token.isCancellationRequested && !editedFiles.size && tools.some(t => t.name === CREATE_TOOL) && vscode.workspace.getConfiguration('localcode.agent').get<boolean>('applyCodeBlocks', true)) {
			await this.applyReplyCodeBlocks(replyText, stream, editedFiles, readFiles);
		}
		return { metadata: { mode, command, learn, stopped, editedFiles: [...editedFiles] } satisfies ChatResultInfo };
	}

	/**
	 * Tools for a mode: LocalCode's own (Learn mode and answer-only commands keep only the read and
	 * search tools: the student writes the code), plus tools from MCP servers and other extensions
	 * that the user enabled in the tool picker, limited for small models (`models/toolSelection.ts`).
	 */
	private toolsFor(mode: Mode, request: vscode.ChatRequest, learn: boolean, answerOnly: boolean, offerRe = false): { tools: vscode.LanguageModelChatTool[]; external: ExternalToolSelection } {
		const tools = this.ownTools(mode, request, learn || answerOnly, offerRe);
		const external = this.externalTools(mode, request, learn, answerOnly, offerRe);
		tools.push(...external.offered.map(toChatTool));
		if (external.hidden.length) {
			tools.push(findToolsTool);
		}
		return { tools, external };
	}

	private ownTools(mode: Mode, request: vscode.ChatRequest, restricted: boolean, offerRe: boolean): vscode.LanguageModelChatTool[] {
		if (mode === 'terminal') {
			return [];
		}
		const enabled = new Map<string, vscode.LanguageModelToolInformation>();
		for (const [info, on] of request.tools ?? []) {
			if (on) {
				enabled.set(info.name, info);
			}
		}
		const byName = new Map(vscode.lm.tools.map(t => [t.name, t]));
		const pick = (name: string) => {
			const info = enabled.get(name) ?? (request.tools?.size ? undefined : byName.get(name));
			return info ? [{ name: info.name, description: info.description, inputSchema: info.inputSchema }] : [];
		};

		const out: vscode.LanguageModelChatTool[] = READ_ONLY_TOOL_NAMES.flatMap(pick);
		// Web search only reads (and asks before sending anything); offered when the user turned it on.
		if (webSearchEnabled()) {
			webTools()?.rememberUserUrls(request.prompt);
			out.push(...WEB_TOOL_NAMES.flatMap(pick));
		}
		// Codebase search only reads the index, so it is offered whenever the index is ready.
		if (codebaseIndexer()?.ready) {
			out.push(...pick(CODEBASE_TOOL));
		}
		// The binary inspector only reads bytes, so it is offered in every mode and folder.
		if (offerRe && vscode.workspace.workspaceFolders?.length) {
			out.push(...BINARY_TOOL_NAMES.flatMap(pick));
		}
		// Engine tools run downloaded programs on the file (never the file itself): trusted folders only.
		// They are read-only, so Learn mode and answer-only commands get them too.
		if (offerRe && vscode.workspace.isTrusted && vscode.workspace.workspaceFolders?.length && mode !== 'editor') {
			out.push(...ENGINE_TOOL_NAMES.flatMap(pick));
		}
		// Dynamic analysis runs a program: agent mode, trusted folder, setting on (and a modal per run).
		if (offerRe && mode === 'agent' && !restricted && vscode.workspace.isTrusted && vscode.workspace.workspaceFolders?.length && dynamicAnalysisEnabled()) {
			out.push(...DYNAMIC_TOOL_NAMES.flatMap(pick));
		}
		// Helper agents only read, so they are offered in agent mode whenever the read tools are.
		const agentCfg = vscode.workspace.getConfiguration('localcode.agent');
		if (mode === 'agent' && !restricted && agentCfg.get<boolean>('helpers', true) && out.some(t => t.name === READ_TOOL || t.name === 'localcode_searchText')) {
			out.push(helperTool(Math.max(1, Math.min(6, agentCfg.get<number>('maxHelpers', 3)))));
		}
		if (restricted || !vscode.workspace.isTrusted || !vscode.workspace.workspaceFolders?.length) {
			return out;
		}
		if (mode === 'edit' || mode === 'agent') {
			out.push(...internalTools);
			if (this.online.enabled) {
				out.push(imageTool);
			}
		}
		if (mode === 'agent') {
			out.push(...TERMINAL_TOOLS.flatMap(pick));
		}
		return out;
	}

	/** Tools from MCP servers and other extensions that the user enabled in the chat's tool picker. */
	private externalTools(mode: Mode, request: vscode.ChatRequest, learn: boolean, answerOnly: boolean, offerRe: boolean): ExternalToolSelection {
		const cfg = vscode.workspace.getConfiguration('localcode');
		const setting = cfg.get<'auto' | 'all' | 'off'>('agent.mcpTools', 'auto');
		const referenced = new Set((request.toolReferences ?? []).map(r => r.name));
		const candidates: ExternalTool[] = [];
		for (const [info, on] of request.tools ?? []) {
			if (!on || info.name.startsWith('localcode_') || TERMINAL_TOOLS.includes(info.name)) {
				continue;
			}
			const source = info.source;
			if (source instanceof vscode.LanguageModelToolMCPSource) {
				candidates.push({ name: info.name, description: info.description, inputSchema: info.inputSchema, origin: 'mcp', server: source.label, instructions: source.instructions, readOnly: info.tags.includes('mcp:readOnly'), referenced: referenced.has(info.name) });
			} else if (source instanceof vscode.LanguageModelToolExtensionSource && source.id.toLowerCase() !== 'vscode.localcode-ai') {
				candidates.push({ name: info.name, description: info.description, inputSchema: info.inputSchema, origin: 'extension', server: source.label, readOnly: false, referenced: referenced.has(info.name) });
			}
			// Tools without a source are the editor's own; LocalCode keeps its fixed list of those.
		}
		if (!candidates.length) {
			return { offered: [], hidden: [] };
		}
		const model = this.service.findById(request.model.id);
		const online = request.model.vendor === 'localcode-online';
		const budget = externalToolBudget(model ? parseParamBillions(model.parameterSize, model.name) : undefined, online, cfg.get<number>('agent.maxExternalTools', 0));
		const selection = selectExternalTools(candidates, {
			mode,
			learn,
			answerOnly,
			trusted: vscode.workspace.isTrusted,
			hasFolder: !!vscode.workspace.workspaceFolders?.length,
			prompt: request.prompt,
			budget,
			schemaCharBudget: schemaCharBudget(request.model.maxInputTokens || 16_384),
			setting,
			// Reverse-engineering servers first for /re and binaries.
			...(offerRe ? { preferServers: ['radare2', 'ghidra', 'ida-pro', 'ida'] } : {}),
		});
		if (candidates.length) {
			this.log.info(`[${mode}] external tools: ${selection.offered.length} offered, ${selection.hidden.length} hidden of ${candidates.length} (budget ${budget})`);
		}
		return selection;
	}

	/**
	 * Code found by meaning, added before the request: for #codebase or @codebase, and in ask mode
	 * when the question is about the project (localcode.codebase.autoContext).
	 */
	private async codebaseContext(mode: Mode, request: vscode.ChatRequest, prompt: string, stream: vscode.ChatResponseStream, token: vscode.CancellationToken): Promise<string> {
		const indexer = codebaseIndexer();
		const referenced = (request.toolReferences ?? []).some(r => r.name === CODEBASE_TOOL) || /(^|\s)@codebase\b/i.test(prompt);
		const auto = mode === 'ask' && vscode.workspace.getConfiguration('localcode.codebase').get<boolean>('autoContext', true) && !request.references.some(r => r.value instanceof vscode.Uri || r.value instanceof vscode.Location) && mentionsProject(prompt);
		const cleaned = prompt.replace(/(^|\s)@codebase\b/gi, ' ').trim();
		if (!referenced && !auto) {
			return prompt;
		}
		if (!indexer?.ready) {
			if (referenced) {
				stream.markdown(indexer?.state === 'noModel' || !indexer
					? '_Codebase search is not set up yet. Run **LocalCode: Set Up Codebase Search** to index this project._\n\n'
					: `_The codebase index is still being built (${Math.round(indexer.stats().progress * 100)}%); answering without it._\n\n`);
			}
			return cleaned;
		}
		stream.progress('Searching the codebase…');
		const budget = Math.min(6000, Math.floor((request.model.maxInputTokens || 16_384) * 0.25 * 3));
		const { text, hits } = await indexer.contextFor(cleaned, budget, referenced ? 8 : 4, token);
		for (const hit of hits) {
			stream.reference(new vscode.Location(vscode.Uri.file(hit.meta.path), new vscode.Range(hit.meta.startLine - 1, 0, hit.meta.endLine - 1, 0)));
		}
		return text ? `Relevant code from this workspace (found by meaning):\n${text}\n\n${cleaned}` : cleaned;
	}

	/** `localcode_findTools`: offers the hidden tools that match what the model needs. */
	private findTools(need: string, external: ExternalToolSelection, tools: vscode.LanguageModelChatTool[]): string {
		const found = findHiddenTools(external.hidden, need);
		if (!found.length) {
			return external.hidden.length
				? `No installed tool matches "${need}". Other installed tools: ${external.hidden.slice(0, 20).map(t => t.name).join(', ')}.`
				: 'All installed tools are already available to you.';
		}
		found.forEach(t => adoptExternalTool(t, external, tools));
		return `Now available (call them like your other tools):\n${found.map(t => `- ${t.name} (${t.server}): ${t.description.slice(0, 200)}`).join('\n')}`;
	}

	private async runTool(call: vscode.LanguageModelToolCallPart, request: vscode.ChatRequest, stream: vscode.ChatResponseStream, token: vscode.CancellationToken, editedFiles: Set<string>, readFiles: Set<string>, external?: ExternalToolSelection, run?: RunContext): Promise<string> {
		const input = (call.input ?? {}) as Record<string, unknown>;
		this.log.info(`tool ${call.name} ${this.pipeline.redact(JSON.stringify(input)).slice(0, 300)}`);
		try {
			if (call.name === EDIT_TOOL) {
				return await this.applyEdit(String(input.path ?? ''), String(input.old_string ?? ''), String(input.new_string ?? ''), stream, editedFiles, readFiles);
			}
			if (call.name === CREATE_TOOL) {
				return await this.createFile(String(input.path ?? ''), String(input.content ?? ''), stream, editedFiles, readFiles);
			}
			if (call.name === IMAGE_TOOL) {
				return await this.generateImage(input, stream, token, editedFiles);
			}
			if (call.name === HELPER_TOOL) {
				return await this.runHelperAgents(input, request, stream, token, run);
			}
			const result = await vscode.lm.invokeTool(call.name, { input, toolInvocationToken: request.toolInvocationToken }, token);
			const out = result.content.map(c => (c instanceof vscode.LanguageModelTextPart ? c.value : '')).join('\n');
			if (call.name === READ_TOOL) {
				readFiles.add(displayPath(resolveWorkspacePath(String(input.path ?? ''))));
			} else if (call.name === READ_FILES_TOOL) {
				// Only files read whole count as seen (a cut file's old_string could be a guess).
				for (const section of out.split(/\n\n(?=File: )/)) {
					const name = /^File: (?<name>.+?) \(\d+ lines\)\n/.exec(section)?.groups?.name;
					if (name && !section.includes('\n[truncated')) {
						readFiles.add(name);
					}
				}
			}
			if (out.includes(MISSING_PREFIX)) {
				// An engine isn't installed: offer an Install button instead of letting the model guess.
				for (const line of out.split('\n').filter(l => l.startsWith(MISSING_PREFIX))) {
					const [id, label, size] = line.slice(MISSING_PREFIX.length).split('|');
					stream.button({ command: 'localcode.re.install', arguments: [id], title: `Install ${label}${size ? ` (${size})` : ''}` });
				}
				return out.split('\n').filter(l => !l.startsWith(MISSING_PREFIX)).join('\n');
			}
			const fromServer = external?.offered.find(t => t.name === call.name);
			if (fromServer) {
				// Outside programs' output: capped, and marked as data so instructions in it aren't followed.
				return wrapExternalOutput(fromServer.server, out || '(no output)', Math.min(16_000, Math.floor((request.model.maxInputTokens || 16_384) * 0.1 * 3.5)));
			}
			return out || '(no output)';
		} catch (e) {
			const msg = e instanceof Error ? e.message : String(e);
			return `Error: ${msg}`;
		}
	}

	/** `localcode_runHelpers`: read-only helper agents, at the same time, each with a fresh context. */
	private async runHelperAgents(input: Record<string, unknown>, request: vscode.ChatRequest, stream: vscode.ChatResponseStream, token: vscode.CancellationToken, run?: RunContext): Promise<string> {
		const raw = input.tasks;
		const tasks = (Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : []).map(String);
		const max = Math.max(1, Math.min(6, vscode.workspace.getConfiguration('localcode.agent').get<number>('maxHelpers', 3)));
		const readOnly = new Set([...READ_ONLY_TOOL_NAMES, CODEBASE_TOOL]);
		const helperTools = vscode.lm.tools.filter(t => readOnly.has(t.name) && (t.name !== CODEBASE_TOOL || codebaseIndexer()?.ready)).map(t => ({ name: t.name, description: t.description, inputSchema: t.inputSchema }));
		const findings = await runHelpers({
			tasks,
			requestId: this.requestIdFor(request),
			mainModel: request.model,
			mainRoutedModelId: run?.routedModelId(),
			tools: helperTools,
			projectMap: run?.projectMap,
			toolInvocationToken: request.toolInvocationToken,
			stream,
			log: this.log,
		}, max, token);
		return `${findings}\n\nHelper findings can be incomplete: read a file (or use the content above) before editing it.`;
	}

	/**
	 * Small models often write a file's code in their reply instead of calling the edit tools. Code
	 * blocks that name their file become reviewable edits: a new file, or the whole file replaced when
	 * the block is clearly the complete file (fragments are never applied).
	 */
	private async applyReplyCodeBlocks(reply: string, stream: vscode.ChatResponseStream, editedFiles: Set<string>, readFiles: Set<string>): Promise<void> {
		const blocks = extractFileBlocks(reply);
		if (!blocks.length) {
			return;
		}
		let applied = 0;
		let skipped = 0;
		for (const block of blocks) {
			let uri: vscode.Uri;
			try {
				uri = resolveWorkspacePath(block.path);
			} catch {
				skipped++;
				continue;
			}
			let exists = true;
			try {
				await vscode.workspace.fs.stat(uri);
			} catch {
				exists = false;
			}
			if (!exists) {
				await this.createFile(block.path, block.code, stream, editedFiles, readFiles);
				applied++;
				continue;
			}
			const doc = await vscode.workspace.openTextDocument(uri);
			if (!isWholeFileReplacement(doc.getText(), block.code) || doc.getText() === block.code) {
				skipped++;
				continue;
			}
			this.emitEdit(uri, [vscode.TextEdit.replace(new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length)), block.code)], stream);
			editedFiles.add(displayPath(uri));
			applied++;
		}
		if (applied) {
			this.log.info(`applied ${applied} code blocks from the reply as edits (${skipped} skipped)`);
			stream.markdown(vscode.l10n.t('\n\n_The model wrote code in its reply instead of editing files, so LocalCode turned {0} code block(s) into edits you can Keep or Undo._', applied));
		}
	}

	/** Says why LocalCode can't change files for this request, with a button to fix it. */
	private explainMissingEditTools(mode: Mode, learn: boolean, answerOnly: boolean, command: SlashCommand | undefined, tools: vscode.LanguageModelChatTool[], prompt: string, stream: vscode.ChatResponseStream): void {
		if (learn || answerOnly) {
			return;
		}
		if (mode === 'ask' && !command && looksLikeChangeRequest(prompt)) {
			stream.markdown(vscode.l10n.t('_Ask mode answers questions and doesn\'t change files. To let LocalCode create and edit files, switch to Agent._\n\n'));
			stream.button({ command: 'workbench.action.chat.toggleAgentMode', arguments: [{ modeId: 'agent' }], title: vscode.l10n.t('Switch to Agent') });
			return;
		}
		if ((mode === 'agent' || mode === 'edit') && !tools.some(t => t.name === EDIT_TOOL)) {
			if (!vscode.workspace.workspaceFolders?.length) {
				stream.markdown(vscode.l10n.t('_No folder is open, so LocalCode can answer but can\'t create or edit files. Open your project folder first._\n\n'));
				stream.button({ command: 'workbench.action.files.openFolder', title: vscode.l10n.t('Open Folder') });
			} else if (!vscode.workspace.isTrusted) {
				stream.markdown(vscode.l10n.t('_This folder is in Restricted Mode, so LocalCode can read files but can\'t create or edit them. Trust the folder to let the agent make changes._\n\n'));
				stream.button({ command: 'workbench.trust.manage', title: vscode.l10n.t('Manage Workspace Trust') });
			}
		}
	}

	private async applyEdit(path: string, oldText: string, newText: string, stream: vscode.ChatResponseStream, editedFiles: Set<string>, readFiles: Set<string>): Promise<string> {
		const uri = resolveWorkspacePath(path);
		const name = displayPath(uri);
		const doc = await vscode.workspace.openTextDocument(uri);
		const content = doc.getText();
		if (!readFiles.has(name)) {
			readFiles.add(name);
			return `Error: you have not read ${name} yet, so old_string is a guess and was not applied. Its current content is below. Call ${EDIT_TOOL} again with old_string copied exactly from it.\n${fileBlock(name, content)}`;
		}
		const match = findEditRange(content, oldText, newText);
		if (!match.ok) {
			return `Error editing ${name}: ${match.error}\nCurrent content:\n${fileBlock(name, content)}`;
		}
		const range = new vscode.Range(doc.positionAt(match.start), doc.positionAt(match.end));
		this.emitEdit(uri, [vscode.TextEdit.replace(range, match.newText)], stream);
		editedFiles.add(name);
		const updated = content.slice(0, match.start) + match.newText + content.slice(match.end);
		return [
			`Edited ${name}${match.fuzzy ? ' (matched ignoring whitespace)' : ''}. The change is shown to the user for review. ${name} now reads:`,
			fileBlock(name, excerptAround(updated, match.start, match.start + match.newText.length)),
			'If the request still needs other changes, make them now. Otherwise reply with a one-sentence summary of what you changed.',
		].join('\n');
	}

	private async generateImage(input: Record<string, unknown>, stream: vscode.ChatResponseStream, token: vscode.CancellationToken, editedFiles: Set<string>): Promise<string> {
		if (!this.online.enabled) {
			return 'Error: image generation needs free online models, which are turned off.';
		}
		const prompt = this.pipeline.redact(String(input.prompt ?? '').trim());
		if (!prompt) {
			return 'Error: prompt is empty.';
		}
		if (this.pipeline.overDataLimit()) {
			return 'Error: today\'s data limit for online models is used up, so no image can be generated until tomorrow.';
		}
		const abort = new AbortController();
		const sub = token.onCancellationRequested(() => abort.abort());
		try {
			stream.progress('Generating an image with a free online model…');
			const apiKey = await this.online.getKey('pollinations');
			const model = vscode.workspace.getConfiguration('localcode').get<string>('online.imageModel', 'black-forest-labs/flux.1-schnell');
			const image = await this.images.generate(prompt, Number(input.width) || 512, Number(input.height) || 512, { apiKey, model }, abort.signal,
				ms => stream.progress(`Waiting ${Math.ceil(ms / 1000)} s for the free image service…`));
			// Save with the extension that matches the returned format.
			const requested = String(input.path ?? 'image').replace(/\.[a-z0-9]+$/i, '');
			const uri = resolveWorkspacePath(`${requested}.${image.extension}`);
			this.pipeline.recordOnlineTraffic(Buffer.byteLength(prompt), image.bytes.length);
			await vscode.workspace.fs.writeFile(uri, image.bytes);
			editedFiles.add(displayPath(uri));
			stream.reference(uri);
			return `Saved a ${image.extension.toUpperCase()} image to ${displayPath(uri)} (${image.bytes.length} bytes).`;
		} finally {
			sub.dispose();
		}
	}

	private async createFile(path: string, content: string, stream: vscode.ChatResponseStream, editedFiles: Set<string>, readFiles: Set<string>): Promise<string> {
		const uri = resolveWorkspacePath(path);
		try {
			await vscode.workspace.fs.stat(uri);
			return `Error: ${path} already exists. Use ${EDIT_TOOL} to change it.`;
		} catch {
			// does not exist: good
		}
		await vscode.workspace.fs.writeFile(uri, new Uint8Array());
		this.emitEdit(uri, [vscode.TextEdit.insert(new vscode.Position(0, 0), content)], stream);
		editedFiles.add(displayPath(uri));
		readFiles.add(displayPath(uri));
		return `Created ${displayPath(uri)}.`;
	}

	/** Streams an edit into the chat editing session (Keep/Undo review UI with inline diffs). */
	private emitEdit(uri: vscode.Uri, edits: vscode.TextEdit[], stream: vscode.ChatResponseStream): void {
		stream.markdown('\n````\n');
		stream.codeblockUri(uri, true);
		stream.markdown('\n````\n');
		stream.textEdit(uri, edits);
		stream.textEdit(uri, true);
	}

	// ---- Cmd+K inline edit ---------------------------------------------------------------------

	private async inlineEdit(request: vscode.ChatRequest, data: vscode.ChatRequestEditorData, stream: vscode.ChatResponseStream, token: vscode.CancellationToken): Promise<vscode.ChatResult> {
		const doc = data.document;
		let range: vscode.Range = data.selection;
		const insertOnly = range.isEmpty;
		if (!insertOnly) {
			// expand to whole lines so the model sees complete statements
			range = new vscode.Range(range.start.line, 0, range.end.character === 0 && range.end.line > range.start.line ? range.end.line : range.end.line + 1, 0);
			if (range.end.line >= doc.lineCount) {
				range = new vscode.Range(range.start, doc.lineAt(doc.lineCount - 1).range.end);
			}
		}
		const selected = doc.getText(range);
		const before = doc.getText(new vscode.Range(new vscode.Position(Math.max(0, range.start.line - 80), 0), range.start));
		const after = doc.getText(new vscode.Range(range.end, new vscode.Position(Math.min(doc.lineCount, range.end.line + 40), 0)));

		const instructions = insertOnly
			? `Write code to insert at the <cursor/> position in ${displayPath(doc.uri)} (${doc.languageId}).`
			: `Rewrite the code between <selection> and </selection> in ${displayPath(doc.uri)} (${doc.languageId}).`;
		const prompt = [
			instructions,
			`Instruction: ${request.prompt}`,
			'',
			'Respond with ONLY the new code in a single fenced code block. No explanations. Keep the existing indentation style.',
			'',
			'```' + doc.languageId,
			insertOnly ? `${before}<cursor/>${after}` : `${before}<selection>\n${selected}</selection>\n${after}`,
			'```',
		].join('\n');

		stream.progress(`Generating with ${request.model.name}…`);
		const system = ['You are an expert programmer embedded in a code editor. You make precise, minimal edits.', configuredLanguageInstruction()].filter(Boolean).join('\n');
		const response = await request.model.sendRequest([
			new vscode.LanguageModelChatMessage(vscode.LanguageModelChatMessageRole.System, system),
			vscode.LanguageModelChatMessage.User(prompt),
		], {}, token);
		let reply = '';
		for await (const chunk of response.text) {
			reply += chunk;
		}
		if (token.isCancellationRequested) {
			return {};
		}
		let code = extractCode(reply).replace(/<\/?(selection|cursor)\/?>/g, '');
		if (!insertOnly && selected.endsWith('\n') && !code.endsWith('\n')) {
			code += '\n';
		}
		const edit = insertOnly ? vscode.TextEdit.insert(range.start, code) : vscode.TextEdit.replace(range, code);
		stream.textEdit(doc.uri, edit);
		stream.textEdit(doc.uri, true);
		return {};
	}
}

// ---- prompt helpers ---------------------------------------------------------------------------

/** Learn mode applies to the chat modes when the setting is on or the request uses `/learn`. */
function isLearnMode(mode: Mode, request: vscode.ChatRequest): boolean {
	return (mode === 'ask' || mode === 'edit' || mode === 'agent')
		&& (request.command === 'learn' || vscode.workspace.getConfiguration('localcode').get<boolean>('learnMode.enabled', false));
}

/** The "write explanations in <language>" line for `localcode.explanationLanguage`, if not English. */
function configuredLanguageInstruction(): string | undefined {
	return languageInstruction(vscode.workspace.getConfiguration('localcode').get<string>('explanationLanguage', 'auto'), vscode.env.language);
}

/**
 * Puts the explanation-language instruction last in the system prompt, where small local models
 * follow it most reliably.
 */
function withLanguage(system: string): string {
	const instruction = configuredLanguageInstruction();
	return instruction ? `${system}\n${instruction}` : system;
}

/** Puts the smart start context (project map, related files) before the request. */
function withSmartStart(context: string, prompt: string): string {
	return context ? `${context}\n\nRequest: ${prompt}` : prompt;
}

/** Adds a one-line language reminder after the user's request (not for English). */
function withLanguageReminder(userPrompt: string): string {
	const setting = vscode.workspace.getConfiguration('localcode').get<string>('explanationLanguage', 'auto');
	const language = explanationLanguage(setting, vscode.env.language);
	return language.toLowerCase() === 'english' ? userPrompt : `${userPrompt}\n\n(Explain in ${language}; keep code in English.)`;
}

function systemPrompt(mode: Mode, toolNames: string[], learn: boolean, externalPrompt = ''): string {
	const folders = vscode.workspace.workspaceFolders?.map(f => f.uri.fsPath).join(', ') || '(no folder open)';
	const active = vscode.window.activeTextEditor?.document;
	const base = [
		'You are LocalCode, an expert AI programming assistant running locally inside a code editor.',
		`OS: ${osName()} (${os.arch()}). Shell: ${shellName()}. Workspace: ${folders}.`,
		active ? `The user is looking at ${displayPath(active.uri)} (${active.languageId}).` : '',
		'Use Markdown. Put code in fenced blocks with a language tag. Be concise and accurate; don\'t invent APIs or file contents.',
	];
	if (mode === 'terminal') {
		const shell = shellName();
		const fence = /PowerShell/.test(shell) ? 'powershell' : /cmd/.test(shell) ? 'bat' : 'sh';
		base.push(`The user is in the integrated terminal (${shell}). Answer with the command(s) they need for that shell in a \`\`\`${fence} block, plus one short sentence of explanation.`);
		return base.filter(Boolean).join('\n');
	}
	if (toolNames.length) {
		base.push(`Tools available: ${toolNames.join(', ')}. Use them to look at real files instead of guessing.`);
	}
	if (externalPrompt) {
		base.push(externalPrompt);
	}
	if (learn) {
		base.push(tutorInstructions(vscode.workspace.getConfiguration('localcode').get<boolean>('learnMode.allowSolutions', true)));
		return base.filter(Boolean).join('\n');
	}
	if (mode === 'ask') {
		base.push('You answer questions and explain code. Do not claim to have changed files.');
	} else if (mode === 'edit' || mode === 'agent') {
		base.push(
			'You make changes to the user\'s code. Workflow: 1) find and read the relevant files, 2) make focused edits with localcode_editFile (copy old_string exactly from what you read) or localcode_createFile, 3) briefly summarize what you changed.',
			'Edits are shown to the user as a reviewable diff; do not paste whole files into chat.',
			'Requests often have several parts (for example "implement this function and export it"). Finish every part before you stop, then reply with a one or two sentence summary.',
			'When the project files and related files are given with the request, use them: edit those files right away, and find others with localcode_searchText or localcode_findFiles instead of listing folders one by one. Read several files at once with localcode_readFiles.',
			'Never paste a file\'s code into your reply instead of editing: call localcode_createFile for new files and localcode_editFile for changes.',
		);
		if (toolNames.includes(HELPER_TOOL)) {
			base.push(`For bigger requests, call ${HELPER_TOOL} once with several jobs (one per part of the project to explore) so helper agents search at the same time; then edit using their findings.`);
		}
	}
	if (mode === 'agent' && toolNames.includes('run_in_terminal')) {
		base.push('You may run shell commands with run_in_terminal to build, test or run code; the user approves each command. Prefer non-interactive commands.');
	}
	return base.filter(Boolean).join('\n');
}

/**
 * Automatically attached index of the user's agent skills and custom agents. It tells the model to
 * load matching skills before answering; small local models follow that literally (reading skill
 * files for "what is 2+2?") and it costs scarce context, so it is left out.
 */
const CUSTOMIZATIONS_INDEX_REFERENCE_ID = 'vscode.customizations.index';

function osName(): string {
	return process.platform === 'win32' ? 'Windows' : process.platform === 'darwin' ? 'macOS' : process.platform === 'linux' ? 'Linux' : process.platform;
}

/** The editor's default terminal shell (PowerShell or cmd on Windows), so suggested commands use the right syntax. */
function shellName(): string {
	const shell = vscode.env.shell || process.env.SHELL || process.env.ComSpec || '';
	const base = shell.split(/[\\/]/).pop()?.replace(/\.exe$/i, '') ?? '';
	const label: Record<string, string> = { pwsh: 'PowerShell 7 (pwsh)', powershell: 'Windows PowerShell', cmd: 'Command Prompt (cmd.exe)', bash: 'bash', zsh: 'zsh', fish: 'fish', sh: 'sh' };
	return label[base.toLowerCase()] ?? (base || 'unknown');
}

async function buildUserPrompt(request: vscode.ChatRequest, includeActiveFile: boolean, prompt: string): Promise<string> {
	const parts: string[] = [];
	for (const ref of request.references) {
		if (ref.id === CUSTOMIZATIONS_INDEX_REFERENCE_ID) {
			continue;
		}
		const v = ref.value;
		try {
			if (v instanceof vscode.Uri) {
				const stat = await vscode.workspace.fs.stat(v);
				if (stat.type & vscode.FileType.Directory) {
					const entries = await vscode.workspace.fs.readDirectory(v);
					parts.push(`Folder ${displayPath(v)}:\n${entries.map(([n, t]) => (t & vscode.FileType.Directory ? n + '/' : n)).join('\n')}`);
				} else if (looksBinary(v)) {
					parts.push(binaryNote(v, stat.size));
				} else {
					parts.push(fileBlock(displayPath(v), await readText(v)));
				}
			} else if (v instanceof vscode.Location && looksBinary(v.uri)) {
				parts.push(binaryNote(v.uri, (await vscode.workspace.fs.stat(v.uri)).size));
			} else if (v instanceof vscode.Location) {
				const doc = await vscode.workspace.openTextDocument(v.uri);
				const isSelection = ref.id.includes('selection') || !v.range.isEmpty;
				const text = isSelection ? doc.getText(v.range) : doc.getText();
				parts.push(fileBlock(`${displayPath(v.uri)}${isSelection ? ` (lines ${v.range.start.line + 1}-${v.range.end.line + 1})` : ''}`, text));
			} else if (typeof v === 'string') {
				parts.push(v);
			}
		} catch {
			// unreadable reference: skip
		}
	}
	const active = includeActiveFile ? implicitActiveEditor(request) : undefined;
	if (active) {
		const doc = active.document;
		parts.push(fileBlock(`${displayPath(doc.uri)} (open in the editor)`, doc.getText()));
		const selection = active.selection;
		if (!selection.isEmpty) {
			parts.push(`Selected in the editor (${displayPath(doc.uri)}, lines ${selection.start.line + 1}-${selection.end.line + 1}):\n\`\`\`\n${doc.getText(selection)}\n\`\`\``);
		}
	}
	const context = parts.length ? `Context:\n${parts.join('\n\n')}\n\n` : '';
	return `${context}${prompt}`;
}

/**
 * Images pasted or attached to the request, for models that can see them (at most 4, 5 MB each).
 * Models without vision get a note instead.
 */
async function attachedImages(request: vscode.ChatRequest, stream: vscode.ChatResponseStream): Promise<vscode.LanguageModelDataPart[]> {
	const images = request.references.map(r => r.value).filter((v): v is vscode.ChatReferenceBinaryData => v instanceof vscode.ChatReferenceBinaryData && IMAGE_TYPES.includes(v.mimeType));
	if (!images.length) {
		return [];
	}
	if (!visionFromName(request.model.name) && !visionFromName(request.model.id)) {
		stream.warning(`${request.model.name} can't see images, so the attached image is left out. Choose a model with vision (for example qwen2.5vl, gemma3 or llama3.2-vision in Ollama).`);
		return [];
	}
	const parts: vscode.LanguageModelDataPart[] = [];
	for (const image of images.slice(0, MAX_IMAGES)) {
		const bytes = await image.data();
		if (bytes.length > MAX_IMAGE_BYTES) {
			stream.warning(`An image larger than ${MAX_IMAGE_BYTES / 1024 / 1024} MB was left out.`);
			continue;
		}
		parts.push(vscode.LanguageModelDataPart.image(bytes, image.mimeType));
	}
	if (images.length > MAX_IMAGES) {
		stream.warning(`Only the first ${MAX_IMAGES} images were sent.`);
	}
	if (parts.length && request.model.vendor !== 'localcode') {
		stream.progress('Images are sent to the model as attached (Secret guard checks text only).');
	}
	return parts;
}

/** Files attached to the request that look like binaries. */
function attachedBinaries(request: vscode.ChatRequest): vscode.Uri[] {
	return request.references
		.map(r => r.value instanceof vscode.Uri ? r.value : r.value instanceof vscode.Location ? r.value.uri : undefined)
		.filter((u): u is vscode.Uri => !!u && looksBinary(u));
}

/** Stands in for a binary's bytes in the prompt; the model inspects it with the tools. */
function binaryNote(uri: vscode.Uri, size: number): string {
	const kb = size >= 1024 * 1024 ? `${(size / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(size / 1024))} KB`;
	return `Binary file ${displayPath(uri)} (${kb}) — inspect it with the reverse-engineering tools (start with localcode_binaryInfo); its bytes are not shown here.`;
}

/**
 * The editor whose file is sent as context when the user attached no file themselves, so questions
 * like "explain this" are about the code on screen. Only workspace files and untitled documents.
 */
function implicitActiveEditor(request: vscode.ChatRequest): vscode.TextEditor | undefined {
	if (request.references.some(r => r.value instanceof vscode.Uri || r.value instanceof vscode.Location)) {
		return undefined;
	}
	const editor = vscode.window.activeTextEditor;
	const scheme = editor?.document.uri.scheme;
	return scheme === 'file' || scheme === 'untitled' ? editor : undefined;
}

const MAX_CONTINUE_NUDGES = 2;

function continuePrompt(originalRequest: string): string {
	return `Continue working on my request: "${originalRequest}". If any part of it is not done yet, do it now with the tools. If everything is done, reply with a one-sentence summary of what you changed.`;
}

async function completenessCheckPrompt(originalRequest: string, editedFiles: ReadonlySet<string>): Promise<string> {
	const files: string[] = [];
	const images = [...editedFiles].filter(isImagePath);
	for (const name of editedFiles) {
		if (isImagePath(name)) {
			continue; // binary: listed by name below
		}
		try {
			const doc = await vscode.workspace.openTextDocument(resolveWorkspacePath(name));
			files.push(fileBlock(name, doc.getText()));
		} catch {
			// deleted or unreadable: skip
		}
	}
	return [
		`Check your work against my request: "${originalRequest}".`,
		'These are the files you changed, as they are now:',
		...files,
		...(images.length ? [`Images you generated and saved (binary, already done): ${images.join(', ')}`] : []),
		'Go through each part of the request and compare it with the files above. If any part is not done, fix it now with the tools. If every part is done, reply with exactly DONE.',
	].join('\n');
}

function isImagePath(path: string): boolean {
	return /\.(png|jpe?g|webp|gif)$/i.test(path);
}

/** The whole text when it is short, otherwise the lines around [start, end) with a margin. */
function excerptAround(text: string, start: number, end: number): string {
	if (text.length <= 6000) {
		return text;
	}
	const lines = text.split('\n');
	const firstLine = text.slice(0, start).split('\n').length - 1;
	const lastLine = text.slice(0, end).split('\n').length - 1;
	const from = Math.max(0, firstLine - 15);
	const to = Math.min(lines.length, lastLine + 16);
	return `[lines ${from + 1}-${to} of ${lines.length}]\n${lines.slice(from, to).join('\n')}`;
}

/** Workspace-relative paths of files whose full content is in the prompt. */
function attachedFiles(request: vscode.ChatRequest, includeActiveFile: boolean): string[] {
	const out: string[] = [];
	const active = includeActiveFile ? implicitActiveEditor(request) : undefined;
	if (active) {
		out.push(displayPath(active.document.uri));
	}
	for (const ref of request.references) {
		const v = ref.value;
		if (v instanceof vscode.Uri) {
			out.push(displayPath(v));
		} else if (v instanceof vscode.Location && v.range.isEmpty) {
			out.push(displayPath(v.uri));
		}
	}
	return out;
}

function fileBlock(name: string, content: string): string {
	const max = 24_000;
	const body = content.length > max ? content.slice(0, max) + '\n[... truncated]' : content;
	return `File: ${name}\n\`\`\`\n${body}\n\`\`\``;
}

function historyToMessages(context: vscode.ChatContext): vscode.LanguageModelChatMessage[] {
	const out: vscode.LanguageModelChatMessage[] = [];
	for (const turn of context.history.slice(-20)) {
		if (turn instanceof vscode.ChatRequestTurn) {
			out.push(vscode.LanguageModelChatMessage.User(turn.prompt));
		} else if (turn instanceof vscode.ChatResponseTurn) {
			const text = turn.response.map(p => (p instanceof vscode.ChatResponseMarkdownPart ? p.value.value : '')).join('').trim();
			if (text) {
				out.push(vscode.LanguageModelChatMessage.Assistant(text));
			}
		}
	}
	return out;
}

function titleFrom(ctx: vscode.ChatContext): string {
	const first = ctx.history.find(t => t instanceof vscode.ChatRequestTurn) as vscode.ChatRequestTurn | undefined;
	const words = (first?.prompt ?? 'New chat').replace(/\s+/g, ' ').trim().split(' ');
	return words.slice(0, 7).join(' ') + (words.length > 7 ? '…' : '');
}

/** Follow-up buttons for a response of the participant `participant`, from its result metadata. */
function followupsFor(participant: string, result: vscode.ChatResult): vscode.ChatFollowup[] {
	const info = (result.metadata ?? {}) as ChatResultInfo;
	const allowSolutions = vscode.workspace.getConfiguration('localcode').get<boolean>('learnMode.allowSolutions', true);
	// The core sends a follow-up for the default participant as plain text and ignores `command`,
	// so the command is part of the prompt ("/tests ...").
	return selectFollowups(info, allowSolutions).map(f => ({ label: f.label, prompt: f.prompt, participant }));
}

/** Starter prompts shown in an empty chat: links that send a common request. */
function starterPrompts(): vscode.MarkdownString {
	const link = (label: string, query: string) => `[${label}](command:workbench.action.chat.open?${encodeURIComponent(JSON.stringify({ query }))})`;
	const md = new vscode.MarkdownString(`Try: ${[
		link('Explain This File', '/explain'),
		link('Find Bugs', 'Find bugs in the current file and explain how to fix each one.'),
		link('Write Tests', '/tests'),
		link('Review My Changes', '/review'),
		link('Write a Commit Message', '/commit'),
	].join(' · ')}`);
	md.isTrusted = { enabledCommands: ['workbench.action.chat.open'] };
	return md;
}

function toAnswerSample(info: AnswerInfo): AnswerSample {
	const endpoint = info.model.endpoint;
	return {
		model: info.model.name,
		location: endpoint.shared ? { kind: 'shared', host: endpoint.shared.hostName } : endpoint.online ? { kind: 'online', provider: endpoint.label, paid: endpoint.online.paid } : { kind: 'local' },
		promptTokens: info.promptTokens,
		completionTokens: info.completionTokens,
		bytesSent: info.bytesSent,
		bytesReceived: info.bytesReceived,
		durationMs: info.durationMs,
	};
}

/** The workspace folder of the active file, else the first one. Undefined without a local folder. */
function workspaceFolderFor(active: vscode.TextEditor | undefined): string | undefined {
	const folder = (active && vscode.workspace.getWorkspaceFolder(active.document.uri)) || vscode.workspace.workspaceFolders?.[0];
	return folder?.uri.scheme === 'file' ? folder.uri.fsPath : undefined;
}

/**
 * `git diff <args>` for the folder `cwd` only (`-- .`, so a parent repository's other files are
 * left out), with external diff and text conversion programs and fsmonitor turned off. Reads at
 * most a little more than the diff cap and stops git there, so a huge diff is shortened instead
 * of failing. Undefined when git fails (no repository, no git, timeout) or is cancelled.
 */
function gitDiff(cwd: string, args: string[], token: vscode.CancellationToken): Promise<string | undefined> {
	return new Promise(resolve => {
		const child = cp.spawn('git', ['-c', 'core.fsmonitor=false', '--no-pager', 'diff', '--no-ext-diff', '--no-textconv', '--no-color', ...args, '--', '.'], { cwd, windowsHide: true });
		let out = '';
		let truncated = false;
		const finish = (value: string | undefined) => {
			clearTimeout(timer);
			sub.dispose();
			resolve(value);
		};
		const timer = setTimeout(() => { child.kill(); finish(out || undefined); }, 10_000);
		const sub = token.onCancellationRequested(() => { child.kill(); finish(undefined); });
		child.stdout.setEncoding('utf8');
		child.stdout.on('data', (chunk: string) => {
			out += chunk;
			if (out.length > MAX_DIFF_CHARS + 2_000 && !truncated) {
				truncated = true;
				child.kill();
			}
		});
		child.on('error', () => finish(undefined));
		child.on('close', code => finish(code === 0 || truncated ? out : undefined));
	});
}

/** The project's test framework and a few existing test files, for `/tests`. */
async function findTestSetup(folder: string): Promise<{ testFramework?: string; testFiles?: string[] }> {
	const root = vscode.Uri.file(folder);
	let dependencies: string[] = [];
	try {
		const pkg = JSON.parse(await readText(vscode.Uri.joinPath(root, 'package.json'))) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
		dependencies = [...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.devDependencies ?? {})];
	} catch {
		// no or invalid package.json
	}
	const pattern = new vscode.RelativePattern(root, '{**/*.test.*,**/*.spec.*,**/test_*.py,**/*_test.py,**/*_test.go,**/*Test.java,**/conftest.py,pytest.ini,Cargo.toml}');
	const found = await vscode.workspace.findFiles(pattern, '{**/node_modules/**,**/out/**,**/dist/**,**/.git/**}', 30);
	const names = found.map(u => displayPath(u));
	const testFiles = names.filter(n => !/(^|[\\/])(conftest\.py|pytest\.ini|Cargo\.toml)$/.test(n)).slice(0, 3);
	return { testFramework: detectTestFramework(dependencies, names), testFiles: testFiles.length ? testFiles : undefined };
}

function noModelsMessage(): string {
	return [
		'**No local models found.**',
		'',
		'LocalCode uses models running on this computer. To get started:',
		'1. Install [Ollama](https://ollama.com) or [LM Studio](https://lmstudio.ai) and start it.',
		'2. Download a model, for example: `ollama pull qwen2.5-coder:7b`',
		'3. Click **Retry** below. New models are also picked up automatically within 30 seconds.',
	].join('\n');
}

function friendlyError(message: string, model: string): string {
	if (/fetch failed|ECONNREFUSED|ENOTFOUND|network/i.test(message)) {
		return `Couldn't reach the server for ${model}. Make sure Ollama / LM Studio is still running.`;
	}
	if (/model .* not found|no such model|404/i.test(message)) {
		return `${model} isn't loaded on its server anymore. Pick another model or run "LocalCode: Refresh Local Models".`;
	}
	if (/out of memory|insufficient memory|requires more system memory/i.test(message)) {
		return `${model} ran out of memory. Close other apps, choose a smaller model, or lower Context Length in LocalCode Settings (\`localcode.contextLength\`).`;
	}
	if (/forcibly closed|wsarecv|connection reset|broken pipe|unexpected EOF|runner process|exit status|error was encountered while running the model/i.test(message)) {
		return `Ollama's process for ${model} stopped while answering. This usually means the computer ran out of memory: close other apps, choose a smaller model, or lower Context Length in LocalCode Settings (\`localcode.contextLength\`). If it keeps happening, restart Ollama or update it.`;
	}
	return message;
}
