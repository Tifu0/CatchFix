import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { checkPackage, findViolations, type LayerRule } from './import-rules.ts';

const DOMAIN: LayerRule = {
  allowedImports: ['@catchfix/contracts', '@jridgewell/sourcemap-codec', 'node:crypto'],
};
const CONTRACTS: LayerRule = { allowedImports: ['zod'] };

const sourceOf = (name: string) =>
  fileURLToPath(new URL(`../packages/${name}/src`, import.meta.url));

describe('dependency rule', () => {
  it.each([
    [`import { Pool } from 'pg';`, 'import pg'],
    [`import { x } from '@catchfix/adapters';`, 'import @catchfix/adapters'],
    [`export * from '../../adapters/src/index.ts';`, 'import ../../adapters/src/index.ts'],
    [`import 'node:fs';`, 'import node:fs'],
    [`const m = await import('node:https');`, 'import node:https'],
    [`const key = process.env.KEY;`, 'ambient process'],
    [`await fetch(url);`, 'ambient network'],
    [`const now = Date.now();`, 'ambient clock'],
    [`const now = new Date();`, 'ambient clock'],
    [`const id = Math.random();`, 'ambient randomness'],
  ])('flags %s', (source, violation) => {
    expect(findViolations(source, DOMAIN)).toEqual([violation]);
  });

  it('accepts pure code', () => {
    const source = `import { createHash } from 'node:crypto';
      import type { ErrorEvent } from '@catchfix/contracts';
      import { mask } from './mask.ts';
      const day = new Date(event.occurredAt);`;
    expect(findViolations(source, DOMAIN)).toEqual([]);
  });

  it('domain stays free of adapters, apps, network, environment and clock', () => {
    expect(checkPackage(sourceOf('domain'), DOMAIN)).toEqual([]);
  });

  it('the running SDK takes only sanitizing and the contract from CatchFix', () => {
    const rule = { allowedImports: ['@catchfix/contracts', '@catchfix/domain/sanitization'] };
    // These run during the build of the monitored project.
    const isBuildTool = /^(?:source-maps\/|pages\.ts:)/;
    const imports = checkPackage(sourceOf('sdk-js'), rule).filter(
      (violation) => violation.includes(': import ') && !isBuildTool.test(violation),
    );
    expect(imports).toEqual([]);
  });

  it('the browser gets no schema library and nothing from the server side', () => {
    const files = ['browser', 'event', 'stack', 'throttle'].map((name) =>
      readFileSync(`${sourceOf('sdk-js')}/${name}.ts`, 'utf8'),
    );
    for (const source of files) {
      expect(source).not.toMatch(/import (?!type)[^;]*(contracts|server)/);
    }
  });

  it('contracts depend on the schema library only', () => {
    expect(checkPackage(sourceOf('contracts'), CONTRACTS)).toEqual([]);
  });
});
