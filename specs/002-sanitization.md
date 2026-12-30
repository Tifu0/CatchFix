# 002: Sanitization

Runs at the source and again on the server. Both run the same rules, checked by
`vectors/sanitization.json`.

## Principle

Allowlist, not denylist. A pattern list misses the first format nobody thought of. A word survives
only if it belongs to a fixed technical vocabulary (`vectors/vocabulary.json`); everything else is
replaced by a marker. An event is never dropped because its message is unknown.

Markers: `<text>`, `<number>`, `<url>`, `<email>`, `<uuid>`, `<ip>`.

## Message

Applied in this order:

1. Keep the first 4,096 code points.
2. Cut at the first `[SQL:`, `[parameters:`, `DETAIL:` or `(Background on this error`. Database
   drivers put row values after these.
3. If the **whole** message matches an identifier template, keep it (see below) and stop. If it starts
   with `Minified React error #` and 1 to 4 digits, keep only that and stop.
4. Replace each whitespace-separated chunk that contains `://` with `<url>`, and each one with an
   inner `@` with `<email>`.
5. Replace UUIDs, IPv4 addresses and numbers. Every number goes, including status codes: an amount
   cannot be told apart from them.
6. Keep vocabulary words (compared in lowercase) and markers. Any other word becomes `<text>`.
   A word is a run of ASCII letters, digits, `_` and any non-ASCII character.
7. Keep `( ) [ ] { } ' " : , ; . =`. Any other character becomes a space.
8. Collapse spaces, collapse `<text> <text>` into one, and cut at 1,000 characters without splitting
   a word or a marker.

### Identifier templates

Runtime messages such as `Cannot read properties of undefined (reading 'x')` carry the one name that
explains the bug. In a fixed list of such templates the identifier is kept if it has at most 64
characters and fewer than 4 digits; otherwise it becomes `<text>`.

Accepted risk: `row[key]` can put a data value in that position. The digit limit stops account
numbers and most tokens, not a plain word.

`KeyError: 'x'` is not a template: its key is often data.

### React errors

In production React replaces its message with a number and an address whose query holds the values. The
number says which of React's own messages it was, so it is not data. Without it every React error
without own frames would share one group (003).

## Paths, functions and types

- **Path**: relative, `/` separators, without scheme, host, query, drive, home directory or known
  deployment root. The source passes its project root. Dependencies start at `node_modules/` or
  `site-packages/`. Characters outside `A-Z a-z 0-9 _ . - $ + ~ ( ) [ ]` become `_`, except a `@`
  that starts a segment. Over 300 characters, leading segments are dropped. Empty becomes `unknown`.
- **Function**: `async`, `new` and `[as alias]` are removed. A name with spaces or `@`, or over 200
  characters, becomes `null`. That leaves no room for prose aimed at the agent.
- **Type**: anything that is not an identifier becomes `UnknownError`.

## Invariants

- **Total**: any string gives a value that 001 accepts. No input throws.
- **Idempotent**: sanitizing twice equals sanitizing once. The server depends on it.
- **Closed output**: outside an identifier template and a React error, every word in the result is in the vocabulary
  or is a marker.
- **Linear time** in the input length.
- Regular expressions use ASCII classes only, because `\w`, `\d` and `\s` differ between JavaScript
  and Python.
