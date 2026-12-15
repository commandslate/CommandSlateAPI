# command-slate-api

CommandSlate's **model catalog and issue-tracker sign-in service**: a
Cloudflare Worker on Hono, storing to D1 through Drizzle.

Two jobs:

- **Model catalog**: what the desktop app's model picker offers per harness.
  See [Model catalog](#model-catalog).
- **Integrations**: the OAuth token exchange behind the app's Issues view
  (Linear, Jira Cloud, GitHub, GitLab.com). See [Integrations](#integrations-issues).

The repo also holds **Gatekeeper** (`gatekeeper/`), a separate Worker in front
of the update bucket. See [Gatekeeper](#gatekeeper).

---

## Quick start

```bash
npm install
npm run db:migrate        # create the tables in local D1
npm run dev               # wrangler dev on http://localhost:8787
curl http://localhost:8787/v1/models
```

---

## API

Base URL in production: `https://api.commandslate.ai`

Every error, including 404, comes back in one shape:

```json
{ "error": { "code": "validation_failed", "message": "Request failed validation.",
             "details": [{ "path": "models.0.id", "message": "Required" }] } }
```

Branch on `code`; `message` is for humans and may be reworded.

Routes marked **operator** need `Authorization: Bearer <access token>` from
the identity service (`auth.commandslate.ai`) for an account on
`ADMIN_ALLOWLIST`. With the allowlist unset they answer `503` — they fail
closed, they never fall open. Every operator call is written to the admin
audit log under the caller's verified id.

| Method | Path | Who | What |
| --- | --- | --- | --- |
| `GET` | `/health` | anyone | liveness |
| `GET` | `/v1/models` | anyone | the model picker catalog for every harness (see [Model catalog](#model-catalog)) |
| `GET` | `/v1/models/:harness` | anyone | one harness's models and effort tiers |
| `GET` | `/admin/models` | operator | the catalog, as the console sees it |
| `PUT` | `/admin/models/:harness` | operator | replace one harness's list |
| `POST` | `/admin/models/:harness/reset` | operator | go back to the built-in list |
| `GET` | `/v1/integrations` | anyone | issue-tracker providers set up here (see [Integrations](#integrations-issues)) |
| `POST` | `/v1/integrations/:provider/token` | anyone (per-IP limit) | exchange an OAuth code (PKCE) for tokens |
| `POST` | `/v1/integrations/:provider/refresh` | anyone (per-IP limit) | refresh tokens (rotated) |
| `POST` | `/v1/integrations/:provider/revoke` | anyone (per-IP limit) | revoke a token at the provider |

---

## Deploying

Production is deployed from a local checkout of `main`, not by CI:

```bash
npm run typecheck && npm test
npm run deploy
```

`npm run deploy` applies pending remote D1 migrations (`db:migrate:remote`),
then runs `wrangler deploy --env production`, so a deploy cannot land code
that is ahead of its schema. Never run a bare `wrangler deploy`: without
`--env production` it updates the separate `command-slate-api-dev` Worker.

Check it afterwards:

```bash
curl https://api.commandslate.ai/health
curl -s https://api.commandslate.ai/v1/models | jq .updatedAt
```

Every binding in `wrangler.toml` must name something that exists on the
Cloudflare account, or the deploy fails and nothing changes.

---

## Local development

```bash
npm install
cp .dev.vars.example .dev.vars     # optional: ADMIN_ALLOWLIST, tracker client ids
npm run db:migrate                 # apply migrations to local D1
npm run dev                        # http://localhost:8787
npm test
npm run typecheck
```

Local D1 lives under `.wrangler/` (gitignored). `wrangler dev` runs the
Worker and a real local D1 on your machine.

**Gotcha:** miniflare keys the local database by `database_id`, so changing that
value in `wrangler.toml` points local dev at a *fresh, empty* database and every
write fails with `no such table`. Run `npm run db:migrate` again after any change
to it.

## Migrations

Schema lives in `src/db/schema.ts`. SQL is generated from it — never hand-write a
migration and never edit one that has been applied.

```bash
npm run db:generate        # schema.ts -> migrations/*.sql   (offline)
npm run db:migrate         # apply to LOCAL D1
npm run db:migrate:remote  # apply to PRODUCTION D1
```

`schema.ts` still describes tables only the removed features used (feedback,
voice, diagrams, mods, subscriptions and more). They are kept on purpose: the
tables and their data are still in production D1, and dropping them from the
schema would make `db:generate` write `DROP TABLE` migrations.

`db:migrate*` run `scripts/migrate.mjs`, a thin wrapper over
`wrangler d1 migrations apply`. It reads the database name out of
`wrangler.toml`, adds `--env production` for `remote`, and refuses to contact
Cloudflare while `database_id` is a `TODO_…` placeholder. `--remote` is never
a default. Anything after `--` is passed through.

---

## Provisioning (operator, once)

Nothing in this repo creates Cloudflare resources.

1. `npx wrangler login`
2. `npx wrangler d1 create command-slate-api`, and copy the `database_id` into
   **both** entries in `wrangler.toml`. **Already done** for this repo.
3. `npx wrangler secret put ADMIN_ALLOWLIST --env production`: who may use
   `/admin/models`.
4. The tracker secrets, per [Integrations](#integrations-issues).
5. `npm run deploy`. `wrangler.toml` claims `api.commandslate.ai` as a custom
   domain, which needs the `commandslate.ai` zone on the same account.

---

## Configuration

| Name | Where | What |
| --- | --- | --- |
| `TRUSTED_ORIGINS` | `wrangler.toml` `[vars]` | comma-separated CORS allowlist. An origin not listed gets no `Access-Control-Allow-Origin`, so browsers block it. Includes the desktop app's `commandslate://app` scheme. |
| `AUTH_BASE_URL` | `wrangler.toml` `[vars]` | where operator bearer tokens are verified (`GET {AUTH_BASE_URL}/me`). Unset → `/admin` answers 503. |
| `ADMIN_ALLOWLIST` | **secret** | comma-separated identity-service account ids and/or emails who may use `/admin`. Unset or empty → every `/admin` route answers 503. |
| `LINEAR_CLIENT_ID`, `LINEAR_CLIENT_SECRET` | **secret** | the Linear OAuth app for Issues. The client id alone enables Linear; the secret is optional with PKCE. Never logged. |
| `JIRA_CLIENT_ID`, `JIRA_CLIENT_SECRET` | **secret** | the Atlassian OAuth 2.0 (3LO) app for Jira in Issues. Both are needed (no PKCE). Never logged. |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | **secret** | the `commandslate-issues` GitHub App for GitHub in Issues. Both are needed (GitHub wants the secret even with PKCE). Never logged. |
| `GITLAB_CLIENT_ID`, `GITLAB_CLIENT_SECRET` | **secret** | the confidential gitlab.com OAuth application for GitLab in Issues. Both are needed (confidential, so the secret goes with PKCE). Never logged. |
| `INTEGRATIONS_RATE_LIMIT` | `wrangler.toml` `[[ratelimits]]` | 10 a minute per client IP per integrations POST. |

---

## Layout

```
src/index.ts            Worker entry — exports the fetch handler
src/app.ts              app assembly: CORS, health, error shape, route mounting
src/deps.ts             what the routes depend on (store, clock, ids, identity, fetch)
src/env.ts              bindings and vars
src/db/schema.ts        Drizzle schema (the source of truth for migrations)
src/db/store.ts         Store interface + the D1/Drizzle implementation
src/models/             model picker catalog: built-in lists, /v1/models, /admin/models
src/integrations/       Issues: tracker provider registry and the OAuth token/refresh/revoke routes
src/admin/              the operator gate (ADMIN_ALLOWLIST) and the audit log
src/lib/                request-body caps, error shape, user identity, rate limits
migrations/             generated SQL, applied by wrangler
scripts/migrate.mjs     the migrate wrapper
test/                   route tests over an in-memory Store
gatekeeper/             Gatekeeper, its own Worker in front of the update bucket (see Gatekeeper)
```

The routes depend on the `Store` interface, not on D1, so the tests exercise
the real routing, validation, status codes and CORS with an in-memory store and
a fixed clock.

---

## Model catalog

What the desktop app's model picker and `/model` autocomplete offer, per
harness: `claude`, `codex`, `grok` (the app's provider ids). The lists live
in `src/models/catalog.ts` and match the engine's built-in lists
(command-slate `rust/engine/src/providers/*.rs`).

```json
{ "updatedAt": "2026-12-12T00:00:00.000Z",
  "harnesses": {
    "claude": { "models": [{ "id": "opus", "name": "Opus", "description": "For complex work and everyday tasks", "primary": true }],
                "efforts": ["low", "medium", "high", "xhigh", "max"],
                "updatedAt": "2026-12-12T00:00:00.000Z", "source": "builtin" } } }
```

`id` is passed to the CLI as is, so it must be what that CLI takes (Claude
Code aliases like `opus[1m]`, not API ids). The first model is the suggested
default; `primary: false` puts a model under "More models". No sign-in needed.
Answers carry an `ETag` and `Cache-Control: public, max-age=300`; send the
ETag back as `If-None-Match` and an unchanged catalog is a bare `304`.

To change a list without a deploy, an operator calls
`PUT /admin/models/:harness` with `{ "models": [...], "efforts": [...] }`
(`efforts` optional: left out, the harness keeps its current tiers) and an
`Idempotency-Key` header, which replaces that harness's list (`source:
"operator"`). `POST /admin/models/:harness/reset` (also with an
`Idempotency-Key`) drops it and serves the built-in list again. A retried
request with the same key replays the first answer instead of acting twice.

---

## Integrations (Issues)

The server side of **Issues**, the view that lists a user's tracker
issues and starts threads from them, from Linear, Jira Cloud, GitHub and
GitLab.com; another tracker plugs in as configuration (below).

The desktop app runs the OAuth PKCE flow in the browser on its fixed
loopback listener (`http://127.0.0.1:8976`), receives the code at
`/integrations/<provider>/callback`, and asks this API to exchange it. The
API adds the client secret when one is set, calls the provider, and hands the
tokens straight back. **Tokens are never stored or logged here** (not D1, not
logs, not analytics): the app keeps them in the OS keychain. The rule is
written at the top of `src/integrations/oauth.ts`.

| Route | Needs | What |
| --- | --- | --- |
| `GET /v1/integrations` | nothing | the providers set up on this deployment |
| `POST /v1/integrations/:provider/token` | nothing | code + PKCE verifier for tokens |
| `POST /v1/integrations/:provider/refresh` | nothing | refresh token for new tokens |
| `POST /v1/integrations/:provider/revoke` | nothing | revoke a token at the provider |

**No CommandSlate sign-in is needed** (operator decision, 2026-11-16): the
trackers are for every user, signed out included, so the Issues view works
without an account. A bearer token, if sent, is ignored. The user's identity
is the tracker's own sign-in, and a code is bound to the app's loopback
redirect and its PKCE verifier, so the open exchange hands a stranger nothing
usable. The three POSTs are limited to 10 a minute per client IP per route
(`INTEGRATIONS_RATE_LIMIT`, **429** `rate_limited`; the IP is a limiter key
only, never stored). Every token response is `Cache-Control: no-store`.

#### GET /v1/integrations

Providers that are not set up are left out, so the app shows Connect only
for these.

```json
{
  "providers": [
    {
      "id": "linear",
      "name": "Linear",
      "authorizeUrl": "https://linear.app/oauth/authorize",
      "clientId": "5a1c…",
      "scopes": ["read", "issues:create", "comments:create"],
      "scope": "read,issues:create,comments:create",
      "pkce": "S256",
      "authorizeParams": { "actor": "user", "prompt": "consent" },
      "redirectPath": "/integrations/linear/callback",
      "redirectUri": "http://127.0.0.1:8976/integrations/linear/callback",
      "revocable": true
    }
  ]
}
```

The app opens `authorizeUrl` with `client_id`, `redirect_uri`,
`response_type=code`, `scope`, `state`, `code_challenge`,
`code_challenge_method=S256` and every `authorizeParams` entry.
`prompt=consent` is what lets a user connect a second Linear workspace.

#### POST /v1/integrations/:provider/token

```json
{ "code": "9f2c…", "codeVerifier": "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk",
  "redirectUri": "http://127.0.0.1:8976/integrations/linear/callback" }
```

`redirectUri` must be exactly that provider's loopback callback, or **400**
`invalid_redirect_uri`. `codeVerifier` is an RFC 7636 verifier (43 to 128
characters).

```json
{ "accessToken": "lin_oauth_…", "refreshToken": "lin_refresh_…",
  "expiresAt": "2026-11-01T12:00:00.000Z", "scope": "read,issues:create,comments:create" }
```

`refreshToken`, `expiresAt` and `scope` are `null` when the provider leaves
them out. Linear access tokens last 24 hours.

#### POST /v1/integrations/:provider/refresh

`{ "refreshToken": "lin_refresh_…" }` → the same shape as `/token`.

Linear **rotates** refresh tokens: the response carries a new
`refreshToken`, and the app must replace the old one. The API makes exactly
one call to Linear and never retries, so a token is never spent twice behind
the app's back. If the answer is lost (**502** `provider_unavailable` with
`details.retryable: true`), the app keeps the OLD refresh token and tries
again: Linear replays the same answer for it for 30 minutes.

#### POST /v1/integrations/:provider/revoke

`{ "token": "lin_oauth_…", "tokenTypeHint": "access_token" }` (hint optional,
`access_token` or `refresh_token`) → `{ "revoked": true }`. A token the
provider no longer knows also counts as revoked.

#### Errors

| Status | `code` | When | What the app does |
| --- | --- | --- | --- |
| 400 | `reconnect` | the provider said `invalid_grant`: code used or expired, refresh token revoked or expired | keep showing cached issues with a quiet Reconnect row |
| 400 | `invalid_redirect_uri` | not the provider's loopback callback | a bug in the app |
| 400 | `provider_rejected` | any other OAuth error; `details.providerError` names it | show the sign-in failed |
| 404 | `unknown_provider` | no such provider id | |
| 429 | `rate_limited` / `provider_rate_limited` | our limit / the provider's | wait a minute |
| 502 | `provider_unavailable` | network, timeout, 5xx or an unreadable answer; `details.retryable` | try again later |
| 503 | `provider_not_configured` | the provider's secrets are not set here | hide it |
| 503 | `provider_misconfigured` | the provider said `invalid_client` | operator fixes the secrets |

### Setting up Linear (the developer, once)

1. In Linear, open **Settings > API > OAuth applications** and choose
   **Create new**. (Use a workspace you administer; the app can be made
   public later so users in any workspace can sign in.)
2. Name it **CommandSlate**, add the icon and the website
   `https://commandslate.ai`.
3. Set the **Callback URL** to exactly
   `http://127.0.0.1:8976/integrations/linear/callback`.
4. Leave **Client credentials** (actor=app) off; CommandSlate signs in as the
   user (`actor=user`). Turn on **Public** if users outside your workspace
   should be able to connect.
5. Save, then copy the **Client ID** and **Client secret**.
6. Set them on the Worker:

   ```sh
   npx wrangler secret put LINEAR_CLIENT_ID --env production
   npx wrangler secret put LINEAR_CLIENT_SECRET --env production
   ```

   and in `.dev.vars` for local work. `LINEAR_CLIENT_ID` alone turns Linear
   on (PKCE makes the secret optional); set the secret as well and it is sent
   on every exchange and refresh.
7. Deploy (the `INTEGRATIONS_RATE_LIMIT` binding is in `wrangler.toml`), then
   check `GET /v1/integrations` lists `linear`.

### Setting up Jira Cloud (the developer, once)

Jira signs in through Atlassian's OAuth 2.0 (3LO). One sign-in opens every
Jira site the user grants on the consent screen; the app lists them itself
(`accessible-resources`) and each workspace picks which sites it shows.

1. Open the [Atlassian developer console](https://developer.atlassian.com/console/myapps/)
   and choose **Create > OAuth 2.0 integration**. Name it **CommandSlate**.
2. Under **Permissions**, add **Jira API** and grant `read:jira-work`,
   `write:jira-work` and `read:jira-user`. Add **User identity API** and grant
   `read:me`. (`offline_access` is not listed there; asking for it on the
   authorize page is enough to get a refresh token.)
3. Under **Authorization**, set the **Callback URL** to exactly
   `http://127.0.0.1:8976/integrations/jira/callback`.
   **Check this first:** Atlassian's docs do not say whether a plain-http
   loopback address is accepted. If the console refuses it, Jira needs a
   different sign-in route (an https callback this API serves and hands back
   to the app) before anything else here works.
4. Under **Distribution**, set it to **Sharing** so users outside your own
   Atlassian site can connect.
5. From **Settings**, copy the **Client ID** and **Secret**, and set both:

   ```sh
   npx wrangler secret put JIRA_CLIENT_ID --env production
   npx wrangler secret put JIRA_CLIENT_SECRET --env production
   ```

   Atlassian has no PKCE, so Jira is on only when **both** are set.
6. Check `GET /v1/integrations` lists `jira`.

How Jira differs from Linear here:

- the token and refresh calls go as JSON (Atlassian's format), with the
  secret, and no `code_verifier` (the app still sends one; it is dropped);
- access tokens last an hour; refresh tokens rotate like Linear's, the old
  one stays usable for 10 minutes, and one unused for 90 days expires. A
  spent one is answered **403** `invalid_grant`, which is `reconnect` here
  like any other `invalid_grant`;
- there is no revocation endpoint (`revocable: false`; `/revoke` answers
  **404** `not_supported`). Disconnecting forgets the tokens on the device,
  and the user removes the app under their Atlassian account's
  **Connected apps**.

### Setting up GitHub (the developer, once)

GitHub signs in through a **GitHub App**'s user access tokens, not an OAuth
app: the permissions are fixed on the app, and a user sees only the
repositories they install it on. The registered app is
[`commandslate-issues`](https://github.com/settings/apps/commandslate-issues),
owned by @krnblds.

1. [Register a GitHub App](https://github.com/settings/apps/new) with:
   - **Callback URL** exactly `http://127.0.0.1:8976/integrations/github/callback`;
   - **Expire user authorization tokens** on (tokens that refresh);
   - **Request user authorization (OAuth) during installation** OFF. With it
     on, GitHub sends the browser to the Callback URL after an install, where
     nothing listens outside a sign-in, so the install looks broken;
   - **Setup URL** `https://commandslate.ai/github-app/` (the website's
     "installed" page), with **Redirect on update** ticked, so changing the
     app's repository selection lands there too;
   - **Webhook** off;
   - **Repository permissions**: Issues read and write, Metadata read-only,
     and nothing else;
   - installable on **Any account**.
2. Under **Credentials**, generate a client secret, and a private key (GitHub
   will not let the app be installed without one, though nothing here uses
   it).
3. Set the Client ID and the secret:

   ```sh
   npx wrangler secret put GITHUB_CLIENT_ID --env production
   npx wrangler secret put GITHUB_CLIENT_SECRET --env production
   ```

   GitHub needs the secret even with PKCE, so it is on only when **both** are
   set.
4. Check `GET /v1/integrations` lists `github`, with its `installUrl`.

How GitHub differs here:

- no scopes (`scope` is empty): the app's permissions decide;
- a refused exchange or refresh comes back as **200** with an `error` field
  and GitHub's own codes. `bad_verification_code` and `bad_refresh_token`
  are read as `invalid_grant` (so `reconnect`), and
  `incorrect_client_credentials` as `invalid_client`;
- access tokens last 8 hours and refresh tokens 6 months, rotating like
  Linear's;
- `installUrl` (the app's install page) is listed with the provider, so the
  app can link to it when a sign-in sees no repositories yet. Registering
  the app under another name means changing it in `providers.ts`;
- no revocation endpoint in the RFC 7009 form (`revocable: false`); the user
  revokes the app under their GitHub settings.

### Setting up GitLab.com (the developer, once)

GitLab signs in through a gitlab.com **OAuth application**. It is for
gitlab.com only: self-hosted GitLab cannot use this application, so the app
signs in to it with a personal access token and never reaches this API.

1. On gitlab.com, open **User settings > Applications** (or the owning
   group's **Settings > Applications**) and choose **Add new application**.
   Name it **CommandSlate**.
2. Set the **Redirect URI** to exactly
   `http://127.0.0.1:8976/integrations/gitlab/callback`.
3. Leave **Confidential** ticked, and tick the one scope **`api`**. GitLab
   has no issues-only scope, and `read_api` cannot create, comment on or
   close an issue.
4. Save, then copy the **Application ID** and **Secret**, and set both:

   ```sh
   npx wrangler secret put GITLAB_CLIENT_ID --env production
   npx wrangler secret put GITLAB_CLIENT_SECRET --env production
   ```

   The application is confidential, so the secret goes with PKCE on every
   exchange, refresh and revoke, and GitLab is on only when **both** are set.
5. Check `GET /v1/integrations` lists `gitlab`.

How GitLab differs here:

- one scope, `api`, space-joined like Jira's; no extra authorize parameters;
- access tokens last 2 hours; refresh tokens rotate (a refresh retires the
  old pair), so `/refresh` is one call, never retried;
- the refresh call also sends `redirect_uri` (the loopback callback), as
  GitLab's refresh grant documents; no other provider's refresh does;
- revocable (`revocable: true`): `/revoke` calls `https://gitlab.com/oauth/revoke`
  with the client credentials.

### Adding another tracker

It is one entry in `PROVIDERS` (`src/integrations/providers.ts`): its
display name, authorize / token / revoke URLs, default scopes and how they
are joined, whether it takes PKCE, whether the secret is required, extra
authorize parameters, whether the token calls are form-encoded or JSON, and
the env vars holding its client id and secret (added to `src/env.ts`).
Then register `http://127.0.0.1:8976/integrations/<id>/callback` in that
provider's OAuth app and `wrangler secret put` the two values. The app also
needs a reader for the tracker before it offers Connect for it. Jira Data
Center uses a personal access token in the app instead and never reaches
this API.

---

## Gatekeeper

`gatekeeper/` is its own Worker, **command-slate-gatekeeper**, that serves
`updates.commandslate.ai` from the R2 update bucket (`commandslate-updates`).
Stable installers are public: anyone can download and update CommandSlate
without an account (COM-205). Early builds are for staff only, and anything
outside the update layout needs a key. It is a self-contained package
(its own `package.json`, `tsconfig.json`, `wrangler.jsonc`, tests and CI job)
and imports nothing from the API, so it can move to its own repo as it is.

Publishing is unchanged: CI writes to the bucket through R2's S3 API, which
Gatekeeper does not sit in front of.

### What it serves

| Path | Who gets it |
| --- | --- |
| `<project>/latest-*.json` (every pointer, `-early` ones included), `<project>/appcast*.xml` | Anyone. Same paths, same bytes, the stored `Content-Type`, `ETag` / `If-None-Match` → 304, `Cache-Control: public, max-age=60` |
| a **stable** installer: anything under `<project>/versions/` that is not early (DMGs, `.exe`s, `.deb`s, older versions no pointer names any more) | Anyone, **no key and no daily limit**. `Cache-Control: public, max-age=60, no-transform`. A key sent along (the app's login) is ignored, not checked |
| an **early** installer (see Early builds) | Only a **staff** account: the app's login with role `admin`, or a signed link with `staff=1` |
| everything else (anything else under a project, anything outside a configured project) | Only with a **signed link** or the **app's login**, see below |

`<project>` is any prefix in `PROJECTS` (`command-slate,command-voice`); both
projects get the same rules. A `latest-*.json` that is not directly under a
project prefix is not a pointer: under `versions/` it is a stable installer
file, elsewhere a gated object.

The early check runs first, so an early build is never served as a stable
one. If the early pointers cannot be read, the channel of a `versions/`
object is unknown: only staff get it, and everyone else gets 503 `unavailable`
(try again), never "sign in".

Installers stream straight from R2: `ETag`, `Last-Modified`,
`Content-Length`, `Accept-Ranges: bytes`, a single `Range` → 206 with
`Content-Range`, past-the-end → 416, `If-Range`, `If-None-Match` /
`If-Modified-Since` → 304, so the Windows updater and browsers can resume.
Gated ones are `Cache-Control: private, no-store, no-transform`: never kept
for another user. Every installer is `no-transform`, never recompressed. The
bytes are the stored bytes (the GET is pinned to the ETag the HEAD saw), so
Sparkle's EdDSA signature and the Windows updater's SHA-256 check still hold.

### The two keys

A stable installer needs neither. The keys are for early builds (staff) and
for gated objects outside the update layout.

**1. A signed link**, minted by anything holding `DOWNLOAD_LINK_SECRET`, for
a staff account fetching an early build (`staff=1`). The website no longer
mints links: since COM-205 its download buttons go straight to the stable
installer's public URL, and it never minted staff ones. Gatekeeper still
accepts both kinds, so a staff tool can sign one with the reference signer
below:

```
https://updates.commandslate.ai/<object path>?exp=<unix seconds>&uid=<account id>&sig=<signature>[&staff=1]

payload   = "GET\n" + <object path> + "\n" + <exp> + "\n" + <uid>              (ordinary link)
          = "GET\n" + <object path> + "\n" + <exp> + "\n" + <uid> + "\nstaff"  (staff link, &staff=1)
signature = base64url( HMAC-SHA256( key = UTF-8 bytes of DOWNLOAD_LINK_SECRET, message = UTF-8 bytes of payload ) ), no "=" padding
```

- `<object path>` is the R2 key: no leading slash, **not** percent-encoded,
  e.g. `command-slate/versions/1.4.0/windows/CommandSlateSetup-x64.exe`. In the
  URL each path segment is percent-encoded; Gatekeeper decodes before checking.
  Get it from the manifest's `url` (its pathname without the leading `/`).
- `<exp>` is a whole number of Unix seconds. Valid while `exp > now` and
  `exp - now <= 600`. Mint 5-minute links (`exp = now + 300`); the 10-minute
  ceiling leaves room for clock skew, nothing more.
- `<uid>` is the auth service's account id (`user.id` from `/me`),
  `[A-Za-z0-9_-]{1,128}`. It is the account the daily limit is charged to.
- `staff=1` is only for a staff account (role `admin`), and only when the link
  is for an early build. The flag is inside the signed payload, so it cannot be
  added to, or removed from, a link after signing.
- The signature is compared in constant time (`crypto.subtle.verify`).

Reference signer (TypeScript, Workers or Node 20+; the same
code is `signDownloadLink` in `gatekeeper/src/signed-link.ts`, keep them
identical):

```ts
export async function signDownloadLink(opts: {
  baseUrl: string;      // "https://updates.commandslate.ai"
  objectPath: string;   // R2 key, no leading slash, not encoded
  uid: string;          // the signed-in account's id
  secret: string;       // DOWNLOAD_LINK_SECRET
  staff?: boolean;      // only for a staff account fetching an early build
  ttlSeconds?: number;  // default 300; Gatekeeper refuses more than 600
  nowMs?: number;
}): Promise<string> {
  const exp = Math.floor((opts.nowMs ?? Date.now()) / 1000) + (opts.ttlSeconds ?? 300);
  const staff = opts.staff ?? false;
  const payload = `GET\n${opts.objectPath}\n${exp}\n${opts.uid}${staff ? "\nstaff" : ""}`;
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(opts.secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload)));
  let bin = "";
  for (const b of mac) bin += String.fromCharCode(b);
  const sig = btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const path = opts.objectPath.split("/").map(encodeURIComponent).join("/");
  const q = new URLSearchParams({ exp: String(exp), uid: opts.uid, sig });
  if (staff) q.set("staff", "1");
  return `${opts.baseUrl.replace(/\/+$/, "")}/${path}?${q}`;
}
```

Test vectors (checked by `gatekeeper/test/signed-link.test.ts`, and
reproducible with `openssl dgst -sha256 -hmac`). Secret
`test-download-link-secret-0123456789abcdef`, uid
`aliceAccount0000000000000000001`, now `2026-10-30T12:00:00Z`, TTL 300 s
(`exp = 1793361900`):

| | object path | sig |
| --- | --- | --- |
| ordinary | `command-slate/versions/1.4.0/windows/CommandSlateSetup-x64.exe` | `vHkhyOzpQFk7bd0eKnI3P43z7YEPFYzpLyIhITCJMwE` |
| staff | `command-slate/versions/1.5.0-beta.1/windows/CommandSlateSetup-x64.exe` | `uZKMuH5P-6ZZY0iysykwftZ96VXRPLjaz70btgsWo0Y` |

```
https://updates.commandslate.ai/command-slate/versions/1.4.0/windows/CommandSlateSetup-x64.exe?exp=1793361900&uid=aliceAccount0000000000000000001&sig=vHkhyOzpQFk7bd0eKnI3P43z7YEPFYzpLyIhITCJMwE
https://updates.commandslate.ai/command-slate/versions/1.5.0-beta.1/windows/CommandSlateSetup-x64.exe?exp=1793361900&uid=aliceAccount0000000000000000001&sig=uZKMuH5P-6ZZY0iysykwftZ96VXRPLjaz70btgsWo0Y&staff=1
```

**2. The app's login**: `Authorization: Bearer <token>` on the download
request. Verified exactly as the API does (`gatekeeper/src/identity.ts`
mirrors `src/lib/identity.ts`; change both together): `GET {AUTH_BASE_URL}/me`
with the same header, 5 s timeout, a "yes" cached in the isolate for 30 s
keyed by a SHA-256 of the token, a "no" never cached. Staff is role `admin`.

A link is checked first (no network). If it fails and a bearer token came
too, the token decides.

### Early builds

An installer is early, and needs a staff account (bearer with role `admin`,
or a link signed with `staff=1`), when either:

- a directory in its path is named exactly `early`
  (`<project>/early/…`, `<project>/versions/<v>/early/…`), or
- a `<project>/latest-*-early.json` points at it (its `url`) and no stable
  `<project>/latest-*.json` does.

The second rule fits how early builds are published: the installer goes in
the ordinary `versions/<version>/<platform>/` path and only the `-early`
pointer names it. When a stable pointer names the same file (the build is
promoted), it opens to everyone with nothing moved. Gatekeeper reads the
pointers from R2 once a minute per isolate. If it cannot read them, it
refuses non-staff downloads of anything under `versions/` with 503 rather
than guess, signed in or not.

### Daily limit

At most `DOWNLOADS_PER_DAY` (default 20) gated downloads per account per UTC
day, link and login counted together. Stable installers are never counted:
they are public, and a key sent with one is not even checked. It is a **Durable Object per account**
(`DownloadLimiter`), not the Workers rate-limiting binding: that binding only
takes a 10- or 60-second period and counts every call, so it can express
neither a day nor "this Range request is part of a download already counted".

One download = the first GET of a file (key + ETag) by an account. That opens
a one-hour session in which every further request for the same file (the
rest of a ranged download, a resume, a retry) is free. HEAD, 304 and 416 are
never counted. If the limiter itself is unreachable the download is served
and the error logged: the limit is a brake on a shared account, not the gate.

### Answers

| Status | When | Body |
| --- | --- | --- |
| 401 | early build or other gated object with no key, a bad or expired link, or a rejected token | `{"error":{"code":"sign_in_required"\|"link_expired"\|"link_invalid","message":"… commandslate.ai/download …","signInUrl":"https://commandslate.ai/download"}}`, or a short HTML page with the link when the caller prefers `text/html` (a browser). Never for a stable installer |
| 403 | valid key, not staff, early build | same shape, code `staff_only`, saying early builds are for staff |
| 429 | over the day's limit | code `rate_limited`, `Retry-After` = seconds to 00:00 UTC |
| 503 | auth service unreachable, early pointers unreadable (for any `versions/` object, to anyone but staff), `AUTH_BASE_URL` / `DOWNLOAD_LINK_SECRET` missing | code `auth_unavailable` / `unavailable` / `not_configured`, `Retry-After: 30`. Enforce never fails open |

Never a bare 403. All are `Cache-Control: private, no-store`.

### Configuration

Bindings (`gatekeeper/wrangler.jsonc`):

| Binding | What |
| --- | --- |
| `UPDATES` | R2 bucket `commandslate-updates`, read only |
| `DOWNLOAD_LIMITER` | Durable Object class `DownloadLimiter` (SQLite-backed, migration `v1`) |
| `GATE_EVENTS` | Analytics Engine dataset `gatekeeper_events` (optional: without it, decisions go only to the structured logs) |

Vars and secrets:

| Name | Kind | Default | What |
| --- | --- | --- | --- |
| `DOWNLOAD_LINK_SECRET` | **secret** | none | HMAC key for signed links. `openssl rand -base64 48`, then `cd gatekeeper && npx wrangler secret put DOWNLOAD_LINK_SECRET`, and the same value into whatever signs staff links (the website no longer does). Rotating it voids every live link (they last 5 minutes) |
| `AUTH_BASE_URL` | var | none | `https://auth.commandslate.ai`; bearer tokens are checked at `{AUTH_BASE_URL}/me` |
| `GATE_MODE` | var | enforce | `observe` or `enforce`. Anything but exactly `observe`, unset included, enforces |
| `PROJECTS` | var | `command-slate,command-voice` | project prefixes |
| `DOWNLOADS_PER_DAY` | var | 20 | per account per UTC day |
| `SIGN_IN_URL` | var | `https://commandslate.ai/download` | where denials point |

### Observe and enforce

`GATE_MODE=observe` serves everything as the public bucket did, but
still checks every gated request's key (and the limit) and records the
verdict. `enforce` applies it. Stable installers are served in both modes.
Each installer or gated request writes one Analytics Engine point and one
structured log line (`"event":"gate"`); a stable installer's is account
`anon`, key `none`, verdict `ok`, channel `stable`, so download counts keep
working. No token, email,
signature or raw account id is recorded; the account is the first 16 hex
characters of a SHA-256 of its id.

| Column | Meaning |
| --- | --- |
| `index1` | account hash, or `anon` |
| `blob1` | project |
| `blob2` | mode |
| `blob3` | key presented: `link`, `bearer`, `none` |
| `blob4` | verdict: `ok`, `missing`, `link_invalid`, `link_expired`, `link_too_far_ahead`, `link_malformed`, `link_not_configured`, `bearer_invalid`, `auth_unavailable`, `auth_not_configured`, `not_staff`, `early_unknown`, `rate_limited` |
| `blob5` | `stable` or `early` |
| `blob6` | platform (`windows`, `macos`, `linux`, `other`) |
| `blob7` | `start` (GET from byte 0), `continuation` (a later range), `head` |
| `blob8` | object key |
| `double2`, `double3` | status served, body bytes |

#### Watching downloads

Downloads per project, last 7 days, and how many came with a valid key (a
download is counted at its `start`; `rate_limited` still had a valid key).
Since stable installers went public every stable download is `ok` with key
`none`, so `authorised` is now just the downloads served:

```sql
SELECT
  blob1 AS project,
  SUM(_sample_interval) AS downloads,
  SUM(IF(blob4 IN ('ok', 'rate_limited'), _sample_interval, 0)) AS authorised,
  SUM(IF(blob4 IN ('ok', 'rate_limited'), _sample_interval, 0)) / SUM(_sample_interval) AS authorised_share
FROM gatekeeper_events
WHERE timestamp > NOW() - INTERVAL '7' DAY AND blob7 = 'start'
GROUP BY project
```

And the breakdown behind it (which key, which verdict, which platform):

```sql
SELECT blob1 AS project, blob6 AS platform, blob3 AS key, blob4 AS verdict, SUM(_sample_interval) AS downloads
FROM gatekeeper_events
WHERE timestamp > NOW() - INTERVAL '7' DAY AND blob7 = 'start'
GROUP BY project, platform, key, verdict
ORDER BY downloads DESC
```

Run them with a token that has **Account Analytics: Read**:

```sh
curl -s "https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID/analytics_engine/sql" \
  -H "Authorization: Bearer $CF_ANALYTICS_TOKEN" --data-binary @query.sql
```

or follow the `"event":"gate"` lines with `npx wrangler tail` in `gatekeeper/`.

### Rollout (the developer, by hand, in this order)

Nothing here is done by CI or by merging. Steps 1 to 5 are how the gate went
in; step 6 is COM-205, which opened stable installers.

1. **Deploy in observe mode on a test route.** Set the secret once
   (`cd gatekeeper && npx wrangler secret put DOWNLOAD_LINK_SECRET`). Add a test
   custom domain to `gatekeeper/wrangler.jsonc`
   (`"routes": [{ "pattern": "updates-gk.commandslate.ai", "custom_domain": true }]`),
   keep `GATE_MODE` `observe`, and run the **deploy-gatekeeper** job (or
   `npx wrangler deploy` in `gatekeeper/`). Check a pointer, a ranged download
   with a login, one without, and a signed link against the test host.
2. **Ship the app release that sends its login.** The Windows updater adds
   `Authorization: Bearer <token>` to the installer GET; on macOS, Sparkle's
   download request carries it too (Sparkle's HTTP-headers hook). Pointer and
   appcast requests need no header. The website starts minting 5-minute links
   for its download buttons.
3. **Watch the authorised share** (the queries above) with traffic sent to the
   test host. On the test route it only reflects what is pointed there; the
   real figure arrives in step 4.
4. **Make the bucket private and move `updates.commandslate.ai` to
   Gatekeeper**, still in observe mode. Back to back, because the app's
   update check fails (harmlessly, it retries) in between:
   `npx wrangler r2 bucket dev-url disable commandslate-updates`, then
   `npx wrangler r2 bucket domain remove commandslate-updates --domain updates.commandslate.ai`,
   then change the route in `gatekeeper/wrangler.jsonc` to
   `{ "pattern": "updates.commandslate.ai", "custom_domain": true }` and
   deploy. Check that `…/command-slate/latest-windows.json` and the appcast
   still answer, then watch the share on real traffic until it is high enough
   that the remainder is old app versions you are willing to send to the website.
5. **Switch to enforce.** Set `"GATE_MODE": "enforce"` in
   `gatekeeper/wrangler.jsonc` and deploy. To back out, set it to `observe`
   and deploy again; nothing else changes.
6. **Open stable installers (COM-205), before the website change.** Deploy
   Gatekeeper (the **deploy-gatekeeper** job, or `npx wrangler deploy` in
   `gatekeeper/`), then check: `curl -I` on the installer URL in
   `…/command-slate/latest-mac.json` answers 200 with no key; the installer
   in `latest-*-early.json` answers 401 with no key and 200 with a staff
   login. Only then deploy the website that links installers straight to
   their public URL.

### Developing

```sh
cd gatekeeper
npm install
npm run typecheck
npm test          # vitest: fake R2, fake auth service, fake limiter, fixed clock
npm run dev       # wrangler dev, locally, against a local R2 bucket
```

`test/helpers.ts` holds the harness. The tests cover public pointers, public
stable installers (no key, no limit, recorded as key `none`), signed
links (valid, expired, tampered, too far ahead, the vectors above), bearer
tokens (valid, invalid, auth down, caching), staff-only early builds, both
projects, the daily limit and ranges counting once, observe and enforce,
Range/206/416/ETag/304, and the headers on gated responses.
