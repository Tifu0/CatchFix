import type { Component, Environment } from '@catchfix/contracts';
import type { FingerprintBasis } from './fingerprint.ts';
import type { GroupState } from './lifecycle.ts';
import { isTransient } from './transient.ts';

const OVERDUE_MS = 24 * 60 * 60_000;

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
  const { group, trigger, enabled } = request;
  if (!enabled) return { action: 'wait', reason: 'disabled' };
  if (group.state !== 'open' || group.ignored)
    return { action: 'reject', reason: 'group_not_open' };

  const unfit = trigger === 'automatic' ? findUnfitReason(request) : null;
  if (unfit) return { action: 'reject', reason: unfit };

  const full = findCapacityReason(request);
  return full ? { action: 'wait', reason: full } : { action: 'launch' };
}

function findUnfitReason({ group, occurrence, projectRuns }: DispatchRequest): RejectReason | null {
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
  const timeout = limits.runTimeoutMinutes * 60_000;
  const isActive = (run: Run) =>
    run.endedAt === null && now.getTime() - run.startedAt.getTime() < timeout;
  if (projectRuns.filter(isActive).length >= limits.maxConcurrentRuns) return 'busy';

  const startedToday = projectRuns.filter((run) => utcDay(run.startedAt) === utcDay(now));
  return startedToday.length >= limits.dailyRuns ? 'budget_exhausted' : null;
}

function utcDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export interface QueueEntry {
  readonly groupId: string;
  readonly queuedAt: Date;
  readonly occurrences: number;
}

export function sortQueue(entries: readonly QueueEntry[], now: Date): QueueEntry[] {
  const isOverdue = (entry: QueueEntry) => now.getTime() - entry.queuedAt.getTime() > OVERDUE_MS;
  return entries.toSorted((a, b) => {
    const overdue = isOverdue(a);
    if (overdue !== isOverdue(b)) return overdue ? -1 : 1;
    const byAge = a.queuedAt.getTime() - b.queuedAt.getTime();
    const byOccurrences = overdue ? 0 : b.occurrences - a.occurrences;
    return byOccurrences || byAge || (a.groupId < b.groupId ? -1 : 1);
  });
}
