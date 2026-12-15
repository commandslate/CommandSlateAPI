import type { Env } from "../env";

/**
 * THE ISSUE-TRACKER PROVIDERS, in one place, with no I/O.
 *
 * Each entry says how the desktop app signs a user in to that tracker and how
 * this API swaps the code for tokens. A provider is switched on by its secrets
 * alone: when the env vars it names are set it is listed by GET
 * /v1/integrations and its token routes work; when they are not, it is left
 * out and its routes answer 503. Adding another tracker is a new entry here
 * plus `wrangler secret put`, and a reader for it in the app.
 *
 * The app runs PKCE in the browser on its fixed loopback listener (the same
 * one as lib/auth/oauth_client.dart in command-slate) and the provider sends
 * the code back to `loopbackRedirectUri(id)`. That exact address is what the
 * developer registers as the callback in each provider's OAuth app.
 */

export type ProviderId = "linear" | "jira" | "github" | "gitlab";

/** Env vars a provider's client id and secret are read from. */
type SecretName =
  | "LINEAR_CLIENT_ID"
  | "LINEAR_CLIENT_SECRET"
  | "JIRA_CLIENT_ID"
  | "JIRA_CLIENT_SECRET"
  | "GITHUB_CLIENT_ID"
  | "GITHUB_CLIENT_SECRET"
  | "GITLAB_CLIENT_ID"
  | "GITLAB_CLIENT_SECRET";

export interface ProviderDefinition {
  id: ProviderId;
  name: string;
  authorizeUrl: string;
  tokenUrl: string;
  revokeUrl: string | null;
  /** Requested on every sign-in, in this order. */
  defaultScopes: readonly string[];
  /** How the provider wants scopes joined in the `scope` parameter. */
  scopeSeparator: string;
  /** The provider accepts PKCE (S256). */
  pkce: boolean;
  /** The token and refresh calls need the client secret even with PKCE. */
  secretRequired: boolean;
  clientIdVar: SecretName;
  clientSecretVar: SecretName;
  /** Extra query parameters the app adds to the authorize URL. */
  authorizeParams: Readonly<Record<string, string>>;
  /** How the token, refresh and revoke calls send their parameters. */
  requestBody: "form" | "json";
  /**
   * The refresh call also sends `redirect_uri`, the loopback callback the
   * sign-in used (GitLab documents it on the refresh grant). Off for every
   * other provider, whose refresh requests carry no such field.
   */
  refreshNeedsRedirectUri?: boolean;
  /**
   * The provider's own OAuth error codes for the standard ones, so its
   * refusals map like everyone else's (GitHub: `bad_refresh_token` is
   * `invalid_grant`).
   */
  errorAliases?: Readonly<Record<string, string>>;
  /**
   * Where the user installs the app on their repositories, when the
   * provider only sees what the app is installed on (GitHub). The app links
   * to it when the sign-in can see nothing yet.
   */
  installUrl?: string;
}

/**
 * Linear: https://linear.app/developers/oauth-2-0-authentication
 *
 * - `read` is Linear's default; `issues:create` is what lets the app move an
 *   issue's status (In progress, Done), and `comments:create` lets it comment
 *   when the user says so.
 * - PKCE S256, and with PKCE the client secret is optional on both the
 *   exchange and the refresh, so Linear works with only LINEAR_CLIENT_ID set.
 * - `actor=user` acts as the person, not the app. `prompt=consent` shows the
 *   consent screen every time, which is how a user connects a second
 *   workspace instead of silently reusing the first.
 * - Access tokens last 24 hours. Each refresh returns a NEW refresh token and
 *   retires the old one; a refresh whose response was lost can be replayed
 *   with the old token for 30 minutes.
 */
const LINEAR: ProviderDefinition = {
  id: "linear",
  name: "Linear",
  authorizeUrl: "https://linear.app/oauth/authorize",
  tokenUrl: "https://api.linear.app/oauth/token",
  revokeUrl: "https://api.linear.app/oauth/revoke",
  defaultScopes: ["read", "issues:create", "comments:create"],
  scopeSeparator: ",",
  pkce: true,
  secretRequired: false,
  clientIdVar: "LINEAR_CLIENT_ID",
  clientSecretVar: "LINEAR_CLIENT_SECRET",
  authorizeParams: { actor: "user", prompt: "consent" },
  requestBody: "form",
};

/**
 * Jira Cloud, through Atlassian's OAuth 2.0 (3LO):
 * https://developer.atlassian.com/cloud/jira/platform/oauth-2-3lo-apps/
 *
 * - One sign-in opens every Jira site the user grants; the app lists them
 *   with `GET https://api.atlassian.com/oauth/token/accessible-resources`.
 * - `read:jira-work` reads issues, `write:jira-work` moves them through
 *   workflow transitions, `read:jira-user` names people, `read:me` tells the
 *   app who signed in (the connection's id), and `offline_access` is what
 *   makes Atlassian return a refresh token at all.
 * - No PKCE and no public clients: the secret is required on the exchange
 *   and every refresh, and the calls take a JSON body.
 * - `audience=api.atlassian.com` is required on the authorize page, and
 *   `prompt=consent` shows the site picker every time.
 * - Access tokens last an hour. Refresh tokens ROTATE like Linear's: each
 *   refresh returns a new one and retires the old, which stays reusable for
 *   10 minutes; one unused for 90 days expires. A spent or expired one is
 *   answered 403 `invalid_grant`, mapped to `reconnect` like any other.
 * - There is no revocation endpoint: the user removes the app from their
 *   Atlassian account's connected apps.
 */
const JIRA: ProviderDefinition = {
  id: "jira",
  name: "Jira",
  authorizeUrl: "https://auth.atlassian.com/authorize",
  tokenUrl: "https://auth.atlassian.com/oauth/token",
  revokeUrl: null,
  defaultScopes: ["read:jira-work", "write:jira-work", "read:jira-user", "read:me", "offline_access"],
  scopeSeparator: " ",
  pkce: false,
  secretRequired: true,
  clientIdVar: "JIRA_CLIENT_ID",
  clientSecretVar: "JIRA_CLIENT_SECRET",
  authorizeParams: { audience: "api.atlassian.com", prompt: "consent" },
  requestBody: "json",
};

/**
 * GitHub Issues, through a GitHub App's user access tokens:
 * https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app
 * https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/refreshing-user-access-tokens
 *
 * - A GitHub App, not an OAuth app: its permissions are fixed on the app
 *   (Issues read and write, Metadata read), so there are no scopes to ask
 *   for, and it sees only the repositories the user installed it on.
 * - PKCE S256 is supported, but the client secret is still required on the
 *   exchange and on every refresh.
 * - With "Expire user authorization tokens" on (it is, on the registered
 *   app), access tokens last 8 hours and refresh tokens 6 months, and they
 *   ROTATE: a refresh retires the old pair.
 * - GitHub answers a refused exchange or refresh with HTTP 200 and an
 *   `error` field, and its own codes; `bad_verification_code` and
 *   `bad_refresh_token` mean the sign-in is gone, like `invalid_grant`.
 * - `prompt=select_account` lets a user signed in to several GitHub
 *   accounts pick one.
 * - No RFC 7009 revocation (GitHub's is a DELETE with the app's basic
 *   auth): the user revokes the app from their GitHub settings.
 * - The app is `commandslate-issues`, owned by @krnblds; registering it again
 *   under another name changes `installUrl`.
 */
const GITHUB: ProviderDefinition = {
  id: "github",
  name: "GitHub",
  authorizeUrl: "https://github.com/login/oauth/authorize",
  tokenUrl: "https://github.com/login/oauth/access_token",
  revokeUrl: null,
  defaultScopes: [],
  scopeSeparator: " ",
  pkce: true,
  secretRequired: true,
  clientIdVar: "GITHUB_CLIENT_ID",
  clientSecretVar: "GITHUB_CLIENT_SECRET",
  authorizeParams: { prompt: "select_account" },
  requestBody: "form",
  errorAliases: {
    bad_verification_code: "invalid_grant",
    bad_refresh_token: "invalid_grant",
    incorrect_client_credentials: "invalid_client",
  },
  installUrl: "https://github.com/apps/commandslate-issues/installations/new",
};

/**
 * GitLab Issues on gitlab.com, through a GitLab OAuth application:
 * https://docs.gitlab.com/api/oauth2/
 * https://docs.gitlab.com/integration/oauth_provider/
 *
 * - `api` is the only scope that can write issues: GitLab has no
 *   issues-only scope, and `read_api` cannot create, comment on or close
 *   one. It grants the whole API as the user, so the app is careful with it.
 * - PKCE S256. The application is registered as CONFIDENTIAL, so the client
 *   secret is required on the exchange, every refresh and revoke as well.
 * - Access tokens last 2 hours. Refresh tokens ROTATE: a refresh retires the
 *   old access and refresh tokens and answers with a new pair, so it is one
 *   call, never retried. GitLab's refresh grant takes the original
 *   `redirect_uri`, which must match the sign-in's.
 * - RFC 7009 revocation at /oauth/revoke, with the client credentials.
 * - gitlab.com only. Self-hosted GitLab cannot use this application; the app
 *   signs in to it with a personal access token and never reaches this API.
 */
const GITLAB: ProviderDefinition = {
  id: "gitlab",
  name: "GitLab",
  authorizeUrl: "https://gitlab.com/oauth/authorize",
  tokenUrl: "https://gitlab.com/oauth/token",
  revokeUrl: "https://gitlab.com/oauth/revoke",
  defaultScopes: ["api"],
  scopeSeparator: " ",
  pkce: true,
  secretRequired: true,
  clientIdVar: "GITLAB_CLIENT_ID",
  clientSecretVar: "GITLAB_CLIENT_SECRET",
  authorizeParams: {},
  requestBody: "form",
  refreshNeedsRedirectUri: true,
};

export const PROVIDERS: Readonly<Record<ProviderId, ProviderDefinition>> = { linear: LINEAR, jira: JIRA, github: GITHUB, gitlab: GITLAB };

export function isProviderId(value: string): value is ProviderId {
  return Object.hasOwn(PROVIDERS, value);
}

/** The app's loopback listener. Fixed: the port is the one the app binds. */
export const LOOPBACK_ORIGIN = "http://127.0.0.1:8976";

export function redirectPath(id: ProviderId): string {
  return `/integrations/${id}/callback`;
}

/** The ONE redirect URI a provider's code may have been issued for. */
export function loopbackRedirectUri(id: ProviderId): string {
  return `${LOOPBACK_ORIGIN}${redirectPath(id)}`;
}

/** A provider with its credentials read from the environment. */
export interface ConfiguredProvider {
  definition: ProviderDefinition;
  clientId: string;
  /** Null when not set; only allowed when the provider does not require one. */
  clientSecret: string | null;
}

function secret(env: Env, name: SecretName): string | null {
  const value = env[name]?.trim();
  return value ? value : null;
}

/**
 * The provider with its client id and secret, or null when it is not set up
 * on this deployment (no client id, or no secret where one is required).
 */
export function configuredProvider(env: Env, id: ProviderId): ConfiguredProvider | null {
  const definition = PROVIDERS[id];
  const clientId = secret(env, definition.clientIdVar);
  const clientSecret = secret(env, definition.clientSecretVar);
  if (!clientId) return null;
  if (definition.secretRequired && !clientSecret) return null;
  return { definition, clientId, clientSecret };
}

/** Every provider that is set up, in registry order. */
export function enabledProviders(env: Env): ConfiguredProvider[] {
  return (Object.keys(PROVIDERS) as ProviderId[])
    .map((id) => configuredProvider(env, id))
    .filter((p): p is ConfiguredProvider => p !== null);
}

/** What the app needs to start sign-in. Nothing here is secret. */
export function toProviderJson(p: ConfiguredProvider) {
  const d = p.definition;
  return {
    id: d.id,
    name: d.name,
    authorizeUrl: d.authorizeUrl,
    clientId: p.clientId,
    scopes: [...d.defaultScopes],
    scope: d.defaultScopes.join(d.scopeSeparator),
    pkce: d.pkce ? "S256" : null,
    authorizeParams: { ...d.authorizeParams },
    redirectPath: redirectPath(d.id),
    redirectUri: loopbackRedirectUri(d.id),
    revocable: d.revokeUrl !== null,
    ...(d.installUrl ? { installUrl: d.installUrl } : {}),
  };
}
