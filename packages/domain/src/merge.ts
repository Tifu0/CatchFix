import type { Impact } from './patch/review.ts';

export type MergeDecision = 'wait_for_human' | 'wait_for_ci' | 'merge';

export type MergePolicy = (patch: { readonly ciPassed: boolean }) => MergeDecision;

const manualReview: MergePolicy = () => 'wait_for_human';

export const MERGE_POLICIES: ReadonlyMap<string, MergePolicy> = new Map([
  ['manual_review', manualReview],
]);

export function decideMerge(
  policyName: string,
  { impact, ciPassed }: { readonly impact: Impact; readonly ciPassed: boolean },
  policies: ReadonlyMap<string, MergePolicy> = MERGE_POLICIES,
): MergeDecision {
  // Before any policy runs, so that none can skip it.
  if (impact === 'high') return 'wait_for_human';
  return (policies.get(policyName) ?? manualReview)({ ciPassed });
}
