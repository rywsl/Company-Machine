import { describe, expect, test } from "bun:test";
import { SqliteStore } from "../src/db";
import { AsyncBusinessStore } from "../src/async-db";
import { AsyncProviderStateDatabase } from "../src/state-database";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";
import { RuntimeRevisionStore } from "../src/runtime-revisions";
import { createAsyncApp } from "../src/async-server";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

describe("capability resolution", () => {
  test("sync narrow grant removes unsupported sandbox capability and resumes the UnitRun", () => {
    const store = new SqliteStore(":memory:");
    new RuntimeRevisionStore(store);
    const system = store.createBusinessSystem({ name: "Capability system" });
    const unit = store.createBusinessUnit({ id: "capability-operator", businessSystemId: system.id, kind: "operator", name: "Operator", status: "ready", metadata: {} });
    const run = store.createBusinessRun(system.id, "manual", {}, [], true)!;
    const unitRun = store.listUnitRuns(run.id)[0]!;
    store.db.query("UPDATE unit_runs SET status='waiting_resources',error='SANDBOX_GRANT_UNSUPPORTED' WHERE id=?").run(unitRun.id);
    expect(store.resolveCapabilityRun(unitRun.id, "narrow_grant", {})).toEqual([run.id]);
    expect(store.getUnitRun(run.id, unitRun.id)).toMatchObject({ status: "queued", error: undefined });
    expect(store.db.query("SELECT configuration,status FROM runtime_revisions WHERE target_id=? ORDER BY created_at DESC LIMIT 1").get(unit.id)).toMatchObject({ configuration: "{}", status: "active" });
    store.close();
  });

  test("sync deny and adapt leaves an explicit blocked terminal result", () => {
    const store = new SqliteStore(":memory:");
    const system = store.createBusinessSystem({ name: "Capability deny system" });
    const unit = store.createBusinessUnit({ id: "deny-operator", businessSystemId: system.id, kind: "operator", name: "Operator", status: "ready", metadata: {} });
    const run = store.createBusinessRun(system.id, "manual", {}, [], true)!;
    const unitRun = store.listUnitRuns(run.id)[0]!;
    store.db.query("UPDATE unit_runs SET status='waiting_resources',error='SANDBOX_GRANT_UNSUPPORTED' WHERE id=?").run(unitRun.id);
    expect(store.resolveCapabilityRun(unitRun.id, "deny_and_adapt_operator")).toEqual([]);
    expect(store.getUnitRun(run.id, unitRun.id)).toMatchObject({ status: "blocked", error: "CAPABILITY_DENIED_ADAPT_OPERATOR" });
    expect(store.getBusinessRun(run.id)).toMatchObject({ status: "failed" });
    store.close();
  });

  test("async policy change records a governance event and keeps the run waiting", async () => {
    const database = AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" }));
    const store = await AsyncBusinessStore.open(database);
    const system = await store.createBusinessSystem({ name: "Capability policy system" });
    const unit = await store.createBusinessUnit({ id: "policy-operator", businessSystemId: system.id, kind: "operator", name: "Operator", status: "ready", metadata: {} });
    const run = await store.createBusinessRun({ businessSystemId: system.id });
    const unitRun = (await store.listUnitRuns(run.id))[0]!;
    await store.db.query("UPDATE unit_runs SET status='waiting_resources',error='SANDBOX_GRANT_UNSUPPORTED' WHERE id=?").run(unitRun.id);
    expect(await store.resolveCapabilityRun(unitRun.id, "human_policy_change")).toEqual([]);
    expect(await store.getUnitRun(run.id, unitRun.id)).toMatchObject({ status: "waiting_resources", error: "SANDBOX_GRANT_UNSUPPORTED" });
    expect((await store.eventsAfter()).some(({ type }) => type === "capability.policy.change.requested")).toBe(true);
    void unit;
    await store.close();
  });

  test("async HTTP capability answer applies the selected narrow grant", async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-capability-http-"));
    const app = createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" } });
    try {
      const store = await app.store;
      const system = await store.createBusinessSystem({ name: "Capability HTTP system" });
      const unit = await store.createBusinessUnit({ id: "http-capability-operator", businessSystemId: system.id, kind: "operator", name: "Operator", status: "ready", metadata: {} });
      const run = await store.createBusinessRun({ businessSystemId: system.id });
      const unitRun = (await store.listUnitRuns(run.id))[0]!;
      await store.db.query("UPDATE unit_runs SET status='waiting_resources',error='SANDBOX_GRANT_UNSUPPORTED' WHERE id=?").run(unitRun.id);
      const card = await store.createHumanActionCard({ kind: "capability_resolution", title: "能力处理", summary: "需要处理", businessSystemId: system.id, sourceRef: unitRun.id, payload: { unit_run_id: unitRun.id, unit_id: unit.id }, answerSchema: { type: "object" }, idempotencyKey: "http-capability-card" });
      const claimedResponse = await app.fetch(new Request(`http://localhost/api/async/human-actions/${card.id}/claim`, { method: "POST", body: JSON.stringify({ by: "human" }) }));
      const claimed = await claimedResponse.json() as { claimToken?: string };
      expect(claimedResponse.status).toBe(200);
      const answeredResponse = await app.fetch(new Request(`http://localhost/api/async/human-actions/${card.id}/answer`, { method: "POST", body: JSON.stringify({ claim_token: claimed.claimToken, answer: { action: "narrow_grant", grant: {} } }) }));
      expect(answeredResponse.status).toBe(200);
      expect(await store.getUnitRun(run.id, unitRun.id)).toMatchObject({ status: "queued", error: undefined });
    } finally {
      await app.shutdown();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
