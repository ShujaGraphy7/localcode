/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../../base/common/event.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ILayoutService } from '../../../../../platform/layout/browser/layoutService.js';
import { IWorkbenchThemeService } from '../../../../services/themes/common/workbenchThemeService.js';
import { LocalCodeOnboardingModal } from '../../../../contrib/localCodeOnboarding/browser/localCodeOnboardingModal.js';
import { DEFAULT_ONBOARDING_SETTINGS, IConnectExtensionResult, IHuggingFaceModelsResult, IHuggingFaceSearchResult, IInstallOutcome, IInstallStatus, IJoinResult, ILocalCodeOnboardingBackend, IOnboardingState, ISetApiKeyOutcome, ISettingsPatch, IStartSharingResult } from '../../../../contrib/localCodeOnboarding/common/localCodeOnboarding.js';
import { ComponentFixtureContext, createEditorServices, defineComponentFixture, defineThemedFixtureGroup } from '../fixtureUtils.js';

const state: IOnboardingState = {
	version: 1,
	system: { totalRamGB: 16, freeDiskGB: 120, appleSilicon: true, platform: 'darwin' },
	ollamaRunning: true,
	installedModels: ['qwen2.5-coder:1.5b'],
	models: [
		{ name: 'qwen3:8b', role: 'chat', sizeGB: 5.2, note: 'Strong all-round chat model', fit: 'fits', installed: false, recommended: true },
		{ name: 'qwen2.5-coder:1.5b', role: 'tab', sizeGB: 1, note: 'Fast Tab autocomplete', fit: 'fits', installed: true, recommended: true },
		{ name: 'qwen3:32b', role: 'chat', sizeGB: 20, note: 'Best answers on big computers', fit: 'tight', installed: false, recommended: false },
	],
	onlineConsent: 'Your prompts and the code you share with chat will be sent to free online providers. Free services may log requests. Local models keep working, and you can turn this off at any time.',
	settings: { ...DEFAULT_ONBOARDING_SETTINGS },
	sharing: { sharing: false, joinedHosts: [] },
	nearbyHosts: [],
	install: { state: 'idle' },
	accounts: { claudeCode: true, codex: false, anthropicKey: false, openaiKey: true },
};

class FixtureBackend implements ILocalCodeOnboardingBackend {
	async getState(): Promise<IOnboardingState> { return state; }
	async applySettings(patch: ISettingsPatch): Promise<ISettingsPatch> { return patch; }
	installModel(): Promise<IInstallOutcome> { return new Promise<IInstallOutcome>(() => { }); }
	async installStatus(): Promise<IInstallStatus> { return { state: 'downloading', name: 'qwen3:8b', fraction: 0.4, detail: '2.1 GB of 5.2 GB' }; }
	async cancelInstall(): Promise<void> { }
	async startSharing(): Promise<IStartSharingResult> { return { ok: true, joinCode: 'K7P-4QD', modelCount: 2 }; }
	async stopSharing(): Promise<void> { }
	async joinShared(): Promise<IJoinResult> { return { kind: 'wrongCode' }; }
	async connectExtension(): Promise<IConnectExtensionResult> { return { ok: true }; }
	async setApiKey(): Promise<ISetApiKeyOutcome> { return { kind: 'ok' }; }
	async searchHuggingFace(): Promise<IHuggingFaceSearchResult> { return { kind: 'ok', repos: [] }; }
	async huggingFaceModels(): Promise<IHuggingFaceModelsResult> { return { kind: 'ok', models: [] }; }
	async didClose(): Promise<void> { }
}

export default defineThemedFixtureGroup({ path: 'onboarding/' }, {
	LocalCodeOnboardingWelcome: defineComponentFixture({
		labels: { kind: 'screenshot' },
		deferPaint: true,
		render: context => renderOnboarding(context, 0),
	}),
	LocalCodeOnboardingModels: defineComponentFixture({
		labels: { kind: 'screenshot' },
		deferPaint: true,
		render: context => renderOnboarding(context, 2),
	}),
	LocalCodeOnboardingAccounts: defineComponentFixture({
		labels: { kind: 'screenshot' },
		deferPaint: true,
		render: context => renderOnboarding(context, 3),
	}),
});

async function renderOnboarding({ container, disposableStore, theme }: ComponentFixtureContext, step: number): Promise<void> {
	container.style.width = '980px';
	container.style.height = '660px';
	container.style.position = 'relative';
	// Contains the modal's fixed-position overlay inside the fixture.
	container.style.transform = 'translateZ(0)';

	const instantiationService = createEditorServices(disposableStore, {
		colorTheme: theme,
		additionalServices: registration => {
			registration.defineInstance(ILayoutService, new class extends mock<ILayoutService>() {
				override readonly mainContainer = container;
				override readonly activeContainer = container;
				override readonly onDidLayoutContainer = Event.None;
				override getContainer(): HTMLElement { return container; }
			}());
			registration.definePartialInstance(IWorkbenchThemeService, {
				getColorTheme: () => theme,
				getColorThemes: async () => [],
				setColorTheme: async () => null,
			});
		},
	});

	const modal = disposableStore.add(instantiationService.createInstance(LocalCodeOnboardingModal, new FixtureBackend()));
	modal.show();
	await Promise.resolve();
	for (let i = 0; i < step; i++) {
		container.querySelector<HTMLElement>('.lco-footer-right .lco-btn-primary')?.click();
	}
	container.querySelector('.lco-overlay')?.classList.add('visible');
}
