import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { migrate } from '../src/postgres/migrate.ts';

const ADMIN_URL =
  process.env['TEST_DATABASE_URL'] ?? 'postgres://catchfix:catchfix@localhost:5432/postgres';

/** Creates an empty database for one test file and drops it at the end. */
export async function createTestDatabase() {
  const name = `catchfix_test_${randomBytes(6).toString('hex')}`;
  await runAsAdmin(`create database ${name}`);
  const url = new URL(ADMIN_URL);
  url.pathname = `/${name}`;
  await migrate(url.href);
  const pool = new pg.Pool({ connectionString: url.href, max: 10 });
  return {
    pool,
    url: url.href,
    async drop() {
      await pool.end();
      // Not `with (force)`: it kills connections that are still closing, and the driver raises.
      await runAsAdmin(`drop database ${name}`);
    },
  };
}

async function runAsAdmin(sql: string) {
  const client = new pg.Client({ connectionString: ADMIN_URL });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}
