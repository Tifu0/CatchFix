import { createHash, timingSafeEqual } from 'node:crypto';

export interface CleanUpDependencies {
  readonly secret: string | undefined;
  readonly cleanUp: () => Promise<void>;
}

export async function handleCleanUp(
  request: Request,
  { secret, cleanUp }: CleanUpDependencies,
): Promise<Response> {
  const given = request.headers.get('authorization') ?? '';
  if (!secret || !isEqual(given, `Bearer ${secret}`)) return new Response(null, { status: 401 });
  try {
    await cleanUp();
    return new Response(null, { status: 204 });
  } catch {
    return new Response(null, { status: 503 });
  }
}

/** Compares hashes, so that neither the time nor the length says anything about the secret. */
function isEqual(a: string, b: string): boolean {
  const hash = (text: string) => createHash('sha256').update(text).digest();
  return timingSafeEqual(hash(a), hash(b));
}
