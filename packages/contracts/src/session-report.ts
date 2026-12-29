import { z } from 'zod';

export const MAX_REPORT_TEXT = 10_000;
const testNames = z.array(z.string().max(500)).max(500);

const signalSchema = z.object({
  event: z.enum(['Stop', 'StopFailure']),
  error: z.string().nullable(),
  message: z.string().nullable(),
});

const repairResultSchema = z.object({
  outcome: z.enum(['fixed', 'not_reproduced', 'gave_up']),
  diagnosis: z.string().transform((text) => text.slice(0, MAX_REPORT_TEXT)),
});

const verificationResultSchema = z.object({
  withoutFix: z.object({ passed: z.boolean(), errorType: z.string().max(200).nullable() }),
  withFix: z.object({ passed: z.boolean() }),
  suite: z.object({ failed: testNames, failedWithoutPatch: testNames }),
});

/** How the session ended, written by a hook. */
export type Signal = z.infer<typeof signalSchema>;
export type RepairResult = z.infer<typeof repairResultSchema>;
export type VerificationResult = z.infer<typeof verificationResultSchema>;

/** The three come from a session, so they are untrusted. Anything unexpected gives `null`. */
export const parseSignal = (text: string | null) => parse(signalSchema, text);
export const parseRepairResult = (text: string | null) => parse(repairResultSchema, text);
export const parseVerificationResult = (text: string | null) =>
  parse(verificationResultSchema, text);

function parse<T>(schema: z.ZodType<T>, text: string | null): T | null {
  if (text === null) return null;
  try {
    return schema.safeParse(JSON.parse(text)).data ?? null;
  } catch {
    return null;
  }
}
