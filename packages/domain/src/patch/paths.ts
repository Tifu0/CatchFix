const VETOED_NAMES = new Set(['.mcp.json', 'claude.md', 'claude.local.md', 'agents.md']);
const VETOED_DIRECTORIES = new Set(['.claude', '.catchfix', '.cursor', '.husky']);

const TEST_FILES = compileGlobs([
  '**/tests/**',
  '**/__tests__/**',
  '**/test_*.py',
  '**/*_test.py',
  '**/*.test.*',
  '**/*.spec.*',
]);

const ALWAYS_HIGH_IMPACT = compileGlobs([
  // Dependencies
  '**/package.json',
  '**/package-lock.json',
  '**/pnpm-lock.yaml',
  '**/pnpm-workspace.yaml',
  '**/yarn.lock',
  '**/.npmrc',
  '**/requirements*.txt',
  '**/requirements/**',
  '**/pyproject.toml',
  '**/setup.py',
  '**/setup.cfg',
  '**/uv.lock',
  '**/poetry.lock',
  '**/pipfile*',
  // Database
  '**/migrations/**',
  '**/alembic/**',
  '**/alembic.ini',
  '**/supabase/**',
  '**/*.sql',
  // Deployment and build
  '**/dockerfile*',
  '**/docker-compose*',
  '**/procfile',
  '**/vercel.json',
  '**/render.yaml',
  '**/next.config.*',
  '**/.env*',
  // Test runners: these files can skip tests without touching any
  '**/conftest.py',
  '**/pytest.ini',
  '**/tox.ini',
  '**/vitest.config.*',
  '**/vitest.workspace.*',
  '**/jest.config.*',
  '**/playwright.config.*',
]);

export type PathMatcher = (path: string) => boolean;

/** `**` crosses directories and `*` does not. A leading `**` followed by `/` also matches none. */
export function compileGlobs(globs: readonly string[]): PathMatcher {
  const patterns = globs.map((glob) => {
    const source = glob
      .toLowerCase()
      .replace(/[\\^$.+?()[\]{}|]/g, '\\$&')
      .replace(/\*\*\/|\*\*|\*/g, (star) =>
        star === '**/' ? '(?:.*/)?' : star === '**' ? '.*' : '[^/]*',
      );
    return new RegExp(`^${source}$`);
  });
  return (path) => patterns.some((pattern) => pattern.test(path.toLowerCase()));
}

export function isSafePath(path: string): boolean {
  if (/\p{C}|\\|^[A-Za-z]:/u.test(path)) return false;
  // Some file systems drop a trailing dot or space, which would turn `x. ` into another path.
  // This also covers `.`, `..`, and the empty segment of an absolute path.
  return path.split('/').every((segment) => segment !== '' && !/[. ]$/.test(segment));
}

export function isVetoedPath(path: string): boolean {
  const segments = path.toLowerCase().split('/');
  return (
    segments.some((name) => name.startsWith('.git') || VETOED_DIRECTORIES.has(name)) ||
    VETOED_NAMES.has(segments.at(-1) ?? '')
  );
}

export const isTestFile: PathMatcher = TEST_FILES;
export const isAlwaysHighImpact: PathMatcher = ALWAYS_HIGH_IMPACT;
