# 005: Dispatch policy

Decides whether an occurrence launches the agent. The first occurrence is enough. The answer is
`launch`, `wait` (stays in the queue) or `reject` (this occurrence does not launch; a later one can).

## Checks, in order

The first one that fails gives the reason.

| # | Reason | Fails when | Answer | Manual launch |
| --- | --- | --- | --- | --- |
| 1 | `disabled` | The general switch is off | `wait` | applies |
| 2 | `group_not_open` | The state is not `open`, or the group is ignored | `reject` | applies |
| 3 | `not_production` | Any other environment | `reject` | skipped |
| 4 | `untranslated_stack` | The fingerprint basis is `untranslated` | `reject` | skipped |
| 5 | `no_app_code` | The basis is `library` or `message` | `reject` | skipped |
| 6 | `transient` | Network or infrastructure failure (below) | `reject` | skipped |
| 7 | `anonymous_browser` | Browser error without a signed-in session | `reject` | skipped |
| 8 | `episode_already_run` | The episode already had an automatic run | `reject` | skipped |
| 9 | `busy` | The project is at its limit of simultaneous runs | `wait` | applies |
| 10 | `budget_exhausted` | The project used its runs for this UTC day | `wait` | applies |

- Entering the queue only needs checks 2 to 8. The switch and the capacity delay a run, but must not
  decide who waits: otherwise a `preview` error seen while the switch is off would take the place of
  its group's episode.
- The decision is taken again, with every check, when a run leaves the queue, since the answer may have changed. A run rejected
  there is deleted, so a later occurrence can queue the group again.
- An unknown or fully masked message never blocks a launch.
- The database also enforces check 8 with a unique key, because two events can arrive at once.

## Runs

- A run is active from its start until it ends or exceeds the time limit. An expired run frees its
  place without waiting for anyone to close it.
- The budget counts runs by the UTC day on which they **started**, manual ones included.
- A run sent back to the queue for lack of quota (007) has not started: it uses no place or budget.
- While a run of the project waits for its quota to reset, no other one of the project starts. It
  would find the same quota spent.
- If the reset time is unknown, the wait is 60 minutes.

Defaults per project: 1 simultaneous run, 10 per day, 60 minutes per run.

## Transient errors

Recognised by the last segment of the error type (timeouts, connection and DNS errors, chunk load
errors after a deployment), or by a fixed list of runtime messages such as `fetch failed`, for
runtimes that report network failures as a plain `TypeError`.

## Queue order

1. Runs that a person asked for, oldest first.
2. Runs waiting for more than 24 hours, oldest first.
3. The rest by occurrences, highest first.
4. Ties: the oldest first, then by group ID.

Among overdue runs age wins over occurrences. Otherwise a rare error could wait forever behind
frequent ones that are overdue too.
