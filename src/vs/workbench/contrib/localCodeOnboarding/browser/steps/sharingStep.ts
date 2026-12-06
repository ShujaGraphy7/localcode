/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, EventType } from '../../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../../base/browser/keyboardEvent.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { KeyCode } from '../../../../../base/common/keyCodes.js';
import { localize } from '../../../../../nls.js';
import { IJoinResult, IJoinTarget, IOnboardingNearbyHost, IOnboardingState } from '../../common/localCodeOnboarding.js';
import { ILocalCodeOnboardingStep, IOnboardingStepContext, LocalCodeOnboardingStepId } from './stepContext.js';
import { renderBackendState, renderBusy, renderButton, renderMessage, renderRadioGroup, renderSection, setButtonBusy, withDetail } from './stepWidgets.js';

function joinResultMessage(result: IJoinResult, targetName: string): string {
	switch (result.kind) {
		case 'ok':
			return result.modelCount === 1
				? localize('lco.join.okOne', "Joined {0}: 1 model is in the Shared Computers tab of the model picker. Auto uses it too.", result.hostName)
				: localize('lco.join.ok', "Joined {0}: {1} models are in the Shared Computers tab of the model picker. Auto uses them too.", result.hostName, result.modelCount);
		case 'wrongCode':
			return localize('lco.join.wrongCode', "Wrong join code. Check the code shown on {0} and try again.", targetName);
		case 'invalidCode':
			return localize('lco.join.invalidCode', "A join code has 6 letters and digits, like K7P-4QD.");
		case 'invalidAddress':
			return localize('lco.join.invalidAddress', "Enter an address like 192.168.1.20 or 192.168.1.20:47610.");
		case 'self':
			return localize('lco.join.self', "That is this computer. Its models are already in the model picker.");
		case 'moved':
			return localize('lco.join.moved', "{0} moved to a different address. Choose it again.", targetName);
		case 'unreachable':
			return withDetail(localize('lco.join.unreachable', "Couldn't reach {0}. Check that it is on the same network and still sharing.", targetName), result.message);
		case 'error':
			return withDetail(localize('lco.join.error', "Couldn't join {0}.", targetName), result.message);
	}
}

function hostLabel(host: IOnboardingNearbyHost, joined: boolean): string {
	const label = host.models === 1
		? localize('lco.join.hostOne', "{0} ({1}:{2}, 1 model)", host.name, host.address, host.port)
		: localize('lco.join.host', "{0} ({1}:{2}, {3} models)", host.name, host.address, host.port, host.models);
	return joined ? localize('lco.join.hostJoined', "{0}, Joined", label) : label;
}

/** Step 6: share this computer's models, join another computer, or skip. */
export const sharingStep: ILocalCodeOnboardingStep = {
	id: LocalCodeOnboardingStepId.Sharing,
	needsBackend: true,
	title: () => localize('lco.sharing.title', "Classroom Sharing"),
	subtitle: () => localize('lco.sharing.subtitle', "Share this computer's models with others on your network, or use another computer's models."),
	render(container: HTMLElement, context: IOnboardingStepContext): void {
		if (!renderBackendState(container, context) || context.backendState.kind !== 'ready') {
			return;
		}
		const state = context.backendState.state;
		const session = context.session;

		renderRadioGroup(container, context, {
			kind: 'card',
			className: 'lco-three-up',
			ariaLabel: localize('lco.sharing.aria', "Classroom sharing"),
			choices: [
				{ value: 'share' as const, icon: Codicon.broadcast, label: localize('lco.sharing.share', "Share This Computer"), description: localize('lco.sharing.shareDescription', "Let others on this network use the models on this computer.") },
				{ value: 'join' as const, icon: Codicon.plug, label: localize('lco.sharing.join', "Join a Shared Computer"), description: localize('lco.sharing.joinDescription', "Use the models of a teacher's or classmate's computer.") },
				{ value: 'skip' as const, icon: Codicon.circleSlash, label: localize('lco.sharing.skip', "Skip"), description: localize('lco.sharing.skipDescription', "Set this up later from the Command Palette.") },
			],
			selected: session.sharingChoice,
			onSelect: choice => {
				session.sharingChoice = choice;
				session.sharingMessage = undefined;
				context.rerender();
			},
		});

		if (state.sharing.joinedHosts.length) {
			append(container, $('.lco-hint.lco-joined')).textContent = localize('lco.sharing.joined', "Joined: {0}", state.sharing.joinedHosts.map(host => host.name).join(', '));
		}

		const panel = append(container, $('.lco-sharing-panel'));
		if (session.sharingChoice === 'share') {
			renderSharePanel(panel, context, state);
		} else if (session.sharingChoice === 'join') {
			renderJoinPanel(panel, context, state);
			context.onEscape(() => {
				// The join form is the innermost child: Escape closes it before the modal.
				session.sharingChoice = undefined;
				session.sharingMessage = undefined;
				context.rerender();
				context.focusSelector('.lco-choice-card[data-value="join"]');
				return true;
			});
		}
	},
};

function renderSharePanel(panel: HTMLElement, context: IOnboardingStepContext, state: IOnboardingState): void {
	const session = context.session;
	if (state.sharing.sharing && state.sharing.joinCode) {
		const joinCode = state.sharing.joinCode;
		append(panel, $('.lco-hint')).textContent = localize('lco.share.active', "This computer is sharing its models. On the other computers, choose Join a Shared Computer and enter this code:");
		const codeRow = append(panel, $('.lco-join-code-row'));
		const code = append(codeRow, $('span.lco-join-code'));
		code.textContent = joinCode;
		code.setAttribute('aria-label', localize('lco.share.codeAria', "Join code {0}", joinCode.split('').join(' ')));
		renderButton(codeRow, context, localize('lco.copyCode', "Copy Code"), 'secondary', async () => {
			await context.services.clipboardService.writeText(joinCode);
			context.alert(localize('lco.share.copied', "Join code copied"));
		});
		renderButton(codeRow, context, localize('lco.share.stop', "Stop Sharing"), 'secondary', async () => {
			await context.backend.stopSharing();
			session.sharingMessage = { text: localize('lco.share.stopped', "Stopped sharing this computer's models."), error: false };
			context.refreshState();
		});
	} else {
		append(panel, $('p.lco-consent')).textContent = localize('lco.share.consent', "Other people on this local network who have the join code can use this computer's models. Their prompts and code are processed on this computer. Traffic is not encrypted; the join code controls who can connect.");
		const start = renderButton(panel, context, localize('lco.share.start', "Start Sharing"), 'primary', async () => {
			if (session.sharingBusy) {
				return;
			}
			session.sharingBusy = true;
			session.sharingMessage = undefined;
			context.rerender();
			context.alert(localize('lco.share.starting', "Starting…"));
			const result = await context.backend.startSharing();
			session.sharingBusy = false;
			if (result.ok) {
				const text = result.modelCount === 1
					? localize('lco.share.startedOne', "Sharing 1 model. Join code: {0}", result.joinCode)
					: localize('lco.share.started', "Sharing {0} models. Join code: {1}", result.modelCount, result.joinCode);
				session.sharingMessage = { text, error: false };
			} else {
				session.sharingMessage = { text: withDetail(localize('lco.share.failed', "Couldn't start sharing."), result.message), error: true };
			}
			context.alert(session.sharingMessage.text);
			context.refreshState();
		});
		setButtonBusy(start, session.sharingBusy);
		if (session.sharingBusy) {
			renderBusy(panel, localize('lco.share.starting', "Starting…"));
		}
	}
	renderMessage(panel, session.sharingMessage);
}

function renderJoinPanel(panel: HTMLElement, context: IOnboardingStepContext, state: IOnboardingState): void {
	const session = context.session;
	const hosts = state.nearbyHosts;
	if (session.joinHostId && !hosts.some(host => host.id === session.joinHostId)) {
		session.joinHostId = undefined;
	}

	if (hosts.length) {
		renderSection(panel, localize('lco.join.nearby', "Computers on This Network"));
		renderRadioGroup(panel, context, {
			kind: 'segment',
			className: 'lco-host-list',
			ariaLabel: localize('lco.join.nearbyAria', "Computers on this network"),
			choices: [
				...hosts.map(host => ({ value: host.id, label: hostLabel(host, state.sharing.joinedHosts.some(joined => joined.id === host.id)) })),
				{ value: '', label: localize('lco.join.address', "Enter an Address") },
			],
			selected: session.joinHostId ?? '',
			onSelect: hostId => {
				session.joinHostId = hostId || undefined;
				context.rerender();
			},
		});
	} else {
		append(panel, $('.lco-hint')).textContent = localize('lco.join.noHosts', "No shared computers found on this network. Enter the address shown on the other computer.");
	}

	const form = append(panel, $('.lco-join-form'));
	let addressInput: HTMLInputElement | undefined;
	if (!session.joinHostId) {
		addressInput = context.registerFocusable(append(form, $<HTMLInputElement>('input.lco-input.lco-address-input')));
		addressInput.type = 'text';
		addressInput.value = session.joinAddress;
		addressInput.placeholder = localize('lco.join.addressPlaceholder', "192.168.1.20 or 192.168.1.20:47610");
		addressInput.setAttribute('aria-label', localize('lco.join.addressAria', "Address of the shared computer"));
		const input = addressInput;
		context.store.add(addDisposableListener(input, EventType.INPUT, () => { session.joinAddress = input.value; }));
	}
	const codeInput = context.registerFocusable(append(form, $<HTMLInputElement>('input.lco-input.lco-code-input')));
	codeInput.type = 'text';
	codeInput.value = session.joinCode;
	codeInput.placeholder = localize('lco.join.codePlaceholder', "Join code, like K7P-4QD");
	codeInput.setAttribute('aria-label', localize('lco.join.codeAria', "Join code"));
	codeInput.autocomplete = 'off';
	codeInput.spellcheck = false;
	context.store.add(addDisposableListener(codeInput, EventType.INPUT, () => { session.joinCode = codeInput.value; }));

	const join = async () => {
		if (session.sharingBusy) {
			return;
		}
		// `hosts` is the list this render showed: send the address the user saw.
		const host = hosts.find(h => h.id === session.joinHostId);
		const target: IJoinTarget = host ? { hostId: host.id, address: host.address, port: host.port } : { address: session.joinAddress.trim() };
		const targetName = host ? host.name : session.joinAddress.trim();
		session.sharingBusy = true;
		session.sharingMessage = undefined;
		context.rerender();
		const result = await context.backend.joinShared(target, session.joinCode.trim());
		session.sharingBusy = false;
		session.sharingMessage = { text: joinResultMessage(result, targetName), error: result.kind !== 'ok' };
		context.alert(session.sharingMessage.text);
		if (result.kind === 'ok') {
			session.joinCode = '';
			context.refreshState();
		} else if (result.kind === 'moved') {
			session.joinHostId = undefined;
			context.refreshState();
		} else {
			// This render was replaced while joining: show the result in the current one.
			context.rerenderStep();
		}
	};
	const joinButton = renderButton(form, context, localize('lco.join.button', "Join"), 'primary', () => void join());
	setButtonBusy(joinButton, session.sharingBusy);
	for (const input of [addressInput, codeInput]) {
		if (input) {
			context.store.add(addDisposableListener(input, EventType.KEY_DOWN, e => {
				if (new StandardKeyboardEvent(e).keyCode === KeyCode.Enter) {
					e.preventDefault();
					void join();
				}
			}));
		}
	}
	if (session.sharingBusy) {
		renderBusy(panel, localize('lco.join.joining', "Joining…"));
	}
	renderMessage(panel, session.sharingMessage);
}
