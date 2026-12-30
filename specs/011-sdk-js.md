# 011: Next.js SDK

Two entry points: `server`, for the Next.js server, and `browser`. The host rules of 010 also apply:
never raise, never leak a value, and turn off with one warning when the configuration is wrong.

## Path of an error

| Origin | Captured by | Leaves through |
| --- | --- | --- |
| Next.js server | `onRequestError` in `instrumentation.ts` | The ingest API, with the key |
| Browser, uncaught | `error` and `unhandledrejection` on `window` | The project's own route, without a key |
| Browser, caught by an `error.tsx` | `captureException`, called by hand | The same route |

Next.js only logs what an explicit error boundary catches in production, so `window` never hears of
it. The project has to call `captureException` in its `error.tsx` files.

## Not reported from the browser

- Errors with a `digest`. They are Next.js control flow, or a server error that the server already
  reported with its real stack.
- Events without an error object: scripts from another origin and `ResizeObserver` notices.
- Errors raised by a browser extension.
- The same error object twice, and more than 20 events per page load.

A rejection with something other than an error is reported as `UnhandledRejection`. Its text is
masked like any message; an object is never read.

## Route in the monitored project

It accepts reports from anyone, so it decides as much as it can by itself.

- The `Origin` must be the host of the request. This stops other sites, not a script.
- The browser only provides type, message, frames, `repeatCount`, up to 100, and the path of its
  address. The route turns the path into `page` (below) and sets everything else, `eventId` and `occurredAt` included, and ignores what the browser says.
- `authenticated` comes from a function of the project that gets the request headers. If it fails, the
  value is `false`. It must check the session, not just that a cookie exists, because it lets an
  error launch the agent (005).
- At most 30 reports per minute and server instance. Otherwise a visitor could use up the project's
  limit in 009 and silence its real errors.
- The answer never says what CatchFix replied.

## Page

An error thrown by React itself has no frame of the project, so the page is the only clue.

- The path goes no further than the project's own server, which already knows it. `page` is the route
  that matches it in `pages`, or `null`. The path itself is never sent to CatchFix.
- `readPages` lists the routes during the build, from the `app` directory. Route groups, parallel slots
  and private folders are not part of an address. Intercepting routes are left out, because their
  address is that of another page.
- As in Next.js, a fixed segment wins over `[id]`, and that over `[...rest]`.
- Without `pages`, or with a `basePath`, it is `null`. Server errors always have `null`: their stack
  already names the file.
- It is the page where the error happened, also when a repeated error is sent later.

## Stacks

V8, Firefox and Safari formats. The message is skipped before parsing, because a line in it could
look like a frame. Frames without a position (`native`, `Array.map (<anonymous>)`) are dropped.
Compiled frames count as own code here; translating them is up to the server.

## Throttling and sending

- Equality is as in 010 plus the position. Minified code often has no function names, so different
  errors would look equal without it.
- There are no timers. Servers can freeze between requests, so pending counts leave with the next
  equal error after the 60 seconds. The browser also sends them when the page is hidden.
- The server waits for the delivery, at most 3 seconds per attempt. Next.js keeps the function alive
  for that without delaying the response.
- One immediate retry on a network failure or 5xx, with the same `eventId`. Silence after a 429.

## Package

Monitored projects install a file built with `pnpm pack:sdk`, with a version of its own. Publishing
to a registry would need an account and a token that nothing else needs. It bundles the code of this
repository; other libraries stay as normal dependencies, so their licences and updates do too.

The SDKs are under the MIT licence and the rest of the repository under the AGPL-3.0, because an SDK
runs inside applications that may not be open source. The package may only bundle code from folders
under MIT: `packages/sdk-js`, `packages/contracts` and `packages/domain/src/sanitization`. Each one has
its own `LICENSE`, and the package carries it.
