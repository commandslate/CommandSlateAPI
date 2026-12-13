import { createApp } from "./app";
import type { Env } from "./env";

const app = createApp();

/** Cloudflare Worker entry point: the Hono app for HTTP. */
export default {
  fetch: app.fetch,
} satisfies ExportedHandler<Env>;
