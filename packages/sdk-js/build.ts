// Builds the package that monitored projects install. Usage: node build.ts [directory]
import { execFileSync } from 'node:child_process';
import { copyFile, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('.', import.meta.url));
const require = createRequire(import.meta.url);
const ENTRIES = {
  browser: 'src/browser.ts',
  pages: 'src/pages.ts',
  server: 'src/server.ts',
  'source-maps': 'src/source-maps/cli.ts',
};

export async function buildPackage(directory: string): Promise<void> {
  const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  await rm(directory, { recursive: true, force: true });
  const { metafile } = await build({
    absWorkingDir: root,
    entryPoints: ENTRIES,
    outdir: directory,
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    target: 'es2022',
    // Only the code of this repository goes inside. `zod` comes with the contracts.
    external: ['node:*', 'zod', '@babel/parser', '@jridgewell/*'],
    metafile: true,
  });
  await writeTypes(directory);

  const imports = Object.values(metafile.outputs).flatMap((output) => output.imports);
  const names = new Set(
    imports.map(({ path }) => path).filter((path) => !path.startsWith('node:')),
  );
  const dependencies = Object.fromEntries(
    [...names].toSorted().map((name) => [name, findRange(name, manifest)]),
  );
  const published = {
    name: manifest.name,
    version: manifest.version,
    license: manifest.license,
    description: 'Reports the errors of a Next.js application to CatchFix',
    type: 'module',
    sideEffects: false,
    exports: {
      './browser': { types: './browser.d.ts', default: './browser.js' },
      './pages': { types: './pages.d.ts', default: './pages.js' },
      './server': { types: './server.d.ts', default: './server.js' },
    },
    bin: { 'catchfix-source-maps': './source-maps.js' },
    engines: { node: '>=22.12.0' },
    dependencies,
  };
  await writeFile(join(directory, 'package.json'), `${JSON.stringify(published, null, 2)}\n`);
  for (const file of ['README.md', 'LICENSE']) {
    await copyFile(join(root, file), join(directory, file));
  }
}

async function writeTypes(directory: string): Promise<void> {
  const compiler = join(require.resolve('typescript/package.json'), '../bin/tsc');
  const types = join(directory, 'types');
  // The root of the workspace is the root of the output, because the code imports other packages.
  const options = ['--noEmit', 'false', '--emitDeclarationOnly', '--declaration'];
  const project = ['-p', join(root, 'tsconfig.build.json')];
  execFileSync(process.execPath, [compiler, ...project, ...options, '--outDir', types]);
  for (const name of ['browser', 'pages', 'server']) {
    await copyFile(
      join(types, 'packages/sdk-js/src', `${name}.d.ts`),
      join(directory, `${name}.d.ts`),
    );
  }
  await rm(types, { recursive: true });
}

function findRange(name: string, manifest: { dependencies: Record<string, string> }): string {
  const contracts = require('../contracts/package.json');
  const range = manifest.dependencies[name] ?? contracts.dependencies[name];
  if (!range) throw new Error(`${name} is not a declared dependency`);
  return range;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await buildPackage(resolve(process.argv[2] ?? join(root, 'dist')));
}
