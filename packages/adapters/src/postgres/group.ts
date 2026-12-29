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
