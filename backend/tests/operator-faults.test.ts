import { expect, test } from "bun:test";
import { AsyncBusinessStore } from "../src/async-db";
import { SqliteStore } from "../src/db";
import { AsyncProviderStateDatabase } from "../src/state-database";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";
import type { OperatorBindingFailure } from "../src/operator-binding";

const mismatch: OperatorBindingFailure = {
  reason: "operator-harness-mismatch", requiredRuntime: "codex", configuredRuntimes: ["kimi-code"],
};

test("sync binding faults wake once per attempt, repair a missing message and close on accepted original outputs", () => {
  const store = new SqliteStore(":memory:", ":memory:");
  try {
    const system = store.createBusinessSystem({ name: "Binding faults" });
    const unit = store.createBusinessUnit({ id: "operator", businessSystemId: system.id, kind: "operator", name: "Operator", harnessRuntime: "codex", status: "ready", metadata: {} });
    const run = store.createBusinessRun(system.id)!;
    const [first] = store.listUnitRuns(run.id);
    const fault = store.blockOperatorBinding(first, unit, mismatch)!;
    expect(store.blockOperatorBinding(first, unit, mismatch)).toBeUndefined();
    store.recordActionReceipt(`action:${fault.signal.id}`, "applied", { action: "saved unrelated setting" });
    expect(store.getActionRequest(`action:${fault.signal.id}`)?.status).toBe("open");
    expect(store.getActionReceipt(`action:${fault.signal.id}`)?.outcome).toBe("applied");

    store.db.query("DELETE FROM business_talk_messages WHERE id=?").run(fault.envelope.messageId);
    expect(store.recoverOperatorFaults().map(({ type }) => type)).toContain("operator.signal.recovered");
    expect(store.recoverOperatorFaults()).toEqual([]);
    expect(store.listOperatorSignals(system.id)).toHaveLength(1);

    store.retryBusinessRun(run.id);
    const [second] = store.listUnitRuns(run.id);
    expect(second.attempt).toBe(2);
    const repeated = store.blockOperatorBinding(second, unit, mismatch)!;
    expect(repeated.signal.id).not.toBe(fault.signal.id);
    expect(store.listOperatorSignals(system.id)).toHaveLength(2);

    store.retryBusinessRun(run.id);
    const [third] = store.listUnitRuns(run.id);
    expect(third.attempt).toBe(3);
    store.saveHarnessProfile({ role: "operator", runtime: "codex", model: "repaired", baseUrl: "", mode: "subscription" });
    expect(store.prepareOperatorBinding(third, unit)?.binding).toMatchObject({ model: "repaired" });
    store.completeUnitRun(third.id, "completed", ["material://verified"]);
    expect(store.getActionRequest(`action:${fault.signal.id}`)?.status).toBe("resolved");
    expect(store.getActionRequest(`action:${repeated.signal.id}`)?.status).toBe("resolved");
  } finally {
    store.db.close();
  }
});

test("async binding retry captures current configuration without redoing completed work and cancellation prevents notification replay", async () => {
  const db = AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" }));
  const store = await AsyncBusinessStore.open(db);
  try {
    const system = await store.createBusinessSystem({ name: "Binding faults" });
    const machine = await store.createBusinessUnit({ id: "machine", businessSystemId: system.id, kind: "machine", name: "Machine", status: "ready", metadata: {} });
    const unit = await store.createBusinessUnit({ id: "operator", businessSystemId: system.id, kind: "operator", name: "Operator", harnessRuntime: "codex", status: "ready", metadata: {} });
    await store.saveHarnessProfile({ runtime: "kimi-code", role: "operator", model: "test-model" });
    const run = await store.createBusinessRun({ businessSystemId: system.id });
    const units = await store.listUnitRuns(run.id);
    const operator = units.find(({ unitId }) => unitId === unit.id)!;
    const completed = units.find(({ unitId }) => unitId === machine.id)!;
    await store.completeUnitRun(completed.id, "completed", ["material://upstream"]);
    await store.completeUnitRun(operator.id, "waiting_resources", [], mismatch, undefined, [], operator.attempt);
    const first = (await store.listOperatorSignals(system.id))[0];
    expect(first).toMatchObject({ detail: mismatch.reason });
    const inboxId = String(first.foremanInboxId);
    const envelope = await store.getForemanMessage(inboxId);
    expect(envelope).toBeDefined();
    await db.query("DELETE FROM business_talk_messages WHERE id=?").run(envelope!.messageId);
    await store.recoverOperatorFaults();
    await store.recoverOperatorFaults();
    expect(await store.listOperatorSignals(system.id)).toHaveLength(1);

    await store.retryBusinessRun(run.id);
    const second = (await store.getUnitRun(run.id, operator.id))!;
    expect(second.attempt).toBe(2);
    expect(await store.completeUnitRun(operator.id, "waiting_resources", [], mismatch, undefined, [], operator.attempt)).toBeUndefined();
    await store.completeUnitRun(operator.id, "waiting_resources", [], mismatch, undefined, [], second.attempt);
    expect(await store.listOperatorSignals(system.id)).toHaveLength(2);

    await store.saveHarnessProfile({ runtime: "codex", role: "operator", model: "repaired" });
    await store.retryBusinessRun(run.id);
    const third = (await store.getUnitRun(run.id, operator.id))!;
    expect(third.attempt).toBe(3);
    expect((await store.prepareUnitExecution(third))?.profile).toMatchObject({ runtime: "codex", model: "repaired" });
    expect(await store.getUnitRun(run.id, completed.id)).toMatchObject({ status: "completed", attempt: 1, outputs: ["material://upstream"] });
    await store.cancelBusinessRun(run.id);
    await store.recoverOperatorFaults();
    expect((await store.listOperatorSignals(system.id)).map(({ status }) => status)).toEqual(["cancelled", "cancelled"]);
    expect(await store.listQueuedForemanMessageIds()).toEqual([]);
  } finally {
    await db.close();
  }
});

test("a debug result verifies the original unit only when linked to the active fault and its output contract", () => {
  const store = new SqliteStore(":memory:", ":memory:");
  try {
    const system = store.createBusinessSystem({ name: "Binding faults" });
    const unit = store.createBusinessUnit({ id: "operator", businessSystemId: system.id, kind: "operator", name: "Operator",
      harnessRuntime: "codex", status: "ready", metadata: { output_gate: { kind: "gift-card", required_files: ["gift.png"] } } });
    const run = store.createBusinessRun(system.id)!;
    const [original] = store.listUnitRuns(run.id);
    const { envelope, signal } = store.blockOperatorBinding(original, unit, mismatch)!;
    const action = `action:${signal.id}`;
    expect(store.claimForemanMessage(envelope.id)).toBeDefined();
    store.saveHarnessProfile({ role: "operator", runtime: "codex", model: "repaired", baseUrl: "", mode: "subscription" });

    const link = { runId: run.id, unitRunId: original.id, attempt: original.attempt, inboxId: envelope.id };
    expect(() => store.createBusinessRun(system.id, "foreman", {}, [], true, {}, { mode: "debug" },
      { verificationFor: { ...link, inboxId: "unrelated" } })).toThrow("OPERATOR_FAULT_VERIFICATION_UNAVAILABLE");
    const runAndComplete = (verificationFor?: typeof link) => {
      const created = store.createBusinessRun(system.id, "foreman", {}, [], true, {}, { mode: "debug" }, { verificationFor })!;
      const [debug] = store.listUnitRuns(created.id);
      expect(store.prepareOperatorBinding(debug, unit)?.binding).toMatchObject({ model: "repaired" });
      store.completeUnitRun(debug.id, "completed", ["material://validated-gift"]);
      return created.id;
    };
    runAndComplete();
    expect(store.getActionRequest(action)?.status).toBe("open");
    const debugId = runAndComplete(link);
    expect(store.getActionRequest(action)?.status).toBe("resolved");
    expect(store.getActionReceipt(action)?.result.runId).toBe(debugId);
    expect(store.getUnitRun(run.id, original.id)).toMatchObject({ status: "blocked", attempt: 1 });
  } finally {
    store.db.close();
  }
});

test("a scoped fault retry requeues only the fault and downstream waits", () => {
  const store = new SqliteStore(":memory:", ":memory:");
  try {
    const system = store.createBusinessSystem({ name: "Binding faults" });
    const unit = store.createBusinessUnit({ id: "operator", businessSystemId: system.id, kind: "operator", name: "Operator",
      harnessRuntime: "codex", status: "ready", metadata: {} });
    const machine = store.createBusinessUnit({ id: "machine", businessSystemId: system.id, kind: "machine", name: "Machine", status: "ready", metadata: {} });
    const run = store.createBusinessRun(system.id)!;
    const units = store.listUnitRuns(run.id);
    const original = units.find(({ unitId }) => unitId === unit.id)!;
    const other = units.find(({ unitId }) => unitId === machine.id)!;
    store.completeUnitRun(other.id, "failed", [], "machine-specific-failure");
    const { envelope } = store.blockOperatorBinding(original, unit, mismatch)!;
    expect(store.claimForemanMessage(envelope.id)).toBeDefined();
    const source = { runId: run.id, unitRunId: original.id, attempt: original.attempt, inboxId: envelope.id };
    expect(store.retryUnitFault(system.id, source)?.status).toBe("queued");
    expect(store.getUnitRun(run.id, original.id)).toMatchObject({ status: "queued", attempt: 2 });
    expect(store.getUnitRun(run.id, other.id)).toMatchObject({ status: "failed", attempt: 1 });
    expect(store.retryUnitFault(system.id, source)).toBeUndefined();
  } finally {
    store.db.close();
  }
});

for (const backend of ["sync", "async"] as const) {
  test(`${backend} resumes an abandoned fault once per evidence change, preserves old turns and honors cancellation`, async () => {
    const store = backend === "sync" ? new SqliteStore(":memory:", ":memory:")
      : await AsyncBusinessStore.open(AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" })));
    try {
      const system = await store.createBusinessSystem({ name: "Repair follow-up" });
      const unit = await store.createBusinessUnit({ id: "followup", businessSystemId: system.id, kind: "operator", name: "Follow-up",
        harnessRuntime: "codex", status: "ready", metadata: {} });
      const run = store instanceof SqliteStore ? store.createBusinessRun(system.id)! : await store.createBusinessRun({ businessSystemId: system.id });
      const [target] = await store.listUnitRuns(run.id);
      if (store instanceof SqliteStore) store.blockOperatorBinding(target, unit, mismatch);
      else await store.completeUnitRun(target.id, "waiting_resources", [], mismatch, undefined, [], target.attempt);
      const [first] = await store.listQueuedForemanMessageIds();
      const finish = async (id: string) => {
        await store.claimForemanMessage(id, "active");
        if (store instanceof SqliteStore) store.finishForemanTurn(id, { businessStatus: "applied", claimToken: "active" });
        else await store.replyForemanMessage(id, "Updated the configuration.", {}, "active", "applied");
        await store.db.query("UPDATE foreman_outbox SET completed_at=? WHERE id=?").run("2000-01-01T00:00:00.000Z", id);
      };
      await finish(first);
      expect((await store.getForemanMessage(first))?.businessStatus).toBe("verification_pending");
      await store.recoverOperatorFaults();
      const [followup] = await store.listQueuedForemanMessageIds();
      expect(followup).toBeTruthy();
      expect(followup).not.toEqual(first);
      expect((await store.getForemanMessage(first))?.status).toBe("done");
      await finish(followup);
      await store.recoverOperatorFaults();
      expect(await store.listQueuedForemanMessageIds()).toEqual([]);
      await store.saveHarnessProfile({ role: "operator", runtime: "codex", model: "restored", baseUrl: "", mode: "subscription" });
      await store.recoverOperatorFaults();
      expect(await store.listQueuedForemanMessageIds()).toHaveLength(1);
      expect(await store.listOperatorSignals(system.id)).toHaveLength(1);
      await store.cancelBusinessRun(run.id);
      await store.recoverOperatorFaults();
      expect(await store.listQueuedForemanMessageIds()).toEqual([]);
    } finally { await store.db.close(); }
  });
}
