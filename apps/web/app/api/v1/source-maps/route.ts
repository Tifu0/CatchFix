import { MAX_SOURCE_MAP_BYTES } from '@catchfix/contracts';
import { handleIngest } from '../../../../src/ingest-route.ts';
import { saveSourceMaps } from '../../../../src/services.ts';

export const maxDuration = 60;

export function POST(request: Request): Promise<Response> {
  return handleIngest(request, {
    ingest: saveSourceMaps,
    maxBytes: MAX_SOURCE_MAP_BYTES,
    // biome-ignore lint/suspicious/noConsole: this is how the platform collects logs.
    log: (entry) => console.log(JSON.stringify({ source: 'source-maps', ...entry })),
  });
}
