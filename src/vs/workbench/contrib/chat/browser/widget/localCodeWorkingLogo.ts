/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, append } from '../../../../../base/browser/dom.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import './media/localCodeWorkingLogo.css';

/** The app icon's chevron and spark, in a 24 x 24 box. */
const CHEVRON = 'M14.5 6.5 L7.5 12 L14.5 17.5';
const SPARK = 'M19 2 Q19.6 4.9 22.5 5.5 Q19.6 6.1 19 9 Q18.4 6.1 15.5 5.5 Q18.4 4.9 19 2 Z';

let gradientIdPool = 0;

/**
 * LocalCode's mark for the chat working indicator, in place of the VS Code logo. While a response
 * is being generated the chevron draws itself in the brand gradient, a spark pops and twinkles, a
 * glint runs along the stroke, then it unwinds and rests. The motion is CSS only; the mark is
 * static when the response is idle or reduced motion is on.
 */
export class LocalCodeWorkingLogo extends Disposable {
	readonly domNode: HTMLElement;

	constructor() {
		super();
		this.domNode = $('span.chat-working-logo.localcode-working-logo', { 'aria-hidden': 'true' });
		const gradientId = `localcode-working-gradient-${gradientIdPool++}`;
		append(this.domNode, $.SVG<SVGSVGElement>('svg', { viewBox: '0 0 24 24', width: '100%', height: '100%', focusable: 'false' },
			$.SVG('defs', {},
				$.SVG('linearGradient', { id: gradientId, x1: '0', y1: '0', x2: '1', y2: '0' },
					$.SVG('stop', { offset: '0', 'stop-color': '#6f7bf7' }),
					$.SVG('stop', { offset: '1', 'stop-color': '#67c3dd' }))),
			$.SVG('path', { class: 'localcode-working-logo-track', d: CHEVRON, pathLength: '100' }),
			$.SVG('path', { class: 'localcode-working-logo-chevron', d: CHEVRON, pathLength: '100', stroke: `url(#${gradientId})` }),
			$.SVG('path', { class: 'localcode-working-logo-glint', d: CHEVRON, pathLength: '100' }),
			$.SVG('path', { class: 'localcode-working-logo-spark', d: SPARK })));
	}

	setActive(active: boolean): void {
		this.domNode.classList.toggle('chat-working-logo-active', active);
	}

	override dispose(): void {
		this.domNode.remove();
		super.dispose();
	}
}
