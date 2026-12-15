import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createApp } from "../src/server";
import { createAsyncApp } from "../src/async-server";
import { foremanDecisionContext, foremanPlanScope, type ForemanPlan } from "../src/foreman-plans";

test("async recovery dispatches no paused approval and resumes only its original inbox", { timeout: 30_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-paused-review-"));
  const dispatched: string[] = [];
  const open = () => createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://" + join(root, "state.db") },
    ensureRuntime: async () => {}, dispatchers: { foreman: async (inbox, store) => {
      if (await store.claimForemanMessage(inbox, "resumed")) dispatched.push(inbox);
    } } });
  let app = open();
  try {
    const store = await app.store;
    const { envelope: { id } } = await store.enqueueForemanTalk({ role: "user", body: "拟订计划", metadata: { foreman_mode: "plan" } });
    await store.claimForemanMessage(id, "review");
    await store.saveForemanPlan(id, "review", { body: "批准计划", entries: [], status: "ready", nativeReview: true });
    expect(await store.executeForemanPlan(id, 1)).toMatchObject({ code: 200, plan: { executionInboxId: id } });
    await store.pauseForemanMessage(id);
    // Also exercise paused records from before review tokens were cleared.
    await store.db.query("UPDATE foreman_plans SET review_token=? WHERE id=?").run("review", id);
    await app.recoverQueuedWork();
    await app.shutdown();
    app = open();
    const restarted = await app.store;
    await app.recoverQueuedWork();
    expect(await restarted.executeForemanPlan(id, 1)).toMatchObject({ code: 200, events: [], plan: { executionInboxId: id } });
    expect(dispatched).toEqual([]);
    expect((await restarted.getForemanMessage(id))?.status).toBe("paused");
    await restarted.resumeForemanMessage(id);
    await app.recoverQueuedWork();
    await app.recoverQueuedWork();
    expect(dispatched).toEqual([id]);
    expect(await restarted.ownsForemanClaim(id, "resumed", id)).toBe(true);
  } finally {
    await app.shutdown();
    rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
  }
});

test("sync commits a scoped Foreman question answer and the original inbox continuation exactly once", { timeout: 30_000 }, () => scopedAnswer("sync"));
test("async commits a scoped Foreman question answer and the original inbox continuation exactly once", { timeout: 30_000 }, () => scopedAnswer("async"));

async function scopedAnswer(mode: "sync" | "async") {
  const root = mkdtempSync(join(tmpdir(), "mao-question-api-"));
  const dispatched: string[] = [];
  const app = mode === "sync"
    ? createApp({ dbPath: ":memory:", legacyPath: ":memory:", storageRoot: root, dispatchWork: false })
    : createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" }, ensureRuntime: async () => {},
      dispatchers: { retryForeman: (id) => { dispatched.push(id); } } });
  try {
    const store = await app.store;
    const system = await store.createBusinessSystem({ name: "决策隔离" });
    const project = "createProject" in store
      ? await store.createProject({ name: "项目", businessSystemId: system.id })
      : store.createIntake({ name: "项目", business_system_id: system.id });
    const metadata = { business_system_id: system.id, project_id: project.id };
    const scope = foremanPlanScope(metadata);
    const ask = async (decisionKey: string) => {
      const { envelope } = await store.enqueueForemanTalk({ role: "user", body: "选择存储", metadata });
      const sourceRef = envelope.id;
      if ("pauseForemanTurn" in store) store.pauseForemanTurn(sourceRef, "queued");
      else await store.pauseForemanMessage(sourceRef);
      const input = { kind: "foreman_question" as const, businessSystemId: system.id, projectId: project.id,
        sourceRef, title: "存储", summary: "选择存储", idempotencyKey: sourceRef, payload: { decisionKey, options: ["local", "remote"] } };
      const card = await store.createHumanActionCard(input);
      const claimed = await store.claimHumanActionCard(card.id, "tester");
      const submit = (token = claimed!.claimToken, value = "local") => app.fetch(new Request(
        "http://localhost/api/v1/human-actions/" + card.id + "/answer", { method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ claim_token: token, answer: { action: "select", value } }) }));
      const replies = async () => (await store.listTalkMessages()).filter(item => item.metadata.foreman_question_id === card.id);
      return { sourceRef, input, card, submit, replies, token: claimed!.claimToken! };
    };
    const question = await ask("storage");
    expect((await question.submit("invalid")).status).toBe(409);
    expect(await question.replies()).toHaveLength(0);
    expect(await store.listForemanDecisions(foremanPlanScope({}))).toHaveLength(0);
    expect(await store.listForemanDecisions(scope)).toMatchObject([{ decisionKey: "storage", status: "pending", sourceTurnId: question.sourceRef }]);
    const answers = await Promise.all([question.submit(), question.submit()]);
    expect(answers.map(r => r.status)).toEqual([200, 200]);
    const duplicate = await question.submit(undefined, "remote");
    expect(duplicate.status).toBe(200);
    expect(await duplicate.json()).toMatchObject({ answer: { value: "local" } });
    await store.createHumanActionCard(question.input);
    expect(await question.replies()).toMatchObject([{ body: "local", metadata: { inbox_id: question.sourceRef } }]);
    expect(await store.db.query("SELECT id FROM human_action_answers WHERE card_id=?").all(question.card.id)).toHaveLength(1);
    expect((await store.getForemanMessage(question.sourceRef))?.status).toBe("queued");
    expect(foremanDecisionContext(await store.listForemanDecisions(scope))).toMatchObject({
      confirmedDecisions: [{ decisionKey: "storage", value: "local", sourceTurnId: question.sourceRef }], pendingDecisions: [] });
    expect(await store.listForemanDecisions(foremanPlanScope({}))).toHaveLength(0);
    expect(await store.listForemanDecisions(foremanPlanScope({ business_system_id: system.id }))).toHaveLength(0);
    const cancelled = await ask("cancelled");
    if ("cancelForemanTurn" in store) store.cancelForemanTurn(cancelled.sourceRef, "paused");
    else await store.cancelForemanMessage(cancelled.sourceRef);
    expect((await cancelled.submit()).status).toBe(409);
    expect(await cancelled.replies()).toHaveLength(0);
    expect((await store.listForemanDecisions(scope)).find(row => row.decisionKey === "cancelled")?.status).toBe("pending");
    expect(await store.db.query("SELECT id FROM human_action_answers WHERE card_id=?").all(cancelled.card.id)).toHaveLength(0);
    const mismatch = await ask("mismatch");
    await store.db.query("UPDATE human_action_cards SET project_id=NULL WHERE id=?").run(mismatch.card.id);
    expect((await mismatch.submit()).status).toBe(409);
    expect(await mismatch.replies()).toHaveLength(0);
    const rollback = await ask("rollback");
    await store.db.query(`CREATE TRIGGER fail_confirmation BEFORE UPDATE ON foreman_decisions
      WHEN NEW.status='confirmed' BEGIN SELECT RAISE(ABORT, 'simulate failed decision write'); END`).run();
    const rejectWrite = async () => store.answerForemanQuestion(rollback.card.id, rollback.token,
      { action: "select", value: "local" }, "tester");
    await expect(rejectWrite()).rejects.toThrow(mode === "sync" ? "simulate failed decision write" : "sqlite provider operation failed");
    expect(await rollback.replies()).toHaveLength(0);
    expect(await store.db.query("SELECT id FROM human_action_answers WHERE card_id=?").all(rollback.card.id)).toHaveLength(0);
    expect((await store.getForemanMessage(rollback.sourceRef))?.status).toBe("paused");
    expect((await store.listHumanActionCards()).find(card => card.id === rollback.card.id)?.status).toBe("claimed");
    await store.db.query("DROP TRIGGER fail_confirmation").run();
    if (mode === "async") expect(dispatched).toEqual([question.sourceRef]);
    expect((await rollback.submit()).status).toBe(200);
    expect(await rollback.replies()).toHaveLength(1);
    if (mode === "async") expect(dispatched).toEqual([question.sourceRef, rollback.sourceRef]);
    for (const value of [false, 0, null, ["local"], { key: "value" }]) {
      await store.saveForemanDecision(scope, "typed", value, question.sourceRef);
      expect((await store.listForemanDecisions(scope)).find(row => row.decisionKey === "typed")?.value).toEqual(value);
    }
  } finally {
    await app.shutdown();
    rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
  }
}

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
      expect((await reboot.getForemanMessage(reviewId))?.status).toBe("done");
      await call("/api/v1/foreman/plan-mode", "PATCH", { enabled: true });
      const paused = await (await call("/api/web/talk", "POST", { text: "批准后暂停" })).json();
      const pausedId = paused.foremanTurn.id;
      await reboot.claimForemanMessage(pausedId, "pausing");
      await reboot.saveForemanPlan(pausedId, "pausing", { ...patch, nativeReview: true });
      expect(await reboot.executeForemanPlan(pausedId, 1)).toMatchObject({ code: 200, plan: { executionInboxId: pausedId } });
      if ("pauseForemanTurn" in reboot) reboot.pauseForemanTurn(pausedId, "claimed", "pausing");
      else await reboot.pauseForemanMessage(pausedId);
      await app.shutdown();
      app = open();
      const restarted = await app.store;
      await restarted.recoverForemanPlanApprovals(() => {});
      await restarted.recoverForemanPlanApprovals(() => {});
      expect((await restarted.getForemanMessage(pausedId))?.status).toBe("paused");
      expect(await restarted.executeForemanPlan(pausedId, 1)).toMatchObject({ code: 200, plan: { executionInboxId: pausedId }, events: [] });
      if ("resumeForemanTurn" in restarted) restarted.resumeForemanTurn(pausedId);
      else await restarted.resumeForemanMessage(pausedId);
      await restarted.recoverForemanPlanApprovals(() => {});
      expect(await restarted.claimForemanMessage(pausedId, "resumed")).toBeTruthy();
      expect(await restarted.ownsForemanClaim(pausedId, "resumed", pausedId)).toBe(true);
      expect(await restarted.ownsForemanClaim(pausedId, "resumed", reviewId)).toBe(false);
      expect(await restarted.ownsForemanClaim(pausedId, "pausing", pausedId)).toBe(false);
      expect(await restarted.acceptForemanPlanReview(pausedId, "pausing", 1)).toBe(false);
      expect(await restarted.executeForemanPlan(pausedId, 1)).toMatchObject({ code: 200, plan: { executionInboxId: pausedId }, events: [] });
      expect((await restarted.listTalkMessages()).filter(item => item.metadata.foreman_plan_source === pausedId)).toHaveLength(0);
    } finally {
      await app.shutdown();
      rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
    }
  });
}
