/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AnimationsSetting, CollapsiblePart, EMPTY_COLLAPSE_STATE, ICollapseState, noteVisibilityChange, planCollapse, resolveMotion, widthClass } from '../../common/localCodeShell.js';

suite('LocalCode Shell', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('animation level follows the setting, reduced motion and power saving', () => {
		const settings: (AnimationsSetting | undefined)[] = ['auto', 'full', 'reduced', 'off', undefined];
		const levels = settings.map(setting => [
			resolveMotion(setting, false, false),
			resolveMotion(setting, true, false),
			resolveMotion(setting, false, true),
		].join(' '));
		assert.deepStrictEqual(levels, [
			'full reduced reduced', // auto
			'full reduced full', // full: power saving doesn't override a manual choice, reduced motion does
			'reduced reduced reduced',
			'off off off',
			'full reduced reduced', // missing setting behaves like auto
		]);
	});

	test('width classes', () => {
		assert.deepStrictEqual([500, 859, 860, 1199, 1200, 1800].map(widthClass), ['narrow', 'narrow', 'medium', 'medium', 'wide', 'wide']);
	});

	test('narrow windows hide the chat, then the side bar, and bring back only what they hid', () => {
		const visible: Record<CollapsiblePart, boolean> = { auxiliarybar: true, sidebar: true };
		let state: ICollapseState = EMPTY_COLLAPSE_STATE;
		const steps: string[] = [];
		for (const width of [1400, 880, 600, 660, 700, 920, 960]) {
			const plan = planCollapse(width, visible, state);
			state = plan.state;
			plan.hide.forEach(part => visible[part] = false);
			plan.show.forEach(part => visible[part] = true);
			steps.push(`${width}: -${plan.hide.join(',')} +${plan.show.join(',')}`);
		}
		assert.deepStrictEqual(steps, [
			'1400: - +',
			'880: -auxiliarybar +',
			'600: -sidebar +',
			'660: - +', // within the restore margin: no flicker
			'700: - +sidebar',
			'920: - +',
			'960: - +auxiliarybar',
		]);
	});

	test('a part the user opens while narrow stays open; one they closed themselves stays closed', () => {
		let plan = planCollapse(800, { auxiliarybar: true, sidebar: true }, EMPTY_COLLAPSE_STATE);
		assert.deepStrictEqual(plan.hide, ['auxiliarybar']);
		// The user opens the chat again in the narrow window.
		let state = noteVisibilityChange(plan.state, 'auxiliarybar', true);
		plan = planCollapse(780, { auxiliarybar: true, sidebar: true }, state);
		assert.deepStrictEqual([plan.hide, plan.show], [[], []]);
		// Wide again: nothing to restore. Then the user closes the chat and narrows the window.
		state = planCollapse(1300, { auxiliarybar: true, sidebar: true }, plan.state).state;
		plan = planCollapse(800, { auxiliarybar: false, sidebar: true }, state);
		state = planCollapse(1300, { auxiliarybar: false, sidebar: true }, plan.state).state;
		assert.deepStrictEqual([plan.hide, planCollapse(1300, { auxiliarybar: false, sidebar: true }, state).show], [[], []]);
	});
});
