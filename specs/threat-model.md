# Threat model

"Monitored project" is any application that reports errors to CatchFix.

## Assets

1. The production deployment and private source code of monitored projects.
2. Personal, financial and credential data that can appear inside an error.
3. Credentials: ingest keys, the key that launches agent sessions, GitHub App key, database URL.
4. The owner's agent quota.

## Trust boundaries

| From | To | Trust |
| --- | --- | --- |
| Browser | Monitored project's own server route | None. Anyone can post here |
| Monitored project | Ingest API | Authenticated by key; content is still untrusted |
| Ingest API | Agent session | Only the validated, sanitized event, labelled as untrusted data |
| Agent session | CatchFix | None. The patch is data to inspect, never code to run in CatchFix |
| Verifier session | CatchFix | Partial. It runs code that the agent wrote |

## Controls

| Threat | Control |
| --- | --- |
| Agent changes a deployed branch | The session is attached only to a mirror repository that deploys nothing, and cannot attach others (016) |
| Agent removes its own limits | Settings cannot be reloaded during a session, and are restored before each one (016) |
| Agent forges the verifier's result | Each session has a random key, and only the current one is read (016) |
| Forged call to the webhook | Signature over the raw body (016) |
| Agent uses other services of the owner | Sessions run without connectors |
| Agent sends code or data out | Restricted network; no production secrets in its environment |
| Prompt injection through an error | Closed schema (001), masking (002), patch checks (006), human review |
| Agent claims that tests pass | A second session runs them on a commit pinned by CatchFix, with commands that the agent cannot change (016) |
| Patch weakens its own checks | Vetoed paths and test-removal checks (006) |
| Forged browser errors drain the quota | Anonymous browser errors never launch automatically; daily budget (005) |
| Sensitive data in messages | Vocabulary allowlist, applied at the source and again on the server (002) |
| Secret leaked through this public repository | No secrets in Git or CI; every push is scanned; test data is invented |
| Pull request from a stranger | CI has read-only permissions and no secrets; no `pull_request_target` |

## Accepted risks

- The agent is root in its own machine. The limits stop it from using a tool it should not have, not
  from attacking the program that runs it. If it did, it could reach every repository of the owner's
  GitHub connection. What makes this unlikely is that an error can carry almost no free text (002).
- Masking makes some errors impossible to reproduce. The agent still tries and leaves a diagnosis.
- The verifier runs agent-written code, so a malicious patch could fake its result. This is why v1
  always requires human review.
- Allowed hosts include public services that could, in theory, carry data out.
- A property name read through a dynamic key can be data. See "Identifier templates" in 002.
