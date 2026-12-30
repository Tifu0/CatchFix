import type { Description as ErrorDescription } from './event.ts';

const WINDOW_MS = 60_000;
const MAX_TRACKED = 200;
const MAX_REPEAT_COUNT = 10_000;
const KEY_FRAMES = 3;

/** `path` is only known in the browser. */
type Description = ErrorDescription & { readonly path?: string };

interface Window {
  endsAt: number;
  pending: number;
  last: Description;
}

export interface Counted extends Description {
  readonly repeatCount: number;
}

/** Lets the first of several equal errors through and counts the rest. */
export class Throttle {
  readonly #windows = new Map<string, Window>();

  /** Gives `null` if the error was only counted. */
  admit(error: Description, now: number): Counted | null {
    const key = identify(error);
    const window = this.#windows.get(key);
    if (window && now < window.endsAt) {
      window.pending += 1;
      window.last = error;
      return null;
    }
    this.#windows.delete(key);
    if (this.#windows.size >= MAX_TRACKED) this.#forgetEnded(now);
    if (this.#windows.size < MAX_TRACKED) {
      this.#windows.set(key, { endsAt: now + WINDOW_MS, pending: 0, last: error });
    }
    return withCount(error, 1 + (window?.pending ?? 0));
  }

  /** Takes every pending count. */
  drain(): Counted[] {
    const pending = [...this.#windows.values()].filter((window) => window.pending > 0);
    return pending.map((window) => {
      const counted = withCount(window.last, window.pending);
      window.pending = 0;
      return counted;
    });
  }

  #forgetEnded(now: number): void {
    for (const [key, window] of this.#windows) {
      if (now >= window.endsAt) this.#windows.delete(key);
    }
  }
}

const withCount = (error: Description, count: number): Counted => ({
  ...error,
  repeatCount: Math.min(count, MAX_REPEAT_COUNT),
});

function identify({ errorType, frames }: Description): string {
  const own = frames.filter((frame) => frame.inApp);
  const places = (own.length > 0 ? own : frames)
    .slice(0, KEY_FRAMES)
    .map((frame) => [frame.file, frame.function, frame.line, frame.column]);
  return JSON.stringify([errorType, places]);
}
