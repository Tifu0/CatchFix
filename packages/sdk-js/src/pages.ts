import { readdirSync } from 'node:fs';
import { join } from 'node:path';

const PAGE = /^page\.(?:tsx?|jsx?|mdx?)$/;
/** Private folders, and intercepting routes such as `(.)photo`. */
const LEFT_OUT = /^_|^\(\.+\)/;
/** Route groups and parallel slots. */
const WITHOUT_ADDRESS = /^\(.*\)$|^@/;

/** For `next.config.ts`: the routes of the pages under the `app` directory. It never raises. */
export function readPages(directory: string): string[] {
  const pages = new Set<string>();
  const visit = (folder: string, route: string): void => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const { name } = entry;
      if (entry.isFile() && PAGE.test(name)) pages.add(route || '/');
      if (!entry.isDirectory() || LEFT_OUT.test(name)) continue;
      visit(join(folder, name), WITHOUT_ADDRESS.test(name) ? route : `${route}/${name}`);
    }
  };
  try {
    visit(directory, '');
  } catch {
    // A build must not depend on CatchFix.
  }
  return [...pages].toSorted();
}
