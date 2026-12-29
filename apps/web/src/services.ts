import { createGitHubSourceControl } from '@catchfix/adapters/github';
import { createPostgresStore, verifyServer } from '@catchfix/adapters/postgres';
import {
  type IngestInput,
  ingestEvent,
  type PanelStore,
  type SourceControl,
  uploadSourceMaps,
} from '@catchfix/domain';
import pg from 'pg';
import { createRepairs, type Repairs } from './repairs.ts';

const EVENTS_PER_MINUTE = 120;

let sourceControl: SourceControl | undefined;

/** Without its settings, only a failure in the fix commit itself reopens a group. */
function getSourceControl(): SourceControl {
  const clientId = process.env['GITHUB_APP_CLIENT_ID'];
  const privateKey = process.env['GITHUB_APP_PRIVATE_KEY'];
  if (!clientId || !privateKey) return { containsCommit: async () => 'unknown' };
  sourceControl ??= createGitHubSourceControl({
    clientId,
    privateKey,
    findRepository: (projectId) => getStore().findRepository(projectId),
    fetch,
    now: Date.now,
  });
  return sourceControl;
}

let store: ReturnType<typeof createPostgresStore> | undefined;

/** Connects on first use, so that the build does not need a database. */
function getStore() {
  if (!store) {
    const connectionString = process.env['DATABASE_URL'];
    if (!connectionString) throw new Error('DATABASE_URL is not set');
    const pool = new pg.Pool({
      connectionString: verifyServer(connectionString),
      max: 3,
      idleTimeoutMillis: 5_000,
      connectionTimeoutMillis: 8_000,
      query_timeout: 8_000,
    });
    // Without a listener, losing an idle connection would end the process.
    pool.on('error', () => {});
    store = createPostgresStore(pool);
  }
  return store;
}

export async function ingest(input: IngestInput) {
  return ingestEvent(input, {
    // Read only when needed: a request with a malformed key must not depend on the database.
    store: {
      admit: (...args) => getStore().admit(...args),
      findFixCommit: (...args) => getStore().findFixCommit(...args),
      record: (...args) => getStore().record(...args),
    },
    findSourceMaps: (...args) => getStore().findSourceMaps(...args),
    sourceControl: getSourceControl(),
    eventsPerMinute: EVENTS_PER_MINUTE,
  });
}

export async function saveSourceMaps(input: IngestInput) {
  return uploadSourceMaps(input, {
    findProject: (...args) => getStore().findProject(...args),
    saveSourceMaps: (...args) => getStore().saveSourceMaps(...args),
  });
}

export const deleteExpiredEvents = () => getStore().deleteExpiredEvents(new Date());

let repairs: Repairs | null | undefined;

function getRepairs(): Repairs | null {
  if (repairs === undefined) repairs = createRepairs(process.env, getStore);
  return repairs;
}

export const canRepair = (): boolean => getRepairs() !== null;

/** Starts the next run of a project, if one can. Costs little when there is nothing to do. */
export const launchRepair = async (projectId: string): Promise<void> =>
  getRepairs()?.launch(projectId);

export async function launchAllRepairs(): Promise<void> {
  if (!canRepair()) return;
  for (const { id } of await getStore().listProjects()) await launchRepair(id);
}

export const receiveResult = async (key: string): Promise<void> => getRepairs()?.receiveResult(key);

export async function closePullRequest(
  repository: string,
  number: number,
  mergeCommit: string | null,
): Promise<void> {
  const projectId = await getStore().closePullRequest(repository, number, mergeCommit);
  if (projectId !== null) await launchRepair(projectId);
}

/** For work after the answer, where nobody is left to see an error. */
export async function inBackground(task: () => Promise<void>): Promise<void> {
  try {
    await task();
  } catch (error) {
    // Never the message: it can quote the values of a query.
    const errorClass = error instanceof Error ? error.name : 'unknown';
    // biome-ignore lint/suspicious/noConsole: this is how the platform collects logs.
    console.error(JSON.stringify({ source: 'repair', outcome: 'failed', errorClass }));
  }
}

/** For `openPanel`, which checks the session. Nothing else should call it. */
export const getPanelStore = (): PanelStore => getStore();
