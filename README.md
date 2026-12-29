# CatchFix

CatchFix captures errors from other projects, groups them, and launches an isolated agent that
reproduces each failure with a test and proposes the fix as a pull request. In v1 a person always
reviews and merges that pull request.

Status: v0 is complete (contracts and pure domain). v1.0, which receives and shows errors, is in
progress.

## Layout

| Path                 | Contents                                                |
| -------------------- | ------------------------------------------------------- |
| `specs/`             | Contracts and invariants, written before tests and code |
| `packages/contracts` | Schemas and the types inferred from them                |
| `packages/domain`    | Pure rules, with no I/O, clock or environment access    |
| `packages/adapters`  | PostgreSQL storage and its migrations                   |
| `packages/sdk-python`| Reports errors of ASGI applications, such as FastAPI    |
| `packages/sdk-js`    | Reports errors of a Next.js server and of browsers      |
| `apps/web`           | Next.js application: ingest API and private panel       |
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
