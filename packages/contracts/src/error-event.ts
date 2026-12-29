import { z } from 'zod';

export const MAX_BODY_BYTES = 65_536;

const MAX_ISSUES = 20;

const frameSchema = z.strictObject({
  file: z
    .string()
    .max(300)
    .regex(/^(?!\/)[A-Za-z0-9_.\-$+~()[\]@/]+$/)
    .refine((file) => !file.split('/').includes('..')),
  function: z
    .string()
    .max(200)
    .regex(/^[A-Za-z0-9_$.<>#]+$/)
    .nullable(),
  line: z.int().min(1).nullable(),
  column: z.int().min(1).nullable(),
  inApp: z.boolean(),
});

export const errorEventSchema = z.strictObject({
  schemaVersion: z.literal(1),
  eventId: z.uuid(),
  component: z.enum(['backend', 'web-server', 'browser']),
  errorType: z
    .string()
    .max(200)
    .regex(/^[A-Za-z_$][A-Za-z0-9_$.]*$/),
  message: z.string().max(1000),
  /** Index 0 is the frame that raised. */
  frames: z.array(frameSchema).max(50),
  environment: z.enum(['production', 'preview', 'development']),
  commit: z.string().regex(/^[0-9a-f]{40}$/),
  occurredAt: z.iso.datetime(),
  repeatCount: z.int().min(1).max(10_000),
  authenticated: z.boolean(),
});

export type ErrorEvent = z.infer<typeof errorEventSchema>;
export type Frame = ErrorEvent['frames'][number];
export type Component = ErrorEvent['component'];
export type Environment = ErrorEvent['environment'];

export interface Issue {
  readonly path: string;
  readonly rule: string;
}

export type ParseResult =
  | { readonly ok: true; readonly event: ErrorEvent }
  | {
      readonly ok: false;
      readonly reason: 'too_large' | 'invalid_json' | 'unsupported_version' | 'invalid_event';
      readonly issues: readonly Issue[];
    };

const reject = (
  reason: Exclude<ParseResult, { ok: true }>['reason'],
  issues: readonly Issue[] = [],
): ParseResult => ({ ok: false, reason, issues });

export function parseErrorEvent(body: string): ParseResult {
  if (body.length > MAX_BODY_BYTES || new TextEncoder().encode(body).length > MAX_BODY_BYTES) {
    return reject('too_large');
  }
  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch {
    return reject('invalid_json');
  }
  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    return reject('invalid_event');
  }
  if (!('schemaVersion' in data) || data.schemaVersion !== 1) return reject('unsupported_version');

  const result = errorEventSchema.safeParse(data);
  if (result.success) return { ok: true, event: result.data };
  // Zod messages can quote the input, and an unknown key is itself input. Only our own field names
  // and the rule leave this function.
  const issues = result.error.issues
    .slice(0, MAX_ISSUES)
    .map(({ path, code }) => ({ path: path.join('.'), rule: code }));
  return reject('invalid_event', issues);
}
