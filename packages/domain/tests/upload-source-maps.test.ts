import { describe, expect, it } from 'vitest';
import { formatApiKey, hashApiKey, uploadSourceMaps } from '../src/index.ts';

const KEY = formatApiKey(new Uint8Array(32));
const NOW = new Date('2026-01-02T03:04:05Z');
const upload = {
  schemaVersion: 1,
  commit: 'a'.repeat(40),
  files: [{ file: '_next/static/1.js', sources: [], mappings: '' }],
};

const run = async (apiKey: string | null, body: string) => {
  const calls: unknown[] = [];
  const result = await uploadSourceMaps(
    { apiKey, body, now: NOW },
    {
      findProject: async (hash) => (hash === hashApiKey(KEY) ? 'shop' : null),
      saveSourceMaps: async (...args) => {
        calls.push(args);
      },
    },
  );
  return { result, calls };
};

describe('uploading source maps', () => {
  it('saves them for the project of the key', async () => {
    const { result, calls } = await run(KEY, JSON.stringify(upload));
    expect(result).toEqual({ status: 'accepted', projectId: 'shop' });
    expect(calls).toEqual([['shop', upload, NOW]]);
  });

  it.each([null, 'cfx_short', formatApiKey(new Uint8Array(32).fill(1))])(
    'saves nothing for the key %j',
    async (key) => {
      const { result, calls } = await run(key, JSON.stringify(upload));
      expect(result).toEqual({ status: 'unauthorized' });
      expect(calls).toEqual([]);
    },
  );

  it('saves nothing from an invalid upload', async () => {
    const { result, calls } = await run(KEY, JSON.stringify({ ...upload, commit: 'main' }));
    expect(result).toMatchObject({ status: 'rejected', issues: [{ path: 'commit' }] });
    expect(calls).toEqual([]);
  });
});
