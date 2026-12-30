import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { readPages } from '../src/pages.ts';
import { findPage } from '../src/route.ts';

let root = '';
afterEach(() => rmSync(root, { recursive: true, force: true }));

function project(...files: string[]): string {
  root = mkdtempSync(join(tmpdir(), 'pages-'));
  for (const file of files) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), '');
  }
  return join(root, 'app');
}

describe('readPages', () => {
  it('lists the addresses of the pages', () => {
    const app = project(
      'app/page.tsx',
      'app/layout.tsx',
      'app/orders/[id]/page.jsx',
      'app/(shop)/cart/page.js',
      'app/docs/[[...path]]/page.mdx',
      'app/feed/@side/news/page.ts',
      'app/_drafts/page.tsx',
      'app/feed/(.)photo/page.tsx',
      'app/feed/(..)(..)photo/page.tsx',
      'app/api/hook/route.ts',
      'app/about/page.test.tsx',
    );
    expect(readPages(app)).toEqual([
      '/',
      '/cart',
      '/docs/[[...path]]',
      '/feed/news',
      '/orders/[id]',
    ]);
  });

  it('gives each address once', () => {
    expect(readPages(project('app/(a)/x/page.tsx', 'app/(b)/x/@s/page.tsx'))).toEqual(['/x']);
  });

  it('never fails the build', () => {
    expect(readPages(join(tmpdir(), 'no-such-directory'))).toEqual([]);
  });
});

describe('findPage', () => {
  const pages = [
    '/',
    '/a/[id]',
    '/a/new',
    '/a/[id]/edit',
    '/b/[...rest]',
    '/c/[[...rest]]',
    '/[slug]',
  ];
  it.each([
    ['/', '/'],
    ['/a/7', '/a/[id]'],
    ['/a/7/', '/a/[id]'],
    ['/a/new', '/a/new'],
    ['/a/new/edit', '/a/[id]/edit'],
    ['/b', '/[slug]'],
    ['/b/1/2', '/b/[...rest]'],
    ['/c', '/c/[[...rest]]'],
    ['/c/1/2', '/c/[[...rest]]'],
    ['/a/7/other', null],
    ['/z', '/[slug]'],
    ['', null],
    [null, null],
  ])('%j is %j', (path, page) => {
    expect(findPage(pages, path)).toBe(page);
    expect(findPage(pages.toReversed(), path)).toBe(page);
  });

  it('gives no page if the contract would reject it, so that the error still arrives', () => {
    expect(findPage(['/año', '/[slug]'], '/año')).toBe('/[slug]');
  });

  it('decodes nothing and survives any text', () => {
    expect(findPage(pages, '/%E0%A4%A')).toBe('/[slug]');
    expect(findPage(pages, '/'.repeat(100_000))).toBeNull();
  });
});
