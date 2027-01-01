/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, EventType } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize } from '../../../../nls.js';
import { ISettingsInfo, ISettingsModel, ISettingsProvider, ISettingsReTool, LOCAL_CODE_DOCS_URL, SettingsProviderAction } from '../common/localCodeSettings.js';
import { LocalCodeSettingsActions } from './localCodeSettingsActions.js';
import { ISelectOption, renderBadge, renderButton, renderRow, renderSelect, renderSwitch } from './localCodeSettingsWidgets.js';

/** What pages need from the settings editor. */
export interface ISettingsPageContext {
	/** Live state from the LocalCode AI extension; `undefined` until it answers. */
	readonly info: ISettingsInfo | undefined;
	/** Disposed when the page renders again. */
	readonly store: DisposableStore;
	readonly actions: LocalCodeSettingsActions;
	getValue<T>(key: string): T | undefined;
	setValue(key: string, value: unknown): Promise<void>;
	/** Runs a command, then refreshes the state shown. */
	runCommand(id: string, ...args: unknown[]): Promise<void>;
	openUrl(url: string): void;
	showPage(id: string): void;
	isAgentLayout(): boolean;
	setAgentLayout(agent: boolean): Promise<void>;
	themes(): Promise<readonly ISelectOption[]>;
	currentTheme(): string;
	setTheme(id: string): Promise<void>;
}

/** A button in a {@link ISettingsRow} of kind `buttons`. */
export interface IRowButton {
	readonly label: string;
	readonly primary?: boolean;
	readonly external?: boolean;
	readonly run: (context: ISettingsPageContext) => unknown;
}

interface IRowBase {
	readonly label: string;
	readonly description?: string;
	/** Extra words the search matches. */
	readonly keywords?: string;
}

/** A row of a settings card. Rows with a `key` read and write that setting. */
export type ISettingsRow =
	| IRowBase & { readonly kind: 'switch'; readonly key: string }
	| IRowBase & { readonly kind: 'select'; readonly key: string; readonly options: (context: ISettingsPageContext) => readonly ISelectOption[] }
	| IRowBase & { readonly kind: 'number'; readonly key: string; readonly min: number; readonly max: number }
	| IRowBase & { readonly kind: 'text'; readonly key: string; readonly placeholder?: string }
	| IRowBase & { readonly kind: 'buttons'; readonly buttons: (context: ISettingsPageContext) => readonly IRowButton[] }
	| IRowBase & { readonly kind: 'custom'; render(card: HTMLElement, context: ISettingsPageContext): void };

/** A titled card of rows. */
export interface ISettingsGroup {
	readonly title?: string;
	readonly description?: string;
	readonly rows: readonly ISettingsRow[];
}

/** A page of the settings editor, or a link that opens something else. */
export interface ISettingsPage {
	readonly id: string;
	readonly label: string;
	readonly icon: ThemeIcon;
	/** Draws a separator above the entry in the sidebar. */
	readonly separatorBefore?: boolean;
	readonly groups?: readonly ISettingsGroup[];
	readonly link?: (context: ISettingsPageContext) => void;
}

//#region Helpers

const AUTOMATIC = '';

function modelOptions(context: ISettingsPageContext, automaticLabel: string): ISelectOption[] {
	const names = [...new Set((context.info?.localModels ?? []).map(model => model.name))];
	return [{ value: AUTOMATIC, label: automaticLabel }, ...names.map(name => ({ value: name, label: name }))];
}

function modelDetail(model: ISettingsModel): string {
	const parts = [model.server];
	if (model.parameterSize) {
		parts.push(model.parameterSize);
	}
	if (model.sizeGB) {
		parts.push(localize('lcs.sizeGB', "{0} GB", model.sizeGB));
	}
	return parts.join(' · ');
}

function renderNote(card: HTMLElement, text: string): void {
	const row = append(card, $('.lcs-row.lcs-note'));
	row.textContent = text;
}

function renderLoading(card: HTMLElement): void {
	renderNote(card, localize('lcs.loading', "Loading…"));
}

function setDisabledProvider(context: ISettingsPageContext, providerId: string, enabled: boolean): Promise<void> {
	const current = context.getValue<string[]>('localcode.online.disabledProviders') ?? [];
	const next = enabled ? current.filter(id => id !== providerId) : [...new Set([...current, providerId])];
	return context.setValue('localcode.online.disabledProviders', next);
}

function providerStatus(provider: ISettingsProvider): { text: string; kind: 'ok' | 'muted' | 'warn' } {
	if (!provider.enabled) {
		return { text: localize('lcs.provider.off', "Off"), kind: 'muted' };
	}
	if (provider.hasKey) {
		return provider.models
			? { text: localize('lcs.provider.keyModels', "Key saved · {0} models", provider.models), kind: 'ok' }
			: { text: localize('lcs.provider.key', "Key saved"), kind: 'ok' };
	}
	if (provider.keyless) {
		return provider.models
			? { text: localize('lcs.provider.keylessModels', "No account needed · {0} models", provider.models), kind: 'ok' }
			: { text: localize('lcs.provider.keyless', "No account needed"), kind: 'muted' };
	}
	return provider.paid
		? { text: localize('lcs.provider.addKey', "Add your key"), kind: 'warn' }
		: { text: localize('lcs.provider.needsKey', "Needs a free key"), kind: 'warn' };
}

function renderProviders(card: HTMLElement, context: ISettingsPageContext, paid: boolean): void {
	if (!context.info) {
		renderLoading(card);
		return;
	}
	const action = (provider: ISettingsProvider, kind: SettingsProviderAction) => context.runCommand('localcode.settings.providerAction', provider.id, kind);
	for (const provider of context.info.providers.filter(p => p.paid === paid)) {
		const { controls } = renderRow(card, provider.label, provider.summary);
		const status = providerStatus(provider);
		renderBadge(controls, status.text, status.kind);
		if (provider.hasKeyUrl && !provider.hasKey) {
			renderButton(controls, context.store, paid ? localize('lcs.provider.getPaidKey', "Get Key") : localize('lcs.provider.getFreeKey', "Get Free Key"), { external: true }, () => action(provider, 'getKey'));
		}
		renderButton(controls, context.store, provider.hasKey ? localize('lcs.provider.replaceKey', "Replace Key") : localize('lcs.provider.pasteKey', "Paste Key"), {}, () => action(provider, 'pasteKey'));
		if (provider.hasKey) {
			renderButton(controls, context.store, localize('lcs.provider.removeKey', "Remove"), { icon: Codicon.trash, ariaLabel: localize('lcs.provider.removeKeyAria', "Remove the {0} key", provider.label) }, () => action(provider, 'removeKey'));
		}
		if (!paid) {
			renderSwitch(controls, context.store, provider.enabled, localize('lcs.provider.toggle', "Use {0}", provider.label), enabled => setDisabledProvider(context, provider.id, enabled));
		}
	}
}


/** The badge of a tool's current state. Missing tools have none: their Install button says it. */
function reToolStatus(tool: ISettingsReTool): { text: string; kind: 'ok' | 'muted' | 'warn' } | undefined {
	switch (tool.state) {
		case 'installed': return { text: localize('lcs.re.installed', "Installed {0}", tool.version ?? tool.latest), kind: 'ok' };
		case 'system': return { text: tool.version ? localize('lcs.re.systemVersion', "On this computer {0}", tool.version) : localize('lcs.re.system', "On this computer"), kind: 'ok' };
		case 'update': return { text: tool.version ? localize('lcs.re.updateFrom', "{0} · update to {1}", tool.version, tool.latest) : localize('lcs.re.update', "Update to {0}", tool.latest), kind: 'warn' };
		case 'unavailable': return { text: localize('lcs.re.unavailable', "Not available"), kind: 'muted' };
		default: return undefined;
	}
}

function renderReTools(card: HTMLElement, context: ISettingsPageContext): void {
	const info = context.info;
	if (!info) {
		renderLoading(card);
		return;
	}
	if (!info.reTools) {
		renderNote(card, localize('lcs.re.old', "Restart LocalCode to manage reverse-engineering tools here."));
		return;
	}
	for (const tool of info.reTools) {
		const { controls } = renderRow(card, tool.label, tool.state === 'unavailable' && tool.reason ? `${tool.description} ${tool.reason}` : tool.description);
		const status = reToolStatus(tool);
		if (status) {
			renderBadge(controls, status.text, status.kind);
		}
		if (tool.state === 'missing' || tool.state === 'update') {
			const update = tool.state === 'update';
			const label = update
				? (tool.size ? localize('lcs.re.updateSize', "Update ({0})", tool.size) : localize('lcs.re.updateButton', "Update"))
				: (tool.size ? localize('lcs.re.installSize', "Install ({0})", tool.size) : localize('lcs.re.installButton', "Install"));
			const ariaLabel = update ? localize('lcs.re.updateAria', "Update {0} to {1}", tool.label, tool.latest) : localize('lcs.re.installAria', "Install {0}", tool.label);
			renderButton(controls, context.store, label, { kind: 'primary', icon: Codicon.cloudDownload, ariaLabel }, () => context.runCommand('localcode.re.install', tool.id));
		}
		if (tool.state === 'installed' || tool.state === 'update') {
			renderButton(controls, context.store, localize('lcs.re.remove', "Remove"), { icon: Codicon.trash, ariaLabel: localize('lcs.re.removeAria', "Remove {0}", tool.label) }, () => context.runCommand('localcode.re.remove', tool.id));
		}
	}
}

function renderCodebase(card: HTMLElement, context: ISettingsPageContext): void {
	const info = context.info;
	if (!info) {
		renderLoading(card);
		return;
	}
	const codebase = info.codebase;
	if (!codebase) {
		renderNote(card, localize('lcs.codebase.old', "Restart LocalCode to see codebase search here."));
		return;
	}
	let status: { text: string; kind: 'ok' | 'muted' | 'warn' };
	switch (codebase.state) {
		case 'ready': status = { text: localize('lcs.codebase.ready', "Ready"), kind: 'ok' }; break;
		case 'indexing': status = { text: localize('lcs.codebase.indexing', "Indexing {0}%", Math.round(codebase.progress * 100)), kind: 'muted' }; break;
		case 'paused': status = { text: localize('lcs.codebase.paused', "Paused"), kind: 'muted' }; break;
		case 'noModel': status = { text: localize('lcs.codebase.noModel', "Not set up"), kind: 'warn' }; break;
		case 'error': status = { text: localize('lcs.codebase.error', "Problem"), kind: 'warn' }; break;
		default: status = { text: localize('lcs.codebase.off', "Off"), kind: 'muted' };
	}
	// The extension's detail already names the model and file count; it is empty while the index is off.
	let description = codebase.detail;
	if (!description && codebase.state === 'off') {
		description = context.getValue<boolean>('localcode.codebase.enabled') === false
			? localize('lcs.codebase.offDisabled', "Turn on Codebase Search below to index this project.")
			: localize('lcs.codebase.offNoFolder', "Open a folder to index it. Indexing starts a few seconds after the folder opens.");
	}
	const { controls } = renderRow(card, localize('lcs.codebase.index', "Codebase Index"), description);
	renderBadge(controls, status.text, status.kind);
	if (codebase.state === 'indexing' || codebase.state === 'paused') {
		renderButton(controls, context.store, codebase.state === 'paused' ? localize('lcs.codebase.resume', "Resume…") : localize('lcs.codebase.pause', "Pause…"), { icon: codebase.state === 'paused' ? Codicon.debugContinue : Codicon.debugPause }, () => context.runCommand('localcode.codebase.menu'));
	}
	if (codebase.state === 'noModel') {
		renderButton(controls, context.store, localize('lcs.codebase.setup', "Set Up"), { kind: 'primary' }, () => context.runCommand('localcode.codebase.setup'));
	} else if (codebase.state !== 'off') {
		renderButton(controls, context.store, localize('lcs.codebase.rebuild', "Rebuild"), { icon: Codicon.refresh }, () => context.runCommand('localcode.codebase.rebuild'));
	}
}

function renderSecurityScan(card: HTMLElement, context: ISettingsPageContext): void {
	const last = context.info?.securityScan;
	let description: string;
	if (!last) {
		description = localize('lcs.security.never', "Check this folder for security bugs and secrets written in code. Results appear in the Problems panel.");
	} else if (!last.engine) {
		description = localize('lcs.security.noFolder', "Open a folder to scan it.");
	} else if (last.findings === 0) {
		description = localize('lcs.security.lastNone', "Last scan found no problems ({0})", last.engine);
	} else if (last.findings === 1) {
		description = localize('lcs.security.lastOne', "Last scan found 1 problem ({0}). See the Problems panel.", last.engine);
	} else {
		description = localize('lcs.security.last', "Last scan found {0} problems ({1}). See the Problems panel.", last.findings, last.engine);
	}
	const { controls } = renderRow(card, localize('lcs.security.scan', "Security Scan"), description);
	renderButton(controls, context.store, localize('lcs.security.scanNow', "Scan Now"), { kind: 'primary', icon: Codicon.shield }, () => context.runCommand('localcode.security.scan'));
}

function renderProjectCheck(card: HTMLElement, context: ISettingsPageContext): void {
	const last = context.info?.projectCheck?.last;
	let description: string;
	if (!last) {
		description = localize('lcs.projectCheck.never', "Scan this folder for code that could harm your computer, risky dependencies and bugs before you trust it.");
	} else if (last.verdict === 'dangerous') {
		description = localize('lcs.projectCheck.dangerous', "Last check: dangerous, {0} findings. Read the report before you trust this folder.", last.findings);
	} else if (last.verdict === 'review') {
		description = localize('lcs.projectCheck.review', "Last check: worth a review, {0} findings.", last.findings);
	} else if (last.verdict === 'looksSafe') {
		description = localize('lcs.projectCheck.safe', "Last check: looks safe, {0} findings.", last.findings);
	} else {
		description = localize('lcs.projectCheck.detectOnly', "The last check only detected the project type.");
	}
	const { controls } = renderRow(card, localize('lcs.projectCheck', "Project Check"), description);
	renderButton(controls, context.store, localize('lcs.projectCheck.now', "Check This Project Now"), { kind: 'primary', icon: Codicon.shield }, () => context.runCommand('localcode.projectCheck.check'));
	renderButton(controls, context.store, localize('lcs.projectCheck.report', "Show Last Report"), {}, () => context.runCommand('localcode.projectCheck.showReport'));
}

function renderOsvPermission(card: HTMLElement, context: ISettingsPageContext): void {
	const consent = context.info?.projectCheck?.osvConsent;
	const description = consent === 'granted'
		? localize('lcs.osv.granted', "Allowed: package names and versions are sent to osv.dev, never code.")
		: consent === 'denied'
			? localize('lcs.osv.denied', "Not allowed: dependencies are only checked offline.")
			: localize('lcs.osv.ask', "Project Check asks before it sends package names and versions to osv.dev.");
	const { controls } = renderRow(card, localize('lcs.osv.permission', "osv.dev Permission"), description);
	renderButton(controls, context.store, localize('lcs.osv.reset', "Reset OSV Permission"), {}, () => context.runCommand('localcode.project.setOsvConsent', { allow: false, remember: false, reset: true }));
}

function renderStat(container: HTMLElement, value: string, label: string): void {
	const stat = append(container, $('.lcs-stat'));
	append(stat, $('.lcs-stat-value')).textContent = value;
	append(stat, $('.lcs-stat-label')).textContent = label;
}

function renderShare(container: HTMLElement, label: string, percent: number): void {
	const row = append(container, $('.lcs-meter'));
	const text = append(row, $('.lcs-meter-text'));
	append(text, $('span')).textContent = label;
	append(text, $('span.lcs-meter-value')).textContent = localize('lcs.percent', "{0}%", percent);
	const track = append(row, $('.lcs-meter-track'));
	track.setAttribute('role', 'presentation');
	const fill = append(track, $('.lcs-meter-fill'));
	fill.style.width = `${Math.max(0, Math.min(100, percent))}%`;
}

//#endregion

//#region Custom rows

function renderAccounts(card: HTMLElement, context: ISettingsPageContext): void {
	{
		const { controls } = renderRow(card, localize('lcs.accounts', "AI Accounts"), localize('lcs.accounts.description', "Claude Code, Codex and your own API keys in one place"));
		renderButton(controls, context.store, localize('lcs.open', "Open"), {}, () => context.runCommand('localcode.aiAccounts'));
	}
	const official: { label: string; description: string; connected: boolean | undefined; command: string }[] = [
		{ label: localize('lcs.claudeCode', "Claude Code"), description: localize('lcs.claudeCode.description', "Anthropic's official extension, with your Claude account"), connected: context.info?.accounts.claudeCode, command: 'localcode.connectClaudeCode' },
		{ label: localize('lcs.codex', "Codex"), description: localize('lcs.codex.description', "OpenAI's official extension, with your ChatGPT account"), connected: context.info?.accounts.codex, command: 'localcode.connectCodex' },
	];
	for (const item of official) {
		const { controls } = renderRow(card, item.label, item.description);
		if (item.connected) {
			renderBadge(controls, localize('lcs.installed', "Installed"), 'ok');
		}
		renderButton(controls, context.store, item.connected ? localize('lcs.open', "Open") : localize('lcs.connect', "Connect"), {}, () => context.runCommand(item.command));
	}
}

function renderWindowLayout(card: HTMLElement, context: ISettingsPageContext): void {
	const { controls } = renderRow(card, localize('lcs.layout', "Window Layout"), localize('lcs.layout.description', "Agent puts the chat in front with the files hidden; Editor shows files and code with the chat beside them"));
	const group = append(controls, $('.lcs-layout-picker'));
	group.setAttribute('role', 'radiogroup');
	group.setAttribute('aria-label', localize('lcs.layout', "Window Layout"));
	const agent = context.isAgentLayout();
	const choices = [
		{ agent: true, label: localize('lcs.layout.agent', "Agent") },
		{ agent: false, label: localize('lcs.layout.editor', "Editor") },
	];
	for (const choice of choices) {
		const button = append(group, $<HTMLButtonElement>('button.lcs-layout-choice'));
		button.type = 'button';
		button.setAttribute('role', 'radio');
		button.setAttribute('aria-checked', String(choice.agent === agent));
		button.classList.toggle('selected', choice.agent === agent);
		const preview = append(button, $(`.lcs-layout-preview.${choice.agent ? 'agent' : 'editor'}`));
		preview.setAttribute('aria-hidden', 'true');
		append(preview, $('.lcs-layout-side'));
		append(preview, $('.lcs-layout-main'));
		append(preview, $('.lcs-layout-chat'));
		append(button, $('span')).textContent = choice.label;
		context.store.add(addDisposableListener(button, EventType.CLICK, () => context.setAgentLayout(choice.agent)));
	}
}

function renderTheme(card: HTMLElement, context: ISettingsPageContext): void {
	const { controls } = renderRow(card, localize('lcs.theme', "Color Theme"), localize('lcs.theme.description', "Colors of the editor and the whole window"));
	const current = context.currentTheme();
	const select = renderSelect(controls, context.store, [], current, localize('lcs.theme', "Color Theme"), id => context.setTheme(id));
	context.themes().then(themes => {
		select.element.textContent = '';
		for (const theme of themes) {
			const option = append(select.element, $<HTMLOptionElement>('option'));
			option.value = theme.value;
			option.textContent = theme.label;
		}
		select.set(current);
	});
	renderButton(controls, context.store, localize('lcs.theme.browse', "Browse"), {}, () => context.runCommand('workbench.action.selectTheme'));
}

function renderLocalModels(card: HTMLElement, context: ISettingsPageContext): void {
	const info = context.info;
	if (!info) {
		renderLoading(card);
	} else if (!info.localModels.length) {
		renderNote(card, info.ollamaRunning
			? localize('lcs.models.none', "No local models yet. Install a free model that suits this computer, so LocalCode also works offline.")
			: localize('lcs.models.noServer', "No local model server found. Install Ollama (free) or start LM Studio, then install a model."));
	} else {
		for (const model of info.localModels) {
			const { controls } = renderRow(card, model.name, modelDetail(model));
			if (info.tabModel === model.name) {
				renderBadge(controls, localize('lcs.models.tab', "Tab"), 'ok');
			}
			if (model.deletable && model.id) {
				const id = model.id;
				const remove = renderButton(controls, context.store, localize('lcs.models.delete', "Delete"), { icon: Codicon.trash }, () => context.runCommand('localcode.deleteModel', id));
				remove.setAttribute('aria-label', localize('lcs.models.deleteAria', "Delete {0}", model.name));
			}
		}
	}
	const { controls } = renderRow(card, localize('lcs.models.add', "Add Models"), localize('lcs.models.add.description', "Free models recommended for this computer's memory and disk"));
	renderButton(controls, context.store, localize('lcs.models.refresh', "Refresh"), { icon: Codicon.refresh }, () => context.runCommand('localcode.refreshModels'));
	renderButton(controls, context.store, localize('lcs.models.install', "Install Model"), { kind: 'primary', icon: Codicon.cloudDownload }, () => context.runCommand('localcode.installModel'));
	const huggingFace = renderRow(card, localize('lcs.models.huggingFace', "Models from Hugging Face"), localize('lcs.models.huggingFace.description', "Any GGUF model on huggingface.co, including fine-tunes and uncensored (abliterated) models"));
	renderButton(huggingFace.controls, context.store, localize('lcs.models.huggingFace.search', "Search Hugging Face"), { icon: Codicon.search }, () => context.runCommand('localcode.installFromHuggingFace'));
}

function renderSharedModels(card: HTMLElement, context: ISettingsPageContext): void {
	const models = context.info?.sharedModels ?? [];
	if (!models.length) {
		renderNote(card, localize('lcs.shared.none', "No shared models. Join a computer on the Classroom page to use its models."));
		return;
	}
	for (const model of models) {
		renderRow(card, model.name, modelDetail(model));
	}
}

function renderOnlineSwitch(card: HTMLElement, context: ISettingsPageContext): void {
	const enabled = context.getValue<boolean>('localcode.online.enabled') ?? false;
	const { controls } = renderRow(card, localize('lcs.online', "Free Online Models"), localize('lcs.online.description', "Use free online models when this computer is online, and local models when it is offline. Nothing is sent online while this is off."));
	renderSwitch(controls, context.store, enabled, localize('lcs.online', "Free Online Models"), checked => context.runCommand(checked ? 'localcode.online.enable' : 'localcode.online.disable'));
}

function renderAutoPools(card: HTMLElement, context: ISettingsPageContext): void {
	const pools = [
		{ key: 'localcode.auto.localModels', label: localize('lcs.auto.local', "Local and Shared Models"), empty: localize('lcs.auto.local.all', "All local and shared models") },
		{ key: 'localcode.auto.onlineModels', label: localize('lcs.auto.online', "Online Models"), empty: localize('lcs.auto.online.all', "All free online models (paid models only when chosen)") },
	];
	for (const pool of pools) {
		const value = context.getValue<string[]>(pool.key) ?? [];
		const { controls } = renderRow(card, pool.label, value.length ? value.join(', ') : pool.empty);
		renderButton(controls, context.store, localize('lcs.auto.choose', "Choose"), {}, () => context.runCommand('localcode.chooseAutoModels'));
	}
}

function renderSharing(card: HTMLElement, context: ISettingsPageContext): void {
	const sharing = context.info?.sharing;
	if (!sharing) {
		renderLoading(card);
		return;
	}
	if (sharing.sharing) {
		const { controls } = renderRow(card, localize('lcs.share.on', "Sharing This Computer's Models"), localize('lcs.share.on.description', "Students on the same network join with this code"));
		if (sharing.joinCode) {
			const code = append(controls, $('span.lcs-join-code'));
			code.textContent = sharing.joinCode;
			code.setAttribute('aria-label', localize('lcs.share.code', "Join code {0}", sharing.joinCode.split('').join(' ')));
		}
		renderButton(controls, context.store, localize('lcs.share.stop', "Stop Sharing"), {}, () => context.runCommand('localcode.share.stop'));
	} else {
		const { controls } = renderRow(card, localize('lcs.share', "Share This Computer's Models"), localize('lcs.share.description', "Let computers on the same network use this computer's local models, with a join code"));
		renderButton(controls, context.store, localize('lcs.share.start', "Start Sharing"), { kind: 'primary', icon: Codicon.broadcast }, () => context.runCommand('localcode.share.start'));
	}
	const joined = sharing.joinedHosts;
	const { controls } = renderRow(card,
		localize('lcs.join', "Use Another Computer's Models"),
		joined.length ? localize('lcs.join.joined', "Joined: {0}", joined.map(host => host.name).join(', ')) : localize('lcs.join.description', "Join a teacher's or classmate's computer that shares its models"));
	renderButton(controls, context.store, localize('lcs.join.button', "Join"), {}, () => context.runCommand('localcode.shared.join'));
	if (joined.length) {
		renderButton(controls, context.store, localize('lcs.leave', "Leave"), {}, () => context.runCommand('localcode.shared.leave'));
	}
}

function renderNearby(card: HTMLElement, context: ISettingsPageContext): void {
	const hosts = context.info?.nearbyHosts;
	if (!hosts) {
		renderLoading(card);
	} else if (!hosts.length) {
		renderNote(card, localize('lcs.nearby.none', "No computers on this network are sharing models right now."));
	} else {
		for (const host of hosts) {
			const { controls } = renderRow(card, host.name, localize('lcs.nearby.detail', "{0} models · answering {1} of {2}", host.models, host.busy, host.max));
			renderButton(controls, context.store, localize('lcs.join.button', "Join"), {}, () => context.runCommand('localcode.shared.join'));
		}
	}
}

function renderUsage(card: HTMLElement, context: ISettingsPageContext): void {
	const usage = context.info?.usage;
	if (!usage) {
		renderLoading(card);
		return;
	}
	if (!usage.enabled) {
		const { controls } = renderRow(card, localize('lcs.usage.off', "The Savings Meter Is Off"), localize('lcs.usage.off.description', "LocalCode is not counting AI requests. Turn it on to see where your requests run and how much you save."));
		renderButton(controls, context.store, localize('lcs.usage.turnOn', "Turn On"), { kind: 'primary' }, () => context.setValue('localcode.savings.enabled', true));
		return;
	}
	if (!usage.hasData || !usage.requests) {
		renderNote(card, localize('lcs.usage.empty', "No AI requests counted yet. Ask LocalCode something in chat, then come back."));
		return;
	}
	const headline = append(card, $('.lcs-usage-headline'));
	append(headline, $('.lcs-usage-saved')).textContent = usage.saved;
	append(headline, $('.lcs-usage-caption')).textContent = localize('lcs.usage.saved', "saved compared with paid AI coding tools (estimate)");
	const stats = append(card, $('.lcs-stats'));
	renderStat(stats, usage.requests.toLocaleString(), localize('lcs.usage.requests', "AI requests"));
	renderStat(stats, usage.days.toLocaleString(), localize('lcs.usage.days', "Days used"));
	renderStat(stats, (usage.promptTokens + usage.completionTokens).toLocaleString(), localize('lcs.usage.tokens', "Tokens"));
	renderStat(stats, localize('lcs.usage.mb', "{0} MB", usage.todayMB), localize('lcs.usage.today', "Online data today"));
	const meters = append(card, $('.lcs-meters'));
	renderShare(meters, localize('lcs.usage.local', "On this computer"), usage.percent.local);
	renderShare(meters, localize('lcs.usage.shared', "On shared computers"), usage.percent.shared);
	renderShare(meters, localize('lcs.usage.online', "On free online models"), usage.percent.online);
	renderShare(meters, localize('lcs.usage.offline', "While offline"), usage.percent.offline);
	renderRow(card, localize('lcs.usage.api', "Same Tokens on a Paid AI API"), usage.apiCost);
	renderRow(card, localize('lcs.usage.plan', "Paid AI Editor Plan"), usage.subscriptionCost);
	if (usage.paidRequests) {
		renderNote(card, localize('lcs.usage.paid', "{0} requests on your own API keys are paid, so they are not counted as savings.", usage.paidRequests));
	}
	const { controls } = renderRow(card, localize('lcs.usage.share', "Share Your Savings"), localize('lcs.usage.private', "These numbers stay on this computer and are never sent anywhere"));
	renderButton(controls, context.store, localize('lcs.usage.details', "Details and Copy"), {}, () => context.runCommand('localcode.showSavings'));
}

//#endregion

const LANGUAGES: readonly ISelectOption[] = [
	{ value: 'auto', label: localize('lcs.language.auto', "Same as the Editor") },
	...['English', 'Urdu', 'Hindi', 'Bengali', 'Arabic', 'Spanish', 'Portuguese', 'French', 'Indonesian', 'Turkish', 'Chinese'].map(language => ({ value: language, label: language })),
];

const DENSITIES: readonly ISelectOption[] = [
	{ value: 'default', label: localize('lcs.density.default', "Comfortable") },
	{ value: 'compact', label: localize('lcs.density.compact', "Compact") },
];

const TAB_STYLES: readonly ISelectOption[] = [
	{ value: 'connected', label: localize('lcs.tabStyle.connected', "Connected to the Editor") },
	{ value: 'pill', label: localize('lcs.tabStyle.pill', "Pills") },
];

const ANIMATIONS: readonly ISelectOption[] = [
	{ value: 'auto', label: localize('lcs.animations.auto', "Automatic") },
	{ value: 'full', label: localize('lcs.animations.full', "Full") },
	{ value: 'reduced', label: localize('lcs.animations.reduced', "Reduced (Fades Only)") },
	{ value: 'off', label: localize('lcs.animations.off', "Off") },
];

const UPDATE_MODES: readonly ISelectOption[] = [
	{ value: 'default', label: localize('lcs.updates.default', "Automatically") },
	{ value: 'start', label: localize('lcs.updates.start', "When LocalCode Starts") },
	{ value: 'manual', label: localize('lcs.updates.manual', "Only When I Check") },
	{ value: 'none', label: localize('lcs.updates.none', "Never") },
];

/** The pages of the LocalCode Settings editor, in sidebar order. */
export function settingsPages(): readonly ISettingsPage[] {
	return [
		{
			id: 'general',
			label: localize('lcs.page.general', "General"),
			icon: Codicon.gear,
			groups: [
				{
					rows: [
						{ kind: 'custom', label: localize('lcs.accounts', "AI Accounts"), keywords: 'claude code codex api key account', render: renderAccounts },
						{ kind: 'buttons', label: localize('lcs.setup', "Setup Guide"), description: localize('lcs.setup.description', "Go through the first-run setup again: language, theme, models, battery, sharing"), buttons: () => [{ label: localize('lcs.open', "Open"), run: context => context.runCommand('localcode.setup') }] },
					],
				},
				{
					title: localize('lcs.group.preferences', "Preferences"),
					rows: [
						{ kind: 'buttons', label: localize('lcs.editorSettings', "Editor Settings"), description: localize('lcs.editorSettings.description', "Configure font, formatting, minimap and more"), keywords: 'vs code settings', buttons: () => [{ label: localize('lcs.open', "Open"), run: context => context.runCommand('workbench.action.openSettings') }] },
						{ kind: 'buttons', label: localize('lcs.keybindings', "Keyboard Shortcuts"), description: localize('lcs.keybindings.description', "Configure keyboard shortcuts"), keywords: 'keybindings keys', buttons: () => [{ label: localize('lcs.open', "Open"), run: context => context.runCommand('workbench.action.openGlobalKeybindings') }] },
						{ kind: 'buttons', label: localize('lcs.import', "Import Settings from VS Code"), description: localize('lcs.import.description', "Import settings, extensions and keyboard shortcuts from VS Code"), keywords: 'migrate', buttons: () => [{ label: localize('lcs.import.button', "Import"), run: context => context.actions.importFromVSCode() }] },
						{ kind: 'buttons', label: localize('lcs.prompts', "Reset \"Don't Ask Again\" Dialogs"), description: localize('lcs.prompts.description', "See warnings and tips that you've hidden"), keywords: 'confirm warning tips hidden', buttons: () => [{ label: localize('lcs.prompts.button', "Show"), run: context => context.actions.resetHiddenPrompts(context.info?.installOfferHidden ?? false) }] },
					],
				},
				{
					title: localize('lcs.group.updates', "Updates"),
					rows: [
						{ kind: 'select', key: 'update.mode', label: localize('lcs.updates', "Check for Updates"), description: localize('lcs.updates.description', "New LocalCode versions: on Windows they download and install on restart; on macOS LocalCode offers the download"), keywords: 'update version upgrade new release', options: () => UPDATE_MODES },
						{ kind: 'buttons', label: localize('lcs.updates.now', "Check Now"), description: localize('lcs.updates.now.description', "See if a newer version of LocalCode is available"), keywords: 'update version upgrade', buttons: () => [{ label: localize('lcs.updates.check', "Check"), run: context => context.runCommand('update.checkForUpdate') }] },
					],
				},
				{
					title: localize('lcs.group.chat', "Chat"),
					rows: [
						{ kind: 'select', key: 'localcode.explanationLanguage', label: localize('lcs.language', "Explanation Language"), description: localize('lcs.language.description', "Language of chat explanations; code stays in English"), keywords: 'urdu hindi translate', options: () => LANGUAGES },
						{ kind: 'switch', key: 'localcode.chat.answerInfo', label: localize('lcs.answerInfo', "Answer Details"), description: localize('lcs.answerInfo.description', "Show the model, where it ran, time, tokens and data used under each chat answer") },
					],
				},
			],
		},
		{
			id: 'appearance',
			label: localize('lcs.page.appearance', "Appearance"),
			icon: Codicon.paintcan,
			groups: [
				{
					title: localize('lcs.group.theme', "Theme"),
					rows: [
						{ kind: 'custom', label: localize('lcs.theme', "Color Theme"), keywords: 'dark light colors appearance', render: renderTheme },
						{ kind: 'switch', key: 'window.autoDetectColorScheme', label: localize('lcs.followSystem', "Match the System"), description: localize('lcs.followSystem.description', "Switch between LocalCode Dark and LocalCode Light when your computer switches between dark and light mode"), keywords: 'dark light mode automatic os system appearance' },
					],
				},
				{
					title: localize('lcs.group.layout', "Layout"),
					rows: [
						{ kind: 'custom', label: localize('lcs.layout', "Window Layout"), keywords: 'agent editor chat maximize', render: renderWindowLayout },
						{ kind: 'switch', key: 'workbench.experimental.modernUI', label: localize('lcs.modernLayout', "Floating Panels"), description: localize('lcs.modernLayout.description', "Show the side bars and the bottom panel as rounded cards with small gaps between them"), keywords: 'modern ui cards rounded layout design' },
						{ kind: 'select', key: 'window.density.layout', label: localize('lcs.density', "Spacing"), description: localize('lcs.density.description', "Compact removes the gaps between panels and tightens their spacing to fit more on small screens"), keywords: 'density compact comfortable gaps small screen', options: () => DENSITIES },
						{ kind: 'select', key: 'workbench.experimental.modernUIEditorTabStyle', label: localize('lcs.tabStyle', "Editor Tabs"), description: localize('lcs.tabStyle.description', "How open files look above the editor when Floating Panels is on"), keywords: 'tabs pill connected', options: () => TAB_STYLES },
						{ kind: 'switch', key: 'localcode.ui.autoCollapse', label: localize('lcs.autoCollapse', "Make Room in Small Windows"), description: localize('lcs.autoCollapse.description', "Hide the chat in narrow windows, and the side bar in very narrow ones; they come back when the window is wider. A side bar you open yourself stays open."), keywords: 'responsive narrow small window collapse hide chat sidebar' },
					],
				},
				{
					title: localize('lcs.group.motion', "Motion and Effects"),
					description: localize('lcs.group.motion.description', "LocalCode's animations are short and only fade or move things, so they stay light on older computers."),
					rows: [
						{ kind: 'select', key: 'localcode.ui.animations', label: localize('lcs.animations', "Animations"), description: localize('lcs.animations.description', "Automatic turns animations down while reduced motion is on or while LocalCode saves battery, memory or heat"), keywords: 'motion animation reduce transitions performance slow battery', options: () => ANIMATIONS },
						{ kind: 'switch', key: 'workbench.modernUIFrostedGlass', label: localize('lcs.frostedGlass', "Frosted Glass"), description: localize('lcs.frostedGlass.description', "Blurred, see-through backgrounds for menus and pop-ups. Uses more graphics power; leave it off on older computers."), keywords: 'blur transparency glass effects performance' },
					],
				},
			],
		},
		{
			id: 'vscodeSettings',
			label: localize('lcs.page.vscode', "VS Code Settings"),
			icon: Codicon.settings,
			link: context => context.runCommand('workbench.action.openSettings'),
		},
		{
			id: 'usage',
			label: localize('lcs.page.usage', "Usage"),
			icon: Codicon.graph,
			separatorBefore: true,
			groups: [
				{ rows: [{ kind: 'custom', label: localize('lcs.page.usage', "Usage"), keywords: 'savings money requests tokens stats', render: renderUsage }] },
				{
					title: localize('lcs.group.meter', "Savings Meter"),
					rows: [
						{ kind: 'switch', key: 'localcode.savings.enabled', label: localize('lcs.savings', "Count Requests and Savings"), description: localize('lcs.savings.description', "Count AI requests and estimate the money saved. The numbers stay on this computer.") },
					],
				},
			],
		},
		{
			id: 'models',
			label: localize('lcs.page.models', "Models"),
			icon: Codicon.package,
			groups: [
				{ title: localize('lcs.group.local', "On This Computer"), rows: [{ kind: 'custom', label: localize('lcs.group.local', "On This Computer"), keywords: 'ollama lm studio install local models', render: renderLocalModels }] },
				{ title: localize('lcs.group.shared', "From Shared Computers"), rows: [{ kind: 'custom', label: localize('lcs.group.shared', "From Shared Computers"), keywords: 'classroom shared', render: renderSharedModels }] },
				{
					title: localize('lcs.group.servers', "Servers"),
					rows: [
						{ kind: 'switch', key: 'localcode.autoDetect', label: localize('lcs.autoDetect', "Find Local Servers"), description: localize('lcs.autoDetect.description', "Look for Ollama, LM Studio, llama.cpp, vLLM, Jan, KoboldCpp and GPT4All on their usual ports") },
						{ kind: 'buttons', label: localize('lcs.endpoints', "Other Servers"), description: localize('lcs.endpoints.description', "Add servers on other ports or computers, with an optional API key"), keywords: 'endpoints openai compatible url', buttons: () => [{ label: localize('lcs.editJson', "Edit in settings.json"), run: context => context.runCommand('workbench.action.openSettings', '@id:localcode.endpoints') }] },
						{ kind: 'number', key: 'localcode.refreshIntervalSeconds', label: localize('lcs.refreshInterval', "Check for New Models Every (Seconds)"), min: 5, max: 3600 },
						{ kind: 'number', key: 'localcode.contextLength', label: localize('lcs.contextLength', "Context Length"), description: localize('lcs.contextLength.description', "Tokens of context asked from local models. More context uses more memory."), min: 2048, max: 1048576 },
						{ kind: 'switch', key: 'localcode.localModels.suggestOnStartup', label: localize('lcs.suggestModel', "Offer to Install a Model"), description: localize('lcs.suggestModel.description', "When no local model is installed, offer one that suits this computer") },
					],
				},
				{ title: localize('lcs.group.paid', "Your Own API Keys (Paid)"), description: localize('lcs.group.paid.description', "Requests on these models are billed to your account with the provider. Keys are kept in the system keychain."), rows: [
					{ kind: 'custom', label: localize('lcs.group.paid', "Your Own API Keys (Paid)"), keywords: 'anthropic openai claude gpt api key', render: (card, context) => renderProviders(card, context, true) },
					{ kind: 'switch', key: 'localcode.paidModels.confirm', label: localize('lcs.paidConfirm', "Ask Before Using Paid Models"), description: localize('lcs.paidConfirm.description', "Auto uses local models first, then free online models, and your API keys only as the last resort. Ask before each chat message that would use a paid model, and suggest free models for the same task."), keywords: 'confirm bill cost money paid api key free local first' },
				] },
			],
		},
		{
			id: 'auto',
			label: localize('lcs.page.auto', "Auto"),
			icon: Codicon.sparkle,
			groups: [
				{
					description: localize('lcs.auto.description', "Auto picks a model for each request from the models below: local and shared models first, free online models when no local one can answer, and paid models on your API keys last, after asking you. Auto (Local) uses only local and shared models, Auto (Online) only online models."),
					rows: [
						{ kind: 'custom', label: localize('lcs.auto.pools', "Auto Models"), keywords: 'auto pool choose models', render: renderAutoPools },
						{ kind: 'buttons', label: localize('lcs.auto.mode', "Auto Mode"), description: localize('lcs.auto.mode.description', "Switch the chat between Auto, Auto (Local) and Auto (Online)"), buttons: () => [{ label: localize('lcs.auto.switch', "Switch"), run: context => context.runCommand('localcode.switchAutoMode') }] },
					],
				},
			],
		},
		{
			id: 'online',
			label: localize('lcs.page.online', "Online Models"),
			icon: Codicon.globe,
			groups: [
				{
					rows: [
						{ kind: 'custom', label: localize('lcs.online', "Free Online Models"), keywords: 'internet cloud', render: renderOnlineSwitch },
						{ kind: 'buttons', label: localize('lcs.online.refresh', "Model Lists"), description: localize('lcs.online.refresh.description', "Lists are updated once a day. Fetch the latest now."), buttons: () => [{ label: localize('lcs.models.refresh', "Refresh"), run: context => context.runCommand('localcode.online.refresh') }] },
						{ kind: 'text', key: 'localcode.online.imageModel', label: localize('lcs.imageModel', "Image Model"), description: localize('lcs.imageModel.description', "Used to make images when a Pollinations key is saved") },
					],
				},
				{ title: localize('lcs.group.free', "Free Providers"), rows: [{ kind: 'custom', label: localize('lcs.group.free', "Free Providers"), keywords: 'pollinations openrouter groq gemini ovhcloud key', render: (card, context) => renderProviders(card, context, false) }] },
			],
		},
		{
			id: 'agents',
			label: localize('lcs.page.agents', "Agents"),
			icon: Codicon.robot,
			groups: [
				{
					title: localize('lcs.group.agent', "Agent"),
					rows: [
						{ kind: 'number', key: 'localcode.agent.maxSteps', label: localize('lcs.maxSteps', "Maximum Steps"), description: localize('lcs.maxSteps.description', "Most tool calls (reading files, editing, running commands) in one agent request"), min: 1, max: 200 },
						{ kind: 'switch', key: 'localcode.agent.smartStart', label: localize('lcs.smartStart', "Smart Start"), description: localize('lcs.smartStart.description', "Give the agent a project map and the files related to the request before it starts") },
						{ kind: 'switch', key: 'localcode.agent.helpers', label: localize('lcs.helpers', "Helper Agents"), description: localize('lcs.helpers.description', "Send search and reading jobs to helper agents that run at the same time (never paid models, never edit files)") },
						{ kind: 'number', key: 'localcode.agent.maxHelpers', label: localize('lcs.maxHelpers', "Most Helper Agents at Once"), description: localize('lcs.maxHelpers.description', "How many helper agents can run at the same time"), min: 1, max: 6 },
						{ kind: 'switch', key: 'localcode.agent.applyCodeBlocks', label: localize('lcs.applyCodeBlocks', "Turn Code in Replies into Edits"), description: localize('lcs.applyCodeBlocks.description', "When the model writes a file's code in its reply, offer it as an edit you can Keep or Undo") },
					],
				},
				{
					title: localize('lcs.group.refine', "Prompt Refinement"),
					rows: [
						{ kind: 'switch', key: 'localcode.promptRefinement.enabled', label: localize('lcs.refine', "Refine Requests"), description: localize('lcs.refine.description', "Rewrite requests into clearer prompts with a local model before answering") },
						{ kind: 'select', key: 'localcode.promptRefinement.model', label: localize('lcs.refine.model', "Refinement Model"), description: localize('lcs.refine.model.description', "Automatic uses the smallest local model of 7B or more"), options: context => modelOptions(context, localize('lcs.automatic', "Automatic")) },
						{ kind: 'number', key: 'localcode.promptRefinement.timeoutMs', label: localize('lcs.refine.timeout', "Longest Refinement Time (ms)"), description: localize('lcs.refine.timeout.description', "After this, the original request is used"), min: 500, max: 60000 },
					],
				},
			],
		},
		{
			id: 'tools',
			label: localize('lcs.page.tools', "Tools & MCP"),
			icon: Codicon.tools,
			groups: [
				{
					title: localize('lcs.group.mcp', "MCP Tools"),
					description: localize('lcs.group.mcp.description', "Tools from MCP servers and other extensions that the agent can use. Small models are offered fewer tools so they stay accurate."),
					rows: [
						{
							kind: 'select', key: 'localcode.agent.mcpTools', label: localize('lcs.mcpTools', "Offer MCP Tools"), description: localize('lcs.mcpTools.description', "Automatic offers the tools that fit the request and the model's size"), keywords: 'mcp server tools extension',
							options: () => [
								{ value: 'auto', label: localize('lcs.mcpTools.auto', "Automatic") },
								{ value: 'all', label: localize('lcs.mcpTools.all', "All Enabled Tools") },
								{ value: 'off', label: localize('lcs.mcpTools.off', "Off") },
							],
						},
						{ kind: 'number', key: 'localcode.agent.maxExternalTools', label: localize('lcs.maxExternalTools', "Most Tools Offered"), description: localize('lcs.maxExternalTools.description', "0 picks a number from the model's size"), min: 0, max: 128 },
						{
							kind: 'buttons', label: localize('lcs.mcpServers', "MCP Servers"), description: localize('lcs.mcpServers.description', "Connect radare2, Ghidra or IDA Pro, or manage the servers you added"), keywords: 'ghidra radare2 ida reverse engineering mcp',
							buttons: () => [
								{ label: localize('lcs.mcpPresets', "Add RE Tools"), primary: true, run: context => context.runCommand('localcode.mcp.presets') },
								{ label: localize('lcs.mcpManage', "Manage Servers"), run: context => context.runCommand('workbench.mcp.listServer') },
							],
						},
					],
				},
				{
					title: localize('lcs.group.web', "Web Search"),
					description: localize('lcs.group.web.description', "Lets the agent search the web and read pages. Only short search words and page addresses are sent, never your code."),
					rows: [
						{ kind: 'switch', key: 'localcode.webSearch.enabled', label: localize('lcs.web', "Web Search for the Agent"), keywords: 'internet browse duckduckgo searxng' },
						{
							kind: 'select', key: 'localcode.webSearch.provider', label: localize('lcs.web.provider', "Search With"),
							options: () => [
								{ value: 'auto', label: localize('lcs.web.auto', "Automatic") },
								{ value: 'duckduckgo', label: 'DuckDuckGo' },
								{ value: 'searxng', label: 'SearXNG' },
								{ value: 'docsOnly', label: localize('lcs.web.docsOnly', "Documentation Sites Only") },
							],
						},
						{ kind: 'text', key: 'localcode.webSearch.searxngUrl', label: localize('lcs.web.searxng', "SearXNG Address"), description: localize('lcs.web.searxng.description', "Your own SearXNG server, for example http://localhost:8888"), placeholder: 'http://localhost:8888' },
						{ kind: 'switch', key: 'localcode.webSearch.confirm', label: localize('lcs.web.confirm', "Ask Before Each Search"), description: localize('lcs.web.confirm.description', "Show each search and page before the agent opens it") },
					],
				},
				{
					title: localize('lcs.group.security', "Security Scan"),
					rows: [
						{ kind: 'custom', label: localize('lcs.security.scan', "Security Scan"), keywords: 'opengrep semgrep vulnerabilities secrets scan', render: renderSecurityScan },
						{
							kind: 'select', key: 'localcode.security.engine', label: localize('lcs.security.engine', "Scanner"), description: localize('lcs.security.engine.description', "OpenGrep finds security bugs; secrets are always checked"),
							options: () => [
								{ value: 'auto', label: localize('lcs.security.auto', "Automatic") },
								{ value: 'opengrep', label: 'OpenGrep' },
								{ value: 'secretsOnly', label: localize('lcs.security.secretsOnly', "Secrets Only") },
							],
						},
						{
							kind: 'select', key: 'localcode.security.minSeverity', label: localize('lcs.security.severity', "Show Findings From"),
							options: () => [
								{ value: 'error', label: localize('lcs.security.error', "Errors") },
								{ value: 'warning', label: localize('lcs.security.warning', "Warnings and Errors") },
								{ value: 'info', label: localize('lcs.security.info', "Everything") },
							],
						},
						{ kind: 'switch', key: 'localcode.security.scanOnSave', label: localize('lcs.security.onSave', "Check for Secrets on Save") },
					],
				},
				{
					title: localize('lcs.group.projectCheck', "Project Check"),
					description: localize('lcs.group.projectCheck.description', "Before you trust a new folder, LocalCode can look for code that runs on its own, harmful code, risky dependencies and bundled programs. Nothing from the project is run."),
					rows: [
						{ kind: 'custom', label: localize('lcs.projectCheck', "Project Check"), keywords: 'scan trust malware harm new folder report', render: renderProjectCheck },
						{ kind: 'switch', key: 'localcode.projectCheck.enabled', label: localize('lcs.projectCheck.enabled', "Check New Projects"), description: localize('lcs.projectCheck.enabled.description', "Offer a scan the first time you open a folder with code that you haven't trusted yet") },
						{ kind: 'number', key: 'localcode.projectCheck.minCodeFiles', label: localize('lcs.projectCheck.minCodeFiles', "Minimum Code Files"), description: localize('lcs.projectCheck.minCodeFiles.description', "Only offer the check for folders with at least this many code files"), min: 1, max: 100000 },
						{ kind: 'switch', key: 'localcode.projectCheck.watchForChanges', label: localize('lcs.projectCheck.watch', "Re-Check on Changes"), description: localize('lcs.projectCheck.watch.description', "Check edited tasks, install scripts, Git hooks and dependency files again and warn about new risky items") },
						{
							kind: 'select', key: 'localcode.projectCheck.osv', label: localize('lcs.projectCheck.osv', "Look Up Known Vulnerabilities"), description: localize('lcs.projectCheck.osv.description', "Send package names and versions, never code, to osv.dev to find vulnerable dependencies"), keywords: 'osv dependencies cve',
							options: () => [
								{ value: 'ask', label: localize('lcs.projectCheck.osv.ask', "Ask First") },
								{ value: 'on', label: localize('lcs.projectCheck.osv.on', "Always") },
								{ value: 'off', label: localize('lcs.projectCheck.osv.off', "Off") },
							],
						},
						{ kind: 'custom', label: localize('lcs.osv.permission', "osv.dev Permission"), keywords: 'osv consent reset allow', render: renderOsvPermission },
						{ kind: 'switch', key: 'localcode.projectCheck.aiReview.enabled', label: localize('lcs.projectCheck.ai', "AI Review"), description: localize('lcs.projectCheck.ai.description', "Let a model on this computer review the riskiest files. Code never leaves this computer.") },
						{
							kind: 'select', key: 'localcode.projectCheck.deepScan', label: localize('lcs.projectCheck.deepScan', "Deep Scan with OpenGrep"), description: localize('lcs.projectCheck.deepScan.description', "Look for security bugs with OpenGrep during the check"), keywords: 'opengrep semgrep bugs',
							options: () => [
								{ value: 'auto', label: localize('lcs.projectCheck.deepScan.auto', "When Installed") },
								{ value: 'always', label: localize('lcs.projectCheck.deepScan.always', "Always, with More Time") },
								{ value: 'never', label: localize('lcs.projectCheck.deepScan.never', "Never") },
							],
						},
					],
				},
			],
		},
		{
			id: 'reverseEngineering',
			label: localize('lcs.page.re', "Reverse Engineering"),
			icon: Codicon.fileBinary,
			groups: [
				{
					rows: [
						{
							kind: 'buttons', label: localize('lcs.re.inspect', "Inspect a Binary"), description: localize('lcs.re.inspect.description', "Headers, imports, strings and hex of an executable, library, app or wasm file. Also in the Explorer's right-click menu."), keywords: 'exe dll elf macho apk wasm hex',
							buttons: () => [
								{ label: localize('lcs.re.open', "Open File"), run: context => context.runCommand('localcode.re.openBinary') },
								{ label: localize('lcs.re.analyze', "Explain with AI"), primary: true, run: context => context.runCommand('localcode.re.analyze') },
							],
						},
					],
				},
				{
					title: localize('lcs.group.engines', "Engines"),
					description: localize('lcs.group.engines.description', "Free open-source tools the AI uses to disassemble, decompile and check files. Each downloads once from its official release and is checked before use."),
					rows: [{ kind: 'custom', label: localize('lcs.group.engines', "Engines"), keywords: 'rizin jadx ilspy wabt capa floss yara die detect it easy opengrep ghidra pycdc python webcrack javascript frida decompiler disassembler install', render: renderReTools }],
				},
				{
					title: localize('lcs.group.reAgent', "Chat and Agent"),
					rows: [
						{
							kind: 'select', key: 'localcode.re.agentTools', label: localize('lcs.re.agentTools', "Offer RE Tools"), description: localize('lcs.re.agentTools.description', "Automatic offers them with /re, or when a binary is attached or open"),
							options: () => [
								{ value: 'auto', label: localize('lcs.re.agentTools.auto', "Automatic") },
								{ value: 'always', label: localize('lcs.re.agentTools.always', "Always") },
								{ value: 'off', label: localize('lcs.re.agentTools.off', "Off") },
							],
						},
						{
							kind: 'select', key: 'localcode.reMode.detail', label: localize('lcs.re.detail', "Explanations in /re"), keywords: 'learn assembly',
							options: () => [
								{ value: 'stepByStep', label: localize('lcs.re.stepByStep', "Step by Step") },
								{ value: 'concise', label: localize('lcs.re.concise', "Short") },
							],
						},
						{
							kind: 'select', key: 'localcode.re.analysisDepth', label: localize('lcs.re.depth', "Analysis Depth"), description: localize('lcs.re.depth.description', "Full analysis finds more functions but takes longer on big files"),
							options: () => [
								{ value: 'quick', label: localize('lcs.re.quick', "Quick") },
								{ value: 'full', label: localize('lcs.re.full', "Full") },
							],
						},
						{ kind: 'switch', key: 'localcode.re.preferSystemTools', label: localize('lcs.re.preferSystem', "Use Tools Already Installed"), description: localize('lcs.re.preferSystem.description', "Use a tool found on this computer instead of downloading it") },
						{ kind: 'switch', key: 'localcode.re.dynamic.enabled', label: localize('lcs.re.dynamic', "Dynamic Analysis"), description: localize('lcs.re.dynamic.description', "Let the agent run programs under Frida or the debugger. You confirm every run. Only run files you trust, or use a virtual machine."), keywords: 'frida lldb debug run' },
					],
				},
			],
		},
		{
			id: 'codebase',
			label: localize('lcs.page.codebase', "Codebase Search"),
			icon: Codicon.search,
			groups: [
				{
					description: localize('lcs.codebase.description', "Finds the code that answers a question with #codebase or @codebase in chat. The index is built on this computer by a small local embedding model."),
					rows: [
						{ kind: 'custom', label: localize('lcs.codebase.index', "Codebase Index"), keywords: 'embedding index semantic search', render: renderCodebase },
						{ kind: 'switch', key: 'localcode.codebase.enabled', label: localize('lcs.codebase.enabled', "Codebase Search") },
						{ kind: 'switch', key: 'localcode.codebase.autoContext', label: localize('lcs.codebase.autoContext', "Add Code to Questions Automatically"), description: localize('lcs.codebase.autoContext.description', "In Ask mode, add matching code when a question is about this project") },
						{ kind: 'text', key: 'localcode.codebase.embeddingModel', label: localize('lcs.codebase.model', "Embedding Model"), description: localize('lcs.codebase.model.description', "Leave empty to pick an installed one automatically"), placeholder: 'nomic-embed-text' },
						{ kind: 'number', key: 'localcode.codebase.maxFiles', label: localize('lcs.codebase.maxFiles', "Most Files Indexed"), min: 100, max: 50000 },
						{ kind: 'number', key: 'localcode.codebase.maxFileSizeKB', label: localize('lcs.codebase.maxSize', "Largest File (KB)"), min: 16, max: 8192 },
					],
				},
			],
		},
		{
			id: 'tab',
			label: localize('lcs.page.tab', "Tab"),
			icon: Codicon.wand,
			groups: [
				{
					rows: [
						{ kind: 'switch', key: 'localcode.autocomplete.enabled', label: localize('lcs.tab', "Tab Autocomplete"), description: localize('lcs.tab.description', "Suggest the next code as you type; press Tab to accept"), keywords: 'autocomplete completion inline' },
						{ kind: 'select', key: 'localcode.autocomplete.model', label: localize('lcs.tab.model', "Tab Model"), description: localize('lcs.tab.model.description', "Automatic picks the best small code model"), options: context => modelOptions(context, context.info?.tabModel ? localize('lcs.automaticNow', "Automatic (now {0})", context.info.tabModel) : localize('lcs.automatic', "Automatic")) },
						{ kind: 'number', key: 'localcode.autocomplete.debounceMs', label: localize('lcs.tab.debounce', "Delay After Typing (ms)"), description: localize('lcs.tab.debounce.description', "Pause before a suggestion is requested"), min: 0, max: 2000 },
						{ kind: 'number', key: 'localcode.autocomplete.maxTokens', label: localize('lcs.tab.maxTokens', "Longest Suggestion (Tokens)"), min: 8, max: 1024 },
					],
				},
			],
		},
		{
			id: 'learn',
			label: localize('lcs.page.learn', "Learn Mode"),
			icon: Codicon.mortarBoard,
			separatorBefore: true,
			groups: [
				{
					rows: [
						{ kind: 'switch', key: 'localcode.learnMode.enabled', label: localize('lcs.learn', "Learn Mode"), description: localize('lcs.learn.description', "The AI acts as a tutor: hints and guiding questions instead of finished answers, and no file edits or commands"), keywords: 'tutor student teach' },
						{ kind: 'switch', key: 'localcode.learnMode.allowSolutions', label: localize('lcs.learn.solutions', "Allow Full Solutions"), description: localize('lcs.learn.solutions.description', "Give the full solution when the student explicitly asks for it") },
						{ kind: 'buttons', label: localize('lcs.learn.progress', "Learning Progress"), description: localize('lcs.learn.progress.description', "Concepts practiced in Learn mode"), buttons: context => [{ label: context.info?.conceptCount ? localize('lcs.learn.showCount', "Show ({0})", context.info.conceptCount) : localize('lcs.learn.show', "Show"), run: c => c.runCommand('localcode.showLearningProgress') }] },
					],
				},
			],
		},
		{
			id: 'privacy',
			label: localize('lcs.page.privacy', "Privacy & Network"),
			icon: Codicon.shield,
			groups: [
				{
					title: localize('lcs.group.secrets', "Secrets"),
					rows: [
						{
							kind: 'select', key: 'localcode.secretGuard', label: localize('lcs.secretGuard', "Secret Guard"), description: localize('lcs.secretGuard.description', "What to do with passwords, keys and tokens before anything is sent to online models or shared computers"), keywords: 'password token redact',
							options: () => [
								{ value: 'redact', label: localize('lcs.secretGuard.redact', "Hide Secrets") },
								{ value: 'ask', label: localize('lcs.secretGuard.ask', "Ask First") },
								{ value: 'off', label: localize('lcs.secretGuard.off', "Off") },
							],
						},
					],
				},
				{
					title: localize('lcs.group.bandwidth', "Data"),
					rows: [
						{ kind: 'switch', key: 'localcode.lowBandwidth.enabled', label: localize('lcs.lowBandwidth', "Low Bandwidth Mode"), description: localize('lcs.lowBandwidth.description', "Send less context to online models and show the data used"), keywords: 'slow internet mobile data' },
						{ kind: 'number', key: 'localcode.lowBandwidth.dailyLimitMB', label: localize('lcs.dailyLimit', "Daily Data Limit (MB)"), description: localize('lcs.dailyLimit.description', "Online models stop for the day at this amount; 0 means no limit"), min: 0, max: 100000 },
					],
				},
			],
		},
		{
			id: 'power',
			label: localize('lcs.page.power', "Power"),
			icon: Codicon.zap,
			groups: [
				{
					rows: [
						{
							kind: 'select', key: 'localcode.powerSaving', label: localize('lcs.power', "Battery and Heat Mode"), description: localize('lcs.power.description', "Use smaller models and fewer background requests to save battery and keep the computer cool"), keywords: 'battery heat power saving',
							options: () => [
								{ value: 'auto', label: localize('lcs.power.auto', "Automatic (on Battery, Low Memory or Hot)") },
								{ value: 'on', label: localize('lcs.power.on', "Always On") },
								{ value: 'off', label: localize('lcs.power.off', "Off") },
							],
						},
					],
				},
			],
		},
		{
			id: 'classroom',
			label: localize('lcs.page.classroom', "Classroom"),
			icon: Codicon.organization,
			groups: [
				{ title: localize('lcs.group.sharing', "Sharing"), rows: [{ kind: 'custom', label: localize('lcs.group.sharing', "Sharing"), keywords: 'share join code teacher student network', render: renderSharing }] },
				{ title: localize('lcs.group.nearby', "Computers on This Network"), rows: [{ kind: 'custom', label: localize('lcs.group.nearby', "Computers on This Network"), keywords: 'nearby lan', render: renderNearby }] },
				{
					title: localize('lcs.group.shareSettings', "Sharing Settings"),
					rows: [
						{ kind: 'switch', key: 'localcode.shared.discover', label: localize('lcs.discover', "Find Shared Computers"), description: localize('lcs.discover.description', "Look for computers on the local network that share their models") },
						{ kind: 'number', key: 'localcode.share.port', label: localize('lcs.port', "Sharing Port"), min: 1024, max: 65535 },
						{ kind: 'number', key: 'localcode.share.maxConcurrent', label: localize('lcs.maxConcurrent', "Requests Answered at Once"), description: localize('lcs.maxConcurrent.description', "Requests from other computers answered at the same time while sharing"), min: 1, max: 32 },
					],
				},
			],
		},
		{
			id: 'docs',
			label: localize('lcs.page.docs', "Docs"),
			icon: Codicon.book,
			separatorBefore: true,
			link: context => context.openUrl(LOCAL_CODE_DOCS_URL),
		},
	];
}

/** The rows of all pages that match every word of the query, by page and group. */
export function searchSettings(pages: readonly ISettingsPage[], query: string): { page: ISettingsPage; group: ISettingsGroup; rows: ISettingsRow[] }[] {
	const words = query.toLowerCase().split(/\s+/).filter(word => word.length > 0);
	if (!words.length) {
		return [];
	}
	const results: { page: ISettingsPage; group: ISettingsGroup; rows: ISettingsRow[] }[] = [];
	for (const page of pages) {
		for (const group of page.groups ?? []) {
			const rows = group.rows.filter(row => {
				const text = [page.label, group.title, row.label, row.description, row.keywords, 'key' in row ? row.key : undefined].filter(Boolean).join(' ').toLowerCase();
				return words.every(word => text.includes(word));
			});
			if (rows.length) {
				results.push({ page, group, rows });
			}
		}
	}
	return results;
}
