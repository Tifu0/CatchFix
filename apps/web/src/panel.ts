import type { PanelStore } from '@catchfix/domain';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { type PanelUser, readSession, SESSION_COOKIE } from './auth/session.ts';
import { readSettings } from './auth/settings.ts';
import { getPanelStore } from './services.ts';

/** The only way to the data. Without a session it goes to the sign-in page and never returns. */
export async function openPanel(): Promise<{ user: PanelUser; store: PanelStore }> {
  const settings = readSettings(process.env);
  const cookie = (await cookies()).get(SESSION_COOKIE)?.value;
  const user = settings && readSession(settings, cookie, new Date());
  if (!user) redirect('/login');
  return { user, store: getPanelStore() };
}
