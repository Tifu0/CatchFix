# 009: Ingest API

`POST /api/v1/events`, one event (001) per request, with `Authorization: Bearer <API key>`.

| Status | When | Should the sender retry? |
| --- | --- | --- |
| 202 | Recorded, or already recorded | No |
| 400 | Invalid event. The body has the reason and the failed rules | No |
| 401 | Missing, malformed or unknown key | No |
| 413 | Body over the limit | No |
| 429 | Over the project's limit, with `Retry-After` | After that time |
| 503 | Storage failed, with `Retry-After` | After that time |

## Order

Key format, size, schema, and only then the database. Most garbage never wakes it up, which matters
because the free plan charges for active time. Then: admit (008), sanitize (002), translate (012), fingerprint (003),
ask whether the commit contains the fix, and record.

## Invariants

- The server sanitizes again even if the SDK already did. Nothing is stored or logged before that.
- The size limit applies while reading. `Content-Length` can lie or be missing.
- A retry with the same `eventId` gets 202 again.
- An unknown answer never loses an event: if source control fails, the event is recorded with
  `unknown`.
- A date more than 5 minutes in the future is replaced by the time of arrival. A wrong clock would
  otherwise keep a group at the top of the panel for good.
- No CORS headers. Browsers report through their own project's server, so the key never reaches them.
- Logs carry the outcome, the project and the error class. Never the key, the body or an error's
  message: database errors quote values.

Default limit: 120 events per minute and project.

## Deployment

Production builds apply pending migrations before the new version goes live. The old version keeps
running meanwhile, so a migration must work with both.
