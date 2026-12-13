import { drizzle } from "drizzle-orm/d1";
import { and, eq } from "drizzle-orm";
import { adminAuditLog, modelCatalog, schema } from "./schema";

/** One row of the operator's audit log. See adminAuditLog in schema.ts. */
export interface AdminAuditEntry {
  id: string;
  actorUserId: string;
  actorEmail: string;
  action: string;
  targetUserId: string | null;
  targetRef: string | null;
  idempotencyKey: string | null;
  payload: string | null;
  status: string;
  result: string | null;
  createdAt: Date;
}

export type NewAdminAuditEntry = AdminAuditEntry;

/** The operator's catalog for one harness. See modelCatalog in schema.ts. */
export interface ModelCatalogRow {
  harness: string;
  /** JSON array of models, as the admin route validated and wrote it. */
  models: string;
  /** JSON array of effort tiers. */
  efforts: string;
  updatedAt: Date;
  updatedBy: string;
}

/**
 * Everything the routes keep in D1: the model catalog overrides and the
 * operator audit log around their edits. The database holds more tables
 * (schema.ts) from features this API no longer serves; nothing reads them.
 */
export interface Store {
  /**
   * Claim an audit row. Null when (actorUserId, idempotencyKey) is already
   * taken: the caller reads that row back with findAdminAudit and answers
   * from its stored result.
   */
  insertAdminAudit(row: NewAdminAuditEntry): Promise<AdminAuditEntry | null>;
  /** Record how the audited action ended. */
  finishAdminAudit(id: string, status: string, result: string | null): Promise<void>;
  findAdminAudit(actorUserId: string, idempotencyKey: string): Promise<AdminAuditEntry | null>;

  /** Every stored override, one per harness that has one. */
  listModelCatalogs(): Promise<ModelCatalogRow[]>;
  /** Insert or replace a harness's override. */
  putModelCatalog(row: ModelCatalogRow): Promise<void>;
  /** Drop a harness's override; false when it had none. */
  deleteModelCatalog(harness: string): Promise<boolean>;
}

export function d1Store(binding: D1Database): Store {
  const db = drizzle(binding, { schema });

  return {
    async insertAdminAudit(row) {
      // The unique index on (actorUserId, idempotencyKey) decides: a second
      // request with the same key inserts nothing and the caller replays the
      // first answer. Rows without a key (reads) never collide.
      const [inserted] = await db.insert(adminAuditLog).values(row).onConflictDoNothing().returning();
      return inserted ?? null;
    },

    async finishAdminAudit(id, status, result) {
      await db.update(adminAuditLog).set({ status, result }).where(eq(adminAuditLog.id, id));
    },

    async findAdminAudit(actorUserId, idempotencyKey) {
      const [row] = await db
        .select()
        .from(adminAuditLog)
        .where(and(eq(adminAuditLog.actorUserId, actorUserId), eq(adminAuditLog.idempotencyKey, idempotencyKey)))
        .limit(1);
      return row ?? null;
    },

    async listModelCatalogs() {
      return db.select().from(modelCatalog);
    },

    async putModelCatalog(row) {
      await db
        .insert(modelCatalog)
        .values(row)
        .onConflictDoUpdate({
          target: modelCatalog.harness,
          set: { models: row.models, efforts: row.efforts, updatedAt: row.updatedAt, updatedBy: row.updatedBy },
        });
    },

    async deleteModelCatalog(harness) {
      const deleted = await db.delete(modelCatalog).where(eq(modelCatalog.harness, harness)).returning({ harness: modelCatalog.harness });
      return deleted.length > 0;
    },
  };
}
