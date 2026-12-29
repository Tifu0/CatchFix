import { parseRepairResult, parseSignal } from '@catchfix/contracts';
import type { SkippedOutcome } from './agent-chain.ts';
import type { SessionReport } from './ports.ts';

const QUOTA_MESSAGE = /\bhit your\b.*\blimit\b/i;
/** Only the short form. Another one gives no time, which is safer than a wrong one. */
const RESET_TIME = /\bresets (1[0-2]|[1-9])(?::([0-5]\d))?(am|pm) \(UTC\)/i;
const DAY_MS = 24 * 60 * 60_000;

/** Why the agent could not finish its work, or `null` if it did. */
export function readFailure({ signal }: SessionReport, now: Date): SkippedOutcome | null {
  const parsed = parseSignal(signal);
  if (parsed?.event !== 'StopFailure') return null;
  const message = parsed.message ?? '';
  if (parsed.error !== 'rate_limit' || !QUOTA_MESSAGE.test(message)) return { type: 'unavailable' };
  return { type: 'quota_exhausted', resetsAt: readResetTime(message, now) };
}

export type RepairOutcome =
  | { readonly type: 'patch'; readonly commit: string; readonly diagnosis: string }
  | {
      readonly type: 'no_solution';
      readonly notReproduced: boolean;
      readonly diagnosis: string;
    };

export function readRepair({ result, commit }: SessionReport): RepairOutcome {
  const parsed = parseRepairResult(result);
  if (!parsed) {
    const diagnosis = 'La sesión terminó sin dejar un resultado válido.';
    return { type: 'no_solution', notReproduced: false, diagnosis };
  }
  const { outcome, diagnosis } = parsed;
  return outcome === 'fixed'
    ? { type: 'patch', commit, diagnosis }
    : { type: 'no_solution', notReproduced: outcome === 'not_reproduced', diagnosis };
}

/** The next time that the clock shows the hour of the message. */
function readResetTime(message: string, now: Date): Date | null {
  const [, hour, minute = '0', half] = RESET_TIME.exec(message) ?? [];
  if (!hour || !half) return null;
  const hours = (Number(hour) % 12) + (half.toLowerCase() === 'pm' ? 12 : 0);
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const reset = today + (hours * 60 + Number(minute)) * 60_000;
  return new Date(reset > now.getTime() ? reset : reset + DAY_MS);
}
