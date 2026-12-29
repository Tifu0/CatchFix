import type {
  Admission,
  ErrorGroup,
  EventRecord,
  EventStore,
  GroupRule,
  GroupState,
} from '@catchfix/domain';
import type { Pool, PoolClient } from 'pg';

const KEPT_EVENTS = 20;
const KEPT_DAYS = 30;

export interface PostgresStore extends EventStore {
  createProject(project: { id: string; name: string; keyHash: string }): Promise<void>;
  replaceKey(projectId: string, keyHash: string): Promise<void>;
  deleteExpiredEvents(now: Date): Promise<void>;
}

export function createPostgresStore(pool: Pool): PostgresStore {
  return {
    async createProject({ id, name, keyHash }) {
      await pool.query('insert into projects (id, name, key_hash) values ($1, $2, $3)', [
        id,
        name,
        keyHash,
      ]);
    },

    async replaceKey(projectId, keyHash) {
      await pool.query('update projects set key_hash = $2 where id = $1', [projectId, keyHash]);
    },

    async deleteExpiredEvents(now) {
      await pool.query(
        `delete from events where received_at < $1::timestamptz - make_interval(days => $2)`,
        [now, KEPT_DAYS],
      );
    },

    admit: (keyHash, now, eventsPerMinute) => admit(pool, keyHash, now, eventsPerMinute),

    async findFixCommit(projectId, fingerprint) {
      const { rows } = await pool.query<{ fix_commit: string | null }>(
        'select fix_commit from error_groups where project_id = $1 and fingerprint = $2',
        [projectId, fingerprint],
      );
      return rows[0]?.fix_commit ?? null;
    },

    record: (record, rule) => inTransaction(pool, (client) => recordEvent(client, record, rule)),
  };
}

async function admit(
  pool: Pool,
  keyHash: string,
  now: Date,
  eventsPerMinute: number,
): Promise<Admission> {
  // `greatest` keeps the window when a server with a slow clock reports an earlier minute.
  const { rows } = await pool.query<{ project_id: string; events: number }>(
    `insert into ingest_windows as current (project_id, started_at, events)
     select id, date_trunc('minute', $2::timestamptz, 'UTC'), 1 from projects where key_hash = $1
     on conflict (project_id) do update set
       started_at = greatest(current.started_at, excluded.started_at),
       events = case when excluded.started_at > current.started_at then 1
                     else least(current.events, 1000000) + 1 end
     returning project_id, events`,
    [keyHash, now],
  );
  const [row] = rows;
  if (!row) return { status: 'unknown_key' };
  if (row.events > eventsPerMinute) return { status: 'rate_limited' };
  return { status: 'admitted', projectId: row.project_id };
}

async function recordEvent(
  client: PoolClient,
  { projectId, fingerprint, event, receivedAt }: EventRecord,
  rule: GroupRule,
): Promise<ErrorGroup | null> {
  await client.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [
    JSON.stringify([projectId, fingerprint.value]),
  ]);
  const known = await client.query('select from events where project_id = $1 and event_id = $2', [
    projectId,
    event.eventId,
  ]);
  const alreadyRecorded = known.rows.length > 0;
  const current = await findGroup(client, projectId, fingerprint.value);
  if (alreadyRecorded) return current && rule(current, true);

  const group = rule(current, false);
  const { rows } = await client.query<{ id: string }>(
    `insert into error_groups (project_id, fingerprint, basis, component, error_type, message,
       state, ignored, episode, occurrences, first_seen_at, last_seen_at, fix_commit)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
     on conflict (project_id, fingerprint) do update set
       state = excluded.state, ignored = excluded.ignored, episode = excluded.episode,
       occurrences = excluded.occurrences, first_seen_at = excluded.first_seen_at,
       last_seen_at = excluded.last_seen_at, fix_commit = excluded.fix_commit
     returning id`,
    [
      projectId,
      fingerprint.value,
      fingerprint.basis,
      event.component,
      event.errorType,
      event.message,
      group.state,
      group.ignored,
      group.episode,
      group.occurrences,
      group.firstSeenAt,
      group.lastSeenAt,
      group.fixCommit,
    ],
  );
  const groupId = rows[0]?.id;
  await client.query(
    'insert into group_commits (group_id, commit_sha) values ($1, $2) on conflict do nothing',
    [groupId, event.commit],
  );
  await client.query(
    `insert into events (project_id, event_id, group_id, received_at, content)
     values ($1, $2, $3, $4, $5) on conflict do nothing`,
    [projectId, event.eventId, groupId, receivedAt, event],
  );
  await client.query(
    `update events set content = null
     where content is not null and (project_id, event_id) in (
       select project_id, event_id from events where group_id = $1 and content is not null
       order by received_at desc, event_id offset $2)`,
    [groupId, KEPT_EVENTS],
  );
  return group;
}

interface GroupRow {
  state: GroupState;
  ignored: boolean;
  episode: number;
  occurrences: string;
  first_seen_at: Date;
  last_seen_at: Date;
  fix_commit: string | null;
  commits: string[];
}

async function findGroup(
  client: PoolClient,
  projectId: string,
  fingerprint: string,
): Promise<ErrorGroup | null> {
  const { rows } = await client.query<GroupRow>(
    `select g.*, array(select commit_sha from group_commits where group_id = g.id
                       order by commit_sha collate "C") as commits
     from error_groups g where project_id = $1 and fingerprint = $2`,
    [projectId, fingerprint],
  );
  const [row] = rows;
  return row
    ? {
        state: row.state,
        ignored: row.ignored,
        episode: row.episode,
        occurrences: Number(row.occurrences),
        firstSeenAt: row.first_seen_at.toISOString(),
        lastSeenAt: row.last_seen_at.toISOString(),
        commits: row.commits,
        fixCommit: row.fix_commit,
      }
    : null;
}

async function inTransaction<T>(pool: Pool, work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('begin');
    const result = await work(client);
    await client.query('commit');
    client.release();
    return result;
  } catch (error) {
    // Discards the connection, which rolls back even if the connection itself is what failed.
    client.release(true);
    throw error;
  }
}
