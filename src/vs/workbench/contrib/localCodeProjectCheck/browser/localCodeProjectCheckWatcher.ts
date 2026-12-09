/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { RunOnceScheduler } from '../../../../base/common/async.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { ResourceSet } from '../../../../base/common/map.js';
import { joinPath, relativePath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { FileChangesEvent, IFileService } from '../../../../platform/files/common/files.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { IWorkspaceContextService, IWorkspaceFolder } from '../../../../platform/workspace/common/workspace.js';
import { IWorkbenchContribution } from '../../../common/contributions.js';
import { IProjectFinding, isAtLeast, isRecheckPath, LocalCodeProjectCheckSettings, ProjectSeverity, RECHECK_WATCH_FOLDERS, SEVERITY_ORDER } from '../common/localCodeProjectCheck.js';
import { ILocalCodeProjectCheckService } from './localCodeProjectCheckService.js';

/** Changes are collected for this long before one re-check. */
export const RECHECK_DELAY_MS = 2000;
/** At most one "new risky items" notification per this interval. */
export const RECHECK_NOTIFY_INTERVAL_MS = 60_000;

/**
 * Collects changed files that can affect what runs without asking ({@link isRecheckPath}) and
 * hands them over in one batch after {@link RECHECK_DELAY_MS} without new changes.
 */
export class RecheckBatcher extends Disposable {

	private readonly pending = new ResourceSet();
	private readonly scheduler: RunOnceScheduler;

	constructor(private readonly onFlush: (resources: URI[]) => void, delay = RECHECK_DELAY_MS) {
		super();
		this.scheduler = this._register(new RunOnceScheduler(() => this.flush(), delay));
	}

	/** Adds a change; `false` when the path doesn't matter for re-checks. */
	add(resource: URI, path: string): boolean {
		if (!isRecheckPath(path)) {
			return false;
		}
		this.pending.add(resource);
		this.scheduler.schedule();
		return true;
	}

	private flush(): void {
		const resources = [...this.pending];
		this.pending.clear();
		if (resources.length) {
			this.onFlush(resources);
		}
	}
}

/** New findings at or above `minimum` that are not ignored. */
export function riskyFindings(findings: readonly IProjectFinding[], minimum: ProjectSeverity): IProjectFinding[] {
	return findings.filter(finding => !finding.ignored && isAtLeast(finding.severity, minimum));
}

/**
 * Re-check on changes: while `localcode.projectCheck.watchForChanges` is on and a report exists,
 * watches the folders that hold manifests and auto-run configs (correlated, non-recursive watchers,
 * one per folder that exists), re-checks changed files and warns about new risky findings.
 */
export class LocalCodeProjectCheckWatcher extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.localCodeProjectCheckWatcher';

	private readonly watchers = this._register(new DisposableStore());
	private readonly batcher = this._register(new RecheckBatcher(resources => void this.recheck(resources)));
	private watching = false;
	private generation = 0;
	private lastNotified = Number.NEGATIVE_INFINITY;

	constructor(
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IWorkspaceContextService private readonly contextService: IWorkspaceContextService,
		@IFileService private readonly fileService: IFileService,
		@ILocalCodeProjectCheckService private readonly service: ILocalCodeProjectCheckService,
		@INotificationService private readonly notificationService: INotificationService,
		@ILogService private readonly logService: ILogService,
	) {
		super();
		this._register(this.service.onDidChangeReport(() => this.update()));
		this._register(this.configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(LocalCodeProjectCheckSettings.WatchForChanges)) {
				this.update();
			}
		}));
		this._register(this.contextService.onDidChangeWorkspaceFolders(() => {
			this.stop();
			this.update();
		}));
		// A folder Project Check has seen before: load its last report (the re-check baseline).
		if (this.service.hasDecision() && !this.service.report) {
			void this.service.loadLastReport();
		}
		this.update();
	}

	private update(): void {
		const active = this.configurationService.getValue<boolean>(LocalCodeProjectCheckSettings.WatchForChanges) !== false && !!this.service.report;
		if (active && !this.watching) {
			void this.start();
		} else if (!active && this.watching) {
			this.stop();
		}
	}

	private stop(): void {
		this.watching = false;
		this.generation++;
		this.watchers.clear();
	}

	private async start(): Promise<void> {
		this.watching = true;
		const generation = ++this.generation;
		for (const folder of this.contextService.getWorkspace().folders) {
			for (const path of RECHECK_WATCH_FOLDERS) {
				const resource = path ? joinPath(folder.uri, path) : folder.uri;
				let exists = false;
				try {
					exists = await this.fileService.exists(resource);
				} catch {
					// not watchable
				}
				if (generation !== this.generation) {
					return;
				}
				if (exists) {
					const watcher = this.watchers.add(this.fileService.createWatcher(resource, { recursive: false, excludes: [] }));
					this.watchers.add(watcher.onDidChange(e => this.onDidChange(folder, e)));
				}
			}
		}
	}

	private onDidChange(folder: IWorkspaceFolder, e: FileChangesEvent): void {
		for (const resource of [...e.rawAdded, ...e.rawUpdated]) {
			const path = relativePath(folder.uri, resource);
			if (path !== undefined) {
				this.batcher.add(resource, path);
			}
		}
	}

	private async recheck(resources: URI[]): Promise<void> {
		let findings: readonly IProjectFinding[] | undefined;
		try {
			findings = await this.service.recheck(resources);
		} catch (error) {
			this.logService.warn(`[LocalCode project check] re-check failed: ${toErrorMessage(error)}`);
			return;
		}
		if (!findings) {
			return;
		}
		// The extension updated its stored report: show it on the report page and status bar.
		void this.service.loadLastReport();

		const configured = this.configurationService.getValue<ProjectSeverity>(LocalCodeProjectCheckSettings.NotifyMinSeverity);
		const minimum = SEVERITY_ORDER.includes(configured) ? configured : 'high';
		const risky = riskyFindings(findings, minimum);
		const now = Date.now();
		if (!risky.length || now - this.lastNotified < RECHECK_NOTIFY_INTERVAL_MS) {
			return;
		}
		this.lastNotified = now;
		this.notificationService.prompt(
			Severity.Warning,
			risky.length === 1
				? localize('lcpc.recheck.foundOne', "Project Check found 1 new risky item in {0}", this.service.folderName)
				: localize('lcpc.recheck.found', "Project Check found {0} new risky items in {1}", risky.length, this.service.folderName),
			[
				{ label: localize('lcpc.showReport', "Show Report"), run: () => void this.service.openReport() },
				{ label: localize('lcpc.ignore', "Ignore"), run: () => { /* dismiss */ } },
			],
		);
	}
}
