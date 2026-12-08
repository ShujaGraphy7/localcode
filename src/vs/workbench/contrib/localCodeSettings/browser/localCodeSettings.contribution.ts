/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// LocalCode's own settings editor (not upstream VS Code). Imported from workbench.common.main.ts
// by scripts/localcode/apply-localcode.py.
import './media/localCodeSettings.css';

import { Codicon } from '../../../../base/common/codicons.js';
import { KeyCode, KeyMod } from '../../../../base/common/keyCodes.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { KeybindingWeight } from '../../../../platform/keybinding/common/keybindingsRegistry.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { EditorPaneDescriptor, IEditorPaneRegistry } from '../../../browser/editor.js';
import { EditorExtensions, IEditorFactoryRegistry, IEditorSerializer } from '../../../common/editor.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { LocalCodeSettingsCommands } from '../common/localCodeSettings.js';
import { LocalCodeSettingsEditor } from './localCodeSettingsEditor.js';
import { LocalCodeSettingsInput } from './localCodeSettingsInput.js';

Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(
	EditorPaneDescriptor.create(LocalCodeSettingsEditor, LocalCodeSettingsEditor.ID, localize('localCodeSettingsEditor', "LocalCode Settings")),
	[new SyncDescriptor(LocalCodeSettingsInput)]
);

class LocalCodeSettingsInputSerializer implements IEditorSerializer {
	canSerialize(): boolean {
		return true;
	}

	serialize(): string {
		return '';
	}

	deserialize(instantiationService: IInstantiationService): LocalCodeSettingsInput {
		return instantiationService.createInstance(LocalCodeSettingsInput);
	}
}

Registry.as<IEditorFactoryRegistry>(EditorExtensions.EditorFactory).registerEditorSerializer(LocalCodeSettingsInput.ID, LocalCodeSettingsInputSerializer);

registerAction2(class OpenLocalCodeSettingsAction extends Action2 {
	constructor() {
		super({
			id: LocalCodeSettingsCommands.Open,
			title: localize2('openLocalCodeSettings', "Open LocalCode Settings"),
			category: localize2('localCodeCategory', "LocalCode"),
			icon: Codicon.settingsGear,
			f1: true,
			keybinding: {
				weight: KeybindingWeight.WorkbenchContrib,
				primary: KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.KeyJ,
				// Cmd/Ctrl+Shift+J toggles the search details there.
				when: ContextKeyExpr.and(ContextKeyExpr.not('searchViewletFocus'), ContextKeyExpr.not('inSearchEditor')),
			},
			// First item of the title bar's Manage (gear) menu, so there is one gear for all settings.
			menu: {
				id: MenuId.GlobalActivity,
				group: '0_localcode',
				order: 1,
			},
		});
	}

	/** Opens the editor, on the given page (e.g. `models`) when there is one. */
	async run(accessor: ServicesAccessor, page?: unknown): Promise<void> {
		const editorService = accessor.get(IEditorService);
		const instantiationService = accessor.get(IInstantiationService);
		const pane = await editorService.openEditor(instantiationService.createInstance(LocalCodeSettingsInput), { pinned: true });
		if (pane instanceof LocalCodeSettingsEditor && typeof page === 'string') {
			pane.showPage(page);
		}
	}
});
