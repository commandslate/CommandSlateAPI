/**
 * Bearer-token verification against the auth service. A deliberate MIRROR of
 * command-slate-api's src/lib/identity.ts (same endpoint, timeout, cache and
 * fail-closed mapping), copied rather than imported so gatekeeper/ stays a
 * self-contained package that can move to its own repo. Differences: no Hono,
 * no zod, and it returns a verdict instead of throwing an ApiError, because
 * observe mode needs the answer without the denial.
 *
 * KEEP IN STEP with the API's copy: if /me's shape or the role rule changes
 * there, change it here.
 */

export interface AuthenticatedUser {
  userId: string;
  roles: string[];
}

export type IdentityVerdict =
  | { ok: true; user: AuthenticatedUser }
  | { ok: false; reason: "bearer_invalid" | "auth_unavailable" | "auth_not_configured" };

export interface IdentityDeps {
  fetch: typeof fetch;
  now: () => Date;
  cacheTtlMs?: number;
}

/** Trust a verified token this long without asking again (the API's figure, same reasoning). */
const DEFAULT_CACHE_TTL_MS = 30_000;
const MAX_CACHE_ENTRIES = 1_000;
/** How long we wait on the auth service before failing closed. */
const AUTH_TIMEOUT_MS = 5_000;

interface CacheEntry {
  user: AuthenticatedUser;
  expiresAt: number;
}

/**
 * Build the per-isolate resolver. Successes are cached for about 30 s keyed by
 * a SHA-256 of the token (never the token itself); failures are never cached,
 * so a just-issued token is never held out and an outage ends the moment the
 * auth service answers again.
 */
export function createIdentityResolver(deps: IdentityDeps) {
  const ttlMs = deps.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
  const cache = new Map<string, CacheEntry>();

  return async function resolveBearer(
    authBaseUrl: string | undefined,
    token: string,
  ): Promise<IdentityVerdict> {
    if (!authBaseUrl) return { ok: false, reason: "auth_not_configured" };

    const key = await sha256Hex(token);
    const nowMs = deps.now().getTime();
    const hit = cache.get(key);
    if (hit && hit.expiresAt > nowMs) return { ok: true, user: hit.user };
    if (hit) cache.delete(key);

    const verdict = await verifyWithAuthService(deps.fetch, authBaseUrl, token);
    if (!verdict.ok) return verdict;

    if (cache.size >= MAX_CACHE_ENTRIES) evictOldest(cache);
    cache.set(key, { user: verdict.user, expiresAt: nowMs + ttlMs });
    return verdict;
  };
}

export type ResolveBearer = ReturnType<typeof createIdentityResolver>;

/** Staff is role "admin", matched the way command-slate-api's isStaff (src/plan/plan.ts) does. */
export function isStaff(roles: readonly string[]): boolean {
  return roles.some((r) => r.toLowerCase() === "admin");
}

export function parseRoles(raw: unknown): string[] {
  if (typeof raw !== "string" || !raw) return [];
  return raw
    .split(",")
    .map((r) => r.trim())
    .filter(Boolean);
}

export function bearerToken(header: string | null): string | null {
  const match = /^Bearer (.+)$/i.exec((header ?? "").trim());
  return match?.[1]?.trim() || null;
}

async function verifyWithAuthService(
  fetchImpl: typeof fetch,
  baseUrl: string,
  token: string,
): Promise<IdentityVerdict> {
  const url = new URL("/me", baseUrl).toString();

  let res: Response;
  try {
    res = await fetchImpl(url, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      signal: AbortSignal.timeout(AUTH_TIMEOUT_MS),
    });
  } catch (err) {
    const e = err instanceof Error ? err : new Error(String(err));
    console.error("identity: auth service unreachable", e.name, e.message);
    return { ok: false, reason: "auth_unavailable" };
  }

  // 401/403 is the auth service's "no" about THIS token, not an outage.
  if (res.status === 401 || res.status === 403) return { ok: false, reason: "bearer_invalid" };
  if (!res.ok) {
    console.error(`identity: auth service answered ${res.status}`);
    return { ok: false, reason: "auth_unavailable" };
  }

  let body: unknown;
  try {
    body = await res.json();
  } catch {
    console.error("identity: auth service answered non-JSON");
    return { ok: false, reason: "auth_unavailable" };
  }
  const user = parseMe(body);
  if (!user) {
    console.error("identity: auth service answer had an unexpected shape");
    return { ok: false, reason: "auth_unavailable" };
  }
  return { ok: true, user };
}

/**
 * The slice of `GET /me` we rely on: `authenticated: true` and `user.id`, plus
 * `user.role` for staff. Everything else (including the always-true
 * `isSubscribed` compat shim) is ignored.
 */
function parseMe(body: unknown): AuthenticatedUser | null {
  if (!body || typeof body !== "object") return null;
  const b = body as { authenticated?: unknown; user?: unknown };
  if (b.authenticated !== true || !b.user || typeof b.user !== "object") return null;
  const u = b.user as { id?: unknown; role?: unknown };
  if (typeof u.id !== "string") return null;
  const id = u.id.trim();
  if (!id || id.length > 128) return null;
  return { userId: id, roles: parseRoles(u.role) };
}

export async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function evictOldest(cache: Map<string, CacheEntry>): void {
  const oldest = cache.keys().next();
  if (!oldest.done) cache.delete(oldest.value);
}
