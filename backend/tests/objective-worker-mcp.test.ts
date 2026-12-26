// @external-acceptance-file
import { expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AcpSpawn } from "../src/acp";
import { AsyncBusinessStore } from "../src/async-db";
import { AsyncRegistrySnapshots } from "../src/legacy/async-registry-snapshots";
import { AsyncRunRepository } from "../src/legacy/async-runs";
import { AsyncWarehouse } from "../src/legacy/async-warehouse";
import { request } from "../src/legacy/factoryctl";
import { canonicalBytes, canonicalJson, digestBytes, FakeClock, RandomIds } from "../src/legacy/foundation";
import { ObjectiveContractAuthority } from "../src/objective-authority";
import { ObjectiveDiscovery } from "../src/objective-discovery";
import { ObjectiveTaskDispatchStore } from "../src/objective-dispatch";
import { ObjectiveGrantStore } from "../src/objective-grants";
import { OfflineObjectiveWorkers } from "../src/objective-worker";
import { LocalBlobProvider } from "../src/providers";
import { AsyncProviderStateDatabase } from "../src/state-database";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";

const image = "registry.example/worker@sha256:" + "a".repeat(64);
const line = "Line:objective-upper@1";
const at = "2026-11-25T12:00:00.000Z";

async function prepare(root: string, db: AsyncProviderStateDatabase, clock: FakeClock, image: string) {
  const registry = join(root, "registry");
  cpSync("tests/fixtures/registry-m2", registry, { recursive: true });
  mkdirSync(join(registry, "agents"));
  const register = (path: string, kind: string, name: string, spec: object) => writeFileSync(join(registry, path), Bun.YAML.stringify({
    apiVersion: "mao/v1", kind, metadata: { name, version: 1 }, spec,
  }));
  register("lines/objective-upper.yaml", "Line", "objective-upper", {
    interface: { inputs: { note: { type: "note.text@1", requires: ["non_empty"] } } }, budget: { cap_usd: 0.25 },
    steps: { upper: { station: "upper@1", in: { note: "$inputs.note" } } }, keep: ["upper.note"],
  });
  register("runtimes/kimi-code.yaml", "OperatorRuntime", "kimi-code", {
    kind: "agent-cli", inject: { volume: image, mount: "/opt/operator" }, models_allowed: ["fixture"],
    invoke: { argv: ["kimi", "acp"], resume: ["kimi", "acp"], mcp: { format: "kimi-acp-run-start" } },
  });
  register("agents/text-worker.yaml", "Agent", "text-worker", {
    runtime: "kimi-code@1", charter: "Review notes", policy: "tool-default@1", lines: ["objective-upper@1"], budget: {},
  });
  const git = (...args: string[]) => {
    const result = Bun.spawnSync(["git", "-C", registry, "-c", "core.autocrlf=false", "-c", "core.hooksPath=.git/hooks",
      "-c", "user.name=Worker Fixture", "-c", "user.email=witness@example.invalid", "-c", "commit.gpgsign=false", ...args]);
    if (result.exitCode !== 0) throw new Error("fixture Registry Git command failed: " + args[0]);
    return result.stdout.toString().trim();
  };
  git("init", "--quiet", "--initial-branch=main", "--template=");
  git("add", ".");
  git("commit", "--quiet", "-m", "Freeze worker fixture");
  const epoch = git("rev-parse", "HEAD");
  writeFileSync(join(root, "factory.json"), JSON.stringify({ governance: { registry: "registry" } }));
  const blob = new LocalBlobProvider(join(root, "cas"));
  const snapshots = new AsyncRegistrySnapshots(db, blob);
  await snapshots.init();
  await snapshots.capture(registry, epoch);
  return snapshots.withSnapshot(epoch, async (snapshot) => {
  const store = new AsyncBusinessStore(db, { clock });
  await store.init();
  await ObjectiveDiscovery.open(root, db, blob, clock);
  await AsyncRunRepository.open(db, clock, new RandomIds());
  await db.exec('CREATE TABLE epoch_pointers (name VARCHAR(64) PRIMARY KEY, "commit" VARCHAR(128) NOT NULL)');
  await db.query('INSERT INTO epoch_pointers (name,"commit") VALUES (?,?)').run("active", epoch);
  const authority = await ObjectiveContractAuthority.open(db, clock);
  const contract = await authority.register({ key: "review/text", kind: "contract", summary: "Check text", scope: { subject: "factory" },
    data: { cases: [{ name: "text", kind: "job", subject: "station:upper@1", tags: ["normal"], uses_target: true,
      assert: "out.outputs.note[0].facts.has_lower == false" }] } }, "human:fixture");
  await authority.authorize(contract.id, snapshot, "human:fixture");
  const objective = await authority.registerObjective({ key: "review/objective", kind: "objective", summary: "Review text", scope: { subject: "factory" },
    requires: [contract.id], data: { contract: contract.id, intent: "Review text", observation_scope: "Authorized Runs" } }, "human:fixture");
  const grants = await ObjectiveGrantStore.open(db, clock);
  const grant = await grants.authorize(objective.id, { agents: ["text-worker"], lines: [line], every_s: 300, max_cycle_s: 3600,
    expires_at: "2026-11-25T13:00:00.000Z", total_usd: 1, daily_usd: 1 }, snapshot, "human:fixture");
  const warehouse = await AsyncWarehouse.open(root, db, clock);
  const bean = await warehouse.add({ type: "note.text@1.0", files: { "note.txt": join(registry, "fixtures", "note", "ok.txt") } });
  await warehouse.sealMany([[bean.id, { chars: 12 }]], null, bean.id);
  const cycleId = "cycle-1";
  const task = { id: "task-1", candidate: "c1", agent: "text-worker", line, inputs: { note: bean.id } };
  const plan = { kind: "objective_plan", data: { cycle_id: cycleId, disposition: "work", review_after_s: 600, tasks: [task] } };
  const planAsset = "asset:" + digestBytes(canonicalBytes(plan));
  await db.query("INSERT INTO asset_records (id,document,by_actor,created_at) VALUES (?,?,?,?)").run(planAsset, canonicalJson(plan), "foreman", at);
  const dispatches = await ObjectiveTaskDispatchStore.open(db, clock);
  await db.query("INSERT INTO objective_cycles (id,objective_id,number,state,plan_asset,checks,evidence,watermark,context,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)")
    .run(cycleId, grant.id, 1, "executing", planAsset, "[]", "{}", 0, canonicalJson({ epoch }), at);
  await db.query("UPDATE objectives SET active_cycle=? WHERE id=?").run(cycleId, grant.id);
  const { envelope } = await store.enqueueForemanTalk({ body: "Dispatch", role: "system", metadata: {} });
  const foreman = { cycleId, inboxId: envelope.id, claimToken: "fixture-claim" };
  await db.query("INSERT INTO objective_cycle_inboxes (cycle_id,inbox_id,objective_id,prepared_at) VALUES (?,?,?,?)").run(cycleId, envelope.id, grant.id, at);
  await store.claimForemanMessage(envelope.id, foreman.claimToken);
  const assignment = await dispatches.dispatch(snapshot, foreman, task.id);
  return { store, dispatches, blob, grants, grant, assignment };
  });
}

test("offline objective Worker scopes Kimi ACP run_start and run_get to its assigned Run", { timeout: 25_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-worker-mcp-test-"));
  const db = AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://" + join(root, "state.db") }));
  const clock = new FakeClock(new Date(at));
  let worker: OfflineObjectiveWorkers | undefined;
  let mailbox: string | undefined;
  try {
    const fixture = await prepare(root, db, clock, image);
    const results: any[] = [];
    const reads: any[] = [];
    const permissions: any[] = [];
    let fallback = false;
    const sessionId = "current-official-session";
    const acpSpawn: AcpSpawn = (argv, options) => {
      expect(argv).toEqual(["kimi", "--model", "fixture", "acp"]);
      expect(options).toMatchObject({ containerImage: image, network: "none", pullPolicy: "never" });
      const ctl = mailbox = options.objectiveWorkerMailbox!;
      expect(ctl).toBeTruthy();
      let output!: ReadableStreamDefaultController<Uint8Array>;
      const stdout = new ReadableStream<Uint8Array>({ start(controller) { output = controller; } });
      const emit = (message: object) => output.enqueue(new TextEncoder().encode(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n"));
      const mcp = async (method: string, params: object = {}) => (await request("mcp", {
        message: { jsonrpc: "2.0", id: 1, method, params },
      }, { ctl, pollIntervalMs: 15, timeoutMs: 2_000 })).result as { message: any };
      const permission = (id: string, title: string, session = sessionId, kind = "allow_once") => emit({
        id, method: "session/request_permission", params: { sessionId: session, toolCall: { title, toolCallId: id },
          options: [{ optionId: "approve_once", kind }, { optionId: "approve_always", kind: "allow_always" }] },
      });
      const call = (args: object = {}) => mcp("tools/call", { name: "run_start", arguments: args });
      const read = (run_id: string) => mcp("tools/call", { name: "run_get", arguments: { run_id } });
      let runId: string;
      return { stdout, kill() {}, stdin: { async write(bytes) {
        const frame = JSON.parse(new TextDecoder().decode(bytes));
        switch (frame.method) {
          case "initialize":
            emit({ id: frame.id, result: { protocolVersion: 1 } });
            break;
          case "session/new":
            expect(frame.params.mcpServers).toEqual([{ name: "factory", command: "/usr/local/bin/bun", args: ["/factory/objective-worker/bridge.mjs"], env: [] }]);
            expect((await mcp("initialize")).message.result.capabilities).toEqual({ tools: {} });
            expect((await mcp("tools/list")).message.result.tools.map(({ name }: { name: string }) => name)).toEqual(["run_start", "run_get"]);
            results.push((await call()).message.result);
            emit({ id: frame.id, result: { sessionId } });
            break;
          case "session/prompt":
            permission("wrong-tool", "mcp__foreign__run_start");
            permission("wrong-session", "mcp__factory__run_start", "old-session");
            permission("wrong-option", "mcp__factory__run_start", sessionId, "allow_always");
            permission("first", "mcp__factory__run_start");
            break;
          default:
            permissions.push(frame);
            if (frame.id === "first") {
              results.push((await call({ line: "Line:outside@1" })).message.error);
              results.push((await call()).message.result);
              results.push((await call()).message.result);
              runId = JSON.parse(results[2].content[0].text).run_id;
              reads.push((await read(runId)).message.result);
              expect(await fixture.grants.get(fixture.grant.id)).toMatchObject({ reserved_usd: 0.25, spent_usd: 0 });
              const runs = await AsyncRunRepository.open(db, clock, new RandomIds());
              await runs.transition(runId, "CANCELLING");
              await runs.transition(runId, "CANCELLED");
              await fixture.dispatches.settleRuns(10);
              permission("second", "mcp__factory__run_start");
            } else if (frame.id === "second") {
              results.push((await call()).message.result);
              permission("read-wrong", "mcp__factory__run_get");
            } else if (frame.id === "read-wrong") {
              reads.push((await read("another-run")).message.result);
              permission("read-exact", "mcp__factory__run_get");
            } else if (frame.id === "read-exact") {
              results.push((await call()).message.result);
              reads.push((await read(runId)).message.result);
              reads.push((await read(runId)).message.result);
              emit({ id: 3, result: { stopReason: "refusal" } });
            }
        }
      } } };
    };
    worker = new OfflineObjectiveWorkers({ ...fixture, root, ensureRuntime: async () => {}, enabled: async () => true, acpSpawn,
      spawn() { fallback = true; throw new Error("unexpected CLI fallback"); } });
    await worker.recover();
    const term = () => db.query("SELECT data FROM business_events WHERE type='objective.worker.dispatch.failed'").get();
    const deadline = performance.now() + 18_000;
    while (!await term() && performance.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 25));
    expect(await term()).toBeTruthy();
    expect(fallback).toBe(false);
    expect(permissions.slice(0, 3)).toMatchObject([
      { id: "wrong-tool", error: { code: -32601 } }, { id: "wrong-session", error: { code: -32601 } }, { id: "wrong-option", error: { code: -32601 } },
    ]);
    expect(permissions.slice(3)).toMatchObject(["first", "second", "read-wrong", "read-exact"].map((id) => ({
      id, result: { outcome: { outcome: "selected", optionId: "approve_once" } },
    })));
    expect(results[0]).toMatchObject({ isError: true });
    expect(results[1]).toMatchObject({ code: -32602 });
    const actualRun = JSON.parse(results[2].content[0].text);
    expect(actualRun.run_id).toBeTruthy();
    expect(results[3]).toMatchObject({ isError: true });
    expect(results[4]).toEqual(results[2]);
    expect(results[5]).toMatchObject({ isError: true });
    expect(reads[0]).toMatchObject({ isError: true });
    expect(reads[1]).toMatchObject({ isError: true });
    expect(JSON.parse(reads[2].content[0].text)).toMatchObject({ run_id: actualRun.run_id, state: "CANCELLED" });
    expect(JSON.parse(reads[2].content[0].text).as_of_seq).toBeGreaterThan(0);
    expect(reads[3]).toMatchObject({ isError: true });
    expect(await db.query("SELECT run_id,request_key FROM run_requests").all()).toEqual([{ run_id: actualRun.run_id, request_key: fixture.assignment.message_id }]);
    expect(await db.query("SELECT objective_id,cycle_id,task_id,parent_kind,parent_id FROM execution_origins WHERE kind='run' AND execution_id=?").get(actualRun.run_id))
      .toEqual({ objective_id: fixture.grant.id, cycle_id: "cycle-1", task_id: "task-1", parent_kind: "turn", parent_id: fixture.assignment.message_id + "/1" });
    expect(await fixture.grants.get(fixture.grant.id)).toMatchObject({ reserved_usd: 0, spent_usd: 0 });
    expect(await db.query("SELECT run_id,state FROM objective_task_results").all()).toEqual([{ run_id: actualRun.run_id, state: "CANCELLED" }]);
    expect(mailbox && existsSync(mailbox)).toBe(false);
  } finally {
    await worker?.close();
    await db.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 4 });
  }
});
