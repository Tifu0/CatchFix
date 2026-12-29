import { startLogin } from '../../../../src/auth/github-login.ts';
import { readSettings } from '../../../../src/auth/settings.ts';

export const dynamic = 'force-dynamic';

export function GET(request: Request): Response {
  const settings = readSettings(process.env);
  return settings ? startLogin(settings) : Response.redirect(new URL('/login', request.url));
}
