# CatchFix

CatchFix watches other projects for errors and repairs them by itself. When an application fails in
production, an isolated AI agent reproduces the failure with a test, fixes it, and has the fix checked
by a second session. The result is a pull request that a person reviews and merges.

Once repairs are turned on, nobody has to start anything: the first occurrence of an error is enough.

**Status:** version 1 is complete and in use. It covers Next.js applications (server and browser) and
Python ASGI applications such as FastAPI. It never merges a pull request.

**Use it with your own projects:** follow the [deployment guide](docs/deploy.md).

## From an error to a pull request

```mermaid
flowchart TD
    A[An application fails] --> B[The SDK masks the error and sends it]
    B --> C[CatchFix groups it with the same errors]
    C --> D{Worth a repair?}
    D -- no --> E[It stays in the panel]
    D -- yes --> F[Session 1 writes a test that fails, then the fix]
    F --> G{Does the patch follow the rules?}
    G -- yes --> H{Session 2: does the fix work?}
    H -- yes --> I[Pull request]
    I --> J[A person reviews and merges]
    F -- no fix --> K[Issue with the diagnosis]
    G -- no --> K
    H -- no --> K
```

1. **Capture.** A small SDK in the monitored project reports the error: its type, stack, commit and
   message. Messages can hold personal data, so words outside a fixed technical vocabulary are masked
   before leaving the application, and again on arrival. The only exception is the property or
   variable name in a few known messages, such as `Cannot read properties of undefined`.
2. **Group.** Occurrences of the same error are counted together. Compiled Next.js stacks are
   translated back to the original files and functions; the source code itself is not uploaded.
3. **Decide.** An error is repaired automatically if it happened in production and in the project's
   own code. Network failures are left out, and so are browser errors from visitors who are not
   signed in, because anyone could forge those. Each project gets one repair at a time and five a day.
4. **Repair.** CatchFix copies the code of the failing commit to a separate private repository and
   opens a Claude Code cloud session there. The agent must see a new test fail with the same error
   before it fixes the cause. The sessions use the owner's Claude subscription. If its quota runs out,
   the repair waits.
5. **Inspect.** CatchFix reads the patch without running it. It refuses one that adds no test, deletes
   or skips tests, or touches CI or agent settings.
6. **Verify.** A second session, which did not write the patch, runs the new test without the fix and
   with it, and then the whole test suite.
7. **Deliver.** If everything holds, CatchFix opens the pull request in the monitored project and asks
   its owner for a review. If not, it opens an issue instead.

After the merge, the error is marked as resolved. It opens again only if it happens in a version that
already contains the fix, so an old browser tab does not count as a new failure.

### Verifying without a model

Running tests does not need an AI model, so the second session tries to do without one. A project can
list its test commands in `.catchfix/verify.json`. A script then runs before the model receives the
request, and checks that:

- the new tests fail without the fix, with the type of the captured error;
- they pass with the fix;
- the rest of the suite has no failure that the patch adds.

If all of it holds, the script saves the result and blocks the request, so the model is never called.
In any other case the model does the check. The script can accept a fix, but never reject one: a
mistake in it costs some quota, not a good repair.

The format of the file is in [spec 016](specs/016-repair.md#without-a-model).

## What it does alone and what a person decides

| CatchFix, by itself | A person |
| --- | --- |
| Captures, masks and groups errors | Turns repairs on or off |
| Chooses what to repair, and in what order | Reviews the pull request, and merges or closes it |
| Writes the test and the fix, and verifies them | Asks for another try, or for a repair that did not start alone |
| Opens the pull request, or an issue if it has no fix | Ignores an error, or marks it as resolved |

## Isolation and its limits

The error, the agent and its patch are all treated as untrusted.

- The agent works in a disposable cloud machine, on a copy of the code in a repository that deploys
  nothing. It gets no production secrets, and its network access is restricted.
- The tools to attach other repositories, publish or start more sessions are removed.
- The agent does not open the pull request. CatchFix does, and copies only the files it inspected.

This lowers the risk but does not remove it:

- The isolation limits the agent's tools. It is not a guarantee against code that attacks the machine
  it runs on.
- Verification runs code that the agent wrote, so a malicious patch could fake its result. This is the
  main reason why a person always reviews.
- Some tests cannot run in the copy. The pull request lists those that already failed without the
  patch, and a part missing from `verify.json` is not checked when no model is called.
- Masking hides details, so some errors cannot be reproduced. Those end in an issue.

The [threat model](specs/threat-model.md) has every control and accepted risk, and
[`specs/`](specs/README.md) the full contract of each step.

## Layout

| Path                 | Contents                                                |
| -------------------- | ------------------------------------------------------- |
| `specs/`             | Contracts and invariants, written before tests and code |
| `packages/contracts` | Schemas and the types inferred from them                |
| `packages/domain`    | Pure rules, with no I/O, clock or environment access    |
| `packages/adapters`  | PostgreSQL storage, GitHub and the agent's sessions     |
| `packages/sdk-python`| Reports errors of ASGI applications, such as FastAPI    |
| `packages/sdk-js`    | Reports errors of a Next.js server and of browsers      |
| `apps/web`           | Next.js application: ingest API, webhook, private panel |
| `docs/`              | The guide to deploy your own copy                       |
| `tests/`             | Checks that span packages, such as the dependency rule  |

## Develop

Requires Node.js 22.12 or later, pnpm 10 and, for the Python SDK, uv.

```sh
pnpm install
pnpm check   # lint, types and TypeScript tests
pnpm test:db # adapter tests; needs PostgreSQL (see packages/adapters/tests/database.ts)

cd packages/sdk-python
uv run pytest
```

## Licence

Copyright (C) 2026 Tifu0. CatchFix is free software and comes without any warranty.

- The SDKs are under the [MIT licence](packages/sdk-js/LICENSE), so you can install them in any
  application, open source or not. It covers `packages/sdk-js`, `packages/sdk-python`, and the code that
  they share with the server: `packages/contracts` and `packages/domain/src/sanitization`.
- Everything else is under the [GNU Affero General Public License, version 3](LICENSE).
