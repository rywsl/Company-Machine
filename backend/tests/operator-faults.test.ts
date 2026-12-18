import { pathToFileURL } from "node:url";
import { writeForemanSkill } from "../src/foreman-skill";
import { managementCapabilities } from "../src/management-capabilities";
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AsyncBusinessStore } from "../src/async-db";
import { SqliteStore } from "../src/db";
import { AsyncProviderStateDatabase } from "../src/state-database";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";
import type { OperatorBindingFailure } from "../src/operator-binding";
import { FakeClock } from "../src/legacy/foundation";
import { foremanActionContext } from "../src/foreman-action-context";
import { openForemanMailbox } from "../src/foreman-mailbox";
import { request } from "../src/legacy/factoryctl";
import { operatorSignalForTurn } from "../src/operator-signal";

const mismatch: OperatorBindingFailure = {
  reason: "operator-harness-mismatch", requiredRuntime: "codex", configuredRuntimes: ["kimi-code"],
};

test("execution fault mailbox keeps operational decisions with the Foreman", async () => {
  let forwarded = 0;
  const box = openForemanMailbox({ inboxId: "fault", systems: new Set(["test"]), projectSystem: () => undefined,
    handlingRunFault: true, handlingExecutionFault: true, onQuestion: () => { forwarded++; } },
    async () => { forwarded++; return Response.json({}); });
  try {
    const query = (op: string, args: Record<string, unknown>) => request(op, args, { ctl: box.root, timeoutMs: 5_000 });
    for (const op of ["operator.signal", "browser.authorization.start", "business.resource.resolve", "platform.credential.prompt", "project.secret.request"]) {
      expect(await query(op, op === "operator.signal" ? { kind: "question", summary: "Retry?", options: [{ value: "yes", label: "yes" }] }
        : { kind: "request_human" })).toMatchObject({ ok: false, error: { code: "FOREMAN_EXECUTION_FAULT_OWNED" } });
    }
    expect(forwarded).toBe(0);
    expect(box.questionPending).toBe(false);
    expect(await query("management.help", { op: "operator.signal" })).toMatchObject({ result: { items: [{ available: false }] } });
    expect(await query("management.help", { op: "business.run.wait_external" })).toMatchObject({ result: { items: [{ available: true }] } });
  } finally { await box.stop(); box.remove(); }
});

test("unresolved execution waits retain their evidence across wake and retry without a human card", async () => {
  for (const mode of ["sync", "async"] as const) {
    const clock = new FakeClock();
    const store = mode === "sync" ? new SqliteStore(":memory:", ":memory:", { clock })
      : await AsyncBusinessStore.open(AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" })), { clock });
    try {
      const system = await store.createBusinessSystem({ name: "Execution" });
      const unit = await store.createBusinessUnit({ id: "operator", businessSystemId: system.id, kind: "operator", name: "Operator", status: "ready", metadata: {} });
      const run = store instanceof SqliteStore ? store.createBusinessRun(system.id, "manual", {}, [], true)!
        : await store.createBusinessRun({ businessSystemId: system.id });
      const token = "claim";
      const active = store instanceof SqliteStore ? store.claimUnitRun(run.id, unit.id, token, { token, scope: "test", pid: process.pid })!
        : (await store.claimUnitRun(run.id, unit.id, token))!;
      const report = { kind: "question", summary: "Still waiting", options: ["Wait", "Retry"], detail: "Tried recovery", refs: ["checkpoint-2"] };
      const signal = operatorSignalForTurn(unit, active, "harness", report, 0, "rate_limit");
      expect(signal).toMatchObject({ kind: "blocked", detail: "rate_limit\nTried recovery", requiresAction: true });
      expect(signal.question).toBeUndefined();
      expect(operatorSignalForTurn(unit, active, "script", { ...report, reason: "rate_limit" }).dedupeKey).toBe(signal.dedupeKey);
      expect(operatorSignalForTurn(unit, active, "harness", report).kind).toBe("question");
      expect(operatorSignalForTurn({ ...unit, projectId: "p" }, active, "harness",
        { kind: "resource_request", browserAuthorization: { name: "SIGN_IN", purpose: "Login", entry: "https://example.org/" } },
        0, "script_failed").browserAuthorization).toBeDefined();
      const pending = store instanceof SqliteStore ? store.waitForOperatorPermission(signal, ["saved"], token)!
        : await store.recordOperatorSignalAndWake({ ...signal }, token, "waiting-foreman-action", ["saved"]);
      const source = { runId: run.id, unitRunId: active.id, attempt: active.attempt, inboxId: pending.envelope!.id };
      const id = String(pending.signal.id);
      expect(await store.getUnitRun(run.id, active.id)).toMatchObject({ status: "waiting_resources", error: "operator-execution-fault", outputs: ["saved"] });
      expect(await store.ensureForemanUnavailableCard(source.inboxId, 0)).toBeUndefined();
      expect(await store.claimForemanMessage(source.inboxId, token)).toBeDefined();
      const ask = async () => store.pauseForForemanQuestion(source.inboxId, token, { summary: "Retry?", options: [{ value: "yes", label: "Yes" }] });
      await expect(ask()).rejects.toThrow("FOREMAN_QUESTION_EXECUTION_FAULT");
      expect(await store.waitForExternalFault(system.id, source, { dependency: "provider", wakeAt: new Date(clock.now().getTime() + 90_000).toISOString(), wakeOnEvidenceChange: false })).toBeDefined();
      if (store instanceof SqliteStore) store.finishForemanTurn(source.inboxId, { businessStatus: "applied", claimToken: token });
      else await store.replyForemanMessage(source.inboxId, "Scheduled", {}, token, "applied");
      expect(await store.getActionRequest("action:" + id)).toMatchObject({ status: "open" });
      expect(await store.resumeForemanAction(run.id, active.id, source.inboxId)).toBeUndefined();
      clock.advance(65);
      await store.recoverOperatorFaults();
      expect(await store.listQueuedForemanMessageIds()).toHaveLength(0);
      clock.advance(26);
      await store.recoverOperatorFaults();
      await store.recoverOperatorFaults();
      const [next] = await store.listQueuedForemanMessageIds();
      expect(next).toBeDefined();
      expect(next).not.toBe(source.inboxId);
      expect(await store.listOperatorSignals(system.id)).toMatchObject([{ id, detail: "rate_limit\nTried recovery" }]);
      const messageId = (await store.getForemanMessage(next))!.messageId;
      expect(store instanceof SqliteStore ? store.talkMessageMetadata(messageId) : (await store.getTalkMessage(messageId))!.metadata)
        .toMatchObject({ signal_id: id, execution_fault: true, refs: [`unit-run:${active.id}:attempt:1`, "checkpoint-2"] });
      expect(await store.claimForemanMessage(next, token)).toBeDefined();
      expect(await store.retryUnitFault(system.id, { ...source, inboxId: next })).toBeDefined();
      expect(await store.getUnitRun(run.id, active.id)).toMatchObject({ status: "queued", attempt: 2 });
      expect(await store.db.query("SELECT COUNT(*) AS n FROM human_action_cards").get()).toEqual({ n: 0 });
    } finally { await store.close(); }
  }
});

test("the mailbox accepts a concrete external dependency without delegating fault ownership", async () => {
  const args = { systemId: "fixture", runId: "run", unitRunId: "unit-run", attempt: 1, dependency: "Provider completes credential rotation",
    wakeAt: "2026-01-01T00:00:10.000Z", wakeOnEvidenceChange: true };
  const { dependency, wakeAt, wakeOnEvidenceChange } = args;
  const wait = { dependency, wakeAt, wakeOnEvidenceChange, responsible: "厂长", dispatch: "none" };
  let calls = 0;
  const mailbox = openForemanMailbox({ inboxId: "fault", systems: new Set(["fixture"]), projectSystem: () => undefined,
    handlingRunFault: true }, async (forwarded) => {
    calls++;
    expect(new URL(forwarded.url).pathname).toBe("/api/v1/business-systems/fixture/runs/run/fault-wait");
    expect(await forwarded.json()).toEqual({ dependency, wakeAt, wakeOnEvidenceChange });
    return Response.json({ status: "waiting_external", wait }, { status: 202 });
  });
  try {
    const query = (op: string, input: Record<string, unknown>) => request(op, input, { ctl: mailbox.root, timeoutMs: 5000 });
    expect(await query("management.help", { op: "business.run.wait_external" })).toMatchObject({
      result: { items: [{ available: true, parameters: {
        required: ["systemId", "runId", "unitRunId", "attempt", "dependency", "wakeAt", "wakeOnEvidenceChange"], optional: [],
      } }] },
    });
    expect(await query("business.run.wait_external", { ...args, responsible: "Imaginary maintenance team" })).toMatchObject({
      ok: true, result: { status: "waiting_external", wait },
    });
    expect(calls).toBe(1);
    const directory = mkdtempSync(join(tmpdir(), "mao-mounted-client-"));
    try {
      const helper = join(writeForemanSkill(directory), "foreman-mailbox.mjs");
      const { operationPattern } = await import(pathToFileURL(helper).href);
      for (const op of managementCapabilities.keys()) expect(operationPattern.test(op)).toBe(true);
      expect(operationPattern.test("business..wait_external")).toBe(false);
      const child = Bun.spawn([process.execPath, helper, "business.run.wait_external", JSON.stringify(args)], {
        env: { ...process.env, MAO_FOREMAN_MAILBOX: mailbox.root }, stdout: "pipe", stderr: "pipe",
      });
      const result = await new Response(child.stdout).json();
      expect(await child.exited).toBe(0);
      expect(result).toMatchObject({ ok: true, result: { status: "waiting_external", wait } });
      expect(calls).toBe(2);
    } finally { rmSync(directory, { recursive: true, force: true }); }
  } finally { await mailbox.stop(); mailbox.remove(); }
});

for (const mode of ["sync", "async"] as const) {
  test(`${mode} cancellation persists across connections and recovery cannot requeue the same fault`, async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-cancel-fault-"));
    const path = join(root, "state.db");
    const open = async () => mode === "sync" ? new SqliteStore(path, join(root, "legacy.db"))
      : AsyncBusinessStore.open(AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://" + path })));
    const store = await open();
    let peer: typeof store | undefined;
    try {
      const system = await store.createBusinessSystem({ name: "Fault cancellation fixture" });
      const unit = await store.createBusinessUnit({ id: "operator", businessSystemId: system.id, kind: "operator", name: "Operator", status: "ready", metadata: {} });
      const run = store instanceof SqliteStore ? store.createBusinessRun(system.id)! : await store.createBusinessRun({ businessSystemId: system.id });
      const [unitRun] = await store.listUnitRuns(run.id);
      if (store instanceof SqliteStore) store.blockOperatorBinding(unitRun, unit, mismatch);
      else await store.completeUnitRun(unitRun.id, "waiting_resources", [], mismatch, undefined, [], unitRun.attempt);
      const [signal] = await store.listOperatorSignals(system.id);
      const inboxId = store instanceof SqliteStore ? store.pendingUnitFaultInbox(unitRun.id, unitRun.attempt)!
        : (await store.operatorFaultInbox(unitRun.id, unitRun.attempt))!;
      const cancel = (target: typeof store, id: string) => target instanceof SqliteStore
        ? target.cancelForemanTurn(id, "queued")?.foremanTurn : target.cancelForemanMessage(id);
      peer = await open();
      expect(await cancel(store, inboxId)).toMatchObject({ status: "cancelled" });
      expect(await peer.claimForemanMessage(inboxId, "peer-owner")).toBeUndefined();
      expect(await peer.getActionRequest(`action:${signal.id}`)).toMatchObject({ status: "cancelled" });
      expect(await peer.getForemanMessage(inboxId)).toMatchObject({ status: "cancelled" });
      expect((await peer.listOperatorSignals(system.id))[0]).toMatchObject({ id: signal.id, status: "cancelled" });
      expect(await peer.db.query("SELECT status FROM operator_faults WHERE signal_id=?").get(signal.id)).toEqual({ status: "cancelled" });

      const { envelope } = await store.enqueueForemanTalk({ role: "user", body: "competing claim" });
      expect(await peer.claimForemanMessage(envelope.id, "peer-owner")).toBeDefined();
      if (store instanceof SqliteStore) {
        expect(store.cancelForemanTurn(envelope.id, "queued")).toBeUndefined();
        expect(store.cancelForemanTurn(envelope.id, "claimed", "previous-owner")).toBeUndefined();
        expect(store.cancelForemanTurn(envelope.id, "claimed", "peer-owner")?.foremanTurn).toMatchObject({ status: "cancelled" });
        expect(store.finishForemanTurn(envelope.id, { claimToken: "peer-owner" })).toEqual([]);
      } else {
        expect(await store.cancelForemanMessage(envelope.id)).toMatchObject({ status: "cancelled" });
        expect(await store.replyForemanMessage(envelope.id, "late reply", {}, "peer-owner")).toBeUndefined();
      }

      await peer.close();
      peer = undefined;
      // Simulate an older deployment that persisted only the cancellation of the inbox.
      await store.db.query("UPDATE operator_faults SET status='open' WHERE signal_id=?").run(signal.id);
      await store.db.query("UPDATE operator_foreman_signals SET status='queued' WHERE id=?").run(signal.id);
      await store.db.query("DELETE FROM action_requests WHERE source_id=?").run(signal.id);
      peer = await open();
      await peer.recoverOperatorFaults();
      expect(await peer.listQueuedForemanMessageIds()).toEqual([]);
      expect(await peer.getForemanMessage(inboxId)).toMatchObject({ status: "cancelled" });
      expect(await peer.getActionRequest(`action:${signal.id}`)).toBeUndefined();
    } finally {
      await peer?.close();
      await store.close();
      rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    }
  });
}

for (const mode of ["sync", "async"] as const) {
  test(`${mode} external fault waits follow their deadline or changed evidence and cancel without waking`, { timeout: 15_000 }, async () => {
    const clock = new FakeClock();
    const database = mode === "async" ? AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" })) : undefined;
    const sync = mode === "sync" ? new SqliteStore(":memory:", ":memory:", { clock }) : undefined;
    const store = sync ?? await AsyncBusinessStore.open(database!, { clock });
    const asyncStore = sync ? undefined : store as AsyncBusinessStore;
    try {
      const system = await store.createBusinessSystem({ name: "External wait fixture" });
      const unit = await store.createBusinessUnit({ id: "external-operator", businessSystemId: system.id, kind: "operator", name: "Operator",
        harnessRuntime: "codex", status: "ready", metadata: {} });
      const prepare = async ({ failed = false, runId }: { failed?: boolean; runId?: string } = {}) => {
        const run = runId ? (await store.getBusinessRun(runId))!
          : sync ? sync.createBusinessRun(system.id)! : await asyncStore!.createBusinessRun({ businessSystemId: system.id });
        const [unitRun] = await store.listUnitRuns(run.id);
        let inboxId: string;
        if (failed) {
          await store.completeUnitRun(unitRun.id, "failed", [], "official-harness-produced-no-record");
          await store.recoverOperatorFaults();
          inboxId = (sync ? sync.pendingUnitFaultInbox(unitRun.id, unitRun.attempt)
            : await asyncStore!.operatorFaultInbox(unitRun.id, unitRun.attempt))!;
        } else if (sync) inboxId = sync.blockOperatorBinding(unitRun, unit, mismatch)!.envelope.id;
        else {
          await asyncStore!.completeUnitRun(unitRun.id, "waiting_resources", [], mismatch, undefined, [], unitRun.attempt);
          inboxId = String((await asyncStore!.listOperatorSignals(system.id)).find(signal => signal.unitRunId === unitRun.id)?.foremanInboxId);
        }
        return { runId: run.id, unitRunId: unitRun.id, attempt: unitRun.attempt, inboxId };
      };
      const finish = async (inboxId: string) => {
        if (sync) sync.finishForemanTurn(inboxId, { businessStatus: "no_change", claimToken: "active" });
        else await asyncStore!.replyForemanMessage(inboxId, "Provider team is rotating credentials", {}, "active", "no_change");
        await store.db.query("UPDATE foreman_outbox SET completed_at=? WHERE id=?").run("2000-01-01T00:00:00.000Z", inboxId);
      };
      const initial = await prepare();
      const wakeOnEvidenceChange = mode === "async";
      const wait = { dependency: "Credential rotation", wakeAt: "2026-01-01T00:00:10.000Z", wakeOnEvidenceChange };
      expect(await store.waitForExternalFault(system.id, initial, wait)).toBeUndefined();
      expect(await store.claimForemanMessage(initial.inboxId, "active")).toBeDefined();
      expect(await store.waitForExternalFault(system.id, { ...initial, attempt: initial.attempt + 1 }, wait)).toBeUndefined();
      const first = await store.waitForExternalFault(system.id, initial, wait);
      expect(first).toBeDefined();
      expect(await store.waitForExternalFault(system.id, initial, { ...wait, responsible: "Provider team" }))
        .toEqual(sync ? { wait: (first as { wait: unknown }).wait, events: [] } : first);
      const actions = async (runId = initial.runId) => sync ? foremanActionContext(sync.db, { systemId: system.id, runId })
        : await foremanActionContext(database!, { systemId: system.id, runId });
      const waitForRun = async (runId: string) => (await actions(runId))[0].actions[0].externalWait!;
      const followUp = { ...wait, responsible: "厂长", dispatch: "none" };
      expect(await actions()).toMatchObject([{ actions: [{ status: "open", externalWait: followUp }] }]);
      expect(await store.listHumanActionCards()).toEqual([]);

      const amendedDependency = "The provider confirms the credential is being rotated. ".repeat(6).trim();
      expect(await store.waitForExternalFault(system.id, initial, { ...wait, dependency: amendedDependency })).toBeDefined();
      expect(await actions()).toMatchObject([{ actions: [{ externalWait: { ...followUp, dependency: amendedDependency } }] }]);
      const signal = (await store.listOperatorSignals(system.id)).find(({ unitRunId }) => unitRunId === initial.unitRunId)!;
      const action = (await store.getActionRequest(`action:${signal.id}`))!;
      await store.db.query("UPDATE action_requests SET payload=? WHERE id=?").run(JSON.stringify({
        ...action.payload, externalWait: { ...(action.payload.externalWait as object), responsible: "Legacy provider team" },
      }), action.id);
      expect(await actions()).toMatchObject([{ actions: [{ externalWait: { ...followUp, dependency: amendedDependency } }] }]);
      await finish(initial.inboxId);
      await store.recoverOperatorFaults();
      expect(await store.listQueuedForemanMessageIds()).toEqual([]);
      if (mode === "sync") clock.advance(10);
      else await asyncStore!.saveHarnessProfile({ role: "operator", runtime: "codex", model: "rotated" });
      await store.recoverOperatorFaults();
      await store.recoverOperatorFaults();
      const queued = await store.listQueuedForemanMessageIds();
      expect(queued).toHaveLength(1);
      expect(queued[0]).not.toBe(initial.inboxId);
      expect(await actions()).toMatchObject([{ actions: [{ externalWait: {
        ...followUp, status: "woken", dependency: amendedDependency, wakeReason: mode === "sync" ? "deadline" : "evidence_changed",
      } }] }]);
      const woken = await waitForRun(initial.runId);
      expect(await store.cancelFaultExternalWait(system.id, { ...initial, waitId: woken.waitId })).toBeUndefined();

      const pending = await prepare({ failed: true });
      expect(await store.claimForemanMessage(pending.inboxId, "active")).toBeDefined();
      const pendingWait = { ...wait, wakeAt: "2026-01-01T00:00:30.000Z", wakeOnEvidenceChange: true };
      expect(await store.waitForExternalFault(system.id, pending, pendingWait)).toBeDefined();
      const stale = await waitForRun(pending.runId);
      expect(await store.waitForExternalFault(system.id, pending, { ...pendingWait, dependency: "Replacement dependency" })).toBeDefined();
      expect((await waitForRun(pending.runId)).waitId).not.toBe(stale.waitId);
      expect(await store.cancelFaultExternalWait(system.id, { ...pending, waitId: stale.waitId })).toBeUndefined();
      const pendingSignal = (await store.listOperatorSignals(system.id)).find(({ unitRunId }) => unitRunId === pending.unitRunId)!;
      const pendingAction = (await store.getActionRequest(`action:${pendingSignal.id}`))!;
      await store.db.query("UPDATE action_requests SET payload=? WHERE id=?").run(JSON.stringify({
        ...pendingAction.payload, externalWait: { ...(pendingAction.payload.externalWait as object), waitId: undefined },
      }), pendingAction.id);
      const legacyWait = await waitForRun(pending.runId);
      expect(legacyWait).toMatchObject({ status: "pending", dependency: "Replacement dependency" });
      expect(legacyWait.waitId).toMatch(/^[a-f0-9]{64}$/);
      const cancellation = { ...pending, waitId: legacyWait.waitId };
      expect(await store.cancelFaultExternalWait("other-system", cancellation)).toBeUndefined();
      expect(await store.cancelFaultExternalWait(system.id, { ...cancellation, projectId: "unrelated-project" })).toBeUndefined();
      expect(await store.cancelFaultExternalWait(system.id, { ...cancellation, attempt: pending.attempt + 1 })).toBeUndefined();
      await finish(pending.inboxId);
      const before = await store.getBusinessRun(pending.runId);
      const cancellations = await Promise.all([
        store.cancelFaultExternalWait(system.id, cancellation),
        store.cancelFaultExternalWait(system.id, cancellation),
        store.recoverOperatorFaults(),
      ]);
      expect(cancellations[0]).toBeDefined();
      expect(cancellations[1]).toBeDefined();
      expect(await store.getBusinessRun(pending.runId)).toEqual(before);
      expect(await store.getForemanMessage(pending.inboxId)).toMatchObject({ status: "done" });
      expect(await store.getActionRequest(pendingAction.id)).toMatchObject({ status: "open" });
      expect(await store.db.query("SELECT status FROM operator_faults WHERE signal_id=?").get(pendingSignal.id)).toEqual({ status: "open" });
      expect(await waitForRun(pending.runId)).toMatchObject({ waitId: legacyWait.waitId, status: "cancelled", cancelledAt: clock.now().toISOString() });
      expect((await store.eventsAfter()).filter(({ type }) => type === "operator.fault.external_wait_cancelled")).toHaveLength(1);

      await store.saveHarnessProfile({ role: "operator", runtime: "codex", model: "changed-after-cancellation", baseUrl: "", mode: "subscription" });
      await store.recoverOperatorFaults();
      expect(await store.listQueuedForemanMessageIds()).toEqual(queued);
      const cancelled = await prepare();
      expect(await store.claimForemanMessage(cancelled.inboxId, "active")).toBeDefined();
      expect(await store.waitForExternalFault(system.id, cancelled, { ...wait, wakeAt: "2026-01-01T00:00:30.000Z" })).toBeDefined();
      await finish(cancelled.inboxId);
      await store.cancelBusinessRun(cancelled.runId);
      clock.advance(45);
      await store.recoverOperatorFaults();
      expect(await store.listQueuedForemanMessageIds()).toEqual(queued);
      expect(await waitForRun(pending.runId)).toMatchObject({ waitId: legacyWait.waitId, status: "cancelled" });

      await store.retryBusinessRun(pending.runId);
      const next = await prepare({ failed: true, runId: pending.runId });
      expect(next.attempt).toBe(pending.attempt + 1);
      expect(next.inboxId).not.toBe(pending.inboxId);
      expect(await store.claimForemanMessage(next.inboxId, "active")).toBeDefined();
      expect(await store.waitForExternalFault(system.id, next, { ...pendingWait, wakeAt: "2026-01-01T00:01:10.000Z" })).toBeDefined();
      expect(await store.cancelFaultExternalWait(system.id, cancellation)).toBeUndefined();
      await finish(next.inboxId);
      clock.advance(30);
      await store.recoverOperatorFaults();
      expect(await store.listQueuedForemanMessageIds()).toHaveLength(queued.length + 1);
    } finally {
      if (sync) sync.close();
      else await database!.close();
    }
  });
}

function produceVerifiedGift(store: SqliteStore, runId: string, operatorId: string) {
  const operator = store.getBusinessUnit(operatorId)!;
  const project = store.createIntake({ business_system_id: operator.businessSystemId, name: "Gift", skip_default_units: true });
  const machine = store.createBusinessUnit({ id: "machine-" + runId, businessSystemId: operator.businessSystemId, projectId: project.id,
    kind: "machine", name: "Gift", status: "ready", metadata: { authoredMachine: {} } });
  const claimed = store.claimUnitRun(runId, operatorId, "test")!;
  const digest = "sha256:" + "a".repeat(64);
  const refs = store.recordMachineOutputs({ machineId: machine.id, operatorId, runId, unitRunId: claimed.id, attempt: claimed.attempt,
    callId: "verified-" + claimed.id, products: [{ kind: "gift-card", summary: "Verified gift", files: [{ ref: "cas://" + digest, digest, path: "gift.png", size: 5 }] }] });
  store.completeUnitRun(claimed.id, "completed", refs);
}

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
    produceVerifiedGift(store, run.id, unit.id);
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
    const runAndComplete = (verificationFor?: typeof link, bareRef = false) => {
      const created = store.createBusinessRun(system.id, "foreman", {}, [], true, {}, { mode: "debug" }, { verificationFor })!;
      const [debug] = store.listUnitRuns(created.id);
      expect(store.prepareOperatorBinding(debug, unit)?.binding).toMatchObject({ model: "repaired" });
      if (bareRef) store.completeUnitRun(debug.id, "completed", ["material://validated-gift"]);
      else produceVerifiedGift(store, created.id, unit.id);
      return created.id;
    };
    runAndComplete();
    expect(store.getActionRequest(action)?.status).toBe("open");
    runAndComplete(link, true);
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
      await store.recoverOperatorFaults();
      expect(await store.listQueuedForemanMessageIds()).toEqual([]);
      const signal = (await store.listOperatorSignals(system.id))[0];
      const details = await store.db.query<{ details: string }>("SELECT details FROM operator_faults WHERE signal_id=?").get(String(signal.id));
      expect(JSON.parse(details!.details).evidence).toMatch(/^[a-f0-9]{64}$/);
      const { evidence, ...legacy } = JSON.parse(details!.details);
      await store.db.query("UPDATE operator_faults SET details=? WHERE signal_id=?").run(JSON.stringify(legacy), String(signal.id));
      await store.recoverOperatorFaults();
      expect(await store.listQueuedForemanMessageIds()).toEqual([]);
      await store.updateOperatorBinding(system.id, unit.id, { harnessRuntime: "codex", model: "repaired" });
      await store.recoverOperatorFaults();
      const [followup] = await store.listQueuedForemanMessageIds();
      expect(followup).toBeTruthy();
      expect(followup).not.toEqual(first);
      const linked = await store.getForemanMessage(followup);
      expect(store instanceof SqliteStore ? store.talkMessageMetadata(linked!.messageId) : (await store.getTalkMessage(linked!.messageId))!.metadata)
        .toMatchObject({ signal_id: signal.id, previous_inbox_id: first, unit_id: unit.id });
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
