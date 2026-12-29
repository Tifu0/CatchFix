import { readdir, readFile } from 'node:fs/promises';
import pg from 'pg';
import { verifyServer } from './connection.ts';

const DIRECTORY = new URL('./migrations/', import.meta.url);
const LOCK_ID = 720_188_001;

/** Needs a direct connection: a transaction pooler does not keep the session lock. */
export async function migrate(connectionString: string): Promise<string[]> {
  const client = new pg.Client({ connectionString: verifyServer(connectionString) });
  await client.connect();
  try {
    await client.query('select pg_advisory_lock($1)', [LOCK_ID]);
    await client.query(
      'create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())',
    );
    const { rows } = await client.query<{ name: string }>('select name from schema_migrations');
    const applied = new Set(rows.map((row) => row.name));
    const files = (await readdir(DIRECTORY)).filter((name) => name.endsWith('.sql')).toSorted();
    const pending = files.filter((name) => !applied.has(name));
    for (const name of pending) {
      const sql = await readFile(new URL(name, DIRECTORY), 'utf8');
      await client.query('begin');
      await client.query(sql);
      await client.query('insert into schema_migrations (name) values ($1)', [name]);
      await client.query('commit');
    }
    return pending;
  } finally {
    // Closing the connection rolls back an open transaction and releases the lock.
    await client.end();
  }
}
