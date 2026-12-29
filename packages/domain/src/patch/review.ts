import { compileGlobs, isAlwaysHighImpact, isSafePath, isVetoedPath } from './paths.ts';
import { findTestChanges } from './tests.ts';

export interface FileChange {
  readonly path: string;
  /** Set when the file was renamed. */
  readonly previousPath: string | null;
  readonly status: 'added' | 'modified' | 'deleted' | 'renamed';
  readonly kind: 'file' | 'symlink' | 'submodule';
  /** False when its lines are not known: binary, too large, or only its mode changed. */
  readonly readable: boolean;
  readonly addedLines: readonly string[];
  readonly removedLines: readonly string[];
}

/** Paths are globs, compared without case. */
export interface PatchRules {
  readonly highImpact: readonly string[];
  readonly normal: readonly string[];
  readonly components: Readonly<Record<string, readonly string[]>>;
  readonly maxFiles: number;
  readonly maxLines: number;
}

export type RejectionReason =
  | 'empty_patch'
  | 'unsafe_path'
  | 'special_file'
  | 'unreadable_file'
  | 'vetoed_path'
  | 'tests_removed'
  | 'tests_skipped'
  | 'no_new_test';

export type HighImpactReason =
  | 'high_impact_path'
  | 'unclassified_path'
  | 'too_many_files'
  | 'too_many_lines'
  | 'several_components';

export type Impact = 'normal' | 'high';

export interface Scope {
  readonly files: number;
  readonly lines: number;
  readonly components: readonly string[];
}

export type PatchReview =
  | { readonly verdict: 'rejected'; readonly reasons: readonly RejectionReason[] }
  | {
      readonly verdict: 'accepted';
      readonly impact: Impact;
      readonly reasons: readonly HighImpactReason[];
      readonly scope: Scope;
    };

export function reviewPatch(files: readonly FileChange[], rules: PatchRules): PatchReview {
  const rejections = findRejections(files);
  if (rejections.length > 0) return { verdict: 'rejected', reasons: rejections };

  const scope = measure(files, rules);
  const reasons = findHighImpactReasons(files, rules, scope);
  return { verdict: 'accepted', impact: reasons.length > 0 ? 'high' : 'normal', reasons, scope };
}

function findRejections(files: readonly FileChange[]): RejectionReason[] {
  if (files.length === 0) return ['empty_patch'];
  const paths = allPaths(files);
  const tests = findTestChanges(files);
  return onlyTrue<RejectionReason>([
    ['unsafe_path', !paths.every(isSafePath)],
    ['special_file', files.some((file) => file.kind !== 'file')],
    ['unreadable_file', files.some((file) => !file.readable)],
    ['vetoed_path', paths.some(isVetoedPath)],
    ['tests_removed', tests.removed],
    ['tests_skipped', tests.skipped],
    ['no_new_test', !tests.added],
  ]);
}

function findHighImpactReasons(
  files: readonly FileChange[],
  rules: PatchRules,
  scope: Scope,
): HighImpactReason[] {
  const isProjectHigh = compileGlobs(rules.highImpact);
  const isNormal = compileGlobs(rules.normal);
  const isHigh = (path: string) => isAlwaysHighImpact(path) || isProjectHigh(path);
  const paths = allPaths(files);
  return onlyTrue<HighImpactReason>([
    ['high_impact_path', paths.some(isHigh)],
    ['unclassified_path', paths.some((path) => !isHigh(path) && !isNormal(path))],
    ['too_many_files', scope.files > rules.maxFiles],
    ['too_many_lines', scope.lines > rules.maxLines],
    ['several_components', scope.components.length > 1],
  ]);
}

function measure(files: readonly FileChange[], rules: PatchRules): Scope {
  const paths = allPaths(files);
  return {
    files: files.length,
    lines: files.reduce((sum, { addedLines, removedLines }) => {
      return sum + addedLines.length + removedLines.length;
    }, 0),
    components: Object.entries(rules.components)
      .filter(([, globs]) => paths.some(compileGlobs(globs)))
      .map(([name]) => name),
  };
}

function allPaths(files: readonly FileChange[]): string[] {
  return files.flatMap(({ path, previousPath }) =>
    previousPath === null ? [path] : [path, previousPath],
  );
}

function onlyTrue<T>(checks: readonly (readonly [T, boolean])[]): T[] {
  return checks.filter(([, applies]) => applies).map(([reason]) => reason);
}
