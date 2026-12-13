import { Hono } from "hono";
import { cors } from "hono/cors";
import type { Env } from "./env";
import type { RouteDeps } from "./deps";
import { d1Store } from "./db/store";
import { ApiError } from "./lib/http";
import { createIdentityResolver } from "./lib/identity";
import { mountModels } from "./models/routes";
import { mountIntegrations } from "./integrations/routes";

/**
 * Build the Worker's Hono app: the model catalog (src/models) and the issue
 * tracker sign-in the desktop app's Issues plugin uses (src/integrations).
 *
 * Everything the handlers cannot do for themselves — reach storage, read the
 * clock, mint an id, ask the identity service who a token belongs to — arrives
 * through `deps`, so the route tests can supply an in-memory store, a fixed
 * clock and a fake `fetch` and still exercise the real routing, validation,
 * status codes and CORS. Production calls this with no arguments.
 *
 * One `fetch` override feeds both the identity resolver and the routes that
 * call a third party. Overriding `resolveUser` directly is also allowed, for
 * a test that wants to skip the HTTP layer entirely.
 */
export function createApp(overrides: Partial<RouteDeps> = {}) {
  const { fetch: fetchOverride, ...routeOverrides } = overrides;
  const now = routeOverrides.now ?? (() => new Date());
  const fetchImpl: typeof fetch = fetchOverride ?? ((...args) => globalThis.fetch(...args));
  const deps: RouteDeps = {
    store: (env) => d1Store(env.DB),
    now,
    newId: () => crypto.randomUUID(),
    fetch: fetchImpl,
    // Bound at call time, not captured: the Workers runtime's global fetch
    // is only usable inside a request, and binding it here keeps `this` right.
    resolveUser: createIdentityResolver({ fetch: fetchImpl, now }),
    ...routeOverrides,
  };

  const app = new Hono<{ Bindings: Env }>();

  // --- CORS ------------------------------------------------------------------
  // Origin is checked against TRUSTED_ORIGINS (comma-separated, from
  // wrangler.toml [vars]). An origin that is not listed gets no
  // Access-Control-Allow-Origin header, so the browser blocks it.
  //
  // A request with NO Origin header — every native client, the desktop app's
  // plugins included — is not refused here: the origin callback returns null,
  // no allow-origin header is added, and the request proceeds. CORS is a
  // browser mechanism.
  //
  // No `credentials: true`: this API is bearer-token or nothing, and it never
  // reads a cookie.
  app.use("*", (c, next) => {
    const trusted = (c.env.TRUSTED_ORIGINS ?? "")
      .split(",")
      .map((o) => o.trim())
      .filter(Boolean);
    return cors({
      origin: (origin) => (trusted.includes(origin) ? origin : null),
      allowHeaders: ["Content-Type", "Authorization", "Idempotency-Key"],
      exposeHeaders: ["Idempotent-Replayed", "ETag"],
      allowMethods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
      maxAge: 86400,
    })(c, next);
  });

  // --- Health ----------------------------------------------------------------
  app.get("/health", (c) => c.json({ status: "ok", service: "command-slate-api" }));

  mountModels(app, deps);
  mountIntegrations(app, deps);

  // --- Errors ----------------------------------------------------------------
  // One JSON error shape for everything, including 404 — a client parsing our
  // errors should never suddenly get Hono's plain-text "404 Not Found".
  app.notFound((c) => c.json(new ApiError(404, "not_found", "No such route.").toBody(), 404));

  app.onError((err, c) => {
    if (err instanceof ApiError) {
      return c.json(err.toBody(), err.status);
    }
    // Unexpected: log for the operator, tell the client nothing about it.
    //
    // Only name, message and stack — NOT the error object. Logs are persisted
    // (wrangler.toml [observability.logs]) and a thrown object can carry
    // arbitrary properties (a `cause`, a `response`, a request it was built
    // from) that would land a caller's payload in retained logs.
    const e = err instanceof Error ? err : new Error(String(err));
    console.error("unhandled error", e.name, e.message, e.stack);
    return c.json(new ApiError(500, "internal_error", "Something went wrong.").toBody(), 500);
  });

  return app;
}
