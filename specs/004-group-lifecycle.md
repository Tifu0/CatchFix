# 004: Group lifecycle

A group is every occurrence with one fingerprint in one project.

## Transitions

| From | Trigger | To |
| --- | --- | --- |
| (none) | first occurrence | `open`, episode 1 |
| `open` | `run_started` | `fixing` |
| `fixing` | `pr_opened` | `proposed` |
| `fixing` | `run_failed`: not reproduced, rejected, failed or expired | `needs_human` |
| `fixing` | `run_requeued`: no provider had quota (007) | `open`, same episode |
| `proposed` | `pr_merged`, with the merge commit | `resolved` |
| `proposed` | `pr_closed` without merging | `needs_human` |
| `needs_human` | `retry_requested` by a person | `open`, same episode |
| `open`, `needs_human` | `resolved_manually`, with the commit of the fix | `resolved` |
| `resolved` | regression (below) | `open`, next episode |

Anything else is rejected and leaves the group unchanged.

## Ignored

`ignored` is a flag over the state, not another state. It can be set from any state and only a
person removes it. While it is set:

- Occurrences are counted, but a regression does not reopen the group.
- `run_started` is rejected.
- A run or pull request already in progress still moves the state underneath, so removing the flag
  shows the truth.

## Regression

A resolved group reopens only when the failing commit **contains** the fix: the fix commit is an
ancestor of, or equal to, the commit in the event. Dates do not decide this. An old browser tab, or a
backend that has not been deployed yet, keeps failing after the merge without being a regression.

The caller asks source control and passes `yes`, `no` or `unknown`. Only `yes` reopens. A manual
resolution needs a commit, because without one the group could never reopen.

## Occurrences

- An `eventId` already recorded changes nothing. The store finds the duplicate in the same
  transaction that writes the count.
- `occurrences` grows by `repeatCount`.
- `firstSeenAt` and `lastSeenAt` are the minimum and maximum of `occurredAt`, and the affected
  commits are a set, so arrival order does not matter.

## Episodes

Opening and each reopening start an episode. An episode gets at most one automatic run (005).
