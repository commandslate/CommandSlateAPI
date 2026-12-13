/**
 * One record per installer or gated request (a public stable installer is
 * recorded as account "anon", key "none", verdict "ok", so download counts
 * survive), to Workers Analytics Engine (GATE_EVENTS) and
 * to the structured logs. No token, email, link signature or raw account id
 * is ever recorded: the account is a truncated SHA-256 of its id.
 *
 * Analytics Engine columns (dataset `gatekeeper_events`):
 *   index1   account hash, or "anon"
 *   blob1    project ("(none)" outside a configured project)
 *   blob2    mode: observe | enforce
 *   blob3    key presented: link | bearer | none
 *   blob4    verdict: ok | missing | link_invalid | link_expired | link_too_far_ahead |
 *            link_malformed | link_not_configured | bearer_invalid | auth_unavailable |
 *            auth_not_configured | not_staff | rate_limited | early_unknown
 *   blob5    channel: stable | early
 *   blob6    platform segment of the path (windows, macos, linux, other)
 *   blob7    request kind: start (GET from byte 0) | continuation (GET from later) | head
 *   blob8    the object key
 *   double1  1 (count)
 *   double2  HTTP status served
 *   double3  bytes in the body served (0 for HEAD/304/denials)
 */

export interface GateEvent {
  accountHash: string | null;
  project: string | null;
  mode: string;
  key: "link" | "bearer" | "none";
  verdict: string;
  channel: "stable" | "early";
  platform: string;
  kind: "start" | "continuation" | "head";
  objectKey: string;
  status: number;
  bytes: number;
}

export function recordEvent(dataset: AnalyticsEngineDataset | undefined, e: GateEvent): void {
  try {
    dataset?.writeDataPoint({
      indexes: [e.accountHash ?? "anon"],
      blobs: [e.project ?? "(none)", e.mode, e.key, e.verdict, e.channel, e.platform, e.kind, e.objectKey],
      doubles: [1, e.status, e.bytes],
    });
  } catch (err) {
    console.error("gatekeeper: analytics write failed", err instanceof Error ? err.message : String(err));
  }
  console.log(JSON.stringify({ event: "gate", ...e }));
}

export async function accountHash(accountId: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`gatekeeper-account:${accountId}`));
  return [...new Uint8Array(digest)]
    .slice(0, 8)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
