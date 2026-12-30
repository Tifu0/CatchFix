import type { ErrorEvent } from '@catchfix/contracts';
import {
  DEFAULT_LIMITS,
  hashApiKey,
  openGroup,
  type RunResult,
  recordOccurrence,
  setIgnored,
  transition,
} from '@catchfix/domain';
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
  await store.setAgentEnabled(true);
});

const NOW = new Date('2026-01-02T12:00:00Z');
const later = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);
const FIX = 'f'.repeat(40);

/** Records one occurrence and gives the ID of its group. */
async function record(
  fingerprint: string,
  change: Partial<ErrorEvent> = {},
  { projectId = 'shop', at = NOW, containsFix = 'unknown' as 'yes' | 'unknown' } = {},
): Promise<string> {
  sequence += 1;
  const event: ErrorEvent = {
    schemaVersion: 2,
    page: null,
    eventId: `00000000-0000-4000-8000-${String(sequence).padStart(12, '0')}`,
    component: 'backend',
    errorType: 'KeyError',
    message: 'invalid <text>',
    frames: [{ file: 'app/a.py', function: 'f', line: 1, column: null, inApp: true }],
    environment: 'production',
    commit: 'a'.repeat(40),
    occurredAt: at.toISOString(),
    repeatCount: 1,
    authenticated: false,
    ...change,
  };
  await store.record(
    { projectId, fingerprint: { value: fingerprint, basis: 'app' }, event, receivedAt: at },
    (group, alreadyRecorded) => {
      const occurrence = { ...event, containsFix, alreadyRecorded } as const;
      return group ? recordOccurrence(group, occurrence) : openGroup(occurrence);
    },
  );
  const { rows } = await database.pool.query<{ id: string }>(
    'select id from error_groups where project_id = $1 and fingerprint = $2',
    [projectId, fingerprint],
  );
  return rows[0]?.id ?? '';
}
const start = (at = NOW, projectId = 'shop') => store.startNextRun(projectId, at, DEFAULT_LIMITS);
const startId = async (at = NOW) => (await start(at))?.id ?? 'none';
const finish = (id: string, outcome: RunResult['outcome'], at = later(5)) =>
  store.finishRun(id, { outcome, diagnosis: null }, at);
const queue = async (at = NOW) => (await store.findProjectRuns('shop', at)).queued;
const stateOf = async (id: string) => (await store.findGroup(id))?.state;
const resolve = (id: string) =>
  store.changeGroup(id, (group) => {
    const result = transition(group, { type: 'resolved_manually', commit: FIX });
    return result.ok ? result.group : null;
  });

describe('general switch', () => {
  it('is off in a new database', async () => {
    const fresh = await createTestDatabase();
    expect(await createPostgresStore(fresh.pool).isAgentEnabled()).toBe(false);
    await fresh.drop();
  });

  it('off, lets errors queue and starts none', async () => {
    await store.setAgentEnabled(false);
    expect(await store.isAgentEnabled()).toBe(false);
    const group = await record('v1:a');
    expect(await queue()).toMatchObject([{ groupId: group, trigger: 'automatic' }]);
    expect(await start()).toBeNull();
    expect(await stateOf(group)).toBe('open');
    await store.setAgentEnabled(true);
    expect(await start()).toMatchObject({ groupId: group });
  });
});

describe('queueing', () => {
  it('queues one run per group, however many occurrences arrive at once', async () => {
    await Promise.all([...Array(10)].map(() => record('v1:a')));
    expect(await queue()).toHaveLength(1);
  });

  it('waits for an occurrence that qualifies', async () => {
    await record('v1:a', { environment: 'preview' });
    expect(await queue()).toEqual([]);
    await record('v1:a');
    expect(await queue()).toHaveLength(1);
  });

  it('gives the queue in the order it will start', async () => {
    const rare = await record('v1:rare');
    const frequent = await record('v1:frequent', { repeatCount: 9 });
    const asked = await record('v1:asked');
    expect(await store.requestRun(asked, NOW)).toBe(true);
    expect((await queue()).map((run) => run.groupId)).toEqual([asked, frequent, rare]);
    expect(await start()).toMatchObject({ groupId: asked, trigger: 'manual' });
  });

  it('forgets the run of a group that is resolved or ignored', async () => {
    const [a, b] = [await record('v1:a'), await record('v1:b')];
    await resolve(a);
    await store.changeGroup(b, (group) => setIgnored(group, true));
    expect(await queue()).toEqual([]);
    // Nothing was tried, so the episode still has its automatic run.
    await store.changeGroup(b, (group) => setIgnored(group, false));
    await record('v1:b');
    expect(await queue()).toMatchObject([{ groupId: b }]);
  });

  it('queues a new episode after a regression', async () => {
    const id = await record('v1:a');
    await finish(await startId(), 'failed');
    await record('v1:a');
    expect(await queue()).toEqual([]);
    await resolve(id);
    await record('v1:a', {}, { containsFix: 'yes' });
    expect(await start(later(10))).toMatchObject({ groupId: id, episode: 2 });
  });
});

describe('manual runs', () => {
  it('accept a group that would not launch by itself, with its newest event', async () => {
    const id = await record('v1:a', { environment: 'preview' });
    await record('v1:a', { environment: 'preview', commit: 'b'.repeat(40) }, { at: later(1) });
    expect(await store.requestRun(id, later(2))).toBe(true);
    const run = await start(later(3));
    expect(run).toMatchObject({ trigger: 'manual', event: { commit: 'b'.repeat(40) } });
  });

  it('take over the automatic run in the queue', async () => {
    const id = await record('v1:a');
    expect(await store.requestRun(id, later(5))).toBe(true);
    expect(await queue()).toMatchObject([{ trigger: 'manual', queuedAt: NOW.toISOString() }]);
  });

  it('need an open group with some event', async () => {
    expect(await store.requestRun('999999', NOW)).toBe(false);
    expect(await store.requestRun('abc', NOW)).toBe(false);
    const id = await record('v1:a', { environment: 'preview' });
    await database.pool.query('update events set content = null');
    expect(await store.requestRun(id, NOW)).toBe(false);
    await record('v1:a');
    await start();
    expect(await store.requestRun(id, NOW)).toBe(false);
  });
});

describe('starting', () => {
  it('moves the group to fixing and gives the event that queued it', async () => {
    const id = await record('v1:a');
    await record('v1:a', { commit: 'b'.repeat(40) });
    expect(await start()).toMatchObject({
      groupId: id,
      projectId: 'shop',
      episode: 1,
      trigger: 'automatic',
      event: { commit: 'a'.repeat(40) },
    });
    expect(await stateOf(id)).toBe('fixing');
    expect(await store.findProjectRuns('shop', NOW)).toMatchObject({
      running: [{ groupId: id }],
      queued: [],
      startedToday: 1,
    });
  });

  it('starts one when asked many times at once', async () => {
    for (const name of ['v1:a', 'v1:b', 'v1:c']) await record(name);
    const started = await Promise.all([...Array(8)].map(() => start()));
    expect(started.filter(Boolean)).toHaveLength(1);
  });

  it('keeps projects apart', async () => {
    await record('v1:a');
    await record('v1:a', {}, { projectId: 'blog' });
    expect(await start()).toMatchObject({ projectId: 'shop' });
    expect(await start(NOW, 'blog')).toMatchObject({ projectId: 'blog' });
  });

  it('does not run a group that is resolved at the same time', async () => {
    for (let n = 0; n < 10; n += 1) {
      const id = await record(`v1:${n}`);
      const [run, resolved] = await Promise.all([start(), resolve(id)]);
      expect(run === null).toBe(resolved);
      expect(await stateOf(id)).toBe(resolved ? 'resolved' : 'fixing');
      if (run) await finish(run.id, 'failed');
    }
  });

  it('counts the runs of the day against the budget', async () => {
    for (let n = 0; n < 6; n += 1) await record(`v1:${n}`);
    for (let n = 0; n < 5; n += 1) await finish(await startId(), 'failed');
    expect(await start(later(60))).toBeNull();
    expect(await start(later(12 * 60))).not.toBeNull();
  });

  it('ends an expired run first, and refuses its late result', async () => {
    const id = await record('v1:a');
    const expired = await startId();
    const next = await record('v1:b');
    expect(await start(later(59))).toBeNull();
    expect(await start(later(60))).toMatchObject({ groupId: next });
    expect(await stateOf(id)).toBe('needs_human');
    expect(await finish(expired, 'proposed')).toBe(false);
    expect((await store.findGroup(id))?.runs).toMatchObject([{ outcome: 'expired' }]);
  });
});

describe('ending', () => {
  it.each([
    ['proposed', 'proposed'],
    ['not_reproduced', 'needs_human'],
    ['rejected', 'needs_human'],
    ['failed', 'needs_human'],
  ] as const)('%s leaves the group in %s', async (outcome, state) => {
    const id = await record('v1:a');
    const run = await startId();
    const diagnosis = 'x'.repeat(10_001);
    expect(await store.finishRun(run, { outcome, diagnosis }, later(5))).toBe(true);
    expect(await stateOf(id)).toBe(state);
    const [stored] = (await store.findGroup(id))?.runs ?? [];
    expect(stored).toMatchObject({ outcome, endedAt: later(5).toISOString() });
    expect(stored?.diagnosis).toHaveLength(10_000);
    expect(await finish(run, 'failed')).toBe(false);
  });

  it('refuses a run that has not started or does not exist', async () => {
    await record('v1:a');
    const id = (await queue())[0]?.id ?? '';
    expect(await finish(id, 'failed')).toBe(false);
    expect(await finish('999999', 'failed')).toBe(false);
  });

  it('forgets the copied event 30 days after the end, never before', async () => {
    await record('v1:a');
    await finish(await startId(), 'failed', NOW);
    await record('v1:b', {}, { at: NOW });
    const kept = async () =>
      (await database.pool.query('select from runs where event is not null')).rowCount;
    await store.deleteExpiredEvents(later(30 * 24 * 60));
    expect(await kept()).toBe(2);
    await store.deleteExpiredEvents(later(30 * 24 * 60 + 1));
    expect(await kept()).toBe(1);
  });
});

describe('waiting for quota', () => {
  it('returns to its place without using the budget, and holds the project', async () => {
    const id = await record('v1:a');
    const run = await startId();
    await record('v1:b', { repeatCount: 50 });
    expect(await store.requeueRun(run, later(30))).toBe(true);
    expect(await stateOf(id)).toBe('open');
    const { queued, startedToday } = await store.findProjectRuns('shop', later(1));
    expect(startedToday).toBe(0);
    expect(queued).toContainEqual(
      expect.objectContaining({
        id: run,
        queuedAt: NOW.toISOString(),
        retryAt: later(30).toISOString(),
      }),
    );
    expect(await start(later(29))).toBeNull();
    expect(await start(later(30))).not.toBeNull();
    expect(await store.requeueRun(run, later(90))).toBe(false);
  });

  it('forgets the run if the group was ignored meanwhile', async () => {
    const id = await record('v1:a');
    const run = await startId();
    await store.changeGroup(id, (group) => setIgnored(group, true));
    expect(await store.requeueRun(run, later(30))).toBe(true);
    expect(await queue()).toEqual([]);
  });
});

describe('attempts', () => {
  const quota = { type: 'quota_exhausted', resetsAt: later(30) } as const;

  it('exist before the provider is called, once per provider and pass', async () => {
    await record('v1:a');
    const run = await startId();
    const twice = await Promise.all([
      store.startAttempt(run, 'claude', NOW),
      store.startAttempt(run, 'claude', NOW),
    ]);
    expect(twice.toSorted()).toEqual([false, true]);
    expect(await store.listAttempts(run)).toEqual([]);
    expect(await store.finishAttempt(run, 'claude', quota, NOW)).toBe(true);
    expect(await store.finishAttempt(run, 'claude', { type: 'unavailable' }, NOW)).toBe(false);
    expect(await store.listAttempts(run)).toEqual([{ providerId: 'claude', outcome: quota }]);
  });

  it('start again after the queue', async () => {
    await record('v1:a');
    const run = await startId();
    await store.startAttempt(run, 'claude', NOW);
    await store.finishAttempt(run, 'claude', quota, NOW);
    await store.requeueRun(run, later(30));
    expect(await store.startAttempt(run, 'claude', later(1))).toBe(false);
    expect(await startId(later(30))).toBe(run);
    expect(await store.listAttempts(run)).toEqual([]);
    expect(await store.startAttempt(run, 'claude', later(31))).toBe(true);
  });

  it.each([
    { type: 'patch', commit: 'c'.repeat(40) },
    { type: 'no_solution', diagnosis: 'The input is never validated.' },
    { type: 'quota_exhausted', resetsAt: null },
    { type: 'unavailable' },
  ] as const)('keep the outcome $type', async (outcome) => {
    await record('v1:a');
    const run = await startId();
    await store.startAttempt(run, 'claude', NOW);
    await store.finishAttempt(run, 'claude', outcome, NOW);
    expect(await store.listAttempts(run)).toEqual([{ providerId: 'claude', outcome }]);
  });

  it('are refused once the run has ended', async () => {
    await record('v1:a');
    const run = await startId();
    await finish(run, 'failed');
    expect(await store.startAttempt(run, 'claude', NOW)).toBe(false);
  });
});

describe('sessions of a run', () => {
  const stage = { stage: 'repair', key: 'k1', baseCommit: '1'.repeat(40) } as const;
  const verify = {
    ...stage,
    stage: 'verify',
    key: 'k2',
    patchCommit: '2'.repeat(40),
    pinnedCommit: '3'.repeat(40),
    diagnosis: 'Because.',
  } as const;
  const begin = async (name = 'v1:a') => {
    await store.setRepository('shop', 'Acme/Shop');
    const group = await record(name);
    const run = await startId();
    await store.startAttempt(run, 'claude', NOW);
    expect(await store.enterStage(run, null, stage)).toBe(true);
    return { group, run };
  };

  it('are found by their key, only while it is the current one', async () => {
    const { run } = await begin();
    expect(await store.findWork('k1')).toEqual({
      runId: run,
      projectId: 'shop',
      repository: 'Acme/Shop',
      event: expect.objectContaining({ commit: 'a'.repeat(40) }),
      pass: 1,
      providerId: 'claude',
      stage: 'repair',
      baseCommit: '1'.repeat(40),
      patchCommit: null,
      pinnedCommit: null,
      diagnosis: null,
    });
    expect(await store.enterStage(run, 'k1', verify)).toBe(true);
    expect(await store.findWork('k1')).toBeNull();
    expect(await store.findWork('k2')).toMatchObject({ stage: 'verify', diagnosis: 'Because.' });
    await finish(run, 'failed');
    expect(await store.findWork('k2')).toBeNull();
  });

  it('move on once, however many calls arrive', async () => {
    const { run } = await begin();
    const moves = await Promise.all(
      ['a', 'b', 'c'].map((key) => store.enterStage(run, 'k1', { ...verify, key })),
    );
    expect(moves.filter(Boolean)).toHaveLength(1);
  });

  it('are forgotten when the run goes back to the queue', async () => {
    const { run } = await begin();
    await store.requeueRun(run, later(5));
    expect(await store.findWork('k1')).toBeNull();
    expect(await start(later(6))).toMatchObject({ id: run, pass: 2 });
    expect(await store.enterStage(run, null, { ...stage, key: 'k9' })).toBe(true);
  });

  it('keep the address of the last one for the panel', async () => {
    const { group, run } = await begin();
    await store.saveSessionUrl(run, 'https://claude.ai/code/session_1');
    const [stored] = (await store.findGroup(group))?.runs ?? [];
    expect(stored?.sessionUrl).toBe('https://claude.ai/code/session_1');
  });

  describe('pull request', () => {
    const propose = async () => {
      const { group, run } = await begin();
      await store.finishRun(run, { outcome: 'proposed', diagnosis: null, pullRequest: 12 }, NOW);
      expect((await store.findGroup(group))?.runs).toMatchObject([{ pullRequest: 12 }]);
      return group;
    };

    it('merged, resolves the group with the merge commit', async () => {
      const group = await propose();
      expect(await store.closePullRequest('acme/shop', 12, FIX)).toBe('shop');
      expect(await store.findGroup(group)).toMatchObject({ state: 'resolved', fixCommit: FIX });
      expect(await store.closePullRequest('acme/shop', 12, FIX)).toBeNull();
    });

    it('closed without merging, needs a person', async () => {
      const group = await propose();
      expect(await store.closePullRequest('acme/shop', 12, null)).toBe('shop');
      expect(await stateOf(group)).toBe('needs_human');
    });

    it('of someone else, changes nothing', async () => {
      const group = await propose();
      expect(await store.closePullRequest('acme/shop', 13, FIX)).toBeNull();
      expect(await store.closePullRequest('acme/blog', 12, FIX)).toBeNull();
      expect(await stateOf(group)).toBe('proposed');
    });
  });

  describe('alerts', () => {
    it('are given once for each run without a pull request, expired ones included', async () => {
      const { run } = await begin();
      expect(await store.claimAlert('shop', NOW)).toBeNull();
      await start(later(60));
      const claims = await Promise.all([1, 2, 3].map(() => store.claimAlert('shop', later(60))));
      expect(claims.filter(Boolean)).toEqual([
        {
          runId: run,
          repository: 'Acme/Shop',
          errorType: expect.any(String),
          outcome: 'expired',
          diagnosis: null,
        },
      ]);
      await store.releaseAlert(run);
      expect(await store.claimAlert('shop', later(61))).toMatchObject({ runId: run });
    });

    it('are not needed for a pull request, nor possible without a repository', async () => {
      const { run } = await begin();
      await store.finishRun(run, { outcome: 'proposed', diagnosis: null, pullRequest: 1 }, NOW);
      expect(await store.claimAlert('shop', NOW)).toBeNull();
      const other = await begin('v1:b');
      await finish(other.run, 'failed');
      await store.setRepository('shop', null);
      expect(await store.claimAlert('shop', NOW)).toBeNull();
    });
  });
});
