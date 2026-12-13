import type { Context } from "hono";
import { z } from "zod";
import type { Env } from "../env";
import { ApiError } from "./http";

/**
 * A signed-in CommandSlate user, as verified against the identity service.
 *
 * `userId` is the auth service's 32-char alphanumeric id (not a UUID). `roles`
 * is the parsed form of the auth service's comma-separated `user.role` column;
 * an account with no role at all gets an empty array, never `undefined`.
 */
export interface AuthenticatedUser {
  userId: string;
  email: string;
  roles: string[];
}

/**
 * Everything the resolver needs from outside, so tests can hand it a fake
 * `fetch` and a fixed clock and still exercise the real header parsing, the
 * real error mapping and the real cache.
 */
export interface IdentityDeps {
  fetch: typeof fetch;
  now: () => Date;
  /** How long a successful verification is trusted before re-checking. */
  cacheTtlMs?: number;
}

/**
 * How long a verified token is trusted without asking the auth service again.
 *
 * WHY AN IN-ISOLATE MAP AND NOT THE CACHE API. The tokens are opaque strings
 * (not JWTs), so the only way to verify one is a round-trip to
 * command-slate-auth. The Cache API keys on a URL and stores whole Responses,
 * which would mean putting a bearer token into a cache key and persisting the
 * auth service's answer per colo — heavier, harder to reason about, and not
 * available in the plain-node tests. A Map inside the isolate costs nothing,
 * needs no key-in-URL trick, and dies with the isolate.
 *
 * WHY 30 SECONDS. Revocation on the auth side (sign-out, token expiry, an
 * operator pulling a role) is only visible to us when we re-verify, so the TTL
 * is the worst-case window in which a revoked token still works here. Thirty
 * seconds keeps that window short while still collapsing the burst of requests
 * an operator's console makes into one upstream call per half-minute per isolate.
 * Failures are never cached: a 401 from the auth service is re-asked every
 * time, so a token that has just been issued is never held out.
 */
const DEFAULT_CACHE_TTL_MS = 30_000;

/** Upper bound on cached entries per isolate, so a token flood cannot grow memory without limit. */
const MAX_CACHE_ENTRIES = 1_000;

/** How long we wait on the auth service before failing closed. */
const AUTH_TIMEOUT_MS = 5_000;

/**
 * The slice of `GET /me` we rely on. The response carries many more fields
 * (session, the legacy `isSubscribed`/`subscription` shim, ...) and none of
 * them are read here — `.looseObject` so they are ignored rather than rejected.
 *
 * IMPORTANT: `isSubscribed` and `subscription.plan` are hardcoded to
 * true/"pro" for EVERY authenticated user by a compat shim in the auth service.
 * They mean nothing. Authorization here is by `role` only.
 */
const meResponseSchema = z.looseObject({
  authenticated: z.literal(true),
  user: z.looseObject({
    id: z.string().trim().min(1).max(128),
    email: z.string().trim().min(1).max(254),
    role: z.string().nullable().optional(),
  }),
});

interface CacheEntry {
  user: AuthenticatedUser;
  expiresAt: number;
}

/**
 * Build the `resolveUser(c)` gate for user-authenticated routes.
 *
 * Reads `Authorization: Bearer <token>` and verifies the token by asking the
 * identity service (`GET {AUTH_BASE_URL}/me` with the same header). That is the
 * one endpoint of the three available that returns the user's `role`:
 * `/api/auth/oauth2/userinfo` returns OIDC claims only, `/api/license` returns
 * the entitlement only.
 *
 * FAILS CLOSED, in the same spirit as `requireAdmin`:
 *   - AUTH_BASE_URL unset or malformed -> 503 not_configured
 *   - header missing or not a Bearer   -> 401 unauthorized
 *   - auth service says 401/403        -> 401 unauthorized
 *   - auth service unreachable, times
 *     out, answers any other non-2xx,
 *     or answers something unparseable -> 503 auth_unavailable
 *
 * There is no path on which a request proceeds without a fresh or recently
 * cached "yes" from the auth service.
 */
export function createIdentityResolver(deps: IdentityDeps) {
  const ttlMs = deps.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
  const cache = new Map<string, CacheEntry>();

  return async function resolveUser(
    c: Context<{ Bindings: Env }>,
  ): Promise<AuthenticatedUser> {
    const baseUrl = c.env.AUTH_BASE_URL;
    if (!baseUrl) {
      throw new ApiError(
        503,
        "not_configured",
        "AUTH_BASE_URL is not configured on this deployment; user routes are disabled.",
      );
    }
    // Parsed here, not beside the fetch: `new URL` throws on a malformed value,
    // and outside a mapped error that throw became a 500 internal_error. A
    // bad value is the same configuration fault as a missing one.
    let meUrl: string;
    try {
      meUrl = new URL("/me", baseUrl).toString();
    } catch {
      throw new ApiError(
        503,
        "not_configured",
        "AUTH_BASE_URL is not a valid URL on this deployment; user routes are disabled.",
      );
    }

    const token = bearerToken(c.req.header("authorization"));
    if (!token) {
      throw new ApiError(
        401,
        "unauthorized",
        "A valid user bearer token is required.",
      );
    }

    // Keyed by a SHA-256 digest of the token, never the token itself, and the
    // entry stores only the resolved user — so a heap dump of a long-lived
    // isolate reads as a list of hashes and user ids, not of live credentials.
    // Nothing in this module logs the header or the token, even truncated.
    const key = await sha256Hex(token);
    const nowMs = deps.now().getTime();
    const hit = cache.get(key);
    if (hit && hit.expiresAt > nowMs) return hit.user;
    if (hit) cache.delete(key);

    const user = await verifyWithAuthService(deps.fetch, meUrl, token);

    if (cache.size >= MAX_CACHE_ENTRIES) evictOldest(cache);
    cache.set(key, { user, expiresAt: nowMs + ttlMs });
    return user;
  };
}

export type ResolveUser = ReturnType<typeof createIdentityResolver>;

/**
 * Split the auth service's comma-separated `role` column into names. NULL,
 * empty, whitespace-only and stray commas ("admin,,  ") all collapse to the
 * clean list. Names are NOT lower-cased: the auth service matches them
 * case-sensitively.
 */
export function parseRoles(raw: string | null | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((r) => r.trim())
    .filter(Boolean);
}

function bearerToken(header: string | undefined): string | null {
  const match = /^Bearer (.+)$/i.exec((header ?? "").trim());
  return match?.[1]?.trim() || null;
}

async function verifyWithAuthService(
  fetchImpl: typeof fetch,
  url: string,
  token: string,
): Promise<AuthenticatedUser> {

  let res: Response;
  try {
    res = await fetchImpl(url, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      signal: AbortSignal.timeout(AUTH_TIMEOUT_MS),
    });
  } catch (err) {
    // Name + message only: a fetch failure never carries the request headers,
    // but the rule is the same everywhere — no objects into persisted logs.
    const e = err instanceof Error ? err : new Error(String(err));
    console.error("identity: auth service unreachable", e.name, e.message);
    throw authUnavailable();
  }

  // The auth service's own "no": 401 for an unknown/expired token. 403 is not
  // something /me sends today, but if it ever does it is still a "no" about
  // THIS token, not an outage, so it maps to 401 rather than 503.
  if (res.status === 401 || res.status === 403) {
    throw new ApiError(
      401,
      "unauthorized",
      "The user bearer token was rejected by the identity service.",
    );
  }
  if (!res.ok) {
    console.error(`identity: auth service answered ${res.status}`);
    throw authUnavailable();
  }

  let body: unknown;
  try {
    body = await res.json();
  } catch {
    console.error("identity: auth service answered non-JSON");
    throw authUnavailable();
  }
  const parsed = meResponseSchema.safeParse(body);
  if (!parsed.success) {
    console.error("identity: auth service answer had an unexpected shape");
    throw authUnavailable();
  }

  return {
    userId: parsed.data.user.id,
    email: parsed.data.user.email,
    roles: parseRoles(parsed.data.user.role),
  };
}

function authUnavailable(): ApiError {
  return new ApiError(
    503,
    "auth_unavailable",
    "The identity service could not be reached to verify your token. Try again shortly.",
  );
}

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(input),
  );
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** Map preserves insertion order, so the first key is the oldest entry. */
function evictOldest(cache: Map<string, CacheEntry>): void {
  const oldest = cache.keys().next();
  if (!oldest.done) cache.delete(oldest.value);
}
