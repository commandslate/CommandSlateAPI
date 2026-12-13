import { describe, expect, it } from "vitest";
import { MAX_LINK_LIFETIME_SECONDS, linkPayload, signDownloadLink, verifyLink } from "../src/signed-link";
import { BASE, EARLY_INSTALLER, INSTALLER, INSTALLER_BYTES, LINK_SECRET, NOW, NOW_S, STAFF, harness } from "./helpers";

const ALICE = "aliceAccount0000000000000000001";

// Stable installers need no link any more; links now carry staff to early
// builds, so by default these are staff links for EARLY_INSTALLER.
async function link(opts: { path?: string; uid?: string; staff?: boolean; ttl?: number; secret?: string; nowMs?: number } = {}) {
  const url = await signDownloadLink({
    baseUrl: BASE,
    objectPath: opts.path ?? EARLY_INSTALLER,
    uid: opts.uid ?? STAFF,
    secret: opts.secret ?? LINK_SECRET,
    staff: opts.staff ?? true,
    ttlSeconds: opts.ttl,
    nowMs: opts.nowMs ?? NOW.getTime(),
  });
  return url.slice(BASE.length);
}

describe("signed download links (?exp&uid&sig)", () => {
  it("serves the early build for a valid staff link, with no call to the auth service", async () => {
    const { call, authCalls, events } = harness();

    const res = await call(await link());

    expect(res.status).toBe(200);
    expect(res.bytes).toEqual(INSTALLER_BYTES);
    expect(authCalls).toHaveLength(0);
    expect(events[0]?.blobs?.slice(2, 4)).toEqual(["link", "ok"]);
  });

  it("refuses an expired link with 401 link_expired", async () => {
    const { call, setNow } = harness();
    const path = await link({ ttl: 300 });
    setNow(new Date(NOW.getTime() + 300_000)); // exp == now: expired

    const res = await call(path);

    expect(res.status).toBe(401);
    expect(res.json.error.code).toBe("link_expired");
  });

  it("refuses a link that claims to live more than 10 minutes, however well signed", async () => {
    const { call } = harness();

    const res = await call(await link({ ttl: MAX_LINK_LIFETIME_SECONDS + 1 }));
    expect(res.status).toBe(401);
    expect(res.json.error.code).toBe("link_invalid");

    // Exactly the maximum is fine.
    expect((await call(await link({ ttl: MAX_LINK_LIFETIME_SECONDS }))).status).toBe(200);
  });

  it("refuses a tampered link: signature, exp, uid, path, or a staff flag added", async () => {
    const { call } = harness();
    const good = await link({ staff: false, path: "command-slate/early/1.5.0/macos/CommandSlate-macos-arm64.dmg" });
    const u = new URL(good, BASE);
    const sig = u.searchParams.get("sig")!;

    const flipSig = new URL(u);
    flipSig.searchParams.set("sig", (sig[0] === "A" ? "B" : "A") + sig.slice(1));
    const laterExp = new URL(u);
    laterExp.searchParams.set("exp", String(NOW_S + 400));
    const otherUid = new URL(u);
    otherUid.searchParams.set("uid", "mallory000000000000000000000001");
    const otherPath = new URL(u);
    otherPath.pathname = `/${EARLY_INSTALLER}`;
    const addStaff = new URL(u);
    addStaff.searchParams.set("staff", "1");
    const wrongSecret = await link({ secret: "some-other-secret" });

    for (const bad of [flipSig, laterExp, otherUid, otherPath, addStaff].map((x) => x.pathname + x.search).concat(wrongSecret)) {
      const res = await call(bad);
      expect(res.status, bad).toBe(401);
      expect(res.json.error.code, bad).toBe("link_invalid");
    }
  });

  it("refuses malformed parameters without crashing", async () => {
    const { call } = harness();
    for (const q of ["?sig=abc", `?exp=soon&uid=${ALICE}&sig=${"A".repeat(43)}`, `?exp=${NOW_S + 60}&uid=bad%20uid&sig=${"A".repeat(43)}`, `?exp=${NOW_S + 60}&uid=${ALICE}&sig=${"A".repeat(43)}=`]) {
      const res = await call(`/${EARLY_INSTALLER}${q}`);
      expect(res.status, q).toBe(401);
      expect(res.json.error.code, q).toBe("link_invalid");
    }
  });

  it("fails closed (503) when the server has no DOWNLOAD_LINK_SECRET", async () => {
    const { call } = harness({ env: { DOWNLOAD_LINK_SECRET: undefined } });
    const res = await call(await link());
    expect(res.status).toBe(503);
    expect(res.json.error.code).toBe("not_configured");
  });

  it("percent-encoded paths sign the decoded key", async () => {
    const key = "command-slate/early/1.5.0/windows/Command Slate Setup.exe";
    const { call } = harness({ objects: { [key]: "x" } });
    const path = await link({ path: key });
    expect(path).toContain("Command%20Slate%20Setup.exe");
    expect((await call(path)).status).toBe(200);
  });

  it("matches the README's test vectors", async () => {
    // Keep in step with "Test vectors" in the README's Gatekeeper section.
    const secret = "test-download-link-secret-0123456789abcdef";
    const nowMs = Date.UTC(2026, 9, 30, 12, 0, 0);

    expect(linkPayload(INSTALLER, 1793361900, ALICE, false)).toBe(
      "GET\ncommand-slate/versions/1.4.0/windows/CommandSlateSetup-x64.exe\n1793361900\naliceAccount0000000000000000001",
    );
    expect(
      await signDownloadLink({ baseUrl: "https://updates.commandslate.ai", objectPath: INSTALLER, uid: ALICE, secret, nowMs }),
    ).toBe(
      "https://updates.commandslate.ai/command-slate/versions/1.4.0/windows/CommandSlateSetup-x64.exe?exp=1793361900&uid=aliceAccount0000000000000000001&sig=vHkhyOzpQFk7bd0eKnI3P43z7YEPFYzpLyIhITCJMwE",
    );
    expect(
      await signDownloadLink({
        baseUrl: "https://updates.commandslate.ai",
        objectPath: "command-slate/versions/1.5.0-beta.1/windows/CommandSlateSetup-x64.exe",
        uid: ALICE,
        secret,
        staff: true,
        nowMs,
      }),
    ).toBe(
      "https://updates.commandslate.ai/command-slate/versions/1.5.0-beta.1/windows/CommandSlateSetup-x64.exe?exp=1793361900&uid=aliceAccount0000000000000000001&sig=uZKMuH5P-6ZZY0iysykwftZ96VXRPLjaz70btgsWo0Y&staff=1",
    );
    expect(
      await verifyLink(secret, INSTALLER, { exp: "1793361900", uid: ALICE, sig: "vHkhyOzpQFk7bd0eKnI3P43z7YEPFYzpLyIhITCJMwE", staff: false }, nowMs),
    ).toEqual({ ok: true, uid: ALICE, staff: false });
  });
});
