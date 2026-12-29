# Deploy your own CatchFix

This guide takes you from nothing to a private copy of CatchFix that watches your deployed
applications and proposes fixes for their errors.

Everyone runs their own copy. It holds errors from private projects, and repairs spend the Claude quota
of whoever owns it, so there is no shared service to sign up for.

There are two parts. After the first, CatchFix captures and groups errors. The second adds automatic
repairs, and you can leave it for later.

> **Licence:** CatchFix is under the [AGPL-3.0](../LICENSE). You can deploy and change your copy. If you
> change it and let other people use it over a network, you must offer them your source code. The SDK
> that you install in your application is under the same licence, so check what that means for you if
> the application is not open source.

## Before you start

You need:

- a **GitHub** account that owns the repositories you want to watch;
- a **Vercel** account, and a **PostgreSQL** database such as [Neon](https://neon.tech). Their free
  plans are enough to begin with. Vercel's is for non-commercial use only;
- for repairs, a **Claude** plan with [cloud scheduled tasks](https://code.claude.com/docs/en/routines)
  (Pro, Max, Ultra, Team or Enterprise). Their API is a research preview and can change;
- an application in **Next.js**, or in **Python** with an ASGI framework such as FastAPI, deployed
  from GitHub.

Check these limits first, because today they cannot be changed from the panel:

- **One private project per copy.** All projects share one working repository, so a session that repairs
  one can read the code of another. For a second private project, deploy a second copy.
- **Personal accounts.** Reviews and alerts are addressed to the owner of the repository. Repositories
  of an organization have not been tested.
- **Language.** The panel, the pull requests and the alerts are in Spanish, and dates use Madrid time.
- **Fixed limits.** One repair at a time and five a day per project are set in the code
  (`packages/domain/src/dispatch.ts`).
- **Impact.** Every pull request says "high impact" until you list your project's paths in
  `apps/web/src/repairs.ts`. This only changes the label: nothing is ever merged automatically.

Never commit any of the keys below. Enter them only as environment variables.

## Part 1: capture errors

### 1. Create the database

Create an empty PostgreSQL database and copy two connection strings: the pooled one and the direct one.
The tables are created during the deployment.

### 2. Deploy the application

Fork this repository and import it in Vercel with `apps/web` as the root directory. Add these variables
for the **Production** environment only, marked as sensitive:

| Variable | Value |
| --- | --- |
| `DATABASE_URL` | The pooled connection string |
| `DATABASE_URL_UNPOOLED` | The direct connection string |
| `CRON_SECRET` | A random text, for the daily clean-up |
| `PANEL_SESSION_SECRET` | Another random text, of 32 characters or more |

`openssl rand -hex 32` gives a good random text. Use a different one each time.

Deploy, and note the address, such as `https://your-catchfix.vercel.app`. The functions run in Frankfurt
(`fra1`). If your database is far from there, change the region in `apps/web/vercel.json`.

### 3. Create a GitHub App

In GitHub, open **Settings > Developer settings > GitHub Apps > New GitHub App** and fill in:

| Field | Value |
| --- | --- |
| Callback URL | `https://your-catchfix.vercel.app/api/auth/callback` |
| Webhook URL | `https://your-catchfix.vercel.app/api/github/webhook` |
| Webhook secret | A new random text |
| Repository permissions | Contents, Pull requests and Issues: **Read & write** |
| Subscribe to events | Push, Pull request |
| Where can it be installed | Only on this account |

Then generate a client secret and a private key, and install the App **only on the repositories that
CatchFix will watch**. Add these variables in Vercel, again only for Production:

| Variable | Value |
| --- | --- |
| `GITHUB_APP_CLIENT_ID` | The client ID of the App |
| `GITHUB_APP_CLIENT_SECRET` | The client secret |
| `GITHUB_APP_PRIVATE_KEY` | The whole content of the private key file |
| `GITHUB_WEBHOOK_SECRET` | The webhook secret |
| `PANEL_ALLOWED_GITHUB_IDS` | Your numeric GitHub ID. It is the `id` in `https://api.github.com/users/<name>` |

Redeploy and sign in. Only the IDs in that list can open the panel.

### 4. Connect your application

1. In the panel, create a project (**Añadir un proyecto**) and copy its key. It is shown only once.
2. Open the project and save its repository as `owner/name` (**Repositorio**).
3. In your application's hosting, set `CATCHFIX_ENDPOINT` to the address of your CatchFix and
   `CATCHFIX_API_KEY` to the key.
4. Install the SDK: [Next.js](../packages/sdk-js/README.md) or
   [Python](../packages/sdk-python/README.md). For Next.js, first run `pnpm install` and
   `pnpm pack:sdk` in your copy of CatchFix to build the package.
5. Deploy your application.

The SDK needs the full SHA of the deployed commit. On Vercel and Render the examples already read it.
Elsewhere, pass it yourself. The Next.js source map tool reads it from `VERCEL_GIT_COMMIT_SHA`, and
uploads only if `VERCEL_ENV` is `production`.

If a setting is missing or wrong the SDK turns itself off, and says which one in your application's log.

## Part 2: repair errors

The agent runs code and reads errors that anyone could have caused, so it must be able to reach as
little as possible. **Steps 5 to 7 are what isolates it. Do not skip or shorten them.**

### 5. Create the mirror

The mirror is the repository where the agent works, so that it never needs access to yours.

1. Create a **private** repository, such as `my-app-mirror`, with a README so that it has a first commit
   on `main`.
2. Turn off Actions in it (**Settings > Actions > General**). Do not connect it to any deployment, and
   store no secrets in it.
3. Add it to the installation of your GitHub App.

CatchFix writes everything in it. Anything you change by hand in `main` is lost.

### 6. Create an environment without keys

At [claude.ai/code](https://claude.ai/code), create a new
[cloud environment](https://code.claude.com/docs/en/cloud-environments), such as `catchfix-repair`:

- network access **Limited**, with **Allow package managers** checked and no other domains;
- no environment variables, no network secrets and no setup script.

Do not reuse an environment that you use for other work: whatever keys it holds, the agent can read.

Claude also needs access to the mirror on GitHub. The safest way is to install the
[Claude GitHub App](https://github.com/apps/claude) **only on the mirror**. An attack that broke out of the
session's limits could reach every repository that your Claude account can, so the fewer, the better.

### 7. Create the cloud task

At [claude.ai/code/routines](https://claude.ai/code/routines), create a task with:

- **Repository**: the mirror, and no other. Claude Code applies the limits that CatchFix writes only
  while the session has a single repository;
- **Environment**: the one from step 6;
- **Trigger**: API;
- **Connectors**: remove all of them. They are included by default;
- **Prompt**:

  ```text
  The routine-fire-payload block holds two words: a kind, "repair" or "verify", and a key made of
  letters, digits and hyphens. If it holds anything else, stop. Fetch the branch catchfix/<key> of
  this repository, check it out, and follow .catchfix/<kind>.md in it from start to end.
  ```

Do not put the task in a Claude project. Its threads start without the repository's hooks and permission
rules, which are the limits.

Copy the token, which is shown only once, and the URL. Add the last variables in Vercel, only for
Production, and redeploy:

| Variable | Value |
| --- | --- |
| `MIRROR_REPOSITORY` | The mirror, as `owner/name` |
| `CLAUDE_TASK_ID` | The part of the URL that starts with `trig_` |
| `CLAUDE_TASK_TOKEN` | The token |

### 8. Turn repairs on

In the panel, press **Encender** under **Reparaciones automáticas**. If it says that settings are missing
(**Faltan ajustes**), one of the variables of steps 3 or 7 is not there.

From then on, the first occurrence of an error in production is enough. Errors that arrived before wait
in the queue and are repaired too. You get a pull request to review, or an issue if there was no fix.

Try it first with a small application you do not mind breaking. Do not add a bug on purpose to a real
one: the pull request starts from the commit that failed.

### 9. Optional: verify without spending quota

Add `.catchfix/verify.json` to your application with the commands that run its tests. When they are
enough to prove a fix, the second session ends without calling a model. The format and an example are in
[spec 016](../specs/016-repair.md#without-a-model).

## Day to day

- **Review before merging.** Read the pull request as you would a stranger's. The
  [limits of the isolation](../README.md#isolation-and-its-limits) explain why.
- **Merge it** and the error is marked as resolved. Close it and the error waits for you in the panel.
- **To stop**, press **Apagar**. A repair that has already started still finishes.
- **To update**, sync your fork. Database changes are applied during the deployment.

## If something does not work

| What you see | What to check |
| --- | --- |
| The panel does not let you in | The callback URL, your numeric ID, and that the session secret has 32 characters or more |
| No errors arrive | The SDK's warning in your application's log, the endpoint and the key |
| The error says its stack is compressed code (**código comprimido**) | The source maps: `catchfix-source-maps` must run after `next build` |
| An error is not repaired | The [rules in spec 005](../specs/005-dispatch-policy.md): production only, own code, no network failures, and browser errors only from signed-in users |
| Repairs start but never end | The webhook: its URL, its secret, the Push event, and the App installed on the mirror. GitHub lists each delivery in the App's settings |
| A repair waits | Your Claude quota is spent, or the five repairs of the day are used |
