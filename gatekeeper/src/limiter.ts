/**
 * The per-account daily download limit: the pure part, so the tests can drive
 * it without a Durable Object. src/limiter-do.ts stores the state.
 *
 * WHY A DURABLE OBJECT AND NOT THE RATE-LIMITING BINDING. The Workers
 * rate-limiting binding only takes a period of 10 or 60 seconds, and it counts
 * every call; it cannot express "20 per day", and it has no way to say "this
 * request is the same download as one already counted". A Durable Object per
 * account holds both the day's count and the set of downloads in progress, and
 * it is strongly consistent, so two colos cannot both hand out the 20th.
 *
 * WHAT COUNTS AS ONE DOWNLOAD. The first gated GET of a file (object key +
 * ETag) by an account opens a one-hour download session, and only that GET is
 * counted. Every further request for the same file in that hour (the rest of
 * a ranged download, a resumed download, a retry) is free. HEADs and 304s are
 * never counted. The day is the UTC day; the count resets at 00:00 UTC.
 */

export const DOWNLOAD_SESSION_MS = 60 * 60 * 1000;
/** A cap on remembered sessions, so a flood of distinct files cannot grow the stored state. */
const MAX_SESSIONS = 256;

export interface LimiterState {
  day: string;
  count: number;
  /** "<key>\n<etag>" -> session expiry (ms). */
  sessions: Record<string, number>;
}

export interface TakeRequest {
  /** Object key + ETag: the identity of "the same file". */
  download: string;
  nowMs: number;
  limit: number;
}

export interface TakeResult {
  allowed: boolean;
  /** True when this request opened a new download (and used one of the day's allowance). */
  counted: boolean;
  count: number;
  limit: number;
  /** Start of the next UTC day, when the count resets. */
  resetAtMs: number;
}

export function utcDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function nextUtcMidnight(ms: number): number {
  const d = new Date(ms);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
}

export function takeDownload(
  prev: LimiterState | null | undefined,
  req: TakeRequest,
): { next: LimiterState; result: TakeResult } {
  const day = utcDay(req.nowMs);
  const sessions: Record<string, number> = {};
  for (const [k, exp] of Object.entries(prev?.sessions ?? {})) {
    if (exp > req.nowMs) sessions[k] = exp;
  }
  const count = prev && prev.day === day ? prev.count : 0;
  const resetAtMs = nextUtcMidnight(req.nowMs);

  if (sessions[req.download] !== undefined) {
    return {
      next: { day, count, sessions },
      result: { allowed: true, counted: false, count, limit: req.limit, resetAtMs },
    };
  }
  if (count >= req.limit) {
    return {
      next: { day, count, sessions },
      result: { allowed: false, counted: false, count, limit: req.limit, resetAtMs },
    };
  }

  sessions[req.download] = req.nowMs + DOWNLOAD_SESSION_MS;
  const keys = Object.keys(sessions);
  if (keys.length > MAX_SESSIONS) {
    keys
      .sort((a, b) => (sessions[a] ?? 0) - (sessions[b] ?? 0))
      .slice(0, keys.length - MAX_SESSIONS)
      .forEach((k) => delete sessions[k]);
  }
  return {
    next: { day, count: count + 1, sessions },
    result: { allowed: true, counted: true, count: count + 1, limit: req.limit, resetAtMs },
  };
}
