import type { Context } from "hono";
import type { Env } from "../env";
import type { RouteDeps } from "../deps";
import { ApiError } from "../lib/http";
import type { AuthenticatedUser } from "../lib/identity";

type Ctx = Context<{ Bindings: Env }>;

/** The longest payload or result text an audit row keeps. */
const MAX_AUDIT_TEXT = 8 * 1024;

export interface AuditSpec {
  action: string;
  targetUserId?: string | null;
  targetRef?: string | null;
  payload?: unknown;
  idempotencyKey?: string | null;
}

/** What a handler returns: the JSON body, with the status the route answers. */
export interface Answer {
  status: 200 | 201;
  body: Record<string, unknown>;
}

export function ok(body: Record<string, unknown>): Answer {
  return { status: 200, body };
}

/**
 * Run `fn` with an audit row around it. The row is inserted BEFORE the
 * action as "pending", so an idempotency key is claimed before anything
 * moves: a retry that lands while the first is still running is told to
 * wait (409 in_progress), and one that lands after gets the first answer
 * back, marked `Idempotent-Replayed: true`. Every ending is written to the
 * row — the answer, a refusal (an ApiError, with its code) or an unexpected
 * error — so the log never has a row that says nothing.
 */
export async function audited(c: Ctx, deps: RouteDeps, operator: AuthenticatedUser, spec: AuditSpec, fn: () => Promise<Answer>): Promise<Response> {
  const store = deps.store(c.env);
  const key = spec.idempotencyKey ?? null;
  const id = deps.newId();
  const row = await store.insertAdminAudit({
    id,
    actorUserId: operator.userId,
    actorEmail: operator.email,
    action: spec.action,
    targetUserId: spec.targetUserId ?? null,
    targetRef: spec.targetRef ?? null,
    idempotencyKey: key,
    payload: spec.payload === undefined ? null : clip(JSON.stringify(spec.payload), MAX_AUDIT_TEXT),
    status: "pending",
    result: null,
    createdAt: deps.now(),
  });
  if (!row) {
    const prior = key === null ? null : await store.findAdminAudit(operator.userId, key);
    if (!prior || prior.status === "pending") {
      throw new ApiError(409, "in_progress", "A request with this idempotency key is still being processed. Retry shortly.");
    }
    if (prior.action !== spec.action) {
      throw new ApiError(409, "idempotency_key_reused", "This idempotency key was already used for a different action.");
    }
    const stored = parseStored(prior.result);
    c.header("Idempotent-Replayed", "true");
    return c.json({ ...stored.body, replayed: true, auditId: prior.id }, stored.status as 200);
  }
  try {
    const answer = await fn();
    await store.finishAdminAudit(id, "ok", clip(JSON.stringify({ status: answer.status, body: answer.body }), MAX_AUDIT_TEXT));
    return c.json({ ...answer.body, auditId: id }, answer.status);
  } catch (err) {
    if (err instanceof ApiError) {
      await store.finishAdminAudit(id, "refused", clip(JSON.stringify({ status: err.status, body: err.toBody() }), MAX_AUDIT_TEXT));
      throw err;
    }
    const e = err instanceof Error ? err : new Error(String(err));
    await store.finishAdminAudit(id, "error", clip(JSON.stringify({ status: 500, error: e.name }), MAX_AUDIT_TEXT));
    throw err;
  }
}

function parseStored(result: string | null): { status: number; body: Record<string, unknown> } {
  try {
    const parsed = result ? (JSON.parse(result) as { status?: number; body?: Record<string, unknown> }) : null;
    if (parsed && typeof parsed.status === "number" && parsed.body && typeof parsed.body === "object") return { status: parsed.status, body: parsed.body };
  } catch {
    // fall through
  }
  return { status: 200, body: {} };
}

export function requireIdempotencyKey(c: Ctx, fromBody: string | undefined): string {
  const header = c.req.header("idempotency-key")?.trim();
  const key = header || fromBody?.trim();
  if (!key) {
    throw new ApiError(400, "idempotency_key_required", "Send an Idempotency-Key header (or idempotencyKey in the body) so a retried request cannot act twice.");
  }
  if (key.length > 128 || !/^[A-Za-z0-9._:-]+$/.test(key)) {
    throw new ApiError(400, "validation_failed", "Idempotency-Key may be up to 128 characters of [A-Za-z0-9._:-].");
  }
  return key;
}

function clip(text: string, max: number): string {
  return text.length <= max ? text : text.slice(0, max);
}
