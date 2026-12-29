import { createHmac, timingSafeEqual } from 'node:crypto';
import type { PanelSettings } from './settings.ts';

export const SESSION_COOKIE = '__Host-session';
export const SESSION_SECONDS = 7 * 86_400;

export interface PanelUser {
  readonly id: string;
  readonly login: string;
}

/** The value of the session cookie: the content and its signature. */
export function createSession(settings: PanelSettings, user: PanelUser, now: Date): string {
  const expiresAt = now.getTime() + SESSION_SECONDS * 1_000;
  const content = Buffer.from(JSON.stringify({ ...user, expiresAt })).toString('base64url');
  return `${content}.${sign(settings, content).toString('base64url')}`;
}

export function readSession(
  settings: PanelSettings,
  cookie: string | undefined,
  now: Date,
): PanelUser | null {
  const [content = '', signature = '', ...rest] = (cookie ?? '').split('.');
  const expected = sign(settings, content);
  const given = Buffer.from(signature, 'base64url');
  if (rest.length > 0 || given.toString('base64url') !== signature) return null;
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  // Signed by us, so its shape is known.
  const { id, login, expiresAt } = JSON.parse(Buffer.from(content, 'base64url').toString());
  return now.getTime() < expiresAt && settings.allowedIds.has(id) ? { id, login } : null;
}

const sign = ({ sessionSecret }: PanelSettings, content: string) =>
  createHmac('sha256', sessionSecret).update(content).digest();
