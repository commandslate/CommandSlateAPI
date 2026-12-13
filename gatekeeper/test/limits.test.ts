import { describe, expect, it } from "vitest";
import { signDownloadLink } from "../src/signed-link";
import { BASE, DMG, EARLY_INSTALLER, EARLY_PATH_INSTALLER, INSTALLER, LINK_SECRET, NOW, STAFF, USERS, fakeLimiter, harness } from "./helpers";

/** N distinct early (gated) files, so each first GET is a new download. */
function manyFiles(n: number): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < n; i++) out[`command-slate/early/1.0.${i}/windows/Setup.exe`] = `file ${i}`;
  return out;
}

const staff = { user: "tok-staff" };

describe("per-account daily limit (DOWNLOADS_PER_DAY, a Durable Object per account)", () => {
  it("never charges a stable installer: it is public, with no account to charge", async () => {
    const { call, limiter } = harness({ env: { DOWNLOADS_PER_DAY: "1" } });
    for (let i = 0; i < 3; i++) {
      expect((await call(`/${INSTALLER}`)).status).toBe(200);
      expect((await call(`/${DMG}`, { user: "tok-alice" })).status).toBe(200);
    }
    expect(limiter.calls).toHaveLength(0);
  });

  it("allows 20 gated downloads a day, then answers 429 with Retry-After until midnight UTC", async () => {
    const files = manyFiles(21);
    const { call } = harness({ objects: files });
    const keys = Object.keys(files);

    for (const key of keys.slice(0, 20)) expect((await call(`/${key}`, staff)).status, key).toBe(200);
    const res = await call(`/${keys[20]}`, staff);

    expect(res.status).toBe(429);
    expect(res.json.error.code).toBe("rate_limited");
    expect(res.headers.get("retry-after")).toBe(String(12 * 3600)); // NOW is 12:00 UTC
  });

  it("is per account: another account still downloads", async () => {
    const files = manyFiles(21);
    const { call } = harness({ objects: files, env: { DOWNLOADS_PER_DAY: "1" } });
    const [a, b] = Object.keys(files);
    expect((await call(`/${a}`, staff)).status).toBe(200);
    expect((await call(`/${b}`, staff)).status).toBe(429);
    expect((await call(`/${b}`, { user: "tok-staff2" })).status).toBe(200);
  });

  it("counts a ranged download of one file once, however many Range requests it takes", async () => {
    const { call, limiter } = harness({ env: { DOWNLOADS_PER_DAY: "1" } });

    for (const range of ["bytes=0-99", "bytes=100-499", "bytes=500-", "bytes=0-"]) {
      const res = await call(`/${EARLY_INSTALLER}`, { ...staff, headers: { Range: range } });
      expect(res.status, range).toBe(206);
    }
    // A plain re-download in the same hour is the same download too.
    expect((await call(`/${EARLY_INSTALLER}`, staff)).status).toBe(200);
    expect(limiter.states.get(`account:${USERS["tok-staff"]!.id}`)?.count).toBe(1);

    // A different file is a second download: over the limit of 1.
    expect((await call(`/${EARLY_PATH_INSTALLER}`, staff)).status).toBe(429);
  });

  it("charges the same account whether it uses a link or its login", async () => {
    const { call } = harness({ env: { DOWNLOADS_PER_DAY: "1" } });
    const link = await signDownloadLink({ baseUrl: BASE, objectPath: EARLY_INSTALLER, uid: STAFF, secret: LINK_SECRET, staff: true, nowMs: NOW.getTime() });
    expect((await call(link.slice(BASE.length))).status).toBe(200);
    expect((await call(`/${EARLY_PATH_INSTALLER}`, staff)).status).toBe(429);
  });

  it("does not charge HEAD, 304 or 416", async () => {
    const { call, limiter } = harness();
    const first = await call(`/${EARLY_INSTALLER}`, { ...staff, method: "HEAD" });
    await call(`/${EARLY_INSTALLER}`, { ...staff, headers: { "If-None-Match": first.headers.get("etag")! } });
    await call(`/${EARLY_INSTALLER}`, { ...staff, headers: { Range: "bytes=5000-" } });
    expect(limiter.calls).toHaveLength(0);
  });

  it("resets at midnight UTC", async () => {
    const files = manyFiles(2);
    const { call, setNow } = harness({ objects: files, env: { DOWNLOADS_PER_DAY: "1" } });
    const [a, b] = Object.keys(files);
    expect((await call(`/${a}`, staff)).status).toBe(200);
    expect((await call(`/${b}`, staff)).status).toBe(429);
    setNow(new Date("2026-10-31T00:00:01Z"));
    expect((await call(`/${b}`, staff)).status).toBe(200);
  });

  it("serves the download if the limiter itself is down (the limit is a brake, not the gate)", async () => {
    const { call } = harness({ limiter: fakeLimiter({ broken: true }) });
    expect((await call(`/${EARLY_INSTALLER}`, staff)).status).toBe(200);
  });

  it("defaults to 20 when DOWNLOADS_PER_DAY is unset", async () => {
    const files = manyFiles(21);
    const { call, limiter } = harness({ objects: files, env: { DOWNLOADS_PER_DAY: undefined } });
    await call(`/${Object.keys(files)[0]}`, staff);
    expect(limiter.calls[0]?.req.limit).toBe(20);
  });
});
