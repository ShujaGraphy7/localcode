/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { StatsStore } from './stats';

const DAY_MS = 24 * 60 * 60 * 1000;

/** "today", "yesterday", "3 days ago", or a date for older entries. */
function relativeDate(time: number, now = Date.now()): string {
	const startOfToday = new Date(now).setHours(0, 0, 0, 0);
	if (time >= startOfToday) {
		return 'today';
	}
	const days = Math.ceil((startOfToday - time) / DAY_MS);
	if (days <= 1) {
		return 'yesterday';
	}
	if (days < 30) {
		return `${days} days ago`;
	}
	return new Date(time).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

/** Show Learning Progress: concepts practiced in Learn mode. */
export async function showLearningProgress(stats: StatsStore): Promise<void> {
	const concepts = [...stats.concepts()].sort((a, b) => b.count - a.count || b.lastPracticed - a.lastPracticed);
	if (!concepts.length) {
		const learnOn = vscode.workspace.getConfiguration('localcode').get<boolean>('learnMode.enabled', false);
		const message = learnOn
			? 'No concepts practiced yet. Ask LocalCode a question in chat while Learn mode is on, and the concepts you practice will show up here.'
			: 'No concepts practiced yet. In Learn mode, LocalCode gives hints and guiding questions instead of finished answers, and keeps track of the programming concepts you practice. You can also start a single question with /learn in chat.';
		const turnOn = 'Turn On Learn Mode';
		const choice = learnOn ? await vscode.window.showInformationMessage(message) : await vscode.window.showInformationMessage(message, turnOn);
		if (choice === turnOn) {
			await vscode.commands.executeCommand('localcode.toggleLearnMode');
		}
		return;
	}
	const total = concepts.reduce((sum, c) => sum + c.count, 0);
	await vscode.window.showQuickPick(concepts.map(c => ({
		label: `$(mortar-board) ${c.name}`,
		description: `practiced ${c.count} time${c.count === 1 ? '' : 's'}`,
		detail: `last practiced ${relativeDate(c.lastPracticed)}`,
	})), {
		title: `Learning Progress: ${concepts.length} concept${concepts.length === 1 ? '' : 's'}, ${total} practice${total === 1 ? '' : 's'}`,
		placeHolder: 'Concepts you practiced in Learn mode',
		matchOnDescription: true,
	});
}
