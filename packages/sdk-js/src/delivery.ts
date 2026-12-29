import type { ErrorEvent } from '@catchfix/contracts';

const TIMEOUT_MS = 3_000;
const DEFAULT_SILENCE_SECONDS = 60;
const MAX_SILENCE_SECONDS = 3_600;

/** Sends events to the ingest API. The returned function never rejects. */
export function createDelivery(endpoint: string, apiKey: string) {
  const url = `${endpoint.replace(/\/+$/, '')}/api/v1/events`;
  const headers = { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' };
  let quietUntil = 0;

  const attempt = async (body: string): Promise<Response | null> => {
    try {
      return await fetch(url, {
        method: 'POST',
        headers,
        body,
        cache: 'no-store',
        // Following a redirect would hand the key to another host.
        redirect: 'manual',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      return null;
    }
  };

  return async (event: ErrorEvent): Promise<void> => {
    if (Date.now() < quietUntil) return;
    const body = JSON.stringify(event);
    let response = await attempt(body);
    if (response === null || response.status >= 500) response = await attempt(body);
    if (response?.status === 429) quietUntil = Date.now() + readSilence(response) * 1_000;
  };
}

function readSilence(response: Response): number {
  const seconds = Number(response.headers.get('retry-after'));
  return seconds > 0 ? Math.min(seconds, MAX_SILENCE_SECONDS) : DEFAULT_SILENCE_SECONDS;
}
