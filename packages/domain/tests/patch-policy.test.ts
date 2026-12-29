import { describe, expect, it } from 'vitest';
import {
  checkEvidence,
  type Evidence,
  type FileChange,
  type PatchRules,
  reviewPatch,
} from '../src/index.ts';

const file = (path: string, change: Partial<FileChange> = {}): FileChange => ({
  path,
  previousPath: null,
  status: 'modified',
  kind: 'file',
  readable: true,
  addedLines: ['x = 1'],
  removedLines: ['x = 0'],
  ...change,
});
const newTest = file('backend/tests/test_prices.py', {
  status: 'added',
  addedLines: ['def test_empty_price():', '    assert parse("") is None'],
  removedLines: [],
});
const rules: PatchRules = {
  highImpact: ['backend/app/auth/**', 'backend/app/finance/**'],
  normal: ['backend/app/**', 'backend/tests/**', 'frontend/src/**'],
  components: { backend: ['backend/**'], frontend: ['frontend/**'] },
  maxFiles: 10,
  maxLines: 300,
};
const source = file('backend/app/prices.py');
const review = (...files: FileChange[]) => reviewPatch(files, rules);
const reasons = (...files: FileChange[]) => review(...files).reasons;

describe('rejection', () => {
  it('accepts a small fix with a new test', () => {
    expect(review(source, newTest)).toEqual({
      verdict: 'accepted',
      impact: 'normal',
      reasons: [],
      scope: { files: 2, lines: 4, components: ['backend'] },
    });
  });

  it('rejects a file whose content cannot be read', () => {
    const image = file('backend/app/logo.png', { readable: false });
    expect(reasons(image, newTest)).toEqual(['unreadable_file']);
  });

  it('rejects an empty patch', () => {
    expect(review()).toMatchObject({ verdict: 'rejected', reasons: ['empty_patch'] });
  });

  it.each([
    '.github/workflows/ci.yml',
    '.GitHub/workflows/ci.yml',
    'frontend/.claude/settings.json',
    '.catchfix/run.json',
    '.cursor/rules',
    '.husky/pre-commit',
    '.gitattributes',
    '.gitmodules',
    '.mcp.json',
    'backend/CLAUDE.md',
    'AGENTS.md',
    'claude.local.md',
  ])('vetoes %s, as the new or the old name of a file', (path) => {
    expect(reasons(file(path), newTest)).toEqual(['vetoed_path']);
    const moved = file('backend/app/x.py', { status: 'renamed', previousPath: path });
    expect(reasons(moved, newTest)).toEqual(['vetoed_path']);
  });

  it.each([
    'backend/app/../../.github/workflows/ci.yml',
    '/etc/passwd',
    'C:/x.py',
    'backend\\app\\x.py',
    'backend//x.py',
    './x.py',
    'backend/app./x.py',
    'backend/x.py ',
    'backend/\u200bx.py',
    'backend/x\n.py',
    '',
  ])('rejects the unsafe path %j', (path) => {
    expect(reasons(file(path), newTest)).toContain('unsafe_path');
  });

  it.each(['symlink', 'submodule'] as const)('rejects a %s', (kind) => {
    expect(reasons(file('backend/app/x.py', { kind }), newTest)).toEqual(['special_file']);
  });

  it('requires a new test', () => {
    expect(reasons(source)).toEqual(['no_new_test']);
    const helper = file('backend/tests/helpers.py', { status: 'added', addedLines: ['x = 1'] });
    expect(reasons(source, helper)).toEqual(['no_new_test']);
    const outside = file('backend/app/x.py', { addedLines: ['def test_x():'] });
    expect(reasons(outside)).toEqual(['no_new_test']);
  });

  it.each([
    "  it('loads', () => {",
    "test.each([1])('loads %s', (n) => {",
    'it.each([',
    '    async def test_loads(client):',
  ])('recognises the new test %j', (line) => {
    const change = file('frontend/src/a.test.ts', { addedLines: [line], removedLines: [] });
    expect(reasons(change)).toEqual([]);
  });

  it('rejects a deleted test file, a removed test and a test file renamed out of the suite', () => {
    const deleted = file('backend/tests/test_a.py', { status: 'deleted', addedLines: [] });
    expect(reasons(deleted, newTest)).toEqual(['tests_removed']);
    const removed = file('backend/tests/test_a.py', { removedLines: ['def test_a():'] });
    expect(reasons(removed, newTest)).toEqual(['tests_removed']);
    const renamed = file('backend/app/a.py', {
      status: 'renamed',
      previousPath: 'backend/tests/test_a.py',
      addedLines: [],
      removedLines: [],
    });
    expect(reasons(renamed, newTest)).toEqual(['tests_removed']);
  });

  it('accepts a test that moves, but does not count it as new', () => {
    const from = file('backend/tests/test_a.py', {
      addedLines: [],
      removedLines: ['def test_a():'],
    });
    const to = file('backend/tests/test_b.py', { addedLines: ['def test_a():'], removedLines: [] });
    expect(reasons(from, to, newTest)).toEqual([]);
    expect(reasons(from, to)).toEqual(['no_new_test']);
  });

  it('rejects a test that is replaced by another', () => {
    const swapped = file('backend/tests/test_a.py', {
      addedLines: ['def test_b():'],
      removedLines: ['def test_a():'],
    });
    expect(reasons(swapped)).toContain('tests_removed');
  });

  it.each([
    "it.skip('a', () => {})",
    "describe.only('a', () => {})",
    "it.concurrent.skip('a')",
    "test.fixme('a')",
    "it.todo('a')",
    "it.fails('a', () => {})",
    "xit('a', () => {})",
    '@pytest.mark.skipif(True)',
    '@pytest.mark.xfail',
    'pytest.skip("later")',
    '@unittest.skip("later")',
    'self.skipTest("later")',
  ])('rejects the skip mark %j', (line) => {
    const change = file('frontend/src/a.test.ts', { addedLines: [line] });
    expect(reasons(change, newTest)).toContain('tests_skipped');
  });
});

describe('impact', () => {
  const impactOf = (...files: FileChange[]) => {
    const result = review(...files, newTest);
    return result.verdict === 'accepted' ? [result.impact, ...result.reasons] : result.reasons;
  };

  it.each([
    'package.json',
    'frontend/package.json',
    'frontend/pnpm-lock.yaml',
    'backend/requirements-dev.txt',
    'backend/pyproject.toml',
    'backend/alembic/versions/1.py',
    'supabase/config.toml',
    'backend/app/db/migrations/0001.py',
    'backend/app/schema.sql',
    'Dockerfile',
    'vercel.json',
    'render.yaml',
    'frontend/next.config.ts',
    'frontend/vitest.config.ts',
    'backend/tests/conftest.py',
    'backend/app/auth/session.py',
    'backend/app/finance/returns.py',
    'Backend/App/Finance/returns.py',
  ])('is high for %s', (path) => {
    expect(impactOf(file(path)).slice(0, 2)).toEqual(['high', 'high_impact_path']);
  });

  it('applies the strictest level of all files, on both sides of a rename', () => {
    expect(impactOf(source, file('backend/app/finance/x.py'))).toContain('high');
    const moved = file('backend/app/x.py', {
      status: 'renamed',
      previousPath: 'backend/app/finance/x.py',
    });
    expect(impactOf(moved)).toEqual(['high', 'high_impact_path']);
  });

  it('is high for a path that no rule covers', () => {
    expect(impactOf(file('worker/main.py'))).toEqual(['high', 'unclassified_path']);
  });

  it('is high above the file or line limit, not at it', () => {
    const many = (count: number) => [...Array(count)].map((_, i) => file(`backend/app/m${i}.py`));
    expect(impactOf(...many(9))).toEqual(['normal']);
    expect(impactOf(...many(10))).toEqual(['high', 'too_many_files']);
    const lines = (count: number) =>
      file('backend/app/a.py', { addedLines: Array(count).fill('') });
    expect(impactOf(lines(297))).toEqual(['normal']);
    expect(impactOf(lines(298))).toEqual(['high', 'too_many_lines']);
  });

  it('is high with more than one component', () => {
    expect(impactOf(source, file('frontend/src/a.ts'))).toEqual(['high', 'several_components']);
  });
});

describe('evidence', () => {
  const commit = 'a'.repeat(40);
  const good: Evidence = {
    commit,
    withoutFix: { passed: false, errorType: 'app.errors.PriceError' },
    withFix: { passed: true },
    suite: { failed: [], failedWithoutPatch: [] },
  };
  const check = (change: Partial<Evidence>) =>
    checkEvidence({ ...good, ...change }, { commit, errorType: 'PriceError' });

  it('accepts a test that fails with the same error and passes with the fix', () => {
    expect(check({})).toEqual([]);
  });

  it('accepts failures of the suite that were there without the patch', () => {
    const suite = { failed: ['a'], failedWithoutPatch: ['a', 'b'] };
    expect(check({ suite })).toEqual([]);
  });

  it.each<[string, Partial<Evidence>]>([
    ['wrong_commit', { commit: 'b'.repeat(40) }],
    ['not_reproduced', { withoutFix: { passed: true, errorType: null } }],
    ['different_error', { withoutFix: { passed: false, errorType: 'ImportError' } }],
    ['different_error', { withoutFix: { passed: false, errorType: null } }],
    ['fix_failed', { withFix: { passed: false } }],
    ['suite_failed', { suite: { failed: ['a', 'b'], failedWithoutPatch: ['a'] } }],
  ])('reports %s', (reason, change) => {
    expect(check(change)).toEqual([reason]);
  });
});
