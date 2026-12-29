import type { ErrorGroup, GroupState } from '@catchfix/domain';
import type { PoolClient } from 'pg';

/** Works too when the group does not exist yet, unlike locking its row. */
export async function lockGroup(client: PoolClient, projectId: string, fingerprint: string) {
  await client.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [
    JSON.stringify([projectId, fingerprint]),
  ]);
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

/** An ID can come from the address of a page. PostgreSQL would fail with a number over 64 bits. */
export const isRowId = (id: string) => /^[1-9][0-9]{0,17}$/.test(id);

export async function lockGroupById(
  client: PoolClient,
  id: string,
): Promise<{ id: string; projectId: string; group: ErrorGroup } | null> {
  const { rows } = await client.query<{ project_id: string; fingerprint: string }>(
    'select project_id, fingerprint from error_groups where id = $1',
    [id],
  );
  const [key] = rows;
  if (!key) return null;
  await lockGroup(client, key.project_id, key.fingerprint);
  const group = await findGroup(client, key.project_id, key.fingerprint);
  return group && { id, projectId: key.project_id, group };
}

/** Saves the state. Only an open group that is not ignored keeps a run in the queue (spec 015). */
export async function saveGroup(client: PoolClient, id: string, group: ErrorGroup) {
  await client.query(
    `update error_groups set state = $2, ignored = $3, episode = $4, fix_commit = $5
     where id = $1`,
    [id, group.state, group.ignored, group.episode, group.fixCommit],
  );
  if (group.state !== 'open' || group.ignored) {
    await client.query('delete from runs where group_id = $1 and started_at is null', [id]);
  }
}

export async function findGroup(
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
