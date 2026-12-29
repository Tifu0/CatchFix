import type { SourceMapFile } from '@catchfix/contracts';
import { hashApiKey } from '@catchfix/domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createPostgresStore, type PostgresStore } from '../src/postgres/index.ts';
import { createTestDatabase } from './database.ts';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let store: PostgresStore;

beforeAll(async () => {
  database = await createTestDatabase();
  store = createPostgresStore(database.pool);
});
afterAll(() => database?.drop());
beforeEach(async () => {
  await database.pool.query('truncate projects cascade');
  await store.createProject({ id: 'shop', name: 'Shop', keyHash: hashApiKey('shop-key') });
  await store.createProject({ id: 'blog', name: 'Blog', keyHash: hashApiKey('blog-key') });
});

const commit = (n: number) => n.toString(16).padStart(40, '0');
const at = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, n));
const file = (name: string, path = 'app/page.tsx'): SourceMapFile => ({
  file: name,
  sources: [{ path, scopes: [['Page', 1, 0, 2, 0]] }],
  mappings: 'AAAA',
});
const save = (n: number, files: SourceMapFile[], projectId = 'shop') =>
  store.saveSourceMaps(projectId, { schemaVersion: 1, commit: commit(n), files }, at(n));
const find = (n: number, files: string[], anyBuild = true) =>
  store.findSourceMaps('shop', { commit: commit(n), files, anyBuild });
const count = async (table: string) =>
  (await database.pool.query(`select from ${table}`)).rows.length;

describe('source maps', () => {
  it('finds the project of a key', async () => {
    expect(await store.findProject(hashApiKey('shop-key'))).toBe('shop');
    expect(await store.findProject(hashApiKey('other'))).toBeNull();
  });

  it('returns what was saved, over several uploads', async () => {
    await save(1, [file('a')]);
    await save(1, [file('b')]);
    const result = await find(1, ['a', 'b', 'c']);
    expect(result?.commit).toBe(commit(1));
    expect(result?.maps).toEqual(
      new Map([
        ['a', file('a')],
        ['b', file('b')],
      ]),
    );
  });

  it('never gives the maps of another project', async () => {
    await save(1, [file('a')], 'blog');
    expect(await find(1, ['a'])).toBeNull();
  });

  it('replaces a file uploaded again for the same commit', async () => {
    await save(1, [file('a')]);
    await save(1, [file('a', 'app/new.tsx')]);
    expect((await find(1, ['a']))?.maps.get('a')?.sources[0]?.path).toBe('app/new.tsx');
  });

  it('picks the build with most of the files, then the reported one, then the newest', async () => {
    await save(1, [file('shared'), file('old')]);
    await save(2, [file('shared'), file('new')]);
    await save(3, [file('shared'), file('newest')]);
    expect((await find(3, ['shared', 'old']))?.commit).toBe(commit(1));
    expect((await find(2, ['shared']))?.commit).toBe(commit(2));
    expect((await find(9, ['shared']))?.commit).toBe(commit(3));
  });

  it('uses only the reported build when asked to', async () => {
    await save(1, [file('a')]);
    expect(await find(2, ['a'], false)).toBeNull();
    expect((await find(1, ['a'], false))?.commit).toBe(commit(1));
  });

  it('keeps 20 builds, and each content once', async () => {
    await save(1, [file('first', 'app/first.tsx')]);
    for (let n = 2; n <= 21; n += 1) await save(n, [file('shared'), file('copy')]);
    expect(await find(1, ['first'])).toBeNull();
    expect((await find(2, ['shared'], false))?.commit).toBe(commit(2));
    expect([await count('builds'), await count('source_map_contents')]).toEqual([20, 2]);
  });

  it('survives uploads of the same build at once', async () => {
    const names = [...Array(8)].map((_, n) => `f${n}`);
    await Promise.all(names.map((name) => save(1, [file(name), file('same')])));
    expect((await find(1, names))?.maps.size).toBe(8);
  });
});
