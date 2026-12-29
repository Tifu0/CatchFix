import { describe, expect, it } from 'vitest';
import { readFailure, readRepair } from '../src/index.ts';

const NOW = new Date('2026-01-02T13:00:00Z');
const failure = (error: string | null, message: string | null) =>
  JSON.stringify({ event: 'StopFailure', error, message });
const STOP = '{"event":"Stop","error":null,"message":null}';
const report = (signal: string | null, result: string | null = null) => ({
  signal,
  result,
  commit: 'c'.repeat(40),
});

describe('failure of a session', () => {
  it.each([
    ["You've hit your 5-hour limit · resets 1:57pm (UTC)", '2026-01-02T13:57:00.000Z'],
    ["You've hit your session limit · resets 2pm (UTC)", '2026-01-02T14:00:00.000Z'],
    ["You've hit your 5-hour limit · resets 12:05am (UTC)", '2026-01-03T00:05:00.000Z'],
    ["You've hit your 5-hour limit · resets 11am (UTC)", '2026-01-03T11:00:00.000Z'],
  ])('reads the reset time of %s', (message, expected) => {
    expect(readFailure(report(failure('rate_limit', message)), NOW)).toEqual({
      type: 'quota_exhausted',
      resetsAt: new Date(expected),
    });
  });

  it.each([
    "You've hit your weekly limit · resets Jan 5, 9am (UTC)",
    "You've hit your limit · resets 3pm (Europe/Madrid)",
    "You've hit your limit · resets 31pm (UTC)",
    "You've hit your weekly limit",
  ])('does not guess the reset time of %s', (message) => {
    expect(readFailure(report(failure('rate_limit', message)), NOW)).toEqual({
      type: 'quota_exhausted',
      resetsAt: null,
    });
  });

  it.each([
    ['rate_limit', 'Server is temporarily limiting requests'],
    ['server_error', "You've hit your 5-hour limit"],
    [null, null],
  ])('takes %s, %s as unavailable', (error, message) => {
    expect(readFailure(report(failure(error, message)), NOW)).toEqual({ type: 'unavailable' });
  });

  it('is not a failure to stop, nor to leave a broken signal', () => {
    expect(readFailure(report(STOP), NOW)).toBeNull();
    expect(readFailure(report('{'), NOW)).toBeNull();
  });
});

describe('repair', () => {
  const result = (outcome: string) => JSON.stringify({ outcome, diagnosis: 'Because.' });

  it('takes the commit under the report as the patch', () => {
    expect(readRepair(report(STOP, result('fixed')))).toEqual({
      type: 'patch',
      commit: 'c'.repeat(40),
      diagnosis: 'Because.',
    });
  });

  it.each([
    ['not_reproduced', true],
    ['gave_up', false],
  ])('has no patch when %s', (outcome, notReproduced) => {
    expect(readRepair(report(STOP, result(outcome)))).toEqual({
      type: 'no_solution',
      notReproduced,
      diagnosis: 'Because.',
    });
  });

  it('has no patch without a valid result', () => {
    expect(readRepair(report(STOP, '{"outcome":"fixed"}'))).toMatchObject({ type: 'no_solution' });
  });
});
