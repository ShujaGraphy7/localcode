/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, clearNode, EventType, getActiveWindow } from '../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../base/browser/keyboardEvent.js';
import { renderIcon } from '../../../../base/browser/ui/iconLabel/iconLabels.js';
import { disposableTimeout } from '../../../../base/common/async.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { KeyCode } from '../../../../base/common/keyCodes.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize } from '../../../../nls.js';
import { IAccessibilityService } from '../../../../platform/accessibility/common/accessibility.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { renderBusy, setButtonBusy } from '../../localCodeOnboarding/browser/steps/stepWidgets.js';
import {
	ALL_PHASES,
	autoRunFindings,
	fastPhasesDone,
	IProjectFinding,
	IProjectPhase,
	IProjectReport,
	ISuggestedTask,
	phaseLabel,
	runsWhenLabel,
	severityLabel,
	skipReasonLabel,
	topFindings,
	verdictLabel,
} from '../common/localCodeProjectCheck.js';
import type { ILocalCodeProjectCheckService } from './localCodeProjectCheckService.js';
import { setTextWithCode } from './localCodeProjectReportWidgets.js';

/**
 * Why the popup opened: on first open (starts at the intro), from the command (starts scanning) or
 * to review the last results before trusting (starts at the results, e.g. from the report page).
 */
export type ProjectCheckModalReason = 'firstOpen' | 'command' | 'review';

/** Options of {@link LocalCodeProjectCheckModal}. */
export interface IProjectCheckModalOptions {
	readonly reason: ProjectCheckModalReason;
	/** Code files counted by the gate (shown on the intro). */
	readonly codeFiles?: number;
	/** The count stopped at its limit: there are at least {@link codeFiles}. */
	readonly codeFilesCapped?: boolean;
}

/** Steps of the popup. */
export type ProjectCheckModalStep = 'intro' | 'scanning' | 'result' | 'nextSteps' | 'unavailable';

let modalIds = 0;

/** A finding's `path:line`, or its path. */
function findingLocation(finding: IProjectFinding): string | undefined {
	if (!finding.path) {
		return undefined;
	}
	return finding.line ? `${finding.path}:${finding.line}` : finding.path;
}

/**
 * The Project Check popup, shown before a new folder is trusted. Modelled on the LocalCode
 * onboarding modal and styled with its shell. It never trusts on its own: only the Trust buttons
 * call {@link ILocalCodeProjectCheckService.trust}.
 */
export class LocalCodeProjectCheckModal extends Disposable {

	private overlay: HTMLElement | undefined;
	private titleEl: HTMLElement | undefined;
	private subtitleEl: HTMLElement | undefined;
	private contentEl: HTMLElement | undefined;
	private footerLeft: HTMLElement | undefined;
	private footerRight: HTMLElement | undefined;
	private closeButton: HTMLButtonElement | undefined;

	private _step: ProjectCheckModalStep;
	private readonly disposables = this._register(new DisposableStore());
	private readonly renderStore = this._register(new DisposableStore());
	private previouslyFocusedElement: HTMLElement | undefined;
	private shown = false;
	private closing = false;

	/** The Dangerous verdict's "Trust Anyway…" confirmation is open. */
	private confirmOpen = false;
	private understood = false;
	private alsoParent = false;
	private osvAnswered = false;
	private trustBusy = false;
	private readonly taskBusy = new Set<string>();
	private readonly taskMessages = new Map<string, { readonly text: string; readonly error: boolean }>();
	private readonly announcedPhases = new Set<string>();

	constructor(
		private readonly service: ILocalCodeProjectCheckService,
		private readonly options: IProjectCheckModalOptions,
		@ILayoutService private readonly layoutService: ILayoutService,
		@IAccessibilityService private readonly accessibilityService: IAccessibilityService,
		@IHoverService private readonly hoverService: IHoverService,
	) {
		super();
		this._step = options.reason === 'command' ? 'scanning' : options.reason === 'review' ? 'result' : 'intro';
	}

	get isShowing(): boolean {
		return !!this.overlay && !this.closing;
	}

	get step(): ProjectCheckModalStep {
		return this._step;
	}

	show(): void {
		if (this.shown) {
			return;
		}
		this.shown = true;
		this.previouslyFocusedElement = getActiveWindow().document.activeElement as HTMLElement | undefined;
		const id = ++modalIds;

		const overlay = this.overlay = append(this.layoutService.activeContainer, $('.lco-overlay.lcpc-overlay'));
		overlay.setAttribute('role', 'dialog');
		overlay.setAttribute('aria-modal', 'true');
		overlay.setAttribute('aria-labelledby', `lcpc-title-${id}`);
		overlay.setAttribute('aria-describedby', `lcpc-subtitle-${id}`);

		const card = append(overlay, $('.lco-card.lcpc-card'));

		this.closeButton = append(card, $<HTMLButtonElement>('button.lco-close-btn'));
		this.closeButton.type = 'button';
		this.closeButton.setAttribute('aria-label', localize('lcpc.close', "Close"));
		this.closeButton.title = localize('lcpc.close', "Close");
		this.closeButton.appendChild(renderIcon(Codicon.close));
		this.disposables.add(addDisposableListener(this.closeButton, EventType.CLICK, () => this.close()));

		const header = append(card, $('.lco-header'));
		const brand = append(header, $('.lco-brand'));
		const mark = append(brand, $('span.lco-brand-mark'));
		mark.setAttribute('aria-hidden', 'true');
		mark.appendChild(renderIcon(Codicon.shield));
		append(brand, $('span.lco-brand-name')).textContent = localize('lcpc.brand', "Project Check");

		const body = append(card, $('.lco-body'));
		this.titleEl = append(body, $('h2.lco-step-title'));
		this.titleEl.id = `lcpc-title-${id}`;
		this.subtitleEl = append(body, $('p.lco-step-subtitle'));
		this.subtitleEl.id = `lcpc-subtitle-${id}`;
		this.contentEl = append(body, $('.lco-step-content.lcpc-content'));

		const footer = append(card, $('.lco-footer'));
		this.footerLeft = append(footer, $('.lco-footer-left'));
		this.footerRight = append(footer, $('.lco-footer-right'));

		this.disposables.add(this.service.onDidChangeReport(() => this.onReportChanged()));

		// Focus that leaves the popup (e.g. a click on the workbench behind it) comes back.
		this.disposables.add(addDisposableListener(overlay.ownerDocument, EventType.FOCUS_IN, (e: FocusEvent) => {
			if (this.isShowing && e.target instanceof Node && !overlay.contains(e.target)) {
				this.focusFirst();
			}
		}));
		this.disposables.add(addDisposableListener(overlay, EventType.KEY_DOWN, (e: KeyboardEvent) => {
			const event = new StandardKeyboardEvent(e);
			// Keep keyboard shortcuts away from the workbench while the popup is open.
			e.stopPropagation();
			if (event.keyCode === KeyCode.Escape) {
				e.preventDefault();
				this.handleEscape();
			} else if (event.keyCode === KeyCode.Tab) {
				this.trapTab(e, event.shiftKey);
			}
		}));

		// Shown at once; the entrance is a short fade that never delays input.
		overlay.classList.add('entering');
		getActiveWindow().requestAnimationFrame(() => {
			overlay.classList.remove('entering');
			overlay.classList.add('visible');
		});

		if (this._step === 'scanning') {
			this.startScan('command');
		}
		this.render();
		this.focusFirst();
	}

	/** Brings focus back into the popup. */
	focus(): void {
		const active = getActiveWindow().document.activeElement;
		if (this.isShowing && (!active || !this.overlay?.contains(active))) {
			this.focusFirst();
		}
	}

	/**
	 * Closes the popup. Without an earlier decision this counts as "dismissed". A running scan keeps
	 * going. With `restoreFocus` false, focus stays where the caller moves it (an editor, the chat).
	 */
	close(restoreFocus = true): void {
		if (!this.overlay || this.closing) {
			return;
		}
		this.closing = true;
		if (!restoreFocus) {
			this.previouslyFocusedElement = undefined;
		}
		this.service.recordDecision('dismissed', true);
		const overlay = this.overlay;
		const finish = () => this.removeFromDOM();
		if (this.accessibilityService.isMotionReduced()) {
			finish();
			return;
		}
		overlay.classList.remove('visible');
		overlay.classList.add('exiting');
		this.disposables.add(addDisposableListener(overlay, 'transitionend', finish));
		this.disposables.add(disposableTimeout(finish, 300));
	}

	private handleEscape(): void {
		if (this.confirmOpen) {
			this.confirmOpen = false;
			this.understood = false;
			this.render('[data-focus-key="trustAnyway"]');
			return;
		}
		this.close();
	}

	// ---- Actions ----------------------------------------------------------------------------

	private goTo(step: ProjectCheckModalStep): void {
		this._step = step;
		this.confirmOpen = false;
		this.understood = false;
		this.render();
		this.focusFirst();
	}

	private startScan(reason: 'firstOpen' | 'command'): void {
		const status = this.service.status;
		if ((status === 'scanning' || status === 'starting') && !this.service.detectOnly) {
			return;
		}
		void this.service.startScan(reason);
	}

	private scanFirst(): void {
		this.service.recordDecision('scanned');
		this.startScan('firstOpen');
		this.goTo('scanning');
	}

	private async trustFolder(): Promise<void> {
		if (this.trustBusy) {
			return;
		}
		this.trustBusy = true;
		this.render();
		const trusted = await this.service.trust(this.alsoParent);
		this.trustBusy = false;
		if (!this.isShowing) {
			return;
		}
		if (trusted) {
			this.accessibilityService.alert(localize('lcpc.trusted.alert', "Folder trusted"));
			this.goTo('nextSteps');
		} else {
			this.render();
		}
	}

	private async trustWithoutScanning(): Promise<void> {
		this.trustBusy = true;
		this.render();
		const trusted = await this.service.trust(false);
		this.trustBusy = false;
		if (!this.isShowing) {
			return;
		}
		if (!trusted) {
			this.render();
			return;
		}
		// Only detect the project, for the suggested tasks.
		void this.service.startScan('firstOpen', true);
		this.goTo('nextSteps');
	}

	private stayRestricted(): void {
		this.service.recordDecision('restricted');
		this.close();
	}

	private cancelScan(): void {
		void this.service.cancelScan();
		this.goTo('intro');
	}

	private async runTask(task: ISuggestedTask, variant?: 'noScripts'): Promise<void> {
		if (this.taskBusy.has(task.id)) {
			return;
		}
		this.taskBusy.add(task.id);
		this.taskMessages.delete(task.id);
		this.render();
		const result = await this.service.runTask(task.id, variant);
		this.taskBusy.delete(task.id);
		if (result.ok && this.isShowing) {
			// The task runs in the chat or a terminal, which the popup covers: close it, like Done.
			if (!this.service.isTrusted()) {
				this.service.recordDecision('restricted', true);
			}
			this.close(false);
			return;
		}
		const text = result.ok
			? localize('lcpc.task.started', "Started: {0}", task.label)
			: result.message
				? localize('lcpc.task.failedMessage', "Couldn't run {0}: {1}", task.label, result.message)
				: localize('lcpc.task.failed', "Couldn't run {0}. LocalCode AI isn't responding.", task.label);
		this.taskMessages.set(task.id, { text, error: !result.ok });
		if (this.isShowing) {
			this.accessibilityService.alert(text);
			this.render();
		}
	}

	private onReportChanged(): void {
		if (!this.isShowing) {
			return;
		}
		const status = this.service.status;
		const report = this.service.report;
		this.announcePhases(report);
		if (this._step === 'scanning') {
			if (status === 'unavailable' && !report) {
				this.goTo('unavailable');
				return;
			}
			if (report && (status === 'done' || status === 'lost' || status === 'stalled')) {
				this.accessibilityService.alert(localize('lcpc.scanDone.alert', "Scan finished"));
				this.goTo('result');
				return;
			}
		}
		this.render();
	}

	private announcePhases(report: IProjectReport | undefined): void {
		for (const phase of report?.phases ?? []) {
			if (phase.state === 'done' || phase.state === 'skipped' || phase.state === 'failed') {
				const key = `${report!.scanId}/${phase.id}`;
				if (!this.announcedPhases.has(key)) {
					this.announcedPhases.add(key);
					this.accessibilityService.status(`${phaseLabel(phase.id)}: ${this.phaseDetail(phase)}`);
				}
			}
		}
	}

	// ---- Rendering --------------------------------------------------------------------------

	/** Renders the current step again, keeping focus on the same control when it still exists. */
	private render(focusSelector?: string): void {
		if (!this.contentEl || !this.titleEl || !this.subtitleEl || !this.footerLeft || !this.footerRight) {
			return;
		}
		const active = getActiveWindow().document.activeElement;
		const focusKey = active instanceof HTMLElement && this.overlay?.contains(active) ? active.dataset.focusKey : undefined;
		const scrollTop = this.contentEl.scrollTop;

		this.renderStore.clear();
		clearNode(this.contentEl);
		clearNode(this.footerLeft);
		clearNode(this.footerRight);
		this.contentEl.dataset.step = this._step;

		switch (this._step) {
			case 'intro': this.renderIntro(this.contentEl); break;
			case 'scanning': this.renderScanning(this.contentEl); break;
			case 'result': this.renderResult(this.contentEl); break;
			case 'nextSteps': this.renderNextSteps(this.contentEl); break;
			case 'unavailable': this.renderUnavailable(this.contentEl); break;
		}

		this.contentEl.scrollTop = scrollTop;
		const preferred = focusSelector ? this.overlay?.querySelector<HTMLElement>(focusSelector) : undefined;
		const previous = focusKey ? [...this.overlay?.querySelectorAll<HTMLElement>('[data-focus-key]') ?? []].find(element => element.dataset.focusKey === focusKey) : undefined;
		if (preferred) {
			preferred.focus();
		} else if (previous) {
			previous.focus();
		} else if (focusKey !== undefined || active === getActiveWindow().document.body) {
			this.focusFirst();
		}
	}

	private setHeading(title: string, subtitle: string): void {
		this.titleEl!.textContent = title;
		this.subtitleEl!.textContent = subtitle;
	}

	/** A button with a stable focus key, so focus survives re-renders. */
	private button(container: HTMLElement, key: string, label: string, kind: 'primary' | 'secondary' | 'ghost', onClick: () => void): HTMLButtonElement {
		const button = append(container, $<HTMLButtonElement>(`button.lco-btn.lco-btn-${kind}`));
		button.type = 'button';
		button.textContent = label;
		button.dataset.focusKey = key;
		this.renderStore.add(addDisposableListener(button, EventType.CLICK, () => {
			if (button.getAttribute('aria-disabled') !== 'true') {
				onClick();
			}
		}));
		return button;
	}

	private checkbox(container: HTMLElement, key: string, label: string, checked: boolean, onChange: (checked: boolean) => void): HTMLInputElement {
		const row = append(container, $('label.lcpc-checkbox'));
		const input = append(row, $<HTMLInputElement>('input'));
		input.type = 'checkbox';
		input.checked = checked;
		input.dataset.focusKey = key;
		append(row, $('span')).textContent = label;
		this.renderStore.add(addDisposableListener(input, EventType.CHANGE, () => onChange(input.checked)));
		return input;
	}

	private severityPill(container: HTMLElement, finding: IProjectFinding): void {
		const pill = append(container, $(`span.lcpc-severity.lcpc-severity-${finding.severity}`));
		pill.textContent = severityLabel(finding.severity);
	}

	private renderIntro(content: HTMLElement): void {
		this.setHeading(
			localize('lcpc.intro.title', "Check This Project?"),
			localize('lcpc.intro.subtitle', "LocalCode can scan this folder for code that could harm your computer before anything in it runs."),
		);
		const panel = append(content, $('.lco-panel.lcpc-folder'));
		const icon = append(panel, $('span.lco-panel-icon'));
		icon.setAttribute('aria-hidden', 'true');
		icon.appendChild(renderIcon(Codicon.folder));
		const text = append(panel, $('.lco-panel-text'));
		append(text, $('.lco-panel-title')).textContent = this.service.folderName;
		const count = this.options.codeFiles;
		if (count !== undefined) {
			append(text, $('.lco-hint')).textContent = this.options.codeFilesCapped
				? localize('lcpc.intro.codeFilesAtLeast', "{0}+ code files", count)
				: localize('lcpc.intro.codeFiles', "{0} code files", count);
		}
		append(content, $('p.lco-hint')).textContent = localize('lcpc.intro.restricted', "It opened in Restricted Mode: tasks, debugging, git hooks and workspace settings can't run until you trust it.");
		append(content, $('p.lco-hint')).textContent = localize('lcpc.intro.scan', "The scan runs on this computer and never runs anything from the project. It looks for code that runs without asking, harmful code, risky dependencies and bundled programs.");

		this.button(this.footerLeft!, 'stayRestricted', localize('lcpc.stayRestricted', "Stay Restricted"), 'ghost', () => this.stayRestricted());
		const trust = this.button(this.footerRight!, 'trustWithoutScanning', localize('lcpc.trustWithoutScanning', "Trust Without Scanning"), 'secondary', () => void this.trustWithoutScanning());
		setButtonBusy(trust, this.trustBusy);
		this.button(this.footerRight!, 'scanFirst', localize('lcpc.scanFirst', "Scan First"), 'primary', () => this.scanFirst());
	}

	private phaseDetail(phase: IProjectPhase): string {
		switch (phase.state) {
			case 'pending':
				return localize('lcpc.phase.pending', "Waiting");
			case 'running':
				return phase.total
					? localize('lcpc.phase.progress', "{0} of {1}", phase.done ?? 0, phase.total)
					: (phase.message ?? localize('lcpc.phase.running', "Checking…"));
			case 'skipped':
				return skipReasonLabel(phase.skipped);
			case 'failed':
				return localize('lcpc.phase.failed', "Couldn't finish");
			case 'cancelled':
				return localize('lcpc.phase.cancelled', "Cancelled");
			default:
				// Detection never has findings: show what it found ("A Flask web app in TypeScript…").
				if (phase.id === 'detect') {
					return phase.message ?? localize('lcpc.phase.done', "Done");
				}
				return phase.findings === 0
					? localize('lcpc.phase.clean', "Nothing found")
					: phase.findings === 1
						? localize('lcpc.phase.oneFinding', "1 finding")
						: localize('lcpc.phase.findings', "{0} findings", phase.findings);
		}
	}

	private phaseIcon(phase: IProjectPhase | undefined): ThemeIcon {
		switch (phase?.state) {
			case 'running': return ThemeIcon.modify(Codicon.loading, 'spin');
			case 'done': return Codicon.check;
			case 'skipped': return Codicon.circleSlash;
			case 'failed': return Codicon.error;
			case 'cancelled': return Codicon.circleSlash;
			default: return Codicon.circleLarge;
		}
	}

	private renderScanning(content: HTMLElement): void {
		const report = this.service.report;
		const status = this.service.status;
		this.setHeading(
			localize('lcpc.scanning.title', "Scanning {0}", this.service.folderName),
			localize('lcpc.scanning.subtitle', "Nothing from the project runs. You can see results as soon as the quick checks finish."),
		);

		if (!report || status === 'starting') {
			renderBusy(content, localize('lcpc.scanning.starting', "Starting the scan…"));
		}

		const list = append(content, $('ul.lcpc-phases'));
		list.setAttribute('aria-label', localize('lcpc.phases', "Scan steps"));
		for (const id of ALL_PHASES) {
			const phase = report?.phases.find(candidate => candidate.id === id);
			const item = append(list, $('li.lcpc-phase'));
			item.dataset.state = phase?.state ?? 'pending';
			const icon = append(item, $('span.lcpc-phase-icon'));
			icon.setAttribute('aria-hidden', 'true');
			icon.appendChild(renderIcon(this.phaseIcon(phase)));
			append(item, $('span.lcpc-phase-label')).textContent = phaseLabel(id);
			append(item, $('span.lcpc-phase-detail')).textContent = phase ? this.phaseDetail(phase) : localize('lcpc.phase.pending', "Waiting");
		}

		if (report && report.osvConsent === 'ask' && !this.osvAnswered && report.phases.some(phase => phase.id === 'dependencies' && phase.skipped === 'needsConsent')) {
			this.renderOsvConsent(content);
		}

		const top = report ? topFindings(report, 5) : [];
		if (top.length) {
			append(content, $('.lco-section-label')).textContent = localize('lcpc.foundSoFar', "Found So Far");
			const found = append(content, $('ul.lcpc-found'));
			for (const finding of top) {
				const row = append(found, $('li.lcpc-found-row'));
				this.severityPill(row, finding);
				setTextWithCode(append(row, $('span.lcpc-found-title')), finding.title);
				const location = findingLocation(finding);
				if (location) {
					append(row, $('span.lcpc-found-path')).textContent = location;
				}
			}
		}

		this.button(this.footerLeft!, 'cancel', localize('lcpc.cancel', "Cancel"), 'ghost', () => this.cancelScan());
		const seeResults = this.button(this.footerRight!, 'seeResults', localize('lcpc.seeResults', "See Results Now"), 'primary', () => this.goTo('result'));
		setButtonBusy(seeResults, !report || !fastPhasesDone(report));
	}

	private renderOsvConsent(content: HTMLElement): void {
		const card = append(content, $('.lco-panel.lcpc-osv'));
		card.setAttribute('role', 'group');
		card.setAttribute('aria-label', localize('lcpc.osv.aria', "Online dependency check"));
		const icon = append(card, $('span.lco-panel-icon'));
		icon.setAttribute('aria-hidden', 'true');
		icon.appendChild(renderIcon(Codicon.globe));
		const text = append(card, $('.lco-panel-text'));
		append(text, $('.lco-panel-title')).textContent = localize('lcpc.osv.title', "Check Dependencies Online?");
		append(text, $('.lco-hint')).textContent = localize('lcpc.osv.description', "Looks up known vulnerabilities at osv.dev. Only package names and versions are sent, never code. Private packages are skipped.");
		const buttons = append(text, $('.lcpc-buttons'));
		const answer = (allow: boolean, remember: boolean) => {
			this.osvAnswered = true;
			void this.service.setOsvConsent(allow, remember);
			this.render('[data-focus-key="seeResults"]');
		};
		this.button(buttons, 'osvOnce', localize('lcpc.osv.once', "Allow Once"), 'secondary', () => answer(true, false));
		this.button(buttons, 'osvAlways', localize('lcpc.osv.always', "Always Allow"), 'secondary', () => answer(true, true));
		this.button(buttons, 'osvSkip', localize('lcpc.osv.skip', "Skip"), 'ghost', () => answer(false, false));
	}

	private renderFindingCard(container: HTMLElement, finding: IProjectFinding, index: number): void {
		const card = append(container, $('li.lcpc-finding'));
		const head = append(card, $('.lcpc-finding-head'));
		this.severityPill(head, finding);
		setTextWithCode(append(head, $('span.lcpc-finding-title')), finding.title);
		if (finding.unverified) {
			append(head, $('span.lcpc-tag')).textContent = localize('lcpc.aiUnverified', "AI Review, Unverified");
		}
		const location = findingLocation(finding);
		if (location) {
			append(card, $('.lcpc-finding-path')).textContent = location;
		}
		setTextWithCode(append(card, $('p.lcpc-finding-what')), finding.what);
		const runs = runsWhenLabel(finding.runsWhen);
		if (runs) {
			const when = append(card, $('.lcpc-runs-when'));
			const icon = append(when, $('span'));
			icon.setAttribute('aria-hidden', 'true');
			icon.appendChild(renderIcon(Codicon.play));
			append(when, $('span')).textContent = runs;
		}
		const buttons = append(card, $('.lcpc-buttons'));
		// The popup covers the editor and the chat, so it closes to show them. The report page and
		// the status bar shield still offer every choice.
		if (finding.file) {
			const show = this.button(buttons, `show-${index}`, localize('lcpc.showCode', "Show Code"), 'secondary', () => {
				this.close(false);
				void this.service.showCode(finding);
			});
			show.setAttribute('aria-label', localize('lcpc.showCode.aria', "Show Code: {0}", finding.title));
		}
		const explain = this.button(buttons, `explain-${index}`, localize('lcpc.explain', "Explain"), 'secondary', () => {
			this.close(false);
			void this.service.explain(finding);
		});
		explain.setAttribute('aria-label', localize('lcpc.explain.aria', "Explain: {0}", finding.title));
	}

	private renderResult(content: HTMLElement): void {
		const report = this.service.report;
		const status = this.service.status;
		const trusted = this.service.isTrusted();
		const verdict = report?.score?.verdict;
		this.setHeading(
			localize('lcpc.result.title', "Scan Results"),
			trusted
				? localize('lcpc.result.trusted', "This folder is trusted.")
				: localize('lcpc.result.subtitle', "Decide whether to trust this folder. Nothing runs until you do."),
		);

		const summary = append(content, $('.lcpc-verdict'));
		summary.dataset.verdict = verdict ?? 'pending';
		const icon = append(summary, $('span.lcpc-verdict-icon'));
		icon.setAttribute('aria-hidden', 'true');
		icon.appendChild(renderIcon(verdict === 'looksSafe' ? Codicon.passFilled : verdict === 'dangerous' ? Codicon.error : verdict === 'review' ? Codicon.warning : ThemeIcon.modify(Codicon.loading, 'spin')));
		const summaryText = append(summary, $('.lcpc-verdict-text'));
		append(summaryText, $('.lcpc-verdict-label')).textContent = verdict ? verdictLabel(verdict) : localize('lcpc.verdict.pending', "Still Checking");
		if (report?.score) {
			setTextWithCode(append(summaryText, $('.lco-hint')), report.score.reasons.length
				? localize('lcpc.scoreWithReason', "Score {0} of 100. {1}", report.score.score, report.score.reasons[0])
				: localize('lcpc.score', "Score {0} of 100", report.score.score));
		}

		if (report?.state === 'running' && status === 'scanning') {
			renderBusy(content, localize('lcpc.result.stillRunning', "The deeper checks are still running. Results update here."));
		} else if (status === 'lost' || status === 'stalled') {
			append(content, $('p.lco-hint')).textContent = localize('lcpc.result.incomplete', "The scan stopped early, so these results may be incomplete.");
		}

		const top = report ? topFindings(report, 3) : [];
		if (top.length) {
			append(content, $('.lco-section-label')).textContent = localize('lcpc.topFindings', "Top Findings");
			const list = append(content, $('ul.lcpc-findings'));
			top.forEach((finding, index) => this.renderFindingCard(list, finding, index));
		} else if (report && report.state !== 'running' && !report.score?.reasons.length) {
			// The verdict line already says so when the score has a reason.
			append(content, $('p.lco-hint')).textContent = localize('lcpc.result.clean', "No risky code was found.");
		}

		if (!trusted && this.service.canTrustParent()) {
			this.checkbox(content, 'alsoParent', localize('lcpc.alsoParent', "Also trust the parent folder"), this.alsoParent, checked => this.alsoParent = checked);
		}

		const dangerous = verdict === 'dangerous';
		if (dangerous && this.confirmOpen && !trusted && report) {
			this.renderTrustConfirm(content, report);
		}

		if (report?.tasks.length) {
			this.button(this.footerLeft!, 'suggestedTasks', localize('lcpc.suggestedTasks', "Suggested Tasks"), 'ghost', () => this.goTo('nextSteps'));
		}
		this.button(this.footerRight!, 'openReport', localize('lcpc.openReport', "Open Full Report"), 'secondary', () => void this.service.openReport());
		if (trusted) {
			this.button(this.footerRight!, 'done', localize('lcpc.done', "Done"), 'primary', () => this.close());
			return;
		}
		if (dangerous) {
			this.button(this.footerRight!, 'stayRestricted', localize('lcpc.stayRestricted', "Stay Restricted"), 'primary', () => this.stayRestricted());
			if (!this.confirmOpen) {
				this.button(this.footerRight!, 'trustAnyway', localize('lcpc.trustAnyway', "Trust Anyway…"), 'secondary', () => {
					this.confirmOpen = true;
					this.render('[data-focus-key="understand"]');
				});
			}
			return;
		}
		this.button(this.footerRight!, 'stayRestricted', localize('lcpc.stayRestricted', "Stay Restricted"), 'secondary', () => this.stayRestricted());
		const trust = this.button(this.footerRight!, 'trust', localize('lcpc.trustFolder', "Trust Folder"), 'primary', () => void this.trustFolder());
		setButtonBusy(trust, this.trustBusy);
	}

	private renderTrustConfirm(content: HTMLElement, report: IProjectReport): void {
		const panel = append(content, $('.lcpc-confirm'));
		panel.setAttribute('role', 'group');
		panel.setAttribute('aria-label', localize('lcpc.confirm.aria', "Confirm trusting a dangerous folder"));
		append(panel, $('.lco-panel-title')).textContent = localize('lcpc.confirm.title', "These can run on your computer once you trust this folder:");
		const items = autoRunFindings(report);
		if (items.length) {
			const list = append(panel, $('ul.lcpc-confirm-list'));
			for (const finding of items) {
				const item = append(list, $('li'));
				setTextWithCode(append(item, $('span.lcpc-confirm-item')), finding.title);
				const details = [findingLocation(finding), runsWhenLabel(finding.runsWhen)].filter((value): value is string => !!value);
				if (details.length) {
					append(item, $('span.lco-hint')).textContent = details.join(' · ');
				}
			}
		} else {
			append(panel, $('p.lco-hint')).textContent = localize('lcpc.confirm.noAutoRun', "Nothing runs on its own, but the findings above could harm your computer when you run, build or install the project.");
		}
		this.checkbox(panel, 'understand', localize('lcpc.confirm.understand', "I understand the risk and want to trust this folder"), this.understood, checked => {
			this.understood = checked;
			this.render();
		});
		const buttons = append(panel, $('.lcpc-buttons'));
		this.button(buttons, 'confirmCancel', localize('lcpc.cancel', "Cancel"), 'secondary', () => this.handleEscape());
		const trust = this.button(buttons, 'confirmTrust', localize('lcpc.trustFolder', "Trust Folder"), 'primary', () => void this.trustFolder());
		setButtonBusy(trust, !this.understood || this.trustBusy);
	}

	private renderNextSteps(content: HTMLElement): void {
		const report = this.service.report;
		const trusted = this.service.isTrusted();
		this.setHeading(
			localize('lcpc.next.title', "Next Steps"),
			trusted
				? localize('lcpc.next.subtitleTrusted', "Suggested tasks for this project. Each shows the exact command before it runs.")
				: localize('lcpc.next.subtitle', "Suggested tasks for this project. Tasks that run project code need a trusted folder."),
		);
		const tasks = report?.tasks ?? [];
		const status = this.service.status;
		if (!tasks.length) {
			if (status === 'starting' || status === 'scanning') {
				renderBusy(content, localize('lcpc.next.loading', "Finding suggested tasks…"));
			} else {
				append(content, $('p.lco-hint')).textContent = localize('lcpc.next.none', "No suggested tasks for this project.");
			}
		}
		const list = append(content, $('ul.lcpc-tasks'));
		tasks.forEach((task, index) => this.renderTask(list, task, index, trusted));

		if (report) {
			this.button(this.footerLeft!, 'back', localize('lcpc.back', "Back"), 'ghost', () => this.goTo('result'));
		}
		if (!trusted && this.service.canTrust() && report?.score?.verdict !== 'dangerous') {
			const trust = this.button(this.footerRight!, 'trust', localize('lcpc.trustFolder', "Trust Folder"), 'secondary', () => void this.trustFolder());
			setButtonBusy(trust, this.trustBusy);
		}
		this.button(this.footerRight!, 'done', localize('lcpc.done', "Done"), 'primary', () => {
			if (!trusted) {
				this.service.recordDecision('restricted', true);
			}
			this.close();
		});
	}

	private renderTask(list: HTMLElement, task: ISuggestedTask, index: number, trusted: boolean): void {
		const item = append(list, $('li.lcpc-task'));
		const text = append(item, $('.lcpc-task-text'));
		append(text, $('.lcpc-task-label')).textContent = task.label;
		append(text, $('.lco-hint')).textContent = task.detail;
		if (task.command) {
			append(text, $('code.lcpc-command')).textContent = task.command;
		}
		const blocked = task.requiresTrust && !trusted;
		let note: HTMLElement | undefined;
		if (blocked) {
			note = append(text, $('.lcpc-task-note'));
			note.id = `lcpc-task-note-${modalIds}-${index}`;
			note.textContent = localize('lcpc.task.needsTrust', "Needs a trusted folder: it runs code from the project.");
		}
		const message = this.taskMessages.get(task.id);
		if (message) {
			const element = append(text, $('.lco-message'));
			element.setAttribute('role', 'status');
			element.classList.toggle('error', message.error);
			element.textContent = message.text;
		}

		const buttons = append(item, $('.lcpc-buttons'));
		const busy = this.taskBusy.has(task.id);
		const addRun = (key: string, label: string, variant?: 'noScripts') => {
			const button = this.button(buttons, key, label, 'secondary', () => void this.runTask(task, variant));
			button.setAttribute('aria-label', `${label}: ${task.label}`);
			setButtonBusy(button, blocked || busy);
			if (blocked && note) {
				button.setAttribute('aria-describedby', note.id);
				// Rendered inside the popup: the workbench's hover layer sits below it.
				this.renderStore.add(this.hoverService.setupDelayedHover(button, { content: localize('lcpc.task.needsTrustHover', "Trust this folder first. This task runs code from the project, such as install scripts."), container: this.overlay }));
			}
		};
		addRun(`task-${index}`, task.kind === 'install' ? localize('lcpc.install', "Install") : localize('lcpc.run', "Run"));
		if (task.kind === 'install' && task.noScriptsCommand) {
			addRun(`task-${index}-noScripts`, localize('lcpc.installWithoutScripts', "Install Without Scripts"), 'noScripts');
			append(text, $('code.lcpc-command')).textContent = task.noScriptsCommand;
		}
	}

	private renderUnavailable(content: HTMLElement): void {
		this.setHeading(
			localize('lcpc.unavailable.title', "Scan Unavailable"),
			localize('lcpc.unavailable.subtitle', "You can still decide whether to trust this folder."),
		);
		const panel = append(content, $('.lco-panel.lco-unavailable'));
		const icon = append(panel, $('span.lco-panel-icon'));
		icon.setAttribute('aria-hidden', 'true');
		icon.appendChild(renderIcon(Codicon.warning));
		const text = append(panel, $('.lco-panel-text'));
		append(text, $('.lco-panel-title')).textContent = localize('lcpc.unavailable.panelTitle', "LocalCode AI Isn't Responding");
		append(text, $('.lco-hint')).textContent = localize('lcpc.unavailable.description', "The scan needs the LocalCode AI extension. Check that it is enabled, then run LocalCode: Check This Project. Until you trust this folder, it stays in Restricted Mode.");

		this.button(this.footerLeft!, 'retry', localize('lcpc.tryAgain', "Try Again"), 'ghost', () => {
			this.startScan('command');
			this.goTo('scanning');
		});
		if (!this.service.isTrusted()) {
			const trust = this.button(this.footerRight!, 'trust', localize('lcpc.trustFolder', "Trust Folder"), 'secondary', () => void this.trustFolder());
			setButtonBusy(trust, this.trustBusy);
			this.button(this.footerRight!, 'stayRestricted', localize('lcpc.stayRestricted', "Stay Restricted"), 'primary', () => this.stayRestricted());
		} else {
			this.button(this.footerRight!, 'done', localize('lcpc.done', "Done"), 'primary', () => this.close());
		}
	}

	// ---- Keyboard ---------------------------------------------------------------------------

	private trapTab(e: KeyboardEvent, shiftKey: boolean): void {
		const focusable = this.getFocusableElements();
		if (focusable.length === 0) {
			e.preventDefault();
			return;
		}
		const first = focusable[0];
		const last = focusable[focusable.length - 1];
		const active = getActiveWindow().document.activeElement;
		if (shiftKey && active === first) {
			e.preventDefault();
			last.focus();
		} else if (!shiftKey && active === last) {
			e.preventDefault();
			first.focus();
		}
	}

	private getFocusableElements(): HTMLElement[] {
		if (!this.overlay) {
			return [];
		}
		return [...this.overlay.querySelectorAll<HTMLElement>('button, input, a[href]')].filter(element => {
			if (!element.isConnected || element.tabIndex === -1 || element.hasAttribute('disabled')) {
				return false;
			}
			const style = getActiveWindow().getComputedStyle(element);
			return style.display !== 'none' && style.visibility !== 'hidden';
		});
	}

	/** Focuses the step's main action: the primary footer button, or the first control. */
	private focusFirst(): void {
		const primary = this.footerRight?.querySelector<HTMLElement>('.lco-btn-primary:not([aria-disabled="true"])');
		const first = this.contentEl?.querySelector<HTMLElement>('button, input') ?? undefined;
		(primary ?? first ?? this.closeButton)?.focus();
	}

	// ---- Cleanup ----------------------------------------------------------------------------

	private removeFromDOM(): void {
		if (!this.overlay) {
			return;
		}
		this.overlay.remove();
		this.overlay = undefined;
		this.titleEl = undefined;
		this.subtitleEl = undefined;
		this.contentEl = undefined;
		this.footerLeft = undefined;
		this.footerRight = undefined;
		this.closeButton = undefined;
		this.renderStore.clear();
		this.disposables.clear();
		if (this.previouslyFocusedElement?.isConnected) {
			this.previouslyFocusedElement.focus();
		}
		this.previouslyFocusedElement = undefined;
	}

	override dispose(): void {
		this.removeFromDOM();
		super.dispose();
	}
}
