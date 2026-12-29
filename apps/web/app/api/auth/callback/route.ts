import { finishLogin } from '../../../../src/auth/github-login.ts';
import { readSettings } from '../../../../src/auth/settings.ts';

export async function GET(request: Request): Promise<Response> {
  const settings = readSettings(process.env);
  if (!settings) return Response.redirect(new URL('/login', request.url));
  return finishLogin(request, settings, { fetch, now: new Date() });
}
