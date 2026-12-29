import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface LayerRule {
  /** Bare module specifiers this layer may import. Relative imports must stay in its package. */
  readonly allowedImports: readonly string[];
}

const IMPORT = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)(['"`])([^'"`]+)\1/g;

/** Ambient access that would make a pure layer depend on the network, the environment or the clock. */
const AMBIENT: ReadonlyArray<readonly [string, RegExp]> = [
  ['process', /\bprocess\s*[.[]/],
  ['import.meta', /\bimport\.meta\b/],
  ['globalThis', /\bglobalThis\b/],
  ['network', /\b(?:fetch\s*\(|new\s+(?:WebSocket|XMLHttpRequest|EventSource)\b)/],
  ['clock', /\b(?:Date\.now\s*\(|new\s+Date\s*\(\s*\)|performance\.now\s*\()/],
  ['randomness', /\b(?:Math\.random|randomUUID|randomBytes|getRandomValues)\s*\(/],
];

export function findViolations(source: string, rule: LayerRule): string[] {
  const violations: string[] = [];
  for (const match of source.matchAll(IMPORT)) {
    const specifier = match[2] ?? '';
    const isRelative = specifier.startsWith('.');
    const allowed = isRelative
      ? !/(?:^|\/)(?:packages|apps|adapters|node_modules)(?:\/|$)/.test(specifier)
      : rule.allowedImports.includes(specifier);
    if (!allowed) violations.push(`import ${specifier}`);
  }
  for (const [name, pattern] of AMBIENT) {
    if (pattern.test(source)) violations.push(`ambient ${name}`);
  }
  return violations;
}

export function checkPackage(sourceDir: string, rule: LayerRule): string[] {
  return readdirSync(sourceDir, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.ts'))
    .flatMap((file) =>
      findViolations(readFileSync(join(sourceDir, file), 'utf8'), rule).map(
        (violation) => `${file}: ${violation}`,
      ),
    );
}
