import { existsSync } from 'node:fs';
import { readdir, readFile, rm } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import type { SourceMapFile } from '@catchfix/contracts';
import { findWrongSetting } from '../settings.ts';
import { prepareSourceMap } from './prepare.ts';

// Below the limit of the server, to leave room for the rest of the request.
const MAX_BATCH_BYTES = 3_500_000;
const TIMEOUT_MS = 30_000;

export interface PublishOptions {
  /** Directory of the application. */
  readonly root: string;
  /** Output of `next build`, inside `root`. */
  readonly directory: string;
  readonly environment: Readonly<Record<string, string | undefined>>;
  readonly print: (line: string) => void;
}

/** Uploads the source maps and deletes the public ones. Gives `false` if any may remain. */
export async function publishSourceMaps(options: PublishOptions): Promise<boolean> {
  const { root, directory, print } = options;
  const build = resolve(root, directory);
  try {
    await upload(options, build);
  } catch (error) {
    print(`CatchFix: source maps not uploaded (${error instanceof Error ? error.message : ''})`);
  }
  try {
    const maps = await findFiles(join(build, 'static'), '.map');
    await Promise.all(maps.map((path) => rm(path)));
    print(`CatchFix: ${maps.length} source maps deleted from the public files`);
    return true;
  } catch {
    print(`CatchFix: could not delete the source maps in ${directory}/static`);
    return false;
  }
}

async function upload({ root, environment, print }: PublishOptions, build: string): Promise<void> {
  const settings = {
    endpoint: environment['CATCHFIX_ENDPOINT'],
    apiKey: environment['CATCHFIX_API_KEY'],
    commit: environment['VERCEL_GIT_COMMIT_SHA'],
    environment: environment['VERCEL_ENV'],
  };
  if (settings.environment !== 'production') {
    print('CatchFix: not a production build, so no source maps are uploaded');
    return;
  }
  const wrong = findWrongSetting(settings);
  if (wrong) throw new Error(`the setting ${wrong} is missing or not valid`);

  const files = [
    ...(await prepareAll(join(build, 'static'), '_next/static', root, print)),
    ...(await prepareAll(join(build, 'server'), '.next/server', root, print)),
  ];
  const url = new URL('/api/v1/source-maps', settings.endpoint);
  for (const batch of split(files, print)) {
    const body = `{"schemaVersion":1,"commit":"${settings.commit}","files":[${batch.join()}]}`;
    const response = await fetch(url.href, {
      method: 'POST',
      headers: { authorization: `Bearer ${settings.apiKey}`, 'content-type': 'application/json' },
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.status !== 202) throw new Error(`the server answered ${response.status}`);
  }
  print(`CatchFix: source maps of ${files.length} files uploaded`);
}

async function prepareAll(
  directory: string,
  publicName: string,
  root: string,
  print: (line: string) => void,
): Promise<SourceMapFile[]> {
  if (!existsSync(directory)) return [];
  const prepared: SourceMapFile[] = [];
  for (const path of await findFiles(directory, '.js')) {
    const name = path.slice(directory.length).split(sep).join('/');
    try {
      const mapPath = await findMap(path);
      if (mapPath === null) continue;
      const map = await readFile(mapPath, 'utf8');
      const result = prepareSourceMap({ file: publicName + name, mapPath, map }, root);
      if (result) prepared.push(result);
    } catch {
      print(`CatchFix: the source map of ${publicName}${name} cannot be read`);
    }
  }
  return prepared;
}

/** The code says where its map is. Turbopack can give it a name unlike that of the code. */
async function findMap(path: string): Promise<string | null> {
  const end = (await readFile(path, 'utf8')).slice(-1_000);
  const link = /\/\/# sourceMappingURL=([^\s:]+)\s*$/.exec(end)?.[1];
  const mapPath = link ? join(dirname(path), decodeURIComponent(link)) : `${path}.map`;
  return existsSync(mapPath) ? mapPath : null;
}

async function findFiles(directory: string, extension: string): Promise<string[]> {
  const files = await readdir(directory, { recursive: true });
  return files
    .filter((file) => file.endsWith(extension))
    .toSorted()
    .map((file) => join(directory, file));
}

/** Groups the files, already as JSON, into requests that the server accepts. */
function split(files: readonly SourceMapFile[], print: (line: string) => void): string[][] {
  const batches: string[][] = [];
  let room = 0;
  for (const file of files) {
    const json = JSON.stringify(file);
    // The contract only allows ASCII, so the length is the size in bytes.
    if (json.length > MAX_BATCH_BYTES) {
      print(`CatchFix: the source map of ${file.file} is too big`);
      continue;
    }
    if (json.length > room) {
      batches.push([]);
      room = MAX_BATCH_BYTES;
    }
    batches.at(-1)?.push(json);
    room -= json.length + 1;
  }
  return batches;
}
