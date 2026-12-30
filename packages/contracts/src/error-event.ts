import { z } from 'zod';

export const MAX_BODY_BYTES = 65_536;

const MAX_ISSUES = 20;

export const commitSchema = z.string().regex(/^[0-9a-f]{40}$/);
export const fileSchema = z
  .string()
  .max(300)
  .regex(/^(?!\/)[A-Za-z0-9_.\-$+~()[\]@/]+$/)
  .refine((file) => !file.split('/').includes('..'));
export const functionSchema = z
  .string()
  .max(200)
  .regex(/^[A-Za-z0-9_$.<>#]+$/);
/** A route of the project's code. Never the address that a person visited. */
export const pageSchema = z
  .string()
  .max(200)
  .regex(/^\/(?:[A-Za-z0-9_.\-~[\]]+(?:\/[A-Za-z0-9_.\-~[\]]+)*)?$/);

const frameSchema = z.strictObject({
  file: fileSchema,
  function: functionSchema.nullable(),
  line: z.int().min(1).nullable(),
  column: z.int().min(1).nullable(),
  inApp: z.boolean(),
});

export const errorEventSchema = z.strictObject({
  schemaVersion: z.literal(2),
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
  commit: commitSchema,
  occurredAt: z.iso.datetime(),
  repeatCount: z.int().min(1).max(10_000),
  page: pageSchema.nullable(),
  authenticated: z.boolean(),
});

const firstVersionSchema = errorEventSchema
  .omit({ page: true })
  .extend({ schemaVersion: z.literal(1) });

export type ErrorEvent = z.infer<typeof errorEventSchema>;
export type Frame = ErrorEvent['frames'][number];
export type Component = ErrorEvent['component'];
export type Environment = ErrorEvent['environment'];

export interface Issue {
  readonly path: string;
  readonly rule: string;
}

export interface Rejection<Reason extends string> {
  readonly ok: false;
  readonly reason: Reason;
  readonly issues: readonly Issue[];
}

export type ParseResult =
  | { readonly ok: true; readonly event: ErrorEvent }
  | Rejection<'too_large' | 'invalid_json' | 'unsupported_version' | 'invalid_event'>;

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
  const version = 'schemaVersion' in data ? data.schemaVersion : null;
  if (version === 1) {
    const old = firstVersionSchema.safeParse(data);
    if (old.success) return { ok: true, event: { ...old.data, schemaVersion: 2, page: null } };
    return reject('invalid_event', describeIssues(old.error));
  }
  if (version !== 2) return reject('unsupported_version');

  const result = errorEventSchema.safeParse(data);
  if (result.success) return { ok: true, event: result.data };
  return reject('invalid_event', describeIssues(result.error));
}

/** Zod messages can quote the input, and an unknown key is itself input. Only our own field names and
 * the rule leave this function. */
export const describeIssues = (error: z.ZodError): Issue[] =>
  error.issues.slice(0, MAX_ISSUES).map(({ path, code }) => ({ path: path.join('.'), rule: code }));
