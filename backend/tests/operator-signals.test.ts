import { describe, expect, test } from "bun:test";
import { SqliteStore } from "../src/db";
import { decodeOfficialLine } from "../src/harness";

describe("Operator signals", () => {
  test("persists a Foreman message once and deduplicates retries", () => {
    const store = new SqliteStore(":memory:");
    const input = {
      runId: "run", unitRunId: "unit-run", unitId: "unit", businessSystemId: "system", projectId: "project",
      kind: "permission_request" as const, severity: "blocking" as const, summary: "需要安装 ffmpeg", refs: [],
      source: "script" as const, requiresAction: true, dedupeKey: "unit-run:permission_request:ffmpeg",
    };
    const first = store.enqueueOperatorSignal(input);
    const second = store.enqueueOperatorSignal(input);
    expect(first.duplicate).toBe(false);
    expect(second.duplicate).toBe(true);
    expect(store.listForemanInbox()).toHaveLength(1);
    expect(store.listOperatorSignals("system")).toMatchObject([{ status: "queued", summary: "需要安装 ffmpeg" }]);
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
});
