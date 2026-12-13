import type { Context } from "hono";
import type { Env } from "../env";
import { ApiError } from "../lib/http";
import type { AuthenticatedUser, ResolveUser } from "../lib/identity";

/**
 * THE GATE on every /admin route: a signed-in user whose verified id or
 * email is on ADMIN_ALLOWLIST (src/env.ts). The token is verified the same
 * way every user route verifies one — through the identity service — so
 * there is no second credential and no client-side check to get wrong;
 * what is added is the allowlist, which is config, not code.
 *
 * FAILS CLOSED, in the order the checks are cheapest to fail:
 *   - ADMIN_ALLOWLIST unset or empty -> 503 not_configured, before any token
 *     is looked at, so a half-provisioned deploy exposes nothing;
 *   - no or bad user token            -> 401 (from resolveUser);
 *   - a valid user not on the list    -> 403 forbidden. Not 404: the /admin
 *     prefix is not a secret, and the console needs to tell "sign in" from
 *     "not you" apart.
 *
 * Ids match exactly (they are the identity service's opaque ids); emails
 * match case-insensitively after trimming, because a list typed by hand
 * will have a capital letter in it somewhere.
 */
export async function requireOperator(c: Context<{ Bindings: Env }>, resolveUser: ResolveUser): Promise<AuthenticatedUser> {
  const allow = parseAllowlist(c.env.ADMIN_ALLOWLIST);
  if (allow.size === 0) {
    throw new ApiError(503, "not_configured", "ADMIN_ALLOWLIST is not configured on this deployment; admin routes are disabled.");
  }
  const user = await resolveUser(c);
  if (!isAllowed(user, allow)) {
    throw new ApiError(403, "forbidden", "Your account is not an operator of this deployment.");
  }
  return user;
}

export function parseAllowlist(raw: string | undefined): Set<string> {
  return new Set(
    (raw ?? "")
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean)
      .map((entry) => (entry.includes("@") ? entry.toLowerCase() : entry)),
  );
}

export function isAllowed(user: Pick<AuthenticatedUser, "userId" | "email">, allow: Set<string>): boolean {
  return allow.has(user.userId) || allow.has(user.email.trim().toLowerCase());
}
