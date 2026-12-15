import { afterEach, describe, expect, it, vi } from "vitest";
import { configuredProvider, enabledProviders } from "../src/integrations/providers";
import type { Env } from "../src/env";
import { AUTH_BASE_URL, NOW, USERS, fakeAuthFetch, harness } from "./helpers/app";

const ALICE = USERS["tok-alice"].id;
const REDIRECT = "http://127.0.0.1:8976/integrations/linear/callback";
const VERIFIER = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";

const ACCESS = "lin_oauth_ACCESS_secret_value_1";
const REFRESH = "lin_refresh_REFRESH_secret_value_1";
const ROTATED_ACCESS = "lin_oauth_ACCESS_secret_value_2";
const ROTATED_REFRESH = "lin_refresh_REFRESH_secret_value_2";
const CLIENT_SECRET = "linear-client-SECRET-xyz";

interface ProviderCall {
  url: string;
  form: URLSearchParams;
  contentType: string | null;
  /** The body as fields, whether it was form-encoded or JSON. */
  fields: Record<string, unknown>;
}

/**
 * The identity service plus a fake Linear. `linear` answers every call to
 * api.linear.app; the default is a successful token response.
 */
function setup(
  options: {
    linear?: (call: ProviderCall) => Response | Promise<Response>;
    env?: Partial<Env>;
  } = {},
) {
  const auth = fakeAuthFetch();
  const calls: ProviderCall[] = [];
  const linear =
    options.linear ??
    (() => Response.json({ access_token: ACCESS, refresh_token: REFRESH, token_type: "Bearer", expires_in: 86399, scope: "read,issues:create" }));
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith(AUTH_BASE_URL)) return auth.fetch(input, init);
    const body = String(init?.body ?? "");
    const contentType = new Headers(init?.headers).get("content-type");
    const form = new URLSearchParams(contentType === "application/json" ? "" : body);
    const fields = contentType === "application/json" ? (JSON.parse(body) as Record<string, unknown>) : Object.fromEntries(form);
    const call = { url, form, contentType, fields };
    calls.push(call);
    return linear(call);
  };
  const h = harness({ fetch: fetchImpl });
  Object.assign(h.env, { LINEAR_CLIENT_ID: "linear-client-id", ...options.env });
  return { ...h, calls };
}

/** The app's exchange call. Signed out unless `user` is given; `ip` is what Cloudflare would stamp. */
const exchange = (h: ReturnType<typeof setup>, body: Record<string, unknown> = {}, options: { user?: string; ip?: string } = {}) =>
  h.call("POST", "/v1/integrations/linear/token", {
    user: options.user,
    headers: options.ip ? { "cf-connecting-ip": options.ip } : {},
    body: { code: "auth-code-123", codeVerifier: VERIFIER, redirectUri: REDIRECT, ...body },
  });

const oauthError = (status: number, error: string) => Response.json({ error, error_description: `about ${ACCESS}` }, { status });

describe("provider registry", () => {
  const env = (extra: Partial<Env>) => ({ DB: undefined as unknown as D1Database, ...extra }) as Env;

  it("Linear is enabled by its client id alone, since PKCE makes the secret optional", () => {
    expect(enabledProviders(env({}))).toEqual([]);
    expect(enabledProviders(env({ LINEAR_CLIENT_ID: "  " }))).toEqual([]);
    expect(enabledProviders(env({ LINEAR_CLIENT_SECRET: CLIENT_SECRET }))).toEqual([]);
    const p = configuredProvider(env({ LINEAR_CLIENT_ID: "cid" }), "linear");
    expect(p).toMatchObject({ clientId: "cid", clientSecret: null });
    expect(configuredProvider(env({ LINEAR_CLIENT_ID: "cid", LINEAR_CLIENT_SECRET: CLIENT_SECRET }), "linear")?.clientSecret).toBe(CLIENT_SECRET);
  });
});

describe("GET /v1/integrations", () => {
  it("needs no sign-in, and never asks the identity service", async () => {
    const h = setup();
    expect((await h.call("GET", "/v1/integrations")).status).toBe(200);
    expect(h.authCalls).toHaveLength(0);
  });

  it("lists Linear with what the app needs to start sign-in, and never the secret", async () => {
    const h = setup({ env: { LINEAR_CLIENT_SECRET: CLIENT_SECRET } });
    const res = await h.call("GET", "/v1/integrations", {});
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.json).toEqual({
      providers: [
        {
          id: "linear",
          name: "Linear",
          authorizeUrl: "https://linear.app/oauth/authorize",
          clientId: "linear-client-id",
          scopes: ["read", "issues:create", "comments:create"],
          scope: "read,issues:create,comments:create",
          pkce: "S256",
          authorizeParams: { actor: "user", prompt: "consent" },
          redirectPath: "/integrations/linear/callback",
          redirectUri: REDIRECT,
          revocable: true,
        },
      ],
    });
    expect(JSON.stringify(res.json)).not.toContain(CLIENT_SECRET);
  });

  it("leaves out a provider that is not set up", async () => {
    const h = setup({ env: { LINEAR_CLIENT_ID: undefined } });
    expect((await h.call("GET", "/v1/integrations", {})).json).toEqual({ providers: [] });
  });
});

describe("POST /v1/integrations/:provider/token", () => {
  it("exchanges the code with PKCE and no secret when none is set", async () => {
    const h = setup();
    const res = await exchange(h);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.json).toEqual({
      accessToken: ACCESS,
      refreshToken: REFRESH,
      expiresAt: new Date(NOW.getTime() + 86399_000).toISOString(),
      scope: "read,issues:create",
    });
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]!.url).toBe("https://api.linear.app/oauth/token");
    expect(Object.fromEntries(h.calls[0]!.form)).toEqual({
      grant_type: "authorization_code",
      code: "auth-code-123",
      redirect_uri: REDIRECT,
      code_verifier: VERIFIER,
      client_id: "linear-client-id",
    });
  });

  it("adds the client secret when one is configured", async () => {
    const h = setup({ env: { LINEAR_CLIENT_SECRET: CLIENT_SECRET } });
    expect((await exchange(h)).status).toBe(200);
    expect(h.calls[0]!.form.get("client_secret")).toBe(CLIENT_SECRET);
  });

  it("reads a scope array and a missing expiry", async () => {
    const h = setup({ linear: () => Response.json({ access_token: ACCESS, scope: ["read", "comments:create"] }) });
    expect((await exchange(h)).json).toEqual({ accessToken: ACCESS, refreshToken: null, expiresAt: null, scope: "read,comments:create" });
  });

  it("refuses any redirectUri but the app's loopback callback for that provider", async () => {
    const h = setup();
    for (const redirectUri of [
      "http://127.0.0.1:8976/integrations/jira/callback",
      "http://localhost:8976/integrations/linear/callback",
      "http://127.0.0.1:8977/integrations/linear/callback",
      "https://127.0.0.1:8976/integrations/linear/callback",
      "https://evil.example/integrations/linear/callback",
      `${REDIRECT}?x=1`,
    ]) {
      const res = await exchange(h, { redirectUri });
      expect(res.status, redirectUri).toBe(400);
      expect(res.json.error.code).toBe("invalid_redirect_uri");
    }
    expect(h.calls).toHaveLength(0);
  });

  it("validates the body", async () => {
    const h = setup();
    expect((await exchange(h, { codeVerifier: "short" })).json.error.code).toBe("validation_failed");
    expect((await exchange(h, { extra: 1 })).json.error.code).toBe("validation_failed");
    expect(h.calls).toHaveLength(0);
  });

  it("works signed out: no session, and the identity service is never asked", async () => {
    const h = setup();
    expect((await exchange(h)).status).toBe(200);
    expect(h.calls).toHaveLength(1);
    expect(h.authCalls).toHaveLength(0);
  });

  it("works signed in, and for staff", async () => {
    expect((await exchange(setup(), {}, { user: "tok-alice" })).status).toBe(200);
    expect((await exchange(setup(), {}, { user: "tok-bob" })).status).toBe(200);
  });

  it("ignores a bearer the identity service would reject, so a stale sign-in never blocks the tracker", async () => {
    const h = setup();
    expect((await exchange(h, {}, { user: "tok-expired-or-unknown" })).status).toBe(200);
    expect(h.authCalls).toHaveLength(0);
  });

  it("404 for an unknown provider, 503 for one that is not set up", async () => {
    expect((await setup().call("POST", "/v1/integrations/bitbucket/token", { body: {} })).json.error.code).toBe("unknown_provider");
    const res = await exchange(setup({ env: { LINEAR_CLIENT_ID: undefined } }));
    expect(res.status).toBe(503);
    expect(res.json.error.code).toBe("provider_not_configured");
  });

  it("maps invalid_grant to a quiet reconnect", async () => {
    const res = await exchange(setup({ linear: () => oauthError(400, "invalid_grant") }));
    expect(res.status).toBe(400);
    expect(res.json.error).toMatchObject({ code: "reconnect", details: { provider: "linear" } });
  });

  it("maps the other provider failures", async () => {
    const cases: [() => Response | Promise<Response>, number, string][] = [
      [() => oauthError(401, "invalid_client"), 503, "provider_misconfigured"],
      [() => oauthError(400, "invalid_request"), 400, "provider_rejected"],
      [() => new Response("slow down", { status: 429 }), 429, "provider_rate_limited"],
      [() => new Response("<html>", { status: 503 }), 502, "provider_unavailable"],
      [() => new Response("<html>", { status: 200 }), 502, "provider_unavailable"],
      [() => Promise.reject(new TypeError(`fetch failed ${ACCESS}`)), 502, "provider_unavailable"],
    ];
    for (const [linear, status, code] of cases) {
      const res = await exchange(setup({ linear }));
      expect(res.status, code).toBe(status);
      expect(res.json.error.code).toBe(code);
      expect(JSON.stringify(res.json)).not.toContain(ACCESS);
    }
    const rejected = await exchange(setup({ linear: () => oauthError(400, "invalid_request") }));
    expect(rejected.json.error.details).toEqual({ provider: "linear", providerError: "invalid_request" });
  });
});

describe("POST /v1/integrations/:provider/refresh", () => {
  const refresh = (h: ReturnType<typeof setup>, refreshToken = REFRESH) =>
    h.call("POST", "/v1/integrations/linear/refresh", { body: { refreshToken } });

  it("returns Linear's rotated refresh token, in one call", async () => {
    const h = setup({
      linear: () => Response.json({ access_token: ROTATED_ACCESS, refresh_token: ROTATED_REFRESH, expires_in: 86399, scope: "read" }),
    });
    const res = await refresh(h);
    expect(res.status).toBe(200);
    expect(res.json).toEqual({
      accessToken: ROTATED_ACCESS,
      refreshToken: ROTATED_REFRESH,
      expiresAt: new Date(NOW.getTime() + 86399_000).toISOString(),
      scope: "read",
    });
    expect(h.calls).toHaveLength(1);
    expect(Object.fromEntries(h.calls[0]!.form)).toEqual({ grant_type: "refresh_token", refresh_token: REFRESH, client_id: "linear-client-id" });
  });

  it("does not retry a refresh that failed upstream, and says the old token can be replayed", async () => {
    const h = setup({ linear: () => new Response("", { status: 502 }) });
    const res = await refresh(h);
    expect(res.status).toBe(502);
    expect(res.json.error).toMatchObject({ code: "provider_unavailable", details: { retryable: true } });
    expect(h.calls).toHaveLength(1);
  });

  it("passes a replayed refresh through as it is", async () => {
    const h = setup({ linear: () => Response.json({ access_token: ROTATED_ACCESS, refresh_token: ROTATED_REFRESH, expires_in: 86399 }) });
    const first = await refresh(h);
    const replay = await refresh(h);
    expect(replay.json).toEqual(first.json);
    expect(h.calls.map((c) => c.form.get("refresh_token"))).toEqual([REFRESH, REFRESH]);
  });

  it("maps invalid_grant to reconnect", async () => {
    const res = await refresh(setup({ linear: () => oauthError(400, "invalid_grant") }));
    expect(res.json.error.code).toBe("reconnect");
  });

  it("works signed out", async () => {
    const h = setup();
    expect((await refresh(h)).status).toBe(200);
    expect(h.authCalls).toHaveLength(0);
  });
});

describe("POST /v1/integrations/:provider/revoke", () => {
  const revoke = (h: ReturnType<typeof setup>, body: Record<string, unknown> = { token: ACCESS }) =>
    h.call("POST", "/v1/integrations/linear/revoke", { body });

  it("revokes at Linear", async () => {
    const h = setup({ env: { LINEAR_CLIENT_SECRET: CLIENT_SECRET }, linear: () => new Response(null, { status: 200 }) });
    const res = await revoke(h, { token: ACCESS, tokenTypeHint: "access_token" });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ revoked: true });
    expect(h.calls[0]!.url).toBe("https://api.linear.app/oauth/revoke");
    expect(Object.fromEntries(h.calls[0]!.form)).toEqual({
      token: ACCESS,
      token_type_hint: "access_token",
      client_id: "linear-client-id",
      client_secret: CLIENT_SECRET,
    });
  });

  it("treats a token Linear no longer knows as revoked", async () => {
    expect((await revoke(setup({ linear: () => oauthError(400, "invalid_grant") }))).json).toEqual({ revoked: true });
  });

  it("reports a failure it cannot shrug off", async () => {
    const res = await revoke(setup({ linear: () => new Response("", { status: 500 }) }));
    expect(res.status).toBe(502);
  });

  it("works signed out", async () => {
    const h = setup({ env: { LINEAR_CLIENT_SECRET: CLIENT_SECRET }, linear: () => new Response(null, { status: 200 }) });
    expect((await revoke(h)).status).toBe(200);
    expect(h.authCalls).toHaveLength(0);
  });
});

describe("Jira", () => {
  const JIRA_REDIRECT = "http://127.0.0.1:8976/integrations/jira/callback";
  const JIRA_SECRET = "jira-client-SECRET-abc";
  const jiraEnv = { JIRA_CLIENT_ID: "jira-client-id", JIRA_CLIENT_SECRET: JIRA_SECRET };
  const env = (extra: Partial<Env>) => ({ DB: undefined as unknown as D1Database, ...extra }) as Env;

  it("is enabled only with both the client id and the secret", () => {
    expect(configuredProvider(env({ JIRA_CLIENT_ID: "cid" }), "jira")).toBeNull();
    expect(configuredProvider(env({ JIRA_CLIENT_SECRET: JIRA_SECRET }), "jira")).toBeNull();
    expect(configuredProvider(env(jiraEnv), "jira")).toMatchObject({ clientId: "jira-client-id", clientSecret: JIRA_SECRET });
  });

  it("is listed after Linear with Atlassian's audience, offline_access and no PKCE", async () => {
    const h = setup({ env: jiraEnv });
    const res = await h.call("GET", "/v1/integrations", {});
    expect(res.json.providers.map((p: { id: string }) => p.id)).toEqual(["linear", "jira"]);
    expect(res.json.providers[1]).toEqual({
      id: "jira",
      name: "Jira",
      authorizeUrl: "https://auth.atlassian.com/authorize",
      clientId: "jira-client-id",
      scopes: ["read:jira-work", "write:jira-work", "read:jira-user", "read:me", "offline_access"],
      scope: "read:jira-work write:jira-work read:jira-user read:me offline_access",
      pkce: null,
      authorizeParams: { audience: "api.atlassian.com", prompt: "consent" },
      redirectPath: "/integrations/jira/callback",
      redirectUri: JIRA_REDIRECT,
      revocable: false,
    });
    expect(JSON.stringify(res.json)).not.toContain(JIRA_SECRET);
  });

  it("exchanges the code with a JSON body carrying the secret and no verifier", async () => {
    const h = setup({
      env: jiraEnv,
      linear: () => Response.json({ access_token: ACCESS, refresh_token: REFRESH, expires_in: 3600, scope: "read:jira-work offline_access" }),
    });
    const res = await h.call("POST", "/v1/integrations/jira/token", {
      body: { code: "auth-code-123", codeVerifier: VERIFIER, redirectUri: JIRA_REDIRECT },
    });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({
      accessToken: ACCESS,
      refreshToken: REFRESH,
      expiresAt: new Date(NOW.getTime() + 3600_000).toISOString(),
      scope: "read:jira-work offline_access",
    });
    expect(h.calls[0]!.url).toBe("https://auth.atlassian.com/oauth/token");
    expect(h.calls[0]!.contentType).toBe("application/json");
    expect(h.calls[0]!.fields).toEqual({
      grant_type: "authorization_code",
      code: "auth-code-123",
      redirect_uri: JIRA_REDIRECT,
      client_id: "jira-client-id",
      client_secret: JIRA_SECRET,
    });
  });

  it("refreshes once, returning the rotated token, and maps Atlassian's 403 invalid_grant to reconnect", async () => {
    const h = setup({ env: jiraEnv, linear: () => Response.json({ access_token: ROTATED_ACCESS, refresh_token: ROTATED_REFRESH, expires_in: 3600 }) });
    const res = await h.call("POST", "/v1/integrations/jira/refresh", { body: { refreshToken: REFRESH } });
    expect(res.json.refreshToken).toBe(ROTATED_REFRESH);
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]!.fields).toEqual({
      grant_type: "refresh_token",
      refresh_token: REFRESH,
      client_id: "jira-client-id",
      client_secret: JIRA_SECRET,
    });

    const gone = setup({ env: jiraEnv, linear: () => oauthError(403, "invalid_grant") });
    const refused = await gone.call("POST", "/v1/integrations/jira/refresh", { body: { refreshToken: REFRESH } });
    expect(refused.status).toBe(400);
    expect(refused.json.error).toMatchObject({ code: "reconnect", details: { provider: "jira" } });
  });

  it("has no revocation endpoint, and says so without calling Atlassian", async () => {
    const h = setup({ env: jiraEnv });
    const res = await h.call("POST", "/v1/integrations/jira/revoke", { body: { token: ACCESS } });
    expect(res.status).toBe(404);
    expect(res.json.error.code).toBe("not_supported");
    expect(h.calls).toHaveLength(0);
  });
});

describe("GitHub", () => {
  const GITHUB_REDIRECT = "http://127.0.0.1:8976/integrations/github/callback";
  const GITHUB_SECRET = "github-client-SECRET-def";
  const githubEnv = { GITHUB_CLIENT_ID: "Iv23-github-client-id", GITHUB_CLIENT_SECRET: GITHUB_SECRET };
  const env = (extra: Partial<Env>) => ({ DB: undefined as unknown as D1Database, ...extra }) as Env;
  const ghTokens = (access: string, refresh: string) =>
    Response.json({ access_token: access, expires_in: 28800, refresh_token: refresh, refresh_token_expires_in: 15897600, scope: "", token_type: "bearer" });
  const githubExchange = (h: ReturnType<typeof setup>) =>
    h.call("POST", "/v1/integrations/github/token", { body: { code: "auth-code-123", codeVerifier: VERIFIER, redirectUri: GITHUB_REDIRECT } });

  it("is enabled only with both the client id and the secret, which GitHub wants even with PKCE", () => {
    expect(configuredProvider(env({ GITHUB_CLIENT_ID: "cid" }), "github")).toBeNull();
    expect(configuredProvider(env({ GITHUB_CLIENT_SECRET: GITHUB_SECRET }), "github")).toBeNull();
    expect(configuredProvider(env(githubEnv), "github")).toMatchObject({ clientId: "Iv23-github-client-id", clientSecret: GITHUB_SECRET });
  });

  it("is listed after Linear and Jira with PKCE, no scopes and the app's install page", async () => {
    const h = setup({ env: { JIRA_CLIENT_ID: "jira-client-id", JIRA_CLIENT_SECRET: "j", ...githubEnv } });
    const res = await h.call("GET", "/v1/integrations", {});
    expect(res.json.providers.map((p: { id: string }) => p.id)).toEqual(["linear", "jira", "github"]);
    expect(res.json.providers[2]).toEqual({
      id: "github",
      name: "GitHub",
      authorizeUrl: "https://github.com/login/oauth/authorize",
      clientId: "Iv23-github-client-id",
      scopes: [],
      scope: "",
      pkce: "S256",
      authorizeParams: { prompt: "select_account" },
      redirectPath: "/integrations/github/callback",
      redirectUri: GITHUB_REDIRECT,
      revocable: false,
      installUrl: "https://github.com/apps/commandslate-issues/installations/new",
    });
    expect(JSON.stringify(res.json)).not.toContain(GITHUB_SECRET);
  });

  it("exchanges the code with the verifier and the secret, form-encoded", async () => {
    const h = setup({ env: githubEnv, linear: () => ghTokens(ACCESS, REFRESH) });
    const res = await githubExchange(h);
    expect(res.status).toBe(200);
    expect(res.json).toEqual({
      accessToken: ACCESS,
      refreshToken: REFRESH,
      expiresAt: new Date(NOW.getTime() + 28800_000).toISOString(),
      scope: "",
    });
    expect(h.calls[0]!.url).toBe("https://github.com/login/oauth/access_token");
    expect(h.calls[0]!.contentType).toBe("application/x-www-form-urlencoded");
    expect(h.calls[0]!.fields).toEqual({
      grant_type: "authorization_code",
      code: "auth-code-123",
      redirect_uri: GITHUB_REDIRECT,
      code_verifier: VERIFIER,
      client_id: "Iv23-github-client-id",
      client_secret: GITHUB_SECRET,
    });
  });

  it("refreshes once with the secret, returning the rotated token", async () => {
    const h = setup({ env: githubEnv, linear: () => ghTokens(ROTATED_ACCESS, ROTATED_REFRESH) });
    const res = await h.call("POST", "/v1/integrations/github/refresh", { body: { refreshToken: REFRESH } });
    expect(res.status).toBe(200);
    expect(res.json.refreshToken).toBe(ROTATED_REFRESH);
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]!.fields).toEqual({
      grant_type: "refresh_token",
      refresh_token: REFRESH,
      client_id: "Iv23-github-client-id",
      client_secret: GITHUB_SECRET,
    });
  });

  it("reads GitHub's refusals sent as 200 with an error: a dead sign-in is reconnect, not a retry", async () => {
    const refusal = (error: string) => () => Response.json({ error, error_description: `about ${REFRESH}`, error_uri: "https://docs.github.com" });

    const spent = setup({ env: githubEnv, linear: refusal("bad_refresh_token") });
    const refresh = await spent.call("POST", "/v1/integrations/github/refresh", { body: { refreshToken: REFRESH } });
    expect(refresh.status).toBe(400);
    expect(refresh.json.error).toMatchObject({ code: "reconnect", details: { provider: "github" } });
    expect(spent.calls).toHaveLength(1);

    const used = await githubExchange(setup({ env: githubEnv, linear: refusal("bad_verification_code") }));
    expect(used.json.error.code).toBe("reconnect");

    const wrongSecret = await githubExchange(setup({ env: githubEnv, linear: refusal("incorrect_client_credentials") }));
    expect(wrongSecret.status).toBe(503);
    expect(wrongSecret.json.error.code).toBe("provider_misconfigured");

    const mismatch = await githubExchange(setup({ env: githubEnv, linear: refusal("redirect_uri_mismatch") }));
    expect(mismatch.status).toBe(400);
    expect(mismatch.json.error).toMatchObject({ code: "provider_rejected", details: { providerError: "redirect_uri_mismatch" } });
    expect(JSON.stringify(mismatch.json)).not.toContain(REFRESH);
  });

  it("works signed out", async () => {
    const h = setup({ env: githubEnv });
    expect((await githubExchange(h)).status).toBe(200);
    expect(h.authCalls).toHaveLength(0);
  });

  it("503 when it is not set up", async () => {
    const res = await githubExchange(setup({ env: { GITHUB_CLIENT_ID: "Iv23-github-client-id" } }));
    expect(res.status).toBe(503);
    expect(res.json.error.code).toBe("provider_not_configured");
  });

  it("has no revocation endpoint, and says so without calling GitHub", async () => {
    const h = setup({ env: githubEnv });
    const res = await h.call("POST", "/v1/integrations/github/revoke", { body: { token: ACCESS } });
    expect(res.status).toBe(404);
    expect(res.json.error.code).toBe("not_supported");
    expect(h.calls).toHaveLength(0);
  });
});

describe("GitLab", () => {
  const GITLAB_REDIRECT = "http://127.0.0.1:8976/integrations/gitlab/callback";
  const GITLAB_SECRET = "gitlab-client-SECRET-ghi";
  const gitlabEnv = { GITLAB_CLIENT_ID: "gitlab-application-id", GITLAB_CLIENT_SECRET: GITLAB_SECRET };
  const env = (extra: Partial<Env>) => ({ DB: undefined as unknown as D1Database, ...extra }) as Env;
  const glTokens = (access: string, refresh: string) =>
    Response.json({ access_token: access, token_type: "Bearer", expires_in: 7200, refresh_token: refresh, scope: "api", created_at: 1607635748 });
  const gitlabExchange = (h: ReturnType<typeof setup>) =>
    h.call("POST", "/v1/integrations/gitlab/token", { body: { code: "auth-code-123", codeVerifier: VERIFIER, redirectUri: GITLAB_REDIRECT } });

  it("is enabled only with both the client id and the secret, since the application is confidential", () => {
    expect(configuredProvider(env({ GITLAB_CLIENT_ID: "cid" }), "gitlab")).toBeNull();
    expect(configuredProvider(env({ GITLAB_CLIENT_SECRET: GITLAB_SECRET }), "gitlab")).toBeNull();
    expect(configuredProvider(env(gitlabEnv), "gitlab")).toMatchObject({ clientId: "gitlab-application-id", clientSecret: GITLAB_SECRET });
  });

  it("is listed last with PKCE, the api scope and revocation", async () => {
    const h = setup({ env: { JIRA_CLIENT_ID: "jira-client-id", JIRA_CLIENT_SECRET: "j", GITHUB_CLIENT_ID: "gh", GITHUB_CLIENT_SECRET: "g", ...gitlabEnv } });
    const res = await h.call("GET", "/v1/integrations", {});
    expect(res.json.providers.map((p: { id: string }) => p.id)).toEqual(["linear", "jira", "github", "gitlab"]);
    expect(res.json.providers[3]).toEqual({
      id: "gitlab",
      name: "GitLab",
      authorizeUrl: "https://gitlab.com/oauth/authorize",
      clientId: "gitlab-application-id",
      scopes: ["api"],
      scope: "api",
      pkce: "S256",
      authorizeParams: {},
      redirectPath: "/integrations/gitlab/callback",
      redirectUri: GITLAB_REDIRECT,
      revocable: true,
    });
    expect(JSON.stringify(res.json)).not.toContain(GITLAB_SECRET);
  });

  it("is left out of the list when either secret is unset", async () => {
    for (const only of [{ GITLAB_CLIENT_ID: "gitlab-application-id" }, { GITLAB_CLIENT_SECRET: GITLAB_SECRET }]) {
      const res = await setup({ env: only }).call("GET", "/v1/integrations", {});
      expect(res.json.providers.map((p: { id: string }) => p.id)).toEqual(["linear"]);
    }
  });

  it("503 on every route when either secret is unset", async () => {
    for (const only of [{ GITLAB_CLIENT_ID: "gitlab-application-id" }, { GITLAB_CLIENT_SECRET: GITLAB_SECRET }]) {
      const h = setup({ env: only });
      for (const [path, body] of [
        ["token", { code: "auth-code-123", codeVerifier: VERIFIER, redirectUri: GITLAB_REDIRECT }],
        ["refresh", { refreshToken: REFRESH }],
        ["revoke", { token: ACCESS }],
      ] as const) {
        const res = await h.call("POST", `/v1/integrations/gitlab/${path}`, { body });
        expect(res.status).toBe(503);
        expect(res.json.error.code).toBe("provider_not_configured");
      }
      expect(h.calls).toHaveLength(0);
    }
  });

  it("exchanges the code with the verifier and the secret, form-encoded", async () => {
    const h = setup({ env: gitlabEnv, linear: () => glTokens(ACCESS, REFRESH) });
    const res = await gitlabExchange(h);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.json).toEqual({
      accessToken: ACCESS,
      refreshToken: REFRESH,
      expiresAt: new Date(NOW.getTime() + 7200_000).toISOString(),
      scope: "api",
    });
    expect(h.calls[0]!.url).toBe("https://gitlab.com/oauth/token");
    expect(h.calls[0]!.contentType).toBe("application/x-www-form-urlencoded");
    expect(h.calls[0]!.fields).toEqual({
      grant_type: "authorization_code",
      code: "auth-code-123",
      redirect_uri: GITLAB_REDIRECT,
      code_verifier: VERIFIER,
      client_id: "gitlab-application-id",
      client_secret: GITLAB_SECRET,
    });
  });

  it("refreshes once with the secret and the loopback redirect_uri, returning the rotated token", async () => {
    const h = setup({ env: gitlabEnv, linear: () => glTokens(ROTATED_ACCESS, ROTATED_REFRESH) });
    const res = await h.call("POST", "/v1/integrations/gitlab/refresh", { body: { refreshToken: REFRESH } });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.json).toMatchObject({ accessToken: ROTATED_ACCESS, refreshToken: ROTATED_REFRESH });
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]!.url).toBe("https://gitlab.com/oauth/token");
    expect(h.calls[0]!.fields).toEqual({
      grant_type: "refresh_token",
      refresh_token: REFRESH,
      redirect_uri: GITLAB_REDIRECT,
      client_id: "gitlab-application-id",
      client_secret: GITLAB_SECRET,
    });
  });

  it("does not retry a refresh that failed upstream", async () => {
    const h = setup({ env: gitlabEnv, linear: () => new Response("", { status: 503 }) });
    const res = await h.call("POST", "/v1/integrations/gitlab/refresh", { body: { refreshToken: REFRESH } });
    expect(res.status).toBe(502);
    expect(res.json.error.details.retryable).toBe(true);
    expect(h.calls).toHaveLength(1);
  });

  it("maps invalid_grant to reconnect, without echoing the token", async () => {
    const gone = () => Response.json({ error: "invalid_grant", error_description: `The provided authorization grant is invalid ${REFRESH}` }, { status: 400 });
    const h = setup({ env: gitlabEnv, linear: gone });
    const res = await h.call("POST", "/v1/integrations/gitlab/refresh", { body: { refreshToken: REFRESH } });
    expect(res.status).toBe(400);
    expect(res.json.error).toMatchObject({ code: "reconnect", details: { provider: "gitlab" } });
    expect(JSON.stringify(res.json)).not.toContain(REFRESH);
    expect(h.calls).toHaveLength(1);

    const used = await gitlabExchange(setup({ env: gitlabEnv, linear: gone }));
    expect(used.json.error.code).toBe("reconnect");
  });

  it("revokes at GitLab with the client credentials", async () => {
    const h = setup({ env: gitlabEnv, linear: () => Response.json({}) });
    const res = await h.call("POST", "/v1/integrations/gitlab/revoke", { body: { token: ACCESS, tokenTypeHint: "access_token" } });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ revoked: true });
    expect(h.calls[0]!.url).toBe("https://gitlab.com/oauth/revoke");
    expect(h.calls[0]!.fields).toEqual({
      token: ACCESS,
      token_type_hint: "access_token",
      client_id: "gitlab-application-id",
      client_secret: GITLAB_SECRET,
    });
  });

  it("treats a token GitLab no longer knows as revoked", async () => {
    for (const code of ["invalid_grant", "invalid_token"]) {
      const h = setup({ env: gitlabEnv, linear: () => oauthError(400, code) });
      const res = await h.call("POST", "/v1/integrations/gitlab/revoke", { body: { token: ACCESS } });
      expect(res.json).toEqual({ revoked: true });
    }
  });

  it("works signed out", async () => {
    const h = setup({ env: gitlabEnv, linear: () => glTokens(ACCESS, REFRESH) });
    expect((await gitlabExchange(h)).status).toBe(200);
    expect(h.authCalls).toHaveLength(0);
  });
});

describe("rate limiting", () => {
  it("limits per client IP and per route over INTEGRATIONS_RATE_LIMIT, whoever is signed in", async () => {
    const keys: string[] = [];
    let budget = 2;
    const limiter = { limit: async ({ key }: { key: string }) => (keys.push(key), { success: budget-- > 0 }) } as unknown as RateLimit;
    const h = setup({ env: { INTEGRATIONS_RATE_LIMIT: limiter } });
    const ip = "203.0.113.9";
    expect((await exchange(h, {}, { ip })).status).toBe(200);
    expect((await exchange(h, {}, { ip, user: "tok-alice" })).status).toBe(200);
    const res = await exchange(h, {}, { ip });
    expect(res.status).toBe(429);
    expect(res.json.error.code).toBe("rate_limited");
    expect(h.calls).toHaveLength(2);
    expect(keys).toEqual([`integrations-token:${ip}`, `integrations-token:${ip}`, `integrations-token:${ip}`]);
    expect(keys.some((k) => k.includes(ALICE))).toBe(false);
  });

  it("puts callers with no Cloudflare address on one shared key", async () => {
    const keys: string[] = [];
    const limiter = { limit: async ({ key }: { key: string }) => (keys.push(key), { success: true }) } as unknown as RateLimit;
    const h = setup({ env: { INTEGRATIONS_RATE_LIMIT: limiter } });
    expect((await exchange(h)).status).toBe(200);
    expect(keys).toEqual(["integrations-token:unknown"]);
  });
});

describe("token privacy", () => {
  afterEach(() => vi.restoreAllMocks());

  it("no token, code, verifier or secret reaches the logs, on success or failure", async () => {
    const lines: string[] = [];
    for (const level of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        lines.push(args.map((a) => (a instanceof Error ? `${a.message} ${a.stack}` : typeof a === "string" ? a : JSON.stringify(a))).join(" "));
      });
    }
    const env = { LINEAR_CLIENT_SECRET: CLIENT_SECRET };
    const responses: (() => Response | Promise<Response>)[] = [
      () => Response.json({ access_token: ACCESS, refresh_token: REFRESH, expires_in: 86399 }),
      () => oauthError(400, "invalid_grant"),
      () => oauthError(401, "invalid_client"),
      () => Response.json({ access_token: ACCESS, refresh_token: REFRESH, expires_in: "soon" }),
      () => new Response(`oops ${ACCESS} ${REFRESH}`, { status: 500 }),
      () => Promise.reject(new TypeError(`connect failed for ${ACCESS} ${REFRESH}`)),
    ];
    for (const linear of responses) {
      const h = setup({ env, linear });
      await exchange(h);
      await h.call("POST", "/v1/integrations/linear/refresh", { body: { refreshToken: REFRESH } });
      await h.call("POST", "/v1/integrations/linear/revoke", { body: { token: ACCESS } });
      const gitlab = setup({ env: { GITLAB_CLIENT_ID: "gitlab-application-id", GITLAB_CLIENT_SECRET: "gitlab-client-SECRET-ghi" }, linear });
      await gitlab.call("POST", "/v1/integrations/gitlab/token", {
        body: { code: "auth-code-123", codeVerifier: VERIFIER, redirectUri: "http://127.0.0.1:8976/integrations/gitlab/callback" },
      });
      await gitlab.call("POST", "/v1/integrations/gitlab/refresh", { body: { refreshToken: REFRESH } });
      await gitlab.call("POST", "/v1/integrations/gitlab/revoke", { body: { token: ACCESS } });
    }
    expect(lines.length).toBeGreaterThan(0);
    const logged = lines.join("\n");
    for (const secret of [ACCESS, REFRESH, CLIENT_SECRET, "gitlab-client-SECRET-ghi", VERIFIER, "auth-code-123"]) {
      expect(logged).not.toContain(secret);
    }
  });
});
