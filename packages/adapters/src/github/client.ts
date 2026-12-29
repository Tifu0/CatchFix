import { createSign } from 'node:crypto';

const API = 'https://api.github.com';
const TOKEN_MARGIN_MS = 5 * 60_000;

export interface GitHubClientOptions {
  readonly clientId: string;
  /** PEM. Its line breaks can be written as `\n`. */
  readonly privateKey: string;
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
  readonly now: () => number;
}

export type Permissions = Readonly<
  Partial<Record<'contents' | 'pull_requests' | 'issues', 'read' | 'write'>>
>;

export interface RequestOptions {
  readonly method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  readonly body?: object;
  readonly signal?: AbortSignal;
}

/** Calls under `/repos/{repository}`, with a token that serves for nothing else. */
export type RepositoryApi = <T>(path: string, options?: RequestOptions) => Promise<T>;

export type GitHubClient = (repository: string, permissions: Permissions) => RepositoryApi;

export class GitHubError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`GitHub answered ${status}`);
    this.name = 'GitHubError';
    this.status = status;
  }
}

export function createGitHubClient(options: GitHubClientOptions): GitHubClient {
  const { fetch, now } = options;
  const tokens = new Map<string, { token: string; expiresAt: number }>();

  const request = async <T>(
    path: string,
    token: string,
    { method, body, signal = AbortSignal.timeout(30_000) }: RequestOptions,
  ): Promise<T> => {
    const response = await fetch(`${API}${path}`, {
      method: method ?? (body ? 'POST' : 'GET'),
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${token}`,
        'user-agent': 'catchfix',
        'x-github-api-version': '2022-11-28',
      },
      ...(body && { body: JSON.stringify(body) }),
      signal,
    });
    if (!response.ok) throw new GitHubError(response.status);
    return (response.status === 204 ? undefined : await response.json()) as T;
  };

  const getToken = async (
    repository: string,
    permissions: Permissions,
    signal: AbortSignal | undefined,
  ): Promise<string> => {
    const key = `${repository} ${JSON.stringify(permissions)}`;
    const known = tokens.get(key);
    if (known && known.expiresAt - TOKEN_MARGIN_MS > now()) return known.token;
    const jwt = signAppToken(options, now());
    const init = signal ? { signal } : {};
    const { id } = await request<{ id: number }>(`/repos/${repository}/installation`, jwt, init);
    const { token, expires_at: expiresAt } = await request<{
      token: string;
      expires_at: string;
    }>(`/app/installations/${id}/access_tokens`, jwt, {
      ...init,
      body: { repositories: [repository.split('/')[1]], permissions },
    });
    tokens.set(key, { token, expiresAt: Date.parse(expiresAt) });
    return token;
  };

  return (repository, permissions) =>
    async (path, init = {}) => {
      const token = await getToken(repository, permissions, init.signal);
      return request(`/repos/${repository}${path && `/${path}`}`, token, init);
    };
}

/** The credential of the App itself. It only serves to ask for a token of one repository. */
function signAppToken({ clientId, privateKey }: GitHubClientOptions, now: number): string {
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
