# 012: Source maps

A deployed Next.js application reports positions such as `_next/static/chunks/1f.js:1:4821`. Without
the original file and function the agent has nothing to open, and the fingerprint would change with
every build.

## What is uploaded

One entry per compiled file, prepared during the build of the monitored project:

- `file`: from `_next/static/` or `.next/server/`, as it appears in a stack.
- `sources`: the project's own files, each with its functions and where they start and end.
- `mappings`: as in the source map format. A position in third-party code is kept without its source,
  so that it does not inherit the previous one.

**Source code is never uploaded**, and the closed schema rejects the standard field that holds it.
Functions travel apart because source maps do not say which function contains a position.

`POST /api/v1/source-maps`, with the project's key and the same answers as 009. Up to 4,000,000
bytes per request; a build can use several.

## Build tool

`catchfix-source-maps [directory]`, right after `next build`, in the directory of the application.

- The maps under `static/` are **always deleted**, even if nothing was uploaded, because Next.js would
  publish them with the source code inside. Failing to delete one fails the build.
- Nothing else fails the build. A deployment must not depend on CatchFix.
- Uploads only from production builds. Other environments never launch the agent (005).
- A source is the project's own if the file exists under the current directory and outside
  `node_modules`. Paths are relative to that directory. Compiled files without own sources are left
  out.
- Function names are qualified, as in `Cart.total` or `Page.onClick`. They come from the original
  code because minified names change between builds, and the fingerprint uses them.

## Translating

Happens after sanitizing and before the fingerprint, for `browser` and `web-server`.

- A resolved frame takes the original file, function, line and column. A function without a name takes
  the name of the one around it, or `null` at the top level.
- A compiled frame that cannot be resolved stays as it is, with `inApp: false`.
- The stack is untranslated (003) if no own frame was resolved. A server stack without compiled
  frames needs no translation.
- Generated columns in a stack start at 1, and in a source map at 0.

## Which build

The route in the monitored project reports the commit it runs, but an old tab runs the code of an
older build. Browser file names contain a hash of their content, so the build is the one that has
most of the files in the stack; ties go to the reported commit and then to the newest. The event
takes the commit of that build. Otherwise an old tab would look like a regression (004).

Server file names can repeat between builds, so only the reported commit is used for them.

## Storage

- The newest 20 builds of each project. Equal contents are stored once.
- Uploading again replaces the files of that commit with the same name.
