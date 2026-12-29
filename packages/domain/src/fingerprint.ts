import { createHash } from 'node:crypto';
import type { ErrorEvent, Frame } from '@catchfix/contracts';

const VERSION = 'v1';
const MAX_FRAMES = 3;

/** What the hash was built from. Only `app` launches the agent by itself (spec 005). */
export type FingerprintBasis = 'app' | 'library' | 'message' | 'untranslated';

export interface Fingerprint {
  readonly value: string;
  readonly basis: FingerprintBasis;
}

/** `event` must already be sanitized. `translated` matters only for browser events. */
export function fingerprint(
  projectId: string,
  event: ErrorEvent,
  { translated = false }: { readonly translated?: boolean } = {},
): Fingerprint {
  const { basis, parts } = selectInputs(event, translated);
  const input = [VERSION, projectId, event.component, event.errorType, basis, ...parts];
  const hash = createHash('sha256').update(JSON.stringify(input)).digest('hex');
  return { value: `${VERSION}:${hash}`, basis };
}

function selectInputs(
  { component, frames, message }: ErrorEvent,
  translated: boolean,
): { basis: FingerprintBasis; parts: readonly unknown[] } {
  if (frames.length === 0) return { basis: 'message', parts: [message] };
  if (component === 'browser' && !translated) return { basis: 'untranslated', parts: [message] };
  const own = frames.filter((frame) => frame.inApp);
  if (own.length > 0) return { basis: 'app', parts: identify(own) };
  return { basis: 'library', parts: [...identify(frames), message] };
}

function identify(frames: readonly Frame[]): [string, string | null][] {
  return frames
    .filter((frame, index) => {
      const previous = frames[index - 1];
      return previous?.file !== frame.file || previous.function !== frame.function;
    })
    .slice(0, MAX_FRAMES)
    .map((frame) => [frame.file, frame.function]);
}
