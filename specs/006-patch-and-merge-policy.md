# 006: Patch and merge policy

CatchFix inspects the patch without running it. The agent has no say in how its patch is classified.

## 1. Rejection

Any of these leaves the group in `needs_human`, with the diagnosis and no pull request:

| Reason | Cause |
| --- | --- |
| `empty_patch` | No files changed |
| `unsafe_path` | Absolute path, `..`, backslash, empty segment, invisible character, or a segment ending in a dot or space |
| `special_file` | Symbolic link or submodule |
| `unreadable_file` | Its content cannot be inspected: binary, too large, or only its mode changed |
| `vetoed_path` | `.github/`, `.claude/`, `.catchfix/`, `.cursor/`, `.husky/`, `.git*` files, `.mcp.json`, `CLAUDE.md`, `CLAUDE.local.md` or `AGENTS.md`, at any depth |
| `tests_removed` | A test file is deleted, or a test declaration disappears |
| `tests_skipped` | A test file gains a skip, only, todo, fixme or expected-failure mark |
| `no_new_test` | No test declaration is added |

- Both sides of a rename are checked, and paths are compared without case.
- A renamed test counts as removed. A person decides if that was right.

## 2. Impact

| Impact | When |
| --- | --- |
| `high` | Any file is high impact or unclassified, or the scope is exceeded |
| `normal` | Everything else |

- High for every project: dependency manifests and lockfiles, database migrations, deployment and
  build configuration, and test runner configuration.
- Each project adds its own high paths, such as authentication or financial calculations, and lists
  its normal ones.
- The strictest level wins, file by file and rule by rule.
- A path no rule covers is high. Forgetting to classify a new folder must not lower the guard.
- Test files are normal unless a high rule covers them.
- Scope is exceeded above 10 files, above 300 added plus removed lines, or with more than one
  component. The first two are set per project.

## 3. Evidence

From a session that did not write the patch, on the commit that CatchFix pinned:

| Reason | Requirement that failed |
| --- | --- |
| `wrong_commit` | The evidence is for the pinned commit |
| `not_reproduced` | The new test fails without the fix |
| `different_error` | It fails with the error type of the group, by last segment |
| `fix_failed` | The new test passes with the fix |
| `suite_failed` | No test of the suite fails with the patch that passed without it |

The mirror is not the whole project (016), so some tests fail there with or without the patch. Asking
for a clean suite would refuse every patch. Those known failures do not refuse it, but the pull
request lists them: a part that cannot run proves nothing, and the person who merges must know. A
future policy that merges alone must not accept them.

## 4. Merge

A merge policy gives `wait_for_human`, `wait_for_ci` or `merge`. It is chosen by name per project.

- High impact always gives `wait_for_human`. This is decided **before** the policy is consulted, so
  no present or future policy can skip it.
- An unknown policy name acts as `manual_review`.
- v1 contains only `manual_review`, which always gives `wait_for_human`, even with CI green.
