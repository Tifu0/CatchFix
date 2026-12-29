import { describe, expect, it } from 'vitest';
import { decideMerge, MERGE_POLICIES, type MergePolicy } from '../src/index.ts';

/** Stand-in for the v2 policy, which v1 must not contain. */
const autoMerge: MergePolicy = ({ ciPassed }) => (ciPassed ? 'merge' : 'wait_for_ci');
const future = new Map([...MERGE_POLICIES, ['auto_merge_on_ci', autoMerge]]);

describe('merge policy', () => {
  it('contains only manual_review in v1', () => {
    expect([...MERGE_POLICIES.keys()]).toEqual(['manual_review']);
  });

  it.each([true, false])('manual_review waits for a person with CI passed = %s', (ciPassed) => {
    expect(decideMerge('manual_review', { impact: 'normal', ciPassed })).toBe('wait_for_human');
  });

  it('lets a future policy merge a normal patch', () => {
    const decide = (ciPassed: boolean) =>
      decideMerge('auto_merge_on_ci', { impact: 'normal', ciPassed }, future);
    expect(decide(true)).toBe('merge');
    expect(decide(false)).toBe('wait_for_ci');
  });

  it('waits for a person on high impact, whatever the policy', () => {
    const patch = { impact: 'high', ciPassed: true } as const;
    for (const name of future.keys()) {
      expect(decideMerge(name, patch, future)).toBe('wait_for_human');
    }
  });

  it.each(['auto_merge_on_ci', '', 'constructor', '__proto__'])(
    'treats the unknown policy %j as manual_review',
    (name) => {
      expect(decideMerge(name, { impact: 'normal', ciPassed: true })).toBe('wait_for_human');
    },
  );
});
