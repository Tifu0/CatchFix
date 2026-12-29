# 016: Repair

How a started run (015) becomes a pull request. Two sessions work on it: one writes the patch and the
other checks it. Neither touches the monitored project; CatchFix copies the result there.

```
start ─ mirror ─ repair session ─ review (006) ─ verification session ─ evidence (006) ─ pull request
```

## Mirror

A private repository with no deployments, no Actions and no secrets. It is the only repository
attached to the sessions.

| Branch | Content | Written by |
| --- | --- | --- |
| `main` | The session files, nothing else | CatchFix |
| `catchfix/source` | The last code copied | CatchFix |
| `catchfix/<key>` | The code at the failing commit, the session files and the task | CatchFix |
| `claude/result-<key>` | What the session left, on top of its last commit | The `Stop` hook |

- The **session files** are `.claude/` (limits and hooks) and `.catchfix/` (instructions). They live
  in CatchFix. `main` is compared with them before every session and restored if it differs, because
  a session can push to any branch of the mirror.
- The copy leaves out `.github/`, `.claude/`, `.cursor/`, `.husky/`, `.mcp.json`, `.catchfix/` and
  submodules, at any depth. The project's own agent settings must not replace ours. The only
  exception is `.catchfix/verify.json` in the root (see Verification).
- The code is that of the failing commit, not of the default branch. If that commit no longer exists,
  the run fails.
- Every copied blob is checked against its Git hash.
- The mirror must have a first commit. GitHub refuses to write in an empty repository.

## Session

- It is launched with one word of kind and one key: `repair <key>` or `verify <key>`. The error
  travels in `.catchfix/run.json`, labelled as untrusted.
- The key is random and valid for one session. Only the result of the current key of a running run is
  read; any other is ignored. Without this, the repair session could write the verifier's result.
- Launching has no idempotency key. If the answer to a launch is lost, the session may exist, so the
  run waits for its result or for the time limit. It is never launched again for that attempt.
- A session that ends without `.catchfix/result.json` is sent back once to write it.
- When the quota runs out no model can answer, so the `StopFailure` hook reports it.

### Limits of a session

- The deny rules remove the tools that attach repositories, publish, schedule or start other
  sessions. They only apply while the mirror is the only repository of the session.
- Claude Code reloads its settings when they change, so a shell command could give the tools back.
  The `ConfigChange` hook refuses every reload. Its command is written inline: a script in the
  repository could be edited first. Seen with Claude Code 2.1.358: without the hook the tool comes
  back, with it the tool does not.
- That hook cannot refuse managed settings, which are only read if `/etc/claude-code` exists when the
  session starts. The environment of the sessions must not create it.

## Reading a result

| Report | Outcome of the attempt (007) |
| --- | --- |
| Quota message, with or without a reset time | `quota_exhausted` |
| Any other failure of the session | `unavailable` |
| `fixed` | `patch`, with the commit under the report |
| `not_reproduced`, `gave_up`, or no valid result | `no_solution` |

- A report is untrusted. One that does not match its schema counts as no result.
- `rate_limit` also covers passing congestion. Only the text tells it apart from a spent quota.
- The patch is the difference between the commit CatchFix created and the one under the report. The
  second must descend from the first.
- A run that starts for the fifth time and is sent back again ends as `failed`. A session that breaks
  halfway spends quota without using the daily budget, so it must not repeat for ever.
- A quota spent during the verification sends the whole run back, and the repair is done again.

## Verification

CatchFix creates one commit with the reviewed patch and pins it. The second session runs the new tests
without the fix, then with it, and then the whole suite. It lists which files are tests, so the
session does not decide it.

What fails in the suite is run again in the commit before the patch. The session reports both lists
and CatchFix compares them, so the session does not judge which failures matter.

### Without a model

Running tests needs no model, and a model spends the owner's quota on every step. A project can list
its commands in `.catchfix/verify.json`. The `UserPromptSubmit` hook then does the whole check and
refuses the prompt, so the session ends without calling a model.

```json
{
  "setup": ["python3 -m venv .venv", ".venv/bin/pip install -r requirements.lock"],
  "suites": [
    {
      "name": "backend",
      "directory": ".",
      "tests": "tests/*.py",
      "command": ".venv/bin/pytest --junitxml={report} {files}",
      "all": ""
    },
    { "name": "types", "directory": "web", "command": "npx tsc --noEmit" }
  ]
}
```

- `setup` runs in the root, once in a copy of the commit before the patch and once in the pinned one.
- `{report}` is where the command leaves a JUnit report. A suite without it is one check: it fails if
  the command does. `{files}` is the new tests that match `tests` (`*` crosses directories), or `all`
  for the whole suite.
- **The hook can only accept.** It writes a result when the new tests fail without the fix with the
  type of the captured error, pass with it, and the suite has no failure that the patch adds. In any
  other case, a missing or broken `verify.json` included, it leaves no result and the model does the
  whole check as before. A mistake in the hook then costs quota, not a good repair.
- A run counts only if it wrote its report, ran some test and ended with 0 or 1. A runner that stops
  halfway would fail the same in both commits and hide everything it did not run. For the same
  reason, a suite with failures cannot run fewer tests with the patch than without it.
- Two tests with one name count as two, so that an old failure does not hide a new one.
- The file comes from the failing commit. The agent cannot change it, because a patch that touches
  `.catchfix/` is refused (006).
- The commands do not get the variables of the session that hold tokens. This keeps them from a test
  that prints its environment, not from code that attacks the machine.
- The hook gives up after 25 minutes, which leaves time for the model within the limit of a run.

## Pull request

- Only the reviewed files are copied, on top of the failing commit, to `fix/catchfix-<run>`. If the
  default branch has moved on, GitHub shows the conflict.
- It is opened after the evidence passes, never before. CatchFix never merges it.
- The body shows the impact and its reasons, and the tests that already failed without the patch. The text of the agent goes in a code block, so that it
  cannot mention people, close issues or load images.
- CatchFix then asks the owner of the repository for a review, because GitHub's phone app only
  notifies what is addressed to a person. If that request fails, the pull request still counts as
  opened.
- Merging or closing it moves the group (004), with the merge commit as the fix.

## Alerts

A run that ends without a pull request opens one issue in the monitored project, assigned to its
owner. This includes expired runs. A failed alert is tried again the next time the project launches.

## What wakes it

There is no polling. A project tries to start its next run after an accepted event, after a result,
after a pull request closes, when a person turns on the switch or asks for a repair, and once a day.
A run that waits for quota therefore starts at the first of these after the reset, not at the reset.

GitHub calls `POST /api/github/webhook`. The signature is checked over the raw body before anything
else is read, and the answer does not wait for the work, because GitHub gives up after 10 seconds.

## Settings

`MIRROR_REPOSITORY`, `CLAUDE_TASK_ID`, `CLAUDE_TASK_TOKEN` and `GITHUB_WEBHOOK_SECRET`, besides those
of 014. If any is missing nothing starts, whatever the switch says.

The App needs to write contents, pull requests and issues. Each token is limited to one repository
and to what its step needs.

All projects share the mirror and the task, so a session can read the code of another project that is
being repaired. Before a second private project is connected, it needs a mirror of its own.
