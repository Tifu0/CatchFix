import { createHmac } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { handleGitHubWebhook } from '../src/github-webhook.ts';

const SECRET = 'invented for this test';
let done: string[];
let tasks: (() => Promise<void>)[];

const send = async (
  event: string,
  payload: object,
  { secret = SECRET, signature }: { secret?: string; signature?: string } = {},
) => {
  const body = JSON.stringify(payload);
  const valid = `sha256=${createHmac('sha256', SECRET).update(body).digest('hex')}`;
  const response = await handleGitHubWebhook(
    new Request('https://catchfix.example/api/github/webhook', {
      method: 'POST',
      headers: { 'x-github-event': event, 'x-hub-signature-256': signature ?? valid },
      body,
    }),
    {
      secret,
      mirror: 'acme/mirror',
      later: (task) => tasks.push(task),
      onSessionResult: async (key) => {
        done.push(`result ${key}`);
      },
      onPullRequestClosed: async (repository, number, mergeCommit) => {
        done.push(`closed ${repository} ${number} ${mergeCommit}`);
      },
    },
  );
  const before = done.length;
  for (const task of tasks) await task();
  return { status: response.status, before };
};
const push = (ref: string, repository = 'acme/mirror', deleted = false) => ({
  ref,
  deleted,
  repository: { full_name: repository },
});
const closed = (merged: boolean, action = 'closed') => ({
  action,
  repository: { full_name: 'acme/shop' },
  pull_request: { number: 12, merged, merge_commit_sha: 'f'.repeat(40) },
});

beforeEach(() => {
  done = [];
  tasks = [];
});

describe('GitHub webhook', () => {
  it('answers before it reads the result of a session', async () => {
    const answer = await send('push', push('refs/heads/claude/result-r7-ab12'));
    expect(answer).toEqual({ status: 202, before: 0 });
    expect(done).toEqual(['result r7-ab12']);
  });

  it.each([
    ['another branch', push('refs/heads/claude/other')],
    ['another repository', push('refs/heads/claude/result-r7-ab12', 'acme/shop')],
    ['a deleted branch', push('refs/heads/claude/result-r7-ab12', 'acme/mirror', true)],
    ['a strange key', push('refs/heads/claude/result-../x')],
    ['an unexpected body', { ref: 7 }],
  ])('ignores a push of %s', async (_, payload) => {
    expect((await send('push', payload)).status).toBe(204);
    expect(done).toEqual([]);
  });

  it('tells a merge from a close', async () => {
    await send('pull_request', closed(true));
    tasks = [];
    await send('pull_request', closed(false));
    expect(done).toEqual([`closed acme/shop 12 ${'f'.repeat(40)}`, 'closed acme/shop 12 null']);
  });

  it('ignores other events', async () => {
    expect((await send('pull_request', closed(false, 'opened'))).status).toBe(204);
    expect((await send('ping', {})).status).toBe(204);
    expect(done).toEqual([]);
  });

  it.each([
    ['another signature', { signature: `sha256=${'0'.repeat(64)}` }],
    ['no signature', { signature: '' }],
    ['no setting', { secret: '' }],
  ])('refuses a call with %s', async (_, options) => {
    const answer = await send('push', push('refs/heads/claude/result-r7-ab12'), options);
    expect(answer.status).toBe(401);
    expect(done).toEqual([]);
  });
});
