import { describe, expect, it } from 'vitest';
import { createSession, readSession } from '../src/auth/session.ts';
import { type PanelSettings, readSettings } from '../src/auth/settings.ts';

const NOW = new Date('2026-01-02T03:04:05Z');
const DAY = 86_400_000;
const after = (ms: number) => new Date(NOW.getTime() + ms);
const settings: PanelSettings = {
  clientId: 'client',
  clientSecret: 'client-secret',
  allowedIds: new Set(['42']),
  sessionSecret: 's'.repeat(32),
};
const user = { id: '42', login: 'jane' };

describe('session', () => {
  it('recognises the user for 7 days', () => {
    const cookie = createSession(settings, user, NOW);
    expect(readSession(settings, cookie, after(7 * DAY - 1))).toEqual(user);
    expect(readSession(settings, cookie, after(7 * DAY))).toBeNull();
  });

  it('ends when the user leaves the list or the secret changes', () => {
    const cookie = createSession(settings, user, NOW);
    expect(readSession({ ...settings, allowedIds: new Set(['7']) }, cookie, NOW)).toBeNull();
    expect(readSession({ ...settings, sessionSecret: 't'.repeat(32) }, cookie, NOW)).toBeNull();
  });

  it('rejects any change', () => {
    const cookie = createSession({ ...settings, allowedIds: new Set(['7']) }, user, NOW);
    const [content = '', signature = ''] = cookie.split('.');
    const forged = Buffer.from(
      JSON.stringify({ id: '42', login: 'eve', expiresAt: after(DAY).getTime() }),
    ).toString('base64url');
    for (const value of [
      `${forged}.${signature}`,
      `${content}.`,
      content,
      `${content}.${signature}x`,
      `${content}.${signature.slice(0, -2)}`,
      `.${signature}`,
      '',
      undefined,
    ]) {
      expect(readSession(settings, value, NOW)).toBeNull();
    }
  });
});

describe('settings', () => {
  const environment = {
    GITHUB_APP_CLIENT_ID: 'client',
    GITHUB_APP_CLIENT_SECRET: 'client-secret',
    PANEL_ALLOWED_GITHUB_IDS: ' 42, 7 ',
    PANEL_SESSION_SECRET: 's'.repeat(32),
  };

  it('reads them', () => {
    expect(readSettings(environment)).toEqual({ ...settings, allowedIds: new Set(['42', '7']) });
  });

  it.each([
    ...Object.keys(environment).map((name) => [name, undefined] as const),
    ['PANEL_SESSION_SECRET', 'short'] as const,
    ['PANEL_ALLOWED_GITHUB_IDS', 'jane'] as const,
    ['PANEL_ALLOWED_GITHUB_IDS', ','] as const,
  ])('keeps the panel closed if %s is %j', (name, value) => {
    expect(readSettings({ ...environment, [name]: value })).toBeNull();
  });
});
