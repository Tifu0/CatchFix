import type { ErrorEvent } from '@catchfix/contracts';
import { hashApiKey, openGroup, recordOccurrence, setIgnored, transition } from '@catchfix/domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createPostgresStore, type PostgresStore } from '../src/postgres/index.ts';
import { createTestDatabase } from './database.ts';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let store: PostgresStore;
let sequence = 0;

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

const at = (minute: number) => new Date(Date.UTC(2026, 0, 2, 3, minute));
const record = (
  fingerprint: string,
  minute: number,
  projectId = 'shop',
  errorType = 'KeyError',
) => {
  sequence += 1;
  const event: ErrorEvent = {
    schemaVersion: 2,
    page: null,
    eventId: `00000000-0000-4000-8000-${String(sequence).padStart(12, '0')}`,
    component: 'backend',
    errorType,
    message: 'invalid <text>',
    frames: [{ file: 'app/a.py', function: 'f', line: 1, column: null, inApp: true }],
    environment: 'production',
    commit: 'a'.repeat(40),
    occurredAt: at(minute).toISOString(),
    repeatCount: 1,
    authenticated: false,
  };
  return store.record(
    { projectId, fingerprint: { value: fingerprint, basis: 'app' }, event, receivedAt: at(minute) },
    (group, alreadyRecorded) => {
      const occurrence = { ...event, containsFix: 'unknown', alreadyRecorded } as const;
      return group ? recordOccurrence(group, occurrence) : openGroup(occurrence);
    },
  );
};
const list = (options: Partial<Parameters<PostgresStore['listGroups']>[1]> = {}) =>
  store.listGroups('shop', { view: 'active', page: 1, ...options });
const idOf = async (index = 0) => (await list()).groups[index]?.id ?? '';

describe('projects', () => {
  it('lists them by name with their active groups', async () => {
    await record('v1:a', 1);
    await record('v1:b', 5);
    await store.changeGroup(await idOf(), (group) => setIgnored(group, true));
    expect(await store.listProjects()).toEqual([
      { id: 'blog', name: 'Blog', repository: null, activeGroups: 0, lastSeenAt: null },
      {
        id: 'shop',
        name: 'Shop',
        repository: null,
        activeGroups: 1,
        lastSeenAt: at(5).toISOString(),
      },
    ]);
  });

  it('keeps the repository of a project', async () => {
    expect(await store.findRepository('shop')).toBeNull();
    expect(await store.setRepository('shop', 'acme/shop')).toBe(true);
    expect(await store.findRepository('shop')).toBe('acme/shop');
    expect((await store.listProjects()).map((project) => project.repository)).toEqual([
      null,
      'acme/shop',
    ]);
    expect(await store.setRepository('shop', null)).toBe(true);
    expect(await store.findRepository('shop')).toBeNull();
    expect(await store.setRepository('other', 'acme/other')).toBe(false);
  });

  it('refuses an identifier in use', async () => {
    const project = { id: 'news', name: 'News', keyHash: 'x' };
    expect(await store.createProject(project)).toBe(true);
    expect(await store.createProject({ ...project, keyHash: 'y' })).toBe(false);
  });
});

describe('groups', () => {
  it('lists those of the project, the newest first', async () => {
    await record('v1:a', 1);
    await record('v1:b', 9, 'shop', 'ValueError');
    await record('v1:c', 5, 'blog');
    const { groups, total } = await list();
    expect(total).toBe(2);
    expect(groups.map((group) => group.errorType)).toEqual(['ValueError', 'KeyError']);
    expect(groups[0]).toMatchObject({
      message: 'invalid <text>',
      component: 'backend',
      basis: 'app',
      state: 'open',
      ignored: false,
      occurrences: 1,
      lastSeenAt: at(9).toISOString(),
    });
  });

  it('separates active, resolved and ignored ones', async () => {
    for (const name of ['v1:a', 'v1:b', 'v1:c']) await record(name, 1);
    const ids = (await list()).groups.map((group) => group.id);
    await store.changeGroup(ids[0] ?? '', (group) => setIgnored(group, true));
    await store.changeGroup(ids[1] ?? '', (group) => {
      const result = transition(group, { type: 'resolved_manually', commit: 'b'.repeat(40) });
      return result.ok ? result.group : null;
    });
    const idsOf = async (view: 'active' | 'resolved' | 'ignored') =>
      (await list({ view })).groups.map((group) => group.id);
    expect(await idsOf('ignored')).toEqual([ids[0]]);
    expect(await idsOf('resolved')).toEqual([ids[1]]);
    expect(await idsOf('active')).toEqual([ids[2]]);
  });

  it('gives pages of 50', async () => {
    await Promise.all([...Array(51)].map((_, n) => record(`v1:${n}`, n % 60)));
    expect((await list()).groups).toHaveLength(50);
    expect((await list({ page: 2 })).groups).toHaveLength(1);
    expect((await list({ page: 2 })).total).toBe(51);
  });

  it('gives one with its newest events', async () => {
    await record('v1:a', 1);
    await record('v1:a', 2);
    const group = await store.findGroup(await idOf());
    expect(group).toMatchObject({
      projectId: 'shop',
      projectName: 'Shop',
      state: 'open',
      occurrences: 2,
      commits: ['a'.repeat(40)],
      fixCommit: null,
    });
    expect(group?.events.map((event) => event.occurredAt)).toEqual([
      at(2).toISOString(),
      at(1).toISOString(),
    ]);
  });

  it.each(['0', '999999', 'abc', '1; drop table projects', '9'.repeat(30)])(
    'finds nothing for the identifier %s',
    async (id) => {
      expect(await store.findGroup(id)).toBeNull();
      expect(await store.changeGroup(id, (group) => group)).toBe(false);
    },
  );
});

describe('changing a group', () => {
  it('changes nothing when the rule refuses', async () => {
    await record('v1:a', 1);
    expect(await store.changeGroup(await idOf(), () => null)).toBe(false);
    expect((await list()).groups[0]?.state).toBe('open');
  });

  it('does not lose events that arrive at the same time', async () => {
    await record('v1:a', 1);
    const id = await idOf();
    await Promise.all([
      ...[...Array(10)].map(() => record('v1:a', 2)),
      store.changeGroup(id, (group) => setIgnored(group, true)),
    ]);
    expect(await store.findGroup(id)).toMatchObject({ occurrences: 11, ignored: true });
  });
});
