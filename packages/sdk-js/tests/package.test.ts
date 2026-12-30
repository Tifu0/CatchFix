import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildPackage } from '../build.ts';

let directory: string;
const read = (file: string) => readFileSync(join(directory, file), 'utf8');

beforeAll(async () => {
  // Inside the package, so that its command finds the dependencies.
  const base = fileURLToPath(new URL('../node_modules/', import.meta.url));
  directory = mkdtempSync(join(base, '.package-'));
  await buildPackage(directory);
});
afterAll(() => rmSync(directory, { recursive: true, force: true }));

describe('the package for monitored projects', () => {
  it('declares every module that it imports, and nothing of this workspace', () => {
    const manifest = JSON.parse(read('package.json'));
    const imported = ['browser.js', 'pages.js', 'server.js', 'source-maps.js'].flatMap((file) =>
      [...read(file).matchAll(/(?:from|import)\s*"([^"]+)"/g)].map((match) => match[1] ?? ''),
    );
    const external = [...new Set(imported)].filter((name) => !name.startsWith('node:'));
    expect(external.toSorted()).toEqual(Object.keys(manifest.dependencies).toSorted());
    expect(JSON.stringify(manifest)).not.toMatch(/workspace|private|@catchfix\/(?!sdk-js)/);
  });

  it('is under the MIT licence and bundles no code under another one', () => {
    expect(JSON.parse(read('package.json')).license).toBe('MIT');
    expect(read('LICENSE')).toMatch(/^MIT License\n/);
    const folders = ['sdk-js/src/', 'contracts/src/', 'domain/src/sanitization/'];
    // esbuild writes the path of each file before its code.
    const bundled = ['browser.js', 'server.js', 'source-maps.js'].flatMap((file) =>
      [...read(file).matchAll(/^\/\/ (\S+\.ts)$/gm)].map((match) => match[1] ?? ''),
    );
    const paths = bundled.map((path) => path.replace(/^src\//, 'sdk-js/src/').replace('../', ''));
    expect(paths).toContain('domain/src/sanitization/index.ts');
    expect(paths.filter((path) => !folders.some((folder) => path.startsWith(folder)))).toEqual([]);
  });

  it('gives the browser one small file without dependencies', () => {
    expect(read('browser.js')).not.toMatch(/^import |\brequire\(/m);
    expect(gzipSync(read('browser.js')).length).toBeLessThan(10_000);
  });

  it('has types that need nothing else', () => {
    for (const file of ['browser.d.ts', 'pages.d.ts', 'server.d.ts']) {
      expect(read(file)).toMatch(/export declare function/);
      expect(read(file)).not.toMatch(/\bfrom ['"]|import\(/);
    }
  });

  it('has a command that runs', () => {
    const command = join(directory, JSON.parse(read('package.json')).bin['catchfix-source-maps']);
    const run = () =>
      execFileSync(process.execPath, [command, 'missing'], {
        cwd: directory,
        env: { PATH: process.env['PATH'], NODE_PATH: '' },
        encoding: 'utf8',
      });
    // It finds no build, so it fails, but with its own notice.
    expect(run).toThrow(expect.objectContaining({ status: 1, stderr: '' }));
    expect(read(JSON.parse(read('package.json')).bin['catchfix-source-maps'])).toMatch(
      /^#!\/usr\/bin\/env node\n/,
    );
  });
});
