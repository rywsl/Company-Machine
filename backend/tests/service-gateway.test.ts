import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Context, CounterIds, FakeClock, LocalProvider, loadSnapshot, Runner, Snapshot } from "../src/legacy";
import { AsyncApprovalRepository } from "../src/legacy/async-approvals";
import { AsyncReceiptRepository } from "../src/legacy/async-receipts";
import { AsyncJobRepository } from "../src/legacy/async-repositories";
import { AsyncRunner } from "../src/legacy/async-runner";
import { AsyncWarehouse } from "../src/legacy/async-warehouse";
import { FactoryError } from "../src/legacy/errors";
import { mcpManifest, openapiToTools, ServiceGateway } from "../src/legacy/service-gateway";
import { AsyncProviderStateDatabase } from "../src/state-database";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";
import type { SandboxSpec } from "../runtime/podman";

const document = {
  openapi: "3.0.3",
  paths: {
    "/tasks": { post: { operationId: "submitTask", description: "Submit", parameters: [{ name: "body", schema: { type: "object" } }] } },
    "/tasks/{id}": { get: { operationId: "pollTask", parameters: [{ name: "id", in: "path", schema: { type: "string" } }] } },
    "/unrelated": { delete: { operationId: "deleteTask" } },
  },
};

test("maps the supported OpenAPI operations deterministically and honors an allow list", () => {
  expect(openapiToTools(document)).toEqual([]);
  expect(openapiToTools(document, ["pollTask", "submitTask"]).map(({ name, method, path }) => ({ name, method, path }))).toEqual([
    { name: "pollTask", method: "GET", path: "/tasks/{id}" },
    { name: "submitTask", method: "POST", path: "/tasks" },
  ]);
  expect(openapiToTools(document, ["submitTask"])).toHaveLength(1);
});

test("rejects invalid or missing named OpenAPI operations", () => {
  expect(() => openapiToTools({ openapi: "2.0", paths: {} })).toThrow("OpenAPI 文档必须是 3.x 对象");
  try { openapiToTools(document, ["missing"]); } catch (error) {
    expect(error).toBeInstanceOf(FactoryError);
    expect(error).toMatchObject({ code: "OPENAPI_UNSUPPORTED", detail: { missing: ["missing"] } });
  }
});

test("produces a stable Claude MCP manifest", () => {
  const tools = openapiToTools(document, ["submitTask"]);
  expect(mcpManifest(tools)).toEqual(mcpManifest(tools));
  expect(mcpManifest(tools)).toMatchObject({ mcpServers: { factory: { tools: [{ name: "submitTask", input_schema: { type: "object" } }] } } });
  expect(() => mcpManifest(tools, "unknown")).toThrow("不支持的 MCP manifest 格式");
});

test("AsyncRunner fetches a service workspace file through factoryctl and fences mount escapes", { timeout: 60_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-service-file-"));
  const outside = join(root, "outside");
  mkdirSync(outside);
  await Bun.write(join(outside, "note.txt"), "outside\n");
  let source = "/workspace/generated/note.txt";
  let submissions = 0;
  let urlReads = 0;
  let sandboxOpens = 0;
  const supplier = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    switch (new URL(request.url).pathname) {
      case "/openapi.json": return Response.json({ openapi: "3.0.3", paths: {} });
      case "/submit": submissions++; return Response.json({ id: "task-file" });
      case "/tasks/task-file": return Response.json({ done: true, source });
      case "/artifact.txt": urlReads++; return new Response("from URL\n");
      default: return new Response(null, { status: 404 });
    }
  } });
  const db = AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" }));
  const clock = new FakeClock();
  const ids = new CounterIds();
  class WorkspaceProvider extends LocalProvider {
    async open(spec: SandboxSpec) {
      sandboxOpens++;
      const workspace = spec.mounts.find(({ target }) => target === "/workspace");
      const output = spec.mounts.find(({ target }) => target === "/factory/out");
      if (workspace && output) {
        await Bun.write(join(workspace.source, "generated", "note.txt"), "from workspace\n");
        if (source === "/workspace/link/note.txt") symlinkSync(outside, join(workspace.source, "link"), "junction");
        if (source === "/workspace/generated/target-link.txt") {
          await Bun.write(join(workspace.source, "generated", "target-link.txt"), "must not overwrite\n");
          symlinkSync(outside, join(output.source, "note"), "junction");
        }
      }
      return super.open(spec);
    }
  }
  try {
    const base = await loadSnapshot("tests/fixtures/registry-m2");
    const station = base.key("Station", "service-source@1");
    const docs = structuredClone(base.docs);
    const machine = docs[base.key("Machine", base.spec(station).machine)].spec;
    machine.runtime.service = { name: "127.0.0.1", port: supplier.port };
    machine.operate = { long_task: { submit: "POST /submit", poll: "GET /tasks/{task_id}", task_id: "/id",
      done: "response.done == true", fetch: "[response.source]", poll_every: "1s" } };
    const snapshot = new Snapshot(base.root, base.epoch, docs, base.result);
    const jobs = await AsyncJobRepository.open(db, clock, ids);
    const warehouse = await AsyncWarehouse.open(root, db, clock, ids);
    const provider = new WorkspaceProvider({ "count-text": [Bun.argv[0], join(import.meta.dir, "../../tests/fakes/tools/count_text.ts")] });
    const runner = new AsyncRunner({
      root, jobs, warehouse, approvals: await AsyncApprovalRepository.open(db, clock, ids),
      receipts: await AsyncReceiptRepository.open(db, clock, ids),
      provider,
    });
    const run = async () => runner.run((await jobs.create({ station, epoch: snapshot.epoch, inputs: {}, params: {} })).id, snapshot);
    const sealedText = async () => {
      const job = await run();
      expect(job.state).toBe("SEALED");
      expect(await jobs.serviceOperationState(job.id)).toBe("completed");
      const bean = await warehouse.get(job.outputs.note[0]);
      return Bun.file(await warehouse.ensureLocal(bean.payload[0].digest)).text();
    };
    expect(await sealedText()).toBe("from workspace\n");
    expect(urlReads).toBe(0);
    for (const rejected of ["/workspace/../outside/note.txt", "/factory/in/note.txt", "/workspace/link/note.txt", "/workspace/generated/target-link.txt"]) {
      source = rejected;
      expect(await run()).toMatchObject({ state: "DEAD", error: { code: "SERVICE_FAILED" } });
    }
    expect(await Bun.file(join(outside, "note.txt")).text()).toBe("outside\n");
    expect(urlReads).toBe(0);
    source = new URL("/artifact.txt", supplier.url).href;
    expect(await sealedText()).toBe("from URL\n");
    expect(urlReads).toBe(1);
    expect(submissions).toBe(6);

    docs[station].spec.operator = { runtime: "fake-agent@1", model: "fake-model-1", tools: ["submitTask", "pollTask"] };
    docs[snapshot.key("OperatorRuntime", "fake-agent@1")].spec.invoke.mcp = { format: "claude-json", flag: "--mcp-config" };
    machine.runtime.instance = "resident";
    const priorOpens = sandboxOpens;
    const unavailable = { state: "DEAD", attempt: 1, error: {
      code: "SERVICE_AGENT_OPERATOR_UNAVAILABLE", detail: { station, runtime: "OperatorRuntime:fake-agent@1" },
    } };
    expect(await run()).toMatchObject(unavailable);
    await runner.reconcileInstances(snapshot);
    expect(sandboxOpens).toBe(priorOpens);
    expect(submissions).toBe(6);

    const local = Context.open(join(root, "synchronous"), { clock, ids });
    try {
      const synchronous = new Runner(local, snapshot, provider, { gateway: new ServiceGateway(local, snapshot) });
      const job = synchronous.jobs.create({ station, epoch: snapshot.epoch, inputs: {}, params: {} });
      expect(await synchronous.run(job.id)).toMatchObject(unavailable);
      expect(sandboxOpens).toBe(priorOpens);
      expect(submissions).toBe(6);
    } finally { local.close(); }
  } finally {
    await db.close();
    supplier.stop();
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("factoryctl service checks the configured origin at every redirect", { timeout: 60_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-service-redirect-"));
  const bodyFile = join(root, "request.json");
  await Bun.write(bodyFile, '{"task":"fixture"}');
  let foreignRequests = 0;
  let loopRequests = 0;
  const foreign = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch() {
    foreignRequests++;
    return Response.json({ result: "wrong origin" });
  } });
  const supplier = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    switch (new URL(request.url).pathname) {
      case "/redirect/relative":
        return new Response(null, { status: 308, headers: { location: "capture" } });
      case "/redirect/capture":
        return Response.json({ method: request.method, body: await request.text(), contentType: request.headers.get("content-type") });
      case "/keep-method":
        return new Response(null, { status: 307, headers: { location: "/redirect/capture" } });
      case "/switch-method":
        return new Response(null, { status: 303, headers: { location: "/redirect/capture" } });
      case "/through-same-origin":
        return new Response(null, { status: 307, headers: { location: "/outside-origin" } });
      case "/outside-origin":
        return new Response(null, { status: 307, headers: { location: foreign.url.href } });
      case "/loop":
        loopRequests++;
        return new Response(null, { status: 302, headers: { location: "/loop" } });
      default:
        return new Response(null, { status: 404 });
    }
  } });
  const run = async (action: string, args: string[]) => {
    const child = Bun.spawn([Bun.argv[0], join(import.meta.dir, "../src/legacy/factoryctl.ts"), "service", action, ...args], {
      env: { ...process.env, FACTORY_SERVICE_BASE_URL: supplier.url.href },
      stdout: "pipe", stderr: "ignore",
    });
    const [exitCode, stdout] = await Promise.all([child.exited, new Response(child.stdout).text()]);
    return { exitCode, stdout };
  };
  const readProtocol = async (action: string, path: string, method = "GET") => {
    const reply = await run(action, ["--method", method, "--path", path, ...(method === "POST" ? ["--body", bodyFile] : [])]);
    expect(reply.exitCode).toBe(0);
    return JSON.parse(reply.stdout);
  };
  const capture = { method: "GET", body: "", contentType: null };
  try {
    expect(await readProtocol("submit", "/keep-method", "POST")).toEqual({
      method: "POST", body: '{"task":"fixture"}', contentType: "application/json",
    });
    expect(await readProtocol("submit", "/switch-method", "POST")).toEqual(capture);
    expect(await readProtocol("poll", "/redirect/relative")).toEqual(capture);
    for (const [action, flag] of [["openapi", "--out"], ["fetch", "--dest"]]) {
      const file = join(root, action + ".json");
      const reply = await run(action, ["--url", new URL("/redirect/relative", supplier.url).href, flag, file]);
      expect(reply.exitCode).toBe(0);
      expect(JSON.parse(await Bun.file(file).text())).toEqual(capture);
    }

    const unavailable = join(root, "must-stay-absent.json");
    const escapedUrl = new URL("/through-same-origin", supplier.url).href;
    const commands: Array<[string, string[]]> = [
      ["submit", ["--method", "POST", "--path", "/through-same-origin", "--body", bodyFile]],
      ["poll", ["--method", "GET", "--path", "/through-same-origin"]],
      ["openapi", ["--url", escapedUrl, "--out", unavailable]],
      ["fetch", ["--url", escapedUrl, "--dest", unavailable]],
    ];
    for (const [action, args] of commands) {
      const reply = await run(action, args);
      expect(reply.exitCode).toBe(4);
    }
    expect(foreignRequests).toBe(0);
    expect(existsSync(unavailable)).toBe(false);
    const loop = await run("poll", ["--method", "GET", "--path", "/loop"]);
    expect(loop.exitCode).toBe(4);
    expect(loopRequests).toBe(21);
  } finally {
    supplier.stop();
    foreign.stop();
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
