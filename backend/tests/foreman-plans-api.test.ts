import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createApp } from "../src/server";
import { createAsyncApp } from "../src/async-server";
import type { ForemanPlan } from "../src/foreman-plans";

for (const mode of ["sync", "async"] as const) {
  test(`${mode} persists the selected plan, scope and single execution across a restart`, { timeout: 30_000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-plan-api-"));
    const path = join(root, "state.db");
    const open = () => mode === "sync"
      ? createApp({ dbPath: path, legacyPath: ":memory:", storageRoot: root, dispatchWork: false })
      : createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://" + path }, ensureRuntime: async () => {} });
    let app = open();
    const call = (url: string, method = "GET", data?: unknown) => app.fetch(new Request("http://localhost" + url, {
      method, headers: { "content-type": "application/json" }, body: data === undefined ? undefined : JSON.stringify(data),
    }));
    try {
      const store = await app.store;
      const system = await store.createBusinessSystem({ name: "测试计划归属" });
      expect((await call("/api/v1/foreman/plan-mode", "PATCH", { enabled: true })).status).toBe(200);
      const talk = await (await call("/api/web/talk", "POST", { text: "拟订运行方案", business_system_id: system.id })).json();
      const id = talk.foremanTurn.id;
      expect(talk.message.metadata.foreman_mode).toBe("plan");
      expect(await store.claimForemanMessage(id, "worker")).toBeTruthy();
      const patch = { body: "# 运行方案\n\n1. 核对输入", entries: [], status: "ready" as const, nativeReview: false };
      expect(await store.saveForemanPlan(id, "stale", patch)).toBeUndefined();
      await store.saveForemanPlan(id, "worker", patch);
      const second = await store.saveForemanPlan(id, "worker", { ...patch, body: patch.body + "\n2. 启动运行" });
      expect(second?.version).toBe(2);
      await app.shutdown();
      app = open();
      const reboot = await app.store;
      expect(await reboot.getForemanPlanMode()).toBe(true);
      const planUrl = "/api/v1/foreman/inbox/" + id + "/plan";
      expect(await (await call(planUrl)).json()).toEqual({ plan: second });
      expect((await call(planUrl + "/execute", "POST", { version: 1 })).status).toBe(409);
      const results = await Promise.all([1, 2].map(() => call(planUrl + "/execute", "POST", { version: 2 })));
      expect(results.map(r => r.status)).toEqual([200, 200]);
      const executionResponse = await results[0].json() as { plan: ForemanPlan; foremanTurn?: { id: string; status: string; cancellable: boolean } };
      expect(executionResponse.plan.status).toBe("executing");
      expect(typeof executionResponse.plan.executionInboxId).toBe("string");
      expect(executionResponse.foremanTurn?.id).toBe(executionResponse.plan.executionInboxId);
      expect(typeof executionResponse.foremanTurn?.status).toBe("string");
      expect(typeof executionResponse.foremanTurn?.cancellable).toBe("boolean");
      const messages = (await reboot.listTalkMessages()).filter(item => item.metadata.foreman_plan_source === id);
      expect(messages).toHaveLength(1);
      expect(messages[0].body).toContain(second!.body);
      expect(messages[0].metadata).toMatchObject({ business_system_id: system.id, foreman_mode: "default", foreman_plan_version: 2 });
      expect(await reboot.getForemanPlanMode()).toBe(false);
      const withdrawnTalk = await (await call("/api/web/talk", "POST", { text: "Compare sources" })).json();
      const withdrawnId = withdrawnTalk.foremanTurn.id;
      await reboot.claimForemanMessage(withdrawnId, "reviewer");
      const ready = await reboot.saveForemanPlan(withdrawnId, "reviewer", patch);
      const removed = await reboot.saveForemanPlan(withdrawnId, "reviewer", { status: "withdrawn", body: "", entries: [], nativeReview: false });
      const withdrawnUrl = "/api/v1/foreman/inbox/" + withdrawnId + "/plan";
      expect(await (await call(withdrawnUrl)).json()).toMatchObject({ plan: { status: "withdrawn", version: removed!.version } });
      for (const version of [ready!.version, removed!.version]) {
        expect((await call(withdrawnUrl + "/execute", "POST", { version })).status).toBe(409);
      }
      expect((await reboot.listTalkMessages()).filter(item => item.metadata.foreman_plan_source === withdrawnId)).toHaveLength(0);
      const replacement = await reboot.saveForemanPlan(withdrawnId, "reviewer", patch);
      expect(replacement!.version).toBeGreaterThan(removed!.version);
      const [execute] = await Promise.all([
        reboot.executeForemanPlan(withdrawnId, replacement!.version),
        reboot.saveForemanPlan(withdrawnId, "reviewer", { status: "withdrawn", body: "", entries: [], nativeReview: false }),
      ]);
      expect((await reboot.getForemanPlan(withdrawnId))?.status).toBe(execute.code === 200 ? "executing" : "withdrawn");
      expect((await reboot.listTalkMessages()).filter(item => item.metadata.foreman_plan_source === withdrawnId)).toHaveLength(execute.code === 200 ? 1 : 0);
      await call("/api/v1/foreman/plan-mode", "PATCH", { enabled: true });
      expect(await (await call(planUrl + "/execute", "POST", { version: 2 })).json()).toMatchObject({ enabled: true, plan: { status: "executing" } });
      const reviewing = await (await call("/api/web/talk", "POST", { text: "审阅下一份计划" })).json();
      const reviewId = reviewing.foremanTurn.id;
      await reboot.claimForemanMessage(reviewId, "disconnected");
      await reboot.saveForemanPlan(reviewId, "disconnected", { ...patch, nativeReview: true });
      await call("/api/v1/foreman/inbox/" + reviewId + "/plan/execute", "POST", { version: 1 });
      await reboot.db.query("UPDATE foreman_outbox SET status='queued',claim_token=NULL WHERE id=?").run(reviewId);
      await reboot.recoverForemanPlanApprovals(() => {});
      await reboot.recoverForemanPlanApprovals(() => {});
      expect(await reboot.acceptForemanPlanReview(reviewId, "disconnected", 1)).toBe(false);
      expect((await reboot.listTalkMessages()).filter(item => item.metadata.foreman_plan_source === reviewId)).toHaveLength(1);
    } finally {
      await app.shutdown();
      rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
    }
  });
}
