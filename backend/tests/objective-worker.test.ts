// @external-acceptance-file
import { expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { withActiveAssetSnapshot } from "../src/asset-cli";
import { createAsyncApp } from "../src/async-server";
import type { HarnessHost } from "../src/foreman-host";
import { LocalProvider } from "../src/legacy/sandbox";
import { ObjectiveContractAuthority } from "../src/objective-authority";
import { ObjectiveGrantStore } from "../src/objective-grants";
import { renderPrompt } from "../src/prompt-library";

test("objective planning and evidence prompts preserve the authorization branches in both languages", () => {
  for (const locale of ["zh-CN", "en-US"] as const) {
    const chinese = locale === "zh-CN";
    const evidence = renderPrompt("foreman.objective-evidence", locale);
    expect(evidence).toContain('{"kind":"job","id":');
    expect(/\p{Script=Han}/u.test(evidence)).toBe(chinese);
    for (const environment of ["local", "offline"]) for (const enabled of [true, false]) {
      const prompt = renderPrompt("foreman.objective-plan", locale, {
        objectiveId: "obj-17", cycleId: "cycle-31", environment, workEnabled: String(enabled),
      });
      expect(/\p{Script=Han}/u.test(prompt)).toBe(chinese);
      expect(prompt.includes(chinese ? "本机工作区" : "local workspace")).toBe(environment === "local");
      expect(prompt.includes(chinese ? "离线环境" : "offline environment")).toBe(environment === "offline");
      for (const field of ["obj-17", "cycle-31", "objective_plan", "requires", "beans", "review_after_s", "86400"]) expect(prompt).toContain(field);
      expect(prompt.includes("worker_lines")).toBe(enabled);
      expect(prompt.includes("available_inputs")).toBe(enabled);
      expect(prompt.includes(chinese ? "只能为 idle 或 blocked" : "idle or blocked only")).toBe(!enabled);
    }
  }
});

test("async recovery drives an objective from discovery through Worker submission and Foreman evaluation", { timeout: 60_000 }, () => exerciseObjective(false));
test("local objective planning, Worker execution and evaluation use private host workspaces", { timeout: 60_000 }, () => exerciseObjective(true));
test("HA native Objective waits for separate planning, Registry Worker and evidence permissions before claiming work", {timeout:60_000},()=>exerciseObjective(true,true));

async function exerciseObjective(local: boolean, controllers=false) {
  const root = mkdtempSync(join(tmpdir(), "mao-offline-work-"));
  const registry = join(root, "registry");
  const dbFile = join(root, "factory.db");
  const env = { ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] =>
    typeof entry[1] === "string" && entry[0] !== "FACTORY_REGISTRY")), FACTORY_ROOT: root, FACTORY_DB_PATH: dbFile, BUSINESS_DB_PATH: dbFile,
    MAO_STORAGE_MODE: "local", MAO_STATE_PROVIDER: "sqlite", MAO_SQLITE_DSN: "sqlite://" + dbFile,
    MAO_BLOB_PROVIDER: "local", MAO_SECRET_PROVIDER: "local", MAO_VAULT_PATH: join(root, "vault.json"), MAO_VAULT_KEY_PATH: join(root, "vault.key") };
  const plannerImage = "local/planner@sha256:" + "a".repeat(64);
  const workerImage = "local/worker@sha256:" + "b".repeat(64);
  const line = "Line:note-trigger@1";
  const phases: string[] = [];
  const apps: ReturnType<typeof createAsyncApp>[] = [];
  const run = (argv: string[]) => {
    const result = Bun.spawnSync(argv, { env, stdout: "pipe", stderr: "pipe" });
    if (result.exitCode !== 0) throw new Error(new TextDecoder().decode(result.stderr));
    return new TextDecoder().decode(result.stdout).trim();
  };
  const git = (...args: string[]) => run(["git", "-C", registry, "-c", "core.autocrlf=false", ...args]);
  const provider = new LocalProvider({
    "upper-text": [Bun.argv[0], resolve("tests/fakes/tools/upper_text.ts")],
    "count-text": [Bun.argv[0], resolve("tests/fakes/tools/count_text.ts")],
  });
  const handled:string[]=[];
  const create = (id="A") => {
    const app = createAsyncApp({ root, env, runtime: provider, spawn: (argv, options) => {
      expect(options.network).toBe("none");
      if (local) {
        expect(options.pullPolicy).toBeUndefined();
        expect(options.containerImage).toBeUndefined();
        expect(options.cwd).toContain("mao-objective-");
      } else expect(options.pullPolicy).toBe("never");
      expect(options.env).toEqual({});
      handled.push(id);
      const prompt = argv.at(-1)!;
      const data = JSON.parse(prompt.slice(prompt.lastIndexOf("\n\n") + 2));
      let response: unknown;
      if (local ? data.agent === "Agent:text-worker@1" : options.containerImage === workerImage) {
        phases.push("worker");
        expect(data).toMatchObject({ agent: "Agent:text-worker@1", task: { line } });
        response = { action: "run_start" };
      } else if (Array.isArray(data.cases)) {
        phases.push("closeout");
        expect(options.containerImage).toBe(local ? undefined : plannerImage);
        const candidate = data.candidates.find((item: { subject: string }) => item.subject === "station:upper@1");
        expect(candidate?.id).toBeTruthy();
        expect(data.task_results).toMatchObject([{
          kind: "objective_task_result", objective_id: data.objective_id, cycle_id: data.cycle_id,
          task_id: candidate.task_id, run_id: candidate.run_id, state: "SUCCEEDED", epoch: data.epoch,
        }]);
        expect(data.task_results[0].event_id).toBeTruthy();
        expect(data.task_results[0].event_seq).toBeGreaterThan(0);
        response = { uppercase: { kind: "job", id: candidate.id } };
      } else {
        phases.push("discovery");
        expect(options.containerImage).toBe(local ? undefined : plannerImage);
        expect(data.worker_lines).toEqual({ "text-worker": [line] });
        const input = data.available_inputs[0];
        response = { key: "work/plan", kind: "objective_plan", summary: "Review observed notes", scope: { subject: "factory" },
          requires: [data.objective_asset_id, data.observation_asset], beans: [input.id], data: {
            cycle_id: cycleId, observations: [{ asset_id: data.observation_asset, note: "Authorized run output" }],
            candidates: [{ id: "c1", reason: "Check the output", evidence: [data.observation_asset] }], selected: ["c1"],
            tasks: [{ id: "t1", candidate: "c1", agent: "text-worker", line, inputs: { note: input.id } }],
            disposition: "work", review_after_s: 300, reason: "Check the domain result",
          } };
      }
      const result = JSON.stringify({ role: "assistant", content: JSON.stringify(response) }) + "\n" + JSON.stringify({ type: "result" }) + "\n";
      return { stdout: new Response(result).body!, exited: Promise.resolve(0), kill() {} };
    } });
    apps.push(app);
    return app;
  };
  let cycleId: string | undefined;
  try {
    cpSync("tests/fixtures/registry-m2", registry, { recursive: true });
    rmSync(join(registry, "lines", "note-every.yaml"));
    mkdirSync(join(registry, "agents"));
    writeFileSync(join(registry, "agents", "text-worker.yaml"), Bun.YAML.stringify({
      apiVersion: "mao/v1", kind: "Agent", metadata: { name: "text-worker", version: 1 },
      spec: { runtime: "claude-code@1", model: "offline", charter: "Review notes", policy: "tool-default@1", lines: ["note-trigger@1"], budget: {} },
    }));
    writeFileSync(join(registry, "runtimes", "claude-code.yaml"), Bun.YAML.stringify({
      apiVersion: "mao/v1", kind: "OperatorRuntime", metadata: { name: "claude-code", version: 1 },
      spec: { kind: "agent-cli", inject: { volume: workerImage, mount: "/opt/operator" }, invoke: { argv: ["claude"], resume: ["claude"] }, models_allowed: ["offline"] },
    }));
    writeFileSync(join(root, "factory.json"), JSON.stringify({ assets: { environment: { domain: "text" } },
      governance: { registry: "registry" }, foreman: { mode: "resident" }, continuity: { enabled: true } }));
    git("init", "--quiet", "--initial-branch=main", "--template=");
    git("add", ".");
    git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "--quiet", "-m", "Fixture");
    const epoch = git("rev-parse", "HEAD");
    run([Bun.argv[0], "run", "backend/src/cli.ts", "epoch", "init", epoch]);
    const first = create();
    const store = await first.store;
    const legacy = await first.legacy;
    const authority = await ObjectiveContractAuthority.open(store.db, store.clock);
    const contract = await authority.register({ key: "work/contract", kind: "contract", summary: "Check the text", scope: { subject: "factory" },
      data: { cases: [{ name: "uppercase", subject: "station:upper@1", kind: "job", tags: ["normal"], uses_target: true,
        assert: "out.fresh && !out.outputs.note[0].facts.has_lower" }] } }, "human:fixture");
    const grants = await ObjectiveGrantStore.open(store.db, store.clock);
    const target = await withActiveAssetSnapshot(store.db, first.storage.blob, root, async (snapshot) => {
      await authority.authorize(contract.id, snapshot, "human:fixture");
      const asset = await authority.registerObjective({ key: "work/target", kind: "objective", summary: "Evaluate text", scope: { subject: "factory" },
        requires: [contract.id], data: { contract: contract.id, intent: "Evaluate text", observation_scope: "Authorized Runs" } }, "human:fixture");
      return grants.authorize(asset.id, { agents: ["text-worker"], lines: [line], every_s: 300, max_cycle_s: 3600,
        expires_at: "2099-01-01T00:00:00.000Z", total_usd: 2, daily_usd: 2 }, snapshot, "human:fixture");
    });
    const input = await legacy.warehouse.add({ type: "note.text@1.0", files: { "note.txt": join(registry, "fixtures", "note", "ok.txt") } });
    await legacy.warehouse.sealMany([[input.id, { chars: 6, lines: 1, has_lower: true }]], null, input.id);
    await store.db.query("INSERT INTO runs (id,line,epoch,state,plan,plan_digest,inputs,outputs,budget_cap_usd,trigger,created_at,updated_at,sink_mode) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .run("prior-run", line, epoch, "SUCCEEDED", "{}", input.id, "{}", JSON.stringify({ note: [input.id] }), 0, "{}", target.next_due_at, target.next_due_at, "execute");
    await first.recoverQueuedWork();
    const started = await grants.get(target.id);
    cycleId = started.active_cycle ?? undefined;
    if (!cycleId) throw new Error(JSON.stringify({ started, events: await store.db.query("SELECT type,data FROM business_events WHERE type LIKE 'objective.%'").all() }));
    await store.saveHarnessProfile({ role: "foreman", runtime: "claude-code", model: "offline", ...(local ? { execution_mode: "native_host" } : { image: plannerImage, network: "none" }) });
    const second = create("B");
    await second.legacy;
    const blocked=new Set<string>();
    if(controllers) {
      for(const [id,business] of [["A",store],["B",await second.store]] as const) {
        const host:HarnessHost={id,grant:async(_db,profile,scope,expected)=>{
          const worker=profile.role==="worker";
          if(worker ? id!=="B"||scope!==target.id||profile.id!=="Agent:text-worker@1"
            : id!=="A"||scope!=="factory"||profile.id!=="foreman:claude-code")return;
          const phase=worker?"worker":phases.includes("worker")?"closeout":"discovery";
          if(!expected&&!blocked.has(phase)){blocked.add(phase);return;}
          return {hostId:id,ownerVersion:"synthetic",version:1,limit:1};
        }};
        Object.assign(business,{harnessHost:host});
      }
    }
    let cycle: { state: string; checks: string; evidence: string } | undefined;
    for (let tick = 0; tick < 150; tick++) {
      await first.recoverQueuedWork();
      await second.recoverQueuedWork();
      cycle = (await store.db.query<{ state: string; checks: string; evidence: string }>("SELECT state,checks,evidence FROM objective_cycles WHERE id=?").get(cycleId)) ?? undefined;
      if (cycle?.state === "completed" || cycle?.state === "failed") break;
      await new Promise<void>((done) => setTimeout(done, 50));
    }
    if (cycle?.state !== "completed") throw new Error(JSON.stringify({ cycle, phases,
      runs: await store.db.query("SELECT id,state,error FROM runs WHERE id<>'prior-run'").all(),
      jobs: await store.db.query("SELECT id,state,error FROM jobs").all(),
      events: await store.db.query("SELECT type,data FROM business_events WHERE type LIKE 'objective.%' ORDER BY seq").all(),
    }));
    const origin = await store.db.query<{ execution_id: string }>("SELECT execution_id FROM execution_origins WHERE kind='job' AND cycle_id=?").get(cycleId);
    expect(origin?.execution_id).toBeTruthy();
    expect(JSON.parse(cycle!.checks)).toEqual([{ case: "uppercase", passed: true, reason: "passed" }]);
    expect(JSON.parse(cycle!.evidence)).toEqual({ uppercase: { kind: "job", id: origin!.execution_id } });
    expect(phases).toEqual(["discovery", "worker", "closeout"]);
    if(controllers) {
      expect([...blocked]).toEqual(["discovery","worker","closeout"]);
      expect(handled).toEqual(["A","B","A"]);
      expect(await store.db.query("SELECT generation FROM objective_dispatches WHERE cycle_id=?").get(cycleId)).toEqual({generation:1});
      expect(await store.db.query("SELECT generation FROM objective_closeout_claims WHERE cycle_id=?").get(cycleId)).toEqual({generation:1});
    }
    expect(await grants.get(target.id)).toMatchObject({ active_cycle: null, spent_usd: 0, reserved_usd: 0 });
    expect(await store.db.query("SELECT COUNT(*) AS count FROM run_requests WHERE cycle_id=?").get(cycleId)).toEqual({ count: 1 });
  } finally {
    for (const app of apps.reverse()) await app.shutdown();
    rmSync(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 60 });
  }
}
