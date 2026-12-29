import { readBody } from '@catchfix/contracts';
import type { IngestInput, IngestResult } from '@catchfix/domain';

const RETRY_AFTER = { 'retry-after': '60' };

export type IngestLog =
  | { readonly outcome: 'accepted'; readonly projectId: string }
  | { readonly outcome: 'unauthorized' | 'rate_limited' }
  | { readonly outcome: 'rejected'; readonly reason: string }
  | { readonly outcome: 'failed'; readonly errorClass: string };

export interface IngestRouteDependencies {
  readonly ingest: (input: IngestInput) => Promise<IngestResult>;
  /** By default, the limit of an error event. */
  readonly maxBytes?: number;
  readonly log: (entry: IngestLog) => void;
  readonly onAccepted?: (projectId: string) => void;
}

export async function handleIngest(
  request: Request,
  { ingest, log, maxBytes, onAccepted }: IngestRouteDependencies,
): Promise<Response> {
  try {
    const body = await readBody(request, maxBytes);
    const result: IngestResult =
      body === null
        ? { status: 'rejected', reason: 'too_large', issues: [] }
        : await ingest({ apiKey: readApiKey(request), body, now: new Date() });
    log(describeResult(result));
    if (result.status === 'accepted') onAccepted?.(result.projectId);
    return toResponse(result);
  } catch (error) {
    // Never the message: database errors quote the values of the query.
    log({ outcome: 'failed', errorClass: error instanceof Error ? error.name : 'unknown' });
    return Response.json({ error: 'unavailable' }, { status: 503, headers: RETRY_AFTER });
  }
}

function describeResult(result: IngestResult): IngestLog {
  switch (result.status) {
    case 'accepted':
      return { outcome: 'accepted', projectId: result.projectId };
    case 'rejected':
      return { outcome: 'rejected', reason: result.reason };
    default:
      return { outcome: result.status };
  }
}

function toResponse(result: IngestResult): Response {
  switch (result.status) {
    case 'accepted':
      return Response.json({ status: 'accepted' }, { status: 202 });
    case 'unauthorized':
      return Response.json({ error: 'unauthorized' }, { status: 401 });
    case 'rate_limited':
      return Response.json({ error: 'rate_limited' }, { status: 429, headers: RETRY_AFTER });
    case 'rejected':
      return Response.json(
        { error: result.reason, issues: result.issues },
        { status: result.reason === 'too_large' ? 413 : 400 },
      );
  }
}

function readApiKey(request: Request): string | null {
  return /^Bearer (\S+)$/i.exec(request.headers.get('authorization') ?? '')?.[1] ?? null;
}
