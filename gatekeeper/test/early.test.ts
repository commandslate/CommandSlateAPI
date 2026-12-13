import { describe, expect, it } from "vitest";
import { signDownloadLink } from "../src/signed-link";
import { BASE, EARLY_INSTALLER, EARLY_PATH_INSTALLER, INSTALLER, LINK_SECRET, NOW, harness, manifest } from "./helpers";

const linkFor = async (path: string, staff: boolean) =>
  (await signDownloadLink({ baseUrl: BASE, objectPath: path, uid: "staffAccount0000000000000000003", secret: LINK_SECRET, staff, nowMs: NOW.getTime() })).slice(BASE.length);

describe("early builds: staff accounts only", () => {
  it("serves an installer named only by latest-*-early.json to a staff token", async () => {
    const { call, events } = harness();
    const res = await call(`/${EARLY_INSTALLER}`, { user: "tok-staff" });
    expect(res.status).toBe(200);
    expect(events[0]?.blobs?.[4]).toBe("early");
  });

  it("refuses it to a signed-in account that is not staff, saying why (403, not bare)", async () => {
    const { call } = harness();
    for (const user of ["tok-alice", "tok-bob"]) {
      const res = await call(`/${EARLY_INSTALLER}`, { user });
      expect(res.status, user).toBe(403);
      expect(res.json.error.code).toBe("staff_only");
      expect(res.json.error.message).toMatch(/staff/);
    }
  });

  it("refuses it to an anonymous caller with the ordinary 401", async () => {
    const { call } = harness();
    expect((await call(`/${EARLY_INSTALLER}`)).status).toBe(401);
  });

  it("needs the staff flag inside a signed link", async () => {
    const { call } = harness();
    expect((await call(await linkFor(EARLY_INSTALLER, true))).status).toBe(200);
    const res = await call(await linkFor(EARLY_INSTALLER, false));
    expect(res.status).toBe(403);
    expect(res.json.error.code).toBe("staff_only");
  });

  it("treats any path with an 'early' directory as early", async () => {
    const { call } = harness();
    expect((await call(`/${EARLY_PATH_INSTALLER}`, { user: "tok-alice" })).status).toBe(403);
    expect((await call(`/${EARLY_PATH_INSTALLER}`, { user: "tok-staff" })).status).toBe(200);
  });

  it("opens an early build to everyone once a stable pointer names it (after the minute's cache)", async () => {
    const { call, r2, setNow } = harness();
    expect((await call(`/${EARLY_INSTALLER}`, { user: "tok-alice" })).status).toBe(403);

    r2.put("command-slate/latest-windows.json", { body: manifest(EARLY_INSTALLER, "1.5.0"), contentType: "application/json" });
    setNow(new Date(NOW.getTime() + 61_000));

    expect((await call(`/${EARLY_INSTALLER}`, { user: "tok-alice" })).status).toBe(200);
  });

  it("stable installers are not early: anyone gets them, signed in or not, staff too", async () => {
    const { call, events } = harness();
    expect((await call(`/${INSTALLER}`)).status).toBe(200);
    expect((await call(`/${INSTALLER}`, { user: "tok-alice" })).status).toBe(200);
    expect((await call(`/${INSTALLER}`, { user: "tok-staff" })).status).toBe(200);
    expect(events.map((e) => e.blobs?.[4])).toEqual(["stable", "stable", "stable"]);
  });

  it("reads the pointers once a minute per isolate, not per request", async () => {
    const { call, r2 } = harness();
    await call(`/${INSTALLER}`, { user: "tok-alice" });
    const lists = r2.calls.list;
    await call(`/${INSTALLER}`, { user: "tok-alice" });
    await call(`/${EARLY_INSTALLER}`, { user: "tok-staff" });
    expect(r2.calls.list).toBe(lists);
  });

  it("fails closed (503) for a non-staff caller when the pointers cannot be read", async () => {
    const { call, r2 } = harness();
    (r2.bucket as unknown as { list: () => Promise<never> }).list = async () => {
      throw new Error("R2 down");
    };
    // The channel is unknown, so even a would-be stable installer is not served
    // without staff; signed in or not, the answer is "try again", never "sign in".
    for (const init of [{ user: "tok-alice" }, {}, { user: "tok-nobody" }]) {
      const res = await call(`/${INSTALLER}`, init);
      expect(res.status, JSON.stringify(init)).toBe(503);
      expect(res.json.error.code).toBe("unavailable");
    }
    // Staff may have anything, so the unknown channel does not stop them.
    expect((await call(`/${INSTALLER}`, { user: "tok-staff" })).status).toBe(200);
  });
});
