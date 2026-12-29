# CatchFix

CatchFix captures errors from other projects, groups them, and launches an isolated agent that
reproduces each failure with a test and proposes the fix as a pull request. In v1 a person always
reviews and merges that pull request.

Status: v0. The contracts and the pure domain are complete; nothing is deployed yet.

## Layout

| Path                 | Contents                                                |
| -------------------- | ------------------------------------------------------- |
| `specs/`             | Contracts and invariants, written before tests and code |
| `packages/contracts` | Schemas and the types inferred from them                |
| `packages/domain`    | Pure rules, with no I/O, clock or environment access    |
| `tests/`             | Checks that span packages, such as the dependency rule  |

## Develop

Requires Node.js 22.12 or later, pnpm 10 and, for the Python SDK, uv.

```sh
pnpm install
pnpm check   # lint, types and TypeScript tests

cd packages/sdk-python
uv run pytest
```
