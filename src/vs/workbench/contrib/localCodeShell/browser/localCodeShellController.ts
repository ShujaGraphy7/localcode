/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IDimension } from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { IAccessibilityService } from '../../../../platform/accessibility/common/accessibility.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { IWorkbenchContribution } from '../../../common/contributions.js';
import { IWorkbenchLayoutService, Parts } from '../../../services/layout/browser/layoutService.js';
import { AnimationsSetting, CollapsiblePart, EMPTY_COLLAPSE_STATE, ICollapseState, LOCAL_CODE_LOW_POWER_CONTEXT, LocalCodeShellSettings, MotionLevel, noteVisibilityChange, planCollapse, resolveMotion, WidthClass, widthClass } from '../common/localCodeShell.js';

const PARTS: Readonly<Record<CollapsiblePart, Parts>> = {
	auxiliarybar: Parts.AUXILIARYBAR_PART,
	sidebar: Parts.SIDEBAR_PART,
};

/**
 * Applies LocalCode's shell classes to the main workbench container:
 * - `lc-shell`, which scopes LocalCode's styles;
 * - `lc-motion-full|reduced|off`, from `localcode.ui.animations`, reduced motion and power saving.
 *   `reduced` and `off` also set VS Code's `monaco-reduce-motion`, so its own animations stop too;
 * - `lc-width-wide|medium|narrow`, from the window width;
 * and, with `localcode.ui.autoCollapse`, hides the chat and then the side bar in narrow windows and
 * brings back what it hid once the window is wide again.
 */
export class LocalCodeShellController extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.localCodeShell';

	private motion: MotionLevel | undefined;
	private width: WidthClass | undefined;
	private collapse: ICollapseState = EMPTY_COLLAPSE_STATE;
	/** True while the shell itself changes part visibility, so those changes aren't taken as the user's. */
	private applyingCollapse = false;

	constructor(
		@IWorkbenchLayoutService private readonly layoutService: IWorkbenchLayoutService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IAccessibilityService private readonly accessibilityService: IAccessibilityService,
		@IContextKeyService private readonly contextKeyService: IContextKeyService,
	) {
		super();
		this.layoutService.mainContainer.classList.add('lc-shell');

		this.updateMotion();
		this._register(this.accessibilityService.onDidChangeReducedMotion(() => this.updateMotion(true)));
		this._register(this.contextKeyService.onDidChangeContext(e => {
			if (e.affectsSome(new Set([LOCAL_CODE_LOW_POWER_CONTEXT]))) {
				this.updateMotion();
			}
		}));
		this._register(this.configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(LocalCodeShellSettings.Animations)) {
				this.updateMotion();
			}
			if (e.affectsConfiguration(LocalCodeShellSettings.AutoCollapse)) {
				this.collapse = EMPTY_COLLAPSE_STATE;
				this.layout(this.layoutService.mainContainerDimension);
			}
		}));

		this.layout(this.layoutService.mainContainerDimension);
		this._register(this.layoutService.onDidLayoutMainContainer(dimension => this.layout(dimension)));
		this._register(this.layoutService.onDidChangePartVisibility(e => {
			if (this.applyingCollapse) {
				return;
			}
			for (const [name, part] of Object.entries(PARTS) as [CollapsiblePart, Parts][]) {
				if (e.partId === part) {
					this.collapse = noteVisibilityChange(this.collapse, name, e.visible);
				}
			}
		}));
	}

	private updateMotion(reducedMotionChanged = false): void {
		const setting = this.configurationService.getValue<AnimationsSetting>(LocalCodeShellSettings.Animations);
		const lowPower = this.contextKeyService.getContextKeyValue<boolean>(LOCAL_CODE_LOW_POWER_CONTEXT) === true;
		const motion = resolveMotion(setting, this.accessibilityService.isMotionReduced(), lowPower);
		// The accessibility service rewrites `monaco-reduce-motion` when reduced motion changes, so
		// apply it again then even if the level stayed the same.
		if (motion === this.motion && !reducedMotionChanged) {
			return;
		}
		const container = this.layoutService.mainContainer;
		if (this.motion) {
			container.classList.remove(`lc-motion-${this.motion}`);
		}
		this.motion = motion;
		container.classList.add(`lc-motion-${motion}`);
		const reduce = motion !== 'full' || this.accessibilityService.isMotionReduced();
		container.classList.toggle('monaco-reduce-motion', reduce);
		container.classList.toggle('monaco-enable-motion', !reduce);
	}

	private layout(dimension: IDimension): void {
		if (!dimension.width) {
			return;
		}
		const width = widthClass(dimension.width);
		if (width !== this.width) {
			const container = this.layoutService.mainContainer;
			if (this.width) {
				container.classList.remove(`lc-width-${this.width}`);
			}
			this.width = width;
			container.classList.add(`lc-width-${width}`);
		}
		if (this.configurationService.getValue<boolean>(LocalCodeShellSettings.AutoCollapse) !== false) {
			this.applyCollapse(dimension.width);
		}
	}

	private applyCollapse(width: number): void {
		const visible = {
			auxiliarybar: this.layoutService.isVisible(Parts.AUXILIARYBAR_PART),
			sidebar: this.layoutService.isVisible(Parts.SIDEBAR_PART, mainWindow),
		};
		const plan = planCollapse(width, visible, this.collapse);
		this.collapse = plan.state;
		if (!plan.hide.length && !plan.show.length) {
			return;
		}
		this.applyingCollapse = true;
		try {
			for (const part of plan.hide) {
				this.layoutService.setPartHidden(true, PARTS[part]);
			}
			for (const part of plan.show) {
				this.layoutService.setPartHidden(false, PARTS[part]);
			}
		} finally {
			this.applyingCollapse = false;
		}
	}
}
