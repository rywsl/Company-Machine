import { describe, expect, test } from "bun:test";
import { SqliteStore } from "../src/db";
import { decodeOfficialLine } from "../src/harness";
import { RuntimeRevisionStore } from "../src/runtime-revisions";
import { foremanQuestionFromSignal } from "../src/foreman-mailbox";
import { validateHumanActionAnswer } from "../src/human-action-cards";

describe("Operator signals", () => {
  test("cancels a claimed permission wait and rejects its late capability preflight after retry", () => {
    const store = new SqliteStore(":memory:");
    try {
      const system = store.createBusinessSystem({ name: "Retry" });
      const unit = store.createBusinessUnit({ id: "permission-op", businessSystemId: system.id, kind: "operator", name: "Operator", status: "ready", metadata: {} });
      const run = store.createBusinessRun(system.id, "manual", {}, [], true)!;
      function request(token: string) {
        const claimed = store.claimUnitRun(run.id, unit.id, token, { token, scope: "test", pid: process.pid })!;
        return store.waitForOperatorPermission({
          runId: run.id, unitRunId: claimed.id, unitId: unit.id, businessSystemId: system.id, kind: "permission_request",
          severity: "blocking", summary: token, refs: [], source: "harness", requiresAction: true, dedupeKey: token,
        }, [], token)!;
      }
      const a = request("write");
      store.claimForemanMessage(a.envelope.id, "old");
      const input = { businessSystemId: system.id, targetId: unit.id, unitRunId: a.signal.unitRunId, signalId: a.signal.id, grant: { sourceWrite: true } };
      const card = store.prepareCapabilityResolution(input)!;
      store.cancelBusinessRun(run.id);
      expect(store.ownsForemanClaim(a.envelope.id, "old")).toBe(false);
      expect(store.getActionRequest("action:" + a.signal.id)?.status).toBe("cancelled");
      expect(store.db.query("SELECT status FROM human_action_cards WHERE id=?").get(card.id)).toMatchObject({ status: "cancelled" });
      store.retryBusinessRun(run.id);
      const b = request("network");
      expect(() => store.prepareCapabilityResolution(input)).toThrow("PERMISSION_GRANT_SIGNAL_INVALID");
      const revisions = new RuntimeRevisionStore(store);
      expect(() => revisions.grantOperatorPermission(input)).toThrow("PERMISSION_GRANT_SIGNAL_INVALID");
      expect(store.db.query("SELECT waiting_foreman_id,attempt FROM unit_runs WHERE id=?").get(input.unitRunId))
        .toEqual({ waiting_foreman_id: b.envelope.id, attempt: 2 });
      expect(revisions.grantOperatorPermission({ ...input, signalId: b.signal.id, grant: { network: "bridge" } }).dispatchRunIds).toEqual([run.id]);
    } finally { store.close(); }
  });

  test("persists a Foreman message once and deduplicates retries", () => {
    const store = new SqliteStore(":memory:");
    const input = {
      runId: "run", unitRunId: "unit-run", unitId: "unit", businessSystemId: "system", projectId: "project",
      kind: "permission_request" as const, severity: "blocking" as const, summary: "需要安装 ffmpeg", refs: [],
      permissionRequest: { runAs: "root" as const, linuxCapabilities: ["CAP_NET_RAW"] },
      source: "script" as const, requiresAction: true, dedupeKey: "unit-run:permission_request:ffmpeg",
    };
    const first = store.enqueueOperatorSignal(input);
    const second = store.enqueueOperatorSignal(input);
    expect(first.duplicate).toBe(false);
    expect(second.duplicate).toBe(true);
    expect(store.listForemanInbox()).toHaveLength(1);
    expect(store.listOperatorSignals("system")).toMatchObject([{ status: "queued", summary: "需要安装 ffmpeg", permissionRequest: { runAs: "root", linuxCapabilities: ["CAP_NET_RAW"] } }]);
    const claimed = store.claimForemanMessage(first.envelope.id);
    expect(claimed?.status).toBe("claimed");
    expect(store.listOperatorSignals("system")[0]?.status).toBe("acknowledged");
    store.finishForemanTurn(first.envelope.id, {});
    expect(store.listOperatorSignals("system")[0]?.status).toBe("denied");
    expect(store.getActionReceipt(`action:${first.signal.id}`)).toMatchObject({ outcome: "returned", result: { decision: "revise" } });
    store.close();
  });

  test("decodes harness operator signal events", () => {
    expect(decodeOfficialLine(JSON.stringify({
      type: "mao.operator_signal", kind: "permission_request", severity: "blocking", summary: "需要权限",
    }))).toMatchObject({ type: "operator.signal", metadata: { kind: "permission_request" } });
  });

  test("normalizes question metadata nested in an official signal record", () => {
    expect(foremanQuestionFromSignal({
      type: "operator.signal",
      metadata: { kind: "question", summary: "选择承载系统", options: [{ value: "x", label: "复用 x" }] },
    })).toEqual({ summary: "选择承载系统", options: [{ value: "x", label: "复用 x" }] });
  });

  test("supports an optional free-form answer for structured Foreman questions", () => {
    expect(foremanQuestionFromSignal({
      kind: "question", summary: "选择承载系统", allow_custom: true,
      options: [{ value: "x", label: "复用 x" }],
    })).toMatchObject({ allowCustomInput: true });
    expect(foremanQuestionFromSignal({
      kind: "question", summary: "选择承载系统", allowCustomInput: false,
      options: [{ value: "x", label: "复用 x" }],
    })).toMatchObject({ allowCustomInput: false });
    expect(foremanQuestionFromSignal({
      kind: "question", summary: "选择承载系统", allow_custom: "yes",
      options: [{ value: "x", label: "复用 x" }],
    })).toBeUndefined();
    const card = { kind: "foreman_question" as const, payload: { options: [{ value: "x", label: "复用 x" }], allowCustomInput: true } };
    expect(validateHumanActionAnswer(card, { action: "select", value: "不复用，重新搭建" })).toEqual({ action: "select", value: "不复用，重新搭建" });
    expect(() => validateHumanActionAnswer({ ...card, payload: { ...card.payload, allowCustomInput: false } }, { action: "select", value: "不复用，重新搭建" })).toThrow("HUMAN_ACTION_OPTION_INVALID");
  });

  test("keeps a text-only Foreman reply open for a later action", () => {
    const store = new SqliteStore(":memory:");
    const signal = store.enqueueOperatorSignal({
      runId: "run-text", unitRunId: "unit-text", unitId: "unit", businessSystemId: "system", kind: "resource_request",
      severity: "blocking", summary: "需要项目工具", refs: [], source: "platform", requiresAction: true, dedupeKey: "text-only-action",
    });
    expect(store.claimForemanMessage(signal.envelope.id)?.status).toBe("claimed");
    store.finishForemanTurn(signal.envelope.id, { businessStatus: "no_change", businessReason: "仅回复了说明" });
    expect(store.getActionRequest(`action:${signal.signal.id}`)).toMatchObject({ status: "waiting_human" });
    expect(store.getActionReceipt(`action:${signal.signal.id}`)).toMatchObject({ outcome: "no_change", reason: "仅回复了说明" });
    expect(store.listOperatorSignals("system")[0]?.status).toBe("acknowledged");
    store.close();
  });

  test("applies a sync sandbox grant and requeues the waiting UnitRun", () => {
    const store = new SqliteStore(":memory:");
    const system = store.createBusinessSystem({ name: "Grant system" });
    const unit = store.createBusinessUnit({ id: "grant-operator", businessSystemId: system.id, kind: "operator", name: "Grant operator", status: "ready", metadata: {} });
    const run = store.createBusinessRun(system.id, "manual", {}, [], true)!;
    const unitRun = store.listUnitRuns(run.id)[0]!;
    store.db.query("UPDATE unit_runs SET status='waiting_resources',error='waiting-foreman-action' WHERE id=?").run(unitRun.id);
    const signal = store.enqueueOperatorSignal({
      runId: run.id, unitRunId: unitRun.id, unitId: unit.id, businessSystemId: system.id, kind: "permission_request",
      severity: "blocking", summary: "需要 root", refs: [], source: "platform", requiresAction: true, dedupeKey: "grant-signal",
    });
    const applied = new RuntimeRevisionStore(store).grantOperatorPermission({
      businessSystemId: system.id, targetId: unit.id, signalId: signal.signal.id,
      grant: { runAs: "root", linuxCapabilities: ["CAP_CHOWN"], readOnly: false, noNewPrivileges: false }, scope: "queued",
    });
    expect(applied.status).toBe("applied");
    expect(applied.revision.configuration).toMatchObject({ sandboxGrant: { runAs: "root", readOnly: false } });
    expect(store.getUnitRun(run.id, unitRun.id)).toMatchObject({ status: "queued", error: undefined });
    expect(store.listOperatorSignals(system.id)).toMatchObject([{ status: "resolved" }]);
    expect(store.getActionReceipt(`action:${signal.signal.id}`)).toMatchObject({ outcome: "applied" });
    expect(store.getOperatorPermissionFeedback(unitRun.id)).toMatchObject([{ signalId: signal.signal.id, decision: "granted", grant: { runAs: "root" } }]);
  });

  test("returns the Foreman reason to the exact permission wait even when another operation applied", () => {
    const store = new SqliteStore(":memory:");
    const system = store.createBusinessSystem({ name: "Permission feedback" });
    const unit = store.createBusinessUnit({ id: "permission-operator", businessSystemId: system.id, kind: "operator", name: "Operator", status: "ready", metadata: {} });
    const run = store.createBusinessRun(system.id, "manual", {}, [], true)!;
    const otherRun = store.createBusinessRun(system.id, "manual", {}, [], true)!;
    const [unitRun] = store.listUnitRuns(run.id);
    const [otherUnitRun] = store.listUnitRuns(otherRun.id);
    const signal = store.enqueueOperatorSignal({
      runId: run.id, unitRunId: unitRun.id, unitId: unit.id, businessSystemId: system.id, kind: "permission_request",
      severity: "blocking", summary: "请求把项目来源改为可写", refs: [], source: "harness", requiresAction: true,
      permissionRequest: { sourceWrite: true }, dedupeKey: "return-permission",
    });
    store.db.query("UPDATE unit_runs SET status='waiting_resources',error='waiting-foreman-action',waiting_foreman_id=? WHERE id=?").run(signal.envelope.id, unitRun.id);
    store.claimForemanMessage(signal.envelope.id);
    store.finishForemanTurn(signal.envelope.id, { businessStatus: "applied", reply: { body: "请将生成文件写到工作区。", metadata: {} } });
    expect(store.getForemanMessage(signal.envelope.id)?.businessStatus).toBe("no_change");
    expect(store.getActionRequest(`action:${signal.signal.id}`)?.status).toBe("resolved");
    expect(store.getOperatorPermissionFeedback(unitRun.id)).toMatchObject([{
      signalId: signal.signal.id, decision: "revise", reason: "请将生成文件写到工作区。", requestedGrant: { sourceWrite: true },
    }]);
    expect(store.getOperatorPermissionFeedback(otherUnitRun.id)).toEqual([]);
    store.recoverAppliedForemanActions();
    expect(store.getUnitRun(run.id, unitRun.id)?.status).toBe("queued");
    expect(store.resumeForemanAction(run.id, unitRun.id, signal.envelope.id)).toBeUndefined();
    expect(() => new RuntimeRevisionStore(store).grantOperatorPermission({ businessSystemId: system.id, targetId: unit.id, signalId: signal.signal.id, grant: { sourceWrite: true } })).toThrow("PERMISSION_GRANT_SIGNAL_INVALID");
    store.close();
  });

  test("preflights a sandbox grant before activating a revision when the Operator has no image", () => {
    const store = new SqliteStore(":memory:");
    const system = store.createBusinessSystem({ name: "Preflight system" });
    store.saveHarnessProfile({ runtime: "claude-code", role: "operator", baseUrl: "", model: "fixture", mode: "session" });
    const unit = store.createBusinessUnit({ id: "preflight-operator", businessSystemId: system.id, kind: "operator", name: "Operator", harnessRuntime: "claude-code", status: "ready", metadata: {} });
    const run = store.createBusinessRun(system.id, "manual", {}, [], true)!;
    const unitRun = store.listUnitRuns(run.id)[0]!;
    store.db.query("UPDATE unit_runs SET status='waiting_resources',error='waiting-foreman-action' WHERE id=?").run(unitRun.id);
    const signal = store.enqueueOperatorSignal({
      runId: run.id, unitRunId: unitRun.id, unitId: unit.id, businessSystemId: system.id, kind: "permission_request",
      severity: "blocking", summary: "需要 root", refs: [], source: "platform", requiresAction: true, dedupeKey: "preflight-signal",
    });
    const result = new RuntimeRevisionStore(store).grantOperatorPermission({
      businessSystemId: system.id, targetId: unit.id, signalId: signal.signal.id,
      grant: { runAs: "root", linuxCapabilities: ["CAP_CHOWN"] }, scope: "queued",
    });
    expect(result).toMatchObject({ needsHuman: true, state: "needs_human" });
    expect(store.db.query("SELECT COUNT(*) AS count FROM runtime_permission_grants").get()).toMatchObject({ count: 0 });
    expect(store.getUnitRun(run.id, unitRun.id)).toMatchObject({ status: "waiting_resources", error: "SANDBOX_GRANT_UNSUPPORTED" });
    expect(store.listHumanActionCards().find((card) => card.kind === "capability_resolution")).toBeDefined();
    expect(store.getActionReceipt(`action:${signal.signal.id}`)).toMatchObject({ outcome: "no_change" });
    store.close();
  });
});
