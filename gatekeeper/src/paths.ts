/**
 * What an object path is: a public update pointer, an installer (public
 * unless it is an early build), or a gated download.
 *
 * Bucket layout (written by command-slate's and command-voice's CI):
 *   <project>/latest-<platform>.json          public  (the app polls these)
 *   <project>/latest-<platform>-early.json    public  (early-builds pointer)
 *   <project>/appcast-mac.xml                 public  (Sparkle's feed)
 *   <project>/versions/<version>/<platform>/… installer: public when stable,
 *                                             staff only when early (early.ts)
 *   anything else                             gated
 */

export type PathClass =
  | { kind: "public"; project: string }
  | { kind: "installer"; project: string }
  | { kind: "gated"; project: string | null };

const PUBLIC_FILE = /^(latest-[A-Za-z0-9._-]+\.json|appcast[A-Za-z0-9._-]*\.xml)$/;

export function classify(key: string, projects: readonly string[]): PathClass {
  const slash = key.indexOf("/");
  const first = slash === -1 ? "" : key.slice(0, slash);
  const project = projects.includes(first) ? first : null;
  if (project) {
    const rest = key.slice(slash + 1);
    // Only directly under the project prefix: "versions/1.0/latest-x.json" is
    // an ordinary (gated) object, not a pointer.
    if (!rest.includes("/") && PUBLIC_FILE.test(rest)) return { kind: "public", project };
    if (rest.startsWith("versions/")) return { kind: "installer", project };
  }
  return { kind: "gated", project };
}

/** The platform segment of a versions/ path, for analytics only. */
export function platformOf(key: string): string {
  const m = /\/versions\/[^/]+\/([^/]+)\//.exec(key);
  return m?.[1] ?? "other";
}

/** True when any directory segment is exactly "early": the path-based early rule. */
export function hasEarlySegment(key: string): boolean {
  return key.split("/").slice(0, -1).includes("early");
}

/**
 * The R2 key for a request path: leading slash dropped, percent-decoding
 * undone. Null for a malformed encoding, an empty key, or a key with "." /
 * ".." / empty segments (R2 would treat them literally, but nothing in the
 * bucket is named that way and the link contract signs the decoded key).
 */
export function objectKey(pathname: string): string | null {
  let key: string;
  try {
    key = decodeURIComponent(pathname.replace(/^\/+/, ""));
  } catch {
    return null;
  }
  if (!key) return null;
  if (key.split("/").some((seg) => seg === "" || seg === "." || seg === "..")) return null;
  return key;
}
