import type { Context, Hono } from "hono";
import { z } from "zod";
import type { Env } from "../env";
import type { RouteDeps } from "../deps";
import { ApiError, parseOrThrow, readJsonBody } from "../lib/http";
import { enforceRateLimit } from "../lib/rate-limit";
import { exchangeCode, refreshTokens, revokeToken, type TokenSet } from "./oauth";
import {
  configuredProvider,
  enabledProviders,
  isProviderId,
  loopbackRedirectUri,
  toProviderJson,
  type ConfiguredProvider,
} from "./providers";

type App = Hono<{ Bindings: Env }>;
type Ctx = Context<{ Bindings: Env }>;

/**
 * Issue-tracker sign-in for the Issues view (src/integrations/providers.ts).
 *
 *   GET  /v1/integrations                    the providers set up here, and how to start sign-in
 *   POST /v1/integrations/:provider/token    { code, codeVerifier, redirectUri } -> tokens
 *   POST /v1/integrations/:provider/refresh  { refreshToken } -> tokens
 *   POST /v1/integrations/:provider/revoke   { token, tokenTypeHint? } -> { revoked: true }
 *
 * NONE OF THESE NEED A COMMANDSLATE SIGN-IN (operator decision, 2026-11-16):
 * the trackers are for everyone, signed out included, so the Issues view
 * works without an account. The user's identity is the tracker's own
 * sign-in; this API only swaps codes for tokens with the app's secrets, and
 * a code is bound to the app's loopback redirect and its PKCE verifier, so
 * an open exchange hands out nothing a stranger could use. The three POSTs
 * are rate limited per client IP (cf-connecting-ip, a limiter key only,
 * never stored), since there is no user id to key on.
 *
 * Tokens come back in the response and are kept in the OS keychain by the
 * app. This Worker keeps nothing: see the TOKEN PRIVACY RULE in ./oauth.ts.
 */
export function mountIntegrations(app: App, deps: RouteDeps): void {
  app.get("/v1/integrations", (c) => {
    c.header("Cache-Control", "no-store");
    return c.json({ providers: enabledProviders(c.env).map(toProviderJson) });
  });

  /** A provider that is set up, and within the caller's rate limit. */
  const gate = async (c: Ctx, route: string): Promise<ConfiguredProvider> => {
    const provider = providerParam(c);
    await enforceRateLimit(c.env.INTEGRATIONS_RATE_LIMIT, `integrations-${route}`, clientIp(c));
    return provider;
  };

  app.post("/v1/integrations/:provider/token", async (c) => {
    const provider = await gate(c, "token");
    const input = parseOrThrow(tokenSchema, await readJsonBody(c, MAX_BODY_BYTES));
    if (input.redirectUri !== loopbackRedirectUri(provider.definition.id)) {
      throw new ApiError(400, "invalid_redirect_uri", `redirectUri must be ${loopbackRedirectUri(provider.definition.id)}.`);
    }
    return tokens(c, await exchangeCode(deps, provider, input));
  });

  app.post("/v1/integrations/:provider/refresh", async (c) => {
    const provider = await gate(c, "refresh");
    const input = parseOrThrow(refreshSchema, await readJsonBody(c, MAX_BODY_BYTES));
    return tokens(c, await refreshTokens(deps, provider, input.refreshToken));
  });

  app.post("/v1/integrations/:provider/revoke", async (c) => {
    const provider = await gate(c, "revoke");
    const input = parseOrThrow(revokeSchema, await readJsonBody(c, MAX_BODY_BYTES));
    await revokeToken(deps, provider, input.token, input.tokenTypeHint);
    c.header("Cache-Control", "no-store");
    return c.json({ revoked: true });
  });
}

/** Unknown id is 404; a known provider that is not set up here is 503. */
function providerParam(c: Ctx): ConfiguredProvider {
  const id = c.req.param("provider") ?? "";
  if (!isProviderId(id)) throw new ApiError(404, "unknown_provider", "No such provider.");
  const provider = configuredProvider(c.env, id);
  if (!provider) throw new ApiError(503, "provider_not_configured", "That provider is not set up on this server.", { provider: id });
  return provider;
}

/**
 * The caller's address as Cloudflare saw it, for the rate limiter only. A
 * request with no such header (a harness, `wrangler dev`) shares one budget.
 */
function clientIp(c: Ctx): string {
  return c.req.header("cf-connecting-ip")?.trim() || "unknown";
}

/** Tokens are never cached by anything between us and the app. */
function tokens(c: Ctx, set: TokenSet): Response {
  c.header("Cache-Control", "no-store");
  c.header("Pragma", "no-cache");
  return c.json(set);
}

const MAX_BODY_BYTES = 16 * 1024;
const opaque = (max: number) => z.string().min(1).max(max).regex(/^[\x21-\x7e]+$/, "must be printable ASCII with no spaces");

const tokenSchema = z
  .object({
    code: opaque(2048),
    // RFC 7636: 43 to 128 unreserved characters.
    codeVerifier: z.string().regex(/^[A-Za-z0-9\-._~]{43,128}$/, "must be an RFC 7636 code verifier"),
    redirectUri: z.string().max(256),
  })
  .strict();
const refreshSchema = z.object({ refreshToken: opaque(8192) }).strict();
const revokeSchema = z
  .object({ token: opaque(8192), tokenTypeHint: z.enum(["access_token", "refresh_token"]).optional() })
  .strict();
