import { ApiError } from "./http";

/**
 * Per-caller request limiting over a Workers Rate Limiting binding. The
 * binding is a sliding budget per key (wrangler.toml [[ratelimits]]: N calls
 * per 60 s); the key is the route name plus `subject`, the client IP on the
 * public integration routes (src/integrations/routes.ts). When the binding is
 * not bound nothing is limited: a missing binding must not take the routes
 * down.
 */
export async function enforceRateLimit(limiter: RateLimit | undefined, route: string, subject: string): Promise<void> {
  if (!limiter) return;
  const { success } = await limiter.limit({ key: `${route}:${subject}` });
  if (!success) {
    throw new ApiError(429, "rate_limited", "Too many requests. Wait a minute and try again.");
  }
}
