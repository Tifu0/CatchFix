import { describe, expect, it } from 'vitest';
import { handleCleanUp } from '../src/clean-up-route.ts';

const call = async (secret: string | undefined, authorization?: string, fails = false) => {
  let runs = 0;
  const response = await handleCleanUp(
    new Request('https://catchfix.example/api/cron/clean-up', {
      headers: authorization ? { authorization } : {},
    }),
    {
      secret,
      cleanUp: async () => {
        runs += 1;
        if (fails) throw new Error('down');
      },
    },
  );
  return { status: response.status, runs };
};

describe('daily clean-up', () => {
  it('runs for the caller with the secret', async () => {
    expect(await call('s'.repeat(32), `Bearer ${'s'.repeat(32)}`)).toEqual({
      status: 204,
      runs: 1,
    });
  });

  it.each([
    ['another secret', 's'.repeat(32), 'Bearer other'],
    ['no secret', 's'.repeat(32), undefined],
    ['no setting', undefined, 'Bearer undefined'],
    ['an empty setting', '', 'Bearer '],
  ])('does nothing with %s', async (_, secret, authorization) => {
    expect(await call(secret, authorization)).toEqual({ status: 401, runs: 0 });
  });

  it('reports a failure, so that it shows up in the logs of the host', async () => {
    expect((await call('s'.repeat(32), `Bearer ${'s'.repeat(32)}`, true)).status).toBe(503);
  });
});
