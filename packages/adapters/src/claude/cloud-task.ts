import type { CodingAgent } from '@catchfix/domain';

const API = 'https://api.anthropic.com/v1/claude_code/routines';
const SESSIONS = 'https://claude.ai/';

export interface CloudTaskOptions {
  readonly taskId: string;
  readonly token: string;
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
  readonly now: () => number;
}

/** A cloud task of Claude Code, on the owner's subscription. Its saved prompt reads the text. */
export function createCloudTask({ taskId, token, fetch, now }: CloudTaskOptions): CodingAgent {
  return {
    async start(kind, key) {
      let response: Response;
      try {
        response = await fetch(`${API}/${encodeURIComponent(taskId)}/fire`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${token}`,
            'content-type': 'application/json',
            'anthropic-version': '2023-06-01',
            'anthropic-beta': 'experimental-cc-routine-2026-04-01',
          },
          body: JSON.stringify({ text: `${kind} ${key}` }),
          signal: AbortSignal.timeout(30_000),
        });
      } catch {
        return { status: 'unknown' };
      }
      if (response.status === 429) {
        const seconds = Number(response.headers.get('retry-after') ?? Number.NaN);
        const resetsAt = Number.isFinite(seconds) ? new Date(now() + seconds * 1_000) : null;
        return { status: 'quota_exhausted', resetsAt };
      }
      if (response.status >= 500) return { status: 'unknown' };
      if (!response.ok) return { status: 'unavailable' };
      const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
      const url = body['claude_code_session_url'];
      const isSession = typeof url === 'string' && url.startsWith(SESSIONS);
      return { status: 'started', url: isSession ? url : null };
    },
  };
}
