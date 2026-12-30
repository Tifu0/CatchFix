import { describeError, isError, readFrames } from './event.ts';
import { type Counted, Throttle } from './throttle.ts';

const MAX_REPORTS_PER_PAGE = 20;
const EXTENSION = /^[a-z-]+-extension:/;

export interface BrowserOptions {
  /** Path of the project's own route, the one that calls `handleBrowserReport`. */
  readonly route?: string;
}

const throttle = new Throttle();
const seen = new WeakSet<Error>();
let route: string | null = null;
let remaining = MAX_REPORTS_PER_PAGE;

/** For `instrumentation-client.ts`. */
export function startErrorReporting(options: BrowserOptions = {}): void {
  if (route !== null) return;
  route = options.route ?? '/api/catchfix';
  window.addEventListener('error', ({ error }) => {
    if (isError(error)) captureException(error);
  });
  window.addEventListener('unhandledrejection', ({ reason }) => captureException(reason));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') throttle.drain().forEach(send);
  });
}

/** For errors that an error boundary caught. It never raises. */
export function captureException(error: unknown): void {
  if (route === null) return;
  try {
    if (isError(error)) {
      if (seen.has(error) || !isWorthReporting(error)) return;
      seen.add(error);
    }
    const counted = throttle.admit(
      { ...describeError(error), path: location.pathname },
      Date.now(),
    );
    if (counted) send(counted);
  } catch {
    // Reporting an error must not cause another one.
  }
}

function isWorthReporting(error: Error): boolean {
  // Next.js marks its control flow and the errors that the server already reported.
  if ('digest' in error) return false;
  return !EXTENSION.test(readFrames(error)[0]?.file ?? '');
}

function send({ errorType, message, frames, repeatCount, path }: Counted): void {
  if (route === null || remaining <= 0) return;
  remaining -= 1;
  const body = JSON.stringify({ errorType, message, frames, repeatCount, path });
  // `keepalive` lets the request outlive the page.
  fetch(route, { method: 'POST', body, keepalive: true }).catch(() => {});
}
