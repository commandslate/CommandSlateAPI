import { hasEarlySegment, objectKey } from "./paths";

/**
 * Which installers belong to the EARLY channel, and so need a staff account.
 *
 * An object is early when either:
 *   1. a directory segment of its path is exactly "early"
 *      (e.g. <project>/early/…, <project>/versions/<v>/early/…), or
 *   2. some <project>/latest-*-early.json points at it (its `url` field) and
 *      NO stable <project>/latest-*.json does.
 *
 * Rule 2 is how early builds are published today: the installer goes under
 * the ordinary versions/<version>/<platform>/ path and only the early pointer
 * names it. Promoting that build to stable (pointing latest-windows.json at
 * the same object) opens it to everyone with no change to the object.
 *
 * The pointers are read from R2 and cached in-isolate for a minute, so a
 * freshly published early build is gated within a minute of its pointer.
 */
const INDEX_TTL_MS = 60_000;

interface ProjectIndex {
  early: Set<string>;
  stable: Set<string>;
}

interface CacheEntry {
  index: Promise<ProjectIndex>;
  expiresAt: number;
}

export function createEarlyIndex(now: () => Date) {
  const cache = new Map<string, CacheEntry>();

  async function indexFor(bucket: R2Bucket, project: string): Promise<ProjectIndex> {
    const nowMs = now().getTime();
    const hit = cache.get(project);
    if (hit && hit.expiresAt > nowMs) return hit.index;
    const index = loadIndex(bucket, project);
    cache.set(project, { index, expiresAt: nowMs + INDEX_TTL_MS });
    // A failed load is not cached: the next request tries again.
    index.catch(() => {
      if (cache.get(project)?.index === index) cache.delete(project);
    });
    return index;
  }

  /** Throws when the pointers cannot be read; the caller fails closed. */
  return async function isEarly(bucket: R2Bucket, project: string | null, key: string): Promise<boolean> {
    if (hasEarlySegment(key)) return true;
    if (!project) return false;
    const index = await indexFor(bucket, project);
    return index.early.has(key) && !index.stable.has(key);
  };
}

export type IsEarly = ReturnType<typeof createEarlyIndex>;

async function loadIndex(bucket: R2Bucket, project: string): Promise<ProjectIndex> {
  const early = new Set<string>();
  const stable = new Set<string>();
  const prefix = `${project}/latest-`;
  const names: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix, cursor });
    for (const o of page.objects) {
      if (!o.key.slice(prefix.length).includes("/") && o.key.endsWith(".json")) names.push(o.key);
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);

  await Promise.all(
    names.map(async (name) => {
      const obj = await bucket.get(name);
      if (!obj) return;
      const target = pointerTarget(await obj.text());
      if (!target) return;
      (name.endsWith("-early.json") ? early : stable).add(target);
    }),
  );
  return { early, stable };
}

/** The object key a pointer's `url` names, or null if it has none we can read. */
function pointerTarget(body: string): string | null {
  try {
    const url = (JSON.parse(body) as { url?: unknown }).url;
    if (typeof url !== "string") return null;
    return objectKey(new URL(url).pathname);
  } catch {
    return null;
  }
}
