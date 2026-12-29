import { randomBytes } from 'node:crypto';
import { createCloudTask } from '@catchfix/adapters/claude';
import { createDelivery, createGitHubClient, createWorkspace } from '@catchfix/adapters/github';
import type { PostgresStore } from '@catchfix/adapters/postgres';
import {
  DEFAULT_LIMITS,
  handleSessionResult,
  launchNextRun,
  type PatchRules,
  type RepairDependencies,
} from '@catchfix/domain';

const PROVIDER = 'claude-cloud';

/** Without paths of the project every patch is of high impact, which is the safe side. */
const RULES: PatchRules = {
  highImpact: [],
  normal: [],
  components: {},
  maxFiles: 10,
  maxLines: 300,
};

export interface Repairs {
  launch(projectId: string): Promise<void>;
  receiveResult(key: string): Promise<void>;
}

/** `null` if a setting of 016 is missing: then nothing starts, whatever the switch says. */
export function createRepairs(
  env: Readonly<Record<string, string | undefined>>,
  getStore: () => PostgresStore,
): Repairs | null {
  const clientId = env['GITHUB_APP_CLIENT_ID'];
  const privateKey = env['GITHUB_APP_PRIVATE_KEY'];
  const mirror = env['MIRROR_REPOSITORY'];
  const taskId = env['CLAUDE_TASK_ID'];
  const token = env['CLAUDE_TASK_TOKEN'];
  const panelHost = env['VERCEL_PROJECT_PRODUCTION_URL'] ?? 'localhost:3000';
  if (!clientId || !privateKey || !mirror || !taskId || !token) return null;
  // Without it no result would ever be read, and every session would be wasted.
  if (!env['GITHUB_WEBHOOK_SECRET']) return null;

  const github = createGitHubClient({ clientId, privateKey, fetch, now: Date.now });
  const deps = (): RepairDependencies => ({
    store: getStore(),
    workspace: createWorkspace(github, mirror),
    delivery: createDelivery(github, mirror, `https://${panelHost}`),
    agents: new Map([[PROVIDER, createCloudTask({ taskId, token, fetch, now: Date.now })]]),
    chain: [{ id: PROVIDER, billing: 'subscription', paidUseAuthorized: false }],
    limits: DEFAULT_LIMITS,
    rules: RULES,
  });
  const launch = (projectId: string) =>
    launchNextRun(projectId, { now: new Date(), key: newKey() }, deps());
  return {
    launch,
    async receiveResult(key) {
      const projectId = await handleSessionResult(
        key,
        { now: new Date(), nextKey: newKey() },
        deps(),
      );
      if (projectId !== null) await launch(projectId);
    },
  };
}

const newKey = () => randomBytes(12).toString('hex');
