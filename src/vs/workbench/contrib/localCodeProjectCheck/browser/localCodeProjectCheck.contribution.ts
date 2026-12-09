/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// LocalCode's Project Check (not upstream VS Code): offers a scan before a new folder is trusted.
// Imported from workbench.common.main.ts by scripts/localcode/apply-localcode.py.
import '../../localCodeOnboarding/browser/media/localCodeOnboarding.css';
import '../../localCodeSettings/browser/media/localCodeSettings.css';
import './media/localCodeProjectCheck.css';

import { Event } from '../../../../base/common/event.js';
import { Disposable, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IWorkspaceTrustEnablementService, IWorkspaceTrustManagementService } from '../../../../platform/workspace/common/workspaceTrust.js';
import { EditorPaneDescriptor, IEditorPaneRegistry } from '../../../browser/editor.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { EditorExtensions, IEditorFactoryRegistry, IEditorSerializer } from '../../../common/editor.js';
import { IWorkbenchEnvironmentService } from '../../../services/environment/common/environmentService.js';
import { IStatusbarEntry, IStatusbarEntryAccessor, IStatusbarService, StatusbarAlignment } from '../../../services/statusbar/browser/statusbar.js';
import { WORKSPACE_TRUST_STARTUP_PROMPT } from '../../../services/workspaces/common/workspaceTrust.js';
import { ILocalCodeOnboardingService } from '../../localCodeOnboarding/browser/localCodeOnboardingService.js';
import { IProjectCheckGateInput, IProjectReport, LocalCodeProjectCheckActionIds, LocalCodeProjectCheckSettings, shouldOfferProjectCheck, verdictLabel } from '../common/localCodeProjectCheck.js';
import { ILocalCodeProjectCheckBackend, LocalCodeProjectCheckBackend } from './localCodeProjectCheckBackend.js';
import { ILocalCodeProjectCheckService, LocalCodeProjectCheckService } from './localCodeProjectCheckService.js';
import { LocalCodeProjectCheckWatcher } from './localCodeProjectCheckWatcher.js';
import { LocalCodeProjectReportEditor } from './localCodeProjectReportEditor.js';
import { LocalCodeProjectReportInput } from './localCodeProjectReportInput.js';

registerSingleton(ILocalCodeProjectCheckBackend, LocalCodeProjectCheckBackend, InstantiationType.Delayed);
registerSingleton(ILocalCodeProjectCheckService, LocalCodeProjectCheckService, InstantiationType.Delayed);

// ---- Settings: application scope and restricted, so a project can't change them. -----------

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	id: 'localcode.projectCheck',
	order: 30,
	title: localize('lcpc.config.title', "LocalCode Project Check"),
	type: 'object',
	properties: {
		[LocalCodeProjectCheckSettings.Enabled]: {
			type: 'boolean',
			default: true,
			scope: ConfigurationScope.APPLICATION,
			restricted: true,
			description: localize('lcpc.config.enabled', "Offer to scan a folder with code before you trust it, the first time it opens."),
		},
		[LocalCodeProjectCheckSettings.MinCodeFiles]: {
			type: 'number',
			default: 20,
			minimum: 1,
			scope: ConfigurationScope.APPLICATION,
			restricted: true,
			description: localize('lcpc.config.minCodeFiles', "How many code files a folder needs before Project Check is offered. Files are counted even when the project hides them with its own exclude or ignore settings."),
		},
		[LocalCodeProjectCheckSettings.WatchForChanges]: {
			type: 'boolean',
			default: true,
			scope: ConfigurationScope.APPLICATION,
			restricted: true,
			description: localize('lcpc.config.watchForChanges', "After a scan, check again when manifests, lockfiles, editor tasks, git hooks or other auto-run files change."),
		},
		[LocalCodeProjectCheckSettings.NotifyMinSeverity]: {
			type: 'string',
			enum: ['critical', 'high', 'medium', 'low'],
			enumDescriptions: [
				localize('lcpc.config.notify.critical', "Only critical findings."),
				localize('lcpc.config.notify.high', "High and critical findings."),
				localize('lcpc.config.notify.medium', "Medium findings and above."),
				localize('lcpc.config.notify.low', "Low findings and above."),
			],
			default: 'high',
			scope: ConfigurationScope.APPLICATION,
			restricted: true,
			description: localize('lcpc.config.notifyMinSeverity', "The least severe new finding that shows a notification when a re-check finds it."),
		},
	},
});

// ---- Report editor ---------------------------------------------------------------------------

Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(
	EditorPaneDescriptor.create(LocalCodeProjectReportEditor, LocalCodeProjectReportEditor.ID, localize('lcpc.editorName', "Project Check Report")),
	[new SyncDescriptor(LocalCodeProjectReportInput)]
);

class LocalCodeProjectReportInputSerializer implements IEditorSerializer {
	canSerialize(): boolean {
		return true;
	}

	serialize(): string {
		return '';
	}

	deserialize(instantiationService: IInstantiationService): LocalCodeProjectReportInput {
		return instantiationService.createInstance(LocalCodeProjectReportInput);
	}
}

Registry.as<IEditorFactoryRegistry>(EditorExtensions.EditorFactory).registerEditorSerializer(LocalCodeProjectReportInput.ID, LocalCodeProjectReportInputSerializer);

// ---- Commands --------------------------------------------------------------------------------

registerAction2(class CheckThisProjectAction extends Action2 {
	constructor() {
		super({
			id: LocalCodeProjectCheckActionIds.Check,
			title: localize2('lcpc.command.check', "Check This Project"),
			category: localize2('localCodeCategory', "LocalCode"),
			f1: true,
		});
	}

	run(accessor: ServicesAccessor): void {
		accessor.get(ILocalCodeProjectCheckService).showModal('command');
	}
});

registerAction2(class ShowProjectReportAction extends Action2 {
	constructor() {
		super({
			id: LocalCodeProjectCheckActionIds.ShowReport,
			title: localize2('lcpc.command.showReport', "Show Project Report"),
			category: localize2('localCodeCategory', "LocalCode"),
			f1: true,
		});
	}

	run(accessor: ServicesAccessor): Promise<void> {
		return accessor.get(ILocalCodeProjectCheckService).openReport();
	}
});

// ---- Startup gate ----------------------------------------------------------------------------

/** Offers Project Check when an untrusted folder with enough code opens for the first time. */
class LocalCodeProjectCheckGate extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.localCodeProjectCheckGate';

	constructor(
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IWorkbenchEnvironmentService private readonly environmentService: IWorkbenchEnvironmentService,
		@IWorkspaceTrustEnablementService private readonly trustEnablementService: IWorkspaceTrustEnablementService,
		@IWorkspaceTrustManagementService private readonly trustManagementService: IWorkspaceTrustManagementService,
		@IWorkspaceContextService private readonly contextService: IWorkspaceContextService,
		@ILocalCodeOnboardingService private readonly onboardingService: ILocalCodeOnboardingService,
		@ILocalCodeProjectCheckService private readonly projectCheckService: ILocalCodeProjectCheckService,
		@ILogService private readonly logService: ILogService,
	) {
		super();
		void this.run();
	}

	private input(codeFiles: number | undefined): IProjectCheckGateInput {
		const trustEnabled = this.trustEnablementService.isWorkspaceTrustEnabled();
		return {
			enabled: this.configurationService.getValue<boolean>(LocalCodeProjectCheckSettings.Enabled) !== false,
			skipWelcome: this.environmentService.skipWelcome,
			trustEnabled,
			trusted: this.trustManagementService.isWorkspaceTrusted(),
			canSetTrust: trustEnabled && this.trustManagementService.canSetWorkspaceTrust(),
			folderSchemes: this.contextService.getWorkspace().folders.map(folder => folder.uri.scheme),
			startupPrompt: this.configurationService.getValue<string>(WORKSPACE_TRUST_STARTUP_PROMPT),
			decided: this.projectCheckService.hasDecision(),
			onboardingShowing: this.onboardingService.isShowing,
			codeFiles,
			minCodeFiles: this.minCodeFiles(),
		};
	}

	private minCodeFiles(): number {
		const value = this.configurationService.getValue<number>(LocalCodeProjectCheckSettings.MinCodeFiles);
		return typeof value === 'number' && value >= 1 ? Math.floor(value) : 20;
	}

	private async run(): Promise<void> {
		await this.trustManagementService.workspaceTrustInitialized;
		let result = shouldOfferProjectCheck(this.input(undefined));
		while (result === 'onboarding' && !this._store.isDisposed) {
			await Event.toPromise(this.onboardingService.onDidClose, this._store);
			result = shouldOfferProjectCheck(this.input(undefined));
		}
		if (result !== 'offer' || this._store.isDisposed) {
			this.logService.trace(`[LocalCode project check] not offered: ${result}`);
			return;
		}
		const limit = this.minCodeFiles();
		const codeFiles = await this.projectCheckService.countCodeFiles(limit);
		if (codeFiles === undefined || this._store.isDisposed) {
			return;
		}
		// Check everything again: trust or settings may have changed while counting.
		result = shouldOfferProjectCheck(this.input(codeFiles));
		if (result === 'offer') {
			this.projectCheckService.showModal('firstOpen', codeFiles, codeFiles >= limit);
		} else {
			this.logService.trace(`[LocalCode project check] not offered: ${result}`);
		}
	}
}

registerWorkbenchContribution2(LocalCodeProjectCheckGate.ID, LocalCodeProjectCheckGate, WorkbenchPhase.AfterRestored);

// ---- Status bar shield -----------------------------------------------------------------------

/** A shield next to Restricted Mode while the folder is untrusted and a report exists. */
class LocalCodeProjectCheckStatus extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.localCodeProjectCheckStatus';

	private readonly entry = this._register(new MutableDisposable<IStatusbarEntryAccessor>());

	constructor(
		@IStatusbarService private readonly statusbarService: IStatusbarService,
		@ILocalCodeProjectCheckService private readonly projectCheckService: ILocalCodeProjectCheckService,
		@IWorkspaceTrustManagementService private readonly trustManagementService: IWorkspaceTrustManagementService,
	) {
		super();
		this._register(this.projectCheckService.onDidChangeReport(() => this.update()));
		this._register(this.trustManagementService.onDidChangeTrust(() => this.update()));
		this.update();
	}

	private entryFor(report: IProjectReport): IStatusbarEntry {
		const verdict = report.score?.verdict;
		const label = verdict ? verdictLabel(verdict) : localize('lcpc.status.scanning', "Scanning");
		const text = localize('lcpc.status.text', "Project Check: {0}", label);
		return {
			name: localize('lcpc.status.name', "Project Check"),
			text: `$(shield) ${text}`,
			ariaLabel: text,
			tooltip: localize('lcpc.status.tooltip', "Show the Project Check report for this folder"),
			command: LocalCodeProjectCheckActionIds.ShowReport,
			kind: verdict === 'dangerous' ? 'warning' : 'standard',
		};
	}

	private update(): void {
		const report = this.projectCheckService.report;
		if (!report || this.trustManagementService.isWorkspaceTrusted()) {
			this.entry.clear();
			return;
		}
		const entry = this.entryFor(report);
		if (this.entry.value) {
			this.entry.value.update(entry);
		} else {
			this.entry.value = this.statusbarService.addEntry(entry, 'status.localcode.projectCheck', StatusbarAlignment.LEFT, { location: { id: 'status.workspaceTrust', priority: 0 }, alignment: StatusbarAlignment.RIGHT });
		}
	}
}

registerWorkbenchContribution2(LocalCodeProjectCheckStatus.ID, LocalCodeProjectCheckStatus, WorkbenchPhase.AfterRestored);
registerWorkbenchContribution2(LocalCodeProjectCheckWatcher.ID, LocalCodeProjectCheckWatcher, WorkbenchPhase.Eventually);
