# 007: Agent chain

Each project lists its providers in order. Every provider adapter reduces its result to one of four:

| Outcome | Meaning | Next |
| --- | --- | --- |
| `patch` | There is a commit to inspect | Stop. Continue in 006 |
| `no_solution` | The agent finished without a fix | Stop. `needs_human` |
| `quota_exhausted` | The provider's quota is spent, with a reset time if known | Next provider |
| `unavailable` | It could not start or did not answer | Next provider |

## Invariants

- Only the last two change provider, and they do not use up the episode's attempt.
- A wrong fix never changes provider. If a patch fails 006, the group goes to `needs_human`: asking
  another model until one passes the checks would select patches that fool the checks.
- When no provider is left, the run returns to the queue. It keeps its episode and its original
  place, and carries the earliest known reset time.
- A paid provider is skipped unless its entry is explicitly authorized. If only unauthorized
  providers are left, the run waits.
- An empty chain waits too: a configuration mistake must not consume the episode.
