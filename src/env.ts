/** Bindings and vars this Worker is deployed with. Mirrors wrangler.toml. */
export interface Env {
  /** D1 binding declared in wrangler.toml as `DB`. */
  DB: D1Database;
  /** Comma-separated CORS allowlist. See wrangler.toml [vars]. */
  TRUSTED_ORIGINS?: string;
  /**
   * SECRET — who may edit the model catalog (/admin/models, src/models).
   * A comma-separated list of identity-service account ids and/or email
   * addresses; a caller must present a valid USER bearer token AND match an
   * entry (ids exactly, emails case-insensitively). Set with
   * `wrangler secret put ADMIN_ALLOWLIST --env production` and in `.dev.vars`
   * locally. Unset or empty means every /admin route answers 503 — fail
   * closed. Every edit is written to the audit log under a PERSON's verified
   * id.
   */
  ADMIN_ALLOWLIST?: string;
  /**
   * Base URL of the identity service (command-slate-auth), e.g.
   * "https://auth.commandslate.ai". NOT a secret — it is in wrangler.toml
   * [vars] so dev can point it at a local checkout via `.dev.vars`. When it is
   * unset every user-authenticated route fails CLOSED with 503. See
   * src/lib/identity.ts.
   */
  AUTH_BASE_URL?: string;
  /**
   * SECRET - the Linear OAuth application's client id and secret, for the
   * Issues view's sign-in (src/integrations). Set with
   * `wrangler secret put LINEAR_CLIENT_ID --env production` (and
   * LINEAR_CLIENT_SECRET). The client id alone switches Linear on: with PKCE
   * Linear does not need the secret, and it is sent when set. Unset means
   * Linear is left out of GET /v1/integrations and its routes answer 503.
   * Never log either, nor any token that passes through.
   */
  LINEAR_CLIENT_ID?: string;
  LINEAR_CLIENT_SECRET?: string;
  /**
   * SECRET - the Atlassian OAuth 2.0 (3LO) app's client id and secret, for
   * signing in to Jira Cloud from the Issues view. Atlassian has no PKCE, so
   * Jira is switched on only when BOTH are set; either unset leaves it out of
   * GET /v1/integrations and its routes answer 503. Never log either.
   */
  JIRA_CLIENT_ID?: string;
  JIRA_CLIENT_SECRET?: string;
  /**
   * SECRET - the GitHub App's client id and client secret (the
   * `commandslate-issues` app), for signing in to GitHub Issues from the
   * Issues view. GitHub needs the secret on the exchange and every refresh
   * even with PKCE, so GitHub is switched on only when BOTH are set; either
   * unset leaves it out of GET /v1/integrations and its routes answer 503.
   * Never log either.
   */
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  /**
   * SECRET - the gitlab.com OAuth application's application id and secret,
   * for signing in to GitLab Issues from the Issues view. The app is
   * registered as confidential, so GitLab wants the secret on the exchange,
   * every refresh and revoke even with PKCE: GitLab is switched on only when
   * BOTH are set; either unset leaves it out of GET /v1/integrations and its
   * routes answer 503. gitlab.com only - self-hosted GitLab never reaches
   * this API. Never log either.
   */
  GITLAB_CLIENT_ID?: string;
  GITLAB_CLIENT_SECRET?: string;
  /**
   * Workers Rate Limiting binding for the integrations token, refresh and
   * revoke routes, keyed by route + the client IP (the routes need no
   * sign-in). The IP is never stored. Absent means no limiting.
   */
  INTEGRATIONS_RATE_LIMIT?: RateLimit;
}
