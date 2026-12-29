import type { Component, ErrorEvent, SourceMapFile, SourceMapUpload } from '@catchfix/contracts';
import type { Attempt } from './agent-chain.ts';
import type { Limits, RunTrigger } from './dispatch.ts';
import type { Fingerprint, FingerprintBasis } from './fingerprint.ts';
import type { ErrorGroup } from './lifecycle.ts';
import type { FileChange, HighImpactReason, Impact } from './patch/review.ts';

export type Admission =
  | { readonly status: 'admitted'; readonly projectId: string }
  | { readonly status: 'unknown_key' }
  | { readonly status: 'rate_limited' };

export interface EventRecord {
  readonly projectId: string;
  readonly fingerprint: Fingerprint;
  readonly event: ErrorEvent;
  readonly receivedAt: Date;
}

/** Computes the next group. It runs inside the store's transaction, so it must be pure. */
export type GroupRule = (current: ErrorGroup | null, alreadyRecorded: boolean) => ErrorGroup;

/** The guarantees of each method are in spec 008. */
export interface EventStore {
  /** Finds the project of a key and counts one event against its limit per minute. */
  admit(keyHash: string, now: Date, eventsPerMinute: number): Promise<Admission>;
  findFixCommit(projectId: string, fingerprint: string): Promise<string | null>;
  /** Gives `null` if the event ID was already recorded under another fingerprint. */
  record(record: EventRecord, rule: GroupRule): Promise<ErrorGroup | null>;
}

export interface SourceMapQuery {
  readonly commit: string;
  readonly files: readonly string[];
  /** Whether another build may answer, if it has more of the files. */
  readonly anyBuild: boolean;
}

export interface SourceMaps {
  readonly commit: string;
  readonly maps: ReadonlyMap<string, SourceMapFile>;
}

/** Which build answers, and what is kept, is in spec 012. */
export interface SourceMapStore {
  findProject(keyHash: string): Promise<string | null>;
  saveSourceMaps(projectId: string, upload: SourceMapUpload, now: Date): Promise<void>;
  findSourceMaps(projectId: string, query: SourceMapQuery): Promise<SourceMaps | null>;
}

export interface ProjectSummary {
  readonly id: string;
  readonly name: string;
  /** `owner/name` in GitHub. */
  readonly repository: string | null;
  readonly activeGroups: number;
  readonly lastSeenAt: string | null;
}

export interface GroupSummary
  extends Pick<
    ErrorGroup,
    'state' | 'ignored' | 'episode' | 'occurrences' | 'firstSeenAt' | 'lastSeenAt'
  > {
  readonly id: string;
  readonly component: Component;
  readonly errorType: string;
  readonly message: string;
  readonly basis: FingerprintBasis;
}

export interface GroupDetail extends GroupSummary, Pick<ErrorGroup, 'commits' | 'fixCommit'> {
  readonly projectId: string;
  readonly projectName: string;
  /** Those that keep their content, the newest first. */
  readonly events: readonly ErrorEvent[];
  /** The newest first. */
  readonly runs: readonly RunSummary[];
}

export type RunOutcome = 'proposed' | 'not_reproduced' | 'rejected' | 'failed' | 'expired';

export interface RunResult {
  /** Only the store ends a run as expired. */
  readonly outcome: Exclude<RunOutcome, 'expired'>;
  readonly diagnosis: string | null;
  /** Its number, when the outcome is `proposed`. */
  readonly pullRequest?: number;
}

export interface RunSummary {
  readonly id: string;
  readonly groupId: string;
  readonly errorType: string;
  readonly trigger: RunTrigger;
  readonly queuedAt: string;
  readonly retryAt: string | null;
  /** Null while it waits in the queue. */
  readonly startedAt: string | null;
  readonly endedAt: string | null;
  readonly outcome: RunOutcome | null;
  /** Written by the agent: untrusted. */
  readonly diagnosis: string | null;
  readonly pullRequest: number | null;
  /** The last session that worked on it. */
  readonly sessionUrl: string | null;
}

export interface ProjectRuns {
  readonly running: readonly RunSummary[];
  /** In the order they will start. */
  readonly queued: readonly RunSummary[];
  /** Counts against the budget of the UTC day. */
  readonly startedToday: number;
}

export interface StartedRun {
  readonly id: string;
  readonly projectId: string;
  readonly groupId: string;
  readonly episode: number;
  readonly trigger: RunTrigger;
  readonly event: ErrorEvent;
  /** How many times it has started, this one included. */
  readonly pass: number;
}

export interface RunStage {
  readonly stage: 'repair' | 'verify' | 'publish';
  /** Valid for one session. Null when none is expected. */
  readonly key: string | null;
  /** What the repair session was given. The three commits are in the mirror. */
  readonly baseCommit: string;
  readonly patchCommit?: string;
  /** What the verification session was given. */
  readonly pinnedCommit?: string;
  readonly diagnosis?: string;
}

/** A running run, seen from the session that works on it. */
export interface RunWork {
  readonly runId: string;
  readonly projectId: string;
  readonly repository: string;
  readonly event: ErrorEvent;
  readonly pass: number;
  readonly providerId: string;
  readonly stage: RunStage['stage'];
  readonly baseCommit: string;
  readonly patchCommit: string | null;
  readonly pinnedCommit: string | null;
  readonly diagnosis: string | null;
}

export interface Alert {
  readonly runId: string;
  readonly repository: string;
  readonly errorType: string;
  readonly outcome: RunOutcome;
  readonly diagnosis: string | null;
}

/** For whoever launches the agent. Spec 015. Every `false` means that the run had moved on. */
export interface RunStore {
  /** Also ends the expired runs of the project. */
  startNextRun(projectId: string, now: Date, limits: Limits): Promise<StartedRun | null>;
  /** Back to the queue for lack of quota. */
  requeueRun(runId: string, retryAt: Date): Promise<boolean>;
  finishRun(runId: string, result: RunResult, now: Date): Promise<boolean>;
  /** Must come before calling the provider. With `false`, it must not be called. */
  startAttempt(runId: string, providerId: string, now: Date): Promise<boolean>;
  finishAttempt(
    runId: string,
    providerId: string,
    outcome: Attempt['outcome'],
    now: Date,
  ): Promise<boolean>;
  /** Those of the current pass that have ended, for `nextAgentStep`. */
  listAttempts(runId: string): Promise<Attempt[]>;
  findRepository(projectId: string): Promise<string | null>;
  /** Moves the run on if `fromKey` is still its key. Of several calls at once, one gets `true`. */
  enterStage(runId: string, fromKey: string | null, stage: RunStage): Promise<boolean>;
  saveSessionUrl(runId: string, url: string): Promise<void>;
  findWork(key: string): Promise<RunWork | null>;
  /** Gives the project, or `null` if the pull request is not one of ours that is open. */
  closePullRequest(
    repository: string,
    number: number,
    mergeCommit: string | null,
  ): Promise<string | null>;
  /** Marks as sent the alert of a run that ended without a pull request. */
  claimAlert(projectId: string, now: Date): Promise<Alert | null>;
  releaseAlert(runId: string): Promise<void>;
}

/** What a session left. The texts are untrusted. */
export interface SessionReport {
  readonly signal: string | null;
  readonly result: string | null;
  /** The last commit of the session. */
  readonly commit: string;
}

/** The mirror repository where the sessions work. Spec 016. */
export interface Workspace {
  prepareRepair(input: {
    readonly repository: string;
    readonly commit: string;
    readonly key: string;
    readonly event: ErrorEvent;
  }): Promise<
    { readonly status: 'ready'; readonly commit: string } | { readonly status: 'commit_not_found' }
  >;
  /** Gives the commit that the session has to check. */
  prepareVerification(input: {
    readonly key: string;
    readonly base: string;
    readonly patch: string;
    readonly testFiles: readonly string[];
    readonly otherFiles: readonly string[];
  }): Promise<string>;
  readReport(key: string): Promise<SessionReport | null>;
  /** Gives `null` if the patch does not descend from the base, or is too big to list. */
  readPatch(base: string, patch: string): Promise<FileChange[] | null>;
  deleteSession(key: string): Promise<void>;
}

export interface PullRequestInput {
  readonly runId: string;
  readonly repository: string;
  /** The failing commit, which the branch starts from. */
  readonly commit: string;
  /** In the mirror. */
  readonly patch: string;
  readonly files: readonly FileChange[];
  readonly errorType: string;
  readonly diagnosis: string;
  readonly review: { readonly impact: Impact; readonly reasons: readonly HighImpactReason[] };
  /** Tests that fail in the mirror with and without the patch. */
  readonly knownFailures: readonly string[];
}

/** What reaches the monitored project. */
export interface Delivery {
  openPullRequest(input: PullRequestInput): Promise<number>;
  openAlert(alert: Alert): Promise<void>;
}

export type StartResult =
  | { readonly status: 'started'; readonly url: string | null }
  | { readonly status: 'quota_exhausted'; readonly resetsAt: Date | null }
  | { readonly status: 'unavailable' }
  /** The answer was lost, so a session may be running. */
  | { readonly status: 'unknown' };

export interface CodingAgent {
  start(kind: 'repair' | 'verify', key: string): Promise<StartResult>;
}

/** `active` is what is neither resolved nor ignored. */
export type GroupView = 'active' | 'resolved' | 'ignored';

export interface RunControl {
  isAgentEnabled(): Promise<boolean>;
  setAgentEnabled(enabled: boolean): Promise<void>;
  /** Queues a manual run. Gives `false` if the group is not open or keeps no event. */
  requestRun(groupId: string, now: Date): Promise<boolean>;
  findProjectRuns(projectId: string, now: Date): Promise<ProjectRuns>;
}

export interface PanelStore extends RunControl {
  listProjects(): Promise<ProjectSummary[]>;
  /** Gives `false` if the identifier is in use. */
  createProject(project: { id: string; name: string; keyHash: string }): Promise<boolean>;
  replaceKey(projectId: string, keyHash: string): Promise<boolean>;
  findRepository(projectId: string): Promise<string | null>;
  setRepository(projectId: string, repository: string | null): Promise<boolean>;
  listGroups(
    projectId: string,
    options: { readonly view: GroupView; readonly page: number },
  ): Promise<{ readonly groups: GroupSummary[]; readonly total: number }>;
  findGroup(id: string): Promise<GroupDetail | null>;
  /** The rule runs under the lock of the group, and refuses with `null`. */
  changeGroup(id: string, rule: (group: ErrorGroup) => ErrorGroup | null): Promise<boolean>;
}

export interface SourceControl {
  /** Whether `ancestor` is part of the history of `descendant`. */
  containsCommit(
    projectId: string,
    commits: { readonly ancestor: string; readonly descendant: string },
  ): Promise<'yes' | 'no' | 'unknown'>;
}
