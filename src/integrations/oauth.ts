import { z } from "zod";
import { ApiError } from "../lib/http";
import { loopbackRedirectUri, type ConfiguredProvider } from "./providers";

/**
 * The calls this API makes to a provider's OAuth endpoints on the app's
 * behalf: code for tokens, refresh, revoke.
 *
 * ==== TOKEN PRIVACY RULE =====================================================
 * Tokens, codes and verifiers pass THROUGH this Worker and nowhere else. They
 * are never stored (not D1, not KV, not a Durable Object), never logged, and
 * never sent to analytics. Logs say which provider, the HTTP status and the
 * provider's OAuth error code (checked to be a plain word) - never a request
 * or response body, never an error object that could carry one. A provider's
 * `error_description` is not echoed either, as some put the token in it.
 * =============================================================================
 */

export interface TokenSet {
  accessToken: string;
  refreshToken: string | null;
  /** ISO time the access token expires, or null when the provider did not say. */
  expiresAt: string | null;
  /** Granted scopes, space- or comma-joined as the provider returned them. */
  scope: string | null;
}

/** How long we wait on a provider before answering 502. */
const PROVIDER_TIMEOUT_MS = 10_000;

/** A token response bigger than this is not a token response. */
const MAX_PROVIDER_BODY_BYTES = 64 * 1024;

const tokenResponseSchema = z.looseObject({
  access_token: z.string().min(1).max(8192),
  refresh_token: z.string().min(1).max(8192).nullish(),
  expires_in: z.number().positive().nullish(),
  // Linear has returned scope as an array as well as a string.
  scope: z.union([z.string().max(2048), z.array(z.string().max(256)).max(64)]).nullish(),
});

const OAUTH_ERROR_CODE = /^[a-z_]{1,64}$/;

export interface ExchangeDeps {
  fetch: typeof fetch;
  now: () => Date;
}

/** POST /token with grant_type=authorization_code and the PKCE verifier. */
export function exchangeCode(
  deps: ExchangeDeps,
  provider: ConfiguredProvider,
  input: { code: string; codeVerifier: string; redirectUri: string },
): Promise<TokenSet> {
  return tokenRequest(deps, provider, "exchange", {
    grant_type: "authorization_code",
    code: input.code,
    redirect_uri: input.redirectUri,
    // A provider without PKCE (Jira) never issued the code against one.
    ...(provider.definition.pkce ? { code_verifier: input.codeVerifier } : {}),
  });
}

/**
 * POST /token with grant_type=refresh_token.
 *
 * ONE call, never retried here. Linear, Jira, GitHub and GitLab rotate the
 * refresh token on every refresh, so a blind retry after a response we did
 * not read could spend the old token twice. If the call fails in a way that
 * may have reached the provider (timeout, 5xx), the app is told it is
 * retryable and keeps the OLD refresh token: Linear replays the same answer
 * for that token for 30 minutes, and Atlassian accepts it again for 10.
 *
 * A provider that wants the sign-in's `redirect_uri` on refresh (GitLab) gets
 * its loopback callback, the only one its codes can have been issued for.
 */
export function refreshTokens(deps: ExchangeDeps, provider: ConfiguredProvider, refreshToken: string): Promise<TokenSet> {
  const { id, refreshNeedsRedirectUri } = provider.definition;
  return tokenRequest(deps, provider, "refresh", {
    grant_type: "refresh_token",
    refresh_token: refreshToken,
    ...(refreshNeedsRedirectUri ? { redirect_uri: loopbackRedirectUri(id) } : {}),
  });
}

/** RFC 7009 revocation. An already-invalid token counts as revoked. */
export async function revokeToken(
  deps: ExchangeDeps,
  provider: ConfiguredProvider,
  token: string,
  tokenTypeHint: "access_token" | "refresh_token" | undefined,
): Promise<void> {
  const url = provider.definition.revokeUrl;
  if (!url) throw new ApiError(404, "not_supported", `${provider.definition.name} has no revocation endpoint.`);
  const res = await send(deps, provider, "revoke", url, {
    token,
    ...(tokenTypeHint ? { token_type_hint: tokenTypeHint } : {}),
  });
  if (res.ok) return;
  const code = await errorCode(res, provider);
  // Revoking a token the provider no longer knows is the outcome the app wanted.
  if (res.status === 400 && (code === "invalid_grant" || code === "invalid_token")) return;
  throw mapProviderError(provider, "revoke", res.status, code);
}

type Operation = "exchange" | "refresh" | "revoke";

async function tokenRequest(
  deps: ExchangeDeps,
  provider: ConfiguredProvider,
  op: Operation,
  params: Record<string, string>,
): Promise<TokenSet> {
  const res = await send(deps, provider, op, provider.definition.tokenUrl, params);
  if (!res.ok) throw mapProviderError(provider, op, res.status, await errorCode(res, provider));
  const body = await readJson(res);
  // GitHub refuses with a 200 and an `error` field: still a refusal.
  const refused = oauthErrorOf(body, provider);
  if (refused) throw mapProviderError(provider, op, 400, refused);
  const parsed = tokenResponseSchema.safeParse(body);
  if (!parsed.success) {
    console.error(`[integrations] ${provider.definition.id} ${op}: token response was not understood (status ${res.status})`);
    throw new ApiError(502, "provider_unavailable", `${provider.definition.name} sent an answer we could not read.`, { retryable: op === "refresh" });
  }
  const t = parsed.data;
  return {
    accessToken: t.access_token,
    refreshToken: t.refresh_token ?? null,
    expiresAt: t.expires_in ? new Date(deps.now().getTime() + t.expires_in * 1000).toISOString() : null,
    scope: t.scope == null ? null : Array.isArray(t.scope) ? t.scope.join(provider.definition.scopeSeparator) : t.scope,
  };
}

/**
 * One POST with the client credentials added: the client id always, the
 * secret when this deployment has one (Linear takes it optionally with
 * PKCE; Jira requires it). Form-encoded, or JSON for a provider that wants
 * it (Atlassian). Network failure and timeout become 502.
 */
async function send(
  deps: ExchangeDeps,
  provider: ConfiguredProvider,
  op: Operation,
  url: string,
  params: Record<string, string>,
): Promise<Response> {
  const fields = {
    ...params,
    client_id: provider.clientId,
    ...(provider.clientSecret ? { client_secret: provider.clientSecret } : {}),
  };
  const json = provider.definition.requestBody === "json";
  try {
    return await deps.fetch(url, {
      method: "POST",
      headers: { "Content-Type": json ? "application/json" : "application/x-www-form-urlencoded", Accept: "application/json" },
      body: json ? JSON.stringify(fields) : new URLSearchParams(fields).toString(),
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
    });
  } catch (err) {
    // The name only: a fetch error's message can include the request.
    const name = err instanceof Error ? err.name : "unknown";
    console.error(`[integrations] ${provider.definition.id} ${op}: request failed (${name})`);
    throw new ApiError(502, "provider_unavailable", `Could not reach ${provider.definition.name}. Try again.`, { retryable: true });
  }
}

async function readJson(res: Response): Promise<unknown> {
  try {
    const text = await res.text();
    if (new TextEncoder().encode(text).byteLength > MAX_PROVIDER_BODY_BYTES) return null;
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** The OAuth `error` code of a failed response, if it is a plain word; else null. */
async function errorCode(res: Response, provider: ConfiguredProvider): Promise<string | null> {
  return oauthErrorOf(await readJson(res), provider);
}

/**
 * The OAuth `error` code in [body], if it is a plain word, with the
 * provider's own codes read as the standard ones; else null.
 */
function oauthErrorOf(body: unknown, provider: ConfiguredProvider): string | null {
  const code = body && typeof body === "object" ? (body as Record<string, unknown>).error : undefined;
  if (typeof code !== "string" || !OAUTH_ERROR_CODE.test(code)) return null;
  return provider.definition.errorAliases?.[code] ?? code;
}

/**
 * A provider's refusal, as an error the app can act on:
 *
 *   invalid_grant              400 reconnect             the sign-in is gone (expired, revoked, code used)
 *   invalid_client,
 *   unauthorized_client        503 provider_misconfigured our client id/secret is wrong
 *   429                        429 provider_rate_limited
 *   5xx                        502 provider_unavailable   retryable
 *   any other 4xx              400 provider_rejected      with the provider's code
 */
export function mapProviderError(provider: ConfiguredProvider, op: Operation, status: number, code: string | null): ApiError {
  const { id, name } = provider.definition;
  console.error(`[integrations] ${id} ${op}: provider answered ${status}${code ? ` ${code}` : ""}`);
  if (code === "invalid_grant") {
    return new ApiError(400, "reconnect", `The ${name} sign-in has expired or was revoked. Connect again.`, { provider: id });
  }
  if (code === "invalid_client" || code === "unauthorized_client") {
    return new ApiError(503, "provider_misconfigured", `${name} sign-in is not set up correctly on this server.`, { provider: id });
  }
  if (status === 429) {
    return new ApiError(429, "provider_rate_limited", `${name} is limiting requests. Wait a minute and try again.`, { provider: id });
  }
  if (status >= 500 || status < 400) {
    return new ApiError(502, "provider_unavailable", `${name} could not be reached. Try again.`, { provider: id, retryable: true });
  }
  return new ApiError(400, "provider_rejected", `${name} refused the request.`, { provider: id, providerError: code });
}
