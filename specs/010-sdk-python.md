# 010: Python SDK

Reports unhandled exceptions of an ASGI application, such as FastAPI. Python 3.11 or later, and no
dependencies: it runs inside someone else's production process.

## The host comes first

- Reporting never raises, never changes a response and never waits for the network. Events go through
  a bounded queue to one daemon thread. When the queue is full, the event is dropped.
- The original exception always goes on exactly as it was.
- Incomplete or invalid configuration turns the client off, with one warning that names the setting
  and never its value. A missing variable must not stop a deployment.
- The thread starts with the first event and again after a fork, because web servers fork after
  loading the application and threads do not survive that. Windows has no fork.

## What is read

- The type, the message, and the file, function and line of each frame. Never local variables, the
  request, headers or source lines.
- Frames are reversed: Python lists the failing frame last, and 001 wants it first. With more than
  50, the ones nearest the failure stay.
- A frame is own code if its file is under the project root and not in an installed package or a
  virtual environment inside it.
- Some hosts install the project itself with `pip install .`, so its own code runs from
  `site-packages`. `installed_packages` maps each of those packages to its source directory. Their
  frames become own code with the path they have in the repository.
- An exception group with a single exception is reported as that exception. The group says nothing
  about the bug.
- Only `Exception`. Cancellation and process exit are not errors.
- `authenticated` comes from a function the host provides. If it fails, the value is `false`.

## Throttling

The first layer of rate limiting. The second one is in 009.

- Two errors are equal here if they share type and first 3 own frames, or first 3 frames if none is
  own. This is coarser than 003 on purpose: the message can differ on every request.
- The first one is sent at once. Equal ones in the next 60 seconds are only counted, and leave as one
  event with that `repeatCount` when the minute ends, so no count is lost.
- At most 200 different errors are tracked. Beyond that, new ones are sent without counting.

## Sending

- HTTPS only, except to the local machine. Redirects are not followed: that would hand the key to
  another host.
- A network failure or a 5xx is retried once with the same `eventId`. Any other answer is final.
- After a 429 nothing is sent until `Retry-After` has passed. Events in between are dropped.
- On exit, up to 2 seconds are spent sending what is pending.
