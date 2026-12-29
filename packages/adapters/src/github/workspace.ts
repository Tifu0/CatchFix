import { createHash } from 'node:crypto';
import type { FileChange, Workspace } from '@catchfix/domain';
import { type GitHubClient, GitHubError, type RepositoryApi } from './client.ts';
import { SESSION_FILES } from './session-files.ts';

const PARALLEL_DOWNLOADS = 10;
/** Of text in one call that creates a tree. */
const MAX_TREE_BYTES = 1_000_000;
/** GitHub lists no more files in a comparison. */
const MAX_COMPARED_FILES = 300;
const SOURCE_BRANCH = 'catchfix/source';
const EMPTY_BLOB = 'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391';
const LEFT_OUT = new Set(['.github', '.claude', '.cursor', '.husky', '.mcp.json', '.catchfix']);
/** The commands of the project. The agent cannot change them: see `isVetoedPath`. */
const COMMANDS = '.catchfix/verify.json';
const isCopied = (path: string) =>
  path === COMMANDS || !path.split('/').some((name) => LEFT_OUT.has(name));

interface TreeEntry {
  readonly path: string;
  readonly mode: string;
  readonly type: string;
  readonly sha: string;
}
type NewEntry = Omit<TreeEntry, 'sha'> & ({ readonly sha: string } | { readonly content: string });

export function createWorkspace(github: GitHubClient, mirrorRepository: string): Workspace {
  const mirror = github(mirrorRepository, { contents: 'write' });

  const commitTree = async (tree: string, parents: readonly string[], message: string) => {
    const body = { tree, parents, message };
    return (await mirror<{ sha: string }>('git/commits', { body })).sha;
  };
  const setBranch = async (branch: string, sha: string) => {
    try {
      const body = { sha, force: true };
      await mirror(`git/refs/heads/${branch}`, { method: 'PATCH', body });
    } catch (error) {
      if (!isMissing(error)) throw error;
      await mirror('git/refs', { body: { ref: `refs/heads/${branch}`, sha } });
    }
  };

  /** Leaves `main` with the session files and nothing else. */
  const restoreMain = async (): Promise<string> => {
    const main = await findBranch(mirror, 'main');
    if (!main) throw new Error('The mirror has no main branch');
    const tree = await createTree(mirror, toEntries(SESSION_FILES));
    if (tree === (await readCommit(mirror, main)).tree) return main;
    const commit = await commitTree(tree, [main], 'Restore the session files');
    await setBranch('main', commit);
    return commit;
  };

  /** Copies the blobs that the mirror does not have. */
  const copyCode = async (project: RepositoryApi, tree: string): Promise<string> => {
    const entries = (await listTree(project, tree)).filter(
      ({ path, type }) => type === 'blob' && isCopied(path),
    );
    const source = await findBranch(mirror, SOURCE_BRANCH);
    const copied = source ? await listTree(mirror, (await readCommit(mirror, source)).tree) : [];
    const known = new Set(copied.map(({ sha }) => sha));
    const missing = entries.filter(({ sha }) => !known.has(sha));

    const kept = entries.filter(({ sha }) => known.has(sha));
    // GitHub refuses an empty tree, which is what the first copy would start from.
    let result = kept.length > 0 ? await createTree(mirror, kept) : undefined;
    let batch: NewEntry[] = [];
    let size = 0;
    const flush = async () => {
      if (batch.length > 0) result = await createTree(mirror, batch, result);
      batch = [];
      size = 0;
    };
    for (let start = 0; start < missing.length; start += PARALLEL_DOWNLOADS) {
      const group = missing.slice(start, start + PARALLEL_DOWNLOADS);
      const blobs = await Promise.all(group.map(({ sha }) => readBlob(project, sha)));
      for (const [index, blob] of blobs.entries()) {
        const { path, mode, type, sha } = group[index] as TreeEntry;
        const content = blob.toString('utf8');
        if (Buffer.from(content).equals(blob)) {
          if (size + blob.length > MAX_TREE_BYTES) await flush();
          batch.push({ path, mode, type, content });
          size += blob.length;
        } else {
          await writeBlob(mirror, blob, sha);
          batch.push({ path, mode, type, sha });
        }
      }
    }
    await flush();
    if (!result) throw new Error('The commit has no files to copy');
    return result;
  };

  return {
    async prepareRepair({ repository, commit, key, event }) {
      const project = github(repository, { contents: 'read' });
      let tree: string;
      try {
        ({ tree } = await readCommit(project, commit));
      } catch (error) {
        if (isMissing(error)) return { status: 'commit_not_found' };
        throw error;
      }
      const main = await restoreMain();
      const code = await copyCode(project, tree);
      await setBranch(SOURCE_BRANCH, await commitTree(code, [main], `Copy of ${commit}`));
      const task = toTask({ kind: 'repair', key, untrustedError: event });
      const { 'README.md': _, ...files } = SESSION_FILES;
      const full = await createTree(mirror, toEntries({ ...files, ...task }), code);
      const base = await commitTree(full, [main], 'Code to repair');
      await setBranch(`catchfix/${key}`, base);
      return { status: 'ready', commit: base };
    },

    async prepareVerification({ key, base, patch, testFiles, otherFiles }) {
      await restoreMain();
      const task = toEntries(toTask({ kind: 'verify', key, testFiles, otherFiles }));
      const tree = await createTree(mirror, task, (await readCommit(mirror, patch)).tree);
      const pinned = await commitTree(tree, [base], 'Patch to verify');
      await setBranch(`catchfix/${key}`, pinned);
      return pinned;
    },

    async readReport(key) {
      const branch = await findBranch(mirror, `claude/result-${key}`);
      if (!branch) return null;
      const { tree, parents } = await readCommit(mirror, branch);
      const [commit] = parents;
      if (!commit) return null;
      const entries = await listTree(mirror, tree);
      const read = async (path: string) => {
        const entry = entries.find((candidate) => candidate.path === path);
        return entry ? (await readBlob(mirror, entry.sha)).toString('utf8') : null;
      };
      const [signal, result] = await Promise.all([read('signal.json'), read('result.json')]);
      return { signal, result, commit };
    },

    async readPatch(base, patch) {
      const comparison = await mirror<Comparison>(`compare/${base}...${patch}?per_page=100`);
      const { status, merge_base_commit: mergeBase, files } = comparison;
      if (status === 'identical') return [];
      if (status !== 'ahead' || mergeBase.sha !== base) return null;
      if (files.length >= MAX_COMPARED_FILES) return null;
      const entries = await listTree(mirror, (await readCommit(mirror, patch)).tree);
      const modes = new Map(entries.map(({ path, mode }) => [path, mode]));
      return files.map((file) => toFileChange(file, modes.get(file.filename)));
    },

    async deleteSession(key) {
      for (const branch of [`catchfix/${key}`, `claude/result-${key}`]) {
        await mirror(`git/refs/heads/${branch}`, { method: 'DELETE' }).catch((error) => {
          if (!isMissing(error)) throw error;
        });
      }
    },
  };
}

interface ComparedFile {
  readonly filename: string;
  readonly previous_filename?: string;
  readonly status: string;
  readonly sha: string;
  readonly patch?: string;
}
interface Comparison {
  readonly status: string;
  readonly merge_base_commit: { readonly sha: string };
  readonly files: readonly ComparedFile[];
}

const STATUSES: Readonly<Record<string, FileChange['status']>> = {
  added: 'added',
  copied: 'added',
  removed: 'deleted',
  renamed: 'renamed',
};

function toFileChange(file: ComparedFile, mode: string | undefined): FileChange {
  const status = STATUSES[file.status] ?? 'modified';
  const lines = file.patch?.split('\n') ?? [];
  const pick = (mark: string) =>
    lines.filter((line) => line.startsWith(mark)).map((line) => line.slice(1));
  // GitHub gives no lines for a binary or a very large file, nor for a change of mode.
  const hasNoLines = status === 'deleted' || status === 'renamed' || file.sha === EMPTY_BLOB;
  return {
    path: file.filename,
    previousPath: status === 'renamed' ? (file.previous_filename ?? null) : null,
    status,
    kind: mode === '120000' ? 'symlink' : mode === '160000' ? 'submodule' : 'file',
    readable: file.patch !== undefined || hasNoLines,
    addedLines: pick('+'),
    removedLines: pick('-'),
  };
}

const toTask = (task: object) => ({
  '.catchfix/run.json': `${JSON.stringify(task, null, 2)}\n`,
});

const toEntries = (files: Readonly<Record<string, string>>): NewEntry[] =>
  Object.entries(files).map(([path, content]) => ({ path, mode: '100644', type: 'blob', content }));

async function createTree(
  api: RepositoryApi,
  entries: readonly NewEntry[],
  base?: string,
): Promise<string> {
  const tree = entries.map((entry) => ({ ...entry }));
  const body = { tree, ...(base && { base_tree: base }) };
  return (await api<{ sha: string }>('git/trees', { body })).sha;
}

async function listTree(api: RepositoryApi, tree: string): Promise<TreeEntry[]> {
  const answer = await api<{ tree: TreeEntry[]; truncated: boolean }>(
    `git/trees/${tree}?recursive=1`,
  );
  if (answer.truncated) throw new Error('The repository is too big to list');
  return answer.tree;
}

async function readCommit(api: RepositoryApi, sha: string) {
  const commit = await api<{ tree: { sha: string }; parents: { sha: string }[] }>(
    `git/commits/${sha}`,
  );
  return { tree: commit.tree.sha, parents: commit.parents.map((parent) => parent.sha) };
}

async function findBranch(api: RepositoryApi, branch: string): Promise<string | null> {
  try {
    return (await api<{ object: { sha: string } }>(`git/ref/heads/${branch}`)).object.sha;
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}

/** Fails if the content is not what its hash says. */
export async function readBlob(api: RepositoryApi, sha: string): Promise<Buffer> {
  const { content } = await api<{ content: string }>(`git/blobs/${sha}`);
  const blob = Buffer.from(content, 'base64');
  const hash = createHash('sha1').update(`blob ${blob.length}\0`).update(blob).digest('hex');
  if (hash !== sha) throw new Error('GitHub gave another content');
  return blob;
}

export async function writeBlob(api: RepositoryApi, blob: Buffer, sha: string): Promise<void> {
  const body = { content: blob.toString('base64'), encoding: 'base64' };
  const written = await api<{ sha: string }>('git/blobs', { body });
  if (written.sha !== sha) throw new Error('GitHub stored another content');
}

/** GitHub answers 422 to a reference, or a commit, that does not exist. */
const isMissing = (error: unknown) =>
  error instanceof GitHubError && (error.status === 404 || error.status === 422);
