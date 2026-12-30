import type { ErrorEvent } from '@catchfix/contracts';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  type ErrorGroup,
  type EventRecord,
  type EventStore,
  formatApiKey,
  hashApiKey,
  type IngestDependencies,
  ingestEvent,
  openGroup,
} from '../src/index.ts';

const KEY = formatApiKey(new Uint8Array(32));
const NOW = new Date('2026-01-02T03:04:05Z');
const FIX = 'f'.repeat(40);
const event: ErrorEvent = {
  schemaVersion: 2,
  page: null,
  eventId: '0b9f6a52-3c1e-4d7a-9a51-2f6d1c0e8b47',
  component: 'backend',
  errorType: 'ValueError',
  message: 'invalid value for Jane',
  frames: [{ file: 'app/a.py', function: 'f', line: 1, column: null, inApp: true }],
  environment: 'production',
  commit: 'a'.repeat(40),
  occurredAt: '2026-01-02T03:04:00Z',
  repeatCount: 2,
  authenticated: false,
};

/** Keeps one group in memory and writes down every call. */
class FakeStore implements EventStore {
  calls: string[] = [];
  records: EventRecord[] = [];
  group: ErrorGroup | null = null;
  admission: 'admitted' | 'unknown_key' | 'rate_limited' = 'admitted';
  beforeRecord = () => {};

  async admit(keyHash: string) {
    this.calls.push('admit');
    if (keyHash !== hashApiKey(KEY)) return { status: 'unknown_key' } as const;
    return { status: this.admission, projectId: 'shop' };
  }
  async findFixCommit() {
    this.calls.push('findFixCommit');
    return this.group?.fixCommit ?? null;
  }
  async record(record: EventRecord, rule: Parameters<EventStore['record']>[1]) {
    this.calls.push('record');
    this.records.push(record);
    this.beforeRecord();
    this.group = rule(this.group, false);
    return this.group;
  }
}

let store: FakeStore;
let questions: unknown[];
let dependencies: IngestDependencies;
const answer = (contains: () => Promise<'yes' | 'no' | 'unknown'>) => {
  dependencies = {
    ...dependencies,
    sourceControl: {
      containsCommit: (projectId, commits) => {
        questions.push([projectId, commits]);
        return contains();
      },
    },
  };
};
beforeEach(() => {
  store = new FakeStore();
  questions = [];
  dependencies = {
    store,
    eventsPerMinute: 120,
    findSourceMaps: async () => null,
    sourceControl: { containsCommit: async () => 'no' },
  };
  answer(async () => 'no');
});

const ingest = (change: Partial<ErrorEvent> = {}, apiKey: string | null = KEY) =>
  ingestEvent({ apiKey, body: JSON.stringify({ ...event, ...change }), now: NOW }, dependencies);
const resolved = (): ErrorGroup => ({
  ...openGroup({ ...event, containsFix: 'unknown', alreadyRecorded: false }),
  state: 'resolved',
  fixCommit: FIX,
});

describe('accepting an event', () => {
  it('records it sanitized, with its fingerprint', async () => {
    expect(await ingest()).toEqual({ status: 'accepted', projectId: 'shop' });
    const [record] = store.records;
    expect(record?.projectId).toBe('shop');
    expect(record?.receivedAt).toEqual(NOW);
    expect(record?.event.message).toBe('invalid value for <text>');
    expect(record?.fingerprint).toMatchObject({ basis: 'app' });
    expect(store.group).toMatchObject({ state: 'open', occurrences: 2 });
  });

  it('tells React errors without own frames apart by their number', async () => {
    const prints: (string | undefined)[] = [];
    for (const number of [418, 418, 419]) {
      const message = `Minified React error #${number}; visit https://react.dev/errors/${number}`;
      const body = JSON.stringify({ ...event, component: 'browser', message });
      await ingestEvent({ apiKey: KEY, body, now: NOW }, dependencies);
      prints.push(store.records.at(-1)?.fingerprint.value);
    }
    expect(prints[0]).toBe(prints[1]);
    expect(prints[0]).not.toBe(prints[2]);
  });

  it('records a browser stack without source maps as untranslated', async () => {
    await ingest({ component: 'browser' });
    expect(store.records[0]?.fingerprint.basis).toBe('untranslated');
  });

  it('translates before computing the fingerprint, and takes the commit of the build', async () => {
    const file = '_next/static/chunks/1f.js';
    const queries: unknown[] = [];
    dependencies = {
      ...dependencies,
      findSourceMaps: async (projectId, query) => {
        queries.push([projectId, query]);
        const source = { path: 'app/page.tsx', scopes: [] };
        return {
          commit: 'b'.repeat(40),
          maps: new Map([[file, { file, sources: [source], mappings: 'AAAA' }]]),
        };
      },
    };
    const frames = [{ file, function: 'a', line: 1, column: 1, inApp: true }];
    await ingest({ component: 'browser', frames });
    const query = { commit: event.commit, files: [file], anyBuild: true };
    expect(queries).toEqual([['shop', query]]);
    expect(store.records[0]?.fingerprint.basis).toBe('app');
    expect(store.records[0]?.event).toMatchObject({
      commit: 'b'.repeat(40),
      frames: [{ file: 'app/page.tsx', function: null }],
    });
  });

  it('replaces a date from the future with the time of arrival', async () => {
    await ingest({ occurredAt: '2026-01-02T03:09:06Z' });
    expect(store.records[0]?.event.occurredAt).toBe(NOW.toISOString());
    await ingest({ occurredAt: '2026-01-02T03:09:05Z' });
    expect(store.records[1]?.event.occurredAt).toBe('2026-01-02T03:09:05Z');
  });
});

describe('rejecting', () => {
  it.each([null, '', 'cfx_short', `${KEY}a`])(
    'answers unauthorized to the key %j without using the store',
    async (key) => {
      expect(await ingest({}, key)).toEqual({ status: 'unauthorized' });
      expect(store.calls).toEqual([]);
    },
  );

  it('rejects an invalid event without using the store', async () => {
    expect(await ingest({ commit: 'main' })).toMatchObject({
      status: 'rejected',
      reason: 'invalid_event',
      issues: [{ path: 'commit' }],
    });
    expect(store.calls).toEqual([]);
  });

  it('records nothing for an unknown key or above the limit', async () => {
    const unknown = formatApiKey(new Uint8Array(32).fill(1));
    expect(await ingest({}, unknown)).toEqual({ status: 'unauthorized' });
    store.admission = 'rate_limited';
    expect(await ingest()).toEqual({ status: 'rate_limited' });
    expect(store.calls).toEqual(['admit', 'admit']);
  });

  it('lets a storage failure through, so that the sender can retry', async () => {
    store.beforeRecord = () => {
      throw new Error('down');
    };
    await expect(ingest()).rejects.toThrow('down');
  });
});

describe('regressions', () => {
  it('asks source control about the fix, and reopens if the commit contains it', async () => {
    store.group = resolved();
    answer(async () => 'yes');
    await ingest();
    expect(questions).toEqual([['shop', { ancestor: FIX, descendant: event.commit }]]);
    expect(store.group).toMatchObject({ state: 'open', episode: 2 });
  });

  it('does not ask when there is no fix, nor when the failing commit is the fix', async () => {
    await ingest();
    store.group = resolved();
    await ingest({ commit: FIX });
    expect(questions).toEqual([]);
    expect(store.group).toMatchObject({ state: 'open', episode: 2 });
  });

  it('records the event without reopening when source control fails', async () => {
    store.group = resolved();
    answer(async () => {
      throw new Error('unreachable');
    });
    expect(await ingest()).toMatchObject({ status: 'accepted' });
    expect(store.group).toMatchObject({ state: 'resolved', occurrences: 4 });
  });

  it('ignores an answer about a fix that is no longer the current one', async () => {
    store.group = resolved();
    answer(async () => 'yes');
    store.beforeRecord = () => {
      store.group = { ...resolved(), fixCommit: 'e'.repeat(40) };
    };
    await ingest();
    expect(store.group).toMatchObject({ state: 'resolved' });
  });
});
