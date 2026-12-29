import type { ErrorEvent } from '@catchfix/contracts';
import {
  type Alert,
  type Attempt,
  type FingerprintBasis,
  findRejection,
  type GroupState,
  type GroupTrigger,
  isExpired,
  type Limits,
  pickRun,
  type Run,
  type RunControl,
  type RunOutcome,
  type RunStage,
  type RunStore,
  type RunSummary,
  type RunTrigger,
  type RunWork,
  type StartedRun,
  sortQueue,
  transition,
} from '@catchfix/domain';
import type { Pool, PoolClient } from 'pg';
import { isRowId, lockGroupById, saveGroup } from './group.ts';
import { inTransaction } from './transaction.ts';

const MAX_DIAGNOSIS = 10_000;

const GROUP_TRIGGERS: Readonly<Record<RunOutcome, GroupTrigger>> = {
  proposed: { type: 'pr_opened' },
  not_reproduced: { type: 'run_failed' },
  rejected: { type: 'run_failed' },
  failed: { type: 'run_failed' },
  expired: { type: 'run_failed' },
};

/** What only means something while the run is running. */
const FORGET_SESSION = `stage = null, session_key = null, base_commit = null, patch_commit = null,
  pinned_commit = null`;

type Store = Omit<RunStore, 'findRepository'> & RunControl;

export function createRunStore(pool: Pool): Store {
  return {
    isAgentEnabled: () => isAgentEnabled(pool),

    async setAgentEnabled(enabled) {
      await pool.query('update agent_switch set enabled = $1', [enabled]);
    },

    async requestRun(groupId, now) {
      if (!isRowId(groupId)) return false;
      return inTransaction(pool, async (client) => {
        const locked = await lockGroupById(client, groupId);
        if (locked?.group.state !== 'open' || locked.group.ignored) return false;
        const { rowCount } = await client.query(
          `insert into runs (project_id, group_id, episode, trigger, event, queued_at)
           select $1, group_id, $3, 'manual', content, $4 from events
           where group_id = $2 and content is not null
           order by received_at desc, event_id limit 1
           on conflict (group_id) where ended_at is null do update set trigger = 'manual'`,
          [locked.projectId, groupId, locked.group.episode, now],
        );
        return rowCount === 1;
      });
    },

    async findProjectRuns(projectId, now) {
      const [open, today] = await Promise.all([
        pool.query<RunRow & { occurrences: string }>(
          `select r.*, g.error_type, g.occurrences from runs r
           join error_groups g on g.id = r.group_id
           where r.project_id = $1 and r.ended_at is null order by r.started_at`,
          [projectId],
        ),
        pool.query<{ total: number }>(
          `select count(*)::int as total from runs
           where project_id = $1 and started_at >= date_trunc('day', $2::timestamptz, 'UTC')`,
          [projectId, now],
        ),
      ]);
      const queued = open.rows
        .filter((row) => row.started_at === null)
        .map((row) => ({
          groupId: row.group_id,
          trigger: row.trigger,
          queuedAt: row.queued_at,
          occurrences: Number(row.occurrences),
          summary: toRunSummary(row),
        }));
      return {
        running: open.rows.filter((row) => row.started_at !== null).map(toRunSummary),
        queued: sortQueue(queued, now).map(({ summary }) => summary),
        startedToday: today.rows[0]?.total ?? 0,
      };
    },

    startNextRun: (projectId, now, limits) =>
      inTransaction(pool, (client) => startNextRun(client, projectId, now, limits)),

    async requeueRun(runId, retryAt) {
      return changeRunning(pool, runId, { type: 'run_requeued' }, (client) =>
        client.query(
          `update runs set started_at = null, retry_at = $2, diagnosis = null, ${FORGET_SESSION}
           where id = $1`,
          [runId, retryAt],
        ),
      );
    },

    async finishRun(runId, { outcome, diagnosis, pullRequest = null }, now) {
      return changeRunning(pool, runId, GROUP_TRIGGERS[outcome], (client) =>
        endRun(client, runId, { outcome, diagnosis, pullRequest }, now),
      );
    },

    async startAttempt(runId, providerId, now) {
      const { rowCount } = await pool.query(
        `insert into run_attempts (run_id, pass, provider_id, started_at)
         select id, pass, $2, $3 from runs
         where id = $1 and started_at is not null and ended_at is null
         on conflict do nothing`,
        [runId, providerId, now],
      );
      return rowCount === 1;
    },

    async finishAttempt(runId, providerId, outcome, now) {
      const { rowCount } = await pool.query(
        `update run_attempts a set ended_at = $3, outcome = $4, commit_sha = $5, diagnosis = $6,
           resets_at = $7
         from runs r
         where r.id = a.run_id and r.pass = a.pass and a.run_id = $1 and a.provider_id = $2
           and a.ended_at is null`,
        [
          runId,
          providerId,
          now,
          outcome.type,
          outcome.type === 'patch' ? outcome.commit : null,
          outcome.type === 'no_solution' ? cutDiagnosis(outcome.diagnosis) : null,
          outcome.type === 'quota_exhausted' ? outcome.resetsAt : null,
        ],
      );
      return rowCount === 1;
    },

    async listAttempts(runId) {
      const { rows } = await pool.query<AttemptRow>(
        `select a.* from run_attempts a join runs r on r.id = a.run_id and r.pass = a.pass
         where r.id = $1 and a.ended_at is not null order by a.started_at, a.provider_id`,
        [runId],
      );
      return rows.map((row) => ({ providerId: row.provider_id, outcome: toOutcome(row) }));
    },

    async enterStage(runId, fromKey, stage: RunStage) {
      const { rowCount } = await pool.query(
        `update runs set stage = $3, session_key = $4, base_commit = $5, patch_commit = $6,
           pinned_commit = $7, diagnosis = $8
         where id = $1 and session_key is not distinct from $2
           and started_at is not null and ended_at is null`,
        [
          runId,
          fromKey,
          stage.stage,
          stage.key,
          stage.baseCommit,
          stage.patchCommit ?? null,
          stage.pinnedCommit ?? null,
          stage.diagnosis === undefined ? null : cutDiagnosis(stage.diagnosis),
        ],
      );
      return rowCount === 1;
    },

    async saveSessionUrl(runId, url) {
      await pool.query('update runs set session_url = $2 where id = $1', [runId, url]);
    },

    async findWork(key) {
      const { rows } = await pool.query<WorkRow>(
        `select r.*, p.repository, a.provider_id from runs r
         join projects p on p.id = r.project_id
         join lateral (
           select provider_id from run_attempts where run_id = r.id and pass = r.pass
           order by started_at desc, provider_id limit 1
         ) a on true
         where r.session_key = $1 and r.started_at is not null and r.ended_at is null
           and p.repository is not null`,
        [key],
      );
      return rows[0] ? toWork(rows[0]) : null;
    },

    async closePullRequest(repository, number, mergeCommit) {
      return inTransaction(pool, async (client) => {
        const { rows } = await client.query<{ group_id: string }>(
          `select r.group_id from runs r join projects p on p.id = r.project_id
           where r.pull_request = $2 and lower(p.repository) = lower($1)
           order by r.id desc limit 1`,
          [repository, number],
        );
        const locked = rows[0] && (await lockGroupById(client, rows[0].group_id));
        if (!locked) return null;
        // A later episode can have another pull request open.
        const { rows: newest } = await client.query<{ pull_request: number | null }>(
          'select pull_request from runs where group_id = $1 order by id desc limit 1',
          [locked.id],
        );
        if (newest[0]?.pull_request !== number) return null;
        const next = transition(
          locked.group,
          mergeCommit === null ? { type: 'pr_closed' } : { type: 'pr_merged', commit: mergeCommit },
        );
        if (!next.ok) return null;
        await saveGroup(client, locked.id, next.group);
        return locked.projectId;
      });
    },

    async claimAlert(projectId, now) {
      const { rows } = await pool.query<AlertRow>(
        `update runs r set alerted_at = $2 from error_groups g, projects p
         where g.id = r.group_id and p.id = r.project_id and p.repository is not null
           and r.alerted_at is null and r.id = (
             select id from runs
             where project_id = $1 and ended_at is not null and outcome <> 'proposed'
               and alerted_at is null
             order by ended_at, id limit 1 for update skip locked)
         returning r.id, p.repository, g.error_type, r.outcome, r.diagnosis`,
        [projectId, now],
      );
      const [row] = rows;
      if (!row) return null;
      const { id, repository, error_type: errorType, outcome, diagnosis } = row;
      return { runId: id, repository, errorType, outcome, diagnosis };
    },

    async releaseAlert(runId) {
      await pool.query('update runs set alerted_at = null where id = $1', [runId]);
    },
  };
}

/** Queues the automatic run of an occurrence, inside the transaction that records it. */
export async function queueAutomaticRun(
  client: PoolClient,
  projectId: string,
  group: { id: string; state: GroupState; ignored: boolean; episode: number },
  basis: FingerprintBasis,
  event: ErrorEvent,
  now: Date,
): Promise<void> {
  // The unique keys refuse the second run of an episode, so there is no need to read the others.
  const rejection = findRejection({
    trigger: 'automatic',
    group,
    occurrence: { ...event, basis },
    projectRuns: [],
  });
  if (rejection !== null) return;
  await client.query(
    `insert into runs (project_id, group_id, episode, trigger, event, queued_at)
     values ($1, $2, $3, 'automatic', $4, $5) on conflict do nothing`,
    [projectId, group.id, group.episode, event, now],
  );
}

/** Newest first, for the page of a group. */
export async function listGroupRuns(pool: Pool, groupId: string): Promise<RunSummary[]> {
  const { rows } = await pool.query<RunRow>(
    `select r.*, g.error_type from runs r join error_groups g on g.id = r.group_id
     where r.group_id = $1 order by r.queued_at desc, r.id desc`,
    [groupId],
  );
  return rows.map(toRunSummary);
}

async function startNextRun(
  client: PoolClient,
  projectId: string,
  now: Date,
  limits: Limits,
): Promise<StartedRun | null> {
  await client.query('select pg_advisory_xact_lock(hashtextextended($1, 1))', [projectId]);
  await endExpiredRuns(client, projectId, now, limits);

  const enabled = await isAgentEnabled(client);
  const started = await client.query<StartedRow>(
    `select group_id, episode, trigger, started_at, ended_at from runs
     where project_id = $1 and started_at is not null
       and (ended_at is null or started_at >= date_trunc('day', $2::timestamptz, 'UTC'))`,
    [projectId, now],
  );
  const waiting = await client.query<QueuedRow>(
    `select r.id, r.group_id, r.episode, r.trigger, r.event, r.queued_at, r.retry_at,
       g.occurrences, g.state, g.ignored, g.basis
     from runs r join error_groups g on g.id = r.group_id
     where r.project_id = $1 and r.started_at is null`,
    [projectId],
  );
  let queue = waiting.rows.map((row) => ({
    runId: row.id,
    groupId: row.group_id,
    trigger: row.trigger,
    queuedAt: row.queued_at,
    occurrences: Number(row.occurrences),
    retryAt: row.retry_at,
    group: { state: row.state, ignored: row.ignored, episode: row.episode },
    occurrence: { ...row.event, basis: row.basis },
  }));
  while (true) {
    const { start, drop } = pickRun({
      now,
      enabled,
      limits,
      runs: started.rows.map(toRun),
      queue,
    });
    if (drop.length > 0) {
      await client.query(
        'delete from runs where id = any($1::bigint[]) and started_at is null and ended_at is null',
        [drop],
      );
    }
    if (start === null) return null;
    const run = await startRun(client, start, now);
    if (run) return run;
    // Its group was resolved or ignored after the queue was read.
    queue = queue.filter(({ runId }) => runId !== start && !drop.includes(runId));
  }
}

async function startRun(client: PoolClient, id: string, now: Date): Promise<StartedRun | null> {
  const { rows: groups } = await client.query<{ group_id: string }>(
    'select group_id from runs where id = $1',
    [id],
  );
  const locked = groups[0] && (await lockGroupById(client, groups[0].group_id));
  const next = locked && transition(locked.group, { type: 'run_started' });
  if (!next?.ok) return null;
  const { rows } = await client.query<{
    project_id: string;
    group_id: string;
    episode: number;
    trigger: RunTrigger;
    event: ErrorEvent;
    pass: number;
  }>(
    `update runs set started_at = $2, pass = pass + 1, retry_at = null
     where id = $1 and started_at is null
     returning project_id, group_id, episode, trigger, event, pass`,
    [id, now],
  );
  const [row] = rows;
  if (!row) return null;
  await saveGroup(client, row.group_id, next.group);
  return {
    id,
    projectId: row.project_id,
    groupId: row.group_id,
    episode: row.episode,
    trigger: row.trigger,
    event: row.event,
    pass: row.pass,
  };
}

async function endExpiredRuns(client: PoolClient, projectId: string, now: Date, limits: Limits) {
  const { rows } = await client.query<StartedRow & { id: string }>(
    `select * from runs where project_id = $1 and started_at is not null and ended_at is null
     order by id`,
    [projectId],
  );
  for (const row of rows.filter((candidate) => isExpired(toRun(candidate), limits, now))) {
    await changeRunningIn(client, row.id, GROUP_TRIGGERS.expired, () =>
      endRun(client, row.id, { outcome: 'expired', diagnosis: null, pullRequest: null }, now),
    );
  }
}

const endRun = (
  client: PoolClient,
  id: string,
  result: {
    readonly outcome: RunOutcome;
    readonly diagnosis: string | null;
    readonly pullRequest: number | null;
  },
  now: Date,
) =>
  client.query(
    `update runs set ended_at = $2, outcome = $3, diagnosis = $4, pull_request = $5,
       ${FORGET_SESSION}
     where id = $1`,
    [
      id,
      now,
      result.outcome,
      result.diagnosis === null ? null : cutDiagnosis(result.diagnosis),
      result.pullRequest,
    ],
  );

const changeRunning = (
  pool: Pool,
  runId: string,
  trigger: GroupTrigger,
  change: (client: PoolClient) => Promise<unknown>,
) => inTransaction(pool, (client) => changeRunningIn(client, runId, trigger, () => change(client)));

/** Changes a run and its group together. Refuses a run that is not running. */
async function changeRunningIn(
  client: PoolClient,
  runId: string,
  trigger: GroupTrigger,
  change: () => Promise<unknown>,
): Promise<boolean> {
  const running = `select group_id from runs
     where id = $1 and started_at is not null and ended_at is null`;
  const { rows } = await client.query<{ group_id: string }>(running, [runId]);
  const locked = rows[0] && (await lockGroupById(client, rows[0].group_id));
  if (!locked) return false;
  // Another call may have ended it before the lock.
  const { rowCount } = await client.query(running, [runId]);
  const next = transition(locked.group, trigger);
  if (rowCount !== 1 || !next.ok) return false;
  await change();
  await saveGroup(client, locked.id, next.group);
  return true;
}

async function isAgentEnabled(client: Pool | PoolClient): Promise<boolean> {
  const { rows } = await client.query<{ enabled: boolean }>('select enabled from agent_switch');
  return rows[0]?.enabled ?? false;
}

const cutDiagnosis = (text: string) => text.slice(0, MAX_DIAGNOSIS);

interface StartedRow {
  group_id: string;
  episode: number;
  trigger: RunTrigger;
  started_at: Date;
  ended_at: Date | null;
}

const toRun = (row: StartedRow): Run => ({
  groupId: row.group_id,
  episode: row.episode,
  trigger: row.trigger,
  startedAt: row.started_at,
  endedAt: row.ended_at,
});

interface QueuedRow {
  id: string;
  group_id: string;
  episode: number;
  trigger: RunTrigger;
  event: ErrorEvent;
  queued_at: Date;
  retry_at: Date | null;
  occurrences: string;
  state: GroupState;
  ignored: boolean;
  basis: FingerprintBasis;
}

interface RunRow {
  id: string;
  group_id: string;
  error_type: string;
  trigger: RunTrigger;
  queued_at: Date;
  retry_at: Date | null;
  started_at: Date | null;
  ended_at: Date | null;
  outcome: RunOutcome | null;
  diagnosis: string | null;
  pull_request: number | null;
  session_url: string | null;
}

const toRunSummary = (row: RunRow): RunSummary => ({
  id: row.id,
  groupId: row.group_id,
  errorType: row.error_type,
  trigger: row.trigger,
  queuedAt: row.queued_at.toISOString(),
  retryAt: row.retry_at?.toISOString() ?? null,
  startedAt: row.started_at?.toISOString() ?? null,
  endedAt: row.ended_at?.toISOString() ?? null,
  outcome: row.outcome,
  diagnosis: row.diagnosis,
  pullRequest: row.pull_request,
  sessionUrl: row.session_url,
});

interface WorkRow {
  id: string;
  project_id: string;
  repository: string;
  event: ErrorEvent;
  pass: number;
  provider_id: string;
  stage: RunStage['stage'];
  base_commit: string;
  patch_commit: string | null;
  pinned_commit: string | null;
  diagnosis: string | null;
}

const toWork = (row: WorkRow): RunWork => ({
  runId: row.id,
  projectId: row.project_id,
  repository: row.repository,
  event: row.event,
  pass: row.pass,
  providerId: row.provider_id,
  stage: row.stage,
  baseCommit: row.base_commit,
  patchCommit: row.patch_commit,
  pinnedCommit: row.pinned_commit,
  diagnosis: row.diagnosis,
});

type AlertRow = Omit<Alert, 'runId' | 'errorType'> & { id: string; error_type: string };

interface AttemptRow {
  provider_id: string;
  outcome: Attempt['outcome']['type'];
  commit_sha: string | null;
  diagnosis: string | null;
  resets_at: Date | null;
}

function toOutcome(row: AttemptRow): Attempt['outcome'] {
  switch (row.outcome) {
    case 'patch':
      return { type: 'patch', commit: row.commit_sha ?? '' };
    case 'no_solution':
      return { type: 'no_solution', diagnosis: row.diagnosis ?? '' };
    case 'quota_exhausted':
      return { type: 'quota_exhausted', resetsAt: row.resets_at };
    case 'unavailable':
      return { type: 'unavailable' };
  }
}
