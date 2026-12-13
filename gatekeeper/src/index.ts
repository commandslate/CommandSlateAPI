import { createApp } from "./app";
import { createEarlyIndex } from "./early";
import type { Env } from "./env";
import { createIdentityResolver } from "./identity";

/**
 * Gatekeeper: updates.commandslate.ai in front of the R2 update bucket.
 * See the Gatekeeper section of the README, and src/app.ts for the rules.
 */
const now = () => new Date();
const app = createApp({
  now,
  // Bound so the runtime's fetch keeps its `this` when called through deps.
  resolveBearer: createIdentityResolver({ fetch: (input, init) => fetch(input, init), now }),
  isEarly: createEarlyIndex(now),
});

export default {
  fetch: (request, env) => app.fetch(request, env),
} satisfies ExportedHandler<Env>;

export { DownloadLimiter } from "./limiter-do";
