/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Pure helpers for the chat slash commands, follow-ups and the answer info line (no vscode import).

import { TOUR_SECTIONS } from './project/tour';
import { reTaskInstruction } from './reMode';

/** Chat slash commands with a task-specific prompt (`/learn` is a mode, not listed here). */
export type SlashCommand = 'explain' | 'fix' | 'tests' | 'doc' | 'review' | 'simplify' | 'commit' | 're' | 'scan' | 'tour';

const SLASH_COMMANDS: readonly SlashCommand[] = ['explain', 'fix', 'tests', 'doc', 'review', 'simplify', 'commit', 're', 'scan', 'tour'];

/** True for the commands built by {@link slashCommandPrompt}. */
export function isSlashCommand(command: string | undefined): command is SlashCommand {
	return !!command && (SLASH_COMMANDS as readonly string[]).includes(command);
}

/** Commands that only answer: they never edit files, even in edit or agent mode. */
export function isAnswerOnlyCommand(command: SlashCommand): boolean {
	return command === 'explain' || command === 'review' || command === 'commit' || command === 're' || command === 'tour';
}

/** What a slash command prompt is built from. */
export interface SlashCommandContext {
	/** What the user typed after the command (may be empty). */
	readonly userText: string;
	/** The edit and create file tools are available. */
	readonly canEdit: boolean;
	/** Learn mode: give hints instead of writing the code. */
	readonly learn: boolean;
	/** The user selected code in the editor (or attached a selection). */
	readonly hasSelection: boolean;
	/** Uncommitted (`/review`) or staged (`/commit`) changes, already capped. */
	readonly diff?: string;
	/** Security scan results, for `/scan`. */
	readonly findings?: string;
	/** Test framework the project uses, for `/tests`. */
	readonly testFramework?: string;
	/** A few existing test files, for `/tests` (names and location to follow). */
	readonly testFiles?: readonly string[];
	/** The project's facts, tree, README and key files, already marked as untrusted, for `/tour`. */
	readonly tour?: string;
}

/**
 * The task instruction for a slash command, combined with the user's text. It is short and
 * concrete because small local models follow short, specific instructions best. The active file
 * and selection are added by the caller.
 */
export function slashCommandPrompt(command: SlashCommand, ctx: SlashCommandContext): string {
	const target = ctx.hasSelection ? 'the selected code' : 'the code in the current file';
	const lines = ctx.learn ? learnInstruction(command, target, ctx) : taskInstruction(command, target, ctx);
	const text = ctx.userText.trim();
	if (text) {
		lines.push(`Extra request from me: ${text}`);
	}
	if (ctx.diff) {
		lines.push(command === 'commit' ? 'The changes:' : 'Uncommitted changes (git diff):', '```diff', ctx.diff, '```');
	}
	return lines.join('\n');
}

function taskInstruction(command: SlashCommand, target: string, ctx: SlashCommandContext): string[] {
	switch (command) {
		case 'explain':
			return [
				`Explain ${target}.`,
				'Start with one sentence on what it does. Then walk through the important parts in order, in short bullet points. Mention anything surprising or risky. Do not rewrite the code. Use Markdown, not JSON.',
			];
		case 'fix':
			return [
				`Find and fix the bugs in ${target}.`,
				'First say in one or two sentences what is wrong and why.',
				ctx.canEdit
					? 'Then fix it in the file with the edit tool. Change only what the fix needs.'
					: 'Then show the fixed code in one fenced code block. Change only what the fix needs.',
				'If you find no bug, say so and do not change anything.',
			];
		case 'tests':
			return [
				`Write unit tests for ${target}.`,
				ctx.testFramework ? `The project uses ${ctx.testFramework}; use it and follow the style of the existing tests.` : 'Use the test framework the project already uses, if you can see one; otherwise use the standard one for the language.',
				...(ctx.testFiles?.length ? [`Existing test files: ${ctx.testFiles.join(', ')}. Put the new tests next to them with the same naming.`] : []),
				'Cover the normal case, edge cases (empty, zero, large input) and one error case. Keep each test small and give it a clear name.',
				ctx.canEdit
					? 'Add the tests to the existing test file for this code with the edit tool, or create a new test file with the create tool. Then list the tests in one sentence.'
					: 'Show the complete test file in one fenced code block, with its file name above it.',
			];
		case 'doc':
			return [
				`Add documentation comments to ${target}.`,
				'Use the comment style of the language (JSDoc, docstrings, ...). Document every function, class and public field: what it does, parameters, return value and errors. Keep each comment short. Do not change the code itself.',
				ctx.canEdit ? 'Add the comments in the file with the edit tool.' : 'Show the code with the comments in one fenced code block.',
			];
		case 'review':
			return [
				ctx.diff ? 'Review my uncommitted changes below.' : `Review ${target}.`,
				'List concrete problems only, most important first: bugs, missed edge cases, security issues, unclear names, duplicated code. For each, give the file and line, the problem, and a one-line suggestion. If the code looks good, say so. Do not rewrite whole files.',
				'Answer as a short Markdown bullet list in plain language, not JSON.',
			];
		case 'simplify':
			return [
				`Simplify ${target} without changing what it does.`,
				'Remove duplication and dead code, use clearer names and simpler control flow. Keep the public names and behavior the same.',
				ctx.canEdit ? 'Make the changes in the file with the edit tool, then summarize them in one or two sentences.' : 'Show the simplified code in one fenced code block, then summarize the changes in one or two sentences.',
			];
		case 're':
			return reTaskInstruction(false);
		case 'scan':
			return [
				'Here are the results of a security scan of my project.',
				ctx.findings ?? '(no results)',
				'Explain the most important findings first, in plain language: what the problem is, why it matters, and how to fix it. Group repeated findings. Say which ones may be false positives.',
				ctx.canEdit ? 'Then fix the high-severity findings with the edit tool, one at a time, changing only what each fix needs, and summarize what you changed.' : 'Show the fix for each high-severity finding as a short code block.',
			];
		case 'tour':
			return [
				'Give me a tour of this project, for someone who has just opened it for the first time.',
				`Use exactly these sections as Markdown headings, in this order: ${TOUR_SECTIONS.join(', ')}.`,
				'Keep it short and concrete. Name real files and folders from the project context below, and say so when you are guessing. Do not invent files. Answer in Markdown, not JSON.',
				ctx.tour ?? NO_TOUR_CONTEXT,
			];
		case 'commit':
			return [
				'Write a git commit message for the changes below.',
				`Format: a subject line of at most ${COMMIT_SUBJECT_MAX} characters in the imperative mood (for example "Add login form validation"), a blank line, then a body of one to three short lines on what changed and why.`,
				'Reply with only the commit message inside one ```text fenced block.',
			];
	}
}

/** Learn mode: every command becomes guidance, so the student writes the code. */
function learnInstruction(command: SlashCommand, target: string, ctx: SlashCommandContext): string[] {
	const noCode = 'Do not write the finished code for me.';
	switch (command) {
		case 'explain':
			return [`Explain ${target} step by step so that I understand it. Ask me one short question at the end to check my understanding.`];
		case 'fix':
			return [`Help me find the bug in ${target} myself. Point me to the area where the problem is and give me a hint about what is wrong. ${noCode}`];
		case 'tests':
			return [
				`Help me write tests for ${target}. Tell me which cases are worth testing (normal, edge and error cases) and show the shape of one test without the assertions filled in. ${noCode}`,
				...(ctx.testFramework ? [`The project uses ${ctx.testFramework}.`] : []),
			];
		case 'doc':
			return [`Help me document ${target}. Tell me what a good comment for each function should say and show the comment format for the language. Let me write the comments.`];
		case 'review':
			return [`${ctx.diff ? 'Review my uncommitted changes below' : `Review ${target}`} like a teacher. Point out the problems as hints or questions so I can find and fix them myself. ${noCode}`];
		case 'simplify':
			return [`Help me simplify ${target}. Point out what could be simpler and why, as hints. ${noCode}`];
		case 're':
			return reTaskInstruction(true);
		case 'scan':
			return [`Here are the results of a security scan of my project:\n${ctx.findings ?? '(no results)'}\nTeach me about the most important ones: what kind of vulnerability each is and how attackers use it, then give me hints so I can fix them myself. ${noCode}`];
		case 'tour':
			return [
				'Give me a guided tour of this project like a teacher, so I learn how it works by exploring it myself.',
				`Use these sections as Markdown headings, in this order: ${TOUR_SECTIONS.join(', ')}.`,
				'In each section, point me to the files to open and what to look for in them instead of explaining every detail. Name only real files from the project context below. End with one short question that checks my understanding.',
				ctx.tour ?? NO_TOUR_CONTEXT,
			];
		case 'commit':
			return ['Help me write a good commit message for the changes below. Explain what a good subject line and body look like and what these changes are about, then let me write it.'];
	}
}

/** Shown to the model when `/tour` could not read the project. */
const NO_TOUR_CONTEXT = 'No project files could be read (no folder is open). Say so, and explain what you can from the open file.';

/** Longest commit subject line. */
export const COMMIT_SUBJECT_MAX = 72;

/**
 * Cleans a model's commit message reply: takes the fenced block if there is one, drops labels
 * like "Commit message:", and shortens a subject longer than {@link COMMIT_SUBJECT_MAX} at a word.
 */
export function formatCommitMessage(reply: string): string {
	const fenced = /```[\w-]*\n(?<body>[\s\S]*?)```/.exec(reply)?.groups?.body ?? reply;
	const lines = fenced.replace(/\r\n/g, '\n').trim().split('\n');
	while (lines.length && /^\s*(commit message|subject)\s*:?\s*$/i.test(lines[0])) {
		lines.shift();
	}
	if (!lines.length) {
		return '';
	}
	let subject = lines[0].replace(/^\s*(commit message|subject)\s*:\s*/i, '').replace(/^["'`]|["'`]$/g, '').trim();
	if (subject.length > COMMIT_SUBJECT_MAX) {
		const cut = subject.slice(0, COMMIT_SUBJECT_MAX + 1);
		const space = cut.lastIndexOf(' ');
		subject = (space > 20 ? cut.slice(0, space) : cut.slice(0, COMMIT_SUBJECT_MAX)).trim();
	}
	const body = lines.slice(1).join('\n').trim();
	return body ? `${subject}\n\n${body}` : subject;
}

/** Largest diff sent to the model for `/review` and `/commit`. */
export const MAX_DIFF_CHARS = 30_000;

/** Shortens a diff to `max` characters at a line break, with a note that it was cut. */
export function capDiff(diff: string, max = MAX_DIFF_CHARS): string {
	if (diff.length <= max) {
		return diff;
	}
	const cut = diff.slice(0, max);
	const lineEnd = cut.lastIndexOf('\n');
	return `${lineEnd > 0 ? cut.slice(0, lineEnd) : cut}\n[... diff truncated]`;
}

/**
 * The test framework a project uses, from its package.json dependency names and the names of
 * files in the workspace. Undefined when nothing is recognized.
 */
export function detectTestFramework(dependencies: readonly string[], fileNames: readonly string[]): string | undefined {
	const deps = new Set(dependencies);
	for (const [dep, name] of [['vitest', 'Vitest'], ['jest', 'Jest'], ['mocha', 'Mocha'], ['jasmine', 'Jasmine'], ['@playwright/test', 'Playwright Test'], ['ava', 'AVA']] as const) {
		if (deps.has(dep)) {
			return name;
		}
	}
	const base = (f: string) => f.split(/[\\/]/).pop() ?? f;
	if (fileNames.some(f => /^(pytest\.ini|conftest\.py)$/.test(base(f)) || /^test_.*\.py$|_test\.py$/.test(base(f)))) {
		return 'pytest';
	}
	if (fileNames.some(f => /_test\.go$/.test(f))) {
		return 'Go testing (go test)';
	}
	if (fileNames.some(f => base(f) === 'Cargo.toml')) {
		return 'Rust built-in tests (cargo test)';
	}
	if (fileNames.some(f => /Test\.java$/.test(f))) {
		return 'JUnit';
	}
	return undefined;
}

// ---- follow-ups ---------------------------------------------------------------------------------

/** What a chat response did, stored in `ChatResult.metadata` and read back for follow-ups. */
export interface ChatResultInfo {
	readonly mode?: string;
	readonly command?: string;
	readonly editedFiles?: readonly string[];
	readonly learn?: boolean;
	/** The model call failed. */
	readonly failed?: boolean;
	/** The run stopped early (step limit or cancelled). */
	readonly stopped?: boolean;
}

/** A follow-up button: label and the message it sends (a leading `/command` selects the command). */
export interface FollowupSuggestion {
	readonly label: string;
	readonly prompt: string;
}

/**
 * The 2-4 follow-up buttons for a response. In Learn mode they continue the tutoring; after edits
 * they offer tests, a review and an explanation; after an explanation, more detail, tests and bugs.
 */
export function selectFollowups(info: ChatResultInfo, allowSolutions: boolean): FollowupSuggestion[] {
	if (info.learn) {
		return [
			{ label: 'Give Me Another Hint', prompt: '/learn Give me another hint.' },
			{ label: 'Check My Solution', prompt: '/learn Check my solution in the current file and tell me what is still wrong, as hints.' },
			...(allowSolutions ? [{ label: 'Show the Solution', prompt: '/learn I give up. Show me the full solution and explain it.' }] : []),
		];
	}
	if (info.failed || info.stopped) {
		return info.mode === 'agent' || info.mode === 'edit' ? [{ label: 'Continue', prompt: 'Continue' }] : [];
	}
	if (info.command === 'commit') {
		return [];
	}
	if (info.editedFiles?.length) {
		return [
			{ label: 'Write Tests', prompt: '/tests Write tests for the changes you just made.' },
			{ label: 'Review the Changes', prompt: '/review' },
			{ label: 'Explain the Changes', prompt: 'Explain the changes you just made.' },
		];
	}
	if (info.command === 'tests') {
		return [{ label: 'Review the Changes', prompt: '/review' }];
	}
	return [
		{ label: 'Explain in More Detail', prompt: '/explain Explain it in more detail, step by step.' },
		{ label: 'Write Tests', prompt: '/tests' },
		{ label: 'Find Bugs', prompt: 'Find bugs in this code and explain how to fix each one.' },
	];
}

// ---- answer info line ---------------------------------------------------------------------------

/** Where a model ran. */
export type AnswerLocation =
	| { readonly kind: 'local' }
	| { readonly kind: 'shared'; readonly host: string }
	| { readonly kind: 'online'; readonly provider: string; /** On the user's own API key, billed to them. */ readonly paid?: boolean };

/** One answered model call. */
export interface AnswerSample {
	readonly model: string;
	readonly location: AnswerLocation;
	readonly promptTokens?: number;
	readonly completionTokens?: number;
	readonly bytesSent?: number;
	readonly bytesReceived?: number;
	readonly durationMs: number;
}

/**
 * The subtle line under a chat answer, e.g. `qwen2.5-coder:14b · this computer · 12 s · 1.2k tokens`.
 * Sums time, tokens and online data over all model calls of the request and names the last model,
 * with "+N more" when several models answered. Undefined when no model answered.
 */
export function formatAnswerInfo(samples: readonly AnswerSample[]): string | undefined {
	const last = samples.at(-1);
	if (!last) {
		return undefined;
	}
	const otherModels = new Set(samples.map(s => s.model));
	otherModels.delete(last.model);
	const parts = [last.model + (otherModels.size ? ` +${otherModels.size} more` : ''), locationLabel(last.location)];
	parts.push(formatDuration(samples.reduce((sum, s) => sum + s.durationMs, 0)));
	const tokens = samples.reduce((sum, s) => sum + (s.promptTokens ?? 0) + (s.completionTokens ?? 0), 0);
	if (tokens > 0) {
		parts.push(`${formatCount(tokens)} tokens`);
	}
	const online = samples.filter(s => s.location.kind === 'online');
	const bytes = online.reduce((sum, s) => sum + (s.bytesSent ?? 0) + (s.bytesReceived ?? 0), 0);
	if (bytes > 0) {
		parts.push(formatBytes(bytes));
	}
	return parts.join(' · ');
}

function locationLabel(location: AnswerLocation): string {
	switch (location.kind) {
		case 'local': return 'this computer';
		case 'shared': return `shared from ${location.host}`;
		case 'online': return location.paid ? `${location.provider} (your API key, paid)` : `${location.provider} (online)`;
	}
}

function formatDuration(ms: number): string {
	const seconds = ms / 1000;
	if (seconds < 10) {
		return `${Math.max(0.1, Math.round(seconds * 10) / 10)} s`;
	}
	if (seconds < 60) {
		return `${Math.round(seconds)} s`;
	}
	const rounded = Math.round(seconds);
	const rest = rounded % 60;
	return `${Math.floor(rounded / 60)} min${rest ? ` ${rest} s` : ''}`;
}

function formatCount(n: number): string {
	if (n < 1000) {
		return String(n);
	}
	const k = n / 1000;
	return `${k < 100 ? String(Math.round(k * 10) / 10) : String(Math.round(k))}k`;
}

function formatBytes(bytes: number): string {
	if (bytes < 1024) {
		return `${bytes} B`;
	}
	if (bytes < 1024 * 1024) {
		return `${Math.round(bytes / 1024)} KB`;
	}
	return `${Math.round(bytes / (1024 * 1024) * 10) / 10} MB`;
}
