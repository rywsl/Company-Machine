import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AsyncOperatorCoordinator } from "../src/async-coordinators";
import { AsyncBusinessStore } from "../src/async-db";
import { AsyncProviderStateDatabase } from "../src/state-database";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";

async function factory(dsn = "sqlite://:memory:") {
  const db = AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn }));
  const store = await AsyncBusinessStore.open(db);
  const system = await store.createBusinessSystem({ name: "Feedback factory" });
  const project = await store.createProject({ businessSystemId: system.id, name: "Project" });
  const unit = await store.createBusinessUnit({ id: "fixture-machine", businessSystemId: system.id, projectId: project.id, kind: "machine", name: "Machine", status: "ready", metadata: {} });
  return { store, system, project, unit };
}

test("async Foreman terminal replies and failures retain elapsed time", async () => {
  const { store } = await factory();
  try {
    const replied = await store.enqueueForemanTalk({ body: "reply timing" });
    const replyClaim = "reply-claim";
    expect(await store.claimForemanMessage(replied.envelope.id, replyClaim)).toBeTruthy();
    const reply = await store.replyForemanMessage(replied.envelope.id, "完成", {}, replyClaim);
    expect(reply?.envelope.status).toBe("done");
    expect(typeof reply?.envelope.elapsedMs).toBe("number");

    const failed = await store.enqueueForemanTalk({ body: "failure timing" });
    const failureClaim = "failure-claim";
    expect(await store.claimForemanMessage(failed.envelope.id, failureClaim)).toBeTruthy();
    const failure = await store.failForemanMessage(failed.envelope.id, "fixture failure", failureClaim);
    expect(failure?.status).toBe("failed");
    expect(typeof failure?.elapsedMs).toBe("number");
  } finally {
    await store.close();
  }
});

test("new_run converts feedback to exactly one runnable work item with its material", async () => {
  const { store, system, project } = await factory();
  try {
    const material = await store.createArtifact({ projectId: project.id, kind: "input", ref: "material://notes", recordType: "material", status: "sealed", metadata: {} });
    const feedback = "Rebuild from revised notes";
    const queued = await store.enqueueForemanTalk({ body: feedback }, { businessSystemId: system.id, projectId: project.id, feedback, materialRefs: [material.ref] });
    const id = queued.improvement!.id;
    expect((await store.getTalkMessage(queued.envelope.messageId))?.metadata).toMatchObject({ improvement_id: id, material_refs: [material.ref] });
    expect((await store.eventsAfter()).find(({ type }) => type === "business.improvement.created")?.data).toMatchObject({ id, feedback });
    const results = await Promise.all([
      store.planImprovement(system.id, id, { decision: "new_run" }),
      store.planImprovement(system.id, id, { decision: "new_run" }),
    ]);
    const [run] = await store.listBusinessRuns(system.id);
    expect(results.map((item) => item?.targetRunId)).toEqual([run.id, run.id]);
    expect(await store.listBusinessRuns(system.id)).toHaveLength(1);
    expect(results.flatMap((item) => item?.dispatchRunIds ?? [])).toEqual([run.id]);
    expect(run).toMatchObject({ trigger: "improvement", metadata: { improvement_id: id }, status: "queued" });
    const [pending] = await store.listUnitRuns(run.id);
    expect(pending.inputs).toEqual([material.ref]);
    expect(await store.listImprovements(system.id)).toMatchObject([{ targetRunId: run.id, status: "planned" }]);
    await store.claimUnitRun(run.id, pending.unitId, "production-claim");
    expect(await store.listImprovements(system.id)).toMatchObject([{ status: "running" }]);
    await store.completeUnitRun(pending.id, "completed", [], undefined, "production-claim");
    expect(await store.listImprovements(system.id)).toMatchObject([{ status: "completed" }]);
  } finally { await store.close(); }
});

test("a worker detects its claim being revoked through a separate state connection", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-claim-fence-"));
  const dsn = "sqlite://" + join(root, "state.db");
  const { store, system, unit } = await factory(dsn);
  const other = await AsyncBusinessStore.open(AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn })));
  let start!: (claimId: string) => void;
  const started = new Promise<string>((resolve) => { start = resolve; });
  let reportAbort!: (reason: Error) => void;
  const aborted = new Promise<Error>((resolve) => { reportAbort = resolve; });
  const worker = new AsyncOperatorCoordinator({ store, machine: async (_runId, unitRunId, state, claimId, signal) => {
    await new Promise<void>((resolve) => {
      signal?.addEventListener("abort", () => {
        reportAbort(signal.reason);
        resolve();
      }, { once: true });
      start(claimId);
    });
    await state.completeUnitRun(unitRunId, "completed", ["stale-output"], undefined, claimId);
  } });
  try {
    const run = await store.createBusinessRun({ businessSystemId: system.id });
    const [unitRun] = await store.listUnitRuns(run.id);
    const execution = worker.dispatch(run.id);
    const oldClaim = await started;
    const request = await other.createControl({ businessSystemId: system.id, targetKind: "machine", targetId: unit.id, kind: "restart", scope: "running" });
    const applied = await other.applyControl(system.id, request.id);
    expect(applied?.interrupted).toEqual([{ runId: run.id, unitRunId: unitRun.id, sessionId: oldClaim }]);
    expect(await other.claimUnitRun(run.id, unit.id, "replacement")).toMatchObject({ id: unitRun.id, sessionId: "replacement" });
    expect((await aborted).message).toBe("unit-run-claim-lost");
    await execution;
    expect(await other.getUnitRun(run.id, unitRun.id)).toMatchObject({ status: "running", sessionId: "replacement", outputs: [] });
  } finally {
    await worker.close();
    await store.close();
    await other.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("runtime restart aborts the selected machine worker and dispatches its replacement", async () => {
  const { store, system, project, unit } = await factory();
  const sibling = await store.createBusinessUnit({ id: "machine-sibling", businessSystemId: system.id, projectId: project.id, kind: "machine", name: "Sibling", status: "ready", metadata: {} });
  const run = await store.createBusinessRun({ businessSystemId: system.id });
  const runs = await store.listUnitRuns(run.id);
  const target = runs.find(({ unitId }) => unit.id === unitId)!;
  const other = runs.find(({ unitId }) => sibling.id === unitId)!;
  let startTarget!: () => void;
  let startSibling!: () => void;
  let finishSibling!: () => void;
  const targetStarted = new Promise<void>((resolve) => { startTarget = resolve; });
  const siblingStarted = new Promise<void>((resolve) => { startSibling = resolve; });
  const siblingReleased = new Promise<void>((resolve) => { finishSibling = resolve; });
  let targetAttempts = 0;
  let aborts = 0;
  const coordinator = new AsyncOperatorCoordinator({ store, machine: async (_runId, unitRunId, state, claimId, signal) => {
    if (unitRunId === target.id && ++targetAttempts === 1) {
      await new Promise<void>((resolve) => {
        signal?.addEventListener("abort", () => { aborts++; resolve(); }, { once: true });
        startTarget();
      });
      return;
    }
    if (unitRunId === other.id) {
      startSibling();
      await siblingReleased;
      signal?.throwIfAborted();
    }
    await state.completeUnitRun(unitRunId, "completed", [], undefined, claimId);
  } });
  try {
    const dispatch = coordinator.dispatch(run.id);
    await Promise.all([targetStarted, siblingStarted]);
    const request = await store.createControl({ businessSystemId: system.id, targetKind: "machine", targetId: unit.id, kind: "restart", scope: "running" });
    const result = await store.applyControl(system.id, request.id);
    await Promise.all((result?.interrupted ?? []).map((claim) => coordinator.cancelUnitRun(claim)));
    expect(aborts).toBe(1);
    expect((await store.getUnitRun(run.id, other.id))?.status).toBe("running");
    finishSibling();
    await dispatch;
    expect(targetAttempts).toBe(2);
    expect((await store.getBusinessRun(run.id))?.status).toBe("completed");
  } finally {
    finishSibling();
    await coordinator.close();
    await store.close();
  }
});

test("a runtime revision preserves the target identity and restarts only its old claim", async () => {
  const { store, system, project, unit } = await factory();
  try {
    const sibling = await store.createBusinessUnit({ id: "fixture-sibling", businessSystemId: system.id, projectId: project.id, kind: "machine", name: "Sibling", status: "ready", metadata: {} });
    const run = await store.createBusinessRun({ businessSystemId: system.id });
    const [old, other] = await Promise.all([
      store.claimUnitRun(run.id, unit.id, "old-machinery"),
      store.claimUnitRun(run.id, sibling.id, "sibling-machinery"),
    ]);
    const revision = await store.createRevision({ businessSystemId: system.id, targetKind: "machine", targetId: unit.id, patchSummary: "Reconfigure machine", activate: false });
    const control = await store.createControl({ businessSystemId: system.id, targetKind: "machine", targetId: unit.id, revisionId: revision.id, scope: "running", kind: "patch" });
    expect(await store.applyControl("other-system", control.id)).toBeUndefined();
    const applied = await store.applyControl(system.id, control.id);
    expect(applied).toMatchObject({ status: "applied", dispatchRunIds: [run.id], interrupted: [{ runId: run.id, unitRunId: old!.id, sessionId: old!.sessionId }] });
    expect(await store.getUnitRun(run.id, other!.id)).toMatchObject({ status: "running", sessionId: other!.sessionId });
    expect(await store.completeUnitRun(old!.id, "completed", [], undefined, old!.sessionId)).toBeUndefined();
    const renewed = await store.claimUnitRun(run.id, unit.id, "renewed-machinery");
    expect(renewed).toMatchObject({ id: old!.id, unitId: unit.id, sessionId: "renewed-machinery" });
    expect(await store.getUnitExecution(old!.id)).toMatchObject({ revision: { id: revision.id } });
    expect(await store.applyControl(system.id, control.id)).toMatchObject({ status: "applied", dispatchRunIds: [], interrupted: [] });
    expect(await store.listRevisions(system.id)).toMatchObject([{ id: revision.id, status: "active" }]);
  } finally { await store.close(); }
});

test("late grants cannot release a new attempt and parallel approvals dispatch once", async () => {
  const { store, system, project } = await factory();
  try {
    const operator = await store.createBusinessUnit({ id: "retry-permission", businessSystemId: system.id, projectId: project.id, kind: "operator", name: "Retry", status: "ready", metadata: {} });
    const run = await store.createBusinessRun({ businessSystemId: system.id });
    async function request(token: string) {
      const claimed = (await store.claimUnitRun(run.id, operator.id, token))!;
      return store.recordOperatorSignalAndWake({
        runId: run.id, unitRunId: claimed.id, unitId: operator.id, businessSystemId: system.id, projectId: project.id,
        kind: "permission_request", severity: "blocking", summary: token, source: "harness", requiresAction: true,
        permission_request: token === "write" ? { sourceWrite: true } : { network: "egress" },
      }, token, "waiting-foreman-action");
    }
    const a = await request("write");
    await store.claimForemanMessage(a.envelope!.id, "old");
    await store.cancelBusinessRun(run.id);
    expect(await store.ownsForemanClaim(a.envelope!.id, "old")).toBe(false);
    expect((await store.getActionRequest("action:" + a.signal.id))?.status).toBe("cancelled");
    await store.retryBusinessRun(run.id);
    const b = await request("network");
    const input = { businessSystemId: system.id, targetId: operator.id, signalId: String(a.signal.id), unitRunId: String(a.signal.unitRunId), grant: { sourceWrite: true } };
    await expect(store.grantOperatorPermission(input)).rejects.toThrow("PERMISSION_GRANT_SIGNAL_INVALID");
    await expect(store.prepareCapabilityResolution(input)).rejects.toThrow("PERMISSION_GRANT_SIGNAL_INVALID");
    expect(await store.db.query("SELECT waiting_foreman_id,attempt FROM unit_runs WHERE id=?").get(input.unitRunId))
      .toEqual({ waiting_foreman_id: b.envelope!.id, attempt: 2 });
    expect(await store.db.query("SELECT id FROM runtime_revisions").all()).toHaveLength(0);
    const approve = () => store.grantOperatorPermission({ ...input, signalId: b.signal.id, grant: { network: "egress" } });
    const approvals = await Promise.all([approve(), approve()]);
    expect(approvals.flatMap(item => item.dispatchRunIds)).toEqual([run.id]);
    expect(approvals[0]!.permissionGrant.id).toBe(approvals[1]!.permissionGrant.id);
  } finally { await store.close(); }
});

test("an approved Operator permission request commits a revision and resumes the blocked UnitRun atomically", async () => {
  const { store, system, project } = await factory();
  const operator = await store.createBusinessUnit({ id: "permission-operator", businessSystemId: system.id, projectId: project.id, kind: "operator", name: "Permission Operator", status: "ready", metadata: {} });
  try {
    const run = await store.createBusinessRun({ businessSystemId: system.id });
    const unitRun = (await store.listUnitRuns(run.id)).find(({ unitId }) => unitId === operator.id)!;
    expect(await store.claimUnitRun(run.id, operator.id, "blocked-session")).toMatchObject({ id: unitRun.id });
    const requested = await store.recordOperatorSignalAndWake({
      runId: run.id, unitRunId: unitRun.id, unitId: operator.id, businessSystemId: system.id, projectId: project.id,
      kind: "permission_request", severity: "blocking", summary: "需要写入项目来源", source: "harness", requiresAction: true,
      permission_request: { runAs: "sandbox", sourceWrite: true, network: "egress" },
    }, "blocked-session", "waiting-foreman-action");
    expect(requested.signal).toMatchObject({ kind: "permission_request", permissionRequest: { sourceWrite: true, network: "egress" } });
    const granted = await store.grantOperatorPermission({
      businessSystemId: system.id, targetId: operator.id, signalId: requested.signal.id,
      grant: { runAs: "sandbox", sourceWrite: true, network: "egress" }, scope: "queued", reason: "Foreman approved the requested source write",
    });
    expect(granted.revision).toMatchObject({ targetKind: "operator", targetId: operator.id, status: "active" });
    expect(granted).toMatchObject({ status: "applied", dispatchRunIds: [run.id], permissionGrant: { signalId: requested.signal.id } });
    expect(await store.getUnitRun(run.id, unitRun.id)).toMatchObject({ status: "queued", error: undefined, sessionId: undefined });
    expect((await store.listOperatorSignals(system.id)).find((item) => item.id === requested.signal.id)).toMatchObject({ status: "resolved" });
    expect(await store.getActionReceipt(`action:${requested.signal.id}`)).toMatchObject({ outcome: "applied" });
    expect(await store.getOperatorPermissionFeedback(unitRun.id)).toMatchObject([{ signalId: requested.signal.id, decision: "granted", grant: { sourceWrite: true } }]);
    expect((await store.eventsAfter()).some(({ type, data }) => type === "operator.permission.granted" && (data as any).signalId === requested.signal.id)).toBe(true);
    expect(await store.grantOperatorPermission({ businessSystemId: system.id, targetId: operator.id, signalId: requested.signal.id, grant: { sourceWrite: true, network: "egress" } })).toMatchObject({ permissionGrant: { id: granted.permissionGrant.id }, revision: { id: granted.revision.id } });
  } finally { await store.close(); }
});

test("returns a scoped decision to a paused Operator and fences replay and an identical request", async () => {
  const { store, system, project } = await factory();
  const operator = await store.createBusinessUnit({ id: "respond-operator", businessSystemId: system.id, projectId: project.id, kind: "operator", name: "Operator", status: "ready", metadata: {} });
  try {
    const run = await store.createBusinessRun({ businessSystemId: system.id });
    const unitRun = (await store.listUnitRuns(run.id)).find(({ unitId }) => unitId === operator.id)!;
    await store.claimUnitRun(run.id, operator.id, "first-claim");
    const request = {
      runId: run.id, unitRunId: unitRun.id, unitId: operator.id, businessSystemId: system.id, projectId: project.id,
      kind: "permission_request", severity: "blocking", summary: "请求写入项目来源", source: "harness", requiresAction: true,
      permission_request: { runAs: "root", sourceWrite: true },
    };
    const { signal, envelope } = await store.recordOperatorSignalAndWake(request, "first-claim", "waiting-foreman-action");
    await store.claimForemanMessage(envelope!.id, "decision-claim");
    const response = {
      businessSystemId: system.id, runId: run.id, unitRunId: unitRun.id, signalId: String(signal.id), inboxId: envelope!.id,
      decision: "denied" as const, reason: "只需要写工作区，token=not-for-operator", nextStep: "在工作区生成文件。",
    };
    expect(await store.respondToOperatorPermission({ ...response, inboxId: "unknown-inbox" })).toBeUndefined();
    expect(await store.respondToOperatorPermission(response)).toMatchObject({ runId: run.id, unitRunId: unitRun.id, resumed: true });
    expect(await store.respondToOperatorPermission(response)).toBeUndefined();
    await store.replyForemanMessage(envelope!.id, "对话结束。", {}, "decision-claim", "applied");
    expect(await store.getOperatorPermissionFeedback(unitRun.id)).toEqual([{
      signalId: signal.id, decision: "denied", reason: "只需要写工作区，token=[REDACTED]", nextStep: "在工作区生成文件。",
      requestedGrant: { runAs: "root", sourceWrite: true },
    }]);
    await store.claimUnitRun(run.id, operator.id, "next-claim");
    expect(await store.recordOperatorSignalAndWake(request, "next-claim", "waiting-foreman-action")).toMatchObject({ duplicate: true, signal: { status: "denied" } });
    expect((await store.getUnitRun(run.id, unitRun.id))?.status).toBe("running");
    const revised = await store.recordOperatorSignalAndWake({ ...request, permission_request: { sourceWrite: true } }, "next-claim", "waiting-foreman-action");
    expect(revised.duplicate).toBe(false);
    expect(revised.signal.id).not.toBe(signal.id);
  } finally { await store.close(); }
});
