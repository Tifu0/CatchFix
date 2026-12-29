# 008: Storage

What any store must guarantee. The v1 adapter is PostgreSQL. `packages/adapters/tests` holds the
contract tests that a replacement must pass.

## Recording an event

One transaction does all of this, so that two events arriving at once give the same result as one
after the other:

1. Lock the pair of project and fingerprint. The lock must also work when the group does not exist
   yet; locking the row alone would let two first occurrences create it twice.
2. Check whether the project already has the event ID.
3. Apply the domain rule of 004 to the current group.
4. Save the group, the affected commit and the event.
5. Queue a run if the occurrence qualifies (005, 015).

- An event ID is unique within its project. Another project can use the same one.
- Groups with the same fingerprint in different projects never mix.
- Nothing calls the network while the transaction is open. Whether a commit contains the fix is
  asked **before**, for the fix commit read at that moment. If the group has another fix commit once
  locked, the answer is treated as `unknown`.

## Retention

| Data | Kept |
| --- | --- |
| Group and its counters | Always |
| Event content | The newest 20 of each group by arrival, for 30 days |
| Event ID | 30 days, to recognise retries |
| Event copied into a run | Until 30 days after the run ends |
| Run and its attempts | Always, once started |

Content over the limit is cleared while recording, so no scheduled job has to wake the database.
Rows older than 30 days are deleted at most once a day, by the daily job. It only runs for a caller
with `CRON_SECRET`, and for nobody while that setting is missing.

## Rate limit

A fixed window of one minute per project, in one row that is reused. Checking the key and counting
the event are a single statement: one round trip, and no separate read that could race. A rejected
event still counts within its window, and never touches a group.

## Projects and keys

- A key is `cfx_` and 32 random bytes in base64url. Only its SHA-256 is stored. A slow password hash
  would add nothing, because the key cannot be guessed.
- Each project has one key. Replacing it invalidates the old one at once.

## Migrations

Numbered SQL files, applied in order, each in its own transaction and recorded by name. A lock stops
two deployments from migrating at once. An applied file never changes.
