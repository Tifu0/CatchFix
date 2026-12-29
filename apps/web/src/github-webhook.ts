import { createHmac, timingSafeEqual } from 'node:crypto';
import { readBody } from '@catchfix/contracts';

const MAX_BYTES = 4_000_000;
const RESULT_REF = /^refs\/heads\/claude\/result-([a-z0-9-]{1,100})$/;

export interface WebhookDependencies {
  readonly secret: string | undefined;
  /** `owner/name` of the repository where the sessions work. */
  readonly mirror: string | undefined;
  /** Runs the task after the answer, because GitHub does not wait for it. */
  readonly later: (task: () => Promise<void>) => void;
  readonly onSessionResult: (key: string) => Promise<void>;
  /** `mergeCommit` is null if it was closed without merging. */
  readonly onPullRequestClosed: (
    repository: string,
    number: number,
    mergeCommit: string | null,
  ) => Promise<void>;
}

/** Spec 016. */
export async function handleGitHubWebhook(
  request: Request,
  { secret, mirror, later, onSessionResult, onPullRequestClosed }: WebhookDependencies,
): Promise<Response> {
  const body = await readBody(request, MAX_BYTES);
  if (body === null) return new Response(null, { status: 413 });
  if (!secret || !isSigned(body, request.headers.get('x-hub-signature-256'), secret)) {
    return new Response(null, { status: 401 });
  }
  const payload = parse(body);
  const repository = payload.repository?.full_name;
  switch (request.headers.get('x-github-event')) {
    case 'push': {
      const key = typeof payload.ref === 'string' ? RESULT_REF.exec(payload.ref)?.[1] : undefined;
      if (!key || payload.deleted === true || !isSame(repository, mirror)) break;
      later(() => onSessionResult(key));
      return new Response(null, { status: 202 });
    }
    case 'pull_request': {
      const { number, merged, merge_commit_sha: commit } = payload.pull_request ?? {};
      if (payload.action !== 'closed' || typeof repository !== 'string') break;
      if (typeof number !== 'number') break;
      const mergeCommit = merged === true && typeof commit === 'string' ? commit : null;
      later(() => onPullRequestClosed(repository, number, mergeCommit));
      return new Response(null, { status: 202 });
    }
  }
  return new Response(null, { status: 204 });
}

function isSigned(body: string, signature: string | null, secret: string): boolean {
  const expected = Buffer.from(`sha256=${createHmac('sha256', secret).update(body).digest('hex')}`);
  const given = Buffer.from(signature ?? '');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** GitHub does not tell upper from lower case in names. */
const isSame = (a: unknown, b: string | undefined) =>
  typeof a === 'string' && a.toLowerCase() === b?.toLowerCase();

interface Payload {
  readonly ref?: unknown;
  readonly deleted?: unknown;
  readonly action?: unknown;
  readonly repository?: { readonly full_name?: unknown };
  readonly pull_request?: {
    readonly number?: unknown;
    readonly merged?: unknown;
    readonly merge_commit_sha?: unknown;
  };
}

function parse(body: string): Payload {
  try {
    return (JSON.parse(body) as Payload | null) ?? {};
  } catch {
    return {};
  }
}
