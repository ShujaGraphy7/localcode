/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// LocalCode's own first-run onboarding (not upstream VS Code). Imported from
// workbench.common.main.ts by scripts/localcode/apply-localcode.py.
import './media/localCodeOnboarding.css';

import { Disposable } from '../../../../base/common/lifecycle.js';
import { isWeb } from '../../../../base/common/platform.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope } from '../../../../platform/storage/common/storage.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IWorkbenchEnvironmentService } from '../../../services/environment/common/environmentService.js';
import { IShowOnboardingArgs, LOCAL_CODE_ONBOARDING_SHOWN_KEY, LocalCodeOnboardingCommands } from '../common/localCodeOnboarding.js';
import { ILocalCodeOnboardingService, LocalCodeOnboardingService } from './localCodeOnboardingService.js';

registerSingleton(ILocalCodeOnboardingService, LocalCodeOnboardingService, InstantiationType.Delayed);

// Not in the Command Palette: the extension's "Set Up LocalCode" command opens it.
CommandsRegistry.registerCommand(LocalCodeOnboardingCommands.Show, (accessor: ServicesAccessor, args?: Partial<IShowOnboardingArgs>) => {
	const reason = args?.reason === 'firstRun' ? 'firstRun' : 'command';
	accessor.get(ILocalCodeOnboardingService).show(reason);
});

/** Shows the onboarding on the first run. */
class LocalCodeOnboardingFirstRun extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.localCodeOnboardingFirstRun';

	constructor(
		@IStorageService storageService: IStorageService,
		@IWorkbenchEnvironmentService environmentService: IWorkbenchEnvironmentService,
		@ILocalCodeOnboardingService onboardingService: ILocalCodeOnboardingService,
	) {
		super();
		if (environmentService.skipWelcome || isWeb || storageService.getBoolean(LOCAL_CODE_ONBOARDING_SHOWN_KEY, StorageScope.APPLICATION, false)) {
			return;
		}
		onboardingService.show('firstRun');
	}
}

registerWorkbenchContribution2(LocalCodeOnboardingFirstRun.ID, LocalCodeOnboardingFirstRun, WorkbenchPhase.AfterRestored);
