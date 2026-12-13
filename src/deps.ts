import type { Env } from "./env";
import type { Store } from "./db/store";
import type { ResolveUser } from "./lib/identity";

/**
 * What every route reaches the outside world through, so the route tests can
 * supply an in-memory store, a fixed clock and a fake identity service and
 * still exercise the real routing. Production builds it in createApp.
 */
export interface RouteDeps {
  store: (env: Env) => Store;
  now: () => Date;
  newId: () => string;
  /**
   * Verifies a user bearer token against the identity service (or throws).
   * Built once per app in createApp so its short-lived cache is shared by
   * every route; tests build it over a fake `fetch`. See src/lib/identity.ts.
   */
  resolveUser: ResolveUser;
  /**
   * Outbound HTTP for routes that call a third party (the issue trackers'
   * token endpoints). The same injectable the identity resolver is built
   * over, so tests stub both.
   */
  fetch: typeof fetch;
}
