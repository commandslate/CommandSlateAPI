import { deny, type DenyCode } from "./deny";
import type { IsEarly } from "./early";
import { downloadsPerDay, gateMode, projects, signInUrl, type Env } from "./env";
import { accountHash, recordEvent, type GateEvent } from "./events";
import { bearerToken, isStaff, type ResolveBearer } from "./identity";
import type { TakeResult } from "./limiter";
import { linkParams, verifyLink } from "./signed-link";
import { classify, objectKey, platformOf } from "./paths";
import { planServe, sendPlan } from "./serve";

/** Update pointers: short, shared cache, so a new release reaches everyone within a minute. */
export const PUBLIC_CACHE_CONTROL = "public, max-age=60";
/**
 * Stable installers: public like the pointers, and no-transform so nothing
 * between R2 and the client recompresses them (the bytes served are the bytes
 * the signatures and SHA-256 were made over).
 */
export const PUBLIC_INSTALLER_CACHE_CONTROL = "public, max-age=60, no-transform";
/**
 * Installers: never stored by a browser cache or the edge for anyone else,
 * and no-transform so nothing between R2 and the client recompresses them:
 * the bytes served are the bytes the signatures and SHA-256 were made over.
 */
export const GATED_CACHE_CONTROL = "private, no-store, no-transform";

export interface AppDeps {
  now: () => Date;
  resolveBearer: ResolveBearer;
  isEarly: IsEarly;
}

type KeyType = "link" | "bearer" | "none";

interface Authorisation {
  keyType: KeyType;
  /** "ok", or why the request is not authorised. */
  verdict: string;
  accountId: string | null;
  staff: boolean;
}

export function createApp(deps: AppDeps) {
  return {
    async fetch(request: Request, env: Env): Promise<Response> {
      try {
        return await handle(request, env, deps);
      } catch (err) {
        console.error("gatekeeper: unhandled", err instanceof Error ? `${err.name}: ${err.message}` : String(err));
        return text(500, "Internal error.");
      }
    },
  };
}

async function handle(request: Request, env: Env, deps: AppDeps): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return text(405, "Method not allowed.", { Allow: "GET, HEAD" });
  }
  const url = new URL(request.url);
  const key = objectKey(url.pathname);
  if (!key) return text(404, "Not found.");

  const cls = classify(key, projects(env));
  if (cls.kind === "public") {
    const plan = await planServe(env.UPDATES, key, request);
    if (plan.kind === "not_found") return text(404, "Not found.", { "Cache-Control": "public, max-age=60" });
    return sendPlan(env.UPDATES, key, plan, PUBLIC_CACHE_CONTROL);
  }

  // ---- installers and gated objects --------------------------------------
  const mode = gateMode(env);
  const nowMs = deps.now().getTime();

  // The early check runs first, so an early build is never mistaken for a
  // public stable installer. If the pointers cannot be read the channel is
  // unknown, and the object is treated as gated.
  let channel: "stable" | "early" = "stable";
  let channelUnknown = false;
  try {
    if (await deps.isEarly(env.UPDATES, cls.project, key)) channel = "early";
  } catch (err) {
    console.error("gatekeeper: early pointers unreadable", err instanceof Error ? err.message : String(err));
    channelUnknown = true;
  }

  const event: GateEvent = {
    accountHash: null,
    project: cls.project,
    mode,
    key: "none",
    verdict: "ok",
    channel,
    platform: platformOf(key),
    kind: requestKind(request),
    objectKey: key,
    status: 0,
    bytes: 0,
  };
  const finish = (res: Response): Response => {
    event.status = res.status;
    event.bytes = request.method === "GET" ? Number(res.headers.get("content-length") ?? 0) : 0;
    if (res.status >= 300) event.bytes = 0;
    recordEvent(env.GATE_EVENTS, event);
    return res;
  };

  // ---- a stable installer: anyone, no key, no limit ----------------------
  // Still recorded (account null, key "none") so download counts survive.
  if (cls.kind === "installer" && channel === "stable" && !channelUnknown) {
    const plan = await planServe(env.UPDATES, key, request);
    if (plan.kind === "not_found") return finish(text(404, "Not found.", { "Cache-Control": "no-store" }));
    return finish(await sendPlan(env.UPDATES, key, plan, PUBLIC_INSTALLER_CACHE_CONTROL));
  }

  // ---- gated: early builds and anything outside versions/ ----------------
  const auth = await authorise(request, url, key, env, deps, nowMs);
  // Unknown channel: only a staff key is known to be enough. An installer may
  // well be stable (no key needed), so anyone else is told to retry, not to sign in.
  if (channelUnknown && !(auth.verdict === "ok" && auth.staff) && (auth.verdict === "ok" || cls.kind === "installer")) {
    auth.verdict = "early_unknown";
  }
  if (channel === "early" && auth.verdict === "ok" && !auth.staff) auth.verdict = "not_staff";
  event.accountHash = auth.accountId ? await accountHash(auth.accountId) : null;
  event.key = auth.keyType;
  event.verdict = auth.verdict;

  if (mode === "enforce" && auth.verdict !== "ok") {
    return finish(denyFor(request, auth.verdict, env));
  }

  const plan = await planServe(env.UPDATES, key, request);
  if (plan.kind === "not_found") {
    return finish(text(404, "Not found.", { "Cache-Control": "private, no-store" }));
  }

  // Only a response that carries bytes is charged; HEAD, 304 and 416 are free.
  if (plan.kind === "body" && auth.verdict === "ok" && auth.accountId) {
    const taken = await takeDownload(env, auth.accountId, `${key}\n${plan.head.etag}`, nowMs);
    if (taken && !taken.allowed) {
      event.verdict = "rate_limited";
      if (mode === "enforce") {
        const retryAfter = Math.max(1, Math.ceil((taken.resetAtMs - nowMs) / 1000));
        return finish(deny(request, 429, "rate_limited", signInUrl(env), { "Retry-After": String(retryAfter) }));
      }
    }
  }

  return finish(await sendPlan(env.UPDATES, key, plan, GATED_CACHE_CONTROL));
}

/**
 * Which key the request carries and whether it holds. A signed link is
 * checked first (no network); if it fails and the request also carries a
 * bearer token, the token gets its chance. In observe mode the same checks run,
 * so the analytics say what enforce WOULD have done.
 */
async function authorise(
  request: Request,
  url: URL,
  key: string,
  env: Env,
  deps: AppDeps,
  nowMs: number,
): Promise<Authorisation> {
  const params = linkParams(url);
  const token = bearerToken(request.headers.get("authorization"));
  let linkFailure: string | null = null;

  if (params) {
    const v = await verifyLink(env.DOWNLOAD_LINK_SECRET, key, params, nowMs);
    if (v.ok) return { keyType: "link", verdict: "ok", accountId: v.uid, staff: v.staff };
    linkFailure = v.reason;
  }
  if (token) {
    const v = await deps.resolveBearer(env.AUTH_BASE_URL, token);
    if (v.ok) return { keyType: "bearer", verdict: "ok", accountId: v.user.userId, staff: isStaff(v.user.roles) };
    // A bad link beside a bad token: the token's answer decides (an outage must surface as 503).
    return { keyType: "bearer", verdict: v.reason, accountId: null, staff: false };
  }
  if (linkFailure) return { keyType: "link", verdict: linkFailure, accountId: null, staff: false };
  return { keyType: "none", verdict: "missing", accountId: null, staff: false };
}

const DENIALS: Record<string, [401 | 403 | 503, DenyCode]> = {
  missing: [401, "sign_in_required"],
  bearer_invalid: [401, "sign_in_required"],
  link_expired: [401, "link_expired"],
  link_too_far_ahead: [401, "link_invalid"],
  link_invalid: [401, "link_invalid"],
  link_malformed: [401, "link_invalid"],
  not_staff: [403, "staff_only"],
  auth_unavailable: [503, "auth_unavailable"],
  early_unknown: [503, "unavailable"],
  auth_not_configured: [503, "not_configured"],
  link_not_configured: [503, "not_configured"],
};

function denyFor(request: Request, verdict: string, env: Env): Response {
  const [status, code] = DENIALS[verdict] ?? [401, "sign_in_required"];
  return deny(request, status, code, signInUrl(env), status === 503 ? { "Retry-After": "30" } : {});
}

/**
 * Charge the account's daily allowance. If the limiter itself fails, the
 * download goes ahead: the limit is a brake on a shared account, not an
 * access control, and refusing every download whenever Durable Objects have a
 * bad minute would be worse than an unmetered minute.
 */
async function takeDownload(env: Env, accountId: string, download: string, nowMs: number): Promise<TakeResult | null> {
  try {
    const stub = env.DOWNLOAD_LIMITER.get(env.DOWNLOAD_LIMITER.idFromName(`account:${accountId}`));
    return await stub.take({ download, nowMs, limit: downloadsPerDay(env) });
  } catch (err) {
    console.error("gatekeeper: limiter unavailable, not counting", err instanceof Error ? err.message : String(err));
    return null;
  }
}

function requestKind(request: Request): GateEvent["kind"] {
  if (request.method === "HEAD") return "head";
  const range = request.headers.get("range");
  if (!range) return "start";
  return /^\s*bytes\s*=\s*0+\s*-/i.test(range) ? "start" : "continuation";
}

function text(status: number, body: string, headers: Record<string, string> = {}): Response {
  return new Response(`${body}\n`, {
    status,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", ...headers },
  });
}
