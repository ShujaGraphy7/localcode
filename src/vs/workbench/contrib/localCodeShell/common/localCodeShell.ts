/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// LocalCode's window shell (not upstream VS Code): animation level, window-width classes and
// responsive collapsing of the side bars, on top of VS Code's Modern UI layout.

export const enum LocalCodeShellSettings {
	Animations = 'localcode.ui.animations',
	AutoCollapse = 'localcode.ui.autoCollapse',
}

/** Context key the localcode-ai extension sets while it saves battery, memory or heat. */
export const LOCAL_CODE_LOW_POWER_CONTEXT = 'localcode.lowPower';

/** The `localcode.ui.animations` setting. */
export type AnimationsSetting = 'auto' | 'full' | 'reduced' | 'off';

/** How much the workbench animates right now. */
export type MotionLevel = 'full' | 'reduced' | 'off';

/**
 * Resolves the animation level. `auto` gives full animations unless reduced motion is on
 * (`workbench.reduceMotion` or the system setting) or LocalCode is saving power. Reduced motion always
 * wins over a manual `full`, because it is an accessibility preference.
 */
export function resolveMotion(setting: AnimationsSetting | undefined, reduceMotion: boolean, lowPower: boolean): MotionLevel {
	if (setting === 'off') {
		return 'off';
	}
	if (reduceMotion || setting === 'reduced') {
		return 'reduced';
	}
	if (setting === 'full') {
		return 'full';
	}
	return lowPower ? 'reduced' : 'full';
}

/** Window width classes; the breakpoints are in CSS pixels of the workbench container. */
export type WidthClass = 'wide' | 'medium' | 'narrow';

export const MEDIUM_BREAKPOINT = 1200;
export const NARROW_BREAKPOINT = 860;

export function widthClass(width: number): WidthClass {
	return width < NARROW_BREAKPOINT ? 'narrow' : width < MEDIUM_BREAKPOINT ? 'medium' : 'wide';
}

/** Side bars the shell may hide when the window gets narrow, in the order they are hidden. */
export type CollapsiblePart = 'auxiliarybar' | 'sidebar';

/** Below this width the chat (secondary side bar) is hidden; below the next, the side bar too. */
const COLLAPSE_BELOW: Readonly<Record<CollapsiblePart, number>> = { auxiliarybar: 900, sidebar: 640 };

/** A part comes back only once the window is this much wider again, so resizing near a breakpoint doesn't flicker. */
const RESTORE_MARGIN = 40;

export interface ICollapseState {
	/** Parts the shell hid, which it shows again when the window is wide enough. */
	readonly autoHidden: ReadonlySet<CollapsiblePart>;
	/** Parts the user opened while the window was narrow; left alone until the window is wide again. */
	readonly userKept: ReadonlySet<CollapsiblePart>;
}

export const EMPTY_COLLAPSE_STATE: ICollapseState = { autoHidden: new Set(), userKept: new Set() };

export interface ICollapsePlan {
	readonly hide: CollapsiblePart[];
	readonly show: CollapsiblePart[];
	readonly state: ICollapseState;
}

/** What to hide and show for a window width. Never touches a part the user opened while narrow. */
export function planCollapse(width: number, visible: Readonly<Record<CollapsiblePart, boolean>>, state: ICollapseState): ICollapsePlan {
	const autoHidden = new Set(state.autoHidden);
	const userKept = new Set(state.userKept);
	const hide: CollapsiblePart[] = [];
	const show: CollapsiblePart[] = [];
	for (const part of ['auxiliarybar', 'sidebar'] as const) {
		const limit = COLLAPSE_BELOW[part];
		if (width < limit) {
			if (visible[part] && !userKept.has(part) && !autoHidden.has(part)) {
				hide.push(part);
				autoHidden.add(part);
			}
		} else if (width >= limit + RESTORE_MARGIN) {
			userKept.delete(part);
			if (autoHidden.delete(part) && !visible[part]) {
				show.push(part);
			}
		}
	}
	return { hide, show, state: { autoHidden, userKept } };
}

/** Updates the state when a part's visibility changed for another reason than the shell. */
export function noteVisibilityChange(state: ICollapseState, part: CollapsiblePart, visible: boolean): ICollapseState {
	if (!state.autoHidden.has(part)) {
		return state;
	}
	const autoHidden = new Set(state.autoHidden);
	autoHidden.delete(part);
	const userKept = new Set(state.userKept);
	if (visible) {
		userKept.add(part);
	}
	return { autoHidden, userKept };
}
