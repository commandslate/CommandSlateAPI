#!/usr/bin/env node
/**
 * Apply pending D1 migrations — the one command nobody has to remember the
 * wrangler invocation for.
 *
 *   node scripts/migrate.mjs local     # -> npm run db:migrate
 *   node scripts/migrate.mjs remote    # -> npm run db:migrate:remote
 *
 * It wraps `wrangler d1 migrations apply`, and the point of the wrapper is that
 * the arguments are DERIVED rather than typed:
 *
 *  - the database name is read out of wrangler.toml, so renaming the database
 *    there does not silently leave a stale name in package.json;
 *  - `remote` adds `--env production` and, before doing anything, refuses to run
 *    while `database_id` is still the TODO placeholder — otherwise wrangler
 *    fails deep in an API call with a message that never mentions the real cause;
 *  - `--remote` is never the default. You have to ask for it by name.
 *
 * Anything after `--` is forwarded to wrangler untouched, so
 * `npm run db:migrate -- --help` still works.
 */
import { spawnSync } from "node:child_process";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const wranglerToml = join(repoRoot, "wrangler.toml");

const target = process.argv[2];
if (target !== "local" && target !== "remote") {
  fail(
    "Usage: node scripts/migrate.mjs <local|remote>\n" +
      "  local   apply to the local D1 that wrangler dev uses\n" +
      "  remote  apply to the production D1 on Cloudflare",
  );
}
const passThrough = process.argv.slice(3);

// --- Read the config the Worker actually deploys with ------------------------
if (!existsSync(wranglerToml)) fail(`Cannot find ${wranglerToml}.`);
const toml = readFileSync(wranglerToml, "utf8");

const databaseName = firstMatch(toml, /^\s*database_name\s*=\s*"([^"]+)"/m);
if (!databaseName) {
  fail("No `database_name` found in wrangler.toml — is the D1 binding there?");
}

const migrationsDir = join(
  repoRoot,
  firstMatch(toml, /^\s*migrations_dir\s*=\s*"([^"]+)"/m) ?? "migrations",
);
const pending = existsSync(migrationsDir)
  ? readdirSync(migrationsDir).filter((f) => f.endsWith(".sql"))
  : [];
if (pending.length === 0) {
  console.log(
    `No .sql files in ${migrationsDir} — nothing to apply. ` +
      "Run `npm run db:generate` first if you have changed src/db/schema.ts.",
  );
  process.exit(0);
}

// --- Guard the remote path ---------------------------------------------------
// Every database_id in the file must be a real id before we touch Cloudflare.
const ids = [...toml.matchAll(/^\s*database_id\s*=\s*"([^"]*)"/gm)].map(
  (m) => m[1],
);
if (target === "remote") {
  const unset = ids.filter((id) => !id || id.startsWith("TODO"));
  if (unset.length > 0) {
    fail(
      "wrangler.toml still has a placeholder `database_id`.\n\n" +
        `Provision the database first:\n\n    wrangler d1 create ${databaseName}\n\n` +
        "then paste the returned id into BOTH `database_id` entries in wrangler.toml.",
    );
  }
}

// --- Run wrangler ------------------------------------------------------------
const args = [
  "wrangler",
  "d1",
  "migrations",
  "apply",
  databaseName,
  ...(target === "local" ? ["--local"] : ["--remote", "--env", "production"]),
  ...passThrough,
];

console.log(`> npx ${args.join(" ")}`);
const result = spawnSync("npx", args, {
  cwd: repoRoot,
  stdio: "inherit",
  // Windows resolves npx through a .cmd shim, which needs a shell.
  shell: process.platform === "win32",
});

if (result.error) fail(`Could not run wrangler: ${result.error.message}`);
process.exit(result.status ?? 1);

function firstMatch(text, re) {
  const m = re.exec(text);
  return m ? m[1] : null;
}

function fail(message) {
  console.error(message);
  process.exit(1);
}
