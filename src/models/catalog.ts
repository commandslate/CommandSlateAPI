import { z } from "zod";
import type { ModelCatalogRow } from "../db/store";

/**
 * The models (and effort tiers) the desktop app's model picker and `/model`
 * autocomplete offer, per harness, served at GET /v1/models and editable
 * through PUT /admin/models/:harness.
 *
 * Note: the desktop app does not read this today. The Flutter app fetched it;
 * the current app's engine ships its own list (rust/engine/src/providers/) and
 * does not call /v1/models, so a change here does not reach installs until
 * the app reads it again. Keep the built-in list below in step with the app's.
 *
 * Harness ids are the app's AgentProvider ids. A model id is passed to the
 * CLI verbatim (Claude/Grok `--model`, Codex `model =`), so it must be
 * exactly what that CLI accepts: an alias like "opus" or "opus[1m]" for
 * Claude Code, not an API id.
 */
export const HARNESSES = ["claude", "codex", "grok"] as const;
export type Harness = (typeof HARNESSES)[number];

export function isHarness(value: string): value is Harness {
  return (HARNESSES as readonly string[]).includes(value);
}

export const modelSchema = z
  .object({
    id: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .regex(/^[A-Za-z0-9._:/[\]-]+$/, "id may only contain [A-Za-z0-9._:/[]-]"),
    name: z.string().trim().min(1).max(60),
    description: z.string().trim().min(1).max(120).optional(),
    /** False puts the model under "More models" rather than the main list. */
    primary: z.boolean().default(true),
  })
  .strict();

export type CatalogModel = z.infer<typeof modelSchema>;

export const effortsSchema = z
  .array(z.string().trim().regex(/^[a-z]{1,16}$/, "effort tiers are 1-16 lowercase letters"))
  .max(12)
  .refine((tiers) => new Set(tiers).size === tiers.length, "effort tiers must be unique");

export const modelsSchema = z
  .array(modelSchema)
  .min(1)
  .max(50)
  .refine((models) => new Set(models.map((m) => m.id)).size === models.length, "model ids must be unique");

export interface HarnessCatalog {
  /** In the order the picker lists them; the first is the suggested default. */
  models: CatalogModel[];
  /** Effort tiers the harness takes, lowest first. Empty when it has none. */
  efforts: string[];
  /** When this harness's list last changed. */
  updatedAt: Date;
  /** "builtin" is the list below; "operator" is a stored override. */
  source: "builtin" | "operator";
}

/** When the built-in lists below were last checked against each provider. */
export const BUILTIN_UPDATED_AT = new Date("2027-01-01T00:00:00.000Z");

const m = (id: string, name: string, extra: { description?: string; primary?: boolean } = {}): CatalogModel => ({
  id,
  name,
  ...(extra.description ? { description: extra.description } : {}),
  primary: extra.primary ?? true,
});

/**
 * Seeded from the app's curated lists (agent_provider.dart) and blurbs
 * (model_catalog.dart) as of 2026-10-06, then checked against each
 * provider's docs on 2026-10-12 and again on 2026-12-12. Descriptions only
 * where the provider's own docs back one up.
 */
export const BUILTIN_CATALOG: Record<Harness, { models: CatalogModel[]; efforts: string[] }> = {
  // Claude Code aliases resolve to the newest model of their line on the
  // CLI's side, so these rarely need to change. Checked 2026-12-12 against
  // the Claude Code model-config docs. Opus 4.7+ and Sonnet 5+ have a native
  // 1M context, so the [1m] aliases only matter where a provider is still on
  // an older model. opusplan[1m] needs Claude Code 2.1.265+ to set via
  // /model. Matches the app's rust/engine/src/providers/claude.rs.
  claude: {
    models: [
      m("fable", "Fable", { description: "For your toughest challenges" }),
      m("opus", "Opus", { description: "For complex work and everyday tasks" }),
      m("sonnet", "Sonnet", { description: "Most efficient for simpler tasks" }),
      m("haiku", "Haiku", { description: "Fastest for quick answers" }),
      m("best", "Best", { description: "Same as Opus", primary: false }),
      m("opusplan", "Opus Plan", { description: "Opus to plan, Sonnet to build", primary: false }),
      m("opusplan[1m]", "Opus Plan 1M", { description: "Opus Plan with a 1M context", primary: false }),
      m("opus[1m]", "Opus 1M", { description: "1M context on providers with older Opus", primary: false }),
      m("sonnet[1m]", "Sonnet 1M", { description: "1M context on providers with older Sonnet", primary: false }),
    ],
    efforts: ["low", "medium", "high", "xhigh", "max"],
  },
  // Codex has no headless way to list models, so this list is its only source.
  // Checked 2026-12-15 against the Codex models docs. GPT-6.3 Astra needs
  // Codex CLI 0.177.1+, GPT-6.2 0.166.0+, GPT-6.1 Terra 0.159.0+. GPT-5.6
  // Sol and Terra left the picker on 2026-12-02 (their threads move to
  // GPT-6.2 Sol and GPT-6.1 Terra from 2026-12-23), and gpt-6-sol and
  // gpt-5.6-luna are no longer listed. GPT-6.1 Terra and GPT-6 Luna left
  // Recommended and are now listed under Additional. GPT-6 Luna has no ultra
  // effort, which this list cannot say per model. Matches the app's
  // rust/engine/src/providers/codex.rs.
  codex: {
    models: [
      m("gpt-6.3-astra", "GPT-6.3 Astra", { description: "Most capable, for the hardest end-to-end work" }),
      m("gpt-6.2-sol", "GPT-6.2 Sol", { description: "For everyday coding, writing and planning" }),
      m("gpt-6.1-terra", "GPT-6.1 Terra", { description: "Fast and efficient, for everyday writing and visual work", primary: false }),
      m("gpt-6-luna", "GPT-6 Luna", { description: "Most efficient, for focused high-volume tasks", primary: false }),
      m("gpt-6.2-astra", "GPT-6.2 Astra", { description: "Earlier Astra, for complex coding and research", primary: false }),
      m("gpt-6-astra", "GPT-6 Astra", { description: "Previous generation", primary: false }),
      m("gpt-6.1-sol", "GPT-6.1 Sol", { description: "Earlier Sol, for long-running work", primary: false }),
    ],
    efforts: ["low", "medium", "high", "xhigh", "max", "ultra"],
  },
  // The app also asks `grok models` for the signed-in account's list.
  // Checked 2027-01-01 against xAI's models docs. Grok 5 is a limited beta
  // under the id grok-5-beta, and has no xhigh effort, which this list cannot
  // say per model. It comes second because the first model is the suggested
  // default and most accounts cannot run the beta. grok-4.3 still has a 1M
  // context. Same models as the app's rust/engine/src/providers/grok.rs,
  // which lists the beta first and names its default separately.
  grok: {
    models: [
      m("grok-4.7", "Grok 4.7", { description: "The newest Grok open to everyone" }),
      m("grok-5-beta", "Grok 5 Beta", { description: "The newest Grok, for accounts with beta access" }),
      m("grok-4.6", "Grok 4.6", { description: "Built for long-running agent work" }),
      m("grok-4.5", "Grok 4.5"),
      m("grok-4.3", "Grok 4.3", { description: "A 1M token context", primary: false }),
    ],
    efforts: ["low", "medium", "high", "xhigh", "max"],
  },
};

/**
 * The catalog every harness serves: the operator's stored list where there is
 * one, the built-in list otherwise. A stored row that no longer parses (it
 * cannot, through the admin route, but D1 can be edited by hand) falls back to
 * the built-in list rather than taking the picker down.
 */
export function resolveCatalog(rows: ModelCatalogRow[]): Record<Harness, HarnessCatalog> {
  const out = {} as Record<Harness, HarnessCatalog>;
  for (const harness of HARNESSES) {
    out[harness] = { ...BUILTIN_CATALOG[harness], updatedAt: BUILTIN_UPDATED_AT, source: "builtin" };
  }
  for (const row of rows) {
    if (!isHarness(row.harness)) continue;
    const models = modelsSchema.safeParse(safeParse(row.models));
    const efforts = effortsSchema.safeParse(safeParse(row.efforts));
    if (!models.success || !efforts.success) {
      console.error("[models] stored catalog does not parse, serving the built-in one:", row.harness);
      continue;
    }
    out[row.harness] = { models: models.data, efforts: efforts.data, updatedAt: row.updatedAt, source: "operator" };
  }
  return out;
}

function safeParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** The JSON shape GET /v1/models and the admin routes answer per harness. */
export function toHarnessJson(catalog: HarnessCatalog) {
  return {
    models: catalog.models,
    efforts: catalog.efforts,
    updatedAt: catalog.updatedAt.toISOString(),
    source: catalog.source,
  };
}
