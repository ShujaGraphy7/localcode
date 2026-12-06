/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** Language names by primary language code of the editor's display language. */
const LANGUAGE_BY_CODE: Readonly<Record<string, string>> = {
	en: 'English',
	ur: 'Urdu',
	hi: 'Hindi',
	bn: 'Bengali',
	ar: 'Arabic',
	es: 'Spanish',
	pt: 'Portuguese',
	fr: 'French',
	id: 'Indonesian',
	tr: 'Turkish',
	zh: 'Chinese',
	de: 'German',
	it: 'Italian',
	ja: 'Japanese',
	ko: 'Korean',
	ru: 'Russian',
	pl: 'Polish',
	cs: 'Czech',
	hu: 'Hungarian',
	fa: 'Persian',
	ms: 'Malay',
	vi: 'Vietnamese',
	th: 'Thai',
	uk: 'Ukrainian',
	sw: 'Swahili',
};

/**
 * The language name for an editor display language code such as `ur`, `pt-br` or `zh-cn`, or
 * undefined when it is unknown.
 */
export function languageForDisplayCode(displayLanguage: string): string | undefined {
	const primary = displayLanguage.trim().toLowerCase().split(/[-_]/)[0];
	return LANGUAGE_BY_CODE[primary];
}

/**
 * The language explanations should be written in: the `localcode.explanationLanguage` setting, or
 * for `auto` the editor's display language. Falls back to English.
 */
export function explanationLanguage(setting: string, displayLanguage: string): string {
	const chosen = setting.trim();
	if (chosen && chosen.toLowerCase() !== 'auto') {
		return chosen;
	}
	return languageForDisplayCode(displayLanguage) ?? 'English';
}

/**
 * A system prompt line asking for explanations in the chosen language, or undefined for English
 * (the models' default, so no instruction is needed).
 */
export function languageInstruction(setting: string, displayLanguage: string): string | undefined {
	const language = explanationLanguage(setting, displayLanguage);
	if (language.toLowerCase() === 'english') {
		return undefined;
	}
	return `Write your explanations in ${language}. Keep code, identifiers, file names, commands, settings and error messages in English.`;
}
