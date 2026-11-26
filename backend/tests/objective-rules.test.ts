import { expect, test } from "bun:test";
import { AsyncProviderStateDatabase } from "../src/state-database";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";
import { FakeClock } from "../src/legacy/foundation";
import { ObjectiveRuleStore, evaluateObjectiveRules, normalizeObjectiveRules } from "../src/objective-rules";

test("objective rules keep terminal event names bounded and require evidence for budget requests", () => {
  expect(normalizeObjectiveRules([{ id: "run-failed", on: "run.failed", when: "event.status == 'failed'", action: "notify_foreman" }])).toHaveLength(1);
  expect(() => normalizeObjectiveRules([{ id: "missing-evidence", on: "objective.task.completed", when: "true", action: "request_budget", amount_usd: 1 }]))
    .toThrow("目标规则无效");
});

function db() { return AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" })); }

test("objective rules evaluate bounded facts and create one idempotent budget request", async () => {
  const database = db();
  const clock = new FakeClock(new Date("2026-11-26T00:00:00.000Z"));
  try {
    const rules = normalizeObjectiveRules([{
      id: "keep-investing", on: "objective.task.completed", when: "metrics.success_rate >= 0.9",
      action: "request_budget", amount_usd: 5, cooldown_s: 300, evidence: ["event.data.evidence"],
    }]);
    expect(evaluateObjectiveRules(rules, { id: "e-1", type: "objective.task.completed", objectiveId: "obj", data: { metrics: { success_rate: 0.95 } } })).toHaveLength(1);
    expect(evaluateObjectiveRules(rules, { id: "e-2", type: "objective.task.completed", objectiveId: "obj", data: { metrics: { success_rate: 0.5 } } })).toHaveLength(0);
    await database.exec(`
      CREATE TABLE objectives(id TEXT PRIMARY KEY,asset_id TEXT NOT NULL,state TEXT NOT NULL,grant_json TEXT NOT NULL,next_due_at TEXT NOT NULL,updated_at TEXT NOT NULL);
      CREATE TABLE asset_records(id TEXT PRIMARY KEY,document TEXT NOT NULL,released_at TEXT);
      CREATE TABLE business_events(seq INTEGER PRIMARY KEY,id TEXT UNIQUE,type TEXT NOT NULL,data TEXT NOT NULL,created_at TEXT NOT NULL);
      CREATE TABLE business_sequences(name TEXT PRIMARY KEY,value INTEGER NOT NULL);
      INSERT INTO business_sequences VALUES ('business_events',1);
      INSERT INTO objectives VALUES ('obj','asset:rules','active','{"total_usd":10,"daily_usd":10,"expires_at":"2027-01-01T00:00:00.000Z"}','2026-11-26T00:00:00.000Z','2026-11-26T00:00:00.000Z');
    `);
    await database.query("INSERT INTO asset_records VALUES ('asset:rules', ?, NULL)").run(JSON.stringify({ data: { rules } }));
    await database.query("INSERT INTO business_events VALUES (2,'e-1','objective.task.completed',?,?)").run(JSON.stringify({ objective_id: "obj", metrics: { success_rate: 0.95 } }), clock.now().toISOString());
    const store = await ObjectiveRuleStore.open(database, clock);
    const first = await store.drainBusinessEvents();
    expect(first).toMatchObject([{ objectiveId: "obj", action: "request_budget", amountUsd: 5, status: "pending" }]);
    expect(first[0]?.payload).toMatchObject({ budget: { authorization: { total_usd: 10 }, remaining_usd: 10 } });
    expect(await store.recordEvent({ id: "e-2", type: "objective.task.completed", objectiveId: "obj", data: { metrics: { success_rate: 0.99 } }, at: clock.now().toISOString() })).toEqual([]);
    await database.query("UPDATE asset_records SET document=? WHERE id='asset:rules'").run(JSON.stringify({ data: { rules: normalizeObjectiveRules([{ id: "review", on: "objective.task.completed", when: "metrics.success_rate >= 0.9", action: "schedule_review", review_after_s: 120 }]) } }));
    clock.advance(60);
    const scheduled = await store.recordEvent({ id: "e-3", type: "objective.task.completed", objectiveId: "obj", data: { metrics: { success_rate: 0.95 } }, at: clock.now().toISOString() });
    expect(scheduled[0]).toMatchObject({ action: "schedule_review" });
    expect((await database.query("SELECT next_due_at FROM objectives WHERE id='obj'").get() as { next_due_at: string }).next_due_at).toBe("2026-11-26T00:03:00.000Z");
    expect(await store.drainBusinessEvents()).toEqual([]);
  } finally { await database.close(); }
});
