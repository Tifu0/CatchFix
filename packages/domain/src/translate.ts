import type { ErrorEvent, Frame, SourceMapFile } from '@catchfix/contracts';
import { decode } from '@jridgewell/sourcemap-codec';
import type { SourceMapQuery, SourceMaps } from './ports.ts';

const COMPILED_FILE = /(?:^|\/)((?:_next\/static|\.next\/server)\/.*)$/;

export interface Translation {
  readonly event: ErrorEvent;
  /** Whether the stack can be read: it never was compiled, or some own frame was resolved. */
  readonly translated: boolean;
}

/** `event` must already be sanitized. */
export async function translateStack(
  event: ErrorEvent,
  find: (query: SourceMapQuery) => Promise<SourceMaps | null>,
): Promise<Translation> {
  if (event.component === 'backend') return { event, translated: true };
  const isBrowser = event.component === 'browser';
  const files = new Set(event.frames.map(compiledFile).filter((file) => file !== null));
  if (files.size === 0) return { event, translated: !isBrowser };

  const found = await find({ commit: event.commit, files: [...files], anyBuild: isBrowser });
  const locators = new Map([...(found?.maps ?? [])].map(([file, map]) => [file, locator(map)]));
  let translated = false;
  const frames = event.frames.map((frame) => {
    const file = compiledFile(frame);
    if (file === null) return frame;
    const original = locators.get(file)?.(frame);
    if (!original) return { ...frame, inApp: false };
    translated = true;
    return original;
  });
  return { event: { ...event, frames, commit: found?.commit ?? event.commit }, translated };
}

const compiledFile = (frame: Frame): string | null =>
  frame.inApp ? (COMPILED_FILE.exec(frame.file)?.[1] ?? null) : null;

function locator({ sources, mappings }: SourceMapFile): (frame: Frame) => Frame | null {
  const lines = decode(mappings);
  return ({ line, column }) => {
    if (line === null || column === null) return null;
    // The last mapping at or before the position. A stack counts columns from 1.
    const mapping = lines[line - 1]?.findLast(([start]) => start <= column - 1);
    if (mapping?.length !== 4 && mapping?.length !== 5) return null;
    const [, sourceIndex, sourceLine, sourceColumn] = mapping;
    const source = sources[sourceIndex];
    if (!source || sourceLine < 0 || sourceColumn < 0) return null;
    const position = { line: sourceLine + 1, column: sourceColumn };
    return {
      file: source.path,
      function: enclosingFunction(source.scopes, position),
      line: position.line,
      column: position.column + 1,
      inApp: true,
    };
  };
}

function enclosingFunction(
  scopes: SourceMapFile['sources'][number]['scopes'],
  { line, column }: { line: number; column: number },
): string | null {
  const scope = scopes.findLast(
    ([, startLine, startColumn, endLine, endColumn]) =>
      (line > startLine || (line === startLine && column >= startColumn)) &&
      (line < endLine || (line === endLine && column < endColumn)),
  );
  return scope?.[0] ?? null;
}
