import { parseSourceMapUpload } from '@catchfix/contracts';
import { hashApiKey, isApiKey } from './api-key.ts';
import type { IngestInput, IngestResult } from './ingest.ts';
import type { SourceMapStore } from './ports.ts';

/** Throws only if the store fails. */
export async function uploadSourceMaps(
  { apiKey, body, now }: IngestInput,
  store: Pick<SourceMapStore, 'findProject' | 'saveSourceMaps'>,
): Promise<IngestResult> {
  if (apiKey === null || !isApiKey(apiKey)) return { status: 'unauthorized' };
  const parsed = parseSourceMapUpload(body);
  if (!parsed.ok) return { status: 'rejected', reason: parsed.reason, issues: parsed.issues };
  const projectId = await store.findProject(hashApiKey(apiKey));
  if (projectId === null) return { status: 'unauthorized' };
  await store.saveSourceMaps(projectId, parsed.upload, now);
  return { status: 'accepted', projectId };
}
