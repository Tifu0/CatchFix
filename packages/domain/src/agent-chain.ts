export interface Provider {
  readonly id: string;
  readonly billing: 'subscription' | 'free' | 'paid';
  /** Only matters when `billing` is `paid`. */
  readonly paidUseAuthorized: boolean;
}

/** The agent did its work. The chain stops, whether or not the fix turns out to be right. */
export type FinalOutcome =
  | { readonly type: 'patch'; readonly commit: string }
  | { readonly type: 'no_solution'; readonly diagnosis: string };

/** The agent never got to work. The next provider can try. */
export type SkippedOutcome =
  | { readonly type: 'quota_exhausted'; readonly resetsAt: Date | null }
  | { readonly type: 'unavailable' };

export interface Attempt {
  readonly providerId: string;
  readonly outcome: FinalOutcome | SkippedOutcome;
}

export type AgentStep =
  | { readonly action: 'run'; readonly providerId: string }
  | { readonly action: 'finish'; readonly outcome: FinalOutcome }
  /** Back to the queue, with the same episode and place. */
  | { readonly action: 'wait'; readonly retryAt: Date | null };

/** `attempts` are those of the current pass. A run that comes back from the queue starts with none. */
export function nextAgentStep(chain: readonly Provider[], attempts: readonly Attempt[]): AgentStep {
  const resets: Date[] = [];
  for (const { outcome } of attempts) {
    if (outcome.type === 'patch' || outcome.type === 'no_solution') {
      return { action: 'finish', outcome };
    }
    if (outcome.type === 'quota_exhausted' && outcome.resetsAt) resets.push(outcome.resetsAt);
  }
  const tried = new Set(attempts.map((attempt) => attempt.providerId));
  const next = chain.find(
    ({ id, billing, paidUseAuthorized }) =>
      !tried.has(id) && (billing !== 'paid' || paidUseAuthorized),
  );
  if (next) return { action: 'run', providerId: next.id };
  const [earliest = null] = resets.toSorted((a, b) => a.getTime() - b.getTime());
  return { action: 'wait', retryAt: earliest };
}
