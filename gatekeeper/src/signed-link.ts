/**
 * Signed download links, checked here. Since COM-205 stable installers need
 * no key, so a link matters for early builds (a staff link, &staff=1) and
 * gated objects outside versions/; the website no longer mints them. THE
 * CONTRACT IS IN THE README ("The two keys"); this file is its implementation
 * and `signDownloadLink` is the reference signer.
 *
 *   https://updates.commandslate.ai/<object path>?exp=<unix s>&uid=<account id>&sig=<sig>[&staff=1]
 *
 *   sig = base64url(HMAC-SHA256(DOWNLOAD_LINK_SECRET, payload)), no padding
 *   payload = "GET\n<object path>\n<exp>\n<uid>"            (ordinary link)
 *           = "GET\n<object path>\n<exp>\n<uid>\nstaff"     (staff link, &staff=1)
 *
 * <object path> is the R2 key: no leading slash, NOT percent-encoded, e.g.
 * "command-slate/versions/1.4.0/windows/CommandSlateSetup-x64.exe".
 *
 * The staff flag lives inside the signed payload, so it cannot be added to an
 * ordinary link (or removed from a staff one) without breaking the signature.
 */

/** Links further in the future than this are refused, whatever their signature. */
export const MAX_LINK_LIFETIME_SECONDS = 600;
/** What the website mints. Documented, not enforced: anything up to the max is valid. */
export const WEBSITE_LINK_LIFETIME_SECONDS = 300;

const UID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const EXP_PATTERN = /^[0-9]{1,12}$/;
const SIG_PATTERN = /^[A-Za-z0-9_-]{43}$/; // 32 bytes, base64url, unpadded

export interface LinkParams {
  exp: string;
  uid: string;
  sig: string;
  staff: boolean;
}

export type LinkVerdict =
  | { ok: true; uid: string; staff: boolean }
  | { ok: false; reason: "link_malformed" | "link_invalid" | "link_expired" | "link_too_far_ahead" | "link_not_configured" };

/** The link's query parameters, or null when the URL carries no link at all. */
export function linkParams(url: URL): LinkParams | null {
  const q = url.searchParams;
  if (!q.has("sig") && !q.has("exp") && !q.has("uid")) return null;
  return {
    exp: q.get("exp") ?? "",
    uid: q.get("uid") ?? "",
    sig: q.get("sig") ?? "",
    staff: q.get("staff") === "1",
  };
}

export function linkPayload(objectPath: string, exp: number | string, uid: string, staff: boolean): string {
  return `GET\n${objectPath}\n${exp}\n${uid}${staff ? "\nstaff" : ""}`;
}

/**
 * Check a link against `objectPath`. Signature first (constant time, by
 * crypto.subtle.verify), then the clock, so a forged link learns nothing about
 * timing from which check refused it.
 */
export async function verifyLink(
  secret: string | undefined,
  objectPath: string,
  params: LinkParams,
  nowMs: number,
): Promise<LinkVerdict> {
  if (!secret) return { ok: false, reason: "link_not_configured" };
  if (!EXP_PATTERN.test(params.exp) || !UID_PATTERN.test(params.uid) || !SIG_PATTERN.test(params.sig)) {
    return { ok: false, reason: "link_malformed" };
  }
  const sig = base64UrlDecode(params.sig);
  if (!sig) return { ok: false, reason: "link_malformed" };

  const key = await hmacKey(secret, ["verify"]);
  const data = new TextEncoder().encode(linkPayload(objectPath, params.exp, params.uid, params.staff));
  const valid = await crypto.subtle.verify("HMAC", key, sig, data);
  if (!valid) return { ok: false, reason: "link_invalid" };

  const nowSeconds = Math.floor(nowMs / 1000);
  const exp = Number(params.exp);
  if (exp <= nowSeconds) return { ok: false, reason: "link_expired" };
  if (exp - nowSeconds > MAX_LINK_LIFETIME_SECONDS) return { ok: false, reason: "link_too_far_ahead" };
  return { ok: true, uid: params.uid, staff: params.staff };
}

/**
 * REFERENCE SIGNER. The README carries a copy of this for the website; keep
 * the two identical. `objectPath` is the R2 key (no leading slash, not
 * encoded); the returned URL percent-encodes each path segment.
 */
export async function signDownloadLink(opts: {
  baseUrl: string;
  objectPath: string;
  uid: string;
  secret: string;
  staff?: boolean;
  ttlSeconds?: number;
  nowMs?: number;
}): Promise<string> {
  const ttl = opts.ttlSeconds ?? WEBSITE_LINK_LIFETIME_SECONDS;
  const exp = Math.floor((opts.nowMs ?? Date.now()) / 1000) + ttl;
  const staff = opts.staff ?? false;
  const key = await hmacKey(opts.secret, ["sign"]);
  const mac = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(linkPayload(opts.objectPath, exp, opts.uid, staff)),
  );
  const path = opts.objectPath.split("/").map(encodeURIComponent).join("/");
  const q = new URLSearchParams({ exp: String(exp), uid: opts.uid, sig: base64UrlEncode(new Uint8Array(mac)) });
  if (staff) q.set("staff", "1");
  return `${opts.baseUrl.replace(/\/+$/, "")}/${path}?${q}`;
}

function hmacKey(secret: string, usages: ("sign" | "verify")[]): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    usages,
  );
}

export function base64UrlEncode(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlDecode(s: string): Uint8Array | null {
  try {
    const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}
