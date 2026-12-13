# Project Context

## Purpose

`command-slate-api` serves CommandSlate's **model catalog** (what the desktop
app's model picker offers) and the **issue-tracker OAuth exchange** behind the
app's Issues view (Linear, Jira Cloud, GitHub). It stores the operator's
catalog overrides and the admin audit log in D1, and never stores tracker
tokens.

Feedback, voice, diagrams, mods, the mobile link, Paddle subscriptions and the
website's contact form and admin console were removed on 2026-12-12. Their D1
tables are still described in `src/db/schema.ts` and still hold data.

## Tech Stack

| Area | Today |
| --- | --- |
| This repo | Cloudflare Worker, Hono, D1, Drizzle, zod, vitest |
| Identity (sibling) | `command-slate-auth` — Cloudflare Worker, Better Auth, D1, Hono |
| Desktop (sibling) | `command-slate` |

## Project Conventions

- `wrangler.toml` with a `DB` D1 binding and `migrations_dir`,
  `drizzle.config.ts`, `src/db/schema.ts`, generated SQL under `migrations/`,
  and `db:generate` / `db:migrate:local` / `db:migrate:remote`.
- Schema is generated, never hand-written. Edit `src/db/schema.ts`, then
  `npm run db:generate`.
- Routes depend on the `Store` interface, not on D1, so they are testable without
  a Workers runtime.
- Validate every request with a **strict** zod schema: an unknown field is a 400,
  not a silently dropped key.
- Never commit secrets. `ADMIN_ALLOWLIST` and the tracker client secrets are
  wrangler secrets; the routes that need them fail closed (503) when unset.
- Prefer plain hyphens in prose.

## Important Constraints

- Cloudflare resources are provisioned by the operator, not by this repo.
- `npm run deploy` applies remote migrations before deploying, so code never
  lands ahead of its schema. Production is deployed from a local checkout, not
  by CI.
