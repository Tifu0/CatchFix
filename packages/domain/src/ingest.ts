import { type ErrorEvent, type Issue, parseErrorEvent } from '@catchfix/contracts';
import { hashApiKey, isApiKey } from './api-key.ts';
import { fingerprint } from './fingerprint.ts';
import { type Occurrence, openGroup, recordOccurrence } from './lifecycle.ts';
import type { EventStore, SourceControl, SourceMapStore } from './ports.ts';
import { sanitizeEvent } from './sanitization/index.ts';
import { translateStack } from './translate.ts';

const MAX_CLOCK_SKEW_MS = 5 * 60_000;

export interface IngestInput {
  readonly apiKey: string | null;
  readonly body: string;
  readonly now: Date;
}

export interface IngestDependencies {
  readonly store: EventStore;
  readonly sourceControl: SourceControl;
  readonly findSourceMaps: SourceMapStore['findSourceMaps'];
  readonly eventsPerMinute: number;
}

export type IngestResult =
  | { readonly status: 'accepted'; readonly projectId: string }
  | { readonly status: 'unauthorized' }
  | { readonly status: 'rate_limited' }
  | { readonly status: 'rejected'; readonly reason: string; readonly issues: readonly Issue[] };

/** Throws only if the store fails. The order of the steps is part of spec 009. */
export async function ingestEvent(
  { apiKey, body, now }: IngestInput,
  { store, sourceControl, findSourceMaps, eventsPerMinute }: IngestDependencies,
): Promise<IngestResult> {
  if (apiKey === null || !isApiKey(apiKey)) return { status: 'unauthorized' };
  const parsed = parseErrorEvent(body);
  if (!parsed.ok) return { status: 'rejected', reason: parsed.reason, issues: parsed.issues };

  const admission = await store.admit(hashApiKey(apiKey), now, eventsPerMinute);
  if (admission.status === 'unknown_key') return { status: 'unauthorized' };
  if (admission.status === 'rate_limited') return { status: 'rate_limited' };

  const { projectId } = admission;
  const { event, translated } = await translateStack(
    correctClock(sanitizeEvent(parsed.event), now),
    (query) => findSourceMaps(projectId, query),
  );
  const print = fingerprint(projectId, event, { translated });
  const fixCommit = await store.findFixCommit(projectId, print.value);
  const containsFix = await askContainsFix(sourceControl, projectId, fixCommit, event.commit);

  await store.record(
    { projectId, fingerprint: print, event, receivedAt: now },
    (current, alreadyRecorded) => {
      const occurrence: Occurrence = {
        occurredAt: event.occurredAt,
        commit: event.commit,
        repeatCount: event.repeatCount,
        // The answer was about the fix read before the lock. It may have changed since.
        containsFix: current?.fixCommit === fixCommit ? containsFix : 'unknown',
        alreadyRecorded,
      };
      return current ? recordOccurrence(current, occurrence) : openGroup(occurrence);
    },
  );
  return { status: 'accepted', projectId };
}

function correctClock(event: ErrorEvent, now: Date): ErrorEvent {
  const isFuture = Date.parse(event.occurredAt) > now.getTime() + MAX_CLOCK_SKEW_MS;
  return isFuture ? { ...event, occurredAt: now.toISOString() } : event;
}

async function askContainsFix(
  sourceControl: SourceControl,
  projectId: string,
  fixCommit: string | null,
  commit: string,
): Promise<Occurrence['containsFix']> {
  if (fixCommit === null) return 'unknown';
  if (fixCommit === commit) return 'yes';
  try {
    return await sourceControl.containsCommit(projectId, {
      ancestor: fixCommit,
      descendant: commit,
    });
  } catch {
    // Counting the event matters more. A later occurrence asks again.
    return 'unknown';
  }
}
