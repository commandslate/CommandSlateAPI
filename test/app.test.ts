import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import type { Store } from "../src/db/store";
import { TRUSTED_ORIGIN, harness } from "./helpers/app";

describe("health", () => {
  it("reports the service name", async () => {
    const { call } = harness();

    const res = await call("GET", "/health");

    expect(res.status).toBe(200);
    expect(res.json).toEqual({ status: "ok", service: "command-slate-api" });
  });
});

describe("CORS", () => {
  it("reflects an origin listed in TRUSTED_ORIGINS", async () => {
    const { call } = harness();

    const res = await call("GET", "/v1/models", { headers: { Origin: TRUSTED_ORIGIN } });

    expect(res.headers.get("access-control-allow-origin")).toBe(TRUSTED_ORIGIN);
  });

  it("allows the desktop app's custom scheme", async () => {
    const { call } = harness();

    const res = await call("GET", "/v1/models", { headers: { Origin: "commandslate://app" } });

    expect(res.headers.get("access-control-allow-origin")).toBe("commandslate://app");
  });

  it("does not refuse a request with NO Origin header (native clients)", async () => {
    const { call } = harness();

    const res = await call("GET", "/v1/models");

    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("sends no allow-origin for an untrusted origin", async () => {
    const { call } = harness();

    const res = await call("GET", "/v1/models", { headers: { Origin: "https://evil.example" } });

    expect(res.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("answers the preflight with the methods and headers clients need", async () => {
    const { call } = harness();

    const res = await call("OPTIONS", "/admin/models/claude", {
      headers: {
        Origin: TRUSTED_ORIGIN,
        "Access-Control-Request-Method": "PUT",
        "Access-Control-Request-Headers": "content-type,authorization,idempotency-key",
      },
    });

    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-origin")).toBe(TRUSTED_ORIGIN);
    expect(res.headers.get("access-control-allow-methods")).toContain("PUT");
    const allowedHeaders = res.headers.get("access-control-allow-headers")?.toLowerCase() ?? "";
    expect(allowedHeaders).toContain("authorization");
    expect(allowedHeaders).toContain("idempotency-key");
  });
});

describe("errors", () => {
  it("returns the JSON error shape for an unknown route", async () => {
    const { call } = harness();

    const res = await call("GET", "/v1/nope");

    expect(res.status).toBe(404);
    expect(res.json.error).toMatchObject({ code: "not_found" });
  });

  it("returns a JSON 500 without leaking the underlying error", async () => {
    const { env } = harness();
    // A store that blows up, to prove onError catches an unexpected throw and
    // that the message (which could name infrastructure) never reaches a client.
    const app = createApp({
      store: () =>
        ({
          listModelCatalogs() {
            throw new Error("d1 exploded: connection string sk_live_xyz");
          },
        }) as unknown as Store,
      now: () => new Date(),
      newId: () => "id-1",
    });

    const res = await app.request("http://api.test/v1/models", { method: "GET" }, env);
    const body = await res.text();

    expect(res.status).toBe(500);
    expect(JSON.parse(body).error.code).toBe("internal_error");
    expect(body).not.toContain("sk_live_xyz");
  });
});

describe("retired routes", () => {
  it.each([
    ["POST", "/v1/feedback"],
    ["POST", "/v1/enquiries"],
    ["POST", "/v1/telemetry/events"],
    ["GET", "/v1/plan"],
    ["GET", "/v1/voice/usage"],
    ["GET", "/v1/mods"],
    ["GET", "/v1/diagrams"],
    ["GET", "/v1/stack-catalog"],
    ["GET", "/v1/link/devices"],
    ["GET", "/admin/users"],
  ])("%s %s is gone", async (method, path) => {
    const { call } = harness();

    expect((await call(method, path)).status).toBe(404);
  });
});
