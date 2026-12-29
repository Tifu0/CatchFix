import { expect, it } from 'vitest';
import { createCloudTask } from '../../src/claude/cloud-task.ts';

const NOW = Date.parse('2026-01-02T13:00:00Z');
const start = async (response: () => Promise<Response>) => {
  const calls: { url: string; init: RequestInit }[] = [];
  const agent = createCloudTask({
    taskId: 'trig_1',
    token: 'secret',
    now: () => NOW,
    fetch: async (url, init) => {
      calls.push({ url, init });
      return response();
    },
  });
  return { result: await agent.start('repair', 'k1'), calls };
};
const answer =
  (status: number, headers = {}) =>
  async () =>
    new Response('{}', { status, headers });

it('sends the kind and the key, and gives the address of the session', async () => {
  const url = 'https://claude.ai/code/session_1';
  const { result, calls } = await start(async () =>
    Response.json({ claude_code_session_url: url }),
  );
  expect(result).toEqual({ status: 'started', url });
  expect(calls).toHaveLength(1);
  expect(calls[0]?.url).toBe('https://api.anthropic.com/v1/claude_code/routines/trig_1/fire');
  expect(JSON.parse(String(calls[0]?.init.body))).toEqual({ text: 'repair k1' });
  expect(new Headers(calls[0]?.init.headers).get('authorization')).toBe('Bearer secret');
});

it('does not trust an address outside Claude', async () => {
  const claude_code_session_url = 'https://claude.ai.example.com/x';
  const { result } = await start(async () => Response.json({ claude_code_session_url }));
  expect(result).toEqual({ status: 'started', url: null });
});

it.each([
  ['600', '2026-01-02T13:10:00.000Z'],
  ['soon', null],
])('waits when there is no quota, with Retry-After: %s', async (header, expected) => {
  const { result } = await start(answer(429, { 'retry-after': header }));
  const resetsAt = expected && new Date(expected);
  expect(result).toEqual({ status: 'quota_exhausted', resetsAt });
});

it.each([401, 404, 400])('is unavailable with a %i', async (status) => {
  expect((await start(answer(status))).result).toEqual({ status: 'unavailable' });
});

it.each([
  answer(500),
  answer(504),
  async () => Promise.reject(new DOMException('', 'TimeoutError')),
])('does not know if a session exists after a lost answer', async (response) => {
  expect((await start(response)).result).toEqual({ status: 'unknown' });
});
