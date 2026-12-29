import type { Component, ErrorEvent } from '@catchfix/contracts';
import type {
  FingerprintBasis,
  GroupState,
  GroupSummary,
  GroupView,
  PanelStore,
} from '@catchfix/domain';
import type { Pool } from 'pg';
import { findGroup, lockGroup } from './group.ts';
import { inTransaction } from './transaction.ts';

const PAGE_SIZE = 50;

const VIEWS: Readonly<Record<GroupView, string>> = {
  active: `not ignored and state <> 'resolved'`,
  resolved: `not ignored and state = 'resolved'`,
  ignored: 'ignored',
};

interface SummaryRow {
  id: string;
  project_id: string;
  project_name: string;
  fingerprint: string;
  component: Component;
  error_type: string;
  message: string;
  basis: FingerprintBasis;
  state: GroupState;
  ignored: boolean;
  episode: number;
  occurrences: string;
  first_seen_at: Date;
  last_seen_at: Date;
  fix_commit: string | null;
}

export function createPanelStore(pool: Pool): PanelStore {
  return {
    async listProjects() {
      const { rows } = await pool.query<{
        id: string;
        name: string;
        repository: string | null;
        active: number;
        last_seen_at: Date | null;
      }>(
        `select p.id, p.name, p.repository, count(g.id) filter (where ${VIEWS.active})::int as active,
           max(g.last_seen_at) as last_seen_at
         from projects p left join error_groups g on g.project_id = p.id
         group by p.id order by p.name, p.id`,
      );
      return rows.map((row) => ({
        id: row.id,
        name: row.name,
        repository: row.repository,
        activeGroups: row.active,
        lastSeenAt: row.last_seen_at?.toISOString() ?? null,
      }));
    },

    async createProject({ id, name, keyHash }) {
      const { rowCount } = await pool.query(
        `insert into projects (id, name, key_hash) values ($1, $2, $3)
         on conflict (id) do nothing`,
        [id, name, keyHash],
      );
      return rowCount === 1;
    },

    async replaceKey(projectId, keyHash) {
      const { rowCount } = await pool.query('update projects set key_hash = $2 where id = $1', [
        projectId,
        keyHash,
      ]);
      return rowCount === 1;
    },

    async findRepository(projectId) {
      const { rows } = await pool.query<{ repository: string | null }>(
        'select repository from projects where id = $1',
        [projectId],
      );
      return rows[0]?.repository ?? null;
    },

    async setRepository(projectId, repository) {
      const { rowCount } = await pool.query('update projects set repository = $2 where id = $1', [
        projectId,
        repository,
      ]);
      return rowCount === 1;
    },

    async listGroups(projectId, { view, page }) {
      const condition = `project_id = $1 and ${VIEWS[view]}`;
      const [groups, total] = await Promise.all([
        pool.query<SummaryRow>(
          `select * from error_groups where ${condition}
           order by last_seen_at desc, id desc limit $2 offset $3`,
          [projectId, PAGE_SIZE, (page - 1) * PAGE_SIZE],
        ),
        pool.query<{ total: number }>(
          `select count(*)::int as total from error_groups where ${condition}`,
          [projectId],
        ),
      ]);
      return { groups: groups.rows.map(toSummary), total: total.rows[0]?.total ?? 0 };
    },

    async findGroup(id) {
      if (!isGroupId(id)) return null;
      const [group, commits, events] = await Promise.all([
        pool.query<SummaryRow>(
          `select g.*, p.name as project_name
           from error_groups g join projects p on p.id = g.project_id where g.id = $1`,
          [id],
        ),
        pool.query<{ commit_sha: string }>(
          'select commit_sha from group_commits where group_id = $1 order by commit_sha collate "C"',
          [id],
        ),
        pool.query<{ content: ErrorEvent }>(
          `select content from events where group_id = $1 and content is not null
           order by received_at desc, event_id`,
          [id],
        ),
      ]);
      const [row] = group.rows;
      if (!row) return null;
      return {
        ...toSummary(row),
        projectId: row.project_id,
        projectName: row.project_name,
        commits: commits.rows.map(({ commit_sha }) => commit_sha),
        fixCommit: row.fix_commit,
        events: events.rows.map(({ content }) => content),
      };
    },

    async changeGroup(id, rule) {
      if (!isGroupId(id)) return false;
      return inTransaction(pool, async (client) => {
        const { rows } = await client.query<{ project_id: string; fingerprint: string }>(
          'select project_id, fingerprint from error_groups where id = $1',
          [id],
        );
        const [key] = rows;
        if (!key) return false;
        await lockGroup(client, key.project_id, key.fingerprint);
        const current = await findGroup(client, key.project_id, key.fingerprint);
        const group = current && rule(current);
        if (!group) return false;
        await client.query(
          `update error_groups set state = $2, ignored = $3, episode = $4, fix_commit = $5
           where id = $1`,
          [id, group.state, group.ignored, group.episode, group.fixCommit],
        );
        return true;
      });
    },
  };
}

/** It comes from the address of a page. PostgreSQL would fail with a number over 64 bits. */
const isGroupId = (id: string) => /^[1-9][0-9]{0,17}$/.test(id);

const toSummary = (row: SummaryRow): GroupSummary => ({
  id: row.id,
  component: row.component,
  errorType: row.error_type,
  message: row.message,
  basis: row.basis,
  state: row.state,
  ignored: row.ignored,
  episode: row.episode,
  occurrences: Number(row.occurrences),
  firstSeenAt: row.first_seen_at.toISOString(),
  lastSeenAt: row.last_seen_at.toISOString(),
});
