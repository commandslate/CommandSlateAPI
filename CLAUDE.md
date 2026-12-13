# command-slate-api

Serves only the model catalog (`/v1/models`, `/admin/models`) and the
issue-tracker OAuth exchange (`/v1/integrations`), plus `/health`. Everything
else (feedback, voice, diagrams, mods, the mobile link, Paddle, the website's
contact form and admin console) was removed on 2026-12-12. `src/db/schema.ts`
still lists those features' tables on purpose: the data is still in D1, and
trimming the schema would make `db:generate` emit DROP TABLE migrations.

## Deploying

Deploy production from a local checkout of `main` with wrangler:

```
npm test && npm run typecheck
npm run deploy
```

`npm run deploy` applies any pending remote D1 migrations
(`db:migrate:remote`), then runs `wrangler deploy --env production`. Never run
a bare `wrangler deploy`: without `--env production` it updates the separate
`command-slate-api-dev` Worker (see the top of `wrangler.toml`).

CI only tests; a push to `main` does not deploy. Deploy with wrangler after
pushing.

After a deploy, check the live Worker, e.g.
`curl -s https://api.commandslate.ai/v1/models | jq .updatedAt`.

Every binding in `wrangler.toml` must name something that exists on the
Cloudflare account, or the deploy fails (a missing Worker is error 10143) and
nothing is changed.
