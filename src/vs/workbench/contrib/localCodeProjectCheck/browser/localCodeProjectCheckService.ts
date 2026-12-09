/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { raceTimeout, timeout } from '../../../../base/common/async.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { joinPath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { IRange } from '../../../../editor/common/core/range.js';
import { localize } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { createDecorator, IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IWorkspaceTrustManagementService } from '../../../../platform/workspace/common/workspaceTrust.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { QueryBuilder } from '../../../services/search/common/queryBuilder.js';
import { ISearchService } from '../../../services/search/common/search.js';
import {
	CODE_COUNT_EXCLUDES,
	CODE_FILE_GLOB,
	decisionKey,
	explainQuery,
	fixQuery,
	IProjectFinding,
	IProjectReport,
	IStartScanArgs,
	parseDecisions,
	PROJECT_CHECK_DECISIONS_KEY,
	ProjectCheckDecision,
	withDecision,
} from '../common/localCodeProjectCheck.js';
import { ILocalCodeProjectCheckBackend, IRunTaskResult } from './localCodeProjectCheckBackend.js';
import { LocalCodeProjectCheckModal, ProjectCheckModalReason } from './localCodeProjectCheckModal.js';
import { LocalCodeProjectReportInput } from './localCodeProjectReportInput.js';

/**
 * Where the current scan is:
 * - `starting`: asked the extension to start;
 * - `scanning`: long-polling its progress;
 * - `done` / `cancelled`: the report is final;
 * - `lost`: the extension restarted and forgot the scan (the last report is kept);
 * - `stalled`: the extension stopped answering after a report arrived;
 * - `unavailable`: the extension is missing or never answered.
 */
export type ProjectScanStatus = 'idle' | 'starting' | 'scanning' | 'done' | 'cancelled' | 'lost' | 'stalled' | 'unavailable';

/** How long the extension may hold a `getReport` long-poll before answering `{ unchanged }`. */
export const POLL_WAIT_MS = 1500;
/** Extra time on top of {@link POLL_WAIT_MS} before a long-poll counts as timed out. */
export const POLL_GRACE_MS = 3000;
/** Failed or timed-out polls in a row before giving up. */
export const POLL_MAX_FAILURES = 4;
/** Pause after an answer that came back at once without news, so a busy extension isn't flooded. */
const POLL_IDLE_MS = 250;
const LAST_REPORT_TIMEOUT = 5000;
const COUNT_TIMEOUT = 10_000;
const CHAT_OPEN_COMMAND = 'workbench.action.chat.open';

export const ILocalCodeProjectCheckService = createDecorator<ILocalCodeProjectCheckService>('localCodeProjectCheckService');

/**
 * Project Check's session state: the current scan and its report, every trust decision, and the
 * popup and report page. All analysis happens in the LocalCode AI extension.
 */
export interface ILocalCodeProjectCheckService {
	readonly _serviceBrand: undefined;
	/** Fires when the report, the scan status or the trust state changes. */
	readonly onDidChangeReport: Event<void>;
	readonly report: IProjectReport | undefined;
	readonly status: ProjectScanStatus;
	/** Whether the current scan only detects the project (after "Trust Without Scanning"). */
	readonly detectOnly: boolean;
	readonly isModalShowing: boolean;
	readonly folderName: string;

	/** Starts a scan of the window's folders and follows its progress; `false` when the extension isn't available. */
	startScan(reason: IStartScanArgs['reason'], detectOnly?: boolean): Promise<boolean>;
	cancelScan(): Promise<void>;
	/** Loads the last stored report of this workspace, unless a scan is running. */
	loadLastReport(): Promise<IProjectReport | undefined>;
	/** Counts code files up to `limit`, ignoring the project's exclude and ignore settings. */
	countCodeFiles(limit: number): Promise<number | undefined>;

	hasDecision(): boolean;
	/** Remembers a decision for these folders; with `onlyIfNone`, keeps an existing one. */
	recordDecision(decision: ProjectCheckDecision, onlyIfNone?: boolean): void;

	isTrusted(): boolean;
	canTrust(): boolean;
	canTrustParent(): boolean;
	/** Trusts the folder (only ever called from a user action). `true` when it is trusted afterwards. */
	trust(alsoParent: boolean): Promise<boolean>;

	/** Opens the popup; `codeFilesCapped` when the count stopped at its limit. */
	showModal(reason: ProjectCheckModalReason, codeFiles?: number, codeFilesCapped?: boolean): void;
	openReport(): Promise<void>;

	setOsvConsent(allow: boolean, remember: boolean): Promise<void>;
	ignoreFinding(id: string, ignored: boolean): Promise<void>;
	runTask(taskId: string, variant?: 'noScripts'): Promise<IRunTaskResult>;
	/** Re-checks changed files (URIs); the new findings, or `undefined` when unavailable. */
	recheck(paths: readonly URI[]): Promise<readonly IProjectFinding[] | undefined>;
	exportMarkdown(): Promise<void>;

	showCode(finding: IProjectFinding): Promise<void>;
	explain(finding: IProjectFinding): Promise<void>;
	fix(finding: IProjectFinding): Promise<void>;
}

/** Lines of a finding's snippet, or its line range. */
function findingLines(finding: IProjectFinding): { start: number; end: number } | undefined {
	if (finding.snippet && finding.snippet.lines.length > 0) {
		return { start: finding.snippet.startLine, end: finding.snippet.startLine + finding.snippet.lines.length - 1 };
	}
	if (finding.line) {
		return { start: finding.line, end: finding.endLine ?? finding.line };
	}
	return undefined;
}

function findingUri(finding: IProjectFinding): URI | undefined {
	if (!finding.file) {
		return undefined;
	}
	try {
		return URI.parse(finding.file);
	} catch {
		return undefined;
	}
}

export class LocalCodeProjectCheckService extends Disposable implements ILocalCodeProjectCheckService {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChangeReport = this._register(new Emitter<void>());
	readonly onDidChangeReport = this._onDidChangeReport.event;

	private readonly modal = this._register(new MutableDisposable<LocalCodeProjectCheckModal>());
	private readonly queryBuilder: QueryBuilder;

	private _report: IProjectReport | undefined;
	private _status: ProjectScanStatus = 'idle';
	private _detectOnly = false;
	private scanId: string | undefined;
	private revision = -1;
	private pollSource: CancellationTokenSource | undefined;

	constructor(
		@ILocalCodeProjectCheckBackend private readonly backend: ILocalCodeProjectCheckBackend,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IStorageService private readonly storageService: IStorageService,
		@IWorkspaceContextService private readonly contextService: IWorkspaceContextService,
		@IWorkspaceTrustManagementService private readonly trustManagementService: IWorkspaceTrustManagementService,
		@ISearchService private readonly searchService: ISearchService,
		@IEditorService private readonly editorService: IEditorService,
		@ICommandService private readonly commandService: ICommandService,
		@IFileDialogService private readonly fileDialogService: IFileDialogService,
		@IFileService private readonly fileService: IFileService,
		@INotificationService private readonly notificationService: INotificationService,
		@ILogService private readonly logService: ILogService,
	) {
		super();
		this.queryBuilder = this.instantiationService.createInstance(QueryBuilder);
		this._register(this.trustManagementService.onDidChangeTrust(() => this._onDidChangeReport.fire()));
		this._register(toDisposable(() => this.stopPolling()));
	}

	get report(): IProjectReport | undefined {
		return this._report;
	}

	get status(): ProjectScanStatus {
		return this._status;
	}

	get detectOnly(): boolean {
		return this._detectOnly;
	}

	get isModalShowing(): boolean {
		return !!this.modal.value?.isShowing;
	}

	get folderName(): string {
		const folders = this.contextService.getWorkspace().folders;
		return folders.length === 1 ? folders[0].name : folders.map(folder => folder.name).join(', ');
	}

	private folderUris(): string[] {
		return this.contextService.getWorkspace().folders.map(folder => folder.uri.toString());
	}

	private setStatus(status: ProjectScanStatus): void {
		if (this._status !== status) {
			this._status = status;
			this._onDidChangeReport.fire();
		}
	}

	// ---- Scanning -------------------------------------------------------------------------

	async startScan(reason: IStartScanArgs['reason'], detectOnly = false): Promise<boolean> {
		this.stopPolling();
		const source = this.pollSource = new CancellationTokenSource();
		this._detectOnly = detectOnly;
		this.setStatus('starting');
		const started = await this.backend.startScan({ reason, folders: this.folderUris(), trusted: this.isTrusted(), detectOnly: detectOnly || undefined });
		if (source.token.isCancellationRequested) {
			return false;
		}
		if (!started) {
			this.setStatus('unavailable');
			return false;
		}
		this.scanId = started.scanId;
		this.revision = -1;
		this.setStatus('scanning');
		void this.poll(started.scanId, source.token);
		return true;
	}

	/** Follows a scan by long-polling `getReport` until the report is final, lost or the extension stops answering. */
	private async poll(scanId: string, token: CancellationToken): Promise<void> {
		let failures = 0;
		while (!token.isCancellationRequested && this.scanId === scanId) {
			const asked = Date.now();
			const answer = await this.backend.getReport({ scanId, afterRevision: this.revision, waitMs: POLL_WAIT_MS }, POLL_WAIT_MS + POLL_GRACE_MS);
			if (token.isCancellationRequested || this.scanId !== scanId) {
				return;
			}
			switch (answer.kind) {
				case 'report': {
					failures = 0;
					const report = answer.report;
					if (report.scanId !== scanId || report.revision <= this.revision) {
						break;
					}
					this.revision = report.revision;
					this._report = report;
					if (report.state === 'running') {
						this._onDidChangeReport.fire();
						break;
					}
					this._status = report.state === 'cancelled' ? 'cancelled' : 'done';
					this._onDidChangeReport.fire();
					return;
				}
				case 'unchanged':
				case 'none':
					failures = 0;
					if (Date.now() - asked < POLL_IDLE_MS) {
						if (!await this.sleep(POLL_IDLE_MS, token)) {
							return;
						}
					}
					break;
				case 'lost':
					this.logService.info('[LocalCode project check] the extension lost the scan (restarted?)');
					this.setStatus('lost');
					return;
				case 'timeout':
				case 'unavailable':
					failures++;
					if (failures >= POLL_MAX_FAILURES) {
						this.setStatus(this._report?.scanId === scanId ? 'stalled' : 'unavailable');
						return;
					}
					// Back off: 0.5 s, 1 s, 2 s, …
					if (!await this.sleep(Math.min(4000, 500 * 2 ** (failures - 1)), token)) {
						return;
					}
					break;
			}
		}
	}

	/** Waits; `false` when cancelled meanwhile. */
	private async sleep(ms: number, token: CancellationToken): Promise<boolean> {
		try {
			await timeout(ms, token);
			return true;
		} catch {
			return false;
		}
	}

	private stopPolling(): void {
		this.pollSource?.dispose(true);
		this.pollSource = undefined;
	}

	async cancelScan(): Promise<void> {
		const scanId = this.scanId;
		if (!scanId || (this._status !== 'scanning' && this._status !== 'starting')) {
			return;
		}
		this.stopPolling();
		this.scanId = undefined;
		this.setStatus('cancelled');
		await this.backend.cancelScan(scanId);
	}

	async loadLastReport(): Promise<IProjectReport | undefined> {
		if (this._status === 'scanning' || this._status === 'starting') {
			return this._report;
		}
		const answer = await this.backend.getReport({}, LAST_REPORT_TIMEOUT);
		if (answer.kind === 'report' && (this._status as ProjectScanStatus) !== 'scanning' && (this._status as ProjectScanStatus) !== 'starting') {
			this._report = answer.report;
			this._status = answer.report.state === 'running' ? 'stalled' : 'done';
			this._onDidChangeReport.fire();
		}
		return this._report;
	}

	async countCodeFiles(limit: number): Promise<number | undefined> {
		const folders = this.contextService.getWorkspace().folders;
		if (folders.length === 0) {
			return 0;
		}
		const query = this.queryBuilder.file(folders, {
			_reason: 'localCodeProjectCheck',
			includePattern: CODE_FILE_GLOB,
			excludePattern: [{ pattern: [...CODE_COUNT_EXCLUDES] }],
			maxResults: Math.max(1, limit),
			// A project can't hide below the threshold with its own excludes or ignore files.
			disregardExcludeSettings: true,
			disregardSearchExcludeSettings: true,
			disregardIgnoreFiles: true,
			disregardGlobalIgnoreFiles: true,
			disregardParentIgnoreFiles: true,
		});
		const source = new CancellationTokenSource();
		try {
			const result = await raceTimeout(this.searchService.fileSearch(query, source.token), COUNT_TIMEOUT, () => source.cancel());
			return result?.results.length;
		} catch (error) {
			this.logService.warn(`[LocalCode project check] counting code files failed: ${toErrorMessage(error)}`);
			return undefined;
		} finally {
			source.dispose();
		}
	}

	// ---- Decisions ------------------------------------------------------------------------

	hasDecision(): boolean {
		const uris = this.folderUris();
		return uris.length > 0 && !!parseDecisions(this.storageService.get(PROJECT_CHECK_DECISIONS_KEY, StorageScope.APPLICATION))[decisionKey(uris)];
	}

	recordDecision(decision: ProjectCheckDecision, onlyIfNone?: boolean): void {
		const uris = this.folderUris();
		if (uris.length === 0) {
			return;
		}
		const key = decisionKey(uris);
		const decisions = parseDecisions(this.storageService.get(PROJECT_CHECK_DECISIONS_KEY, StorageScope.APPLICATION));
		if (onlyIfNone && decisions[key]) {
			return;
		}
		this.storageService.store(PROJECT_CHECK_DECISIONS_KEY, JSON.stringify(withDecision(decisions, key, decision, Date.now())), StorageScope.APPLICATION, StorageTarget.MACHINE);
	}

	// ---- Trust ----------------------------------------------------------------------------

	isTrusted(): boolean {
		return this.trustManagementService.isWorkspaceTrusted();
	}

	canTrust(): boolean {
		return this.trustManagementService.canSetWorkspaceTrust();
	}

	canTrustParent(): boolean {
		try {
			return this.trustManagementService.canSetParentFolderTrust();
		} catch {
			return false;
		}
	}

	async trust(alsoParent: boolean): Promise<boolean> {
		if (this.isTrusted()) {
			return true;
		}
		// Check again right before trusting: a policy or another window may have changed it.
		if (!this.trustManagementService.canSetWorkspaceTrust()) {
			this.notificationService.warn(localize('lcpc.cannotTrust', "This folder can't be trusted from here. Use Manage Workspace Trust instead."));
			return false;
		}
		try {
			if (alsoParent && this.canTrustParent()) {
				await this.trustManagementService.setParentFolderTrust(true);
			}
			if (!this.isTrusted()) {
				await this.trustManagementService.setWorkspaceTrust(true);
			}
		} catch (error) {
			this.notificationService.error(localize('lcpc.trustFailed', "Couldn't trust this folder: {0}", toErrorMessage(error)));
			return false;
		}
		this.recordDecision('trusted');
		this._onDidChangeReport.fire();
		return this.isTrusted();
	}

	// ---- UI -------------------------------------------------------------------------------

	showModal(reason: ProjectCheckModalReason, codeFiles?: number, codeFilesCapped?: boolean): void {
		if (this.modal.value?.isShowing) {
			this.modal.value.focus();
			return;
		}
		const modal = this.instantiationService.createInstance(LocalCodeProjectCheckModal, this, { reason, codeFiles, codeFilesCapped });
		this.modal.value = modal;
		modal.show();
	}

	async openReport(): Promise<void> {
		await this.editorService.openEditor(this.instantiationService.createInstance(LocalCodeProjectReportInput), { pinned: true });
		if (!this._report && this._status !== 'scanning' && this._status !== 'starting') {
			void this.loadLastReport();
		}
	}

	// ---- Extension pass-through -----------------------------------------------------------

	async setOsvConsent(allow: boolean, remember: boolean): Promise<void> {
		if (!await this.backend.setOsvConsent(allow, remember)) {
			this.notificationService.warn(localize('lcpc.osvFailed', "Couldn't save your choice. LocalCode AI isn't responding."));
		}
	}

	async ignoreFinding(id: string, ignored: boolean): Promise<void> {
		if (!await this.backend.ignoreFinding(id, ignored)) {
			this.notificationService.warn(localize('lcpc.ignoreFailed', "Couldn't update this finding. LocalCode AI isn't responding."));
			return;
		}
		const report = this._report;
		if (report) {
			// Show the change at once; the next report from the extension confirms it.
			this._report = {
				...report,
				findings: report.findings.map(finding => {
					if (finding.id !== id) {
						return finding;
					}
					const { ignored: _previous, ...rest } = finding;
					return ignored ? { ...rest, ignored: true } : rest;
				}),
			};
			this._onDidChangeReport.fire();
		}
	}

	runTask(taskId: string, variant?: 'noScripts'): Promise<IRunTaskResult> {
		return this.backend.runTask(taskId, variant);
	}

	recheck(paths: readonly URI[]): Promise<readonly IProjectFinding[] | undefined> {
		return this.backend.recheck(paths.map(path => path.toString()));
	}

	async exportMarkdown(): Promise<void> {
		const markdown = await this.backend.exportMarkdown();
		if (!markdown) {
			this.notificationService.info(localize('lcpc.exportNothing', "There's no report to export yet. Run Project Check first."));
			return;
		}
		const folder = this.contextService.getWorkspace().folders[0]?.uri;
		const target = await this.fileDialogService.showSaveDialog({
			title: localize('lcpc.exportTitle', "Export Project Check Report"),
			defaultUri: folder ? joinPath(folder, 'project-check-report.md') : undefined,
			filters: [{ name: localize('lcpc.markdown', "Markdown"), extensions: ['md'] }],
		});
		if (!target) {
			return;
		}
		try {
			await this.fileService.writeFile(target, VSBuffer.fromString(markdown));
		} catch (error) {
			this.notificationService.error(localize('lcpc.exportFailed', "Couldn't save the report: {0}", toErrorMessage(error)));
		}
	}

	async showCode(finding: IProjectFinding): Promise<void> {
		const resource = findingUri(finding);
		if (!resource) {
			return;
		}
		const line = finding.line ?? finding.snippet?.highlight?.line;
		const highlight = finding.snippet?.highlight;
		await this.editorService.openEditor({
			resource,
			options: {
				pinned: true,
				revealIfOpened: true,
				selection: line ? (highlight && highlight.line === line
					? { startLineNumber: line, startColumn: highlight.start + 1, endLineNumber: line, endColumn: highlight.end + 1 }
					: { startLineNumber: line, startColumn: (finding.column ?? 0) + 1 }) : undefined,
			},
		});
	}

	explain(finding: IProjectFinding): Promise<void> {
		return this.openChat(finding, explainQuery(finding), 'ask');
	}

	fix(finding: IProjectFinding): Promise<void> {
		// Never agent mode: nothing from an untrusted project should run.
		return this.openChat(finding, fixQuery(finding), 'edit');
	}

	private async openChat(finding: IProjectFinding, query: string, mode: 'ask' | 'edit'): Promise<void> {
		const resource = findingUri(finding);
		const lines = findingLines(finding);
		const attachFiles: (URI | { uri: URI; range: IRange })[] = [];
		if (resource) {
			attachFiles.push(lines ? { uri: resource, range: { startLineNumber: lines.start, startColumn: 1, endLineNumber: lines.end + 1, endColumn: 1 } } : resource);
		}
		try {
			await this.commandService.executeCommand(CHAT_OPEN_COMMAND, { query, attachFiles, mode });
		} catch (error) {
			this.logService.warn(`[LocalCode project check] opening chat failed: ${toErrorMessage(error)}`);
		}
	}
}
