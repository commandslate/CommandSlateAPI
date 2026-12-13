import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import type { Env } from "../src/env";
import { ApiError } from "../src/lib/http";
import { createIdentityResolver, parseRoles } from "../src/lib/identity";
import { AUTH_BASE_URL, NOW, USERS, fakeAuthFetch } from "./helpers/app";

/**
 * A one-route app over the real resolver: GET /whoami answers the verified
 * user, the way the operator gate on /admin/models sees them.
 */
function whoami(options: { fetch?: typeof fetch; now?: () => Date; authBaseUrl?: string | undefined } = {}) {
  const auth = fakeAuthFetch();
  const resolveUser = createIdentityResolver({ fetch: options.fetch ?? auth.fetch, now: options.now ?? (() => NOW) });
  const app = new Hono<{ Bindings: Env }>();
  app.get("/whoami", async (c) => c.json(await resolveUser(c)));
  app.onError((err, c) => (err instanceof ApiError ? c.json(err.toBody(), err.status) : c.json({}, 500)));
  const env: Env = {
    DB: undefined as unknown as D1Database,
    AUTH_BASE_URL: "authBaseUrl" in options ? options.authBaseUrl : AUTH_BASE_URL,
  };
  async function call(init: { user?: string; headers?: Record<string, string> } = {}) {
    const headers: Record<string, string> = { ...init.headers };
    if (init.user) headers["Authorization"] = `Bearer ${init.user}`;
    const res = await app.request("http://api.test/whoami", { headers }, env);
    return { status: res.status, json: (await res.json()) as any };
  }
  return { call, authCalls: auth.calls };
}

describe("user identity", () => {
  it("rejects a request with no Authorization header (401)", async () => {
    const { call, authCalls } = whoami();

    const res = await call();

    expect(res.status).toBe(401);
    expect(res.json.error.code).toBe("unauthorized");
    // Nothing to verify, so the identity service is never asked.
    expect(authCalls).toHaveLength(0);
  });

  it("rejects a malformed Authorization header without asking upstream (401)", async () => {
    const { call, authCalls } = whoami();

    for (const header of ["Basic abc", "Bearer", "Bearer  ", "tok-alice"]) {
      const res = await call({ headers: { Authorization: header } });
      expect(res.status, header).toBe(401);
      expect(res.json.error.code).toBe("unauthorized");
    }
    expect(authCalls).toHaveLength(0);
  });

  it("rejects a token the identity service says no to (401)", async () => {
    const { call, authCalls } = whoami();

    const res = await call({ user: "tok-nobody" });

    expect(res.status).toBe(401);
    expect(res.json.error.code).toBe("unauthorized");
    // It DID ask — with the caller's token forwarded to /me and nowhere else.
    expect(authCalls).toEqual([{ url: `${AUTH_BASE_URL}/me`, authorization: "Bearer tok-nobody" }]);
  });

  it.each(["down", "http500", "garbage"] as const)("fails closed with 503 when the identity service is %s", async (mode) => {
    const { call } = whoami({ fetch: fakeAuthFetch({ mode }).fetch });

    const res = await call({ user: "tok-alice" });

    expect(res.status).toBe(503);
    expect(res.json.error.code).toBe("auth_unavailable");
  });

  it("fails closed with 503 when AUTH_BASE_URL is not configured", async () => {
    const { call, authCalls } = whoami({ authBaseUrl: undefined });

    const res = await call({ user: "tok-alice" });

    expect(res.status).toBe(503);
    expect(res.json.error.code).toBe("not_configured");
    expect(authCalls).toHaveLength(0);
  });

  it("identifies a verified user by the auth service's id and parses their roles", async () => {
    const { call } = whoami();

    const bob = await call({ user: "tok-bob" });

    expect(bob.status).toBe(200);
    expect(bob.json).toMatchObject({ userId: USERS["tok-bob"].id, email: "bob@example.com", roles: ["admin", "release-manager"] });
  });
});

describe("user identity: verification cache", () => {
  it("asks the identity service once for a burst of requests with the same token", async () => {
    const { call, authCalls } = whoami();

    for (let i = 0; i < 5; i++) {
      expect((await call({ user: "tok-bob" })).status).toBe(200);
    }

    expect(authCalls).toHaveLength(1);
  });

  it("re-verifies once the TTL has passed, so a revoked token stops working", async () => {
    let clock = NOW;
    const { call, authCalls } = whoami({ now: () => clock });

    expect((await call({ user: "tok-bob" })).status).toBe(200);
    expect(authCalls).toHaveLength(1);

    // 29s later: still cached.
    clock = new Date(NOW.getTime() + 29_000);
    expect((await call({ user: "tok-bob" })).status).toBe(200);
    expect(authCalls).toHaveLength(1);

    // 31s later: asked again.
    clock = new Date(NOW.getTime() + 31_000);
    expect((await call({ user: "tok-bob" })).status).toBe(200);
    expect(authCalls).toHaveLength(2);
  });

  it("never caches a rejection", async () => {
    const { call, authCalls } = whoami();

    await call({ user: "tok-nobody" });
    await call({ user: "tok-nobody" });

    expect(authCalls).toHaveLength(2);
  });

  it("keeps different tokens apart", async () => {
    const { call, authCalls } = whoami();

    const a = await call({ user: "tok-alice" });
    const b = await call({ user: "tok-bob" });

    // Both verified (two upstream calls), each answered as THEMSELVES: the
    // cache did not hand Alice Bob's identity or the other way round.
    expect(a.json.userId).toBe(USERS["tok-alice"].id);
    expect(b.json.userId).toBe(USERS["tok-bob"].id);
    expect(authCalls).toHaveLength(2);
  });
});

describe("roles", () => {
  it("parses the comma-separated column defensively", () => {
    expect(parseRoles(null)).toEqual([]);
    expect(parseRoles(undefined)).toEqual([]);
    expect(parseRoles("")).toEqual([]);
    expect(parseRoles("   ")).toEqual([]);
    expect(parseRoles("admin")).toEqual(["admin"]);
    expect(parseRoles(" admin, release-manager,, ")).toEqual(["admin", "release-manager"]);
  });
});
