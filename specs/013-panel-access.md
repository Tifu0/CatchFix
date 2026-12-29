# 013: Access to the panel

The panel shows errors of private projects and will be able to launch the agent, so it opens only for
the people in a list.

## Signing in

With GitHub, through the web flow of the CatchFix GitHub App, with `state` and PKCE.

- The list holds numeric user IDs. A GitHub name can change hands; an ID cannot.
- `state` and the PKCE verifier live 10 minutes in a cookie of the browser that started. A callback
  without them, or with others, is rejected: otherwise someone could sign a victim in to an account
  that is not theirs.
- The GitHub token is used once, to read the ID, and then forgotten. It is never stored or logged.
- A failure goes back to the sign-in page with a fixed code. Nothing that GitHub or the address says
  is shown.

## Session

A cookie signed with HMAC-SHA256, valid for 7 days. No session table: opening a page should not
write to the database.

- The list is checked on every request, so removing someone takes effect with the next deployment.
  Changing the secret closes every session.
- `__Host-` prefix, `HttpOnly`, `Secure`, `SameSite=Lax`.
- The panel stays closed if any setting is missing or the secret has fewer than 32 characters. There
  are no default values.

## Data

Pages and actions only reach the data through one function that checks the session first. A new page
cannot forget it.

- Changing a group applies the rules of 004 under the same lock as 008, so a click never undoes an
  event that arrives at the same time.
- A key is shown once, when it is created or replaced. Only its hash is stored.

## Settings

`GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET`, `PANEL_ALLOWED_GITHUB_IDS` (separated by commas)
and `PANEL_SESSION_SECRET`. Only production has them.

The interface is in Spanish, the language of its only user. Everything else stays in English.
