# Specs

Each spec fixes what the code cannot show by itself: contracts, invariants, edge cases and reasons.
A behaviour change starts here, continues with a failing test, and ends in code.

| Spec | Fixes |
| --- | --- |
| [threat-model](threat-model.md) | Assets, trust boundaries, controls and accepted risks |
| [001](001-error-event.md) | The error event: fields, limits, versioning |
| [002](002-sanitization.md) | How text, paths and names are masked |
| [003](003-fingerprint.md) | What makes two errors the same error |
| [004](004-group-lifecycle.md) | States, transitions, episodes and reopening |
| [005](005-dispatch-policy.md) | When the agent is launched, and in what order |
| [006](006-patch-and-merge-policy.md) | Patch checks, impact, evidence and merging |
| [007](007-agent-chain.md) | Providers, fallback and waiting for quota |
| [008](008-storage.md) | What any store must guarantee, retention and API keys |
| [009](009-ingest-api.md) | HTTP contract, order of checks and logging |
| [010](010-sdk-python.md) | What the Python SDK reads, and how it protects its host |
| [011](011-sdk-js.md) | What the Next.js SDK captures, and the route for browser errors |
| [012](012-source-maps.md) | What is uploaded per build, and how compiled stacks are translated |
| [013](013-panel-access.md) | Who can open the panel, sessions and settings |
| [014](014-source-control.md) | How GitHub answers whether a commit contains a fix |
| [015](015-runs.md) | The queue, runs, attempts and the general switch |
| [016](016-repair.md) | The mirror, the two sessions, the pull request and alerts |

`vectors/` holds JSON cases that every language implementation must pass.
