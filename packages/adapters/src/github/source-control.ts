import { createSign } from 'node:crypto';
import type { SourceControl } from '@catchfix/domain';

const API = 'https://api.github.com';
const TIMEOUT_MS = 3_000;
const TOKEN_MARGIN_MS = 5 * 60_000;
const MAX_REMEMBERED = 500;

const ANSWERS: Readonly<Record<string, 'yes' | 'no'>> = {
  ahead: 'yes',
  identical: 'yes',
  behind: 'no',
  diverged: 'no',
};

export interface GitHubOptions {
  readonly clientId: string;
  /** PEM. Its line breaks can be written as `\n`. */
  readonly privateKey: string;
  /** `owner/name`, or `null` if the project has none. */
  readonly findRepository: (projectId: string) => Promise<string | null>;
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
  readonly now: () => number;
}

export function createGitHubSourceControl(options: GitHubOptions): SourceControl {
  const { findRepository, fetch, now } = options;
  const tokens = new Map<string, { token: string; expiresAt: number }>();
  const answers = new Map<string, 'yes' | 'no'>();

  const request = async <T>(
    path: string,
    token: string,
    signal: AbortSignal,
    body?: object,
  ): Promise<T> => {
    const response = await fetch(`${API}${path}`, {
      method: body ? 'POST' : 'GET',
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${token}`,
        'user-agent': 'catchfix',
        'x-github-api-version': '2022-11-28',
      },
      ...(body && { body: JSON.stringify(body) }),
      signal,
    });
    if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
    return (await response.json()) as T;
  };

  const getToken = async (repository: string, signal: AbortSignal): Promise<string> => {
    const known = tokens.get(repository);
    if (known && known.expiresAt - TOKEN_MARGIN_MS > now()) return known.token;
    const jwt = signAppToken(options, now());
    const installation = await request<{ id: number }>(
      `/repos/${repository}/installation`,
      jwt,
      signal,
    );
    const { token, expires_at: expiresAt } = await request<{
      token: string;
      expires_at: string;
    }>(`/app/installations/${installation.id}/access_tokens`, jwt, signal, {
      repositories: [repository.split('/')[1]],
      permissions: { contents: 'read' },
    });
    tokens.set(repository, { token, expiresAt: Date.parse(expiresAt) });
    return token;
  };

  return {
    async containsCommit(projectId, { ancestor, descendant }) {
      const key = `${projectId} ${ancestor} ${descendant}`;
      const remembered = answers.get(key);
      if (remembered) return remembered;
      try {
        const repository = await findRepository(projectId);
        if (repository === null) return 'unknown';
        const signal = AbortSignal.timeout(TIMEOUT_MS);
        const token = await getToken(repository, signal);
        // The first page carries every changed file. The second one is small and has the status too.
        const path = `/repos/${repository}/compare/${ancestor}...${descendant}?per_page=1&page=2`;
        const { status } = await request<{ status: string }>(path, token, signal);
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

/** The credential of the App itself. It only serves to ask for a token of one repository. */
function signAppToken({ clientId, privateKey }: GitHubOptions, now: number): string {
  const seconds = Math.floor(now / 1_000);
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  // A minute in the past, because GitHub rejects a clock that runs ahead of its own.
  const claims = { iss: clientId, iat: seconds - 60, exp: seconds + 300 };
  const content = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode(claims)}`;
  const signature = createSign('sha256')
    .update(content)
    .sign(privateKey.replaceAll('\\n', '\n'), 'base64url');
  return `${content}.${signature}`;
}
