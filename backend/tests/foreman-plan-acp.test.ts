import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AcpSpawn } from "../src/acp";
import { createAsyncApp } from "../src/async-server";
import { foremanPlanMarkdown } from "../src/foreman-plan-markdown";
import type { ForemanPlan } from "../src/foreman-plans";
import type { OfficialSpawn } from "../src/harness";

async function until<T>(check: () => Promise<T | undefined>): Promise<T> {
  const deadline = performance.now() + 10_000;
  while (performance.now() < deadline) {
    const result = await check();
    if (result !== undefined) return result;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("Foreman state did not reach the expected condition");
}

async function updateSystem(mailbox: string, index: number, systemId: string) {
  const id = "r-" + index.toString().padStart(32, "0");
  const file = join(mailbox, "requests", id + ".json");
  await Bun.write(file + ".part", JSON.stringify({
    id,
    op: "business.system.update",
    args: { systemId, hidden: true },
  }));
  renameSync(file + ".part", file);
  const result = join(mailbox, "responses", id + ".json");
  return until(async () => existsSync(result) ? JSON.parse(await Bun.file(result).text()) : undefined);
}

for (const withdrawFirst of [false, true]) test(withdrawFirst
  ? "async Foreman withdraws an ACP review while pending and approves its replacement in the same turn"
  : "async Foreman approves the ACP review in place and applies mailbox writes exactly once", { timeout: 30_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-foreman-plan-acp-"));
  const planBody = "# Verify the existing system\n\n1. Update system visibility.";
  const withdrawnBody = "# Obsolete proposal";
  const fencedExample = "~~~md\n<proposed_plan>\nLiteral example\n</proposed_plan>\n~~~";
  let systemId = "";
  let prompts = 0;
  let prompt = "";
  let writes = 0;
  let rejected: unknown;
  let applied: unknown;
  let withdraw!: () => void;
  let proposeReplacement!: () => void;
  const choices: string[] = [];
  const modeChanges: string[] = [];
  const acpSpawn: AcpSpawn = (_argv, { foremanMailbox }) => {
    const encoding = new TextEncoder();
    const decoding = new TextDecoder();
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const stdout = new ReadableStream<Uint8Array>({ start(streamController) { controller = streamController; } });
    const send = (value: object) => controller.enqueue(encoding.encode(JSON.stringify({ jsonrpc: "2.0", ...value }) + "\n"));
    const config = (currentValue: string) => [
      { id: "model", category: "model", type: "select", currentValue: "fixture", options: [{ value: "fixture", name: "Fixture" }] },
      { id: "collaboration_mode", category: "collaboration_mode", type: "select", currentValue, options: [
        { value: "default", name: "Default" }, { value: "plan", name: "Plan" },
      ] },
    ];
    const update = (update: object) => send({ method: "session/update", params: { sessionId: "session", update } });
    const requestReview = (id: number, planId: string, body: string) => {
      update({ sessionUpdate: "plan_update", plan: { type: "markdown", planId, content: body } });
      send({
        id, method: "session/request_permission",
        params: {
          sessionId: "session",
          toolCall: { kind: "switch_mode", toolCallId: "plan-review:" + planId, title: "Implement this plan?", rawInput: { plan: body } },
          options: [{ optionId: "implement_plan", kind: "allow_once" }, { optionId: "revise_plan", kind: "reject_once" }],
        },
      });
    };
    withdraw = () => update({ sessionUpdate: "plan_removed", planId: "obsolete" });
    proposeReplacement = () => {
      requestReview(992, "replacement", planBody);
      update({ sessionUpdate: "plan", entries: [{ content: "Update system visibility.", priority: "medium", status: "pending" }] });
    };
    let promptId: unknown;
    return {
      stdout,
      kill() { controller.close(); },
      stdin: {
        async write(bytes) {
          const rpc = JSON.parse(decoding.decode(bytes));
          if (rpc.method === "initialize") send({ id: rpc.id, result: { protocolVersion: 1 } });
          if (rpc.method === "session/new") send({ id: rpc.id, result: { sessionId: "session", configOptions: config("default") } });
          if (rpc.method === "session/set_config_option") {
            modeChanges.push(rpc.params.value);
            send({ id: rpc.id, result: { configOptions: config(rpc.params.value) } });
          }
          if (rpc.method === "session/prompt") {
            promptId = rpc.id;
            prompts++;
            prompt = rpc.params.prompt[0].text;
            rejected = await updateSystem(foremanMailbox!, 1, systemId);
            if (withdrawFirst) {
              update({ sessionUpdate: "agent_message_chunk", content: { type: "text",
                text: fencedExample + "\n\n<proposed_plan>\n" + withdrawnBody + "\n" } });
              requestReview(991, "obsolete", withdrawnBody);
            } else {
              requestReview(991, "replacement", planBody);
            }
          }
          const optionId = rpc.result?.outcome?.optionId;
          if ((rpc.id === 991 || rpc.id === 992) && optionId) choices.push(optionId);
          if (rpc.id === (withdrawFirst ? 992 : 991) && optionId === "implement_plan") {
            writes++;
            applied = await updateSystem(foremanMailbox!, 2, systemId);
            update({ sessionUpdate: "plan", entries: [{ content: "Update system visibility.", priority: "medium", status: "completed" }] });
            update({ sessionUpdate: "agent_message_chunk", content: { type: "text",
              text: (withdrawFirst ? "</proposed_plan>\n\n" : "") + "System visibility updated." } });
            send({ id: promptId, result: { stopReason: "end_turn" } });
          }
        },
      },
    };
  };
  const app = createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" }, acpSpawn });
  const request = (path: string, method = "GET", body?: object) => app.fetch(new Request("http://localhost" + path, {
    method, ...(body && { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
  }));
  try {
    const store = await app.store;
    systemId = (await store.createBusinessSystem({ name: "Native approval test" })).id;
    await store.saveHarnessProfile({ runtime: "codex", role: "foreman", model: "fixture", execution_mode: "native_host" });
    expect((await request("/api/async/foreman/plan-mode", "PATCH", { enabled: true })).status).toBe(200);
    const started = await request("/api/web/talk", "POST", { text: "Plan one system update", business_system_id: systemId });
    expect(started.status).toBe(202);
    const { foremanTurn: { id } } = await started.json() as { foremanTurn: { id: string } };
    const path = "/api/async/foreman/inbox/" + id + "/plan";
    const nativeReview = () => until(async () => {
      const result = await (await request(path)).json() as { plan: ForemanPlan | null };
      return result.plan?.nativeReview ? result.plan : undefined;
    });
    let plan = await nativeReview();
    if (withdrawFirst) {
      expect(plan.body).toBe(withdrawnBody);
      const oldVersion = plan.version;
      withdraw();
      const withdrawn = await until(async () => {
        const current = await store.getForemanPlan(id);
        return current?.status === "withdrawn" ? current : undefined;
      });
      expect(withdrawn).toMatchObject({ body: "", entries: [], nativeReview: false });
      expect(withdrawn.version).toBeGreaterThan(oldVersion);
      await until(async () => choices[0]);
      expect(choices).toEqual(["revise_plan"]);
      expect((await request(path + "/execute", "POST", { version: oldVersion })).status).toBe(409);
      expect((await store.getBusinessSystem(systemId))?.metadata.hidden).toBeUndefined();
      proposeReplacement();
      plan = await nativeReview();
      expect(plan.version).toBeGreaterThan(withdrawn.version);
      await until(async () => {
        const current = await store.getForemanPlan(id);
        return current?.entries[0]?.status === "pending" ? current : undefined;
      });
      expect((await store.getForemanPlan(id))?.nativeReview).toBe(true);
    }
    expect(plan).toMatchObject({ status: "ready", body: planBody, nativeReview: true });
    expect(prompt).toContain("你是本工厂厂长");
    expect(prompt).toContain("本轮只读 MAO 业务状态");
    expect(prompt).toContain("邮箱请求是控制面通信");
    expect(prompt).toContain("业务写入须经明确批准");
    expect(rejected).toMatchObject({ ok: false, error: { code: "FOREMAN_PLAN_READ_ONLY" } });
    expect((await store.getBusinessSystem(systemId))?.metadata.hidden).toBeUndefined();
    const executions = await Promise.all([
      request(path + "/execute", "POST", { version: plan.version }),
      request(path + "/execute", "POST", { version: plan.version }),
    ]);
    expect(executions.map(({ status }) => status)).toEqual([200, 200]);
    await until(async () => (await store.getForemanMessage(id))?.status === "done" ? true : undefined);
    expect(modeChanges).toEqual(["plan"]);
    expect(prompts).toBe(1);
    expect(writes).toBe(1);
    expect(choices).toEqual(withdrawFirst ? ["revise_plan", "implement_plan"] : ["implement_plan"]);
    expect(applied).toMatchObject({ ok: true });
    expect((await store.getBusinessSystem(systemId))?.metadata.hidden).toBe(true);
    expect(await store.getForemanPlanMode()).toBe(false);
    expect(await store.getForemanPlan(id)).toMatchObject({
      body: planBody, status: "executing", nativeReview: false, entries: [{ status: "completed" }],
    });
    if (withdrawFirst) {
      const replies = (await store.listTalkMessages()).filter(item => item.role === "foreman").map(item => item.body);
      expect(replies).toHaveLength(1);
      const reply = foremanPlanMarkdown(replies[0]);
      expect(reply.prose.trim()).toMatch(/^~~~md\n<proposed_plan>\nLiteral example\n<\/proposed_plan>\n~~~\n+System visibility updated\.$/);
      expect(reply.proposals.map(({ body, complete }) => ({ body, complete }))).toEqual([{ body: planBody, complete: true }]);
      expect(replies[0]).not.toContain(withdrawnBody);
    }
  } finally {
    await app.shutdown();
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("trusted container Codex CLI performs external research in plan mode and resumes its thread after approval", { timeout: 30_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-foreman-plan-cli-"));
  const sessionId = "1d5a8ffa-5d32-42fd-8123-c07d5e965b8c";
  const planBody = "# Verify the existing system\n\n1. Update system visibility.";
  const calls: string[][] = [];
  let systemId = "";
  let denied: unknown;
  const spawn: OfficialSpawn = async (argv, { foremanMailbox, foremanWorkspaceReadOnly }) => {
    calls.push(argv);
    if (!foremanMailbox) throw new Error("Missing fixture mailbox");
    const planning = calls.length === 1;
    expect(Boolean(foremanWorkspaceReadOnly)).toBe(false);
    const receipt = await updateSystem(foremanMailbox, calls.length, systemId);
    if (planning) denied = receipt;
    else expect(receipt).toMatchObject({ ok: true });
    const body = planning ? "<proposed_plan>\n" + planBody + "\n</proposed_plan>" : "System visibility updated.";
    const output = [
      { type: "thread.started", thread_id: sessionId },
      { type: "item.completed", item: { type: "agent_message", text: body } },
      { type: "turn.completed" },
    ].map(item => JSON.stringify(item) + "\n").join("");
    const stdout = new ReadableStream<Uint8Array>({ start(controller) {
      controller.enqueue(new TextEncoder().encode(output));
      if (!planning) controller.close();
    } });
    return { stdout, exited: planning ? new Promise<number>(() => {}) : Promise.resolve(0), kill() {} };
  };
  const app = createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" },
    ensureRuntime: async () => {}, spawn });
  const request = (path: string, method = "GET", body?: object) => app.fetch(new Request("http://localhost" + path, {
    method, ...(body && { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
  }));
  try {
    const store = await app.store;
    systemId = (await store.createBusinessSystem({ name: "CLI approval test" })).id;
    await store.saveHarnessProfile({ runtime: "codex", role: "foreman", model: "fixture", execution_mode: "trusted_container",
      image: "fixture/foreman@sha256:" + "e".repeat(64) });
    expect((await request("/api/async/foreman/plan-mode", "PATCH", { enabled: true })).status).toBe(200);
    const started = await request("/api/web/talk", "POST", { text: "Plan one system update", business_system_id: systemId });
    expect(started.status).toBe(202);
    const { foremanTurn: { id } } = await started.json() as { foremanTurn: { id: string } };
    const plan = await until(async () => (await store.getForemanMessage(id))?.status === "done" ? store.getForemanPlan(id) : undefined);
    expect(plan).toMatchObject({ status: "ready", body: planBody, nativeReview: false });
    expect(denied).toMatchObject({ ok: false, error: { code: "FOREMAN_PLAN_READ_ONLY" } });
    expect((await store.getBusinessSystem(systemId))?.metadata.hidden).toBeUndefined();
    expect(calls[0]).toContain("--dangerously-bypass-approvals-and-sandbox");
    const accepted = await request("/api/async/foreman/inbox/" + id + "/plan/execute", "POST", { version: plan.version });
    expect(accepted.status).toBe(200);
    await until(async () => (await store.getBusinessSystem(systemId))?.metadata.hidden === true ? true : undefined);
    expect(calls).toHaveLength(2);
    expect(calls[1].slice(0, 3)).toEqual(["codex", "exec", "resume"]);
    expect(calls[1]).toContain("--dangerously-bypass-approvals-and-sandbox");
    expect(calls[1]).toContain(sessionId);
    expect(calls[1].at(-1)).toContain(planBody);
  } finally {
    await app.shutdown();
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
