/**
 * Streaming an R2 object the way a resuming downloader expects: ETag,
 * Last-Modified, Content-Length, Accept-Ranges, single-range 206 with
 * Content-Range, 416 for a range past the end, and 304 for If-None-Match /
 * If-Modified-Since. The body is R2's stream, passed through untouched, so the
 * bytes are exactly the stored bytes (Sparkle's EdDSA signature and the
 * Windows updater's SHA-256 both hold).
 *
 * Serving is split in two so the caller can decide between them (the daily
 * limit is only charged for a response that will carry a body):
 *   planServe  HEADs the object and works out what the answer will be
 *   sendPlan   fetches the bytes (or not) and builds the Response
 */

export type ByteRange = { offset: number; length: number };

export type ServePlan =
  | { kind: "not_found" }
  | { kind: "not_modified"; head: R2Object }
  | { kind: "unsatisfiable"; head: R2Object }
  | { kind: "headers_only"; head: R2Object; range: ByteRange | null }
  | { kind: "body"; head: R2Object; range: ByteRange | null };

export async function planServe(bucket: R2Bucket, key: string, request: Request): Promise<ServePlan> {
  const head = await bucket.head(key);
  if (!head) return { kind: "not_found" };

  if (notModified(request.headers, head)) return { kind: "not_modified", head };

  let range: ByteRange | null = null;
  const rangeHeader = request.headers.get("range");
  if (rangeHeader && ifRangeHolds(request.headers.get("if-range"), head)) {
    const parsed = parseRange(rangeHeader, head.size);
    if (parsed === "unsatisfiable") return { kind: "unsatisfiable", head };
    range = parsed;
  }
  return request.method === "HEAD" ? { kind: "headers_only", head, range } : { kind: "body", head, range };
}

export async function sendPlan(
  bucket: R2Bucket,
  key: string,
  plan: Exclude<ServePlan, { kind: "not_found" }>,
  cacheControl: string,
): Promise<Response> {
  const { head } = plan;
  const headers = baseHeaders(head, key, cacheControl);

  if (plan.kind === "not_modified") {
    for (const h of ["content-type", "content-length", "content-encoding", "content-disposition", "content-language"]) {
      headers.delete(h);
    }
    return new Response(null, { status: 304, headers });
  }
  if (plan.kind === "unsatisfiable") {
    headers.set("Content-Range", `bytes */${head.size}`);
    headers.set("Content-Length", "0");
    return new Response(null, { status: 416, headers });
  }

  const range = plan.range;
  const status = range ? 206 : 200;
  if (range) headers.set("Content-Range", `bytes ${range.offset}-${range.offset + range.length - 1}/${head.size}`);
  headers.set("Content-Length", String(range ? range.length : head.size));
  if (plan.kind === "headers_only") return new Response(null, { status, headers });

  // etagMatches pins the GET to the version the HEAD saw: an object replaced
  // in between would otherwise splice two versions' ranges into one download.
  const obj = await bucket.get(key, {
    onlyIf: { etagMatches: head.etag },
    ...(range ? { range } : {}),
  });
  if (!obj || !("body" in obj)) {
    return new Response("The file changed while it was being served. Try again.\n", {
      status: 503,
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "Retry-After": "1" },
    });
  }
  return new Response(obj.body, { status, headers });
}

function baseHeaders(head: R2Object, key: string, cacheControl: string): Headers {
  const headers = new Headers();
  head.writeHttpMetadata(headers);
  if (!headers.has("content-type")) headers.set("Content-Type", contentTypeFor(key));
  headers.set("ETag", head.httpEtag);
  headers.set("Last-Modified", head.uploaded.toUTCString());
  headers.set("Accept-Ranges", "bytes");
  headers.set("Cache-Control", cacheControl);
  headers.set("X-Content-Type-Options", "nosniff");
  return headers;
}

/**
 * A single `bytes=` range, clamped to the object. Null (serve it all) for
 * anything this server does not do: several ranges, another unit, or a
 * header it cannot parse, all of which RFC 9110 lets a server ignore.
 */
export function parseRange(header: string, size: number): ByteRange | null | "unsatisfiable" {
  const m = /^\s*bytes\s*=\s*(\d*)\s*-\s*(\d*)\s*$/i.exec(header);
  if (!m) return null;
  const [, startText = "", endText = ""] = m;
  if (startText === "" && endText === "") return null;

  if (startText === "") {
    const suffix = Number(endText);
    if (suffix === 0 || size === 0) return "unsatisfiable";
    const length = Math.min(suffix, size);
    return { offset: size - length, length };
  }
  const start = Number(startText);
  if (start >= size) return "unsatisfiable";
  const end = endText === "" ? size - 1 : Math.min(Number(endText), size - 1);
  if (end < start) return null;
  return { offset: start, length: end - start + 1 };
}

function notModified(h: Headers, head: R2Object): boolean {
  const inm = h.get("if-none-match");
  if (inm !== null) {
    if (inm.trim() === "*") return true;
    const mine = weak(head.httpEtag);
    return inm.split(",").some((t) => weak(t.trim()) === mine);
  }
  const ims = h.get("if-modified-since");
  if (ims) {
    const since = Date.parse(ims);
    // Last-Modified has one-second resolution; compare at that resolution.
    if (!Number.isNaN(since)) return Math.floor(head.uploaded.getTime() / 1000) * 1000 <= since;
  }
  return false;
}

/** If-Range: honour the Range only when the validator still names this version. */
function ifRangeHolds(ifRange: string | null, head: R2Object): boolean {
  if (ifRange === null) return true;
  const v = ifRange.trim();
  if (v.startsWith('"') || v.startsWith("W/")) return v === head.httpEtag; // strong comparison
  const date = Date.parse(v);
  return !Number.isNaN(date) && Math.floor(head.uploaded.getTime() / 1000) * 1000 <= date;
}

function weak(etag: string): string {
  return etag.replace(/^W\//, "");
}

const TYPES: Record<string, string> = {
  json: "application/json",
  xml: "application/xml",
  exe: "application/vnd.microsoft.portable-executable",
  msi: "application/x-msi",
  dmg: "application/x-apple-diskimage",
  zip: "application/zip",
  deb: "application/vnd.debian.binary-package",
  jar: "application/java-archive",
  appimage: "application/octet-stream",
};

/** Fallback only: objects uploaded by rclone already carry their Content-Type, which wins. */
export function contentTypeFor(key: string): string {
  const ext = key.slice(key.lastIndexOf(".") + 1).toLowerCase();
  return TYPES[ext] ?? "application/octet-stream";
}
