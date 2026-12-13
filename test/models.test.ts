import { describe, expect, it } from "vitest";
import { BUILTIN_CATALOG, BUILTIN_UPDATED_AT, HARNESSES } from "../src/models/catalog";
import { NOW, USERS, harness } from "./helpers/app";

const CAROL = USERS["tok-carol"].id;

function admin() {
  const h = harness();
  h.env.ADMIN_ALLOWLIST = CAROL;
  return h;
}

const GROK_MODELS = [
  { id: "grok-5", name: "Grok 5", description: "The newest Grok" },
  { id: "grok-4.7", name: "Grok 4.7", primary: false },
];

describe("GET /v1/models", () => {
  it("serves every harness's built-in list to anyone, signed in or not", async () => {
    const h = harness();
    const res = await h.call("GET", "/v1/models");
    expect(res.status).toBe(200);
    expect(Object.keys(res.json.harnesses)).toEqual([...HARNESSES]);
    expect(res.json.harnesses.claude.models[0]).toEqual({ id: "fable", name: "Fable", description: "For your toughest challenges", primary: true });
    expect(res.json.harnesses.codex.efforts).toContain("ultra");
    expect(res.json.harnesses.grok.source).toBe("builtin");
    expect(res.json.updatedAt).toBe(BUILTIN_UPDATED_AT.toISOString());
    expect(res.headers.get("cache-control")).toBe("public, max-age=300");
  });

  it("answers 304 when the client already has this version, and a new ETag once it changes", async () => {
    const h = admin();
    const first = await h.call("GET", "/v1/models");
    const etag = first.headers.get("etag")!;
    expect(etag).toMatch(/^"[0-9a-f]{32}"$/);
    const again = await h.call("GET", "/v1/models", { headers: { "If-None-Match": `W/${etag}` } });
    expect(again.status).toBe(304);
    expect(again.json).toBeNull();

    await h.call("PUT", "/admin/models/grok", { user: "tok-carol", body: { models: GROK_MODELS }, headers: { "Idempotency-Key": "k1" } });
    const changed = await h.call("GET", "/v1/models", { headers: { "If-None-Match": etag } });
    expect(changed.status).toBe(200);
    expect(changed.headers.get("etag")).not.toBe(etag);
  });

  it("serves one harness, and 404s one it does not know", async () => {
    const h = harness();
    const grok = await h.call("GET", "/v1/models/grok");
    expect(grok.status).toBe(200);
    expect(grok.json.harness).toBe("grok");
    expect(grok.json.models).toEqual(BUILTIN_CATALOG.grok.models);
    const nope = await h.call("GET", "/v1/models/gemini");
    expect(nope.status).toBe(404);
    expect(nope.json.error.code).toBe("unknown_harness");
  });

  it("serves no list for a removed harness, even with a stored row for it", async () => {
    const h = harness();
    for (const removed of ["kimi", "deepseek", "cursor", "opencode"]) {
      await h.store.putModelCatalog({ harness: removed, models: '[{"id":"a","name":"A","primary":true}]', efforts: "[]", updatedAt: NOW, updatedBy: CAROL });
    }
    const res = await h.call("GET", "/v1/models");
    expect(res.status).toBe(200);
    expect(Object.keys(res.json.harnesses)).toEqual(["claude", "codex", "grok"]);
    const kimi = await h.call("GET", "/v1/models/kimi");
    expect(kimi.status).toBe(404);
    expect(kimi.json.error.code).toBe("unknown_harness");
  });

  it("falls back to the built-in list when a stored row does not parse", async () => {
    const h = harness();
    await h.store.putModelCatalog({ harness: "grok", models: "not json", efforts: "[]", updatedAt: NOW, updatedBy: CAROL });
    await h.store.putModelCatalog({ harness: "retired", models: "[]", efforts: "[]", updatedAt: NOW, updatedBy: CAROL });
    const res = await h.call("GET", "/v1/models");
    expect(res.json.harnesses.grok.source).toBe("builtin");
    expect(res.json.harnesses.retired).toBeUndefined();
  });
});

describe("operator edits to the catalog", () => {
  it("only an operator may read or change it", async () => {
    const h = admin();
    expect((await h.call("GET", "/admin/models")).status).toBe(401);
    expect((await h.call("GET", "/admin/models", { user: "tok-alice" })).status).toBe(403);
    const put = await h.call("PUT", "/admin/models/grok", { user: "tok-alice", body: { models: GROK_MODELS }, headers: { "Idempotency-Key": "k1" } });
    expect(put.status).toBe(403);
    expect(h.store.modelCatalogs).toHaveLength(0);
  });

  it("replaces one harness's models, keeping its efforts unless given, and audits it", async () => {
    const h = admin();
    const put = await h.call("PUT", "/admin/models/grok", { user: "tok-carol", body: { models: GROK_MODELS }, headers: { "Idempotency-Key": "k1" } });
    expect(put.status).toBe(200);
    expect(put.json.models).toEqual([
      { id: "grok-5", name: "Grok 5", description: "The newest Grok", primary: true },
      { id: "grok-4.7", name: "Grok 4.7", primary: false },
    ]);
    expect(put.json.efforts).toEqual(BUILTIN_CATALOG.grok.efforts);
    expect(put.json.source).toBe("operator");

    const effort = await h.call("PUT", "/admin/models/claude", {
      user: "tok-carol",
      body: { models: [{ id: "opus[1m]", name: "Opus 1M" }], efforts: ["high", "max"] },
      headers: { "Idempotency-Key": "k2" },
    });
    expect(effort.json.efforts).toEqual(["high", "max"]);

    const pub = await h.call("GET", "/v1/models");
    expect(pub.json.harnesses.grok.models[0].id).toBe("grok-5");
    expect(pub.json.harnesses.grok.updatedAt).toBe(NOW.toISOString());
    expect(pub.json.harnesses.codex.source).toBe("builtin");

    const audit = h.store.adminAudit;
    expect(audit.map((a) => a.action).sort()).toEqual(["models.put", "models.put"]);
    expect(audit.every((a) => a.actorUserId === CAROL && a.status === "ok")).toBe(true);
  });

  it("refuses a bad list: duplicates, bad ids, empty lists, unknown keys and bad efforts", async () => {
    const h = admin();
    const bad = [
      { models: [] },
      { models: [{ id: "a", name: "A" }, { id: "a", name: "A again" }] },
      { models: [{ id: "has space", name: "X" }] },
      { models: [{ id: "a", name: "A", colour: "red" }] },
      { models: [{ id: "a", name: "A" }], efforts: ["High"] },
      { models: [{ id: "a", name: "A" }], efforts: ["max", "max"] },
    ];
    for (const [i, body] of bad.entries()) {
      const res = await h.call("PUT", "/admin/models/grok", { user: "tok-carol", body, headers: { "Idempotency-Key": `bad-${i}` } });
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    expect((await h.call("PUT", "/admin/models/gemini", { user: "tok-carol", body: { models: GROK_MODELS }, headers: { "Idempotency-Key": "g" } })).status).toBe(404);
    expect((await h.call("PUT", "/admin/models/grok", { user: "tok-carol", body: { models: GROK_MODELS } })).status).toBe(400);
    expect(h.store.modelCatalogs).toHaveLength(0);
  });

  it("a retried PUT is replayed, not applied twice", async () => {
    const h = admin();
    const send = () => h.call("PUT", "/admin/models/grok", { user: "tok-carol", body: { models: GROK_MODELS }, headers: { "Idempotency-Key": "same" } });
    const first = await send();
    const second = await send();
    expect(second.status).toBe(200);
    expect(second.headers.get("idempotent-replayed")).toBe("true");
    expect(second.json.auditId).toBe(first.json.auditId);
  });

  it("reset drops the operator's list and serves the built-in one again", async () => {
    const h = admin();
    await h.call("PUT", "/admin/models/grok", { user: "tok-carol", body: { models: GROK_MODELS }, headers: { "Idempotency-Key": "k1" } });
    const reset = await h.call("POST", "/admin/models/grok/reset", { user: "tok-carol", headers: { "Idempotency-Key": "r1" } });
    expect(reset.status).toBe(200);
    expect(reset.json.removed).toBe(true);
    expect(reset.json.source).toBe("builtin");
    expect(reset.json.models).toEqual(BUILTIN_CATALOG.grok.models);
    const again = await h.call("POST", "/admin/models/grok/reset", { user: "tok-carol", headers: { "Idempotency-Key": "r2" } });
    expect(again.json.removed).toBe(false);
  });
});
