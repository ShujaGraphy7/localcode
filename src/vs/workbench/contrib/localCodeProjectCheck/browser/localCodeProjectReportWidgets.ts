/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, clearNode, EventType } from '../../../../base/browser/dom.js';
import { renderIcon } from '../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { renderBadge, renderButton } from '../../localCodeSettings/browser/localCodeSettingsWidgets.js';
import { categoryLabel, IProjectFinding, IProjectInfo, ISnippet, runsWhenLabel, severityLabel } from '../common/localCodeProjectCheck.js';

/** What a finding card's buttons do. */
export interface IFindingActions {
	showCode(finding: IProjectFinding): unknown;
	explain(finding: IProjectFinding): unknown;
	fix(finding: IProjectFinding): unknown;
	ignore(finding: IProjectFinding, ignored: boolean): unknown;
	openUrl(url: string): unknown;
}

/**
 * Sets scan text that marks code with backticks (``Runs `npm test` ``): the marked parts become
 * `<code>` elements. Every piece is set with `textContent`, so markup in project text stays text.
 */
export function setTextWithCode(element: HTMLElement, text: string): HTMLElement {
	clearNode(element);
	text.split('`').forEach((part, index, parts) => {
		if (!part) {
			return;
		}
		// Odd parts are inside backticks, unless the last backtick has no partner.
		if (index % 2 === 1 && index < parts.length - 1) {
			append(element, $('code.lcpc-inline-code')).textContent = part;
		} else {
			element.appendChild(element.ownerDocument.createTextNode(index % 2 === 1 ? `\`${part}` : part));
		}
	});
	return element;
}

/** A severity pill ("Critical", "High", …). */
export function renderSeverityPill(container: HTMLElement, finding: IProjectFinding): HTMLElement {
	const pill = append(container, $(`span.lcpc-severity.lcpc-severity-${finding.severity}`));
	pill.textContent = severityLabel(finding.severity);
	return pill;
}

/**
 * A code snippet with line numbers and the matched part highlighted. Every piece of project text
 * is set with `textContent`, so markup in the code stays text.
 */
export function renderSnippet(container: HTMLElement, snippet: ISnippet): HTMLElement {
	const pre = append(container, $('pre.lcpc-snippet'));
	pre.setAttribute('aria-label', localize('lcpc.snippet.aria', "Code from line {0}", snippet.startLine));
	snippet.lines.forEach((text, index) => {
		const lineNumber = snippet.startLine + index;
		const line = append(pre, $('span.lcpc-snippet-line'));
		const number = append(line, $('span.lcpc-snippet-number'));
		number.setAttribute('aria-hidden', 'true');
		number.textContent = String(lineNumber);
		const code = append(line, $('span.lcpc-snippet-code'));
		const highlight = snippet.highlight;
		if (highlight && highlight.line === lineNumber) {
			line.classList.add('highlighted');
			const start = Math.max(0, Math.min(text.length, highlight.start));
			const end = Math.max(start, Math.min(text.length, highlight.end));
			append(code, $('span')).textContent = text.slice(0, start);
			append(code, $('mark.lcpc-snippet-match')).textContent = text.slice(start, end);
			append(code, $('span')).textContent = text.slice(end);
		} else {
			code.textContent = text;
		}
		pre.appendChild(pre.ownerDocument.createTextNode('\n'));
	});
	return pre;
}

function locationOf(finding: IProjectFinding): string | undefined {
	if (!finding.path) {
		return undefined;
	}
	return finding.line ? `${finding.path}:${finding.line}` : finding.path;
}

/** A labelled paragraph of a finding card (What / How it could harm / Fix). */
function renderDetail(container: HTMLElement, label: string, text: string): void {
	const row = append(container, $('.lcpc-detail'));
	append(row, $('span.lcpc-detail-label')).textContent = label;
	setTextWithCode(append(row, $('span.lcpc-detail-text')), text);
}

/** A finding of the report page: severity, title, location, snippet, explanation and actions. */
export function renderFindingCard(container: HTMLElement, store: DisposableStore, finding: IProjectFinding, actions: IFindingActions): HTMLElement {
	const card = append(container, $('article.lcpc-report-finding'));
	card.dataset.severity = finding.severity;
	card.classList.toggle('ignored', !!finding.ignored);

	const head = append(card, $('.lcpc-finding-head'));
	renderSeverityPill(head, finding);
	setTextWithCode(append(head, $('h4.lcpc-finding-title')), finding.title);
	renderBadge(head, categoryLabel(finding.category));
	if (finding.unverified) {
		renderBadge(head, localize('lcpc.aiUnverified', "AI Review, Unverified"), 'warn');
	}
	if (finding.isNew) {
		renderBadge(head, localize('lcpc.new', "New"), 'warn');
	}
	if (finding.ignored) {
		renderBadge(head, localize('lcpc.ignored', "Ignored"));
	}

	const meta = append(card, $('.lcpc-finding-meta'));
	const location = locationOf(finding);
	if (location) {
		if (finding.file) {
			const link = append(meta, $<HTMLButtonElement>('button.lcpc-location'));
			link.type = 'button';
			link.textContent = location;
			link.setAttribute('aria-label', localize('lcpc.location.aria', "Show Code at {0}", location));
			link.dataset.focusKey = `${finding.id}/location`;
			store.add(addDisposableListener(link, EventType.CLICK, () => actions.showCode(finding)));
		} else {
			append(meta, $('span.lcpc-finding-path')).textContent = location;
		}
	}
	const runs = runsWhenLabel(finding.runsWhen);
	if (runs) {
		const when = append(meta, $('span.lcpc-runs-when'));
		const icon = append(when, $('span'));
		icon.setAttribute('aria-hidden', 'true');
		icon.appendChild(renderIcon(Codicon.play));
		append(when, $('span')).textContent = runs;
	}

	if (finding.snippet && finding.snippet.lines.length) {
		renderSnippet(card, finding.snippet);
	}

	const details = append(card, $('.lcpc-details'));
	renderDetail(details, localize('lcpc.what', "What"), finding.what);
	renderDetail(details, localize('lcpc.how', "How It Could Harm"), finding.how);
	if (finding.fix) {
		renderDetail(details, localize('lcpc.fix', "Fix"), finding.fix);
	}

	const references = (finding.references ?? []).filter(reference => /^https?:\/\//i.test(reference.url));
	if (references.length) {
		const list = append(card, $('.lcpc-references'));
		for (const reference of references) {
			const link = append(list, $<HTMLButtonElement>('button.lcpc-location'));
			link.type = 'button';
			link.textContent = reference.label || reference.url;
			link.title = reference.url;
			store.add(addDisposableListener(link, EventType.CLICK, () => actions.openUrl(reference.url)));
		}
	}

	const buttons = append(card, $('.lcpc-buttons'));
	const keyed = (button: HTMLButtonElement, key: string) => { button.dataset.focusKey = `${finding.id}/${key}`; };
	if (finding.file) {
		keyed(renderButton(buttons, store, localize('lcpc.showCode', "Show Code"), { icon: Codicon.goToFile, ariaLabel: localize('lcpc.showCode.aria', "Show Code: {0}", finding.title) }, () => actions.showCode(finding)), 'show');
	}
	keyed(renderButton(buttons, store, localize('lcpc.explain', "Explain"), { icon: Codicon.commentDiscussion, ariaLabel: localize('lcpc.explain.aria', "Explain: {0}", finding.title) }, () => actions.explain(finding)), 'explain');
	if (finding.file) {
		keyed(renderButton(buttons, store, localize('lcpc.fixWithLocalCode', "Fix with LocalCode"), { icon: Codicon.sparkle, ariaLabel: localize('lcpc.fix.aria', "Fix with LocalCode: {0}", finding.title) }, () => actions.fix(finding)), 'fix');
	}
	keyed(renderButton(buttons, store, finding.ignored ? localize('lcpc.restore', "Restore") : localize('lcpc.ignore', "Ignore"), { icon: finding.ignored ? Codicon.eye : Codicon.eyeClosed, ariaLabel: finding.ignored ? localize('lcpc.restore.aria', "Restore: {0}", finding.title) : localize('lcpc.ignore.aria', "Ignore: {0}", finding.title) }, () => actions.ignore(finding, !finding.ignored)), 'ignore');
	return card;
}

/** A horizontal bar of the project's languages by file count, with a legend. */
export function renderLanguageBar(container: HTMLElement, languages: IProjectInfo['languages']): void {
	const total = languages.reduce((sum, language) => sum + language.files, 0);
	if (total <= 0) {
		return;
	}
	const shown = [...languages].sort((a, b) => b.files - a.files).slice(0, 6);
	const bar = append(container, $('.lcpc-language-bar'));
	bar.setAttribute('role', 'img');
	bar.setAttribute('aria-label', shown.map(language => localize('lcpc.languageShare', "{0}: {1} files", language.name, language.files)).join(', '));
	const legend = append(container, $('.lcpc-language-legend'));
	shown.forEach((language, index) => {
		const segment = append(bar, $(`span.lcpc-language-segment.lcpc-language-${index}`));
		segment.style.flexGrow = String(language.files);
		const item = append(legend, $('span.lcpc-language-item'));
		append(item, $(`span.lcpc-language-swatch.lcpc-language-${index}`)).setAttribute('aria-hidden', 'true');
		append(item, $('span')).textContent = localize('lcpc.languageLegend', "{0} {1}%", language.name, Math.round(language.files / total * 100));
	});
}
