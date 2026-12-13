import { describe, expect, it } from "vitest";
import { APPCAST, DMG, EARLY_INSTALLER, INSTALLER, INSTALLER_BYTES, VOICE_INSTALLER, harness, manifest } from "./helpers";

describe("stable installers: served to anyone, no key and no limit", () => {
  it("serves the installer the stable pointer names with no key, a public cache header and no auth call", async () => {
    const { call, authCalls, limiter } = harness({ mode: "enforce" });

    for (const key of [INSTALLER, DMG, VOICE_INSTALLER]) {
      const res = await call(`/${key}`);
      expect(res.status, key).toBe(200);
      expect(res.bytes).toEqual(INSTALLER_BYTES);
      expect(res.headers.get("cache-control"), key).toBe("public, max-age=60, no-transform");
    }
    expect(authCalls).toHaveLength(0);
    expect(limiter.calls).toHaveLength(0);
  });

  it("serves an older version no pointer names any more (the previous release stays downloadable)", async () => {
    const old = "command-slate/versions/1.3.9/macos/CommandSlate-macos-arm64.dmg";
    const { call } = harness({ objects: { "command-slate/latest-mac.json": manifest(DMG, "1.4.0"), [old]: "old dmg" } });
    expect((await call(`/${old}`)).status).toBe(200);
  });

  it("answers HEAD (curl -I) with 200 and no key", async () => {
    const { call } = harness();
    const res = await call(`/${DMG}`, { method: "HEAD" });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-length")).toBe("1000");
    expect(res.bytes.length).toBe(0);
  });

  it("still refuses an early installer without a staff key, and serves it with one", async () => {
    const { call } = harness();
    expect((await call(`/${EARLY_INSTALLER}`)).status).toBe(401);
    expect((await call(`/${EARLY_INSTALLER}`, { user: "tok-alice" })).status).toBe(403);
    expect((await call(`/${EARLY_INSTALLER}`, { user: "tok-staff" })).status).toBe(200);
  });

  it("404s a stable-looking installer that does not exist, without asking for a key", async () => {
    const { call } = harness();
    expect((await call("/command-slate/versions/9.9.9/windows/nope.exe")).status).toBe(404);
  });
});

describe("public update pointers: served to anyone, as today", () => {
  it("serves latest-windows.json with no key, same body, JSON type, ETag and a short cache", async () => {
    const { call, authCalls, events } = harness({ mode: "enforce" });

    const res = await call("/command-slate/latest-windows.json");

    expect(res.status).toBe(200);
    expect(res.text).toBe(manifest(INSTALLER, "1.4.0"));
    expect(res.headers.get("content-type")).toBe("application/json");
    expect(res.headers.get("etag")).toMatch(/^"etag-\d+-\d+"$/);
    expect(res.headers.get("cache-control")).toBe("public, max-age=60");
    expect(res.headers.get("content-length")).toBe(String(res.bytes.length));
    // Never asks anyone, never recorded as a gated request.
    expect(authCalls).toHaveLength(0);
    expect(events).toHaveLength(0);
  });

  it("serves every latest-*.json, the early pointer and the Sparkle appcast", async () => {
    const { call } = harness({ mode: "enforce" });

    for (const path of [
      "/command-slate/latest-mac.json",
      "/command-slate/latest-windows-early.json",
      "/command-voice/latest-windows.json",
    ]) {
      const res = await call(path);
      expect(res.status, path).toBe(200);
      expect(res.headers.get("content-type"), path).toBe("application/json");
    }
    const appcast = await call("/command-slate/appcast-mac.xml");
    expect(appcast.status).toBe(200);
    expect(appcast.text).toBe(APPCAST);
    expect(appcast.headers.get("content-type")).toBe("application/xml");
    expect(JSON.parse((await call("/command-slate/latest-mac.json")).text).url).toContain(DMG);
    expect(JSON.parse((await call("/command-voice/latest-windows.json")).text).url).toContain(VOICE_INSTALLER);
  });

  it("answers If-None-Match with 304 and no body", async () => {
    const { call } = harness();
    const first = await call("/command-slate/latest-windows.json");
    const etag = first.headers.get("etag")!;

    const res = await call("/command-slate/latest-windows.json", { headers: { "If-None-Match": etag } });

    expect(res.status).toBe(304);
    expect(res.bytes.length).toBe(0);
    expect(res.headers.get("etag")).toBe(etag);
    expect(res.headers.get("cache-control")).toBe("public, max-age=60");
  });

  it("a changed manifest gets a new ETag, so the app sees the new release", async () => {
    const { call, r2 } = harness();
    const before = await call("/command-slate/latest-windows.json");
    r2.put("command-slate/latest-windows.json", { body: manifest(INSTALLER, "1.4.1"), contentType: "application/json" });

    const res = await call("/command-slate/latest-windows.json", {
      headers: { "If-None-Match": before.headers.get("etag")! },
    });

    expect(res.status).toBe(200);
    expect(JSON.parse(res.text).version).toBe("1.4.1");
  });

  it("answers HEAD with the headers and no body", async () => {
    const { call } = harness();
    const res = await call("/command-slate/latest-windows.json", { method: "HEAD" });
    expect(res.status).toBe(200);
    expect(res.bytes.length).toBe(0);
    expect(Number(res.headers.get("content-length"))).toBeGreaterThan(0);
  });

  it("404s a pointer that does not exist (command-voice has no mac build)", async () => {
    const { call } = harness();
    expect((await call("/command-voice/latest-mac.json")).status).toBe(404);
  });

  it("treats a latest-*.json below the project root as an ordinary object, not a pointer", async () => {
    const { call } = harness({
      objects: { "command-slate/builds/latest-windows.json": "{}", "command-slate/versions/1.4.0/latest-windows.json": "{}" },
    });
    // Outside versions/: gated.
    expect((await call("/command-slate/builds/latest-windows.json")).status).toBe(401);
    // Under versions/: an installer-area file, so the installer rules, not the pointer ones.
    const res = await call("/command-slate/versions/1.4.0/latest-windows.json");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("public, max-age=60, no-transform");
  });

  it("refuses methods other than GET and HEAD on a stable installer too", async () => {
    const { call } = harness();
    expect((await call(`/${INSTALLER}`, { method: "POST" })).status).toBe(405);
  });

  it("refuses methods other than GET and HEAD", async () => {
    const { call } = harness();
    const res = await call("/command-slate/latest-windows.json", { method: "POST" });
    expect(res.status).toBe(405);
    expect(res.headers.get("allow")).toBe("GET, HEAD");
  });
});
