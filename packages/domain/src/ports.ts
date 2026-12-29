import type { ErrorEvent, SourceMapFile, SourceMapUpload } from '@catchfix/contracts';
import type { Fingerprint } from './fingerprint.ts';
import type { ErrorGroup } from './lifecycle.ts';

export type Admission =
  | { readonly status: 'admitted'; readonly projectId: string }
  | { readonly status: 'unknown_key' }
  | { readonly status: 'rate_limited' };

export interface EventRecord {
  readonly projectId: string;
  readonly fingerprint: Fingerprint;
  readonly event: ErrorEvent;
  readonly receivedAt: Date;
}

/** Computes the next group. It runs inside the store's transaction, so it must be pure. */
export type GroupRule = (current: ErrorGroup | null, alreadyRecorded: boolean) => ErrorGroup;

/** The guarantees of each method are in spec 008. */
export interface EventStore {
  /** Finds the project of a key and counts one event against its limit per minute. */
  admit(keyHash: string, now: Date, eventsPerMinute: number): Promise<Admission>;
  findFixCommit(projectId: string, fingerprint: string): Promise<string | null>;
  /** Gives `null` if the event ID was already recorded under another fingerprint. */
  record(record: EventRecord, rule: GroupRule): Promise<ErrorGroup | null>;
}

export interface SourceMapQuery {
  readonly commit: string;
  readonly files: readonly string[];
  /** Whether another build may answer, if it has more of the files. */
  readonly anyBuild: boolean;
}

export interface SourceMaps {
  readonly commit: string;
  readonly maps: ReadonlyMap<string, SourceMapFile>;
}

/** Which build answers, and what is kept, is in spec 012. */
export interface SourceMapStore {
  findProject(keyHash: string): Promise<string | null>;
  saveSourceMaps(projectId: string, upload: SourceMapUpload, now: Date): Promise<void>;
  findSourceMaps(projectId: string, query: SourceMapQuery): Promise<SourceMaps | null>;
}

export interface SourceControl {
  /** Whether `ancestor` is part of the history of `descendant`. */
  containsCommit(
    projectId: string,
    commits: { readonly ancestor: string; readonly descendant: string },
  ): Promise<'yes' | 'no' | 'unknown'>;
}
