import type { Context, Hono } from "hono";
import { z } from "zod";
import type { Env } from "../env";
import type { RouteDeps } from "../deps";
import { ApiError, etagged, parseOrThrow, readJsonBody } from "../lib/http";
import { requireOperator } from "../admin/authz";
import { audited, ok, requireIdempotencyKey } from "../admin/audit";
import { HARNESSES, effortsSchema, isHarness, modelsSchema, resolveCatalog, toHarnessJson, type Harness } from "./catalog";

type App = Hono<{ Bindings: Env }>;
type Ctx = Context<{ Bindings: Env }>;

/**
 * The model picker catalog (src/models/catalog.ts).
 *
 *   GET  /v1/models                        every harness's models and effort tiers (public)
 *   GET  /v1/models/:harness               one harness (public)
 *   GET  /admin/models                     the same, for the operator console
 *   PUT  /admin/models/:harness            replace one harness's list
 *   POST /admin/models/:harness/reset      drop the operator's list, serve the built-in one again
 *
 * The public reads need no sign-in: the app fetches them before anyone has
 * signed in, and nothing in them is private. They carry an ETag, so the app
 * can poll with If-None-Match and get a 304 when nothing changed.
 */
export function mountModels(app: App, deps: RouteDeps): void {
  app.get("/v1/models", async (c) => {
    const catalog = resolveCatalog(await deps.store(c.env).listModelCatalogs());
    const harnesses = Object.fromEntries(HARNESSES.map((h) => [h, toHarnessJson(catalog[h])]));
    const updatedAt = new Date(Math.max(...HARNESSES.map((h) => catalog[h].updatedAt.getTime())));
    return etagged(c, "public, max-age=300", { updatedAt: updatedAt.toISOString(), harnesses });
  });

  app.get("/v1/models/:harness", async (c) => {
    const harness = harnessParam(c);
    const catalog = resolveCatalog(await deps.store(c.env).listModelCatalogs());
    return etagged(c, "public, max-age=300", { harness, ...toHarnessJson(catalog[harness]) });
  });

  const gate = (c: Ctx) => requireOperator(c, deps.resolveUser);

  app.get("/admin/models", async (c) => {
    const operator = await gate(c);
    return audited(c, deps, operator, { action: "models.read" }, async () => {
      const catalog = resolveCatalog(await deps.store(c.env).listModelCatalogs());
      return ok({ harnesses: Object.fromEntries(HARNESSES.map((h) => [h, toHarnessJson(catalog[h])])) });
    });
  });

  app.put("/admin/models/:harness", async (c) => {
    const operator = await gate(c);
    const harness = harnessParam(c);
    const input = parseOrThrow(putSchema, await readJsonBody(c, MAX_CATALOG_BODY_BYTES));
    const idempotencyKey = requireIdempotencyKey(c, input.idempotencyKey);
    const store = deps.store(c.env);
    return audited(c, deps, operator, { action: "models.put", targetRef: harness, payload: input, idempotencyKey }, async () => {
      // Efforts left out keep what the harness serves today, so a model-only
      // edit cannot wipe its effort tiers by accident.
      const efforts = input.efforts ?? resolveCatalog(await store.listModelCatalogs())[harness].efforts;
      const at = deps.now();
      await store.putModelCatalog({
        harness,
        models: JSON.stringify(input.models),
        efforts: JSON.stringify(efforts),
        updatedAt: at,
        updatedBy: operator.userId,
      });
      return ok({ harness, ...toHarnessJson({ models: input.models, efforts, updatedAt: at, source: "operator" }) });
    });
  });

  app.post("/admin/models/:harness/reset", async (c) => {
    const operator = await gate(c);
    const harness = harnessParam(c);
    const idempotencyKey = requireIdempotencyKey(c, undefined);
    const store = deps.store(c.env);
    return audited(c, deps, operator, { action: "models.reset", targetRef: harness, idempotencyKey }, async () => {
      const removed = await store.deleteModelCatalog(harness);
      const catalog = resolveCatalog(await store.listModelCatalogs());
      return ok({ harness, removed, ...toHarnessJson(catalog[harness]) });
    });
  });
}

function harnessParam(c: Ctx): Harness {
  const harness = c.req.param("harness") ?? "";
  if (!isHarness(harness)) {
    throw new ApiError(404, "unknown_harness", `No such harness. Known: ${HARNESSES.join(", ")}.`);
  }
  return harness;
}

/** 50 models at the field limits is about 15 KB. */
const MAX_CATALOG_BODY_BYTES = 32 * 1024;

const putSchema = z
  .object({
    models: modelsSchema,
    efforts: effortsSchema.optional(),
    idempotencyKey: z.string().trim().min(1).max(128).optional(),
  })
  .strict();
