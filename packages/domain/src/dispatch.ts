import type { Component, Environment } from '@catchfix/contracts';
import type { FingerprintBasis } from './fingerprint.ts';
import type { GroupState } from './lifecycle.ts';
import { isTransient } from './transient.ts';

const OVERDUE_MS = 24 * 60 * 60_000;
const UNKNOWN_RESET_MS = 60 * 60_000;

export type RunTrigger = 'automatic' | 'manual';

export interface Limits {
  readonly maxConcurrentRuns: number;
  readonly dailyRuns: number;
  readonly runTimeoutMinutes: number;
}

export const DEFAULT_LIMITS: Limits = {
  maxConcurrentRuns: 1,
  dailyRuns: 10,
  runTimeoutMinutes: 60,
};

/** A run that has started. Runs still in the queue are not listed. */
export interface Run {
  readonly groupId: string;
  readonly episode: number;
  readonly trigger: RunTrigger;
  readonly startedAt: Date;
  readonly endedAt: Date | null;
}

export interface DispatchRequest {
  readonly now: Date;
  readonly trigger: RunTrigger;
  readonly enabled: boolean;
  readonly limits: Limits;
  readonly group: {
    readonly id: string;
    readonly state: GroupState;
    readonly ignored: boolean;
    readonly episode: number;
  };
  readonly occurrence: {
    readonly component: Component;
    readonly environment: Environment;
    readonly errorType: string;
    readonly message: string;
    readonly authenticated: boolean;
    readonly basis: FingerprintBasis;
  };
  /** Must cover today and every run of the group. */
  readonly projectRuns: readonly Run[];
}

export type RejectReason =
  | 'group_not_open'
  | 'not_production'
  | 'untranslated_stack'
  | 'no_app_code'
  | 'transient'
  | 'anonymous_browser'
  | 'episode_already_run';
export type WaitReason = 'disabled' | 'busy' | 'budget_exhausted';

export type DispatchDecision =
  | { readonly action: 'launch' }
  | { readonly action: 'wait'; readonly reason: WaitReason }
  | { readonly action: 'reject'; readonly reason: RejectReason };

export function decideDispatch(request: DispatchRequest): DispatchDecision {
  const { enabled } = request;
  if (!enabled) return { action: 'wait', reason: 'disabled' };
  const rejection = findRejection(request);
  if (rejection) return { action: 'reject', reason: rejection };

  const full = findCapacityReason(request);
  return full ? { action: 'wait', reason: full } : { action: 'launch' };
}

type Candidate = Pick<DispatchRequest, 'trigger' | 'group' | 'occurrence' | 'projectRuns'>;

/** The checks for entering the queue: neither the switch nor the capacity matters yet. */
export function findRejection(candidate: Candidate): RejectReason | null {
  const { group, trigger } = candidate;
  if (group.state !== 'open' || group.ignored) return 'group_not_open';
  return trigger === 'automatic' ? findUnfitReason(candidate) : null;
}

function findUnfitReason({ group, occurrence, projectRuns }: Candidate): RejectReason | null {
  const { basis, component, environment, errorType, message, authenticated } = occurrence;
  if (environment !== 'production') return 'not_production';
  if (basis === 'untranslated') return 'untranslated_stack';
  if (basis !== 'app') return 'no_app_code';
  if (isTransient(errorType, message)) return 'transient';
  if (component === 'browser' && !authenticated) return 'anonymous_browser';
  const alreadyRun = projectRuns.some(
    (run) =>
      run.groupId === group.id && run.episode === group.episode && run.trigger === 'automatic',
  );
  return alreadyRun ? 'episode_already_run' : null;
}

function findCapacityReason({ now, limits, projectRuns }: DispatchRequest): WaitReason | null {
  const isActive = (run: Run) => run.endedAt === null && !isExpired(run, limits, now);
  if (projectRuns.filter(isActive).length >= limits.maxConcurrentRuns) return 'busy';

  const startedToday = projectRuns.filter((run) => utcDay(run.startedAt) === utcDay(now));
  return startedToday.length >= limits.dailyRuns ? 'budget_exhausted' : null;
}

export const isExpired = (run: Run, limits: Limits, now: Date): boolean =>
  run.endedAt === null &&
  now.getTime() - run.startedAt.getTime() >= limits.runTimeoutMinutes * 60_000;

function utcDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export interface QueueEntry {
  readonly groupId: string;
  readonly trigger: RunTrigger;
  readonly queuedAt: Date;
  readonly occurrences: number;
}

export function sortQueue<Entry extends QueueEntry>(entries: readonly Entry[], now: Date): Entry[] {
  const isOverdue = (entry: QueueEntry) => now.getTime() - entry.queuedAt.getTime() > OVERDUE_MS;
  const rank = (entry: QueueEntry) => {
    if (entry.trigger === 'manual') return 0;
    return isOverdue(entry) ? 1 : 2;
  };
  return entries.toSorted((a, b) => {
    if (rank(a) !== rank(b)) return rank(a) - rank(b);
    const byAge = a.queuedAt.getTime() - b.queuedAt.getTime();
    const byOccurrences = rank(a) === 2 ? b.occurrences - a.occurrences : 0;
    return byOccurrences || byAge || (a.groupId < b.groupId ? -1 : 1);
  });
}

/** A run in the queue, with what the decision needs. */
export interface QueuedRun extends QueueEntry {
  readonly runId: string;
  /** When the quota resets, if the run came back for lack of it. */
  readonly retryAt: Date | null;
  readonly group: Omit<DispatchRequest['group'], 'id'>;
  readonly occurrence: DispatchRequest['occurrence'];
}

export interface PickRequest extends Pick<DispatchRequest, 'now' | 'enabled' | 'limits'> {
  /** Those started today and those still running. */
  readonly runs: readonly Run[];
  readonly queue: readonly QueuedRun[];
}

/** Which run of a project starts now, and which ones leave the queue because they never will. */
export function pickRun({ queue, runs, ...request }: PickRequest): {
  readonly start: string | null;
  readonly drop: readonly string[];
} {
  const { now } = request;
  const drop: string[] = [];
  // Another run of the project would find the same quota spent.
  if (queue.some(({ retryAt }) => retryAt !== null && retryAt > now)) return { start: null, drop };
  for (const { runId, groupId, trigger, group, occurrence } of sortQueue(queue, now)) {
    const decision = decideDispatch({
      ...request,
      trigger,
      group: { ...group, id: groupId },
      occurrence,
      projectRuns: runs,
    });
    if (decision.action === 'launch') return { start: runId, drop };
    // Switch, places and budget are the same for the rest of the queue.
    if (decision.action === 'wait') return { start: null, drop };
    drop.push(runId);
  }
  return { start: null, drop };
}

export const quotaRetryAt = (resetsAt: Date | null, now: Date): Date =>
  resetsAt ?? new Date(now.getTime() + UNKNOWN_RESET_MS);
