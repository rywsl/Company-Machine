import { FactoryError } from "./legacy/errors";
import { RandomIds, utcIso, type Clock } from "./legacy/foundation";
import { ProviderError } from "./provider-errors";
import type { AsyncStateDatabase } from "./state-database";

type Kind = "reserve" | "settle" | "release" | "unknown";
type BudgetEntry = { operation_id: string; kind: Kind; amount_microusd: number | bigint | string; at: string };
type ObjectiveBudget = { total_usd: number; daily_usd: number; expires_at: string };
const microsPerDollar = 1_000_000;

function micros(amount: number): number {
  const scaled = Math.round(amount * microsPerDollar);
  if (!Number.isSafeInteger(scaled) || amount < 0 || amount > 0 && scaled === 0) {
    throw new FactoryError("OBJECTIVE_INVALID", "预算金额超出可记录精度", { field: "budget" });
  }
  return scaled;
}

function operation(entries: BudgetEntry[]): { reserved: number; settled: number; day: string; terminal: boolean; unknown: boolean } | undefined {
  const reserve = entries.find(({ kind }) => kind === "reserve");
  if (!reserve) return undefined;
  const terminal = entries.find(({ kind }) => kind === "settle" || kind === "release");
  return { reserved: terminal ? 0 : Number(reserve.amount_microusd), settled: Number(terminal?.amount_microusd ?? 0), day: reserve.at.slice(0, 10),
    terminal: Boolean(terminal), unknown: !terminal && entries.some(({ kind }) => kind === "unknown") };
}

export async function objectiveWrite<T>(database: AsyncStateDatabase, work: (db: AsyncStateDatabase) => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try { return await database.transaction(work); }
    catch (error) {
      const busy = error instanceof ProviderError && /database (?:is locked|table is locked)|SQLITE_BUSY/i.test(String(error.detail.reason ?? ""));
      if (!busy || database.dialect !== "sqlite" || attempt >= 5) throw error;
      await new Promise((resolve) => setTimeout(resolve, 10 * 2 ** attempt));
    }
  }
}

export class ObjectiveBudgetLedger {
  private constructor(private readonly db: AsyncStateDatabase, private readonly clock: Clock) {}

  static async open(db: AsyncStateDatabase, clock: Clock) {
    await db.exec(`CREATE TABLE IF NOT EXISTS budget_entries (
      id VARCHAR(128) PRIMARY KEY, operation_id VARCHAR(128) NOT NULL, scope VARCHAR(128) NOT NULL,
      kind VARCHAR(32) NOT NULL, amount_microusd BIGINT NOT NULL, at VARCHAR(64) NOT NULL,
      UNIQUE(scope,operation_id,kind)
    )`);
    return new ObjectiveBudgetLedger(db, clock);
  }

  private scope(id: string) { return `objective:${id}`; }

  private async entries(db: AsyncStateDatabase, id: string, operationId?: string) {
    if (operationId !== undefined) return db.query<BudgetEntry>("SELECT operation_id,kind,amount_microusd,at FROM budget_entries WHERE scope=? AND operation_id=?").all(this.scope(id), operationId);
    return db.query<BudgetEntry>("SELECT operation_id,kind,amount_microusd,at FROM budget_entries WHERE scope=?").all(this.scope(id));
  }

  private totals(entries: BudgetEntry[], day: string) {
    const groups = new Map<string, BudgetEntry[]>();
    for (const entry of entries) {
      const group = groups.get(entry.operation_id) ?? [];
      group.push(entry);
      groups.set(entry.operation_id, group);
    }
    let spent = 0, reserved = 0, spentToday = 0, reservedToday = 0;
    for (const group of groups.values()) {
      const current = operation(group);
      if (!current) continue;
      spent += current.settled;
      reserved += current.reserved;
      if (current.day === day) {
        spentToday += current.settled;
        reservedToday += current.reserved;
      }
    }
    return { spent, reserved, spentToday, reservedToday };
  }

  async balances(id: string, db = this.db) {
    const { spent, reserved } = this.totals(await this.entries(db, id), utcIso(this.clock.now()).slice(0, 10));
    return { spent_usd: spent / microsPerDollar, reserved_usd: reserved / microsPerDollar };
  }

  private add(db: AsyncStateDatabase, id: string, operationId: string, kind: Kind, amount: number, at: string) {
    return db.query("INSERT INTO budget_entries (id,operation_id,scope,kind,amount_microusd,at) VALUES (?,?,?,?,?,?)")
      .run(new RandomIds().new("cost"), operationId, this.scope(id), kind, amount, at);
  }

  async reserve(id: string, operationId: string, boundUsd: number, transaction?: AsyncStateDatabase) {
    const amount = micros(boundUsd);
    const write = async (db: AsyncStateDatabase) => {
      await db.query("UPDATE objectives SET state=state WHERE id=?").run(id);
      const objective = await db.query<{ grant_json: string; state: string }>("SELECT grant_json,state FROM objectives WHERE id=?").get(id);
      if (!objective) throw new FactoryError("OBJECTIVE_NOT_FOUND", "找不到目标授权", { id });
      const existing = await this.entries(db, id, operationId);
      if (existing.length) {
        const earlier = existing.find(({ kind }) => kind === "reserve");
        if (!earlier || Number(earlier.amount_microusd) !== amount) throw this.conflict(id, operationId);
        const current = operation(existing)!;
        return { created: false, terminal: current.terminal, unknown: current.unknown };
      }
      const at = utcIso(this.clock.now());
      const grant = JSON.parse(objective.grant_json) as ObjectiveBudget;
      if (objective.state !== "active" || grant.expires_at <= at) {
        throw new FactoryError("OBJECTIVE_FORBIDDEN", "目标授权当前不能保留预算", { id, reason: objective.state });
      }
      const { spent, reserved, spentToday, reservedToday } = this.totals(await this.entries(db, id), at.slice(0, 10));
      const total = micros(grant.total_usd) - spent - reserved;
      const daily = micros(grant.daily_usd) - spentToday - reservedToday;
      if (amount > total || amount > daily) {
        throw new FactoryError("OBJECTIVE_BUDGET_EXCEEDED", "目标剩余预算不足", { id, scope: total <= daily ? "total" : "daily", remaining_usd: Math.max(0, Math.min(total, daily)) / microsPerDollar });
      }
      await this.add(db, id, operationId, "reserve", amount, at);
      return { created: true, terminal: false, unknown: false };
    };
    return transaction ? write(transaction) : objectiveWrite(this.db, write);
  }

  async finish(id: string, operationId: string, kind: "settle" | "release" | "unknown", actualUsd = 0, transaction?: AsyncStateDatabase) {
    const actual = micros(actualUsd);
    const write = async (db: AsyncStateDatabase) => {
      await db.query("UPDATE objectives SET state=state WHERE id=?").run(id);
      const entries = await this.entries(db, id, operationId);
      const current = operation(entries);
      const repeated = entries.find((entry) => entry.kind === kind);
      if (repeated && Number(repeated.amount_microusd) === actual) return;
      if (!current || current.terminal || (kind !== "settle" && actual !== 0) || (current.unknown && kind === "release")) {
        throw this.conflict(id, operationId);
      }
      await this.add(db, id, operationId, kind, actual, utcIso(this.clock.now()));
      if (kind === "settle" && actual > current.reserved) {
        await db.query("UPDATE objectives SET state='paused',reason='billing_overrun',updated_at=? WHERE id=? AND state='active'")
          .run(utcIso(this.clock.now()), id);
      }
    };
    return transaction ? write(transaction) : objectiveWrite(this.db, write);
  }

  private conflict(id: string, operationId: string) {
    return new FactoryError("OBJECTIVE_STATE_INVALID", "目标费用回执冲突", { id, operation_id: operationId });
  }
}
