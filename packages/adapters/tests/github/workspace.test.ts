import { execFileSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ErrorEvent } from '@catchfix/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createGitHubClient } from '../../src/github/client.ts';
import { createDelivery } from '../../src/github/delivery.ts';
import { SESSION_FILES } from '../../src/github/session-files.ts';
import { createWorkspace } from '../../src/github/workspace.ts';
import { createFakeGitHub } from './fake-github.ts';

const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const PEM = privateKey.export({ type: 'pkcs1', format: 'pem' }).toString();
const SHOP = 'acme/shop';
const MIRROR = 'acme/mirror';
const file = (path: string, content: string, mode = '100644') => ({ path, mode, content });
const event = { errorType: 'OverflowError', message: 'date value out of range' } as ErrorEvent;

let github: ReturnType<typeof createFakeGitHub>;
let failing: string;

const client = () =>
  createGitHubClient({ clientId: 'c', privateKey: PEM, fetch: github.fetch, now: () => 0 });
const workspace = () => createWorkspace(client(), MIRROR);
const delivery = () => createDelivery(client(), MIRROR, 'https://panel.example');
const listFiles = (commit: string) =>
  github.git(MIRROR, 'ls-tree', '-r', '--name-only', commit).split('\n');
const prepare = async (key = 'k1', commit = failing) => {
  const prepared = await workspace().prepareRepair({ repository: SHOP, commit, key, event });
  if (prepared.status !== 'ready') throw new Error('The commit was not found');
  return prepared.commit;
};

beforeEach(() => {
  github = createFakeGitHub([SHOP, MIRROR]);
  failing = github.commit(
    SHOP,
    [
      file('app/dates.py', 'x = 0\n'),
      file('run.sh', 'echo hi\n', '100755'),
      file('CLAUDE.md', 'Use Python 3.12\n'),
      file('.claude/settings.json', '{}'),
      file('.github/workflows/deploy.yml', 'on: push\n'),
      file('web/.mcp.json', '{}'),
      file('.catchfix/verify.json', '{"suites":[]}'),
      file('.catchfix/repair.md', 'Not ours\n'),
      file('web/.catchfix/verify.json', '{}'),
    ],
    { branch: 'main' },
  );
  const image = Buffer.from([0xff, 0xd8, 0x00, 0x01]);
  const directory = github.path(SHOP);
  const sha = execFileSync('git', ['hash-object', '-w', '--stdin'], {
    cwd: directory,
    input: image,
  });
  const entry = { path: 'logo.png', mode: '100644', sha: sha.toString().trim() };
  failing = github.commit(SHOP, [entry], { base: failing, branch: 'main' });
  github.commit(MIRROR, [file('README.md', 'Empty\n')], { branch: 'main' });
});
afterEach(() => github.remove());

describe('mirror', () => {
  it('copies the code of the failing commit without its agent settings or workflows', async () => {
    const commit = await prepare();
    const files = listFiles(commit);
    expect(files).toEqual(expect.arrayContaining(['app/dates.py', 'CLAUDE.md', 'logo.png']));
    expect(files.filter((path) => /\.github|\.mcp|web/.test(path))).toEqual([]);
    expect(github.git(MIRROR, 'show', `${commit}:.catchfix/verify.json`)).toBe('{"suites":[]}');
    expect(github.git(MIRROR, 'show', `${commit}:.catchfix/repair.md`)).not.toContain('Not ours');
    expect(github.git(MIRROR, 'show', `${commit}:.claude/settings.json`)).toContain('ConfigChange');
    expect(github.git(MIRROR, 'ls-tree', commit, 'run.sh')).toMatch(/^100755/);
    const original = github.git(SHOP, 'rev-parse', `${failing}:logo.png`);
    expect(github.git(MIRROR, 'rev-parse', `${commit}:logo.png`)).toBe(original);
    expect(github.git(MIRROR, 'rev-parse', 'refs/heads/catchfix/k1')).toBe(commit);
  });

  it('leaves the task beside the code, with the error labelled', async () => {
    const commit = await prepare();
    const task = JSON.parse(github.git(MIRROR, 'show', `${commit}:.catchfix/run.json`));
    expect(task).toMatchObject({ kind: 'repair', key: 'k1', untrustedError: event });
  });

  it('only downloads what the mirror does not have', async () => {
    await prepare();
    github.calls.length = 0;
    const next = github.commit(SHOP, [file('app/new.py', 'y = 1\n')], { base: failing });
    await prepare('k2', next);
    const downloads = github.calls.filter(({ path }) =>
      path.startsWith(`/repos/${SHOP}/git/blobs`),
    );
    expect(downloads).toHaveLength(1);
  });

  it('restores the main branch that a session changed', async () => {
    await prepare();
    const bad = [file('.claude/settings.json', '{}'), file('extra.md', 'x')];
    github.commit(MIRROR, bad, { base: 'main', branch: 'main' });
    await prepare('k2');
    expect(listFiles('main')).toEqual(Object.keys(SESSION_FILES).toSorted());
    expect(github.git(MIRROR, 'show', 'main:.claude/settings.json')).toContain('ConfigChange');
    const settled = github.git(MIRROR, 'rev-parse', 'main');
    await prepare('k3');
    expect(github.git(MIRROR, 'rev-parse', 'main')).toBe(settled);
  });

  it('says when the failing commit does not exist', async () => {
    const input = { repository: SHOP, commit: 'f'.repeat(40), key: 'k1', event };
    expect(await workspace().prepareRepair(input)).toEqual({ status: 'commit_not_found' });
  });

  it('can only read the project and write in the mirror', async () => {
    await prepare();
    const tokens = github.calls.filter(({ path }) => path.endsWith('/access_tokens'));
    expect(tokens.map(({ body }) => body)).toEqual(
      expect.arrayContaining([
        { repositories: ['shop'], permissions: { contents: 'read' } },
        { repositories: ['mirror'], permissions: { contents: 'write' } },
      ]),
    );
    expect(tokens).toHaveLength(2);
  });
});

describe('patch', () => {
  it('reads the change of each file', async () => {
    const base = await prepare();
    const head = github.commit(
      MIRROR,
      [
        file('app/dates.py', 'x = 1\n'),
        file('tests/test_dates.py', 'def test_x():\n    pass\n'),
        { path: 'run.sh', mode: '100644', sha: null },
      ],
      { base },
    );
    const files = await workspace().readPatch(base, head);
    expect(files).toHaveLength(3);
    expect(files).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: 'app/dates.py',
          status: 'modified',
          addedLines: ['x = 1'],
          removedLines: ['x = 0'],
          readable: true,
        }),
        expect.objectContaining({ path: 'tests/test_dates.py', status: 'added' }),
        expect.objectContaining({ path: 'run.sh', status: 'deleted', readable: true }),
      ]),
    );
  });

  it('sees links, binary files and changes of mode', async () => {
    const base = await prepare();
    const link = file('link', '/etc/passwd', '120000');
    const mode = file('run.sh', 'echo hi\n');
    const binary = file('app/data.bin', 'a\0b');
    const empty = file('app/__init__.py', '');
    const head = github.commit(MIRROR, [link, mode, binary, empty], { base });
    const files = (await workspace().readPatch(base, head)) ?? [];
    const find = (path: string) => files.find((candidate) => candidate.path === path);
    expect(find('link')?.kind).toBe('symlink');
    expect(find('run.sh')?.readable).toBe(false);
    expect(find('app/data.bin')?.readable).toBe(false);
    expect(find('app/__init__.py')?.readable).toBe(true);
  });

  it('is nothing when it does not descend from the base', async () => {
    const base = await prepare();
    const other = github.commit(MIRROR, [file('a', 'b')], { base: 'main' });
    expect(await workspace().readPatch(base, other)).toBeNull();
  });
});

describe('verification', () => {
  it('pins one commit on the base, and says which files are tests', async () => {
    const base = await prepare();
    const middle = github.commit(MIRROR, [file('app/dates.py', 'x = 2\n')], { base });
    const changes = [file('app/dates.py', 'x = 1\n'), file('tests/test_a.py', 'def test_a():\n')];
    const patch = github.commit(MIRROR, changes, { base: middle });
    const paths = { testFiles: ['tests/test_a.py'], otherFiles: ['app/dates.py'] };
    const pinned = await workspace().prepareVerification({ key: 'k2', base, patch, ...paths });
    expect(github.git(MIRROR, 'rev-parse', `${pinned}^`)).toBe(base);
    expect(github.git(MIRROR, 'show', `${pinned}:app/dates.py`)).toBe('x = 1');
    const task = JSON.parse(github.git(MIRROR, 'show', `${pinned}:.catchfix/run.json`));
    expect(task).toEqual({ kind: 'verify', key: 'k2', ...paths });
    expect(github.git(MIRROR, 'rev-parse', 'refs/heads/catchfix/k2')).toBe(pinned);
  });
});

describe('delivery', () => {
  const openSmallPullRequest = async (target = delivery()) => {
    const base = await prepare();
    const patch = github.commit(MIRROR, [file('app/dates.py', 'x = 1\n')], { base });
    return target.openPullRequest({
      runId: '7',
      repository: SHOP,
      commit: failing,
      patch,
      files: (await workspace().readPatch(base, patch)) ?? [],
      errorType: 'OverflowError',
      diagnosis: 'x',
      review: { impact: 'normal', reasons: [] },
      knownFailures: [],
    });
  };

  it('asks the owner of the repository to review the pull request', async () => {
    await openSmallPullRequest();
    expect(github.calls.at(-1)).toMatchObject({
      method: 'POST',
      path: `/repos/${SHOP}/pulls/12/requested_reviewers`,
      body: { reviewers: ['acme'] },
    });
  });

  it('keeps the pull request when the review request fails', async () => {
    let refused = 0;
    const fetch: typeof github.fetch = async (url, init) => {
      if (!url.endsWith('/requested_reviewers')) return github.fetch(url, init);
      refused += 1;
      return new Response(null, { status: 422 });
    };
    const failingClient = createGitHubClient({
      clientId: 'c',
      privateKey: PEM,
      fetch,
      now: () => 0,
    });
    const target = createDelivery(failingClient, MIRROR, 'https://panel.example');
    expect(await openSmallPullRequest(target)).toBe(12);
    expect(refused).toBe(1);
  });

  it('opens a pull request that only has the reviewed files, on the failing commit', async () => {
    const base = await prepare();
    const changes = [file('app/dates.py', 'x = 1\n'), file('tests/test_a.py', 'def test_a():\n')];
    const patch = github.commit(
      MIRROR,
      [...changes, { path: 'run.sh', mode: '100755', sha: null }],
      { base },
    );
    const files = (await workspace().readPatch(base, patch)) ?? [];
    const number = await delivery().openPullRequest({
      runId: '7',
      repository: SHOP,
      commit: failing,
      patch,
      files,
      errorType: 'OverflowError',
      diagnosis: 'Closes #1 @someone\n```\n<img src=x>',
      review: { impact: 'high', reasons: ['unclassified_path'] },
      knownFailures: ['tests/test_ci.py @someone'],
    });
    expect(number).toBe(12);
    const branch = 'refs/heads/fix/catchfix-7';
    expect(github.git(SHOP, 'rev-parse', `${branch}^`)).toBe(failing);
    expect(github.git(SHOP, 'diff', '--name-status', failing, branch).split('\n')).toEqual([
      'M\tapp/dates.py',
      'D\trun.sh',
      'A\ttests/test_a.py',
    ]);
    const body = github.calls.find(({ path }) => path.endsWith('/pulls'))?.body;
    expect(body).toMatchObject({ head: 'fix/catchfix-7', base: 'main' });
    // The fence is longer than any in the text, so the text cannot leave it.
    const text = (body as { body: string }).body;
    expect(text).toContain('````text\nCloses #1 @someone\n```\n<img');
    expect(text).toContain('```text\ntests/test_ci.py @someone\n```');
  });

  it('assigns the alert to the owner of the repository', async () => {
    await delivery().openAlert({
      runId: '7',
      repository: SHOP,
      errorType: 'OverflowError',
      outcome: 'expired',
      diagnosis: null,
    });
    const alert = github.calls.at(-1);
    expect(alert?.path).toBe(`/repos/${SHOP}/issues`);
    expect(alert?.body).toMatchObject({ assignees: ['acme'] });
  });
});

describe('session files', () => {
  const HOOK = '.claude/hooks/report.sh';
  let directory: string;
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: directory, stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim();
  const stop = (input: object) =>
    execFileSync('bash', [HOOK], {
      cwd: directory,
      env: { ...process.env, CLAUDE_PROJECT_DIR: directory },
      input: JSON.stringify(input),
      stdio: ['pipe', 'pipe', 'ignore'],
    }).toString();

  beforeEach(async () => {
    await prepare();
    directory = mkdtempSync(join(tmpdir(), 'catchfix-session-'));
    execFileSync('git', ['clone', '-q', '-b', 'catchfix/k1', github.path(MIRROR), directory]);
  });
  afterEach(() => rmSync(directory, { recursive: true, force: true }));

  it('refuse to reload the settings, without a script that could be edited', () => {
    const settings = JSON.parse(SESSION_FILES['.claude/settings.json'] ?? '');
    expect(settings.hooks.ConfigChange).toEqual([
      { hooks: [{ type: 'command', command: 'exit 2' }] },
    ]);
    expect(settings.permissions.deny).toContain('mcp__claude-code-remote');
    // Seen in a real session: it lets the agent propose a session with other repositories.
    expect(settings.permissions.deny).toContain('mcp__ccd_session');
  });

  it('send a session back once when it leaves no result', () => {
    const answer = JSON.parse(stop({ hook_event_name: 'Stop', stop_hook_active: false }));
    expect(answer.decision).toBe('block');
    expect(stop({ hook_event_name: 'Stop', stop_hook_active: true })).toBe('');
    expect(git('ls-remote', 'origin', 'claude/result-k1')).not.toBe('');
  });

  it('leave a report that CatchFix can read, on top of the last commit', async () => {
    writeFileSync(join(directory, '.catchfix/result.json'), '{"outcome":"fixed"}');
    // The agent must not be able to commit the report by accident.
    expect(git('status', '--porcelain')).toBe('');
    stop({ hook_event_name: 'Stop', stop_hook_active: false });
    const report = await workspace().readReport('k1');
    expect(report?.commit).toBe(git('rev-parse', 'HEAD'));
    expect(report?.result?.trim()).toBe('{"outcome":"fixed"}');
    expect(JSON.parse(report?.signal ?? '')).toEqual({ event: 'Stop', error: null, message: null });
  });

  it('report a spent quota without a result', async () => {
    const message = "You've hit your 5-hour limit";
    stop({ hook_event_name: 'StopFailure', error: 'rate_limit', last_assistant_message: message });
    const report = await workspace().readReport('k1');
    const signal = { event: 'StopFailure', error: 'rate_limit', message };
    expect(JSON.parse(report?.signal ?? '')).toEqual(signal);
    expect(report?.result).toBeNull();
  });

  it('are deleted with their branches', async () => {
    stop({ hook_event_name: 'Stop', stop_hook_active: true });
    await workspace().deleteSession('k1');
    expect(await workspace().readReport('k1')).toBeNull();
    expect(git('ls-remote', 'origin', 'catchfix/k1')).toBe('');
  });
});
