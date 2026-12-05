import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AcpSpawn } from "../src/acp";
import { createAsyncApp } from "../src/async-server";
import type { ForemanPlan } from "../src/foreman-plans";

async function until<T>(check: () => Promise<T | undefined>): Promise<T> {
  for (let i = 0; i < 150; i++) {
    const result = await check();
    if (result !== undefined) return result;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("Foreman state did not reach the expected condition");
}

async function conversion(mailbox: string, index: number, systemId: string) {
  const id = "r-" + index.toString().padStart(32, "0");
  const file = join(mailbox, "requests", id + ".json");
  await Bun.write(file + ".part", JSON.stringify({
    id,
    op: "business.conversion",
    args: { systemId, kind: "fixture", summary: "Plan approved", inputs: [], outputs: [] },
  }));
  renameSync(file + ".part", file);
  const result = join(mailbox, "responses", id + ".json");
  return until(async () => existsSync(result) ? JSON.parse(await Bun.file(result).text()) : undefined);
}

test("async Foreman approves the ACP review in place and applies mailbox writes exactly once", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-foreman-plan-acp-"));
  const planBody = "# Verify the existing system\n\n1. Record the conversion.";
  let systemId = "";
  let prompts = 0;
  let writes = 0;
  let rejected: unknown;
  let applied: unknown;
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
            rejected = await conversion(foremanMailbox!, 1, systemId);
            update({ sessionUpdate: "plan_update", plan: { type: "markdown", content: planBody } });
            send({
              id: 991, method: "session/request_permission",
              params: {
                sessionId: "session",
                toolCall: { kind: "switch_mode", toolCallId: "plan-review:fixture", title: "Implement this plan?", rawInput: { plan: planBody } },
                options: [{ optionId: "implement_plan", kind: "allow_once" }, { optionId: "revise_plan", kind: "reject_once" }],
              },
            });
          }
          if (rpc.id === 991 && rpc.result?.outcome?.optionId === "implement_plan") {
            writes++;
            applied = await conversion(foremanMailbox!, 2, systemId);
            update({ sessionUpdate: "plan", entries: [{ content: "Record the conversion.", priority: "medium", status: "completed" }] });
            update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Conversion recorded." } });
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
    const started = await request("/api/web/talk", "POST", { text: "Plan one conversion", business_system_id: systemId });
    expect(started.status).toBe(202);
    const { foremanTurn: { id } } = await started.json() as { foremanTurn: { id: string } };
    const path = "/api/async/foreman/inbox/" + id + "/plan";
    const plan = await until(async () => {
      const result = await (await request(path)).json() as { plan: ForemanPlan | null };
      return result.plan?.nativeReview ? result.plan : undefined;
    });
    expect(plan).toMatchObject({ status: "ready", body: planBody, nativeReview: true });
    expect(rejected).toMatchObject({ ok: false, error: { code: "FOREMAN_PLAN_READ_ONLY" } });
    expect((await store.listBusinessConversions(systemId)).length).toBe(0);
    const executions = await Promise.all([
      request(path + "/execute", "POST", { version: plan.version }),
      request(path + "/execute", "POST", { version: plan.version }),
    ]);
    expect(executions.map(({ status }) => status)).toEqual([200, 200]);
    await until(async () => (await store.getForemanMessage(id))?.status === "done" ? true : undefined);
    expect(modeChanges).toEqual(["plan"]);
    expect(prompts).toBe(1);
    expect(writes).toBe(1);
    expect(applied).toMatchObject({ ok: true });
    expect(await store.listBusinessConversions(systemId)).toHaveLength(1);
    expect(await store.getForemanPlanMode()).toBe(false);
    expect(await store.getForemanPlan(id)).toMatchObject({
      body: planBody, status: "executing", nativeReview: false, entries: [{ status: "completed" }],
    });
  } finally {
    await app.shutdown();
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
