/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, EventType } from '../../../../../base/browser/dom.js';
import { AppResourcePath, FileAccess } from '../../../../../base/common/network.js';
import { language } from '../../../../../base/common/platform.js';
import { localize } from '../../../../../nls.js';
import { ConfigurationTarget } from '../../../../../platform/configuration/common/configuration.js';
import { LOCAL_CODE_EXPLANATION_LANGUAGES } from '../../common/localCodeOnboarding.js';
import { ILocalCodeOnboardingStep, IOnboardingStepContext, LocalCodeOnboardingStepId } from './stepContext.js';
import { IOnboardingChoice, renderRadioGroup, renderSection } from './stepWidgets.js';

function languageLabel(value: string): string {
	switch (value) {
		case 'English': return localize('lco.language.english', "English");
		case 'Urdu': return localize('lco.language.urdu', "Urdu");
		case 'Hindi': return localize('lco.language.hindi', "Hindi");
		case 'Bengali': return localize('lco.language.bengali', "Bengali");
		case 'Arabic': return localize('lco.language.arabic', "Arabic");
		case 'Spanish': return localize('lco.language.spanish', "Spanish");
		case 'Portuguese': return localize('lco.language.portuguese', "Portuguese");
		case 'French': return localize('lco.language.french', "French");
		case 'Indonesian': return localize('lco.language.indonesian', "Indonesian");
		case 'Turkish': return localize('lco.language.turkish', "Turkish");
		case 'Chinese': return localize('lco.language.chinese', "Chinese");
		default: return value;
	}
}

/** Each language's own name (autonym), shown under the label. */
const AUTONYMS: Readonly<Record<string, string>> = {
	English: 'English', Urdu: 'اردو', Hindi: 'हिन्दी', Bengali: 'বাংলা', Arabic: 'العربية',
	Spanish: 'Español', Portuguese: 'Português', French: 'Français', Indonesian: 'Bahasa Indonesia', Turkish: 'Türkçe', Chinese: '中文',
};

/** BCP 47 codes of the autonyms, so each gets a font that renders its script well. */
const AUTONYM_LANGS: Readonly<Record<string, string>> = {
	English: 'en', Urdu: 'ur', Hindi: 'hi', Bengali: 'bn', Arabic: 'ar',
	Spanish: 'es', Portuguese: 'pt', French: 'fr', Indonesian: 'id', Turkish: 'tr', Chinese: 'zh',
};

function displayLanguageName(): string {
	try {
		return new Intl.DisplayNames([language], { type: 'language' }).of(language) ?? language;
	} catch {
		return language;
	}
}

/** Step 1: welcome and the language of AI explanations. */
export const welcomeStep: ILocalCodeOnboardingStep = {
	id: LocalCodeOnboardingStepId.Welcome,
	needsBackend: false,
	title: () => localize('lco.welcome.title', "Welcome to LocalCode"),
	subtitle: backendState => backendState.kind === 'unavailable'
		? localize('lco.welcome.subtitleUnavailable', "Free AI coding that runs on your own computer. You can change these choices later in Settings.")
		: localize('lco.welcome.subtitle', "Free AI coding that runs on your own computer. Every choice applies right away, and you can change it later in Settings."),
	render(container: HTMLElement, context: IOnboardingStepContext): void {
		renderSection(container, localize('lco.language.label', "Explanation Language"), localize('lco.language.hint', "The language LocalCode AI uses to explain code and answer your questions."));
		const choices: IOnboardingChoice<string>[] = LOCAL_CODE_EXPLANATION_LANGUAGES.map(value => value === 'auto'
			? { value, label: localize('lco.language.auto', "Auto"), description: localize('lco.language.autoDescription', "Display language: {0}", displayLanguageName()) }
			: { value, label: languageLabel(value), description: AUTONYMS[value], descriptionLang: AUTONYM_LANGS[value] });
		renderRadioGroup(container, context, {
			kind: 'card',
			className: 'lco-language-grid',
			ariaLabel: localize('lco.language.aria', "Explanation language"),
			choices,
			selected: context.settings.explanationLanguage,
			onSelect: explanationLanguage => context.applySettings({ explanationLanguage }),
		});
	},
};

/** A theme offered in the theme step. */
interface ILocalCodeThemeOption {
	readonly id: string;
	readonly label: string;
	/** The theme's `settingsId`. */
	readonly themeId: string;
	readonly preview: AppResourcePath;
}


function themeOptions(): ILocalCodeThemeOption[] {
	return [
		{ id: 'localcode-dark', label: localize('lco.theme.localcodeDark', "LocalCode Dark"), themeId: 'LocalCode Dark', preview: 'vs/workbench/contrib/localCodeOnboarding/browser/media/theme-preview-localcode-dark.svg' },
		{ id: 'localcode-light', label: localize('lco.theme.localcodeLight', "LocalCode Light"), themeId: 'LocalCode Light', preview: 'vs/workbench/contrib/localCodeOnboarding/browser/media/theme-preview-localcode-light.svg' },
		{ id: 'dark-2026', label: localize('lco.theme.dark2026', "Dark 2026"), themeId: 'Dark 2026', preview: 'vs/workbench/contrib/welcomeOnboarding/browser/media/theme-preview-dark-2026.svg' },
		{ id: 'light-2026', label: localize('lco.theme.light2026', "Light 2026"), themeId: 'Light 2026', preview: 'vs/workbench/contrib/welcomeOnboarding/browser/media/theme-preview-light-2026.svg' },
		{ id: 'hc-dark', label: localize('lco.theme.hcDark', "Dark High Contrast"), themeId: 'Default High Contrast', preview: 'vs/workbench/contrib/welcomeOnboarding/browser/media/theme-preview-hc-dark.svg' },
		{ id: 'hc-light', label: localize('lco.theme.hcLight', "Light High Contrast"), themeId: 'Default High Contrast Light', preview: 'vs/workbench/contrib/welcomeOnboarding/browser/media/theme-preview-hc-light.svg' },
	];
}

async function selectTheme(context: IOnboardingStepContext, theme: ILocalCodeThemeOption): Promise<void> {
	const themeService = context.services.themeService;
	const allThemes = await themeService.getColorThemes();
	const match = allThemes.find(t => t.settingsId === theme.themeId);
	if (match) {
		await themeService.setColorTheme(match.id, ConfigurationTarget.USER);
	}
}

/** Step 2: color theme, applied live. */
export const themeStep: ILocalCodeOnboardingStep = {
	id: LocalCodeOnboardingStepId.Theme,
	needsBackend: false,
	title: () => localize('lco.theme.title', "Choose a Theme"),
	subtitle: () => localize('lco.theme.subtitle', "Pick a look. More themes are in the Extensions view."),
	render(container: HTMLElement, context: IOnboardingStepContext): void {
		const installed = context.session.installedThemes;
		const themes = themeOptions().filter(theme => !installed?.size || installed.has(theme.themeId));
		const currentThemeId = context.services.themeService.getColorTheme().settingsId;

		const grid = append(container, $('.lco-theme-grid'));
		grid.setAttribute('role', 'radiogroup');
		grid.setAttribute('aria-label', localize('lco.theme.aria', "Color theme"));

		const cards: HTMLElement[] = [];
		themes.forEach((theme, index) => {
			const card = context.registerFocusable(append(grid, $('div.lco-theme-card')));
			cards.push(card);
			card.setAttribute('role', 'radio');
			card.setAttribute('aria-label', theme.label);
			const selected = theme.themeId === currentThemeId;
			card.setAttribute('aria-checked', String(selected));
			card.classList.toggle('selected', selected);

			const preview = append(card, $('div.lco-theme-preview'));
			const img = append(preview, $<HTMLImageElement>('img.lco-theme-preview-img'));
			img.alt = '';
			img.src = FileAccess.asBrowserUri(theme.preview).toString(true);
			append(card, $('div.lco-theme-label')).textContent = theme.label;

			context.store.add(addDisposableListener(card, EventType.CLICK, () => {
				cards.forEach((other, otherIndex) => {
					other.classList.toggle('selected', otherIndex === index);
					other.setAttribute('aria-checked', String(otherIndex === index));
					other.setAttribute('tabindex', otherIndex === index ? '0' : '-1');
				});
				void selectTheme(context, theme);
				context.alert(localize('lco.theme.selected.alert', "{0} theme selected", theme.label));
			}));
			context.store.add(addDisposableListener(card, EventType.KEY_DOWN, (e: KeyboardEvent) => {
				if (e.key === 'Enter' || e.key === ' ') {
					e.preventDefault();
					card.click();
				}
			}));
		});
		const selectedIndex = themes.findIndex(theme => theme.themeId === currentThemeId);
		context.setupRadioGroup(cards, Math.max(0, selectedIndex));
	},
};
