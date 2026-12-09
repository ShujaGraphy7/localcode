/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// LocalCode's window shell (not upstream VS Code). Imported from workbench.common.main.ts by
// scripts/localcode/apply-localcode.py.
import './media/localCodeTokens.css';
import './media/localCodeShell.css';

import { localize } from '../../../../nls.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { LocalCodeShellSettings } from '../common/localCodeShell.js';
import { LocalCodeShellController } from './localCodeShellController.js';

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	id: 'localcode.ui',
	order: 29,
	title: localize('lcs.config.title', "LocalCode Appearance"),
	type: 'object',
	properties: {
		[LocalCodeShellSettings.Animations]: {
			type: 'string',
			enum: ['auto', 'full', 'reduced', 'off'],
			enumDescriptions: [
				localize('lcs.animations.auto', "Full animations, reduced while reduced motion is on or while LocalCode saves battery, memory or heat."),
				localize('lcs.animations.full', "Full animations, unless reduced motion is on."),
				localize('lcs.animations.reduced', "Only short fades; nothing moves or loops."),
				localize('lcs.animations.off', "No animations."),
			],
			default: 'auto',
			scope: ConfigurationScope.APPLICATION,
			description: localize('lcs.animations', "Controls how much LocalCode animates. Animations are short and only move or fade elements, so they stay light on older computers."),
		},
		[LocalCodeShellSettings.AutoCollapse]: {
			type: 'boolean',
			default: true,
			scope: ConfigurationScope.APPLICATION,
			description: localize('lcs.autoCollapse', "Controls whether small windows make room for the editor: the chat hides when the window is narrow and the side bar when it is very narrow. They come back when the window is wide again. A side bar you open yourself in a narrow window stays open."),
		},
	},
});

registerWorkbenchContribution2(LocalCodeShellController.ID, LocalCodeShellController, WorkbenchPhase.BlockRestore);
