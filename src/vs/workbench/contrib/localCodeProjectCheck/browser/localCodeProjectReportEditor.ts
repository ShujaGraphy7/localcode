/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, clearNode, Dimension, EventType, isAncestor } from '../../../../base/browser/dom.js';
import { renderIcon } from '../../../../base/browser/ui/iconLabel/iconLabels.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IEditorOptions } from '../../../../platform/editor/common/editor.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { EditorPane } from '../../../browser/parts/editor/editorPane.js';
import { IEditorOpenContext } from '../../../common/editor.js';
import { IEditorGroup } from '../../../services/editor/common/editorGroupsService.js';
import { renderBadge, renderButton, renderCard, renderRow, renderSwitch } from '../../localCodeSettings/browser/localCodeSettingsWidgets.js';
import {
	ALL_PHASES,
	autoRunFindings,
	categoryLabel,
	filterFindings,
	FindingCategory,
	IProjectFinding,
	IProjectPhase,
	IProjectReport,
	ISuggestedTask,
	phaseLabel,
	runsWhenLabel,
	SEVERITY_ORDER,
	severityLabel,
	skipReasonLabel,
	verdictLabel,
} from '../common/localCodeProjectCheck.js';
import { ILocalCodeProjectCheckService } from './localCodeProjectCheckService.js';
import { LocalCodeProjectReportInput } from './localCodeProjectReportInput.js';
import { IFindingActions, renderFindingCard, renderLanguageBar, renderSeverityPill, setTextWithCode } from './localCodeProjectReportWidgets.js';

/** Re-renders are batched; a scan can update the report about four times a second. */
const RENDER_DELAY = 100;

/** Commands of the Scan Details actions (LocalCode AI extension). */
const INSTALL_TOOL_COMMAND = 'localcode.re.install';
const INSTALL_MODEL_COMMAND = 'localcode.installModel';

function formatBytes(bytes: number): string {
	if (bytes >= 1024 * 1024) {
		return localize('lcpc.megabytes', "{0} MB", (bytes / (1024 * 1024)).toFixed(1));
	}
	return localize('lcpc.kilobytes', "{0} KB", Math.max(1, Math.round(bytes / 1024)));
}

/**
 * The Project Check report page: verdict, what runs without asking, every finding with its code,
 * dependencies, binaries, the project overview, suggested tasks and scan details. Updates live
 * while a scan runs. Project text is only ever set with `textContent`.
 */
export class LocalCodeProjectReportEditor extends EditorPane {

	static readonly ID = 'workbench.editor.localCodeProjectReport';

	/** Listeners of the controls built once in {@link createEditor}. */
	private readonly staticStore = this._register(new DisposableStore());
	private readonly findingsStore = this._register(new DisposableStore());
	private readonly listStore = this._register(new DisposableStore());
	private readonly renderScheduler = this._register(new RunOnceScheduler(() => this.renderAll(), RENDER_DELAY));

	private root: HTMLElement | undefined;
	private headerEl: HTMLElement | undefined;
	private runsEl: HTMLElement | undefined;
	private findingsSection: HTMLElement | undefined;
	private chipsEl: HTMLElement | undefined;
	private findingsEl: HTMLElement | undefined;
	private restEl: HTMLElement | undefined;

	private query = '';
	private readonly categories = new Set<FindingCategory>();
	private showIgnored = false;
	private readonly actions: IFindingActions;

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
		@ILocalCodeProjectCheckService private readonly service: ILocalCodeProjectCheckService,
		@ICommandService private readonly commandService: ICommandService,
		@IOpenerService private readonly openerService: IOpenerService,
		@IHoverService private readonly hoverService: IHoverService,
		@ILogService private readonly logService: ILogService,
	) {
		super(LocalCodeProjectReportEditor.ID, group, telemetryService, themeService, storageService);
		this.actions = {
			showCode: finding => this.service.showCode(finding),
			explain: finding => this.service.explain(finding),
			fix: finding => this.service.fix(finding),
			ignore: (finding, ignored) => this.service.ignoreFinding(finding.id, ignored),
			openUrl: url => this.openerService.open(URI.parse(url), { openExternal: true }),
		};
		this._register(this.service.onDidChangeReport(() => this.renderScheduler.schedule()));
	}

	protected override createEditor(parent: HTMLElement): void {
		const root = this.root = append(parent, $('.lcs-editor.lcpc-report'));
		root.tabIndex = -1;
		const inner = append(root, $('.lcs-content-inner.lcpc-report-inner'));
		this.headerEl = append(inner, $('header.lcpc-report-header'));
		this.runsEl = append(inner, $('section.lcs-group'));

		// Findings: the toolbar is built once, so typing in the search box is never interrupted.
		const findings = this.findingsSection = append(inner, $('section.lcs-group.lcpc-findings-section'));
		append(findings, $('h3.lcs-group-title')).textContent = localize('lcpc.findings', "Findings");
		const toolbar = append(findings, $('.lcpc-toolbar'));
		const search = append(toolbar, $('.lcpc-search'));
		const searchIcon = append(search, $('span.lcpc-search-icon'));
		searchIcon.setAttribute('aria-hidden', 'true');
		searchIcon.appendChild(renderIcon(Codicon.search));
		const searchInput = append(search, $<HTMLInputElement>('input.lcs-input.lcpc-search-input'));
		searchInput.type = 'search';
		searchInput.placeholder = localize('lcpc.searchFindings', "Search findings");
		searchInput.setAttribute('aria-label', localize('lcpc.searchFindings', "Search findings"));
		this._register(addDisposableListener(searchInput, EventType.INPUT, () => {
			this.query = searchInput.value;
			this.renderFindings();
		}));
		this._register(addDisposableListener(searchInput, EventType.KEY_DOWN, (e: KeyboardEvent) => {
			if (e.key === 'Escape' && searchInput.value) {
				e.stopPropagation();
				searchInput.value = '';
				this.query = '';
				this.renderFindings();
			}
		}));
		const ignoredToggle = append(toolbar, $('.lcpc-toggle'));
		append(ignoredToggle, $('span')).textContent = localize('lcpc.showIgnored', "Show Ignored");
		renderSwitch(ignoredToggle, this.staticStore, false, localize('lcpc.showIgnored', "Show Ignored"), checked => {
			this.showIgnored = checked;
			this.renderFindings();
		});
		this.chipsEl = append(findings, $('.lcpc-chips'));
		this.chipsEl.setAttribute('role', 'group');
		this.chipsEl.setAttribute('aria-label', localize('lcpc.categories', "Filter by category"));
		this.findingsEl = append(findings, $('.lcpc-findings-list'));

		this.restEl = append(inner, $('.lcpc-report-rest'));
		this._register(addDisposableListener(root, EventType.KEY_DOWN, (e: KeyboardEvent) => {
			if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
				e.preventDefault();
				e.stopPropagation();
				searchInput.focus();
				searchInput.select();
			}
		}));
	}

	override async setInput(input: LocalCodeProjectReportInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		await super.setInput(input, options, context, token);
		if (token.isCancellationRequested) {
			return;
		}
		this.renderAll();
		if (!this.service.report) {
			void this.service.loadLastReport();
		}
	}

	override layout(dimension: Dimension): void {
		if (this.root) {
			this.root.style.height = `${dimension.height}px`;
			this.root.style.width = `${dimension.width}px`;
		}
	}

	override focus(): void {
		super.focus();
		this.root?.focus();
	}

	// ---- Rendering ----------------------------------------------------------------------------

	/** Runs `render` and puts focus back on the control with the same focus key. */
	private keepFocus(container: HTMLElement, render: () => void): void {
		const active = container.ownerDocument.activeElement;
		const key = active instanceof HTMLElement && isAncestor(active, container) ? active.dataset.focusKey : undefined;
		render();
		if (key) {
			[...container.querySelectorAll<HTMLElement>('[data-focus-key]')].find(element => element.dataset.focusKey === key)?.focus();
		}
	}

	private renderAll(): void {
		if (!this.root) {
			return;
		}
		this.keepFocus(this.root, () => {
			const report = this.service.report;
			this.renderHeader(report);
			this.renderRunsWithoutAsking(report);
			this.findingsSection!.hidden = !report;
			this.renderChips(report);
			this.renderFindingList(report);
			this.renderRest(report);
		});
	}

	private renderFindings(): void {
		if (this.findingsEl) {
			this.keepFocus(this.findingsEl, () => {
				this.renderChips(this.service.report);
				this.renderFindingList(this.service.report);
			});
		}
	}

	private keyed(button: HTMLButtonElement, key: string): HTMLButtonElement {
		button.dataset.focusKey = key;
		return button;
	}

	private renderHeader(report: IProjectReport | undefined): void {
		const header = this.headerEl!;
		clearNode(header);
		// Buttons of the header and the sections below share one store, cleared on each full render.
		this.listStore.clear();
		const store = this.listStore;

		const titleRow = append(header, $('.lcpc-report-title-row'));
		const icon = append(titleRow, $('span.lcpc-report-icon'));
		icon.setAttribute('aria-hidden', 'true');
		icon.appendChild(renderIcon(Codicon.shield));
		const titles = append(titleRow, $('.lcpc-report-titles'));
		append(titles, $('h2.lcs-page-title.lcpc-report-title')).textContent = localize('lcpc.report.title', "Project Check");
		append(titles, $('.lcs-row-description')).textContent = this.service.folderName;

		const status = this.service.status;
		const scanning = status === 'scanning' || status === 'starting';
		const actions = append(titleRow, $('.lcpc-report-actions'));
		if (scanning) {
			this.keyed(renderButton(actions, store, localize('lcpc.cancelScan', "Cancel Scan"), { icon: Codicon.debugStop }, () => this.service.cancelScan()), 'cancelScan');
		} else {
			this.keyed(renderButton(actions, store, report ? localize('lcpc.rescan', "Re-scan") : localize('lcpc.checkProject', "Check This Project"), { icon: Codicon.refresh, kind: report ? 'secondary' : 'primary' }, () => this.service.startScan(report ? 'rescan' : 'command')), 'rescan');
		}
		if (report) {
			this.keyed(renderButton(actions, store, localize('lcpc.exportMarkdown', "Export Markdown"), { icon: Codicon.desktopDownload }, () => this.service.exportMarkdown()), 'export');
		}

		const summary = append(header, $('.lcpc-report-summary'));
		const verdict = report?.score?.verdict;
		const verdictEl = append(summary, $('.lcpc-verdict'));
		verdictEl.dataset.verdict = verdict ?? 'pending';
		const verdictIcon = append(verdictEl, $('span.lcpc-verdict-icon'));
		verdictIcon.setAttribute('aria-hidden', 'true');
		verdictIcon.appendChild(renderIcon(verdict === 'looksSafe' ? Codicon.passFilled : verdict === 'dangerous' ? Codicon.error : verdict === 'review' ? Codicon.warning : scanning ? ThemeIcon.modify(Codicon.loading, 'spin') : Codicon.circleLarge));
		const verdictText = append(verdictEl, $('.lcpc-verdict-text'));
		append(verdictText, $('.lcpc-verdict-label')).textContent = verdict ? verdictLabel(verdict) : scanning ? localize('lcpc.verdict.pending', "Still Checking") : localize('lcpc.report.none', "No Report Yet");
		const detail = append(verdictText, $('.lcs-row-description'));
		if (report?.score) {
			detail.textContent = localize('lcpc.score', "Score {0} of 100", report.score.score);
			const reasons = append(verdictText, $('ul.lcpc-reasons'));
			for (const reason of report.score.reasons.slice(0, 4)) {
				setTextWithCode(append(reasons, $('li')), reason);
			}
		} else if (!report) {
			detail.textContent = scanning
				? localize('lcpc.report.starting', "Starting the scan…")
				: status === 'unavailable'
					? localize('lcpc.report.unavailable', "LocalCode AI isn't responding, so this project can't be scanned right now.")
					: localize('lcpc.report.noneDetail', "Check this project to see what would run and whether any code could harm your computer.");
		}

		const counts = append(summary, $('.lcpc-counts'));
		if (report) {
			for (const severity of SEVERITY_ORDER) {
				const count = report.findingCounts[severity] ?? 0;
				const item = append(counts, $(`span.lcpc-count.lcpc-severity-${severity}`));
				item.textContent = localize('lcpc.count', "{0} {1}", count, severityLabel(severity));
			}
		}

		const trust = append(header, $('.lcpc-trust-row'));
		const trusted = this.service.isTrusted();
		renderBadge(trust, trusted ? localize('lcpc.trusted', "Trusted") : localize('lcpc.restricted', "Restricted Mode"), trusted ? 'ok' : 'warn');
		append(trust, $('span.lcs-row-description')).textContent = trusted
			? localize('lcpc.trusted.detail', "Tasks, debugging and workspace settings can run in this folder.")
			: localize('lcpc.restricted.detail', "Nothing from this folder runs until you trust it.");
		if (!trusted && this.service.canTrust()) {
			const dangerous = verdict === 'dangerous';
			this.keyed(renderButton(trust, store, dangerous ? localize('lcpc.trustAnyway', "Trust Anyway…") : localize('lcpc.trustFolder', "Trust Folder"), { kind: dangerous || !report ? 'secondary' : 'primary', icon: Codicon.shield }, () => {
				if (dangerous) {
					// The popup's confirmation lists everything that would run.
					this.service.showModal('review');
					return undefined;
				}
				return this.service.trust(false);
			}), 'trust');
		}

		if (scanning && report) {
			const running = report.phases.find(phase => phase.state === 'running');
			const progress = append(header, $('.lcpc-progress-line'));
			progress.setAttribute('role', 'status');
			const spinner = append(progress, $('span'));
			spinner.setAttribute('aria-hidden', 'true');
			spinner.appendChild(renderIcon(ThemeIcon.modify(Codicon.loading, 'spin')));
			append(progress, $('span')).textContent = running
				? localize('lcpc.report.runningPhase', "Scanning: {0}", phaseLabel(running.id))
				: localize('lcpc.report.scanning', "Scanning…");
		} else if (status === 'lost' || status === 'stalled') {
			append(header, $('p.lcs-note')).textContent = localize('lcpc.result.incomplete', "The scan stopped early, so these results may be incomplete.");
		}
	}

	private renderRunsWithoutAsking(report: IProjectReport | undefined): void {
		const section = this.runsEl!;
		clearNode(section);
		section.hidden = !report;
		if (!report) {
			return;
		}
		const card = renderCard(section, localize('lcpc.runsWithoutAsking', "Runs Without Asking"), localize('lcpc.runsWithoutAsking.description', "Code that runs on its own once the folder is trusted, or when you install, build or open it."));
		const items = autoRunFindings(report);
		if (!items.length) {
			renderRow(card, localize('lcpc.runsWithoutAsking.none', "Nothing runs without asking."));
			return;
		}
		for (const finding of items) {
			const { row, controls } = renderRow(card, finding.title, [finding.path ? (finding.line ? `${finding.path}:${finding.line}` : finding.path) : undefined, runsWhenLabel(finding.runsWhen)].filter((value): value is string => !!value).join(' · '));
			row.classList.add('lcpc-runs-row');
			setTextWithCode(row.querySelector<HTMLElement>('.lcs-row-label')!, finding.title);
			renderSeverityPill(controls, finding);
			if (finding.file) {
				this.keyed(renderButton(controls, this.listStore, localize('lcpc.showCode', "Show Code"), { ariaLabel: localize('lcpc.showCode.aria', "Show Code: {0}", finding.title) }, () => this.service.showCode(finding)), `${finding.id}/runs`);
			}
		}
	}

	private renderChips(report: IProjectReport | undefined): void {
		const chips = this.chipsEl!;
		this.findingsStore.clear();
		clearNode(chips);
		if (!report) {
			return;
		}
		const present = new Map<FindingCategory, number>();
		for (const finding of report.findings) {
			if (!finding.ignored || this.showIgnored) {
				present.set(finding.category, (present.get(finding.category) ?? 0) + 1);
			}
		}
		for (const [category, count] of present) {
			const chip = append(chips, $<HTMLButtonElement>('button.lcpc-chip'));
			chip.type = 'button';
			chip.dataset.focusKey = `chip/${category}`;
			const selected = this.categories.has(category);
			chip.setAttribute('aria-pressed', String(selected));
			chip.textContent = localize('lcpc.chip', "{0} ({1})", categoryLabel(category), count);
			this.findingsStore.add(addDisposableListener(chip, EventType.CLICK, () => {
				if (this.categories.has(category)) {
					this.categories.delete(category);
				} else {
					this.categories.add(category);
				}
				this.renderFindings();
			}));
		}
	}

	private renderFindingList(report: IProjectReport | undefined): void {
		const list = this.findingsEl!;
		const store = new DisposableStore();
		clearNode(list);
		// Card listeners live until the list renders again.
		this.findingsStore.add(store);
		if (!report) {
			return;
		}
		const findings = filterFindings(report.findings, { query: this.query, categories: this.categories, showIgnored: this.showIgnored });
		if (!findings.length) {
			append(list, $('p.lcs-empty')).textContent = report.findings.length
				? localize('lcpc.findings.noMatch', "No findings match.")
				: report.state === 'running'
					? localize('lcpc.findings.noneYet', "No findings yet.")
					: localize('lcpc.findings.none', "No findings. Nothing risky was found.");
			return;
		}
		for (const severity of SEVERITY_ORDER) {
			const group = findings.filter(finding => finding.severity === severity);
			if (!group.length) {
				continue;
			}
			append(list, $('h4.lcpc-severity-heading')).textContent = localize('lcpc.severityGroup', "{0} ({1})", severityLabel(severity), group.length);
			for (const finding of group) {
				renderFindingCard(list, store, finding, this.actions);
			}
		}
	}

	private renderRest(report: IProjectReport | undefined): void {
		const rest = this.restEl!;
		clearNode(rest);
		if (!report) {
			return;
		}
		this.renderDependencies(rest, report);
		this.renderFindingRows(rest, localize('lcpc.binaries', "Bundled Binaries"), report.findings.filter(finding => finding.category === 'binary' && (!finding.ignored || this.showIgnored)), localize('lcpc.binaries.none', "No programs or libraries are bundled in the project."));
		this.renderOverview(rest, report);
		this.renderTasks(rest, report);
		this.renderScanDetails(rest, report);
	}

	private renderFindingRows(container: HTMLElement, title: string, findings: readonly IProjectFinding[], empty: string, description?: string): void {
		const section = append(container, $('section.lcs-group'));
		const card = renderCard(section, title, description);
		if (!findings.length) {
			renderRow(card, empty);
			return;
		}
		for (const finding of findings) {
			const { row, controls } = renderRow(card, finding.title, finding.fix ?? finding.what);
			setTextWithCode(row.querySelector<HTMLElement>('.lcs-row-label')!, finding.title);
			setTextWithCode(row.querySelector<HTMLElement>('.lcs-row-description')!, finding.fix ?? finding.what);
			renderSeverityPill(controls, finding);
			if (finding.file) {
				this.keyed(renderButton(controls, this.listStore, localize('lcpc.showCode', "Show Code"), { ariaLabel: localize('lcpc.showCode.aria', "Show Code: {0}", finding.title) }, () => this.service.showCode(finding)), `${finding.id}/row`);
			}
		}
	}

	private renderDependencies(container: HTMLElement, report: IProjectReport): void {
		const dependencies = report.dependencies;
		const findings = report.findings.filter(finding => (finding.category === 'dependency' || finding.category === 'typosquat') && (!finding.ignored || this.showIgnored));
		let description: string | undefined;
		if (dependencies) {
			const packages = dependencies.ecosystems.reduce((sum, ecosystem) => sum + ecosystem.packages, 0);
			description = localize('lcpc.dependencies.summary', "{0} packages checked. {1} vulnerable, {2} look-alike names, {3} private packages never sent online.", packages, dependencies.vulnerable, dependencies.typosquats, dependencies.privateSkipped);
		}
		this.renderFindingRows(container, localize('lcpc.dependencies', "Dependencies"), findings, localize('lcpc.dependencies.none', "No vulnerable or look-alike packages found."), description);
	}

	private renderOverview(container: HTMLElement, report: IProjectReport): void {
		const project = report.project;
		if (!project) {
			return;
		}
		const section = append(container, $('section.lcs-group'));
		const card = renderCard(section, localize('lcpc.overview', "Project Overview"), project.summary);
		if (project.languages.length) {
			const { row } = renderRow(card, localize('lcpc.languages', "Languages"));
			row.classList.add('lcpc-stacked-row');
			renderLanguageBar(append(row, $('.lcpc-row-wide')), project.languages);
		}
		const badgesRow = (label: string, values: readonly string[]) => {
			if (values.length) {
				const { controls } = renderRow(card, label);
				for (const value of values) {
					renderBadge(controls, value);
				}
			}
		};
		badgesRow(localize('lcpc.frameworks', "Frameworks"), project.frameworks.map(framework => framework.name));
		badgesRow(localize('lcpc.packageManagers', "Package Managers"), project.packageManagers);
		badgesRow(localize('lcpc.testFramework', "Test Framework"), project.testFramework ? [project.testFramework] : []);
		badgesRow(localize('lcpc.buildTools', "Build Tools"), project.buildTools);
		badgesRow(localize('lcpc.ci', "Continuous Integration"), [...project.ci, ...(project.docker ? [localize('lcpc.docker', "Docker")] : [])]);
		if (project.entryPoints.length) {
			const { row } = renderRow(card, localize('lcpc.entryPoints', "Entry Points"));
			row.classList.add('lcpc-stacked-row');
			const list = append(row, $('ul.lcpc-entry-points'));
			for (const entry of project.entryPoints.slice(0, 12)) {
				append(list, $('li')).textContent = localize('lcpc.entryPoint', "{0} ({1})", entry.path, entry.kind);
			}
		}
	}

	private renderTasks(container: HTMLElement, report: IProjectReport): void {
		if (!report.tasks.length) {
			return;
		}
		const trusted = this.service.isTrusted();
		const section = append(container, $('section.lcs-group'));
		const card = renderCard(section, localize('lcpc.suggestedTasks', "Suggested Tasks"), trusted ? undefined : localize('lcpc.tasks.restricted', "Tasks that run project code need a trusted folder."));
		for (const task of report.tasks) {
			const { row, controls } = renderRow(card, task.label, task.detail);
			if (task.command) {
				append(row.firstElementChild as HTMLElement, $('code.lcpc-command')).textContent = task.command;
			}
			this.renderTaskButton(controls, task, task.kind === 'install' ? localize('lcpc.install', "Install") : localize('lcpc.run', "Run"), trusted);
			if (task.kind === 'install' && task.noScriptsCommand) {
				this.renderTaskButton(controls, task, localize('lcpc.installWithoutScripts', "Install Without Scripts"), trusted, 'noScripts');
			}
		}
	}

	private renderTaskButton(container: HTMLElement, task: ISuggestedTask, label: string, trusted: boolean, variant?: 'noScripts'): void {
		const blocked = task.requiresTrust && !trusted;
		const button = this.keyed(renderButton(container, this.listStore, label, { ariaLabel: localize('lcpc.taskButton.aria', "{0}: {1}", label, task.label) }, async () => {
			if (blocked) {
				return;
			}
			const result = await this.service.runTask(task.id, variant);
			if (!result.ok) {
				this.logService.warn(`[LocalCode project check] task ${task.id} failed: ${result.message ?? ''}`);
			}
		}), `task/${task.id}/${variant ?? 'run'}`);
		if (blocked) {
			button.setAttribute('aria-disabled', 'true');
			button.classList.add('lcpc-blocked');
			this.listStore.add(this.hoverService.setupDelayedHover(button, { content: localize('lcpc.task.needsTrustHover', "Trust this folder first. This task runs code from the project, such as install scripts.") }));
		}
	}

	private phaseAction(phase: IProjectPhase): { label: string; run: () => unknown } | undefined {
		// The dependencies phase finishes its offline checks and keeps the skipped online part.
		if (phase.id === 'dependencies' && (phase.state === 'skipped' || phase.state === 'done') && (phase.skipped === 'needsConsent' || phase.skipped === 'noConsent')) {
			return { label: localize('lcpc.allowOsv', "Allow Online Check"), run: () => this.service.setOsvConsent(true, true) };
		}
		if (phase.state !== 'skipped') {
			return undefined;
		}
		if (phase.id === 'bugs' && phase.skipped === 'notInstalled') {
			return { label: localize('lcpc.installOpenGrep', "Install OpenGrep"), run: () => this.runCommand(INSTALL_TOOL_COMMAND, 'opengrep') };
		}
		if (phase.id === 'ai' && phase.skipped === 'noModel') {
			return { label: localize('lcpc.installModel', "Install a Local Model"), run: () => this.runCommand(INSTALL_MODEL_COMMAND) };
		}
		return undefined;
	}

	private async runCommand(id: string, ...args: unknown[]): Promise<void> {
		try {
			await this.commandService.executeCommand(id, ...args);
		} catch (error) {
			this.logService.warn(`[LocalCode project check] ${id} failed: ${toErrorMessage(error)}`);
		}
	}

	private renderScanDetails(container: HTMLElement, report: IProjectReport): void {
		const section = append(container, $('section.lcs-group'));
		const limits = report.limits;
		const card = renderCard(section, localize('lcpc.scanDetails', "Scan Details"), localize('lcpc.scanDetails.summary', "{0} files scanned ({1}), {2} skipped.", limits.filesScanned, formatBytes(limits.bytesScanned), limits.filesSkipped));
		for (const id of ALL_PHASES) {
			const phase = report.phases.find(candidate => candidate.id === id);
			if (!phase) {
				continue;
			}
			let state: string;
			switch (phase.state) {
				case 'done':
					state = phase.durationMs !== undefined ? localize('lcpc.phase.doneIn', "Done in {0} s", (phase.durationMs / 1000).toFixed(1)) : localize('lcpc.phase.done', "Done");
					if (phase.skipped) {
						// A part was skipped, e.g. the online dependency check.
						state = localize('lcpc.phaseStateMessage', "{0}. {1}", state, skipReasonLabel(phase.skipped));
					}
					break;
				case 'skipped': state = skipReasonLabel(phase.skipped); break;
				case 'failed': state = localize('lcpc.phase.failed', "Couldn't finish"); break;
				case 'cancelled': state = localize('lcpc.phase.cancelled', "Cancelled"); break;
				case 'running': state = localize('lcpc.phase.running', "Checking…"); break;
				default: state = localize('lcpc.phase.pending', "Waiting");
			}
			const { controls } = renderRow(card, phaseLabel(id), phase.message ? localize('lcpc.phaseStateMessage', "{0}. {1}", state, phase.message) : state);
			const action = this.phaseAction(phase);
			if (action) {
				this.keyed(renderButton(controls, this.listStore, action.label, {}, action.run), `phase/${id}`);
			}
		}
		if (limits.truncated) {
			renderRow(card, localize('lcpc.truncated', "Some files weren't scanned because the project is larger than the scan limits."));
		}
		for (const note of limits.notes) {
			renderRow(card, note);
		}
	}
}
