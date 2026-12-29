# 014: Source control

The GitHub App of 013 answers whether a commit contains another one (004). What it does for a repair is
in 016.

- Each project may have a repository, `owner/name`. Without one, the answer is `unknown`.
- The token is limited to that repository and to reading contents, even if the App is installed with
  more permissions. It lives in memory, never in the database or a log.
- `ahead` and `identical` mean `yes`; `behind` and `diverged` mean `no`. Everything else is `unknown`:
  a deleted commit, a force push, no permission, a timeout.
- `yes` and `no` never change for a pair of commits, so they are remembered while the process lives.
  `unknown` is not.
- Asking takes at most 3 seconds in total. The event is waiting to be recorded.

Settings: `GITHUB_APP_CLIENT_ID` and `GITHUB_APP_PRIVATE_KEY`, in PEM format. Line breaks written as
`\n` are accepted, because some panels only keep one line.
