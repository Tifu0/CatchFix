import { statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import type { SourceMapFile } from '@catchfix/contracts';
import { sanitizePath } from '@catchfix/domain/sanitization';
import { encode } from '@jridgewell/sourcemap-codec';
import { decodedMappings, FlattenMap } from '@jridgewell/trace-mapping';
import { findFunctions } from './functions.ts';

type Mapping = [number] | [number, number, number, number];

export interface CompiledFile {
  /** Name in a stack, such as `_next/static/chunks/1f.js`. */
  readonly file: string;
  readonly mapPath: string;
  readonly map: string;
}

/** Keeps the positions and functions of own code. Gives `null` if the file has no own code. */
export function prepareSourceMap(
  { file, mapPath, map }: CompiledFile,
  root: string,
): SourceMapFile | null {
  const flat = new FlattenMap(JSON.parse(map));
  const sources: SourceMapFile['sources'] = [];
  const newIndexes = flat.sources.map((source, index) => {
    const path = source === null ? null : findOwnFile(source, mapPath, root);
    if (path === null) return null;
    const code = flat.sourcesContent?.[index] ?? '';
    return sources.push({ path: sanitizePath(path), scopes: findFunctions(code, path) }) - 1;
  });
  if (sources.length === 0) return null;

  const mappings = decodedMappings(flat).map((line) => {
    const kept: Mapping[] = [];
    for (const segment of line) {
      const [column, source, sourceLine, sourceColumn] = segment;
      const index = source === undefined ? null : newIndexes[source];
      if (typeof index === 'number' && sourceLine !== undefined && sourceColumn !== undefined) {
        kept.push([column, index, sourceLine, sourceColumn]);
      } else if (kept.at(-1)?.length !== 1) {
        kept.push([column]);
      }
    }
    return kept;
  });
  return { file, sources, mappings: encode(mappings) };
}

/** Relative to `root`, or `null` if the source is not a file of the project. */
function findOwnFile(source: string, mapPath: string, root: string): string | null {
  const candidates = locate(source, mapPath, root).map((path) => relative(root, path));
  return (
    candidates.find((path) => {
      const segments = path.split(sep);
      const isInside = !['', '..', '.next'].includes(segments[0] ?? '');
      return isInside && !segments.includes('node_modules') && isFile(join(root, path));
    }) ?? null
  );
}

function locate(source: string, mapPath: string, root: string): string[] {
  const path = decode(source.replace(/\?[^/]*$/, ''));
  const workspacePath = /^turbopack:\/\/\/\[project\]\/(.*)$/.exec(path)?.[1];
  // Turbopack counts from the root of the workspace, which is this directory or one above.
  if (workspacePath !== undefined) return ancestors(root).map((base) => join(base, workspacePath));
  const webpackPath = /^webpack:\/\/[^/]*\/(.*)$/.exec(path)?.[1];
  if (webpackPath !== undefined) return [join(root, webpackPath)];
  if (path.startsWith('file://')) return [path.slice('file://'.length)];
  return /^[a-z-]+:/.test(path) ? [] : [resolve(dirname(mapPath), path)];
}

function ancestors(directory: string): string[] {
  const parent = dirname(directory);
  return parent === directory ? [directory] : [directory, ...ancestors(parent)];
}

function decode(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

const isFile = (path: string) => statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
