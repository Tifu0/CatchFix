import type { ErrorEvent, Frame, SourceMapFile } from '@catchfix/contracts';
import { encode } from '@jridgewell/sourcemap-codec';
import { describe, expect, it } from 'vitest';
import { type SourceMaps, translateStack } from '../src/index.ts';

const CHUNK = '_next/static/chunks/1f.js';
const map: SourceMapFile = {
  file: CHUNK,
  sources: [
    {
      path: 'app/cart.tsx',
      scopes: [
        ['Cart', 1, 0, 30, 1],
        ['Cart.total', 5, 2, 9, 3],
      ],
    },
    { path: 'app/other.ts', scopes: [] },
  ],
  mappings: encode([[[0, 0, 0, 0], [10, 0, 6, 4], [20, 0, 19, 4], [30], [40, 1, 2, 0]]]),
};
const frame = (column: number | null, change: Partial<Frame> = {}): Frame => ({
  file: CHUNK,
  function: 'a',
  line: 1,
  column,
  inApp: true,
  ...change,
});
const event = (frames: Frame[], component: ErrorEvent['component'] = 'browser'): ErrorEvent => ({
  schemaVersion: 2,
  page: null,
  eventId: '0b9f6a52-3c1e-4d7a-9a51-2f6d1c0e8b47',
  component,
  errorType: 'TypeError',
  message: '',
  frames,
  environment: 'production',
  commit: 'a'.repeat(40),
  occurredAt: '2026-01-02T03:04:00Z',
  repeatCount: 1,
  authenticated: true,
});
const found = (...files: SourceMapFile[]): SourceMaps => ({
  commit: 'b'.repeat(40),
  maps: new Map(files.map((file) => [file.file, file])),
});
const translate = async (input: ErrorEvent, answer: SourceMaps | null = found(map)) => {
  const queries: unknown[] = [];
  const result = await translateStack(input, async (query) => {
    queries.push(query);
    return answer;
  });
  return { ...result, queries, frames: result.event.frames };
};

describe('translating a stack', () => {
  it('gives the original position and the innermost function', async () => {
    const { frames, translated } = await translate(event([frame(11), frame(25), frame(41)]));
    expect(translated).toBe(true);
    expect(frames).toEqual([
      { file: 'app/cart.tsx', function: 'Cart.total', line: 7, column: 5, inApp: true },
      { file: 'app/cart.tsx', function: 'Cart', line: 20, column: 5, inApp: true },
      { file: 'app/other.ts', function: null, line: 3, column: 1, inApp: true },
    ]);
  });

  it('counts columns from 1 in the stack and from 0 in the map', async () => {
    const { frames } = await translate(event([frame(10), frame(11)]));
    expect(frames.map((f) => f.line)).toEqual([1, 7]);
  });

  it('leaves what it cannot resolve as it is, marked as not own', async () => {
    const lost = [
      frame(35),
      frame(null),
      frame(1, { line: 9 }),
      frame(1, { file: '_next/static/chunks/framework.js' }),
    ];
    const { frames, translated } = await translate(event([frame(11), ...lost]));
    expect(translated).toBe(true);
    expect(frames.slice(1)).toEqual(lost.map((f) => ({ ...f, inApp: false })));
    expect((await translate(event(lost))).translated).toBe(false);
  });

  it('survives a map that points nowhere', async () => {
    const broken = { ...map, mappings: encode([[[0, 9, 0, 0]]]) };
    expect((await translate(event([frame(5)]), found(broken))).translated).toBe(false);
  });

  it('takes the commit of the build that was found', async () => {
    expect((await translate(event([frame(11)]))).event.commit).toBe('b'.repeat(40));
    expect((await translate(event([frame(11)]), null)).event.commit).toBe('a'.repeat(40));
  });

  it('finds server files whatever directory is before them, in that build only', async () => {
    const file = '.next/server/chunks/ssr/x._.js';
    const input = event([frame(11, { file: `frontend/${file}` })], 'web-server');
    const { queries, translated } = await translate(input, found({ ...map, file }));
    expect(queries).toEqual([{ commit: 'a'.repeat(40), files: [file], anyBuild: false }]);
    expect(translated).toBe(true);
  });

  it('asks once for each file, and not for library frames', async () => {
    const library = frame(1, { file: 'node_modules/next/x.js', inApp: false });
    const { queries } = await translate(event([frame(11), frame(25), library]));
    expect(queries).toEqual([{ commit: 'a'.repeat(40), files: [CHUNK], anyBuild: true }]);
  });

  it('asks nothing when no frame is compiled', async () => {
    const readable = [frame(1, { file: 'app/page.tsx' })];
    for (const component of ['backend', 'web-server'] as const) {
      const input = event(readable, component);
      expect(await translate(input)).toMatchObject({ translated: true, event: input, queries: [] });
    }
    const compiled = event([frame(11)], 'backend');
    expect(await translate(compiled)).toMatchObject({ event: compiled, queries: [] });
    expect((await translate(event(readable))).translated).toBe(false);
  });
});
