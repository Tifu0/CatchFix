import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  type ErrorGroup,
  type GroupTrigger,
  type Occurrence,
  openGroup,
  recordOccurrence,
  setIgnored,
  transition,
} from '../src/index.ts';

const FIX = 'f'.repeat(40);
const occurrence = (change: Partial<Occurrence> = {}): Occurrence => ({
  occurredAt: '2026-01-02T00:00:00Z',
  commit: 'a'.repeat(40),
  repeatCount: 1,
  containsFix: 'unknown',
  alreadyRecorded: false,
  ...change,
});

const triggers: Record<GroupTrigger['type'], GroupTrigger> = {
  run_started: { type: 'run_started' },
  pr_opened: { type: 'pr_opened' },
  run_failed: { type: 'run_failed' },
  run_requeued: { type: 'run_requeued' },
  pr_merged: { type: 'pr_merged', commit: FIX },
  pr_closed: { type: 'pr_closed' },
  retry_requested: { type: 'retry_requested' },
  resolved_manually: { type: 'resolved_manually', commit: FIX },
};

const inState = (state: ErrorGroup['state'], change: Partial<ErrorGroup> = {}): ErrorGroup => ({
  ...openGroup(occurrence()),
  state,
  fixCommit: state === 'resolved' ? FIX : null,
  ...change,
});

describe('first occurrence', () => {
  it('opens the group with episode 1 and counts its repetitions', () => {
    expect(openGroup(occurrence({ repeatCount: 3 }))).toEqual({
      state: 'open',
      ignored: false,
      episode: 1,
      occurrences: 3,
      firstSeenAt: '2026-01-02T00:00:00Z',
      lastSeenAt: '2026-01-02T00:00:00Z',
      commits: ['a'.repeat(40)],
      fixCommit: null,
    });
  });
});

describe('transitions', () => {
  const allowed: Record<ErrorGroup['state'], Partial<Record<GroupTrigger['type'], string>>> = {
    open: { run_started: 'fixing', resolved_manually: 'resolved' },
    fixing: { pr_opened: 'proposed', run_failed: 'needs_human', run_requeued: 'open' },
    proposed: { pr_merged: 'resolved', pr_closed: 'needs_human' },
    needs_human: { retry_requested: 'open', resolved_manually: 'resolved' },
    resolved: {},
  };
  const states = Object.keys(allowed) as ErrorGroup['state'][];
  const pairs = states.flatMap((from) =>
    Object.values(triggers).map((trigger) => [from, trigger.type, allowed[from][trigger.type]]),
  ) as [ErrorGroup['state'], GroupTrigger['type'], ErrorGroup['state'] | undefined][];

  it.each(pairs)('%s + %s gives %s', (from, type, to) => {
    const result = transition(inState(from), triggers[type]);
    if (to === undefined) expect(result).toEqual({ ok: false });
    else expect(result).toMatchObject({ ok: true, group: { state: to, episode: 1 } });
  });

  it.each(['pr_merged', 'resolved_manually'] as const)('%s keeps the commit of the fix', (type) => {
    const from = type === 'pr_merged' ? 'proposed' : 'needs_human';
    expect(transition(inState(from), triggers[type])).toMatchObject({ group: { fixCommit: FIX } });
  });
});

describe('repeated occurrences', () => {
  it('does not count an event that is already recorded, nor reopen because of it', () => {
    const group = inState('resolved');
    const duplicate = occurrence({ alreadyRecorded: true, containsFix: 'yes', repeatCount: 5 });
    expect(recordOccurrence(group, duplicate)).toEqual(group);
  });

  it('gives the same totals in any arrival order', () => {
    const arbitrary = fc.record({
      occurredAt: fc
        .date({
          min: new Date('2026-01-01T00:00:00Z'),
          max: new Date('2026-12-31T00:00:00Z'),
          noInvalidDate: true,
        })
        .map((date) => date.toISOString()),
      commit: fc.constantFrom('a', 'b', 'c').map((char) => char.repeat(40)),
      repeatCount: fc.integer({ min: 1, max: 100 }),
    });
    const collect = ([first, ...rest]: Occurrence[]) =>
      rest.reduce(recordOccurrence, openGroup(first as Occurrence));
    fc.assert(
      fc.property(fc.array(arbitrary, { minLength: 1, maxLength: 20 }), (parts) => {
        const events = parts.map(occurrence);
        const group = collect(events);
        expect(collect(events.toReversed())).toEqual(group);
        expect(group.occurrences).toBe(events.reduce((sum, e) => sum + e.repeatCount, 0));
        const dates = events.map((e) => e.occurredAt).toSorted();
        expect([group.firstSeenAt, group.lastSeenAt]).toEqual([dates[0], dates.at(-1)]);
      }),
    );
  });

  it('compares instants, not text', () => {
    const group = openGroup(occurrence({ occurredAt: '2026-01-02T00:00:00.500Z' }));
    const earlier = occurrence({ occurredAt: '2026-01-02T00:00:00Z' });
    expect(recordOccurrence(group, earlier)).toMatchObject({
      firstSeenAt: '2026-01-02T00:00:00Z',
      lastSeenAt: '2026-01-02T00:00:00.500Z',
    });
  });
});

describe('regression', () => {
  it('reopens with a new episode when the failing commit contains the fix', () => {
    const group = recordOccurrence(inState('resolved'), occurrence({ containsFix: 'yes' }));
    expect(group).toMatchObject({ state: 'open', episode: 2, fixCommit: null, occurrences: 2 });
  });

  it.each(['no', 'unknown'] as const)('only counts when containsFix is %s', (containsFix) => {
    const group = recordOccurrence(inState('resolved'), occurrence({ containsFix }));
    expect(group).toMatchObject({ state: 'resolved', episode: 1, fixCommit: FIX, occurrences: 2 });
  });

  it.each(['open', 'fixing', 'proposed', 'needs_human'] as const)('leaves %s as it is', (state) => {
    const group = recordOccurrence(inState(state), occurrence({ containsFix: 'yes' }));
    expect(group).toMatchObject({ state, episode: 1, occurrences: 2 });
  });
});

describe('ignored groups', () => {
  it('counts occurrences without reopening', () => {
    const group = setIgnored(inState('resolved'), true);
    expect(recordOccurrence(group, occurrence({ containsFix: 'yes' }))).toMatchObject({
      ignored: true,
      state: 'resolved',
      episode: 1,
      occurrences: 2,
    });
  });

  it('starts no run, but follows one already in progress', () => {
    expect(transition(inState('open', { ignored: true }), triggers.run_started)).toEqual({
      ok: false,
    });
    const followed = transition(inState('fixing', { ignored: true }), triggers.pr_opened);
    expect(followed).toMatchObject({ ok: true, group: { ignored: true, state: 'proposed' } });
  });

  it('returns to the state underneath when the flag is removed', () => {
    const group = inState('needs_human');
    expect(setIgnored(setIgnored(group, true), false)).toEqual(group);
  });
});
