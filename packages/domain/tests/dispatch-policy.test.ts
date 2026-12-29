import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LIMITS,
  type DispatchRequest,
  decideDispatch,
  findRejection,
  pickRun,
  type QueuedRun,
  type QueueEntry,
  quotaRetryAt,
  type Run,
  sanitizeMessage,
  sortQueue,
} from '../src/index.ts';

const NOW = new Date('2026-03-10T12:00:00Z');
const minutesAgo = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000);

const base: DispatchRequest = {
  now: NOW,
  trigger: 'automatic',
  enabled: true,
  limits: DEFAULT_LIMITS,
  group: { id: 'g1', state: 'open', ignored: false, episode: 1 },
  occurrence: {
    component: 'backend',
    environment: 'production',
    errorType: 'ValueError',
    message: 'invalid <text>',
    authenticated: false,
    basis: 'app',
  },
  projectRuns: [],
};
const run = (change: Partial<Run> = {}): Run => ({
  groupId: 'other',
  episode: 1,
  trigger: 'automatic',
  startedAt: minutesAgo(600),
  endedAt: minutesAgo(590),
  ...change,
});
const request = (
  change: Partial<Omit<DispatchRequest, 'occurrence' | 'group'>> = {},
  occurrence: Partial<DispatchRequest['occurrence']> = {},
  group: Partial<DispatchRequest['group']> = {},
): DispatchRequest => ({
  ...base,
  ...change,
  occurrence: { ...base.occurrence, ...occurrence },
  group: { ...base.group, ...group },
});
const LAUNCH = { action: 'launch' };
const reject = (reason: string) => ({ action: 'reject', reason });
const wait = (reason: string) => ({ action: 'wait', reason });

describe('eligibility', () => {
  it('launches on the first occurrence, from the backend or a signed-in browser', () => {
    expect(decideDispatch(base)).toEqual(LAUNCH);
    expect(decideDispatch(request({}, { component: 'web-server' }))).toEqual(LAUNCH);
    const browser = { component: 'browser', authenticated: true } as const;
    expect(decideDispatch(request({}, browser))).toEqual(LAUNCH);
  });

  it.each(['', '<text>'])('launches when the message is masked to %j', (message) => {
    expect(decideDispatch(request({}, { message }))).toEqual(LAUNCH);
  });

  it('rejects a second automatic run of the same episode', () => {
    const projectRuns = [run({ groupId: 'g1' })];
    expect(decideDispatch(request({ projectRuns }))).toEqual(reject('episode_already_run'));
  });

  it('launches again after the group reopens, or if only a manual run came before', () => {
    const projectRuns = [run({ groupId: 'g1' })];
    expect(decideDispatch(request({ projectRuns }, {}, { episode: 2 }))).toEqual(LAUNCH);
    const manual = [run({ groupId: 'g1', trigger: 'manual' })];
    expect(decideDispatch(request({ projectRuns: manual }))).toEqual(LAUNCH);
  });

  it.each(['preview', 'development'] as const)('rejects %s', (environment) => {
    expect(decideDispatch(request({}, { environment }))).toEqual(reject('not_production'));
  });

  it.each([
    ['untranslated', 'untranslated_stack'],
    ['library', 'no_app_code'],
    ['message', 'no_app_code'],
  ] as const)('rejects basis %s', (basis, reason) => {
    expect(decideDispatch(request({}, { basis }))).toEqual(reject(reason));
  });

  it('rejects a browser error without a session', () => {
    expect(decideDispatch(request({}, { component: 'browser' }))).toEqual(
      reject('anonymous_browser'),
    );
  });

  it.each(['fixing', 'proposed', 'needs_human', 'resolved'] as const)('rejects %s', (state) => {
    expect(decideDispatch(request({}, {}, { state }))).toEqual(reject('group_not_open'));
  });

  it('rejects an ignored group', () => {
    expect(decideDispatch(request({}, {}, { ignored: true }))).toEqual(reject('group_not_open'));
  });
});

describe('transient errors', () => {
  it.each([
    'TimeoutError',
    'builtins.ConnectionResetError',
    'socket.gaierror',
    'httpx.ConnectTimeout',
    'sqlalchemy.exc.OperationalError',
    'ChunkLoadError',
  ])('rejects %s', (errorType) => {
    expect(decideDispatch(request({}, { errorType }))).toEqual(reject('transient'));
  });

  // Messages go through the sanitizer first: a mark that masking removes would never match.
  it.each([
    'fetch failed',
    'Failed to fetch',
    'NetworkError when attempting to fetch resource.',
    'Load failed',
    'connect ECONNREFUSED 10.0.0.1:5432',
    'getaddrinfo ENOTFOUND db.example.com',
    'read ETIMEDOUT',
  ])('rejects the message "%s"', (raw) => {
    const occurrence = { errorType: 'TypeError', message: sanitizeMessage(raw) };
    expect(decideDispatch(request({}, occurrence))).toEqual(reject('transient'));
  });

  it.each([
    ['TypeError', 'fetch is not a function'],
    ['ValueError', 'failed to load prices'],
    ['MyTimeoutErrorHandler', 'invalid value'],
    ['sqlalchemy.exc.ProgrammingError', 'column does not exist'],
  ])('launches for %s: %s', (errorType, raw) => {
    const occurrence = { errorType, message: sanitizeMessage(raw) };
    expect(decideDispatch(request({}, occurrence))).toEqual(LAUNCH);
  });
});

describe('capacity', () => {
  it('waits while another run is active', () => {
    const projectRuns = [run({ startedAt: minutesAgo(59), endedAt: null })];
    expect(decideDispatch(request({ projectRuns }))).toEqual(wait('busy'));
    const limits = { ...DEFAULT_LIMITS, maxConcurrentRuns: 2 };
    expect(decideDispatch(request({ projectRuns, limits }))).toEqual(LAUNCH);
  });

  it('frees the place of an expired run', () => {
    const projectRuns = [run({ startedAt: minutesAgo(60), endedAt: null })];
    expect(decideDispatch(request({ projectRuns }))).toEqual(LAUNCH);
  });

  it('waits once the budget of the day is used, manual runs included', () => {
    const five = [...Array(5)].map((_, i) => run({ trigger: i % 2 ? 'manual' : 'automatic' }));
    expect(decideDispatch(request({ projectRuns: five }))).toEqual(wait('budget_exhausted'));
    expect(decideDispatch(request({ projectRuns: five.slice(1) }))).toEqual(LAUNCH);
  });

  it('starts a new budget at midnight UTC, by the start of each run', () => {
    const last = new Date('2026-03-10T23:59:59Z');
    const projectRuns = [...Array(5)].map(() => run({ startedAt: last, endedAt: last }));
    const before = new Date('2026-03-10T23:59:59.999Z');
    const after = new Date('2026-03-11T00:00:00Z');
    expect(decideDispatch(request({ projectRuns, now: before }))).toEqual(wait('budget_exhausted'));
    expect(decideDispatch(request({ projectRuns, now: after }))).toEqual(LAUNCH);
  });
});

describe('precedence', () => {
  it('puts the general switch before everything else', () => {
    const worst = request(
      { enabled: false, projectRuns: [run({ groupId: 'g1', endedAt: null, startedAt: NOW })] },
      { environment: 'preview', basis: 'message', errorType: 'TimeoutError' },
      { state: 'resolved', ignored: true },
    );
    expect(decideDispatch(worst)).toEqual(wait('disabled'));
    expect(decideDispatch({ ...worst, trigger: 'manual' })).toEqual(wait('disabled'));
  });

  it('reports a permanent reason before a temporary one', () => {
    const projectRuns = [run({ startedAt: NOW, endedAt: null })];
    expect(decideDispatch(request({ projectRuns }, { environment: 'preview' }))).toEqual(
      reject('not_production'),
    );
  });
});

describe('manual launch', () => {
  const unfit = {
    component: 'browser',
    environment: 'preview',
    basis: 'untranslated',
    errorType: 'TimeoutError',
  } as const;
  const past = [run({ groupId: 'g1' })];

  it('skips the eligibility checks', () => {
    const manual = request({ trigger: 'manual', projectRuns: past }, unfit);
    expect(decideDispatch(manual)).toEqual(LAUNCH);
  });

  it('still needs an open group and free capacity', () => {
    expect(decideDispatch(request({ trigger: 'manual' }, unfit, { state: 'fixing' }))).toEqual(
      reject('group_not_open'),
    );
    const active = [run({ startedAt: NOW, endedAt: null })];
    expect(decideDispatch(request({ trigger: 'manual', projectRuns: active }))).toEqual(
      wait('busy'),
    );
    const five = [...Array(5)].map(() => run());
    expect(decideDispatch(request({ trigger: 'manual', projectRuns: five }))).toEqual(
      wait('budget_exhausted'),
    );
  });
});

describe('queue', () => {
  const entry = (
    groupId: string,
    hours: number,
    occurrences: number,
    trigger: QueueEntry['trigger'] = 'automatic',
  ): QueueEntry => ({
    groupId,
    trigger,
    queuedAt: minutesAgo(hours * 60),
    occurrences,
  });
  const order = (entries: QueueEntry[]) => sortQueue(entries, NOW).map((e) => e.groupId);

  it('puts overdue runs first, oldest first, and then the most repeated', () => {
    expect(
      order([
        entry('frequent', 1, 500),
        entry('rare', 2, 1),
        entry('overdue-frequent', 25, 900),
        entry('overdue-rare', 30, 1),
      ]),
    ).toEqual(['overdue-rare', 'overdue-frequent', 'frequent', 'rare']);
  });

  it('puts what a person asked for before everything, oldest first', () => {
    expect(
      order([
        entry('overdue', 30, 900),
        entry('asked-later', 1, 50, 'manual'),
        entry('asked', 2, 1, 'manual'),
      ]),
    ).toEqual(['asked', 'asked-later', 'overdue']);
  });

  it('needs more than 24 hours to be overdue', () => {
    expect(order([entry('day', 24, 1), entry('frequent', 1, 2)])).toEqual(['frequent', 'day']);
  });

  it('breaks ties by age and then by ID, without changing its input', () => {
    const entries = [entry('b', 1, 5), entry('a', 1, 5), entry('older', 2, 5)];
    expect(order(entries)).toEqual(['older', 'a', 'b']);
    expect(entries.map((e) => e.groupId)).toEqual(['b', 'a', 'older']);
  });
});

describe('entering the queue', () => {
  it('does not depend on the switch or the capacity', () => {
    const active = [run({ startedAt: NOW, endedAt: null })];
    expect(findRejection(request({ enabled: false, projectRuns: active }))).toBeNull();
  });

  it('refuses what could never launch', () => {
    const disabled = request({ enabled: false }, { environment: 'preview' });
    expect(findRejection(disabled)).toBe('not_production');
    expect(findRejection(request({}, {}, { state: 'fixing' }))).toBe('group_not_open');
  });
});

describe('picking the next run', () => {
  const queued = (runId: string, change: Partial<QueuedRun> = {}): QueuedRun => ({
    runId,
    groupId: `group-${runId}`,
    trigger: 'automatic',
    queuedAt: minutesAgo(10),
    occurrences: 1,
    retryAt: null,
    group: { state: 'open', ignored: false, episode: 1 },
    occurrence: base.occurrence,
    ...change,
  });
  const pick = (queue: QueuedRun[], change: Partial<Parameters<typeof pickRun>[0]> = {}) =>
    pickRun({ now: NOW, enabled: true, limits: DEFAULT_LIMITS, runs: [], queue, ...change });

  it('takes the first of the queue', () => {
    expect(pick([queued('1'), queued('2', { occurrences: 9 })])).toEqual({ start: '2', drop: [] });
    expect(pick([])).toEqual({ start: null, drop: [] });
  });

  it('starts nothing while the switch is off or there is no place', () => {
    expect(pick([queued('1')], { enabled: false })).toEqual({ start: null, drop: [] });
    const runs = [run({ startedAt: NOW, endedAt: null })];
    expect(pick([queued('1')], { runs })).toEqual({ start: null, drop: [] });
  });

  it('drops those that no longer qualify and goes on with the next one', () => {
    const resolved = { state: 'resolved', ignored: false, episode: 1 } as const;
    const queue = [queued('1', { occurrences: 9, group: resolved }), queued('2')];
    expect(pick(queue)).toEqual({ start: '2', drop: ['1'] });
  });

  it('starts nothing until the quota resets, not even another run', () => {
    const queue = [queued('1', { retryAt: minutesAgo(-1) }), queued('2', { trigger: 'manual' })];
    expect(pick(queue)).toEqual({ start: null, drop: [] });
    const later = new Date(NOW.getTime() + 60_000);
    expect(pick(queue, { now: later })).toEqual({ start: '2', drop: [] });
  });

  it('waits 60 minutes for a quota without a known reset', () => {
    expect(quotaRetryAt(null, NOW)).toEqual(minutesAgo(-60));
    expect(quotaRetryAt(minutesAgo(-5), NOW)).toEqual(minutesAgo(-5));
  });
});
