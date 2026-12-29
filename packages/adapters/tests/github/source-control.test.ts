import { generateKeyPairSync, verify } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createGitHubSourceControl } from '../../src/github/source-control.ts';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const PEM = privateKey.export({ type: 'pkcs1', format: 'pem' }).toString();
const API = 'https://api.github.com';
const A = 'a'.repeat(40);
const B = 'b'.repeat(40);

let now: number;
let calls: { url: string; init: RequestInit }[];
let status: string | null;

const github = async (url: string, init: RequestInit) => {
  calls.push({ url, init });
  if (url.endsWith('/installation')) return Response.json({ id: 9 });
  if (url.endsWith('/access_tokens')) {
    const expiresAt = new Date(now + 3_600_000).toISOString();
    return Response.json({ token: 'installation-token', expires_at: expiresAt }, { status: 201 });
  }
  return status ? Response.json({ status }) : new Response('{}', { status: 404 });
};
const create = (options: Partial<Parameters<typeof createGitHubSourceControl>[0]> = {}) =>
  createGitHubSourceControl({
    clientId: 'client',
    privateKey: PEM,
    findRepository: async (project) => (project === 'shop' ? 'acme/shop' : null),
    fetch: github,
    now: () => now,
    ...options,
  });
const pair = { ancestor: A, descendant: B };

beforeEach(() => {
  now = Date.parse('2026-01-02T03:04:05Z');
  calls = [];
  status = 'ahead';
});

describe('GitHub', () => {
  it.each([
    ['ahead', 'yes'],
    ['identical', 'yes'],
    ['behind', 'no'],
    ['diverged', 'no'],
    ['something new', 'unknown'],
    [null, 'unknown'],
  ])('understands %s as %s', async (answer, expected) => {
    status = answer;
    expect(await create().containsCommit('shop', pair)).toBe(expected);
    expect(calls.at(-1)?.url).toContain(`${API}/repos/acme/shop/compare/${A}...${B}?`);
  });

  it('identifies itself with a short-lived signature', async () => {
    await create().containsCommit('shop', pair);
    const header = new Headers(calls[0]?.init.headers).get('authorization') ?? '';
    const [head = '', body = '', signature = ''] = header.replace('Bearer ', '').split('.');
    const read = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString());
    expect(read(head)).toEqual({ alg: 'RS256', typ: 'JWT' });
    expect(read(body)).toEqual({ iss: 'client', iat: now / 1000 - 60, exp: now / 1000 + 300 });
    const signed = Buffer.from(`${head}.${body}`);
    expect(verify('sha256', signed, publicKey, Buffer.from(signature, 'base64url'))).toBe(true);
  });

  it('asks for a token that can only read that repository, and reuses it', async () => {
    const sourceControl = create();
    await sourceControl.containsCommit('shop', pair);
    await sourceControl.containsCommit('shop', { ancestor: B, descendant: A });
    expect(calls).toHaveLength(4);
    expect(calls[1]?.url).toBe(`${API}/app/installations/9/access_tokens`);
    expect(JSON.parse(String(calls[1]?.init.body))).toEqual({
      repositories: ['shop'],
      permissions: { contents: 'read' },
    });
    expect(new Headers(calls[3]?.init.headers).get('authorization')).toBe(
      'Bearer installation-token',
    );
    now += 3_600_000;
    await sourceControl.containsCommit('shop', { ancestor: B, descendant: 'c'.repeat(40) });
    expect(calls).toHaveLength(7);
  });

  it('remembers yes and no, but not unknown', async () => {
    const sourceControl = create();
    status = null;
    await sourceControl.containsCommit('shop', pair);
    status = 'behind';
    expect(await sourceControl.containsCommit('shop', pair)).toBe('no');
    const asked = calls.length;
    expect(await sourceControl.containsCommit('shop', pair)).toBe('no');
    expect(calls).toHaveLength(asked);
  });

  it('asks nothing for a project without a repository', async () => {
    expect(await create().containsCommit('blog', pair)).toBe('unknown');
    expect(calls).toEqual([]);
  });

  it('accepts a key in one line', async () => {
    const sourceControl = create({ privateKey: PEM.replaceAll('\n', '\\n') });
    expect(await sourceControl.containsCommit('shop', pair)).toBe('yes');
  });

  it('answers unknown when anything fails', async () => {
    for (const options of [
      { privateKey: 'not a key' },
      { fetch: async () => Promise.reject(new Error('offline')) },
      { fetch: async () => new Response('{}', { status: 401 }) },
    ]) {
      expect(await create(options).containsCommit('shop', pair)).toBe('unknown');
    }
  });

  it('gives all its requests 3 seconds in total', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    await create().containsCommit('shop', pair);
    expect(timeout.mock.calls).toEqual([[3_000]]);
    expect(new Set(calls.map((call) => call.init.signal)).size).toBe(1);
  });
});
