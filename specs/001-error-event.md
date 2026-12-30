# 001: Error event

The only payload that CatchFix accepts from a monitored project. The schema is closed: an unknown
field rejects the whole event, so that nobody can start sending `headers`, `user` or `body`
unnoticed.

| Field | Rule |
| --- | --- |
| `schemaVersion` | `1` or `2` |
| `eventId` | UUID. Identifies a retry of the same delivery |
| `component` | `backend`, `web-server` or `browser` |
| `errorType` | Identifier, dots allowed, 1 to 200 characters |
| `message` | 0 to 1,000 characters, already masked |
| `frames` | 0 to 50. **Index 0 is the frame that raised**, whatever the runtime's own order |
| `frames[].file` | 1 to 300 characters, relative, `/` separators, no `..`, only the characters listed in 002 |
| `frames[].function` | 1 to 200 characters from `A-Z a-z 0-9 _ $ . < > #`, or `null` |
| `frames[].line`, `column` | Integer from 1, or `null` |
| `frames[].inApp` | Whether the frame is the project's own code |
| `environment` | `production`, `preview` or `development` |
| `commit` | Full lowercase SHA, 40 hexadecimal characters |
| `occurredAt` | ISO 8601 in UTC, with `Z` |
| `repeatCount` | 1 to 10,000. Occurrences this event stands for after deduplication at the source |
| `page` | Only in version 2. The route of the page, such as `/orders/[id]`, 1 to 200 characters, or `null` |
| `authenticated` | Whether the request had a signed-in session. Never who |

## Invariants

- Every field is required. "Unknown" is an explicit `null` where the table allows it.
- The body is at most 65,536 bytes of UTF-8. Size is checked before parsing.
- The project is not a field. It comes from the API key, so an event cannot claim another project.
- `page` is a route of the project's code, never the address that a person visited: an address can hold
  a name or an ID. Only the project knows its routes, so it does the conversion (011).
- For browser errors, the project's server route sets every field except the type, the message, the
  frames and `repeatCount`. Values sent by the browser for the rest are discarded (011).
- Rejections name the field and the rule, never the value, because they end up in logs.

## Versioning

Any change to the fields or their rules needs a new `schemaVersion`. The server can support several
versions at once; an unsupported one is rejected with its own reason, `unsupported_version`.

Version 2 added `page`. A version 1 event is read as version 2 with `page: null`, so nothing after the
parser knows about versions. Events stored before that have no `page`.
