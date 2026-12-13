import { describe, expect, it } from "vitest";
import { EARLY_INSTALLER, INSTALLER, INSTALLER_BYTES, USERS, fakeAuthFetch, harness, verdicts } from "./helpers";

describe("GATE_MODE: observe serves and records, enforce applies the rules", () => {
  it("both modes serve a stable installer to anyone and record it (account null, key none)", async () => {
    for (const mode of ["observe", "enforce"] as const) {
      const { call, events, authCalls } = harness({ mode });

      const res = await call(`/${INSTALLER}`);

      expect(res.status, mode).toBe(200);
      expect(res.bytes).toEqual(INSTALLER_BYTES);
      expect(authCalls).toHaveLength(0);
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        indexes: ["anon"],
        blobs: ["command-slate", mode, "none", "ok", "stable", "windows", "start", INSTALLER],
        doubles: [1, 200, 1000],
      });
    }
  });

  it("observe serves a keyless early build, and records it as unauthorised", async () => {
    const { call, events } = harness({ mode: "observe" });

    const res = await call(`/${EARLY_INSTALLER}`);

    expect(res.status).toBe(200);
    expect(res.bytes).toEqual(INSTALLER_BYTES);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      indexes: ["anon"],
      blobs: ["command-slate", "observe", "none", "missing", "early", "windows", "start", EARLY_INSTALLER],
      doubles: [1, 200, 1000],
    });
  });

  it("observe records a valid login as authorised, with a hashed account id and no token", async () => {
    const { call, events } = harness({ mode: "observe" });

    await call(`/${EARLY_INSTALLER}`, { user: "tok-staff" });

    const e = events[0]!;
    expect(e.blobs?.slice(2, 4)).toEqual(["bearer", "ok"]);
    expect(e.indexes?.[0]).toMatch(/^[0-9a-f]{16}$/);
    const recorded = JSON.stringify(e);
    expect(recorded).not.toContain("tok-staff");
    expect(recorded).not.toContain(USERS["tok-staff"]!.id);
    expect(recorded).not.toContain("@example.test");
  });

  it("observe serves even what enforce would refuse, and says why it would have", async () => {
    const { call, events } = harness({ mode: "observe", fetch: fakeAuthFetch({ mode: "down" }).fetch });

    expect((await call(`/${EARLY_INSTALLER}`, { user: "tok-staff" })).status).toBe(200);
    expect((await call(`/${EARLY_INSTALLER}?exp=1&uid=x&sig=${"A".repeat(43)}`)).status).toBe(200);
    expect((await call(`/${EARLY_INSTALLER}`)).status).toBe(200);

    expect(verdicts(events)).toEqual(["auth_unavailable", "link_invalid", "missing"]);
  });

  it("observe records a would-be 429 but still serves", async () => {
    const { call, events } = harness({
      mode: "observe",
      env: { DOWNLOADS_PER_DAY: "1" },
      objects: { "command-slate/early/1/a.exe": "a", "command-slate/early/1/b.exe": "b" },
    });
    await call("/command-slate/early/1/a.exe", { user: "tok-staff" });
    const res = await call("/command-slate/early/1/b.exe", { user: "tok-staff" });
    expect(res.status).toBe(200);
    expect(verdicts(events)).toEqual(["ok", "rate_limited"]);
  });

  it("enforce refuses the same keyless early build and records the refusal", async () => {
    const { call, events } = harness({ mode: "enforce" });
    const res = await call(`/${EARLY_INSTALLER}`);
    expect(res.status).toBe(401);
    expect(events[0]).toMatchObject({
      blobs: ["command-slate", "enforce", "none", "missing", "early", "windows", "start", EARLY_INSTALLER],
      doubles: [1, 401, 0],
    });
  });

  it("anything but exactly 'observe' enforces, unset included", async () => {
    for (const GATE_MODE of [undefined, "", "enforce", "Observe", "obsrve"]) {
      const { call } = harness({ env: { GATE_MODE } });
      expect((await call(`/${EARLY_INSTALLER}`)).status, String(GATE_MODE)).toBe(401);
    }
  });

  it("records ranged continuations apart from download starts", async () => {
    const { call, events } = harness({ mode: "observe" });
    await call(`/${INSTALLER}`, { headers: { Range: "bytes=0-9" } });
    await call(`/${INSTALLER}`, { headers: { Range: "bytes=10-" } });
    await call(`/${INSTALLER}`, { method: "HEAD" });
    expect(events.map((e) => e.blobs?.[6])).toEqual(["start", "continuation", "head"]);
  });

  it("works without the Analytics Engine binding (structured logs only)", async () => {
    const { call } = harness({ mode: "observe", env: { GATE_EVENTS: undefined } });
    expect((await call(`/${INSTALLER}`)).status).toBe(200);
    expect((await call(`/${EARLY_INSTALLER}`)).status).toBe(200);
  });
});
