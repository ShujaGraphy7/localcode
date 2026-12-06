/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Fill-in-the-middle prompt templates for common local code models. Used when the
 * runtime can't do FIM natively (OpenAI-compatible servers, or Ollama models whose
 * template lacks `suffix` support).
 */

export interface FimTemplate {
	readonly id: string;
	build(prefix: string, suffix: string): string;
	readonly stop: readonly string[];
}

const deepseek: FimTemplate = {
	id: 'deepseek',
	build: (p, s) => `<｜fim▁begin｜>${p}<｜fim▁hole｜>${s}<｜fim▁end｜>`,
	stop: ['<｜fim▁begin｜>', '<｜fim▁hole｜>', '<｜fim▁end｜>', '<|EOT|>', '<｜end▁of▁sentence｜>'],
};

const starcoderStyle: FimTemplate = {
	id: 'starcoder',
	build: (p, s) => `<fim_prefix>${p}<fim_suffix>${s}<fim_middle>`,
	stop: ['<fim_prefix>', '<fim_suffix>', '<fim_middle>', '<|endoftext|>', '<file_sep>'],
};

const qwen: FimTemplate = {
	id: 'qwen',
	build: (p, s) => `<|fim_prefix|>${p}<|fim_suffix|>${s}<|fim_middle|>`,
	stop: ['<|fim_prefix|>', '<|fim_suffix|>', '<|fim_middle|>', '<|endoftext|>', '<|file_sep|>', '<|im_end|>'],
};

const codellama: FimTemplate = {
	id: 'codellama',
	build: (p, s) => `<PRE> ${p} <SUF>${s} <MID>`,
	stop: ['<PRE>', '<SUF>', '<MID>', '<EOT>'],
};

const codestral: FimTemplate = {
	id: 'codestral',
	build: (p, s) => `[SUFFIX]${s}[PREFIX]${p}`,
	stop: ['[PREFIX]', '[SUFFIX]', '</s>'],
};

/** Picks a template from the model name/family; `undefined` if the model isn't a known FIM model. */
export function fimTemplateFor(modelName: string, family?: string): FimTemplate | undefined {
	const n = `${modelName} ${family ?? ''}`.toLowerCase();
	if (n.includes('deepseek')) {
		return deepseek;
	}
	if (n.includes('qwen') && n.includes('coder')) {
		return qwen;
	}
	if (n.includes('starcoder') || n.includes('stable-code') || n.includes('granite-code')) {
		return starcoderStyle;
	}
	if (n.includes('codestral')) {
		return codestral;
	}
	if (n.includes('codellama') || n.includes('code-llama')) {
		return codellama;
	}
	if (n.includes('codegemma')) {
		return { id: 'codegemma', build: (p, s) => `<|fim_prefix|>${p}<|fim_suffix|>${s}<|fim_middle|>`, stop: ['<|fim_prefix|>', '<|fim_suffix|>', '<|fim_middle|>', '<|file_separator|>'] };
	}
	return undefined;
}

/** Heuristic ranking for choosing a default autocomplete model (higher is better). */
export function autocompleteScore(modelName: string, family?: string, parameterSize?: string): number {
	const n = modelName.toLowerCase();
	if (!fimTemplateFor(modelName, family)) {
		return 0;
	}
	let score = 10;
	if (n.includes('qwen2.5-coder') || n.includes('qwen3-coder')) {
		score += 5;
	}
	if (n.includes('deepseek-coder')) {
		score += 4;
	}
	if (n.includes('instruct') || n.includes('chat')) {
		score -= 3; // base models are better at FIM
	}
	const b = parseParamBillions(parameterSize, modelName);
	if (b !== undefined) {
		score += b <= 3 ? 3 : b <= 8 ? 2 : 0; // small = fast, which matters most for Tab
	}
	return score;
}

/** Parses "14.8B" / "163.04M" (Ollama) or a `:7b` / `-1.5b` name suffix into billions of parameters. */
export function parseParamBillions(parameterSize: string | undefined, modelName: string): number | undefined {
	const m = /(\d+(?:\.\d+)?)\s*([bm])\b/i.exec(parameterSize ?? '') ?? /(?:^|[:\-_ ])(\d+(?:\.\d+)?)([bm])\b/i.exec(modelName);
	if (!m) {
		return undefined;
	}
	const v = parseFloat(m[1]);
	return m[2].toLowerCase() === 'm' ? v / 1000 : v;
}

/** Trims a raw completion: strips stop tokens and stops at the overlap with the suffix. */
export function cleanFimCompletion(text: string, suffix: string, stop: readonly string[]): string {
	let out = text;
	for (const s of stop) {
		const i = out.indexOf(s);
		if (i >= 0) {
			out = out.slice(0, i);
		}
	}
	const firstSuffixLine = suffix.split('\n').find(l => l.trim().length > 0)?.trim();
	if (firstSuffixLine && firstSuffixLine.length > 3) {
		const lines = out.split('\n');
		const hit = lines.findIndex((l, idx) => idx > 0 && l.trim() === firstSuffixLine);
		if (hit > 0) {
			out = lines.slice(0, hit).join('\n');
		}
	}
	return out.replace(/\s+$/, m => (m.includes('\n') ? '' : m));
}
