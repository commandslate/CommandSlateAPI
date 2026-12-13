import type { AdminAuditEntry, ModelCatalogRow, NewAdminAuditEntry, Store } from "../../src/db/store";

/** The Store over plain arrays, for the route tests. */
export class MemoryStore implements Store {
  readonly modelCatalogs: ModelCatalogRow[] = [];
  readonly adminAudit: AdminAuditEntry[] = [];

  async insertAdminAudit(row: NewAdminAuditEntry): Promise<AdminAuditEntry | null> {
    if (row.idempotencyKey !== null && this.adminAudit.some((a) => a.actorUserId === row.actorUserId && a.idempotencyKey === row.idempotencyKey)) {
      return null;
    }
    const entry: AdminAuditEntry = { ...row };
    this.adminAudit.push(entry);
    return entry;
  }

  async finishAdminAudit(id: string, status: string, result: string | null): Promise<void> {
    const row = this.adminAudit.find((a) => a.id === id);
    if (row) {
      row.status = status;
      row.result = result;
    }
  }

  async findAdminAudit(actorUserId: string, idempotencyKey: string): Promise<AdminAuditEntry | null> {
    return this.adminAudit.find((a) => a.actorUserId === actorUserId && a.idempotencyKey === idempotencyKey) ?? null;
  }

  async listModelCatalogs() {
    return this.modelCatalogs.map((r) => ({ ...r }));
  }

  async putModelCatalog(row: ModelCatalogRow): Promise<void> {
    const index = this.modelCatalogs.findIndex((r) => r.harness === row.harness);
    if (index === -1) this.modelCatalogs.push({ ...row });
    else this.modelCatalogs[index] = { ...row };
  }

  async deleteModelCatalog(harness: string): Promise<boolean> {
    const index = this.modelCatalogs.findIndex((r) => r.harness === harness);
    if (index === -1) return false;
    this.modelCatalogs.splice(index, 1);
    return true;
  }
}
