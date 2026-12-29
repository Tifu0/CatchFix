import type { ErrorEvent } from '@catchfix/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type Attempt,
  DEFAULT_LIMITS,
  type FileChange,
  handleSessionResult,
  launchNextRun,
  MAX_PASSES,
  type RepairDependencies,
  type RunResult,
  type RunStage,
  type RunWork,
  type SessionReport,
  type StartResult,
} from '../src/index.ts';

const NOW = new Date('2026-01-02T13:00:00Z');
const BASE = '1'.repeat(40);
const PATCH = '2'.repeat(40);
const PINNED = '3'.repeat(40);
const STOP = '{"event":"Stop","error":null,"message":null}';
const event = { commit: 'a'.repeat(40), errorType: 'OverflowError' } as ErrorEvent;
const fix: FileChange = {
  path: 'app/dates.py',
  previousPath: null,
  status: 'modified',
  kind: 'file',
  readable: true,
  addedLines: ['x = 1'],
  removedLines: ['x = 0'],
};
const test: FileChange = {
  ...fix,
  path: 'tests/test_dates.py',
  status: 'added',
  addedLines: ['def test_first_year():'],
  removedLines: [],
};

let log: string[];
let queue: number;
let pass: number;
let work: (RunWork & { key: string | null }) | null;
let attempts: Attempt[];
let ended: RunResult | null;
let requeuedTo: Date | null;
let alerts: number;
let started: StartResult[];
let report: SessionReport | null;
let files: FileChange[] | null;
let deps: RepairDependencies;

const launch = (key = 'k1') => launchNextRun('shop', { now: NOW, key }, deps);
const receive = (key = 'k1', nextKey = 'k2') =>
  handleSessionResult(key, { now: NOW, nextKey }, deps);
const repaired = (outcome = 'fixed'): SessionReport => ({
  signal: STOP,
  result: JSON.stringify({ outcome, diagnosis: 'Because.' }),
  commit: PATCH,
});
const verified = (change: object = {}): SessionReport => ({
  signal: STOP,
  result: JSON.stringify({
    withoutFix: { passed: false, errorType: 'OverflowError' },
    withFix: { passed: true },
    suite: { failed: [], failedWithoutPatch: [] },
    ...change,
  }),
  commit: PINNED,
});

beforeEach(() => {
  log = [];
  queue = 1;
  pass = 1;
  work = null;
  attempts = [];
  ended = null;
  requeuedTo = null;
  alerts = 0;
  started = [];
  report = null;
  files = [fix, test];
  const open = new Set<string>();
  deps = {
    chain: [{ id: 'claude', billing: 'subscription', paidUseAuthorized: false }],
    limits: DEFAULT_LIMITS,
    rules: { highImpact: [], normal: ['**'], components: {}, maxFiles: 10, maxLines: 300 },
    store: {
      findRepository: async () => 'acme/shop',
      startNextRun: async () => {
        if (queue === 0) return null;
        queue -= 1;
        log.push('start');
        const run = { id: '7', projectId: 'shop', groupId: '5', episode: 1 };
        return { ...run, trigger: 'automatic', event, pass };
      },
      requeueRun: async (_, retryAt) => {
        requeuedTo = retryAt;
        work = null;
        return true;
      },
      finishRun: async (_, result) => {
        log.push('finish');
        ended = result;
        work = null;
        return true;
      },
      startAttempt: async (_, provider) => {
        log.push('attempt');
        open.add(provider);
        return true;
      },
      finishAttempt: async (_, providerId, outcome) => {
        if (!open.delete(providerId)) return false;
        attempts.push({ providerId, outcome });
        return true;
      },
      listAttempts: async () => attempts,
      enterStage: async (_, from, { key, ...stage }: RunStage) => {
        if ((work?.key ?? null) !== from) return false;
        log.push(`stage ${stage.stage}`);
        work = {
          runId: '7',
          projectId: 'shop',
          repository: 'acme/shop',
          event,
          pass,
          providerId: 'claude',
          key,
          patchCommit: null,
          pinnedCommit: null,
          diagnosis: null,
          ...stage,
        };
        return true;
      },
      saveSessionUrl: async (_, url) => {
        log.push(url);
      },
      findWork: async (key) => (work?.key === key ? work : null),
      claimAlert: async () => {
        if (alerts === 0) return null;
        alerts -= 1;
        return {
          runId: '7',
          repository: 'acme/shop',
          errorType: 'OverflowError',
          outcome: 'expired',
          diagnosis: null,
        };
      },
      releaseAlert: async () => {
        log.push('release alert');
      },
    },
    workspace: {
      prepareRepair: async () => {
        log.push('mirror');
        return { status: 'ready', commit: BASE };
      },
      prepareVerification: async () => {
        log.push('pin');
        return PINNED;
      },
      readReport: async () => report,
      readPatch: async () => files,
      deleteSession: async (key) => {
        log.push(`delete ${key}`);
      },
    },
    delivery: {
      openPullRequest: async () => {
        log.push('pull request');
        return 12;
      },
      openAlert: async () => {
        log.push('alert');
      },
    },
    agents: new Map([
      [
        'claude',
        {
          start: async (kind, key) => {
            log.push(`${kind} ${key}`);
            return started.shift() ?? { status: 'started', url: 'https://session' };
          },
        },
      ],
    ]),
  };
});

describe('launch', () => {
  it('records the attempt before it calls the provider', async () => {
    await launch();
    expect(log).toEqual([
      'start',
      'mirror',
      'stage repair',
      'attempt',
      'repair k1',
      'https://session',
    ]);
  });

  it('starts nothing in a project without a repository', async () => {
    deps = { ...deps, store: { ...deps.store, findRepository: async () => null } };
    await launch();
    expect(log).toEqual([]);
  });

  it('does not call the provider when the attempt already exists', async () => {
    deps = { ...deps, store: { ...deps.store, startAttempt: async () => false } };
    await launch();
    expect(log).not.toContain('repair k1');
  });

  it('fails when the failing commit no longer exists', async () => {
    const prepareRepair = async () => ({ status: 'commit_not_found' }) as const;
    deps = { ...deps, workspace: { ...deps.workspace, prepareRepair } };
    await launch();
    expect(ended?.outcome).toBe('failed');
  });

  it('sends the run back when the mirror cannot be prepared', async () => {
    const prepareRepair = async () => Promise.reject(new Error('GitHub answered 502'));
    deps = { ...deps, workspace: { ...deps.workspace, prepareRepair } };
    await launch();
    expect(requeuedTo).toEqual(new Date('2026-01-02T14:00:00Z'));
    expect(log).not.toContain('repair k1');
  });

  it('waits for the quota when the provider rejects the launch for it', async () => {
    const resetsAt = new Date('2026-01-02T15:00:00Z');
    started = [{ status: 'quota_exhausted', resetsAt }];
    await launch();
    expect(requeuedTo).toEqual(resetsAt);
  });

  it('keeps waiting for a session whose launch had no clear answer', async () => {
    started = [{ status: 'unknown' }];
    await launch();
    expect([requeuedTo, ended]).toEqual([null, null]);
    expect(work?.key).toBe('k1');
  });

  it('gives up a run that is sent back too many times', async () => {
    pass = MAX_PASSES;
    started = [{ status: 'unavailable' }];
    await launch();
    expect([requeuedTo, ended?.outcome]).toEqual([null, 'failed']);
  });

  it('sends the pending alerts, and keeps one that failed', async () => {
    queue = 0;
    alerts = 1;
    await launch();
    expect(log).toEqual(['alert']);
    alerts = 1;
    const openAlert = async () => Promise.reject(new Error('GitHub answered 403'));
    deps = { ...deps, delivery: { ...deps.delivery, openAlert } };
    await launch();
    expect(log).toEqual(['alert', 'release alert']);
  });
});

describe('result of the repair', () => {
  beforeEach(async () => {
    await launch();
    log = [];
  });

  it('pins the reviewed patch and asks another session to check it', async () => {
    report = repaired();
    expect(await receive()).toBe('shop');
    expect(log).toEqual(['pin', 'stage verify', 'verify k2', 'https://session', 'delete k1']);
    expect(work).toMatchObject({ patchCommit: PATCH, pinnedCommit: PINNED, diagnosis: 'Because.' });
  });

  it('ignores a key that is not the current one', async () => {
    report = repaired();
    expect(await receive('other')).toBeNull();
    expect(log).toEqual([]);
  });

  it('ignores a result that arrives twice', async () => {
    report = repaired();
    await Promise.all([receive(), receive('k1', 'k3')]);
    expect(log.filter((entry) => entry.startsWith('verify'))).toHaveLength(1);
  });

  it.each([
    ['not_reproduced', 'not_reproduced'],
    ['gave_up', 'failed'],
  ])('ends the run when the agent says %s', async (outcome, expected) => {
    report = repaired(outcome);
    await receive();
    expect(ended).toEqual({ outcome: expected, diagnosis: 'Because.' });
  });

  it('rejects a patch that breaks a rule, and says which', async () => {
    report = repaired();
    files = [fix];
    await receive();
    expect(ended?.outcome).toBe('rejected');
    expect(ended?.diagnosis).toContain('no_new_test');
    expect(ended?.diagnosis).toContain('Because.');
  });

  it('rejects a patch that does not come from the commit it was given', async () => {
    report = repaired();
    files = null;
    await receive();
    expect(ended?.outcome).toBe('rejected');
  });

  it('sends the run back when the quota ran out halfway', async () => {
    const message = "You've hit your 5-hour limit · resets 1:57pm (UTC)";
    const signal = JSON.stringify({ event: 'StopFailure', error: 'rate_limit', message });
    report = { ...repaired(), signal };
    await receive();
    expect(requeuedTo).toEqual(new Date('2026-01-02T13:57:00Z'));
  });
});

describe('result of the verification', () => {
  beforeEach(async () => {
    await launch();
    report = repaired();
    await receive();
    log = [];
  });

  it('opens the pull request and only then ends the run', async () => {
    report = verified();
    await receive('k2', 'k3');
    expect(log).toEqual(['stage publish', 'pull request', 'finish', 'delete k2']);
    expect(ended).toEqual({ outcome: 'proposed', diagnosis: 'Because.', pullRequest: 12 });
  });

  it('tells the pull request which tests already failed', async () => {
    const openPullRequest = vi.fn(async () => 12);
    deps = { ...deps, delivery: { ...deps.delivery, openPullRequest } };
    report = verified({ suite: { failed: ['a'], failedWithoutPatch: ['a'] } });
    await receive('k2');
    expect(openPullRequest).toHaveBeenCalledWith(expect.objectContaining({ knownFailures: ['a'] }));
  });

  it('opens one pull request when the result arrives twice', async () => {
    report = verified();
    await Promise.all([receive('k2', 'k3'), receive('k2', 'k4')]);
    expect(log.filter((entry) => entry === 'pull request')).toHaveLength(1);
  });

  it.each([
    [{ suite: { failed: ['a'], failedWithoutPatch: [] } }, 'rejected', 'suite_failed'],
    [{ withoutFix: { passed: true, errorType: null } }, 'not_reproduced', 'not_reproduced'],
    [{ withoutFix: { passed: false, errorType: 'KeyError' } }, 'rejected', 'different_error'],
  ])('opens nothing with the evidence %o', async (change, outcome, reason) => {
    report = verified(change);
    await receive('k2');
    expect(ended?.outcome).toBe(outcome);
    expect(ended?.diagnosis).toContain(reason);
    expect(log).not.toContain('pull request');
  });

  it('opens nothing when the session checked another commit', async () => {
    report = { ...verified(), commit: PATCH };
    await receive('k2');
    expect(ended?.diagnosis).toContain('wrong_commit');
  });

  it('fails without a valid result', async () => {
    report = { ...verified(), result: null };
    await receive('k2');
    expect(ended?.outcome).toBe('failed');
  });

  it('leaves a diagnosis when the pull request cannot be opened', async () => {
    report = verified();
    const openPullRequest = vi.fn(async () => Promise.reject(new Error('GitHub answered 403')));
    deps = { ...deps, delivery: { ...deps.delivery, openPullRequest } };
    await receive('k2');
    expect(ended?.outcome).toBe('failed');
    expect(log).not.toContain('delete k2');
  });
});
