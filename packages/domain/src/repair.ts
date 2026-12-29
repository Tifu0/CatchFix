import { parseVerificationResult } from '@catchfix/contracts';
import { type FinalOutcome, nextAgentStep, type Provider } from './agent-chain.ts';
import { type Limits, quotaRetryAt } from './dispatch.ts';
import { checkEvidence } from './patch/evidence.ts';
import { isTestFile } from './patch/paths.ts';
import { type FileChange, type PatchRules, reviewPatch } from './patch/review.ts';
import type {
  CodingAgent,
  Delivery,
  RunResult,
  RunStore,
  RunWork,
  SessionReport,
  StartedRun,
  Workspace,
} from './ports.ts';
import { readFailure, readRepair } from './session-outcome.ts';

/** A session that always breaks halfway spends quota, but not the daily budget. */
export const MAX_PASSES = 5;

export interface RepairDependencies {
  readonly store: Omit<RunStore, 'closePullRequest'>;
  readonly workspace: Workspace;
  readonly delivery: Delivery;
  readonly agents: ReadonlyMap<string, CodingAgent>;
  readonly chain: readonly Provider[];
  readonly limits: Limits;
  readonly rules: PatchRules;
}

type Run = Pick<StartedRun, 'id' | 'pass'>;

/** Starts the next run of a project, if one can. Also sends its pending alerts. Spec 016. */
export async function launchNextRun(
  projectId: string,
  { now, key }: { readonly now: Date; readonly key: string },
  deps: RepairDependencies,
): Promise<void> {
  const { store, workspace, limits } = deps;
  const repository = await store.findRepository(projectId);
  if (repository === null) return;
  const run = await store.startNextRun(projectId, now, limits);
  // After the start, because that is what ends the expired ones.
  await sendAlerts(projectId, now, deps);
  if (!run) return;

  const prepared = await workspace
    .prepareRepair({ repository, commit: run.event.commit, key, event: run.event })
    .catch(() => null);
  if (!prepared) return sendBack(run, null, now, deps);
  if (prepared.status === 'commit_not_found') {
    const diagnosis = 'El commit que falló ya no existe en el repositorio.';
    await store.finishRun(run.id, { outcome: 'failed', diagnosis }, now);
    return;
  }
  const stage = { stage: 'repair', key, baseCommit: prepared.commit } as const;
  if (await store.enterStage(run.id, null, stage)) await callNextAgent(run, key, now, deps);
}

/** Gives the project of the run, or `null` if the key is not the current one of any. */
export async function handleSessionResult(
  key: string,
  { now, nextKey }: { readonly now: Date; readonly nextKey: string },
  deps: RepairDependencies,
): Promise<string | null> {
  const work = await deps.store.findWork(key);
  const report = work && (await deps.workspace.readReport(key));
  if (!work || !report) return null;
  const keep =
    work.stage === 'repair'
      ? await handleRepair(work, report, { now, key, nextKey }, deps)
      : await handleVerification(work, report, { now, key }, deps);
  // Only tidiness: a branch that stays does no harm.
  if (keep !== 'keep') await deps.workspace.deleteSession(key).catch(() => {});
  return work.projectId;
}

async function handleRepair(
  work: RunWork,
  report: SessionReport,
  { now, key, nextKey }: { now: Date; key: string; nextKey: string },
  deps: RepairDependencies,
): Promise<'keep' | undefined> {
  const { store, workspace } = deps;
  const { runId, providerId, baseCommit } = work;
  const run = { id: runId, pass: work.pass };
  const failure = readFailure(report, now);
  if (failure) {
    if (!(await store.finishAttempt(runId, providerId, failure, now))) return 'keep';
    await callNextAgent(run, key, now, deps);
    // Another provider may have started with the same key.
    return 'keep';
  }

  const repair = readRepair(report);
  const { diagnosis } = repair;
  const outcome: FinalOutcome =
    repair.type === 'patch'
      ? { type: 'patch', commit: repair.commit }
      : { type: 'no_solution', diagnosis };
  // Also what makes a result that arrives twice count once.
  if (!(await store.finishAttempt(runId, providerId, outcome, now))) return 'keep';
  if (repair.type === 'no_solution') {
    const result = repair.notReproduced ? 'not_reproduced' : 'failed';
    await store.finishRun(runId, { outcome: result, diagnosis }, now);
    return;
  }

  try {
    const files = await workspace.readPatch(baseCommit, repair.commit);
    const review = files && reviewPatch(files, deps.rules);
    if (!files || review?.verdict !== 'accepted') {
      const reasons = review?.reasons ?? ['unrelated_commit'];
      await store.finishRun(runId, reject('rejected', reasons, diagnosis), now);
      return;
    }
    const pinnedCommit = await workspace.prepareVerification({
      key: nextKey,
      base: baseCommit,
      patch: repair.commit,
      ...splitFiles(files),
    });
    const stage = { stage: 'verify', key: nextKey, baseCommit, pinnedCommit, diagnosis } as const;
    if (!(await store.enterStage(runId, key, { ...stage, patchCommit: repair.commit }))) return;
  } catch {
    await sendBack(run, null, now, deps);
    return;
  }
  const start = (await deps.agents.get(providerId)?.start('verify', nextKey)) ?? {
    status: 'unavailable',
  };
  if (start.status === 'started') await saveUrl(runId, start.url, deps);
  else if (start.status !== 'unknown') {
    await sendBack(run, start.status === 'quota_exhausted' ? start.resetsAt : null, now, deps);
  }
}

async function handleVerification(
  work: RunWork,
  report: SessionReport,
  { now, key }: { now: Date; key: string },
  deps: RepairDependencies,
): Promise<'keep' | undefined> {
  const { store, workspace, delivery, rules } = deps;
  const { runId, repository, event, baseCommit, patchCommit, pinnedCommit } = work;
  const failure = readFailure(report, now);
  if (failure) {
    const resetsAt = failure.type === 'quota_exhausted' ? failure.resetsAt : null;
    await sendBack({ id: runId, pass: work.pass }, resetsAt, now, deps);
    return;
  }
  const finish = (result: RunResult) => store.finishRun(runId, result, now);
  const diagnosis = work.diagnosis ?? '';
  const result = parseVerificationResult(report.result);
  if (!result || patchCommit === null || pinnedCommit === null) {
    await finish(reject('failed', ['no_evidence'], diagnosis));
    return;
  }
  const evidence = { ...result, commit: report.commit };
  const reasons = checkEvidence(evidence, { commit: pinnedCommit, errorType: event.errorType });
  if (reasons.length > 0) {
    const outcome = reasons.includes('not_reproduced') ? 'not_reproduced' : 'rejected';
    await finish(reject(outcome, reasons, diagnosis));
    return;
  }

  // Whoever moves the run on is the only one that opens the pull request.
  const stage = { stage: 'publish', key: null, baseCommit, patchCommit, pinnedCommit } as const;
  if (!(await store.enterStage(runId, key, { ...stage, diagnosis }))) return 'keep';
  let pullRequest: number;
  try {
    const files = await workspace.readPatch(baseCommit, patchCommit);
    const review = files && reviewPatch(files, rules);
    if (!files || review?.verdict !== 'accepted') throw new Error('The patch has changed');
    pullRequest = await delivery.openPullRequest({
      runId,
      repository,
      commit: event.commit,
      patch: patchCommit,
      files,
      errorType: event.errorType,
      diagnosis,
      review,
      knownFailures: result.suite.failed,
    });
  } catch {
    // The branches stay, because the patch passed every check and is worth recovering.
    await finish(reject('failed', ['pull_request_not_opened'], diagnosis));
    return 'keep';
  }
  await finish({ outcome: 'proposed', diagnosis, pullRequest });
}

/** Goes along the chain until a provider starts or none is left. */
async function callNextAgent(run: Run, key: string, now: Date, deps: RepairDependencies) {
  const { store, agents, chain } = deps;
  for (;;) {
    const step = nextAgentStep(chain, await store.listAttempts(run.id));
    if (step.action === 'finish') return;
    if (step.action === 'wait') return sendBack(run, step.retryAt, now, deps);
    const { providerId } = step;
    if (!(await store.startAttempt(run.id, providerId, now))) return;
    const start = (await agents.get(providerId)?.start('repair', key)) ?? { status: 'unavailable' };
    if (start.status === 'started') return saveUrl(run.id, start.url, deps);
    // The session may exist. Its result or the time limit will tell.
    if (start.status === 'unknown') return;
    const outcome =
      start.status === 'quota_exhausted'
        ? ({ type: 'quota_exhausted', resetsAt: start.resetsAt } as const)
        : ({ type: 'unavailable' } as const);
    if (!(await store.finishAttempt(run.id, providerId, outcome, now))) return;
  }
}

async function sendBack(
  { id, pass }: Run,
  resetsAt: Date | null,
  now: Date,
  { store }: RepairDependencies,
): Promise<void> {
  if (pass < MAX_PASSES) {
    await store.requeueRun(id, quotaRetryAt(resetsAt, now));
    return;
  }
  const diagnosis = `No se pudo completar después de ${MAX_PASSES} intentos.`;
  await store.finishRun(id, { outcome: 'failed', diagnosis }, now);
}

async function saveUrl(runId: string, url: string | null, { store }: RepairDependencies) {
  if (url !== null) await store.saveSessionUrl(runId, url);
}

async function sendAlerts(projectId: string, now: Date, { store, delivery }: RepairDependencies) {
  for (;;) {
    const alert = await store.claimAlert(projectId, now);
    if (!alert) return;
    try {
      await delivery.openAlert(alert);
    } catch {
      await store.releaseAlert(alert.runId);
      return;
    }
  }
}

const reject = (
  outcome: RunResult['outcome'],
  reasons: readonly string[],
  diagnosis: string,
): RunResult => ({ outcome, diagnosis: `Motivo: ${reasons.join(', ')}\n\n${diagnosis}`.trim() });

function splitFiles(files: readonly FileChange[]) {
  const paths = files.flatMap(({ path, previousPath }) =>
    previousPath === null ? [path] : [previousPath, path],
  );
  return {
    testFiles: paths.filter(isTestFile),
    otherFiles: paths.filter((path) => !isTestFile(path)),
  };
}
