import { expect, test } from "bun:test";
import { AsyncBusinessStore } from "../src/async-db";
import { AsyncProviderStateDatabase } from "../src/state-database";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";

test("AsyncBusinessStore keeps business and Foreman talk operations Promise-only", async () => {
  const provider = new BunSqliteStateProvider({ dsn: "sqlite://:memory:" });
  const database = AsyncProviderStateDatabase.from(provider);
  const store = await AsyncBusinessStore.open(database, { uuid: (() => { let value = 0; return () => `async-${++value}`; })() });
  try {
    const system = await store.createBusinessSystem({ name: "Async factory" });
    expect((await store.listBusinessSystems()).map(({ id }) => id)).toEqual([system.id]);
    const project = await store.createProject({ businessSystemId: system.id, name: "Async project" });
    expect((await store.listProjects(system.id)).map(({ id }) => id)).toEqual([project.id]);
    const unit = await store.createBusinessUnit({ id: "unit-1", businessSystemId: system.id, projectId: project.id, kind: "operator", name: "Operator", status: "ready", metadata: {} });
    expect((await store.listBusinessUnits(system.id)).map(({ id }) => id)).toEqual([unit.id]);
    const run = await store.createBusinessRun({ businessSystemId: system.id });
    const unitRun = await store.createUnitRun({ runId: run.id, unitId: unit.id });
    expect((await store.listUnitRuns(run.id)).map(({ id }) => id)).toEqual([unitRun.id]);
    expect((await store.completeUnitRun(unitRun.id, "completed", ["artifact://result"]))?.status).toBe("completed");
    const secret = await store.createSecretRequest({ projectId: project.id, name: "MODEL_KEY", vaultRef: "vault://secret/1" });
    expect((await store.markSecretAvailable(secret.id))?.status).toBe("available");
    const artifact = await store.createArtifact({ projectId: project.id, kind: "result", ref: "artifact://result", metadata: {}, recordType: "artifact" });
    await store.registerArtifactFiles(artifact.id, [{ position: 0, digest: "sha256:" + "a".repeat(64), size: 1 }]);
    expect((await store.artifactFileGrants([artifact.id]))[0]?.artifactId).toBe(artifact.id);

    const queued = await store.enqueueForemanTalk({ body: "hello", metadata: { business_system_id: system.id } });
    expect(queued.envelope.status).toBe("queued");
    expect((await store.listForemanInbox()).map(({ id }) => id)).toEqual([queued.envelope.id]);
    expect((await store.claimForemanMessage(queued.envelope.id))?.status).toBe("claimed");
    expect((await store.completeForemanMessage(queued.envelope.id))?.status).toBe("done");
    expect((await store.eventsAfter()).map(({ type }) => type)).toEqual(["run.created", "run.completed", "secret.available", "artifact.created", "talk.message.created", "foreman.message.queued", "foreman.message.claimed", "foreman.message.completed"]);
  } finally { await store.close(); }
});

test("AsyncBusinessStore allocates event and Foreman sequence numbers without MAX races", async () => {
  const provider = new BunSqliteStateProvider({ dsn: "sqlite://:memory:" });
  const store = await AsyncBusinessStore.open(AsyncProviderStateDatabase.from(provider));
  try {
    const events = await Promise.all(Array.from({ length: 20 }, (_, index) => store.appendEvent("concurrent.event", { index })));
    expect(new Set(events.map((event) => event.seq)).size).toBe(20);
    expect(Math.max(...events.map((event) => event.seq))).toBe(20);
    const talks = await Promise.all(Array.from({ length: 10 }, (_, index) => store.enqueueForemanTalk({ body: `message-${index}` })));
    expect(new Set(talks.map(({ envelope }) => envelope.id)).size).toBe(10);
    expect((await store.listForemanInbox(20)).map(({ id }) => id)).toHaveLength(10);
  } finally { await store.close(); }
});

test("AsyncBusinessStore notifies event listeners only after a committed transaction", async () => {
  const provider = new BunSqliteStateProvider({ dsn: "sqlite://:memory:" });
  const store = await AsyncBusinessStore.open(AsyncProviderStateDatabase.from(provider));
  const observed: string[] = [];
  store.onEvent((event) => { observed.push(event.type); });
  try {
    await expect(store.transaction(async (transaction) => {
      await store.appendEventInTransaction(transaction, "rolled.back", { value: 1 });
      throw new Error("rollback");
    })).rejects.toThrow("rollback");
    await Promise.resolve();
    expect(observed).toEqual([]);
    expect(await store.eventsAfter()).toEqual([]);

    await store.appendEvent("committed", { value: 2 });
    await Promise.resolve();
    expect(observed).toEqual(["committed"]);
  } finally { await store.close(); }
});

test("AsyncBusinessStore keeps conversion identity idempotent and business-scoped", async () => {
  const provider = new BunSqliteStateProvider({ dsn: "sqlite://:memory:" });
  const store = await AsyncBusinessStore.open(AsyncProviderStateDatabase.from(provider));
  try {
    const first = await store.createBusinessConversion({ businessSystemId: "system-a", kind: "long-conversion", summary: "x".repeat(2_000), status: "planned", inputs: ["material://a"], outputs: ["artifact://a"], metadata: {} });
    const merged = await store.createBusinessConversion({ businessSystemId: "system-a", kind: "long-conversion", summary: "x".repeat(2_000), status: "completed", inputs: ["material://a"], outputs: ["artifact://a"], producer: { operator: "operator-a" }, metadata: { resolved: true } });
    const isolated = await store.createBusinessConversion({ businessSystemId: "system-b", kind: "long-conversion", summary: "x".repeat(2_000), status: "planned", inputs: ["material://a"], outputs: ["artifact://a"], metadata: {} });
    expect(merged.id).toBe(first.id);
    expect(merged.status).toBe("completed");
    expect(isolated.id).not.toBe(first.id);
    expect(await store.listBusinessConversions("system-a")).toHaveLength(1);
    expect((await store.eventsAfter()).filter(({ type }) => type === "conversion.completed")).toHaveLength(1);
  } finally { await store.close(); }
});

test("AsyncBusinessStore preserves run inputs and fails runs without executable units", async () => {
  const provider = new BunSqliteStateProvider({ dsn: "sqlite://:memory:" });
  const store = await AsyncBusinessStore.open(AsyncProviderStateDatabase.from(provider));
  try {
    const empty = await store.createBusinessSystem({ name: "Empty system" });
    expect((await store.createBusinessRunResult({ businessSystemId: empty.id })).run.status).toBe("failed");

    const system = await store.createBusinessSystem({ name: "Input system" });
    const project = await store.createProject({ businessSystemId: system.id, name: "Input project" });
    const unit = await store.createBusinessUnit({ id: "input-unit", businessSystemId: system.id, projectId: project.id, kind: "operator", name: "Input operator", status: "ready", metadata: {} });
    const result = await store.createBusinessRunResult({ businessSystemId: system.id, inputs: ["material://input"] });
    expect(result.run.status).toBe("queued");
    expect((await store.listUnitRuns(result.run.id))[0]?.inputs).toEqual(["material://input"]);
    expect((await store.listUnitRuns(result.run.id))[0]?.unitId).toBe(unit.id);
  } finally { await store.close(); }
});

test("AsyncBusinessStore commits Operator records only with a completed UnitRun", async () => {
  const provider = new BunSqliteStateProvider({ dsn: "sqlite://:memory:" });
  const store = await AsyncBusinessStore.open(AsyncProviderStateDatabase.from(provider));
  try {
    const system = await store.createBusinessSystem({ name: "Atomic records" });
    const project = await store.createProject({ businessSystemId: system.id, name: "Atomic project" });
    const unit = await store.createBusinessUnit({ id: "atomic-unit", businessSystemId: system.id, projectId: project.id, kind: "operator", name: "Operator", status: "ready", metadata: {} });
    const failedRun = await store.createBusinessRun({ businessSystemId: system.id });
    const failedUnitRun = await store.createUnitRun({ runId: failedRun.id, unitId: unit.id });
    await store.claimUnitRun(failedRun.id, unit.id, "failed-session");
    const record = { projectId: project.id, recordType: "artifact" as const, kind: "report", ref: "artifact://failed", status: "sealed", metadata: {} };
    expect((await store.completeUnitRun(failedUnitRun.id, "failed", [], "harness-failed", "failed-session", [record]))?.status).toBe("failed");
    expect(await store.listArtifacts(project.id)).toEqual([]);
    expect((await store.eventsAfter()).some(({ type }) => type === "artifact.created")).toBe(false);

    const successfulRun = await store.createBusinessRun({ businessSystemId: system.id });
    const successfulUnitRun = await store.createUnitRun({ runId: successfulRun.id, unitId: unit.id });
    await store.claimUnitRun(successfulRun.id, unit.id, "successful-session");
    expect((await store.completeUnitRun(successfulUnitRun.id, "completed", [], undefined, "successful-session", [record]))?.outputs).toEqual([record.ref]);
    expect((await store.listArtifacts(project.id)).map(({ ref }) => ref)).toEqual([record.ref]);
  } finally { await store.close(); }
});
