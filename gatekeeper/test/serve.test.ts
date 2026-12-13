import { describe, expect, it } from "vitest";
import { DMG, EARLY_INSTALLER, INSTALLER, INSTALLER_BYTES, harness } from "./helpers";

const alice = { user: "tok-alice" };

// The streaming rules are the same for public and gated installers; most of
// these use the public stable INSTALLER (alice's token rides along unchecked).
describe("streaming installers: Range, ETag, 304 and the cache headers", () => {
  it("serves the whole file byte-for-byte with ETag, Content-Length and Accept-Ranges", async () => {
    const { call } = harness();
    const res = await call(`/${INSTALLER}`, alice);

    expect(res.status).toBe(200);
    expect(res.bytes).toEqual(INSTALLER_BYTES);
    expect(res.headers.get("content-length")).toBe("1000");
    expect(res.headers.get("accept-ranges")).toBe("bytes");
    expect(res.headers.get("etag")).toMatch(/^".+"$/);
    expect(res.headers.get("last-modified")).toBe("Thu, 01 Oct 2026 09:30:00 GMT");
    expect(res.headers.get("content-type")).toBe("application/vnd.microsoft.portable-executable");
  });

  it("marks every gated (early) response private, no-store, and stable installers public", async () => {
    const { call } = harness();
    const staff = { user: "tok-staff" };
    for (const init of [staff, { ...staff, headers: { Range: "bytes=0-9" } }, { ...staff, method: "HEAD" }]) {
      const res = await call(`/${EARLY_INSTALLER}`, init);
      expect(res.headers.get("cache-control")).toBe("private, no-store, no-transform");
    }
    // Denials too.
    expect((await call(`/${EARLY_INSTALLER}`)).headers.get("cache-control")).toBe("private, no-store");

    for (const init of [{}, { headers: { Range: "bytes=0-9" } }, { method: "HEAD" }]) {
      const res = await call(`/${INSTALLER}`, init);
      expect(res.headers.get("cache-control")).toBe("public, max-age=60, no-transform");
    }
  });

  it("falls back to a Content-Type from the extension when the object has none", async () => {
    const { call } = harness();
    const res = await call(`/${DMG}`, alice);
    expect(res.headers.get("content-type")).toBe("application/x-apple-diskimage");
  });

  it("answers a byte range with 206 and Content-Range", async () => {
    const { call } = harness();
    const res = await call(`/${INSTALLER}`, { ...alice, headers: { Range: "bytes=100-199" } });

    expect(res.status).toBe(206);
    expect(res.headers.get("content-range")).toBe("bytes 100-199/1000");
    expect(res.headers.get("content-length")).toBe("100");
    expect(res.bytes).toEqual(INSTALLER_BYTES.slice(100, 200));
  });

  it("handles open-ended, suffix and over-long ranges", async () => {
    const { call } = harness();
    const open = await call(`/${INSTALLER}`, { ...alice, headers: { Range: "bytes=990-" } });
    expect(open.headers.get("content-range")).toBe("bytes 990-999/1000");
    expect(open.bytes).toEqual(INSTALLER_BYTES.slice(990));

    const suffix = await call(`/${INSTALLER}`, { ...alice, headers: { Range: "bytes=-10" } });
    expect(suffix.headers.get("content-range")).toBe("bytes 990-999/1000");

    const long = await call(`/${INSTALLER}`, { ...alice, headers: { Range: "bytes=900-5000" } });
    expect(long.headers.get("content-range")).toBe("bytes 900-999/1000");
    expect(long.bytes.length).toBe(100);
  });

  it("resumed pieces reassemble into the identical file", async () => {
    const { call } = harness();
    const parts = [];
    for (const r of ["bytes=0-333", "bytes=334-666", "bytes=667-"]) {
      parts.push((await call(`/${INSTALLER}`, { ...alice, headers: { Range: r } })).bytes);
    }
    const joined = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) {
      joined.set(p, at);
      at += p.length;
    }
    expect(joined).toEqual(INSTALLER_BYTES);
  });

  it("answers 416 for a range past the end", async () => {
    const { call } = harness();
    const res = await call(`/${INSTALLER}`, { ...alice, headers: { Range: "bytes=1000-" } });
    expect(res.status).toBe(416);
    expect(res.headers.get("content-range")).toBe("bytes */1000");
  });

  it("ignores ranges it does not do (several ranges, other units) and serves the whole file", async () => {
    const { call } = harness();
    for (const Range of ["bytes=0-1,5-6", "items=0-1", "bytes=9-3"]) {
      const res = await call(`/${INSTALLER}`, { ...alice, headers: { Range } });
      expect(res.status, Range).toBe(200);
      expect(res.bytes.length).toBe(1000);
    }
  });

  it("honours If-Range: a stale ETag gets the whole new file, not a spliced range", async () => {
    const { call } = harness();
    const etag = (await call(`/${INSTALLER}`, { ...alice, method: "HEAD" })).headers.get("etag")!;

    const same = await call(`/${INSTALLER}`, { ...alice, headers: { Range: "bytes=10-19", "If-Range": etag } });
    expect(same.status).toBe(206);

    const stale = await call(`/${INSTALLER}`, { ...alice, headers: { Range: "bytes=10-19", "If-Range": '"old"' } });
    expect(stale.status).toBe(200);
    expect(stale.bytes.length).toBe(1000);
  });

  it("answers If-None-Match and If-Modified-Since with 304", async () => {
    const { call } = harness();
    const first = await call(`/${INSTALLER}`, alice);

    const inm = await call(`/${INSTALLER}`, { ...alice, headers: { "If-None-Match": `W/${first.headers.get("etag")}` } });
    expect(inm.status).toBe(304);
    expect(inm.bytes.length).toBe(0);

    const ims = await call(`/${INSTALLER}`, { ...alice, headers: { "If-Modified-Since": first.headers.get("last-modified")! } });
    expect(ims.status).toBe(304);
  });

  it("refuses to splice versions: an object replaced between HEAD and GET is a 503, not mixed bytes", async () => {
    const { call, r2 } = harness();
    const realHead = r2.bucket.head.bind(r2.bucket);
    (r2.bucket as unknown as { head: typeof realHead }).head = async (key: string) => {
      const h = await realHead(key);
      r2.put(INSTALLER, "a different build");
      return h;
    };
    const res = await call(`/${INSTALLER}`, alice);
    expect(res.status).toBe(503);
  });

  it("404s a gated object that does not exist, but only after the key is checked", async () => {
    const { call } = harness();
    expect((await call("/command-slate/early/9.9.9/windows/nope.exe")).status).toBe(401);
    expect((await call("/command-slate/early/9.9.9/windows/nope.exe", { user: "tok-staff" })).status).toBe(404);
  });

  it("404s the root and malformed paths", async () => {
    const { call } = harness();
    expect((await call("/")).status).toBe(404);
    expect((await call("/command-slate/%E0%A4%A")).status).toBe(404);
    expect((await call("/command-slate//x.exe")).status).toBe(404);
  });
});

describe("denials", () => {
  it("are JSON for the app, naming commandslate.ai/download", async () => {
    const { call } = harness();
    const res = await call(`/${EARLY_INSTALLER}`, { headers: { Accept: "application/json" } });
    expect(res.status).toBe(401);
    expect(res.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(res.json).toEqual({
      error: {
        code: "sign_in_required",
        message: expect.stringContaining("commandslate.ai/download"),
        signInUrl: "https://commandslate.ai/download",
      },
    });
  });

  it("are a short page with a sign-in link for a browser", async () => {
    const { call } = harness();
    const res = await call(`/${EARLY_INSTALLER}`, { headers: { Accept: "text/html,application/xhtml+xml,*/*;q=0.8" } });
    expect(res.status).toBe(401);
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(res.text).toContain('<a href="https://commandslate.ai/download">');
  });

  it("use SIGN_IN_URL when set", async () => {
    const { call } = harness({ env: { SIGN_IN_URL: "https://staging.commandslate.ai/download" } });
    expect((await call(`/${EARLY_INSTALLER}`)).json.error.signInUrl).toBe("https://staging.commandslate.ai/download");
  });
});
