import { insertIgnore } from "../sql";
import type { StateDatabase } from "../state-database";
import { FactoryError } from "./errors";
import { randomUuid } from "./foundation";
import { ensureColumn, hasColumn } from "./schema";

const leaseSeconds = 120;
const refreshMs = 30_000;
const databaseTime = {
  sqlite: "CAST(strftime('%s', 'now') AS INTEGER)",
  postgres: "CAST(EXTRACT(EPOCH FROM clock_timestamp()) AS BIGINT)",
  mysql: "UNIX_TIMESTAMP()",
};

export function initChangeStageLeases(db: StateDatabase): void {
  db.exec("CREATE TABLE IF NOT EXISTS changeset_stage_locks (id TEXT PRIMARY KEY, pid INTEGER NOT NULL, owner TEXT, expires_at BIGINT)");
  for (const [name, definition] of [["owner", "TEXT"], ["expires_at", "BIGINT"]] as const) {
    try { ensureColumn(db, "changeset_stage_locks", name, definition); }
    catch (error) { if (!hasColumn(db, "changeset_stage_locks", name)) throw error; }
  }
}

export class ChangeStageLease {
  private readonly token = randomUuid();
  private readonly now: string;
  private timer?: ReturnType<typeof setInterval>;

  private constructor(private readonly db: StateDatabase, private readonly id: string) {
    this.now = databaseTime[db.dialect ?? "sqlite"];
  }

  static acquire(db: StateDatabase, id: string): ChangeStageLease | undefined {
    const lease = new ChangeStageLease(db, id);
    db.query(insertIgnore(db.dialect ?? "sqlite", "changeset_stage_locks", ["id", "pid"], ["id"])).run(id, 0);
    db.query(`UPDATE changeset_stage_locks SET owner=?, expires_at=${lease.now}+?
      WHERE id=? AND (owner IS NULL OR expires_at<=${lease.now})`).run(lease.token, leaseSeconds, id);
    if (!lease.isOwner()) return undefined;
    lease.timer = setInterval(() => {
      try { lease.renew(); } catch { /* The commit fence checks ownership again before using a result. */ }
    }, refreshMs);
    return lease;
  }

  private isOwner(): boolean {
    return Boolean(this.db.query(`SELECT 1 FROM changeset_stage_locks WHERE id=? AND owner=? AND expires_at>${this.now}`).get(this.id, this.token));
  }

  private renew(): void {
    this.db.query(`UPDATE changeset_stage_locks SET expires_at=${this.now}+?
      WHERE id=? AND owner=? AND expires_at>${this.now}`).run(leaseSeconds, this.id, this.token);
  }

  private lost(): FactoryError {
    return new FactoryError("CHANGESET_STATE_INVALID", "变更推进租约已失效", { id: this.id });
  }

  write<T>(work: () => T): T {
    if (!this.isOwner()) throw this.lost();
    try {
      return this.db.transaction(() => {
        this.renew();
        // The synchronous remote providers replay writes when committing.
        // Force that actual transaction to abort if a successor owns the row.
        this.db.query(`INSERT INTO changeset_stage_locks(id,pid)
          SELECT ?,NULL WHERE NOT EXISTS (
            SELECT 1 FROM changeset_stage_locks WHERE id=? AND owner=? AND expires_at>${this.now}
          )`).run(this.id, this.id, this.token);
        return work();
      }).immediate();
    } catch (error) {
      if (!this.isOwner()) throw this.lost();
      throw error;
    }
  }

  close(): void {
    clearInterval(this.timer);
    this.db.query("DELETE FROM changeset_stage_locks WHERE id=? AND owner=?").run(this.id, this.token);
  }
}
