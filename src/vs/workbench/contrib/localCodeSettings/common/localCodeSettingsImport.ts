/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { equals } from '../../../../base/common/objects.js';
import { OperatingSystem } from '../../../../base/common/platform.js';
import { joinPath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';

/** Settings never copied from VS Code: GitHub Copilot is not part of LocalCode. */
const EXCLUDED_SETTING_PREFIXES = ['github.copilot'];

/** Extensions never installed from a VS Code import (LocalCode has its own AI). */
const EXCLUDED_EXTENSIONS = ['github.copilot', 'github.copilot-chat'];

/** The `User` folder of a VS Code install (settings.json, keybindings.json). */
export function vscodeUserFolder(home: URI, os: OperatingSystem): URI {
	switch (os) {
		case OperatingSystem.Macintosh: return joinPath(home, 'Library', 'Application Support', 'Code', 'User');
		case OperatingSystem.Windows: return joinPath(home, 'AppData', 'Roaming', 'Code', 'User');
		default: return joinPath(home, '.config', 'Code', 'User');
	}
}

/** VS Code's list of installed extensions. */
export function vscodeExtensionsFile(home: URI): URI {
	return joinPath(home, '.vscode', 'extensions', 'extensions.json');
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** VS Code settings that LocalCode does not have yet. Settings already set in LocalCode win. */
export function settingsToImport(current: unknown, imported: unknown): [string, unknown][] {
	if (!isRecord(imported)) {
		return [];
	}
	const existing = isRecord(current) ? current : {};
	return Object.entries(imported).filter(([key]) => !Object.hasOwn(existing, key) && !EXCLUDED_SETTING_PREFIXES.some(prefix => key.startsWith(prefix)));
}

/** VS Code keybindings that LocalCode does not have yet. */
export function keybindingsToImport(current: unknown, imported: unknown): unknown[] {
	if (!Array.isArray(imported)) {
		return [];
	}
	const existing = Array.isArray(current) ? current : [];
	return imported.filter(binding => isRecord(binding) && !existing.some(other => equals(other, binding)));
}

/** Ids of VS Code's installed extensions that are not installed in LocalCode. */
export function extensionIdsToImport(extensionsJson: unknown, installed: readonly string[]): string[] {
	if (!Array.isArray(extensionsJson)) {
		return [];
	}
	const skip = new Set([...installed, ...EXCLUDED_EXTENSIONS].map(id => id.toLowerCase()));
	const ids: string[] = [];
	for (const entry of extensionsJson) {
		const id = isRecord(entry) && isRecord(entry.identifier) ? entry.identifier.id : undefined;
		if (typeof id === 'string' && /^[\w-]+\.[\w.-]+$/.test(id) && !skip.has(id.toLowerCase())) {
			skip.add(id.toLowerCase());
			ids.push(id);
		}
	}
	return ids;
}

/** A setting a "Don't ask again" choice changes, and the value that hides the prompt. */
export interface IHiddenPromptSetting {
	readonly key: string;
	readonly hiddenValue: boolean | string;
}

/** Settings set by "Don't ask again" or "Don't show again" in confirmations and warnings. */
export const HIDDEN_PROMPT_SETTINGS: readonly IHiddenPromptSetting[] = [
	{ key: 'explorer.confirmDelete', hiddenValue: false },
	{ key: 'explorer.confirmDragAndDrop', hiddenValue: false },
	{ key: 'explorer.confirmPasteNative', hiddenValue: false },
	{ key: 'window.confirmSaveUntitledWorkspace', hiddenValue: false },
	{ key: 'terminal.integrated.enableMultiLinePasteWarning', hiddenValue: 'never' },
	{ key: 'terminal.integrated.showExitAlert', hiddenValue: false },
	{ key: 'git.confirmSync', hiddenValue: false },
	{ key: 'git.confirmForcePush', hiddenValue: false },
	{ key: 'git.confirmEmptyCommits', hiddenValue: false },
	{ key: 'git.confirmNoVerifyCommit', hiddenValue: false },
	{ key: 'git.confirmCommittedDelete', hiddenValue: false },
	{ key: 'git.ignoreMissingGitWarning', hiddenValue: true },
	{ key: 'git.ignoreLegacyWarning', hiddenValue: true },
	{ key: 'git.ignoreRebaseWarning', hiddenValue: true },
	{ key: 'git.ignoreLimitWarning', hiddenValue: true },
	{ key: 'git.ignoreWindowsGit27Warning', hiddenValue: true },
	{ key: 'extensions.ignoreRecommendations', hiddenValue: true },
	{ key: 'security.promptForLocalFileProtocolHandling', hiddenValue: false },
	{ key: 'security.promptForRemoteFileProtocolHandling', hiddenValue: false },
	{ key: 'localcode.localModels.suggestOnStartup', hiddenValue: false },
];
