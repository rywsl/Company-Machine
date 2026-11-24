import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createAsyncApp } from "../src/async-server";

function processFor(lines: string[]) {
  const body = new TextEncoder().encode(`${lines.join("\n")}\n`);
  return {
    stdout: new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(body); controller.close(); } }),
    exited: Promise.resolve(0),
    kill() {},
  };
}

test("async app wakes the built-in Foreman coordinator after profile configuration", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-coordinator-"));
  const app = createAsyncApp({
    root,
    env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" },
    spawn: async () => processFor([
      JSON.stringify({ role: "assistant", content: "已完成规划" }),
      JSON.stringify({ type: "result", result: "已完成规划" }),
    ]),
  });
  try {
    const configure = await app.fetch(new Request("http://localhost/api/web/harnesses/configure", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ runtime: "claude-code", role: "foreman", model: "test-model", thinking_effort: "max", context_tokens: 500000 }),
    }));
    expect(configure.status).toBe(200);
    const queued = await app.fetch(new Request("http://localhost/api/web/talk", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "开始构建" }),
    }));
    expect(queued.status).toBe(202);
    await new Promise((resolve) => setTimeout(resolve, 500));
    const talk = await app.fetch(new Request("http://localhost/api/web/talk"));
    const messages = await talk.json() as Array<{ body: string }>;
    expect(messages.some((item) => item.body.includes("已完成规划"))).toBe(true);
  } finally {
    await app.shutdown();
    rmSync(root, { recursive: true, force: true });
  }
});

test("missing Foreman profile leaves a durable queued turn for later resume", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-coordinator-wait-"));
  const app = createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" } });
  try {
    const queued = await app.fetch(new Request("http://localhost/api/web/talk", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "等待配置" }),
    }));
    const item = await queued.json() as { foremanTurn: { id: string } };
    await new Promise((resolve) => setTimeout(resolve, 10));
    const inbox = await app.fetch(new Request("http://localhost/api/async/foreman/inbox"));
    const entries = await inbox.json() as { items: Array<{ id: string; status: string }> };
    expect(entries.items.find((entry) => entry.id === item.foremanTurn.id)?.status).toBe("queued");
  } finally {
    await app.shutdown();
    rmSync(root, { recursive: true, force: true });
  }
});

test("async Operator coordinator dispatches graph Machine units and propagates outputs", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-machine-"));
  const app = createAsyncApp({
    root,
    env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" },
    machine: async (_runId, unitRunId, store) => { await store.completeUnitRun(unitRunId, "completed", ["artifact://machine-output"]); },
  });
  try {
    const json = async (path: string, init: RequestInit = {}) => {
      const result = await app.fetch(new Request(`http://localhost${path}`, { headers: { "content-type": "application/json" }, ...init }));
      return { status: result.status, body: await result.json() as Record<string, any> };
    };
    const system = await json("/api/async/business-systems", { method: "POST", body: JSON.stringify({ name: "Machine graph" }) });
    const project = await json("/api/async/projects", { method: "POST", body: JSON.stringify({ business_system_id: system.body.id, name: "Machine project" }) });
    await json(`/api/async/business-systems/${system.body.id}/units`, { method: "POST", body: JSON.stringify({ id: "machine-1", kind: "machine", name: "Machine", project_id: project.body.id }) });
    await json(`/api/async/business-systems/${system.body.id}/graph`, { method: "POST", body: JSON.stringify({ nodes: [{ id: "machine-1", type: "machine" }], edges: [] }) });
    const run = await json(`/api/async/business-systems/${system.body.id}/runs`, { method: "POST", body: JSON.stringify({ inputs: ["material://input"] }) });
    expect(run.status).toBe(202);
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const current = await json(`/api/async/runs/${run.body.id}`);
      if (current.body.status === "completed") break;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const completed = await json(`/api/async/runs/${run.body.id}`);
    expect(completed.body.status).toBe("completed");
    expect(completed.body.units[0].outputs).toEqual(["artifact://machine-output"]);
  } finally {
    await app.shutdown();
    rmSync(root, { recursive: true, force: true });
  }
});

test("async Operator coordinator does not fall back to an unrelated Harness profile", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-binding-"));
  const app = createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" } });
  try {
    const json = async (path: string, init: RequestInit = {}) => {
      const result = await app.fetch(new Request(`http://localhost${path}`, { headers: { "content-type": "application/json" }, ...init }));
      return { status: result.status, body: await result.json() as Record<string, any> };
    };
    await json("/api/web/harnesses/configure", { method: "POST", body: JSON.stringify({ runtime: "claude-code", role: "operator", model: "test-model" }) });
    const system = await json("/api/async/business-systems", { method: "POST", body: JSON.stringify({ name: "Binding graph" }) });
    const project = await json("/api/async/projects", { method: "POST", body: JSON.stringify({ business_system_id: system.body.id, name: "Binding project" }) });
    await json(`/api/async/business-systems/${system.body.id}/units`, { method: "POST", body: JSON.stringify({ id: "operator-1", kind: "operator", name: "Operator", project_id: project.body.id, harness_runtime: "missing-runtime" }) });
    const run = await json(`/api/async/business-systems/${system.body.id}/runs`, { method: "POST", body: JSON.stringify({}) });
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const current = await json(`/api/async/runs/${run.body.id}`);
      if (current.body.units?.[0]?.status === "waiting_resources") break;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const completed = await json(`/api/async/runs/${run.body.id}`);
    expect(completed.body.units[0]).toMatchObject({ status: "waiting_resources", error: "operator-harness-not-configured" });
  } finally {
    await app.shutdown();
    rmSync(root, { recursive: true, force: true });
  }
});

test("async Foreman persists and resumes the official Harness session", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-coordinator-resume-"));
  const invocations: string[][] = [];
  const app = createAsyncApp({
    root,
    env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" },
    spawn: async (argv) => { invocations.push(argv); return processFor([JSON.stringify({ type: "assistant", content: "继续" }), JSON.stringify({ type: "result", result: "完成" })]); },
  });
  try {
    await app.fetch(new Request("http://localhost/api/web/harnesses/configure", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ runtime: "claude-code", role: "foreman", model: "test-model" }),
    }));
    for (const text of ["第一轮", "第二轮"]) {
      await app.fetch(new Request("http://localhost/api/web/talk", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }),
      }));
      for (let attempt = 0; attempt < 30; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 20));
        if (invocations.length >= (text === "第一轮" ? 1 : 2)) break;
      }
      await new Promise((resolve) => setTimeout(resolve, 120));
    }
    expect(invocations.length).toBe(2);
    expect(invocations[1]).toContain("--resume");
  } finally {
    await app.shutdown();
    rmSync(root, { recursive: true, force: true });
  }
});
