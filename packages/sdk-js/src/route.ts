import { pageSchema } from '@catchfix/contracts';

const MAX_PATH = 2000;

/** The route of the page at `path`, or `null`. The path comes from the browser, so it can be anything. */
export function findPage(pages: readonly string[], path: unknown): string | null {
  if (typeof path !== 'string' || !path.startsWith('/') || path.length > MAX_PATH) return null;
  const segments = split(path);
  const [page] = pages
    // A page that the contract rejects would lose the whole event.
    .filter((page) => pageSchema.safeParse(page).success && matches(split(page), segments))
    .toSorted(compare);
  return page ?? null;
}

const split = (path: string) => path.split('/').filter((segment) => segment !== '');

function matches(route: readonly string[], segments: readonly string[]): boolean {
  const last = route.at(-1) ?? '';
  const isOptional = last.startsWith('[[...');
  if (!isOptional && !last.startsWith('[...')) {
    return route.length === segments.length && route.every(accepts(segments));
  }
  const fixed = route.slice(0, -1);
  return segments.length >= fixed.length + (isOptional ? 0 : 1) && fixed.every(accepts(segments));
}

const accepts = (segments: readonly string[]) => (part: string, index: number) =>
  part.startsWith('[') || part === segments[index];

/** The most specific first, decided by the first segment that differs. */
function compare(a: string, b: string): number {
  const [left, right] = [split(a).map(rank), split(b).map(rank)];
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

function rank(segment: string): number {
  if (segment.startsWith('[[...')) return 3;
  if (segment.startsWith('[...')) return 2;
  return segment.startsWith('[') ? 1 : 0;
}
