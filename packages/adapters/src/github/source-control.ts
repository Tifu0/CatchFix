import type { SourceControl } from '@catchfix/domain';
import { createGitHubClient, type GitHubClientOptions } from './client.ts';

const TIMEOUT_MS = 3_000;
const MAX_REMEMBERED = 500;

const ANSWERS: Readonly<Record<string, 'yes' | 'no'>> = {
  ahead: 'yes',
  identical: 'yes',
  behind: 'no',
  diverged: 'no',
};

export interface GitHubOptions extends GitHubClientOptions {
  /** `owner/name`, or `null` if the project has none. */
  readonly findRepository: (projectId: string) => Promise<string | null>;
}

export function createGitHubSourceControl(options: GitHubOptions): SourceControl {
  const { findRepository } = options;
  const github = createGitHubClient(options);
  const answers = new Map<string, 'yes' | 'no'>();

  return {
    async containsCommit(projectId, { ancestor, descendant }) {
      const key = `${projectId} ${ancestor} ${descendant}`;
      const remembered = answers.get(key);
      if (remembered) return remembered;
      try {
        const repository = await findRepository(projectId);
        if (repository === null) return 'unknown';
        const signal = AbortSignal.timeout(TIMEOUT_MS);
        // The first page carries every changed file. The second one is small and has the status too.
        const path = `compare/${ancestor}...${descendant}?per_page=1&page=2`;
        const { status } = await github(repository, { contents: 'read' })<{ status: string }>(
          path,
          { signal },
        );
        const answer = Object.hasOwn(ANSWERS, status) ? ANSWERS[status] : undefined;
        if (!answer) return 'unknown';
        if (answers.size >= MAX_REMEMBERED) answers.clear();
        answers.set(key, answer);
        return answer;
      } catch {
        return 'unknown';
      }
    },
  };
}
