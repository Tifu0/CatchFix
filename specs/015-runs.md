# 015: Runs

A run is one try at repairing a group, from the queue to its end. 005 decides when it starts, 007
which provider works on it, and 004 what it does to the group. This spec fixes what is stored.

## Stages

| Stage | Meaning | Group |
| --- | --- | --- |
| queued | Waiting for the switch, a place, budget or quota | `open` and not ignored |
| running | Started and not ended | `fixing` |
| ended | Has an outcome, and never changes again | See below |

| Outcome | Trigger for the group |
| --- | --- |
| `proposed` | `pr_opened` |
| `not_reproduced`, `rejected`, `failed`, `expired` | `run_failed` |

## Invariants

- A run and its group change in one transaction, under the lock of the group (008).
- A group has at most one run that has not ended, and an episode at most one automatic run. Unique
  keys enforce both.
- Resolving or ignoring a group deletes its queued run. The episode keeps its automatic run, because
  nothing was tried.
- A run keeps a copy of the event that queued it. The group's own events are cleared as new ones
  arrive (008), and the agent must work on the commit that failed.
- A run sent back to the queue keeps its episode, its `queuedAt` and its attempts.

## Starting

Starting takes a lock per project before the lock of the group, never the other way round. Without
it, two calls at once would both see a free place.

It first ends the runs over the time limit as `expired`, so their groups do not stay in `fixing` for
good. A result that arrives after that is refused.

## Manual runs

- They need an `open` group that keeps some event: without a stack the agent has nothing to work on.
  The newest event is used.
- If the group has an automatic run in the queue, that run becomes manual and keeps its place in time.

## Attempts

- One per provider and pass. A pass begins each time the run starts, so a run back from the queue
  tries every provider again.
- An attempt is stored **before** calling the provider. Launching a session cannot be repeated
  safely, so a second call for the same attempt is refused instead of opening another session.

## General switch

One for all projects, stored in the database and off until a person turns it on. Turning it off
stops new runs. It does not interrupt those already running. Errors still enter the queue meanwhile.

## Panel

It shows the switch, the queue of each project in the order of 005, the budget used today, and the
runs of each group with their diagnosis. A diagnosis is written by the agent: it is untrusted, shown
as plain text and cut at 10,000 characters.
