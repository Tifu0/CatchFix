import type { Alert, Delivery, HighImpactReason, PullRequestInput } from '@catchfix/domain';
import type { GitHubClient } from './client.ts';
import { readBlob, writeBlob } from './workspace.ts';

const IMPACT_REASONS: Readonly<Record<HighImpactReason, string>> = {
  high_impact_path: 'toca dependencias, base de datos, despliegue u otra zona delicada',
  unclassified_path: 'toca archivos sin clasificar',
  too_many_files: 'cambia muchos archivos',
  too_many_lines: 'cambia muchas líneas',
  several_components: 'toca varias partes de la aplicación',
};

const OUTCOMES: Readonly<Record<Alert['outcome'], string>> = {
  proposed: 'hay un arreglo propuesto',
  not_reproduced: 'no se pudo reproducir',
  rejected: 'el arreglo no pasó las comprobaciones',
  failed: 'terminó sin arreglo',
  expired: 'superó el tiempo máximo',
};

export function createDelivery(
  github: GitHubClient,
  mirrorRepository: string,
  panelUrl: string,
): Delivery {
  const footer = `Más detalle en el [panel de CatchFix](${panelUrl}).`;
  return {
    async openPullRequest(input) {
      const { runId, repository, commit, patch, files } = input;
      const mirror = github(mirrorRepository, { contents: 'read' });
      const project = github(repository, { contents: 'write', pull_requests: 'write' });

      const [{ tree: patchTree }, { tree: baseTree }, { default_branch: base }] = await Promise.all(
        [
          mirror<Commit>(`git/commits/${patch}`),
          project<Commit>(`git/commits/${commit}`),
          project<{ default_branch: string }>(''),
        ],
      );
      const { tree: patched } = await mirror<{ tree: Entry[] }>(
        `git/trees/${patchTree.sha}?recursive=1`,
      );
      const entries: object[] = [];
      for (const { path, previousPath, status } of files) {
        const old = status === 'deleted' ? path : previousPath;
        if (old !== null) entries.push({ path: old, mode: '100644', type: 'blob', sha: null });
        if (status === 'deleted') continue;
        const entry = patched.find((candidate) => candidate.path === path);
        if (!entry) throw new Error('A reviewed file is not in the patch');
        await writeBlob(project, await readBlob(mirror, entry.sha), entry.sha);
        entries.push({ path, mode: entry.mode, type: 'blob', sha: entry.sha });
      }
      const { sha: tree } = await project<Sha>('git/trees', {
        body: { base_tree: baseTree.sha, tree: entries },
      });
      const title = `Fix ${input.errorType}`;
      const { sha } = await project<Sha>('git/commits', {
        body: { tree, parents: [commit], message: title },
      });
      const branch = `fix/catchfix-${runId}`;
      await project('git/refs', { body: { ref: `refs/heads/${branch}`, sha } });
      const { number } = await project<{ number: number }>('pulls', {
        body: { title, head: branch, base, body: describePullRequest(input, footer) },
      });
      // GitHub's phone app only notifies what is addressed to someone. The pull request exists
      // already, so a failure here must not count as if it had not been opened.
      await project(`pulls/${number}/requested_reviewers`, {
        body: { reviewers: [ownerOf(repository)] },
      }).catch(() => undefined);
      return number;
    },

    async openAlert({ repository, errorType, outcome, diagnosis }) {
      const body = [
        `CatchFix intentó reparar este error y ${OUTCOMES[outcome]}.`,
        ...(diagnosis ? [quote(diagnosis)] : []),
        footer,
      ].join('\n\n');
      await github(repository, { issues: 'write' })('issues', {
        body: {
          title: `CatchFix: ${errorType} sin arreglo`,
          body,
          assignees: [ownerOf(repository)],
        },
      });
    },
  };
}

function ownerOf(repository: string): string | undefined {
  return repository.split('/')[0];
}

function describePullRequest(input: PullRequestInput, footer: string): string {
  const { diagnosis, review, knownFailures } = input;
  const reasons = review.reasons.map((reason) => IMPACT_REASONS[reason]).join('; ');
  return [
    review.impact === 'high' ? `**Impacto alto**: ${reasons}.` : '**Impacto normal**.',
    'Otra sesión comprobó que la prueba nueva falla sin el arreglo y pasa con él.',
    ...(knownFailures.length > 0
      ? [
          'El resto de la suite no tiene fallos nuevos. Esto falla también sin el arreglo, así que no demuestra nada:',
          quote(knownFailures.join('\n')),
        ]
      : ['El resto de la suite pasa.']),
    'Diagnóstico del agente:',
    quote(diagnosis),
    footer,
  ].join('\n\n');
}

/** Inside a code block GitHub gives no meaning to mentions, references, links or images. */
function quote(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return `${fence}text\n${text}\n${fence}`;
}

interface Sha {
  readonly sha: string;
}
interface Commit {
  readonly tree: Sha;
}
interface Entry extends Sha {
  readonly path: string;
  readonly mode: string;
}
