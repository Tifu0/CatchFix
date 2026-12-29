const MAX_PATH = 300;
const MAX_FUNCTION = 200;

const HOME_DIRECTORIES = new Set(['home', 'Users', 'users']);
const DEPLOYMENT_ROOTS = ['opt/render/project/src', 'var/task', 'vercel/path0'].map((root) =>
  root.split('/'),
);
const DEPENDENCY_DIRECTORIES = ['node_modules', 'site-packages', 'dist-packages'];
const WEBPACK_LAYERS = new Set(['(rsc)', '(ssr)', '(app-pages-browser)', '(action-browser)']);

export function sanitizePath(raw: string, projectRoot?: string): string {
  const { absolute, segments: all } = parsePath(raw);
  let segments = absolute ? dropRoot(all, projectRoot) : all;
  const dependency = Math.max(...DEPENDENCY_DIRECTORIES.map((name) => segments.lastIndexOf(name)));
  if (dependency > 0) segments = segments.slice(dependency);
  segments = dropLayers(lastSegments(dropLayers(segments)));
  return segments.join('/') || 'unknown';
}

function parsePath(raw: string): { absolute: boolean; segments: string[] } {
  const [withoutQuery = ''] = raw.replaceAll('\\', '/').split(/[?#]/, 1);
  const path = withoutQuery
    .replace(/^[A-Za-z][A-Za-z0-9+.-]*:\/\/[^/]*/, '')
    .replace(/^(?:[A-Za-z]:(?=\/)|node:|file:|webpack-internal:)/, '');
  const segments: string[] = [];
  for (const segment of path.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') segments.pop();
    else segments.push(cleanSegment(segment));
  }
  return { absolute: path.startsWith('/'), segments };
}

function cleanSegment(segment: string): string {
  const prefix = segment.startsWith('@') ? '@' : '';
  return prefix + segment.slice(prefix.length).replace(/[^A-Za-z0-9_.$+~()[\]-]+/g, '_');
}

function dropRoot(segments: string[], projectRoot: string | undefined): string[] {
  const startsWith = (root: readonly string[]) =>
    root.length > 0 && root.every((name, index) => segments[index] === name);
  const root = projectRoot === undefined ? [] : parsePath(projectRoot).segments;
  if (startsWith(root)) return segments.slice(root.length);
  if (HOME_DIRECTORIES.has(segments[0] ?? '')) return segments.slice(2);
  if (segments[0] === 'root') return segments.slice(1);
  const deployment = DEPLOYMENT_ROOTS.find(startsWith);
  return segments.slice(deployment?.length ?? 0);
}

function dropLayers(segments: string[]): string[] {
  const first = segments.findIndex((segment) => !WEBPACK_LAYERS.has(segment));
  return first < 0 ? [] : segments.slice(first);
}

function lastSegments(segments: string[]): string[] {
  let start = segments.length;
  let length = -1;
  while (start > 0) {
    length += 1 + (segments[start - 1]?.length ?? 0);
    if (length > MAX_PATH) break;
    start -= 1;
  }
  if (start < segments.length) return segments.slice(start);
  return segments.slice(-1).map((segment) => segment.slice(-MAX_PATH));
}

export function sanitizeFunction(raw: string | null): string | null {
  if (raw === null) return null;
  const name = raw.replace(/^(?:async |new )+/, '').replace(/ \[as [^\]]*\]$/, '');
  if (name === '' || /[ \t\n\r\f\v@]/.test(name)) return null;
  const clean = name.replace(/[^A-Za-z0-9_$.<>#]+/g, '_');
  return clean.length > MAX_FUNCTION ? null : clean;
}

export function sanitizeErrorType(raw: string): string {
  return /^[A-Za-z_$][A-Za-z0-9_$.]{0,199}$/.test(raw) ? raw : 'UnknownError';
}
