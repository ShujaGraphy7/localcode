/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize } from '../../../../nls.js';
import { registerIcon } from '../../../../platform/theme/common/iconRegistry.js';
import { EditorInputCapabilities, IUntypedEditorInput } from '../../../common/editor.js';
import { EditorInput } from '../../../common/editor/editorInput.js';

const localCodeSettingsIcon = registerIcon('localcode-settings-editor-label-icon', Codicon.settingsGear, localize('localCodeSettingsIcon', "Icon of the LocalCode Settings editor."));

/** The LocalCode Settings editor. One instance at a time. */
export class LocalCodeSettingsInput extends EditorInput {

	static readonly ID = 'workbench.input.localCodeSettings';

	readonly resource = undefined;

	override get capabilities(): EditorInputCapabilities {
		return super.capabilities | EditorInputCapabilities.Singleton;
	}

	override get typeId(): string {
		return LocalCodeSettingsInput.ID;
	}

	override matches(otherInput: EditorInput | IUntypedEditorInput): boolean {
		return super.matches(otherInput) || otherInput instanceof LocalCodeSettingsInput;
	}

	override getName(): string {
		return localize('localCodeSettingsName', "LocalCode Settings");
	}

	override getIcon(): ThemeIcon {
		return localCodeSettingsIcon;
	}

	override async resolve(): Promise<null> {
		return null;
	}
}
