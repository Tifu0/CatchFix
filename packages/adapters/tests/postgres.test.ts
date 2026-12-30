import type { ErrorEvent } from '@catchfix/contracts';
import { type ErrorGroup, hashApiKey, openGroup, recordOccurrence } from '@catchfix/domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createPostgresStore, type PostgresStore } from '../src/postgres/index.ts';
import { migrate } from '../src/postgres/migrate.ts';
import { createTestDatabase } from './database.ts';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let store: PostgresStore;

beforeAll(async () => {
  database = await createTestDatabase();
  store = createPostgresStore(database.pool);
});
afterAll(() => database?.drop());
beforeEach(async () => {
  await database.pool.query('truncate projects cascade');
  await store.createProject({ id: 'shop', name: 'Shop', keyHash: hashApiKey('shop-key') });
  await store.createProject({ id: 'blog', name: 'Blog', keyHash: hashApiKey('blog-key') });
});

const NOW = new Date('2026-01-02T03:04:05Z');
const later = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const event = (n: number, change: Partial<ErrorEvent> = {}): ErrorEvent => ({
  schemaVersion: 2,
  page: null,
  eventId: uuid(n),
  component: 'backend',
  errorType: 'ValueError',
  message: 'invalid <text>',
  frames: [{ file: 'app/a.py', function: 'f', line: 1, column: null, inApp: true }],
  environment: 'production',
  commit: 'a'.repeat(40),
  occurredAt: '2026-01-02T03:04:05.000Z',
  repeatCount: 1,
  authenticated: false,
  ...change,
});
const unknown = { containsFix: 'unknown', alreadyRecorded: false } as const;
const record = (e: ErrorEvent, { projectId = 'shop', fingerprint = 'v1:x', at = NOW } = {}) =>
  store.record(
    { projectId, fingerprint: { value: fingerprint, basis: 'app' }, event: e, receivedAt: at },
    (group, alreadyRecorded) => {
      const occurrence = { ...e, containsFix: 'unknown', alreadyRecorded } as const;
      return group ? recordOccurrence(group, occurrence) : openGroup(occurrence);
    },
  );
const count = async (sql: string) => Number((await database.pool.query(sql)).rows[0].count);

describe('recording', () => {
  it('returns the group exactly as the domain computed it', async () => {
    const first = await record(event(1, { repeatCount: 3 }));
    expect(first).toEqual(openGroup({ ...event(1, { repeatCount: 3 }), ...unknown }));
    const second = await record(event(2, { commit: 'b'.repeat(40) }));
    expect(second).toMatchObject({
      occurrences: 4,
      commits: ['a'.repeat(40), 'b'.repeat(40)],
      state: 'open',
      episode: 1,
    });
  });

  it('persists every field of the group', async () => {
    const group: ErrorGroup = {
      state: 'resolved',
      ignored: true,
      episode: 7,
      occurrences: 3_000_000_000,
      firstSeenAt: '2026-01-01T00:00:00.000Z',
      lastSeenAt: '2026-01-02T00:00:00.123Z',
      commits: ['a'.repeat(40)],
      fixCommit: 'f'.repeat(40),
    };
    const input = {
      projectId: 'shop',
      fingerprint: { value: 'v1:x', basis: 'app' },
      receivedAt: NOW,
    } as const;
    await store.record({ ...input, event: event(1) }, () => group);
    let stored: ErrorGroup | null = null;
    await store.record({ ...input, event: event(2) }, (current) => {
      stored = current;
      return group;
    });
    expect(stored).toEqual(group);
    expect(await store.findFixCommit('shop', 'v1:x')).toBe('f'.repeat(40));
  });

  it('reports a repeated event ID and changes nothing', async () => {
    await record(event(1));
    expect(await record(event(1, { repeatCount: 50 }))).toMatchObject({ occurrences: 1 });
    expect(await count('select count(*) from events')).toBe(1);
  });

  it('does not count a repeated event ID that arrives with another fingerprint', async () => {
    await record(event(1));
    expect(await record(event(1), { fingerprint: 'v1:y' })).toBeNull();
    expect(await count('select count(*) from error_groups')).toBe(1);
  });

  it('keeps projects apart, even with the same event ID and fingerprint', async () => {
    await record(event(1));
    expect(await record(event(1), { projectId: 'blog' })).toMatchObject({ occurrences: 1 });
    expect(await count('select count(*) from error_groups')).toBe(2);
  });

  it('loses no count when first occurrences arrive at once', async () => {
    await Promise.all([...Array(20)].map((_, i) => record(event(i + 1))));
    expect(await record(event(21))).toMatchObject({ occurrences: 21 });
    expect(await count('select count(*) from error_groups')).toBe(1);
  });

  it('counts simultaneous copies of one event once', async () => {
    await Promise.all([...Array(10)].map(() => record(event(1))));
    expect(await record(event(2))).toMatchObject({ occurrences: 2 });
  });

  it('saves nothing if the rule throws', async () => {
    const failing = store.record(
      {
        projectId: 'shop',
        fingerprint: { value: 'v1:x', basis: 'app' },
        event: event(1),
        receivedAt: NOW,
      },
      () => {
        throw new Error('rule failed');
      },
    );
    await expect(failing).rejects.toThrow('rule failed');
    expect(await count('select count(*) from events')).toBe(0);
    expect(await record(event(1))).toMatchObject({ occurrences: 1 });
  });
});

describe('retention', () => {
  it('keeps the content of the newest 20 events of each group', async () => {
    await record(event(100), { fingerprint: 'v1:other' });
    for (let n = 1; n <= 23; n += 1) await record(event(n), { at: later(n) });
    const { rows } = await database.pool.query(
      'select event_id from events where content is null order by received_at',
    );
    expect(rows.map((row) => row.event_id)).toEqual([uuid(1), uuid(2), uuid(3)]);
    // The IDs stay, so an old retry is still recognised.
    expect(await record(event(1), { at: later(30) })).toMatchObject({ occurrences: 23 });
  });

  it('deletes events older than 30 days and keeps their group', async () => {
    await record(event(1));
    await record(event(2), { at: later(60) });
    await store.deleteExpiredEvents(later(30 * 24 * 60 + 1));
    expect(await count('select count(*) from events')).toBe(1);
    expect(await record(event(3), { at: later(70) })).toMatchObject({ occurrences: 3 });
  });
});

describe('project keys and rate limit', () => {
  const admit = (key: string, at = NOW, limit = 3) => store.admit(hashApiKey(key), at, limit);

  it('finds the project of a key', async () => {
    expect(await admit('shop-key')).toEqual({ status: 'admitted', projectId: 'shop' });
    expect(await admit('blog-key')).toEqual({ status: 'admitted', projectId: 'blog' });
    expect(await admit('other')).toEqual({ status: 'unknown_key' });
  });

  it('rejects above the limit until the next minute, for that project only', async () => {
    for (let i = 0; i < 3; i += 1)
      expect(await admit('shop-key')).toMatchObject({ status: 'admitted' });
    const end = new Date('2026-01-02T03:04:59.999Z');
    expect(await admit('shop-key', end)).toEqual({ status: 'rate_limited' });
    expect(await admit('blog-key', end)).toMatchObject({ status: 'admitted' });
    const next = new Date('2026-01-02T03:05:00Z');
    expect(await admit('shop-key', next)).toMatchObject({ status: 'admitted' });
  });

  it('admits exactly the limit under concurrency', async () => {
    const results = await Promise.all([...Array(20)].map(() => admit('shop-key', NOW, 7)));
    expect(results.filter((result) => result.status === 'admitted')).toHaveLength(7);
  });

  it('invalidates the old key when it is replaced', async () => {
    await store.replaceKey('shop', hashApiKey('new-key'));
    expect(await admit('shop-key')).toEqual({ status: 'unknown_key' });
    expect(await admit('new-key')).toMatchObject({ projectId: 'shop' });
  });
});

describe('migrations', () => {
  it('can run again, and at the same time, without changing anything', async () => {
    await record(event(1));
    await Promise.all([migrate(database.url), migrate(database.url)]);
    expect(await count('select count(*) from events')).toBe(1);
  });
});
