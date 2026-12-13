import { describe, expect, it } from "vitest";
import { AUTH_BASE_URL, EARLY_INSTALLER, INSTALLER, INSTALLER_BYTES, NOW, fakeAuthFetch, harness } from "./helpers";

// Stable installers need no key (public.test.ts), so the login is exercised on
// an early build, which still needs a staff account.
describe("the app's login: Authorization: Bearer <token>", () => {
  it("serves an early build to a staff account, asking /me with the caller's token", async () => {
    const { call, authCalls, events } = harness();

    const res = await call(`/${EARLY_INSTALLER}`, { user: "tok-staff" });

    expect(res.status).toBe(200);
    expect(res.bytes).toEqual(INSTALLER_BYTES);
    expect(authCalls).toEqual([{ url: `${AUTH_BASE_URL}/me`, authorization: "Bearer tok-staff" }]);
    expect(events[0]?.blobs?.slice(2, 5)).toEqual(["bearer", "ok", "early"]);
  });

  it("refuses a token the auth service says no to (401, pointing at commandslate.ai/download)", async () => {
    const { call } = harness();

    const res = await call(`/${EARLY_INSTALLER}`, { user: "tok-nobody" });

    expect(res.status).toBe(401);
    expect(res.json.error.code).toBe("sign_in_required");
    expect(res.json.error.signInUrl).toBe("https://commandslate.ai/download");
    expect(res.headers.get("www-authenticate")).toContain("Bearer");
  });

  it("refuses an early build with no key at all (401) without asking the auth service", async () => {
    const { call, authCalls } = harness();
    const res = await call(`/${EARLY_INSTALLER}`);
    expect(res.status).toBe(401);
    expect(res.json.error.code).toBe("sign_in_required");
    expect(authCalls).toHaveLength(0);
  });

  it("does not check a token sent for a stable installer: it is public anyway", async () => {
    const { call, authCalls } = harness({ fetch: fakeAuthFetch({ mode: "down" }).fetch });
    for (const user of ["tok-alice", "tok-nobody"]) {
      expect((await call(`/${INSTALLER}`, { user })).status, user).toBe(200);
    }
    expect(authCalls).toHaveLength(0);
  });

  it("fails closed with 503 when the auth service is unreachable or erroring", async () => {
    for (const mode of ["down", "http500"] as const) {
      const { call } = harness({ fetch: fakeAuthFetch({ mode }).fetch });
      const res = await call(`/${EARLY_INSTALLER}`, { user: "tok-staff" });
      expect(res.status, mode).toBe(503);
      expect(res.json.error.code, mode).toBe("auth_unavailable");
      expect(res.headers.get("retry-after")).toBe("30");
    }
  });

  it("caches a 'yes' for about 30 seconds, and never caches a 'no'", async () => {
    const { call, authCalls, setNow } = harness();

    await call(`/${EARLY_INSTALLER}`, { user: "tok-staff" });
    await call(`/${EARLY_INSTALLER}`, { user: "tok-staff" });
    expect(authCalls).toHaveLength(1);

    setNow(new Date(NOW.getTime() + 31_000));
    await call(`/${EARLY_INSTALLER}`, { user: "tok-staff" });
    expect(authCalls).toHaveLength(2);

    await call(`/${EARLY_INSTALLER}`, { user: "tok-nobody" });
    await call(`/${EARLY_INSTALLER}`, { user: "tok-nobody" });
    expect(authCalls).toHaveLength(4);
  });

  it("a good token rescues a bad link sent beside it", async () => {
    const { call } = harness();
    const res = await call(`/${EARLY_INSTALLER}?exp=1&uid=x&sig=${"A".repeat(43)}`, { user: "tok-staff" });
    expect(res.status).toBe(200);
  });
});
