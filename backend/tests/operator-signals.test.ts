import { describe, expect, test } from "bun:test";
import { SqliteStore } from "../src/db";
import { decodeOfficialLine } from "../src/harness";
import { RuntimeRevisionStore } from "../src/runtime-revisions";

describe("Operator signals", () => {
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
    expect(store.listOperatorSignals("system")[0]?.status).toBe("resolved");
    store.close();
  });

  test("decodes harness operator signal events", () => {
    expect(decodeOfficialLine(JSON.stringify({
      type: "mao.operator_signal", kind: "permission_request", severity: "blocking", summary: "需要权限",
    }))).toMatchObject({ type: "operator.signal", metadata: { kind: "permission_request" } });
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
