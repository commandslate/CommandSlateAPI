import { createApp } from "../../src/app";
import type { Env } from "../../src/env";
import { MemoryStore } from "./memory-store";

/** Fixed clock so timestamps in assertions are exact rather than approximate. */
export const NOW = new Date("2026-08-18T12:00:00.000Z");

export const TRUSTED_ORIGIN = "http://localhost:3000";
export const AUTH_BASE_URL = "https://auth.test";

/**
 * Accounts the fake identity service knows. Keyed by bearer token; the value is
 * what `GET /me` would return for it. `role` is the auth service's raw
 * comma-separated column, deliberately messy to exercise the parser.
 */
export const USERS = {
  "tok-alice": { id: "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6", email: "alice@example.com", role: null },
  "tok-bob": { id: "b1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6", email: "bob@example.com", role: " admin, release-manager,, " },
  "tok-carol": { id: "c1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6", email: "carol@example.com", role: "Admin" },
} as const;
export type UserToken = keyof typeof USERS;

/**
 * A `fetch` that plays the identity service: answers `GET {AUTH_BASE_URL}/me`
 * from USERS (401 for anything else) and records every call so a test can
 * assert on how often the real service would have been hit.
 */
export function fakeAuthFetch(
  behaviour: { mode?: "ok" | "down" | "http500" | "garbage" } = {},
) {
  const calls: { url: string; authorization: string | null }[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const authorization = new Headers(init?.headers).get("authorization");
    calls.push({ url, authorization });

    if (behaviour.mode === "down") throw new TypeError("fetch failed");
    if (behaviour.mode === "http500") return new Response("boom", { status: 500 });
    if (behaviour.mode === "garbage") return new Response("<html>", { status: 200 });

    const token = /^Bearer (.+)$/i.exec(authorization ?? "")?.[1];
    const user = token && token in USERS ? USERS[token as UserToken] : undefined;
    if (url !== `${AUTH_BASE_URL}/me` || !user) {
      return Response.json({ authenticated: false }, { status: 401 });
    }
    // Same envelope as the real /me, INCLUDING the meaningless compat shim
    // fields, so a test proves we do not key off them.
    return Response.json({
      authenticated: true,
      user: { ...user, name: "Someone", twoFactorEnabled: false },
      session: null,
      isSubscribed: true,
      subscription: { plan: "pro", status: "active" },
    });
  };
  return { fetch: fetchImpl, calls };
}

/**
 * Build the real app over an in-memory store, a fixed clock and predictable
 * ids, plus a `call()` that posts to it the way a client would.
 */
export function harness(
  options: {
    authBaseUrl?: string | undefined;
    fetch?: typeof fetch;
    /** Mutable clock, for tests that need time to pass. Defaults to NOW. */
    now?: () => Date;
  } = {},
) {
  const store = new MemoryStore();
  let counter = 0;
  const auth = fakeAuthFetch();

  const app = createApp({
    store: () => store,
    now: options.now ?? (() => NOW),
    newId: () => `id-${++counter}`,
    fetch: options.fetch ?? auth.fetch,
  });

  const env: Env = {
    // Never reached: the store is overridden above. Present because Env demands it.
    DB: undefined as unknown as D1Database,
    TRUSTED_ORIGINS: `${TRUSTED_ORIGIN},commandslate://app`,
    AUTH_BASE_URL: "authBaseUrl" in options ? options.authBaseUrl : AUTH_BASE_URL,
  };

  async function call(
    method: string,
    path: string,
    init: {
      body?: unknown;
      headers?: Record<string, string>;
      raw?: string;
      /** Send this user bearer token (see USERS). */
      user?: string;
    } = {},
  ) {
    const headers: Record<string, string> = { ...init.headers };
    const hasBody = init.body !== undefined || init.raw !== undefined;
    if (hasBody && !headers["Content-Type"]) {
      headers["Content-Type"] = "application/json";
    }
    if (init.user) headers["Authorization"] = `Bearer ${init.user}`;

    const body =
      init.raw !== undefined
        ? init.raw
        : init.body !== undefined
          ? JSON.stringify(init.body)
          : undefined;

    const res = await app.request(`http://api.test${path}`, { method, headers, body }, env);
    const text = await res.text();
    return {
      status: res.status,
      headers: res.headers,
      json: text ? (JSON.parse(text) as any) : null,
    };
  }

  return { app, env, store, call, authCalls: auth.calls };
}
