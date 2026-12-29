import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { gunzip, gzip } from 'node:zlib';
import type { SourceMapFile } from '@catchfix/contracts';
import type { SourceMapStore } from '@catchfix/domain';
import type { Pool } from 'pg';
import { inTransaction } from './transaction.ts';

const KEPT_BUILDS = 20;

const compress = promisify(gzip);
const decompress = promisify(gunzip);

export function createSourceMapStore(pool: Pool): SourceMapStore {
  return {
    async findProject(keyHash) {
      const { rows } = await pool.query<{ id: string }>(
        'select id from projects where key_hash = $1',
        [keyHash],
      );
      return rows[0]?.id ?? null;
    },

    async saveSourceMaps(projectId, { commit, files }, now) {
      const entries = await Promise.all(files.map(toEntry));
      const names = entries.map((entry) => entry.file);
      const hashes = entries.map((entry) => entry.hash);
      const contents = entries.map((entry) => entry.content);
      await inTransaction(pool, async (client) => {
        // Otherwise one upload could delete a content that another is about to refer to.
        await client.query('select pg_advisory_xact_lock(hashtextextended($1, 1))', [projectId]);
        await client.query(
          `insert into builds (project_id, commit_sha, uploaded_at) values ($1, $2, $3)
           on conflict (project_id, commit_sha) do update set uploaded_at = excluded.uploaded_at`,
          [projectId, commit, now],
        );
        await client.query(
          `insert into source_map_contents (project_id, hash, content)
           select $1, * from unnest($2::text[], $3::bytea[]) on conflict do nothing`,
          [projectId, hashes, contents],
        );
        // `distinct on` because one statement cannot update the same row twice.
        await client.query(
          `insert into source_maps (project_id, commit_sha, file, content_hash)
           select distinct on (file) $1, $2, file, hash
           from unnest($3::text[], $4::text[]) as entry (file, hash)
           on conflict (project_id, commit_sha, file) do update
             set content_hash = excluded.content_hash`,
          [projectId, commit, names, hashes],
        );
        await client.query(
          `delete from builds where project_id = $1 and commit_sha in (
             select commit_sha from builds where project_id = $1
             order by uploaded_at desc, commit_sha offset $2)`,
          [projectId, KEPT_BUILDS],
        );
        await client.query(
          `delete from source_map_contents c where project_id = $1 and not exists (
             select from source_maps m where m.project_id = $1 and m.content_hash = c.hash)`,
          [projectId],
        );
      });
    },

    async findSourceMaps(projectId, { commit, files, anyBuild }) {
      const { rows } = await pool.query<{ commit_sha: string; file: string; content: Buffer }>(
        `with build as (
           select commit_sha from source_maps join builds using (project_id, commit_sha)
           where project_id = $1 and file = any ($2) and ($4 or commit_sha = $3)
           group by commit_sha, uploaded_at
           order by count(*) desc, commit_sha = $3 desc, uploaded_at desc limit 1)
         select commit_sha, file, content
         from build join source_maps m using (commit_sha)
         join source_map_contents c on c.project_id = $1 and c.hash = m.content_hash
         where m.project_id = $1 and m.file = any ($2)`,
        [projectId, files, commit, anyBuild],
      );
      const [first] = rows;
      if (!first) return null;
      const maps = await Promise.all(
        rows.map(async ({ file, content }): Promise<[string, SourceMapFile]> => {
          return [file, JSON.parse((await decompress(content)).toString('utf8'))];
        }),
      );
      return { commit: first.commit_sha, maps: new Map(maps) };
    },
  };
}

async function toEntry(map: SourceMapFile) {
  const json = JSON.stringify(map);
  const hash = createHash('sha256').update(json).digest('hex');
  return { file: map.file, hash, content: await compress(json) };
}
