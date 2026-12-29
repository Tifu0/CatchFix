import { createHash, randomBytes } from 'node:crypto';
import { createSession, type PanelUser, SESSION_COOKIE, SESSION_SECONDS } from './session.ts';
import type { PanelSettings } from './settings.ts';

const LOGIN_COOKIE = '__Host-login';
const LOGIN_SECONDS = 600;
const TIMEOUT_MS = 8_000;

export type LoginError = 'failed' | 'not_allowed';

export interface LoginDependencies {
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
  readonly now: Date;
}

/** GitHub returns to the callback address registered in the App, so none is sent. */
export function startLogin({ clientId }: PanelSettings): Response {
  const state = randomBytes(32).toString('base64url');
  const verifier = randomBytes(32).toString('base64url');
  const url = new URL('https://github.com/login/oauth/authorize');
  url.search = new URLSearchParams({
    client_id: clientId,
    state,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    allow_signup: 'false',
  }).toString();
  return redirect(url.href, [toCookie(LOGIN_COOKIE, `${state}.${verifier}`, LOGIN_SECONDS)]);
}

export async function finishLogin(
  request: Request,
  settings: PanelSettings,
  { fetch, now }: LoginDependencies,
): Promise<Response> {
  const fail = (error: LoginError) => redirect(`/login?error=${error}`, [clear(LOGIN_COOKIE)]);
  const { searchParams } = new URL(request.url);
  const [state, verifier] = readCookie(request, LOGIN_COOKIE).split('.');
  const code = searchParams.get('code');
  if (!state || !verifier || !code || searchParams.get('state') !== state) return fail('failed');

  let user: PanelUser;
  try {
    user = await identify(settings, code, verifier, fetch);
  } catch {
    return fail('failed');
  }
  if (!settings.allowedIds.has(user.id)) return fail('not_allowed');
  const session = createSession(settings, user, now);
  return redirect('/', [clear(LOGIN_COOKIE), toCookie(SESSION_COOKIE, session, SESSION_SECONDS)]);
}

export const finishSession = (): Response => redirect('/login', [clear(SESSION_COOKIE)]);

/** The token only lives inside this function. */
async function identify(
  { clientId, clientSecret }: PanelSettings,
  code: string,
  verifier: string,
  fetch: LoginDependencies['fetch'],
): Promise<PanelUser> {
  const token = await fetch('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify({
      client_id: clientId,
      client_secret: clientSecret,
      code,
      code_verifier: verifier,
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const { access_token: accessToken } = await token.json();
  if (typeof accessToken !== 'string') throw new Error('no token');

  const answer = await fetch('https://api.github.com/user', {
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${accessToken}`,
      'user-agent': 'catchfix',
    },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const { id, login } = await answer.json();
  if (!Number.isSafeInteger(id) || typeof login !== 'string') throw new Error('no user');
  return { id: String(id), login };
}

function readCookie(request: Request, name: string): string {
  const cookies = (request.headers.get('cookie') ?? '').split(/; */);
  return cookies.find((cookie) => cookie.startsWith(`${name}=`))?.slice(name.length + 1) ?? '';
}

const toCookie = (name: string, value: string, seconds: number) =>
  `${name}=${value}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${seconds}`;

const clear = (name: string) => toCookie(name, '', 0);

function redirect(location: string, cookies: readonly string[]): Response {
  const headers = new Headers({ location, 'cache-control': 'no-store' });
  for (const cookie of cookies) headers.append('set-cookie', cookie);
  return new Response(null, { status: 302, headers });
}
