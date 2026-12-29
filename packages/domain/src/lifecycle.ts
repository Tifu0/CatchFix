export type GroupState = 'open' | 'fixing' | 'proposed' | 'resolved' | 'needs_human';

export interface ErrorGroup {
  readonly state: GroupState;
  readonly ignored: boolean;
  readonly episode: number;
  readonly occurrences: number;
  readonly firstSeenAt: string;
  readonly lastSeenAt: string;
  /** Affected commits, sorted and without duplicates. */
  readonly commits: readonly string[];
  /** Set only while the group is resolved. */
  readonly fixCommit: string | null;
}

export interface Occurrence {
  readonly occurredAt: string;
  readonly commit: string;
  readonly repeatCount: number;
  /** Whether the failing commit contains the group's fix, according to source control. */
  readonly containsFix: 'yes' | 'no' | 'unknown';
  /** Whether the store already has this event ID. */
  readonly alreadyRecorded: boolean;
}

export type GroupTrigger =
  | { readonly type: 'run_started' }
  | { readonly type: 'pr_opened' }
  | { readonly type: 'run_failed' }
  | { readonly type: 'run_requeued' }
  | { readonly type: 'pr_merged'; readonly commit: string }
  | { readonly type: 'pr_closed' }
  | { readonly type: 'retry_requested' }
  | { readonly type: 'resolved_manually'; readonly commit: string };

export type TransitionResult =
  { readonly ok: true; readonly group: ErrorGroup } | { readonly ok: false };

const TRANSITIONS: Readonly<Record<GroupState, Partial<Record<GroupTrigger['type'], GroupState>>>> =
  {
    open: { run_started: 'fixing', resolved_manually: 'resolved' },
    fixing: { pr_opened: 'proposed', run_failed: 'needs_human', run_requeued: 'open' },
    proposed: { pr_merged: 'resolved', pr_closed: 'needs_human' },
    needs_human: { retry_requested: 'open', resolved_manually: 'resolved' },
    resolved: {},
  };

export function openGroup(first: Occurrence): ErrorGroup {
  return {
    state: 'open',
    ignored: false,
    episode: 1,
    occurrences: first.repeatCount,
    firstSeenAt: first.occurredAt,
    lastSeenAt: first.occurredAt,
    commits: [first.commit],
    fixCommit: null,
  };
}

export function recordOccurrence(group: ErrorGroup, occurrence: Occurrence): ErrorGroup {
  if (occurrence.alreadyRecorded) return group;
  const { occurredAt } = occurrence;
  const counted: ErrorGroup = {
    ...group,
    occurrences: group.occurrences + occurrence.repeatCount,
    firstSeenAt: isBefore(occurredAt, group.firstSeenAt) ? occurredAt : group.firstSeenAt,
    lastSeenAt: isBefore(group.lastSeenAt, occurredAt) ? occurredAt : group.lastSeenAt,
    commits: [...new Set([...group.commits, occurrence.commit])].toSorted(),
  };
  const isRegression =
    group.state === 'resolved' && !group.ignored && occurrence.containsFix === 'yes';
  return isRegression
    ? { ...counted, state: 'open', episode: group.episode + 1, fixCommit: null }
    : counted;
}

export function transition(group: ErrorGroup, trigger: GroupTrigger): TransitionResult {
  const state = TRANSITIONS[group.state][trigger.type];
  if (state === undefined || (group.ignored && trigger.type === 'run_started')) {
    return { ok: false };
  }
  const fixCommit = 'commit' in trigger ? trigger.commit : null;
  return { ok: true, group: { ...group, state, fixCommit } };
}

export function setIgnored(group: ErrorGroup, ignored: boolean): ErrorGroup {
  return { ...group, ignored };
}

function isBefore(a: string, b: string): boolean {
  return Date.parse(a) < Date.parse(b);
}
