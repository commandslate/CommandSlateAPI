/**
 * Gatekeeper's bindings and configuration. Everything here is set in
 * wrangler.jsonc (bindings, plain vars) or with `wrangler secret put`
 * (DOWNLOAD_LINK_SECRET). See the Gatekeeper section of the README.
 */
export interface Env {
  /** The R2 update bucket (shared by every project prefix). */
  UPDATES: R2Bucket;
  /** One Durable Object per account: the daily download count. */
  DOWNLOAD_LIMITER: DurableObjectNamespace<import("./limiter-do").DownloadLimiter>;
  /** Workers Analytics Engine dataset for gate decisions. Optional: without it, decisions go to the structured logs only. */
  GATE_EVENTS?: AnalyticsEngineDataset;

  /** "observe" serves everything and records; "enforce" applies the rules. */
  GATE_MODE?: string;
  /** Comma-separated project prefixes, e.g. "command-slate,command-voice". */
  PROJECTS?: string;
  /** Gated downloads per account per UTC day. Default 20. */
  DOWNLOADS_PER_DAY?: string;
  /** Where bearer tokens are verified: GET {AUTH_BASE_URL}/me. Not a secret. */
  AUTH_BASE_URL?: string;
  /** HMAC-SHA256 key for website-minted download links. SECRET. */
  DOWNLOAD_LINK_SECRET?: string;
  /** Where a denied caller is sent to sign in. Default https://commandslate.ai/download. */
  SIGN_IN_URL?: string;
}

export type GateMode = "observe" | "enforce";

export const DEFAULT_DOWNLOADS_PER_DAY = 20;
export const DEFAULT_SIGN_IN_URL = "https://commandslate.ai/download";
export const DEFAULT_PROJECTS = ["command-slate", "command-voice"];

/**
 * Anything other than exactly "observe" is enforce, unset included. A typo in
 * the mode, or the var going missing, must never quietly open the gate.
 */
export function gateMode(env: Env): GateMode {
  return env.GATE_MODE?.trim() === "observe" ? "observe" : "enforce";
}

export function projects(env: Env): string[] {
  if (!env.PROJECTS) return DEFAULT_PROJECTS;
  return env.PROJECTS.split(",")
    .map((p) => p.trim())
    .filter(Boolean);
}

export function downloadsPerDay(env: Env): number {
  const n = Number.parseInt(env.DOWNLOADS_PER_DAY ?? "", 10);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_DOWNLOADS_PER_DAY;
}

export function signInUrl(env: Env): string {
  return env.SIGN_IN_URL || DEFAULT_SIGN_IN_URL;
}
