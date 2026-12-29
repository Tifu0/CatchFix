import { type Component, type ErrorEvent, parseErrorEvent, readBody } from '@catchfix/contracts';
import { sanitizeEvent } from '@catchfix/domain/sanitization';
import { createDelivery } from './delivery.ts';
import { describeError } from './event.ts';
import { type Counted, Throttle } from './throttle.ts';

const BROWSER_REPORTS_PER_MINUTE = 30;
const MAX_BROWSER_REPEAT_COUNT = 100;
const MINUTE_MS = 60_000;

export interface ReporterOptions {
  readonly endpoint: string | undefined;
  readonly apiKey: string | undefined;
  /** Full SHA of the deployed commit. */
  readonly commit: string | undefined;
  readonly environment: string | undefined;
  /** Whether the request has a valid session. It must verify it, not only look for a cookie. */
  readonly isAuthenticated?: (headers: Headers) => boolean | Promise<boolean>;
}

/** What Next.js passes to `onRequestError`. Only the headers are read, to look for a session. */
export interface FailedRequest {
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
}

export interface ErrorReporter {
  /** For `instrumentation.ts`. */
  readonly onRequestError: (error: unknown, request: FailedRequest) => Promise<void>;
  /** The `POST` of the route that receives browser errors. */
  readonly handleBrowserReport: (request: Request) => Promise<Response>;
}

export function createErrorReporter(options: ReporterOptions): ErrorReporter {
  const wrong = findWrongSetting(options);
  if (wrong) {
    // biome-ignore lint/suspicious/noConsole: the only sign that errors are not being reported.
    console.warn(`CatchFix is off: the setting ${wrong} is missing or not valid`);
    return { onRequestError: async () => {}, handleBrowserReport: async () => respond(204) };
  }

  const deliver = createDelivery(options.endpoint ?? '', options.apiKey ?? '');
  const throttle = new Throttle();
  const allowBrowserReport = createMinuteLimit(BROWSER_REPORTS_PER_MINUTE);

  /** Gives `null` if the result breaks the contract, which only a forged browser report can do. */
  const complete = (component: Component, error: Counted): ErrorEvent | null => {
    const event = {
      ...error,
      schemaVersion: 1,
      eventId: crypto.randomUUID(),
      component,
      environment: options.environment,
      commit: options.commit,
      occurredAt: new Date().toISOString(),
      authenticated: false,
    };
    const parsed = parseErrorEvent(JSON.stringify(event));
    return parsed.ok ? sanitizeEvent(parsed.event) : null;
  };

  const send = async (event: ErrorEvent, readHeaders: () => Headers) =>
    deliver({ ...event, authenticated: await hasSession(options, readHeaders) });

  return {
    async onRequestError(error, request) {
      try {
        const counted = throttle.admit(describeError(error), Date.now());
        const event = counted && complete('web-server', counted);
        if (event) await send(event, () => toHeaders(request.headers));
      } catch {
        // Reporting an error must not cause another one.
      }
    },

    async handleBrowserReport(request) {
      if (!isSameOrigin(request)) return respond(403);
      if (!allowBrowserReport(Date.now())) return respond(429);
      const body = await readBody(request).catch(() => '');
      if (body === null) return respond(413);
      const report = pickReport(body);
      const event = report && complete('browser', report);
      if (!event) return respond(400);
      await send(event, () => request.headers);
      return respond(204);
    },
  };
}

const respond = (status: number) => new Response(null, { status });

function findWrongSetting(options: ReporterOptions): string | null {
  if (!isSafeEndpoint(options.endpoint ?? '')) return 'endpoint';
  if (!/^cfx_[A-Za-z0-9_-]{43}$/.test(options.apiKey ?? '')) return 'apiKey';
  if (!/^[0-9a-f]{40}$/.test(options.commit ?? '')) return 'commit';
  const environments = ['production', 'preview', 'development'];
  return environments.includes(options.environment ?? '') ? null : 'environment';
}

function isSafeEndpoint(endpoint: string): boolean {
  if (!URL.canParse(endpoint)) return false;
  const { protocol, hostname } = new URL(endpoint);
  const isLocal = ['localhost', '127.0.0.1', '[::1]'].includes(hostname);
  return protocol === 'https:' || (protocol === 'http:' && isLocal);
}

function isSameOrigin(request: Request): boolean {
  const origin = request.headers.get('origin') ?? '';
  return URL.canParse(origin) && new URL(origin).host === request.headers.get('host');
}

/** Copies only what the browser may decide. The contract checks the values afterwards. */
function pickReport(body: string): Counted | null {
  try {
    const { errorType, message, frames, repeatCount } = JSON.parse(body);
    return {
      errorType,
      message,
      frames,
      repeatCount: Math.min(repeatCount, MAX_BROWSER_REPEAT_COUNT),
    };
  } catch {
    return null;
  }
}

async function hasSession(
  { isAuthenticated }: ReporterOptions,
  readHeaders: () => Headers,
): Promise<boolean> {
  try {
    return (await isAuthenticated?.(readHeaders())) === true;
  } catch {
    return false;
  }
}

function toHeaders(headers: FailedRequest['headers']): Headers {
  const entries = Object.entries(headers).map(([name, value]) => [name, String(value ?? '')]);
  return new Headers(entries as [string, string][]);
}

function createMinuteLimit(limit: number): (now: number) => boolean {
  let startedAt = 0;
  let count = 0;
  return (now) => {
    if (now - startedAt >= MINUTE_MS) {
      startedAt = now;
      count = 0;
    }
    count += 1;
    return count <= limit;
  };
}
