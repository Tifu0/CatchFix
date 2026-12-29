import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildPackage } from '../build.ts';

let directory: string;
const read = (file: string) => readFileSync(join(directory, file), 'utf8');

beforeAll(async () => {
  directory = mkdtempSync(join(tmpdir(), 'catchfix-package-'));
  await buildPackage(directory);
});
afterAll(() => rmSync(directory, { recursive: true, force: true }));

describe('the package for monitored projects', () => {
  it('declares every module that it imports, and nothing of this workspace', () => {
    const manifest = JSON.parse(read('package.json'));
    const imported = ['browser.js', 'server.js', 'source-maps.js'].flatMap((file) =>
      [...read(file).matchAll(/(?:from|import)\s*"([^"]+)"/g)].map((match) => match[1] ?? ''),
    );
    const external = [...new Set(imported)].filter((name) => !name.startsWith('node:'));
    expect(external.toSorted()).toEqual(Object.keys(manifest.dependencies).toSorted());
    expect(JSON.stringify(manifest)).not.toMatch(/workspace|private|@catchfix\/(?!sdk-js)/);
  });

  it('gives the browser one small file without dependencies', () => {
    expect(read('browser.js')).not.toMatch(/\bimport\b|\brequire\(/);
    expect(gzipSync(read('browser.js')).length).toBeLessThan(10_000);
  });

  it('has types that need nothing else', () => {
    for (const file of ['browser.d.ts', 'server.d.ts']) {
      expect(read(file)).toMatch(/export declare function/);
      expect(read(file)).not.toMatch(/\bfrom\b|import\(/);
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
    expect(run).toThrow(expect.objectContaining({ stdout: expect.stringContaining('CatchFix:') }));
    expect(read(JSON.parse(read('package.json')).bin['catchfix-source-maps'])).toMatch(
      /^#!\/usr\/bin\/env node\n/,
    );
  });
});
