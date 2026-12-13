import { createApp } from "../src/app";
import { createEarlyIndex } from "../src/early";
import type { Env } from "../src/env";
import { createIdentityResolver } from "../src/identity";
import { takeDownload, type LimiterState, type TakeRequest } from "../src/limiter";

export const NOW = new Date("2026-10-30T12:00:00Z");
export const NOW_S = Math.floor(NOW.getTime() / 1000);
export const AUTH_BASE_URL = "https://auth.test";
export const LINK_SECRET = "test-download-link-secret-0123456789abcdef";
export const BASE = "https://updates.test";

// ---- a fake R2 bucket -------------------------------------------------------

interface StoredObject {
  body: Uint8Array;
  etag: string;
  contentType?: string;
  uploaded: Date;
}

export function fakeBucket(initial: Record<string, string | Uint8Array | { body: string | Uint8Array; contentType?: string }>) {
  const store = new Map<string, StoredObject>();
  let version = 0;
  const put = (key: string, value: string | Uint8Array | { body: string | Uint8Array; contentType?: string }) => {
    const v = typeof value === "string" || value instanceof Uint8Array ? { body: value } : value;
    const body = typeof v.body === "string" ? new TextEncoder().encode(v.body) : v.body;
    version += 1;
    store.set(key, { body, etag: `etag-${version}-${body.length}`, contentType: v.contentType, uploaded: new Date("2026-10-01T09:30:00Z") });
  };
  for (const [k, v] of Object.entries(initial)) put(k, v);

  const calls = { head: 0, get: 0, list: 0 };

  const meta = (key: string, o: StoredObject) => ({
    key,
    size: o.body.length,
    etag: o.etag,
    httpEtag: `"${o.etag}"`,
    uploaded: o.uploaded,
    httpMetadata: { contentType: o.contentType },
    writeHttpMetadata(h: Headers) {
      if (o.contentType) h.set("Content-Type", o.contentType);
    },
  });

  const bucket = {
    async head(key: string) {
      calls.head += 1;
      const o = store.get(key);
      return o ? meta(key, o) : null;
    },
    async get(key: string, opts?: { range?: { offset: number; length: number }; onlyIf?: { etagMatches?: string } }) {
      calls.get += 1;
      const o = store.get(key);
      if (!o) return null;
      if (opts?.onlyIf?.etagMatches && opts.onlyIf.etagMatches !== o.etag) return meta(key, o);
      const bytes = opts?.range ? o.body.slice(opts.range.offset, opts.range.offset + opts.range.length) : o.body;
      return {
        ...meta(key, o),
        body: new Response(bytes).body,
        text: async () => new TextDecoder().decode(bytes),
      };
    },
    async list(opts: { prefix?: string; cursor?: string }) {
      calls.list += 1;
      const objects = [...store.keys()]
        .filter((k) => k.startsWith(opts.prefix ?? ""))
        .map((k) => meta(k, store.get(k)!));
      return { objects, truncated: false };
    },
  };
  return { bucket: bucket as unknown as R2Bucket, put, calls, store };
}

// ---- a fake auth service -----------------------------------------------------

export const USERS: Record<string, { id: string; role: string | null }> = {
  "tok-alice": { id: "aliceAccount0000000000000000001", role: null },
  "tok-bob": { id: "bobAccount000000000000000000002", role: "beta" },
  "tok-staff": { id: "staffAccount0000000000000000003", role: "admin" },
  "tok-staff2": { id: "staffTwoAccount000000000000004", role: "admin" },
};

export const STAFF = "staffAccount0000000000000000003";

export function fakeAuthFetch(opts: { mode?: "ok" | "down" | "http500" } = {}) {
  const calls: { url: string; authorization: string | null }[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const authorization = new Headers(init?.headers).get("authorization");
    calls.push({ url, authorization });
    if (opts.mode === "down") throw new TypeError("fetch failed");
    if (opts.mode === "http500") return new Response("boom", { status: 500 });
    const token = authorization?.replace(/^Bearer /, "") ?? "";
    const user = USERS[token];
    if (!user) return Response.json({ error: "unauthorized" }, { status: 401 });
    return Response.json({
      authenticated: true,
      isSubscribed: true,
      user: { id: user.id, email: `${token}@example.test`, role: user.role },
    });
  }) as typeof fetch;
  return { fetch: fetchImpl, calls };
}

// ---- a fake limiter namespace (the real takeDownload, in memory) --------------

export function fakeLimiter(opts: { broken?: boolean } = {}) {
  const states = new Map<string, LimiterState>();
  const calls: { name: string; req: TakeRequest }[] = [];
  const ns = {
    idFromName: (name: string) => ({ name }),
    get: (id: { name: string }) => ({
      async take(req: TakeRequest) {
        calls.push({ name: id.name, req });
        if (opts.broken) throw new Error("durable object unavailable");
        const { next, result } = takeDownload(states.get(id.name), req);
        states.set(id.name, next);
        return result;
      },
    }),
  };
  return { ns: ns as unknown as Env["DOWNLOAD_LIMITER"], states, calls };
}

// ---- the bucket every test starts from ---------------------------------------

export const INSTALLER = "command-slate/versions/1.4.0/windows/CommandSlateSetup-x64.exe";
export const DMG = "command-slate/versions/1.4.0/macos/CommandSlate-macos-arm64.dmg";
export const EARLY_INSTALLER = "command-slate/versions/1.5.0-beta.1/windows/CommandSlateSetup-x64.exe";
export const VOICE_INSTALLER = "command-voice/versions/0.3.0/windows/CommandVoiceSetup-x64.exe";
export const EARLY_PATH_INSTALLER = "command-slate/early/1.5.0/macos/CommandSlate-macos-arm64.dmg";

/** 1000 bytes whose value is their index mod 251, so any slice is checkable. */
export const INSTALLER_BYTES = Uint8Array.from({ length: 1000 }, (_, i) => i % 251);

export function manifest(key: string, version: string): string {
  return JSON.stringify({ version, url: `https://updates.commandslate.ai/${key}`, sha256: "0".repeat(64), notes: "n" });
}

export const APPCAST = `<?xml version="1.0"?><rss version="2.0"><channel><item><enclosure url="https://updates.commandslate.ai/${DMG}" sparkle:edSignature="sig" length="1000"/></item></channel></rss>`;

export function defaultObjects() {
  return {
    "command-slate/latest-windows.json": { body: manifest(INSTALLER, "1.4.0"), contentType: "application/json" },
    "command-slate/latest-mac.json": { body: manifest(DMG, "1.4.0"), contentType: "application/json" },
    "command-slate/latest-windows-early.json": { body: manifest(EARLY_INSTALLER, "1.5.0-beta.1"), contentType: "application/json" },
    "command-slate/appcast-mac.xml": { body: APPCAST, contentType: "application/xml" },
    "command-voice/latest-windows.json": { body: manifest(VOICE_INSTALLER, "0.3.0"), contentType: "application/json" },
    [INSTALLER]: { body: INSTALLER_BYTES, contentType: "application/vnd.microsoft.portable-executable" },
    [DMG]: INSTALLER_BYTES,
    [EARLY_INSTALLER]: INSTALLER_BYTES,
    [VOICE_INSTALLER]: INSTALLER_BYTES,
    [EARLY_PATH_INSTALLER]: INSTALLER_BYTES,
  };
}

// ---- the harness ---------------------------------------------------------------

export interface HarnessOptions {
  mode?: "observe" | "enforce";
  fetch?: typeof fetch;
  limiter?: ReturnType<typeof fakeLimiter>;
  env?: Partial<Env>;
  objects?: Record<string, string | Uint8Array | { body: string | Uint8Array; contentType?: string }>;
}

export function harness(opts: HarnessOptions = {}) {
  let now = NOW;
  const clock = () => now;
  const auth = fakeAuthFetch();
  const r2 = fakeBucket(opts.objects ?? defaultObjects());
  const limiter = opts.limiter ?? fakeLimiter();
  const events: AnalyticsEngineDataPoint[] = [];

  const env: Env = {
    UPDATES: r2.bucket,
    DOWNLOAD_LIMITER: limiter.ns,
    GATE_EVENTS: { writeDataPoint: (p?: AnalyticsEngineDataPoint) => void events.push(p ?? {}) } as AnalyticsEngineDataset,
    GATE_MODE: opts.mode ?? "enforce",
    PROJECTS: "command-slate,command-voice",
    DOWNLOADS_PER_DAY: "20",
    AUTH_BASE_URL,
    DOWNLOAD_LINK_SECRET: LINK_SECRET,
    ...opts.env,
  };

  const app = createApp({
    now: clock,
    resolveBearer: createIdentityResolver({ fetch: opts.fetch ?? auth.fetch, now: clock }),
    isEarly: createEarlyIndex(clock),
  });

  async function call(path: string, init: { method?: string; headers?: Record<string, string>; user?: string } = {}) {
    const headers: Record<string, string> = { ...init.headers };
    if (init.user) headers.Authorization = `Bearer ${init.user}`;
    const res = await app.fetch(new Request(`${BASE}${path.startsWith("/") ? path : `/${path}`}`, { method: init.method ?? "GET", headers }), env);
    const bytes = new Uint8Array(await res.arrayBuffer());
    const bodyText = new TextDecoder().decode(bytes);
    let json: any = null;
    try {
      json = JSON.parse(bodyText);
    } catch {
      /* not JSON */
    }
    return { status: res.status, headers: res.headers, bytes, text: bodyText, json };
  }

  return {
    call,
    env,
    r2,
    limiter,
    events,
    authCalls: auth.calls,
    setNow: (d: Date) => {
      now = d;
    },
  };
}

/** The verdict column (blob4) of each recorded gate event. */
export function verdicts(events: AnalyticsEngineDataPoint[]): unknown[] {
  return events.map((e) => e.blobs?.[3]);
}
