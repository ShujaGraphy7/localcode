/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, Dimension, EventType, isAncestor } from '../../../../base/browser/dom.js';
import { renderIcon } from '../../../../base/browser/ui/iconLabel/iconLabels.js';
import { IntervalTimer, raceTimeout, RunOnceScheduler } from '../../../../base/common/async.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IEditorOptions } from '../../../../platform/editor/common/editor.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { EditorPane } from '../../../browser/parts/editor/editorPane.js';
import { IEditorOpenContext } from '../../../common/editor.js';
import { IEditorGroup } from '../../../services/editor/common/editorGroupsService.js';
import { IExtensionService } from '../../../services/extensions/common/extensions.js';
import { IWorkbenchLayoutService, Parts } from '../../../services/layout/browser/layoutService.js';
import { IWorkbenchThemeService } from '../../../services/themes/common/workbenchThemeService.js';
import { ISettingsInfo, LocalCodeSettingsCommands } from '../common/localCodeSettings.js';
import { LocalCodeSettingsActions } from './localCodeSettingsActions.js';
import { LocalCodeSettingsInput } from './localCodeSettingsInput.js';
import { ISettingsGroup, ISettingsPage, ISettingsPageContext, ISettingsRow, searchSettings, settingsPages } from './localCodeSettingsPages.js';
import { renderButton, renderCard, renderInput, renderRow, renderSelect, renderSwitch } from './localCodeSettingsWidgets.js';

const INFO_TIMEOUT = 10_000;
/** How often the live state (models, nearby computers, usage) is refreshed while the editor is visible. */
/** Below this editor width the page list moves above the content. */
const NARROW_WIDTH = 720;

const POLL_INTERVAL = 15_000;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null;
}

/**
 * LocalCode Settings: a sidebar of pages (General, Models, Agents, Classroom, …) with every
 * LocalCode option as cards of rows. Rows bound to a setting read and write it directly; live
 * state comes from the LocalCode AI extension through `localcode.settings.getInfo`.
 */
export class LocalCodeSettingsEditor extends EditorPane {

	static readonly ID = 'workbench.editor.localCodeSettings';

	private readonly pages = settingsPages();
	private readonly actions: LocalCodeSettingsActions;
	private readonly contentStore = this._register(new DisposableStore());
	private readonly navStore = this._register(new DisposableStore());
	private readonly renderScheduler = this._register(new RunOnceScheduler(() => this.renderContent(), 30));
	private readonly infoScheduler = this._register(new RunOnceScheduler(() => this.refreshInfo(), 500));
	private readonly poll = this._register(new IntervalTimer());

	private root: HTMLElement | undefined;
	/** The page (or search) the content showed last, so refreshes of the same page don't animate. */
	private lastShown: string | undefined;
	private nav: HTMLElement | undefined;
	private content: HTMLElement | undefined;
	private searchInput: HTMLInputElement | undefined;
	private pageId = 'general';
	private query = '';
	private info: ISettingsInfo | undefined;
	private infoJson = '';
	/** Set when a render was skipped because the user is typing in a field. */
	private renderPending = false;

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@ICommandService private readonly commandService: ICommandService,
		@IOpenerService private readonly openerService: IOpenerService,
		@IWorkbenchLayoutService private readonly layoutService: IWorkbenchLayoutService,
		@IWorkbenchThemeService private readonly workbenchThemeService: IWorkbenchThemeService,
		@IExtensionService private readonly extensionService: IExtensionService,
		@INotificationService private readonly notificationService: INotificationService,
		@ILogService private readonly logService: ILogService,
	) {
		super(LocalCodeSettingsEditor.ID, group, telemetryService, themeService, storageService);
		this.actions = instantiationService.createInstance(LocalCodeSettingsActions);

		this._register(this.configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration('localcode')) {
				this.scheduleRender();
				this.infoScheduler.schedule();
			}
		}));
		this._register(this.layoutService.onDidChangeAuxiliaryBarMaximized(() => this.scheduleRender()));
		this._register(this.workbenchThemeService.onDidColorThemeChange(() => this.scheduleRender()));
	}

	protected override createEditor(parent: HTMLElement): void {
		const root = this.root = append(parent, $('.lcs-editor'));

		const sidebar = append(root, $('.lcs-sidebar'));
		const search = append(sidebar, $('.lcs-search'));
		const searchIcon = append(search, $('span.lcs-search-icon'));
		searchIcon.setAttribute('aria-hidden', 'true');
		searchIcon.appendChild(renderIcon(Codicon.search));
		const searchInput = this.searchInput = append(search, $<HTMLInputElement>('input.lcs-search-input'));
		searchInput.type = 'search';
		searchInput.placeholder = localize('lcs.search', "Search settings");
		searchInput.setAttribute('aria-label', localize('lcs.search', "Search settings"));
		this._register(addDisposableListener(searchInput, EventType.INPUT, () => {
			this.query = searchInput.value.trim();
			this.renderNav();
			this.renderContent();
			// New results start at the top, not where the previous page was scrolled to.
			this.content?.scrollTo({ top: 0 });
		}));
		this._register(addDisposableListener(searchInput, EventType.KEY_DOWN, (e: KeyboardEvent) => {
			if (e.key === 'Escape' && searchInput.value) {
				e.stopPropagation();
				searchInput.value = '';
				this.query = '';
				this.renderNav();
				this.renderContent();
				this.content?.scrollTo({ top: 0 });
			}
		}));
		this.nav = append(sidebar, $('nav.lcs-nav'));
		this.nav.setAttribute('aria-label', localize('lcs.pages', "Settings pages"));

		this.content = append(root, $('.lcs-content'));
		this.content.tabIndex = -1;
		this._register(addDisposableListener(this.content, EventType.FOCUS_OUT, (e: FocusEvent) => {
			if (this.renderPending && !(e.relatedTarget instanceof HTMLElement && this.isTextField(e.relatedTarget))) {
				this.scheduleRender();
			}
		}));
		this._register(addDisposableListener(root, EventType.KEY_DOWN, (e: KeyboardEvent) => {
			if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
				e.preventDefault();
				e.stopPropagation();
				searchInput.focus();
				searchInput.select();
			}
		}));
	}

	override async setInput(input: LocalCodeSettingsInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		await super.setInput(input, options, context, token);
		// `localcode.*` settings are registered with the extension's contributions.
		await this.extensionService.whenInstalledExtensionsRegistered();
		if (token.isCancellationRequested) {
			return;
		}
		this.renderNav();
		this.renderContent();
		this.refreshInfo();
	}

	/** Shows a page, e.g. after `localcode.settings.open` with a page argument. */
	showPage(id: string): void {
		const page = this.pages.find(candidate => candidate.id === id);
		if (!page) {
			return;
		}
		if (page.link) {
			page.link(this.createContext(this.contentStore));
			return;
		}
		this.pageId = id;
		this.query = '';
		if (this.searchInput) {
			this.searchInput.value = '';
		}
		this.renderNav();
		this.renderContent();
		this.content?.scrollTo({ top: 0 });
	}

	protected override setEditorVisible(visible: boolean): void {
		super.setEditorVisible(visible);
		if (visible) {
			this.poll.cancelAndSet(() => this.refreshInfo(), POLL_INTERVAL);
			this.refreshInfo();
		} else {
			this.poll.cancel();
		}
	}

	override layout(dimension: Dimension): void {
		if (this.root) {
			this.root.style.height = `${dimension.height}px`;
			this.root.style.width = `${dimension.width}px`;
			// Narrow editors put the pages in a strip above the content instead of a column beside it.
			this.root.classList.toggle('lcs-narrow', dimension.width < NARROW_WIDTH);
		}
	}

	override focus(): void {
		super.focus();
		this.searchInput?.focus();
	}

	private async refreshInfo(): Promise<void> {
		try {
			const info = await raceTimeout(this.commandService.executeCommand<ISettingsInfo>(LocalCodeSettingsCommands.GetInfo), INFO_TIMEOUT);
			if (!isRecord(info) || info.version !== 1) {
				return;
			}
			const json = JSON.stringify(info);
			if (json !== this.infoJson) {
				this.infoJson = json;
				this.info = info;
				this.scheduleRender();
			}
		} catch (error) {
			this.logService.warn(`[LocalCode settings] ${LocalCodeSettingsCommands.GetInfo} failed: ${toErrorMessage(error)}`);
		}
	}

	private isTextField(element: Element | null): boolean {
		return !!element && (element.tagName === 'INPUT' || element.tagName === 'SELECT');
	}

	/** Renders again soon, unless the user is typing in a field of the page: then once they leave it. */
	private scheduleRender(): void {
		const active = this.content?.ownerDocument.activeElement ?? null;
		if (this.content && active && isAncestor(active, this.content) && this.isTextField(active)) {
			this.renderPending = true;
			return;
		}
		this.renderScheduler.schedule();
	}

	private renderNav(): void {
		const nav = this.nav;
		if (!nav) {
			return;
		}
		this.navStore.clear();
		nav.textContent = '';
		for (const page of this.pages) {
			if (page.separatorBefore) {
				append(nav, $('.lcs-nav-separator')).setAttribute('role', 'separator');
			}
			const item = append(nav, $<HTMLButtonElement>('button.lcs-nav-item'));
			item.type = 'button';
			const selected = !this.query && page.id === this.pageId;
			item.classList.toggle('selected', selected);
			if (selected) {
				item.setAttribute('aria-current', 'page');
			}
			const icon = append(item, $('span.lcs-nav-icon'));
			icon.setAttribute('aria-hidden', 'true');
			icon.appendChild(renderIcon(page.icon));
			append(item, $('span.lcs-nav-label')).textContent = page.label;
			if (page.link) {
				const external = append(item, $('span.lcs-nav-external'));
				external.setAttribute('aria-hidden', 'true');
				external.appendChild(renderIcon(Codicon.linkExternal));
			}
			this.navStore.add(addDisposableListener(item, EventType.CLICK, () => this.showPage(page.id)));
		}
	}

	private renderContent(): void {
		const content = this.content;
		if (!content) {
			return;
		}
		this.renderPending = false;
		// Keep the scroll position and the focused control across renders.
		const scrollTop = content.scrollTop;
		const focusables = () => [...content.querySelectorAll<HTMLElement>('button, input, select')];
		const active = content.ownerDocument.activeElement;
		const focusIndex = active instanceof HTMLElement && isAncestor(active, content) ? focusables().indexOf(active) : -1;

		this.contentStore.clear();
		content.textContent = '';
		const inner = append(content, $('.lcs-content-inner'));
		// Animate only when another page (or search) is shown, not when the same page refreshes.
		const shown = this.query ? 'search' : this.pageId;
		inner.classList.toggle('lcs-page-enter', shown !== this.lastShown);
		this.lastShown = shown;
		const context = this.createContext(this.contentStore);

		if (this.query) {
			append(inner, $('h2.lcs-page-title')).textContent = localize('lcs.searchResults', "Search Results");
			const results = searchSettings(this.pages, this.query);
			if (!results.length) {
				append(inner, $('p.lcs-empty')).textContent = localize('lcs.noResults', "No settings match \"{0}\".", this.query);
			}
			for (const result of results) {
				const title = result.group.title ? localize('lcs.resultTitle', "{0} › {1}", result.page.label, result.group.title) : result.page.label;
				this.renderGroup(inner, { ...result.group, title, rows: result.rows }, context);
			}
		} else {
			const page = this.pages.find(candidate => candidate.id === this.pageId) ?? this.pages[0];
			this.renderPage(inner, page, context);
		}

		content.scrollTop = scrollTop;
		if (focusIndex >= 0) {
			focusables()[focusIndex]?.focus();
		}
	}

	private renderPage(container: HTMLElement, page: ISettingsPage, context: ISettingsPageContext): void {
		append(container, $('h2.lcs-page-title')).textContent = page.label;
		for (const group of page.groups ?? []) {
			this.renderGroup(container, group, context);
		}
	}

	private renderGroup(container: HTMLElement, group: ISettingsGroup, context: ISettingsPageContext): void {
		const section = append(container, $('section.lcs-group'));
		const card = renderCard(section, group.title, group.description);
		for (const row of group.rows) {
			this.renderSettingsRow(card, row, context);
		}
	}

	private renderSettingsRow(card: HTMLElement, row: ISettingsRow, context: ISettingsPageContext): void {
		const store = context.store;
		switch (row.kind) {
			case 'custom':
				row.render(card, context);
				return;
			case 'buttons': {
				const { controls } = renderRow(card, row.label, row.description);
				for (const button of row.buttons(context)) {
					renderButton(controls, store, button.label, { kind: button.primary ? 'primary' : 'secondary', external: button.external }, () => button.run(context));
				}
				return;
			}
			case 'switch': {
				const { controls } = renderRow(card, row.label, row.description);
				renderSwitch(controls, store, context.getValue<boolean>(row.key) ?? false, row.label, checked => context.setValue(row.key, checked));
				return;
			}
			case 'select': {
				const { controls } = renderRow(card, row.label, row.description);
				renderSelect(controls, store, row.options(context), String(context.getValue<unknown>(row.key) ?? ''), row.label, value => context.setValue(row.key, value));
				return;
			}
			case 'number':
			case 'text': {
				const { controls } = renderRow(card, row.label, row.description);
				const value = context.getValue<unknown>(row.key);
				renderInput(controls, store, value === undefined || value === null ? '' : String(value), {
					type: row.kind,
					ariaLabel: row.label,
					min: row.kind === 'number' ? row.min : undefined,
					max: row.kind === 'number' ? row.max : undefined,
					placeholder: row.kind === 'text' ? row.placeholder : undefined,
				}, next => context.setValue(row.key, next));
				return;
			}
		}
	}

	private createContext(store: DisposableStore): ISettingsPageContext {
		return {
			info: this.info,
			store,
			actions: this.actions,
			getValue: <T>(key: string) => this.configurationService.getValue<T>(key),
			setValue: async (key, value) => {
				try {
					await this.configurationService.updateValue(key, value, ConfigurationTarget.USER);
				} catch (error) {
					this.notificationService.error(localize('lcs.saveFailed', "Could not save {0}: {1}", key, toErrorMessage(error)));
					this.scheduleRender();
				}
			},
			runCommand: async (id, ...args) => {
				try {
					await this.commandService.executeCommand(id, ...args);
				} catch (error) {
					this.logService.warn(`[LocalCode settings] ${id} failed: ${toErrorMessage(error)}`);
				}
				this.scheduleRender();
				this.infoScheduler.schedule();
			},
			openUrl: url => { this.openerService.open(URI.parse(url), { openExternal: true }); },
			showPage: id => this.showPage(id),
			isAgentLayout: () => this.layoutService.isAuxiliaryBarMaximized(),
			setAgentLayout: async agent => {
				if (agent) {
					if (this.layoutService.isAuxiliaryBarMaximized()) {
						return;
					}
					await this.commandService.executeCommand('workbench.action.chat.open');
					this.layoutService.setPartHidden(true, Parts.SIDEBAR_PART);
					this.layoutService.setAuxiliaryBarMaximized(true);
				} else {
					this.layoutService.setAuxiliaryBarMaximized(false);
					this.layoutService.setPartHidden(false, Parts.SIDEBAR_PART);
				}
			},
			themes: async () => {
				const themes = await this.workbenchThemeService.getColorThemes();
				return themes
					.filter(theme => !!theme.settingsId)
					.sort((a, b) => a.label.localeCompare(b.label))
					.map(theme => ({ value: theme.settingsId!, label: theme.label }));
			},
			currentTheme: () => this.workbenchThemeService.getColorTheme().settingsId ?? '',
			setTheme: async id => {
				const theme = (await this.workbenchThemeService.getColorThemes()).find(candidate => candidate.settingsId === id);
				if (theme) {
					await this.workbenchThemeService.setColorTheme(theme, ConfigurationTarget.USER);
				}
			},
		};
	}
}
