import type { Component, ErrorEvent, SourceMapFile, SourceMapUpload } from '@catchfix/contracts';
import type { Fingerprint, FingerprintBasis } from './fingerprint.ts';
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

export interface ProjectSummary {
  readonly id: string;
  readonly name: string;
  /** `owner/name` in GitHub. */
  readonly repository: string | null;
  readonly activeGroups: number;
  readonly lastSeenAt: string | null;
}

export interface GroupSummary
  extends Pick<
    ErrorGroup,
    'state' | 'ignored' | 'episode' | 'occurrences' | 'firstSeenAt' | 'lastSeenAt'
  > {
  readonly id: string;
  readonly component: Component;
  readonly errorType: string;
  readonly message: string;
  readonly basis: FingerprintBasis;
}

export interface GroupDetail extends GroupSummary, Pick<ErrorGroup, 'commits' | 'fixCommit'> {
  readonly projectId: string;
  readonly projectName: string;
  /** Those that keep their content, the newest first. */
  readonly events: readonly ErrorEvent[];
}

/** `active` is what is neither resolved nor ignored. */
export type GroupView = 'active' | 'resolved' | 'ignored';

export interface PanelStore {
  listProjects(): Promise<ProjectSummary[]>;
  /** Gives `false` if the identifier is in use. */
  createProject(project: { id: string; name: string; keyHash: string }): Promise<boolean>;
  replaceKey(projectId: string, keyHash: string): Promise<boolean>;
  findRepository(projectId: string): Promise<string | null>;
  setRepository(projectId: string, repository: string | null): Promise<boolean>;
  listGroups(
    projectId: string,
    options: { readonly view: GroupView; readonly page: number },
  ): Promise<{ readonly groups: GroupSummary[]; readonly total: number }>;
  findGroup(id: string): Promise<GroupDetail | null>;
  /** The rule runs under the lock of the group, and refuses with `null`. */
  changeGroup(id: string, rule: (group: ErrorGroup) => ErrorGroup | null): Promise<boolean>;
}

export interface SourceControl {
  /** Whether `ancestor` is part of the history of `descendant`. */
  containsCommit(
    projectId: string,
    commits: { readonly ancestor: string; readonly descendant: string },
  ): Promise<'yes' | 'no' | 'unknown'>;
}
