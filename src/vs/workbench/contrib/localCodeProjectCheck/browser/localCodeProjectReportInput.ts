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

const projectReportIcon = registerIcon('localcode-project-report-editor-label-icon', Codicon.shield, localize('localCodeProjectReportIcon', "Icon of the Project Check report editor."));

/** The Project Check report page. One instance at a time. */
export class LocalCodeProjectReportInput extends EditorInput {

	static readonly ID = 'workbench.input.localCodeProjectReport';

	readonly resource = undefined;

	override get capabilities(): EditorInputCapabilities {
		return super.capabilities | EditorInputCapabilities.Singleton | EditorInputCapabilities.Readonly;
	}

	override get typeId(): string {
		return LocalCodeProjectReportInput.ID;
	}

	override matches(otherInput: EditorInput | IUntypedEditorInput): boolean {
		return super.matches(otherInput) || otherInput instanceof LocalCodeProjectReportInput;
	}

	override getName(): string {
		return localize('localCodeProjectReportName', "Project Check Report");
	}

	override getIcon(): ThemeIcon {
		return projectReportIcon;
	}

	override async resolve(): Promise<null> {
		return null;
	}
}
