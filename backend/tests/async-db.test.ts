import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AsyncBusinessStore } from "../src/async-db";
import { AsyncProviderStateDatabase } from "../src/state-database";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";
import { decryptDeepSeekCheckpoint, encryptDeepSeekCheckpoint } from "../src/deepseek-checkpoint-transfer";
import { checkpointTransferCommand } from "../src/deepseek-checkpoint-handoff";
import { LocalKmsProvider } from "../src/providers";
import { VaultStore } from "../src/vault";
import { FakeClock } from "../src/legacy/foundation";

test("uses an isolated Bun entrypoint for DeepSeek checkpoint transfer", () => {
  const id = "00000000-0000-0000-0000-000000000001";
  const command = checkpointTransferCommand("image", "export", id);
  expect(command.slice(0, 6)).toEqual(["--entrypoint", "bun", "image", "--no-install", "--no-env-file", "-e"]);
  expect(command.slice(-5)).toEqual(["export", id, "/checkpoint", String(4 * 1024 * 1024), "10001"]);
  // The transfer script opens paths relative to Linux /proc/self/fd descriptors.
  if (process.platform !== "linux") return;
  const root = mkdtempSync(join(tmpdir(), "mao-checkpoint-bun-"));
  try {
    const run = (operation: "import" | "export", stdin?: Uint8Array) => {
      const args = checkpointTransferCommand("image", operation, id).slice(3);
      args[args.length - 3] = root;
      args[args.length - 1] = String(process.getuid!());
      return Bun.spawnSync([process.execPath, ...args], { cwd: root, stdin: stdin ?? "ignore", stdout: "pipe", stderr: "pipe" });
    };
    const bytes = new Uint8Array([0, 255, 0, 10, 128]);
    expect(run("import", bytes).exitCode).toBe(0);
    expect(run("import", bytes).exitCode).not.toBe(0);
    const result = run("export");
    expect(result.exitCode).toBe(0);
    expect([...result.stdout]).toEqual([...bytes]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("rejects the final interrupted turn appended by dsh-acp restore", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-vendor-turn-end-"));
  const kms = new LocalKmsProvider(new VaultStore(join(root, "vault.json"), join(root, "vault.key")));
  const scope = { unitRunId: "checkpoint", sessionId: "00000000-0000-0000-0000-000000000001", bindingDigest: "a".repeat(64), generation: 1 };
  const codec = Bun as typeof Bun & { zstdCompressSync(input: Uint8Array): Uint8Array };
  const bytes = (records: unknown[]) => codec.zstdCompressSync(new TextEncoder().encode(records.map((record) => JSON.stringify(record)).join("\n") + "\n"));
  const fixture = [
    { type: "session", id: scope.sessionId, cwd: "/tmp", version: 4 },
    { type: "turn/start", data: { turn: 1 } },
    { type: "turn/end", data: { turn: 1, reason: { kind: "completed" } } },
    { type: "turn/start", data: { turn: 2 } },
    // The following records match the shape appended by dsh-acp 0.4.41 session resume/load.
    { type: "step/end", data: { turn: 2, step: 1 } },
    { type: "turn/end", data: { turn: 2, reason: { kind: "interrupted" } } },
    { type: "session/end-seed", data: {} },
  ];
  try {
    await expect(encryptDeepSeekCheckpoint(bytes(fixture), scope, kms, "checkpoint")).rejects.toThrow("operator-session-checkpoint-interrupted");
    const history = bytes([...fixture,
      { type: "turn/start", data: { turn: 3 } },
      { type: "turn/end", data: { turn: 3, reason: { kind: "completed" } } },
    ]);
    const envelope = await encryptDeepSeekCheckpoint(history, scope, kms, "checkpoint");
    expect(await decryptDeepSeekCheckpoint(envelope, scope, kms, "checkpoint")).toEqual(history);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
});

test("fences DeepSeek checkpoint publication and adoption to the matching UnitRun claims", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-handoff-claim-"));
  const open = () => AsyncBusinessStore.open(AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: `sqlite://${join(root, "factory.db")}` })));
  const first = await open();
  const second = await open();
  try {
    const system = await first.createBusinessSystem({ name: "Checkpoint claim" });
    const project = await first.createProject({ name: "Checkpoint", businessSystemId: system.id });
    const unit = await first.createBusinessUnit({ id: "handoff-operator", businessSystemId: system.id, projectId: project.id,
      kind: "operator", name: "DeepSeek", status: "ready", metadata: {} });
    const run = await first.createBusinessRun({ businessSystemId: system.id });
    const claimId = "provider-a";
    const unitRunId = (await first.claimUnitRun(run.id, unit.id, claimId))!.id;
    const writer = { claimId, engineId: "a".repeat(64), image: `localhost/deepseek@sha256:${"c".repeat(64)}`, bindingDigest: "b".repeat(64) };
    const generation = await first.reserveUnitCheckpointWriter(unitRunId, writer);
    expect(generation).toBe(1);
    await expect(second.reserveUnitCheckpointWriter(unitRunId, writer)).rejects.toThrow("operator-session-handoff-writer-conflict");
    const containerId = "d".repeat(64);
    const sessionId = "checkpoint-session";
    await first.recordUnitCheckpointContainer(unitRunId, claimId, generation, containerId);
    await first.saveUnitOfficialSession(unitRunId, claimId, sessionId);
    const source = { ...writer, containerId, scope: { unitRunId, sessionId, generation, bindingDigest: writer.bindingDigest } };
    const envelopeDigest = "e".repeat(64);
    const receipt = { kind: "published" as const, source, envelopeDigest, blobDigest: `sha256:${envelopeDigest}`, keyId: "fixture" };
    await expect(first.verifyUnitCheckpointExport({ ...source, containerId: "f".repeat(64) }, receipt)).rejects.toThrow("operator-session-handoff-export-lost");
    expect(await first.getDrainedUnitCheckpoint(unitRunId)).toBeUndefined();
    await expect(first.verifyUnitCheckpointExport(source, undefined, claimId)).rejects.toThrow("operator-session-handoff-export-lost");
    await first.markUnitCheckpointDrained(unitRunId, claimId, generation, sessionId);
    expect(await second.getDrainedUnitCheckpoint(unitRunId)).toMatchObject({ containerId, scope: { generation, sessionId } });
    await second.recoverStaleUnitRuns("9999-01-01T00:00:00.000Z");
    const target = { ...writer, claimId: "provider-b", engineId: "f".repeat(64) };
    expect((await second.claimUnitRun(run.id, unit.id, target.claimId))?.id).toBe(unitRunId);
    await expect(first.verifyUnitCheckpointExport(source, receipt)).rejects.toThrow("unit-run-claim-lost");
    await expect(first.markUnitCheckpointDrained(unitRunId, claimId, generation, sessionId)).rejects.toThrow("unit-run-claim-lost");
    await expect(second.verifyUnitCheckpointExport({ ...source, scope: { ...source.scope, generation: generation + 1 } },
      undefined, target.claimId)).rejects.toThrow("operator-session-handoff-export-lost");
    await second.verifyUnitCheckpointExport(source, receipt, target.claimId);
    expect(await second.getDrainedUnitCheckpoint(unitRunId)).toBeUndefined();
    await expect(second.verifyUnitCheckpointAdoption(unitRunId, target.claimId, { ...receipt, keyId: "unexpected" })).rejects.toThrow("operator-session-handoff-adoption-lost");
    const pinned = (await second.getUnitCheckpointReceipt(unitRunId))!;
    await second.verifyUnitCheckpointAdoption(unitRunId, target.claimId, pinned);
    expect(await second.reserveUnitCheckpointWriter(unitRunId, target, pinned)).toBe(2);
    expect((await second.getUnitExecution(unitRunId))?.checkpointEngine).toBe(target.engineId);
    await expect(second.verifyUnitCheckpointAdoption(unitRunId, target.claimId, pinned)).rejects.toThrow("operator-session-handoff-adoption-lost");
    expect(await first.getUnitCheckpointReceipt(unitRunId)).toBeUndefined();
  } finally {
    await second.close();
    await first.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
});

test("DeepSeek checkpoint engine identity survives reopening and fences replacement claims", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-checkpoint-engine-"));
  const open = () => AsyncBusinessStore.open(AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: `sqlite://${join(root, "factory.db")}` })));
  const first = await open();
  let second: AsyncBusinessStore | undefined;
  try {
    const system = await first.createBusinessSystem({ name: "Engine-bound checkpoint" });
    const project = await first.createProject({ name: "Fixture", businessSystemId: system.id });
    const unit = await first.createBusinessUnit({ id: "checkpoint-fixture", businessSystemId: system.id, projectId: project.id,
      kind: "operator", name: "DeepSeek", status: "ready", metadata: {} });
    const run = await first.createBusinessRun({ businessSystemId: system.id });
    const original = (await first.claimUnitRun(run.id, unit.id, "old-claim"))!;
    const originalEngine = "a".repeat(64);
    const otherEngine = "b".repeat(64);
    // Model a pre-upgrade local row that has only the official cursor.
    await first.saveUnitOfficialSession(original.id, "old-claim", "legacy-cursor");
    await first.bindUnitCheckpointEngine(original.id, "old-claim", originalEngine);
    second = await open();
    expect(await second.getUnitExecution(original.id)).toMatchObject({ checkpointEngine: originalEngine, resumeId: "legacy-cursor" });
    await second.recoverStaleUnitRuns("9999-01-01T00:00:00.000Z");
    await expect(first.bindUnitCheckpointEngine(original.id, "old-claim", otherEngine)).rejects.toThrow("unit-run-claim-lost");
    const replacement = (await second.claimUnitRun(run.id, unit.id, "current-claim"))!;
    expect(replacement.id).toBe(original.id);
    await expect(second.bindUnitCheckpointEngine(original.id, "current-claim", otherEngine)).rejects.toThrow("operator-session-engine-mismatch");
    await second.bindUnitCheckpointEngine(original.id, "current-claim", originalEngine);
    expect(await second.getUnitExecution(original.id)).toMatchObject({ checkpointEngine: originalEngine, resumeId: "legacy-cursor" });
  } finally {
    await second?.close();
    await first.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
});

test("recovers one Foreman result for a trusted Run after reopening the database", async () => {
  const directory = mkdtempSync(join(tmpdir(), "mao-foreman-result-"));
  const open = () => AsyncBusinessStore.open(AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: `sqlite://${join(directory, "factory.db")}` })));
  const stores: AsyncBusinessStore[] = [];
  try {
    const store = await open();
    stores.push(store);
    const system = await store.createBusinessSystem({ name: "Result system" });
    const project = await store.createProject({ businessSystemId: system.id, name: "Result project" });
    const unit = await store.createBusinessUnit({ id: "result-unit", businessSystemId: system.id, projectId: project.id,
      kind: "operator", name: "Operator", status: "ready", metadata: {} });
    const { envelope: source } = await store.enqueueForemanTalk({ body: "Run the line",
      metadata: { business_system_id: system.id, project_id: project.id } });
    const token = "trusted-foreman-claim";
    await store.claimForemanMessage(source.id, token);
    const input = { businessSystemId: system.id, trigger: "foreman", metadata: { source_inbox_id: source.id } };
    await expect(store.createBusinessRun({ ...input, idempotencyKey: `Foreman:${source.id}:start` })).rejects.toThrow("BUSINESS_IDEMPOTENCY_RESERVED");
    const spoof = await store.createBusinessRun(input);
    await store.cancelBusinessRun(spoof.id);

    const write = () => store.applyForemanMailboxWrite(source.id, token, { id: "start", digest: "fixed-request" }, async (scoped) => {
      const { run } = await scoped.createBusinessRunResult({ ...input, idempotencyKey: `foreman:${source.id}:start` }, source.id);
      return { id: "start", ok: true, result: run.id, error: null };
    });
    const first = await write();
    expect(first.ok).toBe(true);
    expect(first.result).not.toBe(spoof.id);
    expect(await write()).toEqual(first);
    await store.completeForemanMessage(source.id, token);
    const runId = first.result as string;
    const claimed = await store.claimUnitRun(runId, unit.id, "completion-owner");
    expect(claimed).toBeDefined();
    expect(await store.completeUnitRun(claimed!.id, "completed", [], undefined, "stale-owner")).toBeUndefined();
    await store.deliverForemanRunResults();
    expect(await store.listForemanInbox()).toEqual([]);
    await store.completeUnitRun(claimed!.id, "completed", ["artifact://published"], undefined, "completion-owner");
    const terminal = (await store.eventsAfter()).find(({ type }) => type === "run.completed");
    expect(terminal).toBeDefined();
    expect(await store.listForemanInbox()).toEqual([]);
    await store.close();
    stores.pop();

    const firstReplica = await open();
    stores.push(firstReplica);
    const secondReplica = await open();
    stores.push(secondReplica);
    await Promise.all(stores.map((replica) => replica.deliverForemanRunResults()));
    await secondReplica.deliverForemanRunResults();
    const inbox = await firstReplica.listForemanInbox();
    expect(inbox).toHaveLength(1);
    expect(await secondReplica.isForemanRunResult(inbox[0].id)).toBe(true);
    expect(await secondReplica.isForemanRunResult(source.id)).toBe(false);
    expect((await firstReplica.getTalkMessage(inbox[0].messageId))?.metadata).toMatchObject({
      kind: "run_result", run_id: runId, status: "completed", event_seq: terminal!.seq, source_inbox_id: source.id,
      business_system_id: system.id, project_id: project.id,
    });
  } finally {
    await Promise.all(stores.map((store) => store.close()));
    rmSync(directory, { recursive: true, force: true });
  }
});

test("delivers Foreman results for cancelled Runs and Runs admitted with no executable units", async () => {
  const store = await AsyncBusinessStore.open(AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" })));
  try {
    const empty = await store.createBusinessSystem({ name: "Empty line" });
    const active = await store.createBusinessSystem({ name: "Active line" });
    await store.createBusinessUnit({ id: "cancellable-unit", businessSystemId: active.id, kind: "operator", name: "Operator", status: "ready", metadata: {} });
    const { envelope } = await store.enqueueForemanTalk({ body: "Run both lines" });
    await store.claimForemanMessage(envelope.id, "foreman-owner");
    const admit = async (id: string) => store.applyForemanMailboxWrite(envelope.id, "foreman-owner", { id, digest: id }, async (scoped) => {
      const { run } = await scoped.createBusinessRunResult({ businessSystemId: id }, envelope.id);
      return { id, ok: true, result: run, error: null };
    });
    const failed = (await admit(empty.id)).result as { id: string; status: string };
    const cancelled = (await admit(active.id)).result as { id: string; status: string };
    await store.completeForemanMessage(envelope.id, "foreman-owner");
    expect(failed.status).toBe("failed");
    expect((await store.cancelBusinessRun(cancelled.id))?.status).toBe("cancelled");
    await store.cancelBusinessRun(cancelled.id);
    await store.deliverForemanRunResults();
    const inbox = await store.listForemanInbox();
    const events = await store.eventsAfter();
    expect(inbox).toHaveLength(2);
    const records = await Promise.all(inbox.map((item) => store.getTalkMessage(item.messageId)));
    expect(records.map((record) => record?.metadata)).toMatchObject([
      { run_id: failed.id, status: "failed", event_seq: events.find(({ type }) => type === "run.failed")?.seq, business_system_id: empty.id },
      { run_id: cancelled.id, status: "cancelled", event_seq: events.find(({ type }) => type === "business.run.cancelled")?.seq, business_system_id: active.id },
    ]);
  } finally { await store.close(); }
});

test("recovers an Operator waiting for an applied Foreman action and resolves only its signal", async () => {
  const store = await AsyncBusinessStore.open(AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" })));
  try {
    const system = await store.createBusinessSystem({ name: "Foreman recovery" });
    const project = await store.createProject({ name: "Fixture", businessSystemId: system.id });
    const unit = await store.createBusinessUnit({ id: "recovery-operator", businessSystemId: system.id, projectId: project.id,
      kind: "operator", name: "Operator", status: "ready", metadata: {} });
    const run = await store.createBusinessRun({ businessSystemId: system.id });
    const claimed = await store.claimUnitRun(run.id, unit.id, "first-attempt");
    expect(claimed).toBeDefined();
    const common = { runId: run.id, unitRunId: claimed!.id, unitId: unit.id, businessSystemId: system.id, projectId: project.id };
    const older = await store.recordOperatorSignalAndWake({ ...common, summary: "Earlier request" });
    const current = await store.recordOperatorSignalAndWake({ ...common, summary: "Prepare resource" }, "first-attempt", "waiting-foreman-action");
    expect(current.envelope).toBeDefined();
    await store.replyForemanMessage(older.envelope!.id, "Earlier request prepared");
    await store.recoverAppliedForemanActions();
    expect((await store.getUnitRun(run.id, claimed!.id))?.status).toBe("waiting_resources");
    await store.replyForemanMessage(current.envelope!.id, "Prepared");
    await store.recoverAppliedForemanActions();
    await store.recoverAppliedForemanActions();
    expect((await store.getUnitRun(run.id, claimed!.id))?.status).toBe("queued");
    const signals = await store.listOperatorSignals(system.id);
    expect(signals.find(({ id }) => id === current.signal.id)?.status).toBe("resolved");
    expect(signals.find(({ id }) => id === older.signal.id)?.status).toBe("queued");
    expect((await store.eventsAfter()).filter(({ type }) => type === "run.unit.resumed")).toHaveLength(1);
  } finally { await store.close(); }
});

test("persists no-change and failed Foreman action receipts without resolving the signal", async () => {
  const store = await AsyncBusinessStore.open(AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" })));
  try {
    const first = await store.recordOperatorSignalAndWake({
      runId: "run-no-change", unitRunId: "unit-no-change", unitId: "unit", businessSystemId: "system",
      kind: "resource_request", severity: "blocking", summary: "Need resource", requiresAction: true,
      source: "platform", dedupeKey: "action-no-change",
    });
    await store.claimForemanMessage(first.envelope!.id, "no-change-claim");
    await store.replyForemanMessage(first.envelope!.id, "请补充资源", {}, "no-change-claim", "no_change");
    expect(await store.getActionRequest(`action:${first.signal.id}`)).toMatchObject({ status: "waiting_human" });
    expect(await store.getActionReceipt(`action:${first.signal.id}`)).toMatchObject({ outcome: "no_change" });
    expect((await store.listOperatorSignals("system")).find(({ id }) => id === first.signal.id)?.status).toBe("queued");

    const second = await store.recordOperatorSignalAndWake({
      runId: "run-failed", unitRunId: "unit-failed", unitId: "unit", businessSystemId: "system",
      kind: "resource_request", severity: "blocking", summary: "Need another resource", requiresAction: true,
      source: "platform", dedupeKey: "action-failed",
    });
    await store.claimForemanMessage(second.envelope!.id, "failed-claim");
    await store.failForemanMessage(second.envelope!.id, "Harness unavailable api_key=secret-value", "failed-claim");
    expect(await store.getActionRequest(`action:${second.signal.id}`)).toMatchObject({ status: "failed" });
    expect(await store.getActionReceipt(`action:${second.signal.id}`)).toMatchObject({ outcome: "failed", reason: "Harness unavailable api_key=[REDACTED]" });
    const cards = await store.listHumanActionCards();
    expect(cards.filter(({ kind, sourceRef }) => kind === "foreman_failed" && sourceRef === second.envelope!.id)).toHaveLength(1);
    expect(cards.find(({ sourceRef }) => sourceRef === second.envelope!.id)?.detail).toBe("Harness unavailable api_key=[REDACTED]");
  } finally {
    await store.close();
  }
});

test("persists async Foreman elapsed time for completion, reply, failure and appended turns", async () => {
  const clock = new FakeClock();
  const store = await AsyncBusinessStore.open(
    AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" })), { clock },
  );
  try {
    const completed = await store.enqueueForemanTalk({ body: "complete" });
    clock.advance(2);
    expect((await store.completeForemanMessage(completed.envelope.id))?.elapsedMs).toBe(2_000);

    const replied = await store.enqueueForemanTalk({ body: "reply" });
    await store.claimForemanMessage(replied.envelope.id, "reply-claim");
    clock.advance(3.5);
    expect((await store.replyForemanMessage(replied.envelope.id, "done", {}, "reply-claim"))?.envelope.elapsedMs).toBe(3_500);

    const failed = await store.enqueueForemanTalk({ body: "fail" });
    await store.claimForemanMessage(failed.envelope.id, "fail-claim");
    clock.advance(1.25);
    expect((await store.failForemanMessage(failed.envelope.id, "failed", "fail-claim"))?.elapsedMs).toBe(1_250);

    const appended = await store.enqueueForemanTalk({ body: "append" });
    await store.claimForemanMessage(appended.envelope.id, "append-claim");
    clock.advance(4);
    await store.appendForemanConversation(appended.envelope.id, "follow-up");
    clock.advance(2);
    expect((await store.replyForemanMessage(appended.envelope.id, "queued again", {}, "append-claim"))?.envelope)
      .toMatchObject({ status: "queued", elapsedMs: 6_000, completedAt: undefined });
  } finally {
    await store.close();
  }
});

test("HumanActionCard answer is idempotent for the same claim token", async () => {
  const store = await AsyncBusinessStore.open(AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" })));
  try {
    const card = await store.createHumanActionCard({ kind: "foreman_failed", title: "需要处理", summary: "Harness 失败", idempotencyKey: "hac-idempotent" });
    const claimed = await store.claimHumanActionCard(card.id, "tester");
    expect(claimed?.status).toBe("claimed");
    const first = await store.answerHumanActionCard(card.id, claimed!.claimToken!, { action: "acknowledge" }, "tester");
    const second = await store.answerHumanActionCard(card.id, claimed!.claimToken!, { action: "acknowledge" }, "tester");
    expect(first?.status).toBe("answered");
    expect(second).toMatchObject({ id: card.id, status: "answered", claimToken: claimed!.claimToken });
  } finally { await store.close(); }
});

test("records human action methods, requeues failed Foreman turns, and creates a fresh card on a later failure", async () => {
  const store = await AsyncBusinessStore.open(AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" })));
  try {
    const queued = await store.enqueueForemanTalk({ body: "需要重试的 Foreman 轮次", metadata: {} });
    const firstClaim = await store.claimForemanMessage(queued.envelope.id, "first-claim");
    expect(firstClaim?.status).toBe("claimed");
    await store.failForemanMessage(queued.envelope.id, "official-harness-failed", "first-claim");
    const firstCard = (await store.listHumanActionCards()).find(({ sourceRef }) => sourceRef === queued.envelope.id)!;
    const claimedCard = await store.claimHumanActionCard(firstCard.id, "tester");
    const answered = await store.answerHumanActionCard(firstCard.id, claimedCard!.claimToken!, { action: "retry" }, "tester");
    expect(answered).toMatchObject({ status: "answered", answer: { action: "retry" }, answeredBy: "tester" });

    expect(await store.retryForemanMessage(queued.envelope.id, "tester")).toMatchObject({ id: queued.envelope.id, status: "queued" });
    const secondClaim = await store.claimForemanMessage(queued.envelope.id, "second-claim");
    expect(secondClaim?.status).toBe("claimed");
    await store.failForemanMessage(queued.envelope.id, "official-harness-failed-again", "second-claim");
    const cards = (await store.listHumanActionCards()).filter(({ sourceRef }) => sourceRef === queued.envelope.id);
    expect(cards).toHaveLength(2);
    expect(new Set(cards.map(({ idempotencyKey }) => idempotencyKey)).size).toBe(2);
  } finally { await store.close(); }
});

test("persists defer and cancel methods on HumanActionCards", async () => {
  const store = await AsyncBusinessStore.open(AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" })));
  try {
    const deferred = await store.createHumanActionCard({ kind: "foreman_failed", title: "需要处理", summary: "Harness 失败", idempotencyKey: "hac-defer-method" });
    const deferredClaim = await store.claimHumanActionCard(deferred.id, "tester");
    expect(await store.deferHumanActionCard(deferred.id, deferredClaim!.claimToken!, "tester")).toMatchObject({ status: "open", answer: { action: "defer" }, answeredBy: "tester" });

    const cancelled = await store.createHumanActionCard({ kind: "foreman_failed", title: "需要取消", summary: "Harness 失败", idempotencyKey: "hac-cancel-method" });
    expect(await store.cancelHumanActionCard(cancelled.id, "tester")).toMatchObject({ status: "cancelled", answer: { action: "cancel" }, answeredBy: "tester" });
  } finally { await store.close(); }
});

test("Foreman unavailable grace and HumanActionCard lease recovery survive polling restart", async () => {
  const clock = new FakeClock();
  const store = await AsyncBusinessStore.open(AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" })), { clock });
  try {
    const queued = await store.enqueueForemanTalk({ body: "等待 Foreman", metadata: {} });
    expect(await store.ensureForemanUnavailableCard(queued.envelope.id, 60)).toBeUndefined();
    clock.advance(61);
    const unavailable = await store.ensureForemanUnavailableCard(queued.envelope.id, 60);
    expect(unavailable).toMatchObject({ kind: "foreman_unavailable", sourceRef: queued.envelope.id });
    expect(await store.ensureForemanUnavailableCard(queued.envelope.id, 60)).toMatchObject({ id: unavailable!.id });

    const expiresAt = new Date(Date.parse(clock.now().toISOString()) + 1_000 * 1_000).toISOString();
    const card = await store.createHumanActionCard({ kind: "foreman_failed", title: "失败", summary: "需要处理", expiresAt, idempotencyKey: "lease-recovery" });
    const claimed = await store.claimHumanActionCard(card.id, "tester");
    expect(claimed?.status).toBe("claimed");
    clock.advance(901);
    expect((await store.expireHumanActionCards())?.reclaimed).toContain(card.id);
    expect((await store.listHumanActionCards()).find(({ id }) => id === card.id)?.status).toBe("open");
    clock.advance(200);
    expect((await store.expireHumanActionCards())?.expired).toContain(card.id);
    expect((await store.listHumanActionCards()).find(({ id }) => id === card.id)?.status).toBe("expired");
    expect((await store.listHumanActionCards()).some(({ id, idempotencyKey, status }) => id !== card.id && idempotencyKey.startsWith("lease-recovery:expiry:") && status === "open")).toBe(true);
  } finally { await store.close(); }
});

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

test("AsyncBusinessStore freezes graph edges and fences stale completions with file grants", async () => {
  const provider = new BunSqliteStateProvider({ dsn: "sqlite://:memory:" });
  const store = await AsyncBusinessStore.open(AsyncProviderStateDatabase.from(provider));
  try {
    const nodes = [{ id: "source" }, { id: "sink" }];
    const edges = [{ source: "source", target: "sink" }];
    const system = await store.createBusinessSystem({ name: "Frozen graph", metadata: { graph: { nodes, edges } } });
    const project = await store.createProject({ businessSystemId: system.id, name: "Files" });
    for (const { id } of nodes) await store.createBusinessUnit({ id, businessSystemId: system.id, projectId: project.id, kind: "machine", name: id, status: "ready", metadata: {} });
    const run = await store.createBusinessRun({ businessSystemId: system.id, dispatch: false });
    await store.updateBusinessSystemMetadata(system.id, { graph: { nodes, edges: [] } });
    expect(await store.getBusinessRunPlan(run.id)).toEqual({ edges, dispatchAllowed: false });
    expect(await store.listRecoverableBusinessRunIds()).toEqual([]);
    expect(await store.claimUnitRun(run.id, "source", "first-attempt")).toBeUndefined();
    await store.authorizeBusinessRun(run.id);
    const first = (await store.claimUnitRun(run.id, "source", "first-attempt"))!;
    await store.db.query("UPDATE unit_runs SET updated_at=? WHERE id=?").run("2026-01-01T00:00:00.000Z", first.id);
    expect(await store.recoverStaleUnitRuns("2026-01-02T00:00:00.000Z")).toEqual([first.id]);
    const renewed = (await store.claimUnitRun(run.id, "source", "new-attempt"))!;
    expect(renewed.id).toBe(first.id);
    const digest = "sha256:" + "1".repeat(64);
    const draft = { projectId: project.id, recordType: "material" as const, kind: "report", ref: "material://report", metadata: {},
      files: [{ digest, ref: `cas://${digest}`, path: "report.bin" }], fileGrants: [{ position: 0, digest, size: 1 }] };
    expect(await store.completeUnitRun(first.id, "completed", [], undefined, "first-attempt", [draft])).toBeUndefined();
    expect(await store.listArtifacts(project.id)).toEqual([]);
    const completed = await store.completeUnitRun(renewed.id, "completed", [], undefined, "new-attempt", [draft]);
    const [record] = await store.listArtifacts(project.id);
    expect(completed?.outputs).toEqual([`material://${record.id}`]);
    expect(await store.projectArtifactFile(project.id, record.id, digest)).toEqual({ size: 1, path: "report.bin" });
    expect((await store.eventsAfter()).find(({ type }) => type === "material.created")?.data).toMatchObject({
      businessSystemId: system.id, runId: run.id, material_refs: completed?.outputs, file_refs: [`cas://${digest}`],
    });
  } finally { await store.close(); }
});
