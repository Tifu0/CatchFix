/** What the verifier session observed. It must not come from the session that wrote the patch. */
export interface Evidence {
  readonly commit: string;
  readonly withoutFix: { readonly passed: boolean; readonly errorType: string | null };
  readonly withFix: { readonly passed: boolean };
  /** What fails in the whole suite, and which of it also fails in the commit before the patch. */
  readonly suite: {
    readonly failed: readonly string[];
    readonly failedWithoutPatch: readonly string[];
  };
}

export type EvidenceFailure =
  'wrong_commit' | 'not_reproduced' | 'different_error' | 'fix_failed' | 'suite_failed';

/** An empty result means that the patch is verified. */
export function checkEvidence(
  evidence: Evidence,
  expected: { readonly commit: string; readonly errorType: string },
): EvidenceFailure[] {
  const { withoutFix, withFix, suite } = evidence;
  const failures: EvidenceFailure[] = [];
  if (evidence.commit !== expected.commit) failures.push('wrong_commit');
  if (withoutFix.passed) failures.push('not_reproduced');
  else if (lastSegment(withoutFix.errorType) !== lastSegment(expected.errorType)) {
    failures.push('different_error');
  }
  if (!withFix.passed) failures.push('fix_failed');
  if (suite.failed.some((name) => !suite.failedWithoutPatch.includes(name)))
    failures.push('suite_failed');
  return failures;
}

function lastSegment(errorType: string | null): string | undefined {
  return errorType?.split('.').at(-1);
}
