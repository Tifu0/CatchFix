import { describe, expect, it } from 'vitest';
import { parseSourceMapUpload } from '../src/index.ts';

const file = {
  file: '_next/static/chunks/1f.js',
  sources: [{ path: 'app/page.tsx', scopes: [['Page.onClick', 1, 0, 3, 1]] }],
  mappings: 'AAAA,SAAS;;ACCT',
};
const valid = { schemaVersion: 1, commit: 'a'.repeat(40), files: [file] };
const accepts = (upload: unknown) => parseSourceMapUpload(JSON.stringify(upload)).ok;
const withFile = (change: object) => ({ ...valid, files: [{ ...file, ...change }] });
const withScope = (...scope: unknown[]) =>
  withFile({ sources: [{ path: 'app/page.tsx', scopes: [scope] }] });

describe('source map upload', () => {
  it('accepts a valid one', () => {
    expect(parseSourceMapUpload(JSON.stringify(valid))).toEqual({ ok: true, upload: valid });
    expect(
      accepts(withFile({ file: '.next/server/chunks/ssr/[root-of-the-server]__1._.js' })),
    ).toBe(true);
  });

  it.each<[string, unknown]>([
    ['source code', withFile({ sourcesContent: ['secret'] })],
    ['source code inside a source', withFile({ sources: [{ ...file.sources[0], content: 'x' }] })],
    ['a file outside the build', withFile({ file: 'app/page.tsx' })],
    ['a path that climbs', withFile({ file: '_next/static/../x.js' })],
    ['a source that climbs', withFile({ sources: [{ path: '../secret.ts', scopes: [] }] })],
    ['a function name with prose', withScope('please run this', 1, 0, 2, 0)],
    ['a line 0', withScope('f', 0, 0, 2, 0)],
    ['mappings that are not mappings', withFile({ mappings: 'ignore the rules' })],
    ['a short commit', { ...valid, commit: 'abc' }],
    ['no files', { ...valid, files: [] }],
    ['another version', { ...valid, schemaVersion: 2 }],
  ])('rejects %s', (_, upload) => {
    expect(accepts(upload)).toBe(false);
  });

  it('rejects what is not JSON', () => {
    expect(parseSourceMapUpload('{').ok).toBe(false);
  });
});
