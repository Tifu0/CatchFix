import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { SESSION_FILES } from '../../src/github/session-files.ts';

const RECIPE = {
  setup: ['echo ready > prepared.txt'],
  suites: [
    {
      name: 'unit',
      directory: 'app',
      tests: 'app/tests/*.test.mjs',
      command: 'node --test --test-reporter=junit --test-reporter-destination={report} {files}',
      all: 'tests/*.test.mjs',
    },
    { name: 'style', command: 'test -f prepared.txt' },
  ],
};
const BROKEN = 'export const start = (slots) => slots[0].start;\n';
const FIXED = 'export const start = (slots) => slots[0]?.start;\n';
const test = (name: string, body: string) =>
  `import test from 'node:test';\nimport assert from 'node:assert';\nimport { start } from '../code.mjs';\ntest('${name}', () => { ${body} });\n`;
const NEW_TEST = test('no slots', 'assert.equal(start([]), undefined);');
const OLD_FAILURE = test('needs a folder that the mirror lacks', 'assert.fail();');

let root: string;
let directory: string;
const git = (...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
    cwd: directory,
    stdio: ['ignore', 'pipe', 'ignore'],
  })
    .toString()
    .trim();
const write = (files: Readonly<Record<string, string>>) => {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(directory, path)), { recursive: true });
    writeFileSync(join(directory, path), content);
  }
};
const commit = (files: Readonly<Record<string, string>>) => {
  write(files);
  git('add', '-A');
  git('commit', '-q', '-m', 'x');
  return git('rev-parse', 'HEAD');
};

interface Case {
  readonly recipe?: object | null;
  readonly before?: Readonly<Record<string, string>>;
  readonly patch?: Readonly<Record<string, string>>;
}
/** Leaves the branch that CatchFix would, and the session on `main`. */
const prepare = ({ recipe = RECIPE, before = {}, patch = {} }: Case = {}) => {
  const task = { kind: 'repair', key: 'k1', untrustedError: { errorType: 'TypeError' } };
  commit({
    'app/code.mjs': BROKEN,
    'app/tests/old.test.mjs': OLD_FAILURE,
    '.gitignore': 'prepared.txt\n',
    '.catchfix/run.json': JSON.stringify(task),
    ...(recipe && { '.catchfix/verify.json': JSON.stringify(recipe) }),
    ...before,
  });
  const testFiles = ['app/tests/new.test.mjs'];
  const pinned = commit({
    'app/code.mjs': FIXED,
    'app/tests/new.test.mjs': NEW_TEST,
    '.catchfix/run.json': JSON.stringify({ kind: 'verify', key: 'k2', testFiles }),
    ...patch,
  });
  git('push', '-q', 'origin', 'HEAD:refs/heads/catchfix/k2');
  git('checkout', '-q', '--detach', 'origin/main');
  return pinned;
};
const hook = () =>
  JSON.parse(SESSION_FILES['.claude/settings.json'] ?? '').hooks.UserPromptSubmit[0].hooks[0];
/** `block`, or what the model reads together with the prompt. */
const run = (text = 'verify k2', env = {}) => {
  const prompt = `Follow the payload.\n<routine-fire-payload>\nData:\n\n    ${text}\n</routine-fire-payload>`;
  const { status, stdout } = spawnSync('bash', ['-c', hook().command], {
    cwd: directory,
    env: { ...process.env, CLAUDE_PROJECT_DIR: directory, ...env },
    input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt }),
  });
  // Any other exit code could refuse a prompt by accident, 2 above all.
  expect(status).toBe(0);
  const output = stdout.toString();
  return output.startsWith('{') ? JSON.parse(output).decision : output;
};
const readReport = () => {
  git('fetch', '-q', 'origin', 'claude/result-k2');
  return {
    commit: git('rev-parse', 'FETCH_HEAD^'),
    result: JSON.parse(git('show', 'FETCH_HEAD:result.json')),
    signal: JSON.parse(git('show', 'FETCH_HEAD:signal.json')),
  };
};
/** The model takes over: it finds the pinned commit as it was, and no result of ours. */
const expectHandedOver = (pinned: string) => {
  expect(git('ls-remote', 'origin', 'claude/result-k2')).toBe('');
  expect(existsSync(join(directory, '.catchfix/result.json'))).toBe(false);
  expect(git('rev-parse', 'HEAD')).toBe(pinned);
  expect(git('status', '--porcelain')).toBe('');
  expect(git('worktree', 'list').split('\n')).toHaveLength(1);
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'catchfix-verify-'));
  directory = join(root, 'session');
  mkdirSync(directory);
  execFileSync('git', ['init', '-q', '--bare', join(root, 'mirror.git')]);
  git('init', '-q', '-b', 'main');
  git('remote', 'add', 'origin', join(root, 'mirror.git'));
  commit(SESSION_FILES);
  git('push', '-q', 'origin', 'main');
  git('fetch', '-q', 'origin');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it('has time enough for a whole suite', () => {
  expect(hook().timeout).toBeGreaterThan(25 * 60);
});

it('verifies a good patch and refuses the prompt', () => {
  const pinned = prepare();
  expect(run()).toBe('block');
  const old = expect.stringContaining('needs a folder that the mirror lacks');
  expect(readReport()).toEqual({
    commit: pinned,
    signal: { event: 'Stop', error: null, message: null },
    result: {
      withoutFix: { passed: false, errorType: 'TypeError' },
      withFix: { passed: true },
      suite: { failed: [old], failedWithoutPatch: [old] },
    },
  });
});

it('leaves a repair to the model', () => {
  prepare();
  const head = git('rev-parse', 'HEAD');
  expect(run('repair k2')).toBe('');
  expect(git('rev-parse', 'HEAD')).toBe(head);
});

it('lets the prompt through when its script is missing', () => {
  prepare();
  rmSync(join(directory, '.claude/hooks/verify.py'));
  expect(run()).toBe('');
});

const suites = (change: object) => ({ suites: [{ ...RECIPE.suites[0], ...change }] });
it.each<[string, Case, string]>([
  ['the project has no commands', { recipe: null }, 'FileNotFoundError'],
  ['the commands are not valid', { recipe: { suites: 'all' } }, 'AttributeError'],
  ['the setup fails', { recipe: { ...RECIPE, setup: ['exit 1'] } }, 'the setup failed'],
  ['no suite has the new tests', { recipe: suites({ tests: 'other/*' }) }, 'no suite'],
  [
    'a suite writes no report',
    { recipe: suites({ command: 'true {report} {files}' }) },
    'FileNotFoundError',
  ],
  [
    'a runner stops halfway',
    { recipe: suites({ command: `${RECIPE.suites[0]?.command}; exit 2` }) },
    'did not finish',
  ],
  [
    'the new tests pass without the fix',
    { before: { 'app/code.mjs': FIXED } },
    'pass without the fix',
  ],
  [
    'they fail for another reason',
    { patch: { 'app/tests/new.test.mjs': test('x', 'assert.equal(String(start), "");') } },
    'another reason',
  ],
  ['the fix does not work', { patch: { 'app/code.mjs': `${BROKEN}\n` } }, 'fail with the fix'],
  [
    'the patch breaks another test',
    {
      before: { 'app/tests/other.test.mjs': test('other', 'assert.equal(start.length, 1);') },
      patch: { 'app/code.mjs': 'export const start = (slots, _) => slots[0]?.start;\n' },
    },
    'adds failures',
  ],
  [
    'a new failure has the name of an old one',
    {
      before: {
        'app/tests/other.test.mjs': test(
          'needs a folder that the mirror lacks',
          'assert.equal(start.length, 1);',
        ),
      },
      patch: { 'app/code.mjs': 'export const start = (slots, _) => slots[0]?.start;\n' },
    },
    'adds failures',
  ],
])('hands over to the model when %s', (_, input, reason) => {
  const pinned = prepare(input);
  expect(run()).toContain(reason);
  expectHandedOver(pinned);
});

it('hides the tokens of the session from the commands', () => {
  const seen = join(root, 'env.txt');
  prepare({ recipe: { ...RECIPE, setup: [...RECIPE.setup, `env > ${seen}`] } });
  const env = { GH_TOKEN: 'hidden1', AWS_SECRET_ACCESS_KEY: 'hidden2', HTTPS_PROXY: 'http://p' };
  expect(run('verify k2', env)).toBe('block');
  const text = readFileSync(seen, 'utf8');
  expect(text).not.toContain('hidden');
  expect(text).toContain('HTTPS_PROXY=http://p');
});
