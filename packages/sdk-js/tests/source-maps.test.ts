import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { parseSourceMapUpload, type SourceMapUpload } from '@catchfix/contracts';
import { translateStack } from '@catchfix/domain';
import { build } from 'esbuild';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { describeError } from '../src/event.ts';
import { publishSourceMaps } from '../src/source-maps/publish.ts';

const SECRET = 'a comment that must stay at home';
const CART = `// ${SECRET}
import { first } from 'lib';

export function readTotal(cart: any): number {
  const count = 1;
  return cart.items.length + count;
}

export function run(kind: string) {
  if (kind === 'own') return readTotal({});
  return first(undefined);
}
`;
const ENVIRONMENT = {
  CATCHFIX_ENDPOINT: 'https://catchfix.example',
  CATCHFIX_API_KEY: `cfx_${'k'.repeat(43)}`,
  VERCEL_GIT_COMMIT_SHA: 'a'.repeat(40),
  VERCEL_ENV: 'production',
};

let root: string;
let bodies: string[];
let status: number;
let output: string[];

const chunk = () => join(root, '.next/static/chunks/1f.js');
const write = async (path: string, content: string) => {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), content);
};
const publish = (environment: Record<string, string> = {}) =>
  publishSourceMaps({
    root,
    directory: '.next',
    environment: { ...ENVIRONMENT, ...environment },
    print: (line) => output.push(line),
  });
const uploads = (): SourceMapUpload[] =>
  bodies.map((body) => {
    const result = parseSourceMapUpload(body);
    if (!result.ok) throw new Error(JSON.stringify(result.issues));
    return result.upload;
  });

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'catchfix-'));
  bodies = [];
  output = [];
  status = 202;
  vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
    bodies.push(init.body);
    return new Response(null, { status });
  });
  await write('app/cart.ts', CART);
  await write(
    'node_modules/lib/index.js',
    'export function first(list) { return list.at(0).name; }',
  );
  await build({
    entryPoints: [join(root, 'app/cart.ts')],
    outfile: chunk(),
    bundle: true,
    minify: true,
    sourcemap: true,
    format: 'iife',
    globalName: 'cart',
  });
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(root, { recursive: true, force: true });
});

/** Runs the compiled file and gives the error as the SDK would send it. */
async function failWith(kind: string) {
  const code = `${await readFile(chunk(), 'utf8')};cart.run(${JSON.stringify(kind)})`;
  try {
    runInNewContext(code, {}, { filename: 'https://shop.example/_next/static/chunks/1f.js' });
  } catch (error) {
    return describeError(error);
  }
  throw new Error('it did not fail');
}

async function translate(kind: string) {
  const description = await failWith(kind);
  const [upload] = uploads();
  const maps = new Map(upload?.files.map((file) => [file.file, file]));
  const event = {
    ...description,
    schemaVersion: 2,
    page: null,
    eventId: '',
    component: 'browser',
    environment: 'production',
    commit: '',
    occurredAt: '',
    repeatCount: 1,
    authenticated: true,
  } as const;
  return (await translateStack(event, async () => ({ commit: '', maps }))).event.frames;
}

describe('publishing source maps', () => {
  it('lets CatchFix translate a real minified error', async () => {
    expect(await publish()).toBe(true);
    const [failing, caller] = await translate('own');
    const line = CART.split('\n').findIndex((text) => text.includes('cart.items')) + 1;
    expect(failing).toMatchObject({ file: 'app/cart.ts', function: 'readTotal', line });
    expect(caller).toMatchObject({ file: 'app/cart.ts', function: 'run', inApp: true });
  });

  it('does not present third-party code as own', async () => {
    await publish();
    const [failing, caller] = await translate('library');
    expect(failing).toMatchObject({ file: '_next/static/chunks/1f.js', inApp: false });
    expect(caller).toMatchObject({ file: 'app/cart.ts', function: 'run', inApp: true });
  });

  it('uploads no source code, and nothing about dependencies', async () => {
    await publish();
    expect(uploads()[0]?.files.map((file) => file.sources.map((source) => source.path))).toEqual([
      ['app/cart.ts'],
    ]);
    expect(bodies.join()).not.toContain(SECRET);
    expect(bodies.join()).not.toMatch(/node_modules|count/);
  });

  it.each([
    ['Turbopack in the browser', 'turbopack:///[project]/app/cart.ts'],
    ['webpack', 'webpack://_N_E/./app/cart.ts?1a2b'],
    ['a relative path', '../../../app/cart%2ets'],
  ])('understands the sources of %s', async (_, source) => {
    const map = JSON.parse(await readFile(`${chunk()}.map`, 'utf8'));
    map.sources = map.sources.map((name: string) => (name.includes('app/') ? source : name));
    await writeFile(`${chunk()}.map`, JSON.stringify(map));
    await publish();
    expect(uploads()[0]?.files[0]?.sources.map(({ path }) => path)).toEqual(['app/cart.ts']);
  });

  it('finds the application inside a workspace', async () => {
    const map = JSON.parse(await readFile(`${chunk()}.map`, 'utf8'));
    const folder = root.split('/').at(-1);
    map.sources = map.sources.map(() => `turbopack:///[project]/${folder}/app/cart.ts`);
    await writeFile(`${chunk()}.map`, JSON.stringify(map));
    await publish();
    expect(uploads()[0]?.files[0]?.sources[0]?.path).toBe('app/cart.ts');
  });

  it('follows the link in the code, because Turbopack gives the map another name', async () => {
    const code = await readFile(chunk(), 'utf8');
    await rename(`${chunk()}.map`, join(root, '.next/static/chunks/9z.js.map'));
    await writeFile(
      chunk(),
      code.replace('sourceMappingURL=1f.js.map', 'sourceMappingURL=9z.js.map'),
    );
    await publish();
    expect((await translate('own'))[0]).toMatchObject({ file: 'app/cart.ts' });
  });

  it('reads the server files and sectioned maps', async () => {
    const map = JSON.parse(await readFile(`${chunk()}.map`, 'utf8'));
    const offset = { line: 0, column: 0 };
    const sectioned = { version: 3, sources: [], sections: [{ offset, map }] };
    await write('.next/server/chunks/2._.js', '');
    await write('.next/server/chunks/2._.js.map', JSON.stringify(sectioned));
    await publish();
    expect(uploads()[0]?.files.map((file) => file.file)).toEqual([
      '_next/static/chunks/1f.js',
      '.next/server/chunks/2._.js',
    ]);
  });

  it('splits a big build into several uploads', async () => {
    const map = await readFile(`${chunk()}.map`, 'utf8');
    const { mappings } = JSON.parse(map);
    const long = JSON.stringify({
      ...JSON.parse(map),
      mappings: `${mappings}${';'.repeat(2_500_000)}`,
    });
    for (const name of ['2', '3']) {
      await write(`.next/static/chunks/${name}.js`, '');
      await write(`.next/static/chunks/${name}.js.map`, long);
    }
    await publish();
    expect(uploads().map((upload) => upload.files.length)).toEqual([2, 1]);
  });
});

describe('a deployment', () => {
  it.each<[string, Record<string, string>, number]>([
    ['after uploading', {}, 1],
    ['in a preview', { VERCEL_ENV: 'preview' }, 0],
    ['without configuration', { CATCHFIX_API_KEY: '' }, 0],
  ])('never publishes the maps: %s', async (_, environment, sent) => {
    await write('.next/static/css/a.css.map', '{}');
    expect(await publish(environment)).toBe(true);
    expect(bodies).toHaveLength(sent);
    expect(existsSync(chunk())).toBe(true);
    expect(existsSync(`${chunk()}.map`)).toBe(false);
    expect(existsSync(join(root, '.next/static/css/a.css.map'))).toBe(false);
  });

  it.each([401, 503])('goes on, with a notice, if CatchFix answers %i', async (code) => {
    status = code;
    expect(await publish()).toBe(true);
    expect(output.join()).toContain(String(code));
    expect(existsSync(`${chunk()}.map`)).toBe(false);
  });

  it('goes on if CatchFix cannot be reached or a map is broken', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new Error('offline');
    });
    await write('.next/static/chunks/broken.js', '');
    await write('.next/static/chunks/broken.js.map', '{');
    expect(await publish()).toBe(true);
    expect(existsSync(join(root, '.next/static/chunks/broken.js.map'))).toBe(false);
  });

  it('never prints the key', async () => {
    status = 401;
    await publish();
    await publish({ CATCHFIX_API_KEY: 'wrong-key' });
    expect(output.join()).not.toMatch(/kkkk|wrong-key/);
  });

  it('fails when there is no build to clean', async () => {
    await rm(join(root, '.next'), { recursive: true });
    expect(await publish()).toBe(false);
  });
});
