import { after } from 'next/server';
import { handleIngest } from '../../../../src/ingest-route.ts';
import { inBackground, ingest, launchRepair } from '../../../../src/services.ts';

export const maxDuration = 300;

export function POST(request: Request): Promise<Response> {
  return handleIngest(request, {
    ingest,
    // biome-ignore lint/suspicious/noConsole: this is how the platform collects logs.
    log: (entry) => console.log(JSON.stringify({ source: 'ingest', ...entry })),
    onAccepted: (projectId) => after(() => inBackground(() => launchRepair(projectId))),
  });
}
