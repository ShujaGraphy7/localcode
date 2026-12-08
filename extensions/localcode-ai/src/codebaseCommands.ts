/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { CodebaseIndexer } from './codebaseIndex';
import { EMBEDDING_CATALOG, recommendEmbeddingModel } from './models/embeddingModels';
import { LocalModelInstaller, installedOllamaModels, ollamaRunning, systemInfo } from './localInstaller';

/** "Set Up Codebase Search": installs an embedding model (the one suited to this computer is marked), then indexes. */
export async function setUpCodebaseSearch(installer: LocalModelInstaller, codebase: CodebaseIndexer): Promise<void> {
	if (!vscode.workspace.workspaceFolders?.length) {
		vscode.window.showInformationMessage('Open a folder first: codebase search indexes the open project.');
		return;
	}
	if (!(await ollamaRunning())) {
		vscode.window.showWarningMessage('Codebase search uses an embedding model in Ollama, which is not running. Start Ollama (free from ollama.com) and try again. LM Studio users: load an embedding model and set localcode.codebase.embeddingModel.');
		return;
	}
	const installed = await installedOllamaModels();
	const lowBandwidth = vscode.workspace.getConfiguration('localcode').get<boolean>('lowBandwidth.enabled', false);
	const recommended = recommendEmbeddingModel(systemInfo(), lowBandwidth);
	const items = EMBEDDING_CATALOG.map(spec => {
		const has = installed.some(m => spec.match.test(m));
		return {
			label: `${has ? '$(check)' : spec.name === recommended.name ? '$(star-full)' : '$(cloud-download)'} ${spec.name}`,
			description: `${spec.sizeMB} MB${has ? ' · installed' : spec.name === recommended.name ? ' · recommended' : ''}`,
			detail: spec.note,
			spec,
			has,
		};
	});
	const picked = await vscode.window.showQuickPick(items, { title: 'Codebase search: choose an embedding model', placeHolder: 'It runs on this computer and turns code into searchable vectors. Your code is not sent anywhere.' });
	if (!picked) {
		return;
	}
	if (!picked.has) {
		const outcome = await installer.install(picked.spec.name, undefined);
		if (outcome.kind !== 'installed') {
			return;
		}
	}
	await vscode.workspace.getConfiguration('localcode.codebase').update('embeddingModel', picked.spec.name, vscode.ConfigurationTarget.Global);
	await codebase.restart();
	vscode.window.showInformationMessage(`Indexing this project with ${picked.spec.name}. Use #codebase or @codebase in chat, or just ask where something is.`);
}

/** The status bar menu of the codebase index. */
export async function codebaseMenu(codebase: CodebaseIndexer, installer: LocalModelInstaller): Promise<void> {
	const stats = codebase.stats();
	const items: (vscode.QuickPickItem & { run: () => unknown })[] = [];
	if (stats.state === 'noModel' || stats.state === 'off') {
		items.push({ label: '$(gear) Set Up Codebase Search…', run: () => setUpCodebaseSearch(installer, codebase) });
	}
	if (stats.state === 'paused') {
		items.push({ label: '$(debug-continue) Resume Indexing', run: () => codebase.pause(false) });
	} else if (stats.state === 'indexing') {
		items.push({ label: '$(debug-pause) Pause Indexing', run: () => codebase.pause(true) });
	}
	items.push(
		{ label: '$(refresh) Rebuild Index', description: stats.model, run: () => codebase.rebuild() },
		{ label: '$(settings-gear) Codebase Search Settings', run: () => vscode.commands.executeCommand('workbench.action.openSettings', 'localcode.codebase') },
	);
	const picked = await vscode.window.showQuickPick(items, { title: `Codebase index: ${stats.detail || stats.state} (${stats.files} files, ${stats.chunks} chunks)` });
	await picked?.run();
}
