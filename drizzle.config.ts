import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { defineConfig } from "drizzle-kit";

/**
 * drizzle-kit usage in this repo:
 *
 *   npm run db:generate  ->  drizzle-kit generate   (schema.ts -> migrations/*.sql)
 *
 * `generate` is fully offline — it never connects to a database. Migrations are
 * APPLIED with wrangler, not `drizzle-kit migrate`:
 *
 *   npm run db:migrate         ->  scripts/migrate.mjs local
 *   npm run db:migrate:remote  ->  scripts/migrate.mjs remote
 *
 * (`drizzle-kit push` is not wired up here: it needs @libsql/client, which this
 * repo does not depend on. `dbCredentials` below is kept pointing at the real
 * local D1 file so adding push later is a one-line change rather than a puzzle.)
 */

/**
 * Locate the local D1 sqlite file miniflare creates under `.wrangler/`. Returns
 * a placeholder when it does not exist yet so `drizzle-kit generate` (which
 * ignores dbCredentials entirely) still works before any `wrangler dev` or
 * `npm run db:migrate` has run.
 */
function localD1Url(): string {
  const dir = join(
    ".wrangler",
    "state",
    "v3",
    "d1",
    "miniflare-D1DatabaseObject",
  );
  // A `file:` URL with forward slashes — the form libsql wants, and it works on
  // Windows too.
  const toFileUrl = (p: string) => "file:" + p.replace(/\\/g, "/");
  if (existsSync(dir)) {
    const file = readdirSync(dir).find(
      (f) => f.endsWith(".sqlite") && f !== "metadata.sqlite",
    );
    if (file) return toFileUrl(join(dir, file));
  }
  // Placeholder — only reached by `generate`, which never opens it.
  return toFileUrl(join(dir, "local.sqlite"));
}

export default defineConfig({
  schema: "./src/db/schema.ts",
  // Output into ./migrations so `wrangler d1 migrations apply` picks them up.
  out: "./migrations",
  // D1 is SQLite under the hood.
  dialect: "sqlite",
  dbCredentials: { url: localD1Url() },
  // Keep drizzle-kit away from tables it does not own: wrangler's own migration
  // tracking table (`d1_migrations`) and the Cloudflare/SQLite internals. Not
  // excluding these makes `push` try to DROP `d1_migrations` — data loss, and it
  // breaks `wrangler d1 migrations apply` tracking.
  tablesFilter: ["!d1_migrations", "!_cf_*", "!sqlite_*"],
});
