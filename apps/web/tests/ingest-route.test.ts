import { MAX_BODY_BYTES } from '@catchfix/contracts';
import type { IngestResult } from '@catchfix/domain';
import { describe, expect, it } from 'vitest';
import { handleIngest, type IngestLog } from '../src/ingest-route.ts';

const post = (body: BodyInit, headers: Record<string, string> = {}) =>
  new Request('https://catchfix.example/api/v1/events', {
    method: 'POST',
    body,
    headers,
    duplex: 'half',
  } as RequestInit);

async function call(request: Request, result: IngestResult | Error) {
  const inputs: { apiKey: string | null; body: string }[] = [];
  const logs: IngestLog[] = [];
  const response = await handleIngest(request, {
    ingest: async (input) => {
      inputs.push(input);
      if (result instanceof Error) throw result;
      return result;
    },
    log: (entry) => logs.push(entry),
  });
  return { response, inputs, logs };
}
const accepted: IngestResult = { status: 'accepted', projectId: 'shop' };

describe('ingest route', () => {
  it('passes the bearer key and the body on', async () => {
    const { inputs, response, logs } = await call(
      post('{"a":1}', { authorization: 'Bearer cfx_key' }),
      accepted,
    );
    expect(inputs).toMatchObject([{ apiKey: 'cfx_key', body: '{"a":1}' }]);
    expect(response.status).toBe(202);
    expect(logs).toEqual([{ outcome: 'accepted', projectId: 'shop' }]);
  });

  it.each([{}, { authorization: 'cfx_key' }, { authorization: 'Basic cfx_key' }])(
    'passes no key with the headers %j',
    async (headers) => {
      const { inputs } = await call(post('{}', headers), { status: 'unauthorized' });
      expect(inputs[0]?.apiKey).toBeNull();
    },
  );

  it.each<[number, IngestResult]>([
    [401, { status: 'unauthorized' }],
    [429, { status: 'rate_limited' }],
    [413, { status: 'rejected', reason: 'too_large', issues: [] }],
    [400, { status: 'rejected', reason: 'invalid_json', issues: [] }],
  ])('answers %i to %j', async (status, result) => {
    const { response } = await call(post('{}'), result);
    expect(response.status).toBe(status);
    expect(response.headers.has('retry-after')).toBe(status === 429);
    expect(response.headers.has('access-control-allow-origin')).toBe(false);
  });

  it('explains an invalid event', async () => {
    const issues = [{ path: 'commit', rule: 'invalid_format' }];
    const { response } = await call(post('{}'), {
      status: 'rejected',
      reason: 'invalid_event',
      issues,
    });
    expect(await response.json()).toEqual({ error: 'invalid_event', issues });
  });

  it('stops reading a body without a declared size once it is too large', async () => {
    let sent = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 16_384;
        controller.enqueue(new Uint8Array(16_384).fill(97));
      },
    });
    const { response, inputs } = await call(post(endless), accepted);
    expect(response.status).toBe(413);
    expect(inputs).toEqual([]);
    expect(sent).toBeLessThan(MAX_BODY_BYTES * 2);
  });

  it('accepts a body of exactly the maximum size, with characters split between chunks', async () => {
    const text = 'é'.repeat(MAX_BODY_BYTES / 2);
    const bytes = new TextEncoder().encode(text);
    const split = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice(0, 1001));
        controller.enqueue(bytes.slice(1001));
        controller.close();
      },
    });
    const { inputs } = await call(post(split), accepted);
    expect(inputs[0]?.body).toBe(text);
  });

  it('answers 503 to a failure and logs only its class', async () => {
    const { response, logs } = await call(post('{}'), new TypeError('Key (email)=(jane)'));
    expect(response.status).toBe(503);
    expect(response.headers.get('retry-after')).toBe('60');
    expect(JSON.stringify([logs, await response.text()])).not.toContain('jane');
    expect(logs).toEqual([{ outcome: 'failed', errorClass: 'TypeError' }]);
  });
});
