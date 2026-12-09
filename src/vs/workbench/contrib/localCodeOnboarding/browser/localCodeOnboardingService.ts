/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { createDecorator, IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { ILocalCodeOnboardingBackend, IShowOnboardingArgs, LOCAL_CODE_ONBOARDING_SHOWN_KEY } from '../common/localCodeOnboarding.js';
import { LocalCodeOnboardingBackend } from './localCodeOnboardingBackend.js';
import { LocalCodeOnboardingModal } from './localCodeOnboardingModal.js';

export const ILocalCodeOnboardingService = createDecorator<ILocalCodeOnboardingService>('localCodeOnboardingService');

/** Opens the LocalCode onboarding modal. */
export interface ILocalCodeOnboardingService {
	readonly _serviceBrand: undefined;
	readonly isShowing: boolean;
	/** Fires when the onboarding closes (e.g. so Project Check can show its popup afterwards). */
	readonly onDidClose: Event<void>;
	/** Opens the onboarding, or focuses it when it is already open. */
	show(reason: IShowOnboardingArgs['reason']): void;
}

export class LocalCodeOnboardingService extends Disposable implements ILocalCodeOnboardingService {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidClose = this._register(new Emitter<void>());
	readonly onDidClose: Event<void> = this._onDidClose.event;

	private readonly modal = this._register(new MutableDisposable<LocalCodeOnboardingModal>());
	private readonly modalListener = this._register(new MutableDisposable());

	constructor(
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IStorageService private readonly storageService: IStorageService,
	) {
		super();
	}

	get isShowing(): boolean {
		return !!this.modal.value?.isShowing;
	}

	show(_reason: IShowOnboardingArgs['reason'], backend?: ILocalCodeOnboardingBackend): void {
		if (this.modal.value?.isShowing) {
			this.modal.value.focus();
			return;
		}
		this.storageService.store(LOCAL_CODE_ONBOARDING_SHOWN_KEY, true, StorageScope.APPLICATION, StorageTarget.MACHINE);
		const modal = this.instantiationService.createInstance(LocalCodeOnboardingModal, backend ?? this.instantiationService.createInstance(LocalCodeOnboardingBackend));
		this.modal.value = modal;
		this.modalListener.value = modal.onDidClose(() => this._onDidClose.fire());
		modal.show();
	}
}
