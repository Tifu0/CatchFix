import { isTestFile } from './paths.ts';
import type { FileChange } from './review.ts';

const TEST_CASE = /^\s*(?:(?:it|test)(?:\.\w+)*\s*[(`]|(?:async\s+)?def\s+test\w*\s*\()/;
const TEST_SUITE = /^\s*(?:describe(?:\.\w+)*\s*[(`]|class\s+Test\w*)/;

const SKIP_MARKS: readonly RegExp[] = [
  /\.(?:skip|only|todo|fixme|fails|failing|skipIf|runIf)\b/,
  /\b(?:xit|xtest|xdescribe|fit|fdescribe)\s*\(/,
  /\bpytest\.(?:mark\.)?(?:skip|skipif|xfail|importorskip)\b/,
  /\bunittest\.(?:skip\w*|expectedFailure)\b/,
  /\b(?:skipTest|SkipTest)\b/,
];

export interface TestChanges {
  readonly removed: boolean;
  readonly skipped: boolean;
  readonly added: boolean;
}

export function findTestChanges(files: readonly FileChange[]): TestChanges {
  const testFiles = files.filter((file) => isTestFile(file.previousPath ?? file.path));
  const lostFile = testFiles.some((file) => file.status === 'deleted' || !isTestFile(file.path));

  const added = files.filter((file) => isTestFile(file.path)).flatMap((file) => file.addedLines);
  const declared = added.filter(isDeclaration).map((line) => line.trim());
  let lostTest = false;
  // A declaration that reappears word for word has moved. It is neither removed nor new.
  for (const line of testFiles.flatMap((file) => file.removedLines).filter(isDeclaration)) {
    const index = declared.indexOf(line.trim());
    if (index < 0) lostTest = true;
    else declared.splice(index, 1);
  }
  return {
    removed: lostFile || lostTest,
    skipped: added.some((line) => SKIP_MARKS.some((mark) => mark.test(line))),
    added: declared.some((line) => TEST_CASE.test(line)),
  };
}

function isDeclaration(line: string): boolean {
  return TEST_CASE.test(line) || TEST_SUITE.test(line);
}
