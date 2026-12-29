import { z } from 'zod';
import {
  commitSchema,
  describeIssues,
  fileSchema,
  functionSchema,
  type Rejection,
} from './error-event.ts';

export const MAX_SOURCE_MAP_BYTES = 4_000_000;

const line = z.int().min(1);
const column = z.int().min(0);

const sourceMapFileSchema = z.strictObject({
  file: fileSchema.regex(/^(?:_next\/static|\.next\/server)\//),
  sources: z
    .array(
      z.strictObject({
        path: fileSchema,
        /** Name, first line and column, last line and column. An outer function goes first. */
        scopes: z.array(z.tuple([functionSchema, line, column, line, column])).max(20_000),
      }),
    )
    .max(5_000),
  mappings: z.string().regex(/^[A-Za-z0-9+/,;]*$/),
});

const sourceMapUploadSchema = z.strictObject({
  schemaVersion: z.literal(1),
  commit: commitSchema,
  files: z.array(sourceMapFileSchema).min(1).max(1_000),
});

export type SourceMapFile = z.infer<typeof sourceMapFileSchema>;
export type SourceMapUpload = z.infer<typeof sourceMapUploadSchema>;

export function parseSourceMapUpload(
  body: string,
):
  | { readonly ok: true; readonly upload: SourceMapUpload }
  | Rejection<'invalid_json' | 'invalid_source_maps'> {
  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch {
    return { ok: false, reason: 'invalid_json', issues: [] };
  }
  const result = sourceMapUploadSchema.safeParse(data);
  if (result.success) return { ok: true, upload: result.data };
  return { ok: false, reason: 'invalid_source_maps', issues: describeIssues(result.error) };
}
