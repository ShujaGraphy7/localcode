/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Project Check: the state of one scan, its revisions and long-polling (no vscode import).

import { applyIgnored, findingCounts, mergeFindings } from './report';
import { IDependencyInfo, IProjectFinding, IProjectInfo, IProjectPhase, IProjectReport, ISuggestedTask, ProjectPhaseId } from './projectReport';
import { scoreFindings } from './score';

/** The order phases run and are shown in. */
export const PHASE_ORDER: readonly ProjectPhaseId[] = ['detect', 'harm', 'dependencies', 'binaries', 'bugs', 'ai'];
/** Revisions are published at most this often (about 4 a second). */
export const MIN_REVISION_INTERVAL_MS = 250;
/** Longest a `getReport` long-poll is held. */
export const MAX_WAIT_MS = 5000;

/** Clock and timers, replaceable in tests. */
export interface ISessionClock {
	now(): number;
	setTimeout(fn: () => void, ms: number): unknown;
	clearTimeout(handle: unknown): void;
}

const REAL_CLOCK: ISessionClock = {
	now: () => Date.now(),
	setTimeout: (fn, ms) => setTimeout(fn, ms),
	clearTimeout: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** How a session starts. */
export interface IScanSessionOptions {
	readonly scanId: string;
	readonly folders: IProjectReport['folders'];
	readonly osvConsent: IProjectReport['osvConsent'];
	readonly ignored?: Iterable<string>;
	/** Suggested tasks for the current findings (recomputed on every revision). */
	readonly tasks?: (findings: readonly IProjectFinding[], project: IProjectInfo | undefined) => ISuggestedTask[];
	/** Phases that won't run (for example everything but detect in a detect-only scan). */
	readonly phases?: readonly ProjectPhaseId[];
	readonly clock?: ISessionClock;
}

/** Answer of a long-poll. */
export type SessionAnswer = IProjectReport | { readonly unchanged: true };

type Limits = IProjectReport['limits'];

/**
 * One scan: phases, finding lists per source, and a revision that goes up (at most about 4 times a
 * second) whenever something changed. `waitFor` answers as soon as the revision is newer than the
 * caller's, or `{ unchanged: true }` after the wait.
 */
export class ScanSession {
	readonly scanId: string;
	readonly startedAt: number;
	private _revision = 0;
	private _state: IProjectReport['state'] = 'running';
	private finishedAt: number | undefined;
	private readonly phases = new Map<ProjectPhaseId, IProjectPhase>();
	private readonly lists = new Map<string, readonly IProjectFinding[]>();
	private readonly ignored: Set<string>;
	private project: IProjectInfo | undefined;
	private dependencies: IDependencyInfo | undefined;
	private limits: Limits = { filesScanned: 0, filesSkipped: 0, bytesScanned: 0, truncated: false, notes: [] };
	private osvConsent: IProjectReport['osvConsent'];
	private readonly folders: IProjectReport['folders'];
	private readonly tasks: IScanSessionOptions['tasks'];
	private readonly clock: ISessionClock;
	private dirty = false;
	private lastBump = Number.NEGATIVE_INFINITY;
	private timer: unknown;
	private cached: IProjectReport | undefined;
	private readonly waiters = new Set<(report: IProjectReport) => void>();

	constructor(options: IScanSessionOptions) {
		this.scanId = options.scanId;
		this.folders = options.folders;
		this.osvConsent = options.osvConsent;
		this.ignored = new Set(options.ignored ?? []);
		this.tasks = options.tasks;
		this.clock = options.clock ?? REAL_CLOCK;
		this.startedAt = this.clock.now();
		const active = new Set(options.phases ?? PHASE_ORDER);
		for (const id of PHASE_ORDER) {
			this.phases.set(id, active.has(id) ? { id, state: 'pending', findings: 0 } : { id, state: 'skipped', skipped: 'disabled', findings: 0 });
		}
		this.changed();
	}

	get revision(): number {
		return this._revision;
	}

	get state(): IProjectReport['state'] {
		return this._state;
	}

	get isRunning(): boolean {
		return this._state === 'running';
	}

	phase(id: ProjectPhaseId): IProjectPhase {
		return this.phases.get(id)!;
	}

	/** Updates a phase; `undefined` values clear the field. */
	setPhase(id: ProjectPhaseId, patch: Partial<Omit<IProjectPhase, 'id'>>): void {
		const next: Record<string, unknown> = { ...this.phases.get(id)!, ...patch, id };
		for (const key of Object.keys(next)) {
			if (next[key] === undefined) {
				delete next[key];
			}
		}
		this.phases.set(id, next as unknown as IProjectPhase);
		this.changed();
	}

	/** Replaces the findings from one source (`harm`, `osv`, `bugs`…). */
	setFindings(key: string, findings: readonly IProjectFinding[]): void {
		this.lists.set(key, findings);
		this.changed();
	}

	findings(key: string): readonly IProjectFinding[] {
		return this.lists.get(key) ?? [];
	}

	setProject(project: IProjectInfo | undefined): void {
		this.project = project;
		this.changed();
	}

	get projectInfo(): IProjectInfo | undefined {
		return this.project;
	}

	setDependencies(dependencies: IDependencyInfo | undefined): void {
		this.dependencies = dependencies;
		this.changed();
	}

	setLimits(patch: Partial<Limits>): void {
		this.limits = { ...this.limits, ...patch };
		this.changed();
	}

	addNote(note: string): void {
		if (!this.limits.notes.includes(note)) {
			this.setLimits({ notes: [...this.limits.notes, note] });
		}
	}

	setOsvConsent(consent: IProjectReport['osvConsent']): void {
		if (consent !== this.osvConsent) {
			this.osvConsent = consent;
			this.changed();
		}
	}

	setIgnored(id: string, ignored: boolean): void {
		if (ignored) {
			this.ignored.add(id);
		} else {
			this.ignored.delete(id);
		}
		this.changed();
	}

	/** Ends the scan; phases still pending or running become cancelled (or failed). */
	finish(state: Exclude<IProjectReport['state'], 'running'>): void {
		if (!this.isRunning) {
			return;
		}
		for (const [id, phase] of this.phases) {
			if (phase.state === 'pending' || phase.state === 'running') {
				this.phases.set(id, { ...phase, state: state === 'failed' ? 'failed' : 'cancelled' });
			}
		}
		this._state = state;
		this.finishedAt = this.clock.now();
		this.changed();
	}

	/** Marks a change; the revision goes up now or as soon as the throttle allows. */
	changed(): void {
		this.cached = undefined;
		this.dirty = true;
		if (this.timer !== undefined) {
			return;
		}
		const wait = this.lastBump + MIN_REVISION_INTERVAL_MS - this.clock.now();
		if (wait <= 0) {
			this.bump();
		} else {
			this.timer = this.clock.setTimeout(() => {
				this.timer = undefined;
				this.bump();
			}, wait);
		}
	}

	private bump(): void {
		if (!this.dirty) {
			return;
		}
		this.dirty = false;
		this._revision++;
		this.lastBump = this.clock.now();
		this.cached = undefined;
		if (this.waiters.size) {
			const report = this.snapshot();
			const waiters = [...this.waiters];
			this.waiters.clear();
			waiters.forEach(resolve => resolve(report));
		}
	}

	/** The report as of the current revision. */
	snapshot(): IProjectReport {
		if (this.cached) {
			return this.cached;
		}
		const findings = applyIgnored(mergeFindings([...this.lists.values()]), this.ignored);
		const hasResults = PHASE_ORDER.some(id => id !== 'detect' && this.phases.get(id)!.state === 'done');
		this.cached = {
			version: 1,
			scanId: this.scanId,
			revision: this._revision,
			state: this._state,
			startedAt: this.startedAt,
			...(this.finishedAt !== undefined ? { finishedAt: this.finishedAt } : {}),
			folders: this.folders,
			phases: PHASE_ORDER.map(id => this.phases.get(id)!),
			...(this.project ? { project: this.project } : {}),
			...(this.dependencies ? { dependencies: this.dependencies } : {}),
			findings,
			findingCounts: findingCounts(findings),
			tasks: this.tasks?.(findings, this.project) ?? [],
			...(hasResults ? { score: scoreFindings(findings) } : {}),
			limits: this.limits,
			osvConsent: this.osvConsent,
		};
		return this.cached;
	}

	/**
	 * Answers with the report as soon as its revision is newer than `afterRevision` (at once when it
	 * already is, or when `afterRevision` is undefined), else `{ unchanged: true }` after `waitMs`
	 * (at most {@link MAX_WAIT_MS}).
	 */
	waitFor(afterRevision: number | undefined, waitMs: number | undefined): Promise<SessionAnswer> {
		if (afterRevision === undefined || this._revision > afterRevision) {
			return Promise.resolve(this.snapshot());
		}
		const wait = Math.max(0, Math.min(MAX_WAIT_MS, waitMs ?? 0));
		if (wait === 0) {
			return Promise.resolve({ unchanged: true });
		}
		return new Promise<SessionAnswer>(resolve => {
			const done = (report: IProjectReport) => {
				this.clock.clearTimeout(handle);
				resolve(report);
			};
			const handle = this.clock.setTimeout(() => {
				this.waiters.delete(done);
				resolve({ unchanged: true });
			}, wait);
			this.waiters.add(done);
		});
	}

	/** Answers every waiting long-poll with the current report and stops the throttle timer. */
	dispose(): void {
		if (this.timer !== undefined) {
			this.clock.clearTimeout(this.timer);
			this.timer = undefined;
		}
		if (this.dirty) {
			this.bump();
		}
		const report = this.snapshot();
		const waiters = [...this.waiters];
		this.waiters.clear();
		waiters.forEach(resolve => resolve(report));
	}
}
