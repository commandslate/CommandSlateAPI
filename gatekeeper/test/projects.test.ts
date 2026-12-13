import { describe, expect, it } from "vitest";
import { INSTALLER, VOICE_INSTALLER, harness } from "./helpers";

describe("both projects, one set of rules", () => {
  it("serves command-voice stable installers to anyone, exactly as command-slate's", async () => {
    const { call, events } = harness();

    expect((await call(`/${VOICE_INSTALLER}`)).status).toBe(200);
    expect((await call(`/${INSTALLER}`)).status).toBe(200);

    expect(events.map((e) => e.blobs?.[0])).toEqual(["command-voice", "command-slate"]);
  });

  it("applies the early rule per project: a command-voice early pointer gates its own installer", async () => {
    const early = "command-voice/versions/0.4.0-beta/windows/CommandVoiceSetup-x64.exe";
    const { call } = harness({
      objects: {
        "command-voice/latest-windows-early.json": JSON.stringify({ url: `https://updates.commandslate.ai/${early}` }),
        [early]: "x",
      },
    });
    expect((await call(`/${early}`, { user: "tok-alice" })).status).toBe(403);
    expect((await call(`/${early}`, { user: "tok-staff" })).status).toBe(200);
  });

  it("gates objects outside every configured project too, and keeps their pointers private", async () => {
    const { call } = harness({ objects: { "other/latest-windows.json": "{}", "other/file.zip": "x" } });
    expect((await call("/other/file.zip")).status).toBe(401);
    // Pointers are only public under a configured project prefix.
    expect((await call("/other/latest-windows.json")).status).toBe(401);
  });

  it("takes the project list from PROJECTS", async () => {
    const { call } = harness({ env: { PROJECTS: "command-slate" } });
    // command-voice is no longer a project, so its pointer is no longer public.
    expect((await call("/command-voice/latest-windows.json")).status).toBe(401);
    expect((await call("/command-slate/latest-windows.json")).status).toBe(200);
  });
});
