import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface TreeEntry {
  readonly path: string;
  readonly mode: string;
  readonly type?: string;
  readonly sha?: string | null;
  readonly content?: string;
}

const IDENTITY = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com'];

/** The part of the GitHub API that the adapters use, over real Git repositories. */
export function createFakeGitHub(names: readonly string[]) {
  const root = mkdtempSync(join(tmpdir(), 'catchfix-'));
  const calls: { method: string; path: string; body: unknown }[] = [];
  const directory = (repository: string) => join(root, repository.replace('/', '__'));
  const git = (repository: string, args: readonly string[], input?: string | Buffer, env = {}) =>
    execFileSync('git', [...IDENTITY, ...args], {
      cwd: directory(repository),
      input: input ?? '',
      env: { ...process.env, ...env },
      stdio: ['pipe', 'pipe', 'ignore'],
    });
  const text = (...args: Parameters<typeof git>) =>
    git(...args)
      .toString()
      .trim();
  for (const name of names) {
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', directory(name)]);
  }

  const writeTree = (repository: string, entries: readonly TreeEntry[], base?: string) => {
    const env = { GIT_INDEX_FILE: join(root, `index-${Math.random()}`) };
    if (base) git(repository, ['read-tree', base], '', env);
    const lines = entries.map(({ path, mode, sha, content }) => {
      if (sha === null) return `0 ${'0'.repeat(40)}\t${path}\n`;
      return `${mode} ${sha ?? text(repository, ['hash-object', '-w', '--stdin'], content)}\t${path}\n`;
    });
    git(repository, ['update-index', '--index-info'], lines.join(''), env);
    return text(repository, ['write-tree'], '', env);
  };
  const commit = (
    repository: string,
    entries: readonly TreeEntry[],
    { base, branch }: { base?: string; branch?: string } = {},
  ) => {
    const tree = writeTree(repository, entries, base);
    const parents = base ? ['-p', base] : [];
    const sha = text(repository, ['commit-tree', tree, ...parents, '-m', 'Change']);
    if (branch) git(repository, ['update-ref', `refs/heads/${branch}`, sha]);
    return sha;
  };
  const listTree = (repository: string, tree: string) =>
    text(repository, ['ls-tree', '-r', '-t', '-z', tree])
      .split('\0')
      .filter(Boolean)
      .map((line) => {
        const [meta = '', path = ''] = line.split('\t');
        const [mode, type, sha] = meta.split(' ');
        return { path, mode, type, sha };
      });

  const compare = (repository: string, base: string, head: string) => {
    const mergeBase = text(repository, ['merge-base', base, head]);
    const status = base === head ? 'identical' : mergeBase === base ? 'ahead' : 'diverged';
    const raw = text(repository, ['diff-tree', '-r', '-M', '-z', '--no-commit-id', base, head]);
    const parts = raw.split('\0').filter(Boolean);
    const files: object[] = [];
    while (parts.length > 0) {
      const [, , , sha, kind = ''] = (parts.shift() ?? '').split(' ');
      const first = parts.shift() ?? '';
      const renamed = kind.startsWith('R');
      const filename = renamed ? (parts.shift() ?? '') : first;
      const names = { A: 'added', M: 'modified', D: 'removed', R: 'renamed', T: 'changed' };
      const diff = text(repository, ['diff', '-M', base, head, '--', first, filename]);
      const start = diff.indexOf('\n@@');
      files.push({
        filename,
        sha,
        status: names[kind[0] as keyof typeof names],
        ...(renamed && { previous_filename: first }),
        ...(start >= 0 && { patch: diff.slice(start + 1) }),
      });
    }
    return { status, merge_base_commit: { sha: mergeBase }, files };
  };

  const answer = (method: string, repository: string, path: string, body: never) => {
    const { sha, tree, base_tree, parents, message, ref, content, encoding } = body as {
      sha: string;
      tree: never;
      base_tree?: string;
      parents: string[];
      message: string;
      ref: string;
      content: string;
      encoding: 'base64' | 'utf-8';
    };
    const tail = path.split('/').slice(2).join('/');
    switch (`${method} ${path.split('/').slice(0, 2).join('/')}`) {
      case 'GET git/commits':
        return {
          sha: tail,
          tree: { sha: text(repository, ['rev-parse', `${tail}^{tree}`]) },
          parents: text(repository, ['rev-parse', `${tail}^@`])
            .split('\n')
            .filter(Boolean)
            .map((parent) => ({ sha: parent })),
        };
      case 'POST git/commits': {
        const flags = parents.flatMap((parent) => ['-p', parent]);
        return { sha: text(repository, ['commit-tree', tree, ...flags, '-m', message]) };
      }
      case 'GET git/trees':
        return { tree: listTree(repository, tail), truncated: false };
      case 'POST git/trees':
        // Neither does GitHub accept an empty one.
        if ((tree as unknown[]).length === 0) throw new Error('Invalid tree');
        return { sha: writeTree(repository, tree, base_tree) };
      case 'GET git/blobs': {
        const blob = git(repository, ['cat-file', 'blob', tail]);
        return { content: blob.toString('base64'), encoding: 'base64' };
      }
      case 'POST git/blobs': {
        const blob = Buffer.from(content, encoding === 'base64' ? 'base64' : 'utf8');
        return { sha: text(repository, ['hash-object', '-w', '--stdin'], blob) };
      }
      case 'GET git/ref':
        return { object: { sha: text(repository, ['rev-parse', '--verify', `refs/${tail}`]) } };
      case 'POST git/refs':
        git(repository, ['update-ref', ref, sha, '0'.repeat(40)]);
        return {};
      case 'PATCH git/refs':
        git(repository, ['update-ref', `refs/${tail}`, sha]);
        return {};
      case 'DELETE git/refs':
        git(repository, ['update-ref', '-d', `refs/${tail}`]);
        return null;
      case 'GET ':
        return { default_branch: 'main' };
      case 'POST pulls':
        return { number: 12 };
      case 'POST pulls/12/requested_reviewers':
        return { number: 12 };
      case 'POST issues':
        return { number: 13 };
      default: {
        const range = /^compare\/(\w+)\.\.\.(\w+)$/.exec(path);
        if (method === 'GET' && range) return compare(repository, range[1] ?? '', range[2] ?? '');
        throw new Error(`Not in the fake: ${method} ${path}`);
      }
    }
  };

  return {
    calls,
    git: (repository: string, ...args: string[]) => text(repository, args),
    path: directory,
    commit,
    remove: () => rmSync(root, { recursive: true, force: true }),
    fetch: async (url: string, init: RequestInit): Promise<Response> => {
      const { pathname } = new URL(url);
      const method = init.method ?? 'GET';
      const body = init.body ? JSON.parse(String(init.body)) : {};
      calls.push({ method, path: decodeURIComponent(pathname), body });
      if (pathname.endsWith('/installation')) return Response.json({ id: 9 });
      if (pathname.endsWith('/access_tokens')) {
        return Response.json({ token: 'token', expires_at: '2100-01-01T00:00:00Z' });
      }
      const [, , owner, name, ...rest] = decodeURIComponent(pathname).split('/');
      try {
        const result = answer(method, `${owner}/${name}`, rest.join('/'), body as never);
        return result === null ? new Response(null, { status: 204 }) : Response.json(result);
      } catch (error) {
        if (error instanceof Error && error.message.startsWith('Not in')) throw error;
        return Response.json({}, { status: method === 'GET' ? 404 : 422 });
      }
    },
  };
}
