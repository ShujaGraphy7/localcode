/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { parse } from '../../../../base/common/json.js';
import { OS } from '../../../../base/common/platform.js';
import { joinPath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { IProgressService, ProgressLocation } from '../../../../platform/progress/common/progress.js';
import { IQuickInputService, IQuickPickItem } from '../../../../platform/quickinput/common/quickInput.js';
import { IJSONEditingService } from '../../../services/configuration/common/jsonEditing.js';
import { IPathService } from '../../../services/path/common/pathService.js';
import { IUserDataProfileService } from '../../../services/userDataProfile/common/userDataProfile.js';
import { IExtensionsWorkbenchService } from '../../extensions/common/extensions.js';
import { LocalCodeSettingsCommands } from '../common/localCodeSettings.js';
import { extensionIdsToImport, HIDDEN_PROMPT_SETTINGS, IHiddenPromptSetting, keybindingsToImport, settingsToImport, vscodeExtensionsFile, vscodeUserFolder } from '../common/localCodeSettingsImport.js';

type ImportPart = 'settings' | 'keybindings' | 'extensions';

interface IImportItem extends IQuickPickItem {
	readonly part: ImportPart;
}

interface IHiddenPromptItem extends IQuickPickItem {
	readonly setting?: IHiddenPromptSetting;
	readonly installOffer?: boolean;
}

/** What was found in VS Code that LocalCode does not have yet. */
interface IImportPlan {
	readonly settings: [string, unknown][];
	readonly keybindings: unknown[];
	readonly extensionIds: string[];
}

function hiddenPromptLabel(key: string): string {
	switch (key) {
		case 'explorer.confirmDelete': return localize('lcs.prompt.confirmDelete', "Confirm before deleting files");
		case 'explorer.confirmDragAndDrop': return localize('lcs.prompt.confirmDragAndDrop', "Confirm before moving files by drag and drop");
		case 'explorer.confirmPasteNative': return localize('lcs.prompt.confirmPasteNative', "Confirm before pasting files from outside the editor");
		case 'window.confirmSaveUntitledWorkspace': return localize('lcs.prompt.confirmSaveWorkspace', "Ask to save an untitled workspace");
		case 'terminal.integrated.enableMultiLinePasteWarning': return localize('lcs.prompt.multiLinePaste', "Warn before pasting several lines into the terminal");
		case 'terminal.integrated.showExitAlert': return localize('lcs.prompt.exitAlert', "Show an alert when a terminal exits with an error");
		case 'git.confirmSync': return localize('lcs.prompt.gitSync', "Confirm before syncing Git changes");
		case 'git.confirmForcePush': return localize('lcs.prompt.gitForcePush', "Confirm before a Git force push");
		case 'git.confirmEmptyCommits': return localize('lcs.prompt.gitEmptyCommits', "Confirm before an empty Git commit");
		case 'git.confirmNoVerifyCommit': return localize('lcs.prompt.gitNoVerify', "Confirm before committing without checks");
		case 'git.confirmCommittedDelete': return localize('lcs.prompt.gitCommittedDelete', "Confirm before deleting a branch with commits");
		case 'git.ignoreMissingGitWarning': return localize('lcs.prompt.gitMissing', "Warn when Git is not installed");
		case 'git.ignoreLegacyWarning': return localize('lcs.prompt.gitLegacy', "Warn about an old Git version");
		case 'git.ignoreRebaseWarning': return localize('lcs.prompt.gitRebase', "Warn when a Git branch may have been rebased");
		case 'git.ignoreLimitWarning': return localize('lcs.prompt.gitLimit', "Warn when a repository has too many changes");
		case 'git.ignoreWindowsGit27Warning': return localize('lcs.prompt.gitWindows', "Warn about Git 2.27 on Windows");
		case 'extensions.ignoreRecommendations': return localize('lcs.prompt.recommendations', "Show extension recommendations");
		case 'security.promptForLocalFileProtocolHandling': return localize('lcs.prompt.localFileProtocol', "Ask before opening local files from links");
		case 'security.promptForRemoteFileProtocolHandling': return localize('lcs.prompt.remoteFileProtocol', "Ask before opening remote files from links");
		case 'localcode.localModels.suggestOnStartup': return localize('lcs.prompt.suggestModel', "Offer to install a local model when none is installed");
		default: return key;
	}
}

/**
 * The settings editor's tools that touch other components' settings: importing settings,
 * keybindings and extensions from VS Code, and showing again warnings that were hidden with
 * "Don't ask again".
 */
export class LocalCodeSettingsActions {

	constructor(
		@IFileService private readonly fileService: IFileService,
		@IPathService private readonly pathService: IPathService,
		@IUserDataProfileService private readonly userDataProfileService: IUserDataProfileService,
		@IJSONEditingService private readonly jsonEditingService: IJSONEditingService,
		@IExtensionsWorkbenchService private readonly extensionsWorkbenchService: IExtensionsWorkbenchService,
		@IQuickInputService private readonly quickInputService: IQuickInputService,
		@INotificationService private readonly notificationService: INotificationService,
		@IProgressService private readonly progressService: IProgressService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@ICommandService private readonly commandService: ICommandService,
		@ILogService private readonly logService: ILogService,
	) { }

	private async readJson(resource: URI): Promise<unknown> {
		try {
			const content = await this.fileService.readFile(resource);
			return parse(content.value.toString());
		} catch {
			return undefined;
		}
	}

	private async findImport(): Promise<IImportPlan | undefined> {
		const home = await this.pathService.userHome();
		const vscodeUser = vscodeUserFolder(home, OS);
		const [vscodeSettings, vscodeKeybindings, vscodeExtensions] = await Promise.all([
			this.readJson(joinPath(vscodeUser, 'settings.json')),
			this.readJson(joinPath(vscodeUser, 'keybindings.json')),
			this.readJson(vscodeExtensionsFile(home)),
		]);
		if (vscodeSettings === undefined && vscodeKeybindings === undefined && vscodeExtensions === undefined) {
			return undefined;
		}
		const profile = this.userDataProfileService.currentProfile;
		const [settings, keybindings] = await Promise.all([this.readJson(profile.settingsResource), this.readJson(profile.keybindingsResource)]);
		const installed = this.extensionsWorkbenchService.local.map(extension => extension.identifier.id);
		return {
			settings: settingsToImport(settings, vscodeSettings),
			keybindings: keybindingsToImport(keybindings, vscodeKeybindings),
			extensionIds: extensionIdsToImport(vscodeExtensions, installed),
		};
	}

	/** Imports what the user picks from VS Code. Settings already set in LocalCode are kept. */
	async importFromVSCode(): Promise<void> {
		const plan = await this.findImport();
		if (!plan) {
			this.notificationService.info(localize('lcs.import.notFound', "VS Code was not found on this computer, so there is nothing to import."));
			return;
		}
		const items: IImportItem[] = [];
		if (plan.settings.length) {
			items.push({ part: 'settings', label: localize('lcs.import.settings', "Settings"), description: localize('lcs.import.settingsCount', "{0} not set in LocalCode yet", plan.settings.length), picked: true });
		}
		if (plan.keybindings.length) {
			items.push({ part: 'keybindings', label: localize('lcs.import.keybindings', "Keyboard Shortcuts"), description: localize('lcs.import.keybindingsCount', "{0} new", plan.keybindings.length), picked: true });
		}
		if (plan.extensionIds.length) {
			items.push({ part: 'extensions', label: localize('lcs.import.extensions', "Extensions"), description: localize('lcs.import.extensionsCount', "{0} not installed in LocalCode, installed from Open VSX when available", plan.extensionIds.length), picked: true });
		}
		if (!items.length) {
			this.notificationService.info(localize('lcs.import.upToDate', "LocalCode already has your VS Code settings, keyboard shortcuts and extensions."));
			return;
		}
		const picked = await this.quickInputService.pick(items, {
			canPickMany: true,
			title: localize('lcs.import.title', "Import from VS Code"),
			placeHolder: localize('lcs.import.placeholder', "Choose what to import. Settings you already changed in LocalCode are kept."),
		});
		if (!picked?.length) {
			return;
		}
		const parts = new Set(picked.map(item => item.part));
		const profile = this.userDataProfileService.currentProfile;
		const results: string[] = [];
		try {
			if (parts.has('settings')) {
				await this.jsonEditingService.write(profile.settingsResource, plan.settings.map(([key, value]) => ({ path: [key], value })), true);
				results.push(localize('lcs.import.didSettings', "{0} settings", plan.settings.length));
			}
			if (parts.has('keybindings')) {
				await this.jsonEditingService.write(profile.keybindingsResource, plan.keybindings.map(value => ({ path: [-1], value })), true);
				results.push(localize('lcs.import.didKeybindings', "{0} keyboard shortcuts", plan.keybindings.length));
			}
		} catch (error) {
			this.logService.warn(`[LocalCode settings] import failed: ${toErrorMessage(error)}`);
			this.notificationService.error(localize('lcs.import.failed', "Could not import from VS Code: {0}", toErrorMessage(error)));
			return;
		}
		if (parts.has('extensions')) {
			results.push(await this.installExtensions(plan.extensionIds));
		}
		this.notificationService.info(localize('lcs.import.done', "Imported from VS Code: {0}.", results.join(', ')));
	}

	/** Installs extensions found on Open VSX, one after the other. Returns a summary. */
	private async installExtensions(ids: readonly string[]): Promise<string> {
		const cts = new CancellationTokenSource();
		try {
			return await this.progressService.withProgress({
				location: ProgressLocation.Notification,
				title: localize('lcs.import.installing', "Installing extensions from VS Code"),
				cancellable: true,
			}, async progress => {
				const found = await this.extensionsWorkbenchService.getExtensions(ids.map(id => ({ id })), cts.token);
				let installed = 0;
				for (const extension of found) {
					if (cts.token.isCancellationRequested) {
						break;
					}
					progress.report({ message: localize('lcs.import.installingOne', "{0} ({1} of {2})", extension.displayName || extension.identifier.id, installed + 1, found.length), increment: 100 / Math.max(1, found.length) });
					try {
						await this.extensionsWorkbenchService.install(extension, undefined, ProgressLocation.Window);
						installed++;
					} catch (error) {
						this.logService.warn(`[LocalCode settings] could not install ${extension.identifier.id}: ${toErrorMessage(error)}`);
					}
				}
				const missing = ids.length - found.length;
				return missing > 0
					? localize('lcs.import.didExtensionsMissing', "{0} extensions ({1} are not on Open VSX)", installed, missing)
					: localize('lcs.import.didExtensions', "{0} extensions", installed);
			}, () => cts.cancel());
		} finally {
			cts.dispose();
		}
	}

	/** Lists the warnings and confirmations hidden with "Don't ask again" and shows the chosen ones again. */
	async resetHiddenPrompts(installOfferHidden: boolean): Promise<void> {
		const items: IHiddenPromptItem[] = HIDDEN_PROMPT_SETTINGS
			.filter(setting => this.configurationService.inspect(setting.key).userValue === setting.hiddenValue)
			.map(setting => ({ setting, label: hiddenPromptLabel(setting.key), description: setting.key, picked: true }));
		if (installOfferHidden && !items.some(item => item.setting?.key === 'localcode.localModels.suggestOnStartup')) {
			items.push({ installOffer: true, label: hiddenPromptLabel('localcode.localModels.suggestOnStartup'), picked: true });
		}
		if (!items.length) {
			this.notificationService.info(localize('lcs.prompts.none', "No warnings or tips are hidden."));
			return;
		}
		const picked = await this.quickInputService.pick(items, {
			canPickMany: true,
			title: localize('lcs.prompts.title', "Reset \"Don't Ask Again\""),
			placeHolder: localize('lcs.prompts.placeholder', "Choose the warnings and tips to show again"),
		});
		if (!picked?.length) {
			return;
		}
		for (const item of picked) {
			if (item.setting) {
				await this.configurationService.updateValue(item.setting.key, undefined, ConfigurationTarget.USER);
			}
		}
		if (installOfferHidden && picked.some(item => item.installOffer || item.setting?.key === 'localcode.localModels.suggestOnStartup')) {
			await this.commandService.executeCommand(LocalCodeSettingsCommands.ShowInstallOffer).catch(error => this.logService.warn(`[LocalCode settings] ${toErrorMessage(error)}`));
		}
		this.notificationService.notify({ severity: Severity.Info, message: localize('lcs.prompts.done', "{0} warnings and tips will show again.", picked.length) });
	}
}
