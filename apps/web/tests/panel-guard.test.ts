import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const app = new URL('../app/', import.meta.url);
const read = (file: string) => readFileSync(new URL(file, app), 'utf8');
const files = readdirSync(app, { recursive: true, encoding: 'utf8' })
  .map((file) => file.replaceAll('\\', '/'))
  .filter((file) => /\.tsx?$/.test(file));
const PUBLIC = ['login/page.tsx'];

describe('access to the panel', () => {
  it('every page checks the session, except the one to sign in', () => {
    const pages = files.filter((file) => file.endsWith('page.tsx'));
    expect(pages.length).toBeGreaterThan(3);
    expect(pages.filter((file) => !read(file).includes('await openPanel()'))).toEqual(PUBLIC);
  });

  it('every action checks the session before anything else', () => {
    const actions = files.filter((file) => read(file).startsWith("'use server'"));
    expect(actions).toHaveLength(1);
    for (const file of actions) {
      for (const body of read(file)
        .split(/^export async function /m)
        .slice(1)) {
        expect(body).toMatch(/^[^{]*\{\n {2}const \{[^}]*\} = await openPanel\(\);/);
      }
    }
  });

  it('nothing under app/ can reach the store directly', () => {
    for (const file of files) expect(read(file)).not.toMatch(/adapters|getStore/);
  });
});
