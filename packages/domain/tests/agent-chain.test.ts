import { describe, expect, it } from 'vitest';
import { type Attempt, nextAgentStep, type Provider } from '../src/index.ts';

const provider = (id: string, change: Partial<Provider> = {}): Provider => ({
  id,
  billing: 'subscription',
  paidUseAuthorized: false,
  ...change,
});
const chain = [provider('claude'), provider('antigravity'), provider('free', { billing: 'free' })];
const quota = (providerId: string, resetsAt: string | null = null): Attempt => ({
  providerId,
  outcome: { type: 'quota_exhausted', resetsAt: resetsAt === null ? null : new Date(resetsAt) },
});
const unavailable = (providerId: string): Attempt => ({
  providerId,
  outcome: { type: 'unavailable' },
});

describe('agent chain', () => {
  it('starts with the first provider in the order of the project', () => {
    expect(nextAgentStep(chain, [])).toEqual({ action: 'run', providerId: 'claude' });
    expect(nextAgentStep(chain.toReversed(), [])).toEqual({ action: 'run', providerId: 'free' });
  });

  it.each([quota('claude'), unavailable('claude')])(
    'moves on without using up the attempt after $outcome.type',
    (attempt) => {
      expect(nextAgentStep(chain, [attempt])).toEqual({ action: 'run', providerId: 'antigravity' });
    },
  );

  it.each([
    { type: 'patch', commit: 'a'.repeat(40) },
    { type: 'no_solution', diagnosis: 'Not reproducible' },
  ] as const)('stops at $type and never asks another provider', (outcome) => {
    const attempts = [quota('claude'), { providerId: 'antigravity', outcome }];
    expect(nextAgentStep(chain, attempts)).toEqual({ action: 'finish', outcome });
  });

  it('waits for the earliest known reset when every provider is used up', () => {
    const attempts = [
      quota('claude', '2026-01-02T10:00:00Z'),
      quota('antigravity', '2026-01-02T08:00:00Z'),
      unavailable('free'),
    ];
    expect(nextAgentStep(chain, attempts)).toEqual({
      action: 'wait',
      retryAt: new Date('2026-01-02T08:00:00Z'),
    });
  });

  it('waits without a date when no reset is known, or when the chain is empty', () => {
    const attempts = [quota('claude'), unavailable('antigravity'), quota('free')];
    expect(nextAgentStep(chain, attempts)).toEqual({ action: 'wait', retryAt: null });
    expect(nextAgentStep([], [])).toEqual({ action: 'wait', retryAt: null });
  });

  it('never chooses a paid provider without explicit authorization', () => {
    const paid = provider('paid', { billing: 'paid' });
    expect(nextAgentStep([paid], [])).toEqual({ action: 'wait', retryAt: null });
    expect(nextAgentStep([paid, provider('claude')], [])).toEqual({
      action: 'run',
      providerId: 'claude',
    });
    expect(nextAgentStep([{ ...paid, paidUseAuthorized: true }], [])).toEqual({
      action: 'run',
      providerId: 'paid',
    });
  });
});
