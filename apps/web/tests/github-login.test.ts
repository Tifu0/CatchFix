import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { finishLogin, startLogin } from '../src/auth/github-login.ts';
import { readSession } from '../src/auth/session.ts';
import type { PanelSettings } from '../src/auth/settings.ts';

const NOW = new Date('2026-01-02T03:04:05Z');
const settings: PanelSettings = {
  clientId: 'client',
  clientSecret: 'client-secret',
  allowedIds: new Set(['42']),
  sessionSecret: 's'.repeat(32),
};

let calls: { url: string; init: RequestInit }[];
let answers: Record<string, unknown>;

beforeEach(() => {
  calls = [];
  answers = {
    'https://github.com/login/oauth/access_token': { access_token: 'user-token' },
    'https://api.github.com/user': { id: 42, login: 'jane' },
  };
});

const github = async (url: string, init: RequestInit) => {
  calls.push({ url, init });
  const answer = answers[url];
  return answer ? Response.json(answer) : new Response('down', { status: 500 });
};

const readCookie = (response: Response, name: string) => {
  const header = response.headers.getSetCookie().find((cookie) => cookie.startsWith(`${name}=`));
  return { header, value: header?.slice(name.length + 1).split(';')[0] };
};

function start() {
  const response = startLogin(settings);
  const target = new URL(response.headers.get('location') ?? '');
  return { response, target, cookie: readCookie(response, '__Host-login') };
}

const finish = (query: string, cookie: string | undefined) =>
  finishLogin(
    new Request(`https://catchfix.example/api/auth/callback?${query}`, {
      headers: cookie === undefined ? {} : { cookie: `other=1; __Host-login=${cookie}` },
    }),
    settings,
    { fetch: github, now: NOW },
  );

describe('signing in', () => {
  it('sends the browser to GitHub with a state and PKCE, asking for no permissions', () => {
    const { response, target, cookie } = start();
    expect(response.status).toBe(302);
    expect(target.origin + target.pathname).toBe('https://github.com/login/oauth/authorize');
    expect([...target.searchParams.keys()].toSorted()).toEqual([
      'allow_signup',
      'client_id',
      'code_challenge',
      'code_challenge_method',
      'state',
    ]);
    expect(cookie.header).toMatch(/; HttpOnly; Secure; SameSite=Lax; Path=\/; Max-Age=600$/i);
    expect(start().target.searchParams.get('state')).not.toBe(target.searchParams.get('state'));
  });

  it('opens a session for someone in the list, and forgets the token', async () => {
    const { target, cookie } = start();
    const response = await finish(
      `code=abc&state=${target.searchParams.get('state')}`,
      cookie.value,
    );
    expect(response.headers.get('location')).toBe('/');
    const session = readCookie(response, '__Host-session');
    expect(readSession(settings, session.value, NOW)).toEqual({ id: '42', login: 'jane' });
    expect(session.header).toMatch(/; HttpOnly; Secure; SameSite=Lax; Path=\/; Max-Age=604800$/i);
    expect(readCookie(response, '__Host-login').header).toMatch(/Max-Age=0$/i);
    expect(response.headers.getSetCookie().join()).not.toContain('user-token');

    const sent = JSON.parse(String(calls[0]?.init.body));
    expect(sent).toMatchObject({
      client_id: 'client',
      client_secret: 'client-secret',
      code: 'abc',
    });
    const challenge = createHash('sha256').update(sent.code_verifier).digest('base64url');
    expect(challenge).toBe(target.searchParams.get('code_challenge'));
    expect(calls[1]?.init.headers).toMatchObject({ authorization: 'Bearer user-token' });
  });

  it('rejects someone who is not in the list, whatever their name', async () => {
    answers['https://api.github.com/user'] = { id: 7, login: '42' };
    const { target, cookie } = start();
    const response = await finish(
      `code=abc&state=${target.searchParams.get('state')}`,
      cookie.value,
    );
    expect(response.headers.get('location')).toBe('/login?error=not_allowed');
    expect(readCookie(response, '__Host-session').value).toBeUndefined();
  });

  it('asks GitHub nothing if the state is not the one of this browser', async () => {
    const { target, cookie } = start();
    const state = target.searchParams.get('state');
    for (const [query, value] of [
      [`code=abc&state=${start().target.searchParams.get('state')}`, cookie.value],
      ['code=abc', cookie.value],
      ['code=abc&state=', cookie.value],
      ['code=abc&state=', ''],
      [`state=${state}`, cookie.value],
      [`code=abc&state=${state}`, undefined],
    ] as const) {
      const response = await finish(query, value);
      expect(response.headers.get('location')).toBe('/login?error=failed');
    }
    expect(calls).toEqual([]);
  });

  it.each(['https://github.com/login/oauth/access_token', 'https://api.github.com/user'])(
    'gives a fixed code when %s fails',
    async (url) => {
      for (const answer of [undefined, { error: 'bad <script>' }]) {
        answers[url] = answer;
        const { target, cookie } = start();
        const state = target.searchParams.get('state');
        const response = await finish(`code=abc&state=${state}`, cookie.value);
        expect(response.headers.get('location')).toBe('/login?error=failed');
        expect(readCookie(response, '__Host-session').value).toBeUndefined();
      }
    },
  );
});
