import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SqliteStore } from "../src/db";
import { createApp, startServer } from "../src/server";
import { createUnitRunOwner, unitRunProcessScope } from "../src/unit-run-owner";
import { createAsyncApp } from "../src/async-server";
import { trackUnitCall } from "../src/unit-recovery";
import { hash, requirements } from "../src/execution-model";
import { canonicalBytes } from "../src/legacy/foundation";

test("recovery requires stopped allocations, current Machine receipts and settled browser effects before requeue", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-reviewed-call-"));
  const app = createApp({ storageRoot:root, dbPath:":memory:", legacyPath:":memory:", dispatchWork:false });
  const api = async (path:string, body?:object) => app.fetch(new Request("http://localhost/api/v1/" + path,
    body ? {method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)} : {}));
  try {
    const { store } = app;
    const { ledger, plane, resources } = await app.management.start();
    const system = store.createBusinessSystem({name:"Review"});
    const project = store.createIntake({name:"Review",business_system_id:system.id});
    const unitId = project.id + ":operator";
    const evidence = {reference:"service-review-9",conclusion:"Checked with the original service."};
    for (const scenario of ["machine","confirmed","failed"]) {
      const run = store.createBusinessRun(system.id)!;
      const active = store.claimUnitRun(run.id,unitId,"official",{...createUnitRunOwner(),pid:2147483647})!;
      const caller = {unitId,unitRunId:active.id,runId:run.id};
      const target = "browser:operator:" + unitId + ":submit:report";
      const taskId = "machine:" + hash(active.id);
      const executor = plane.ledger;
      let settle:()=>Promise<Response>;
      if (scenario === "machine") {
        const hostId = executor.localId;
        const binding = await executor.bind({kind:"service",resourceId:"machine:job",hostId,scope:system.id,
          action:"machine.call",expiresAt:Date.now()+120_000});
        await trackUnitCall(store.db,caller,hash(active.id),"execution");
        await trackUnitCall(store.db,caller,hash("web"),"browser");
        await store.db.query("INSERT INTO browser_machine_calls(id,revision,digest,state) VALUES(?,?,?,?)")
          .run(hash("web"),1,hash("web"),JSON.stringify({phase:"running",pending:{step:"submit"}}));
        await executor.submit({taskId,scope:system.id,releaseId:"release-1",action:"machine.call",
          inputs:[hash("source"),hash("input")],operation:{kind:"machine",entrypoint:"main.ts"},recoveryClass:"host_bound",
          requirements:requirements({hostId,bindings:[binding.resourceId]},"machine")});
        await executor.dispatch();
        const owner = (await executor.task(taskId))!.authority!;
        await executor.transition(owner,"accept");
        await executor.transition(owner,"start");
        await executor.revoke(binding.resourceId);
        expect(await executor.task(taskId)).toMatchObject({state:"result_unknown",hold:true});
        const proof = await resources.blob.put(canonicalBytes({stopped:owner.allocationId}));
        settle = () => api("allocations/"+taskId+"/release",{outcome:"stopped",allocationId:owner.allocationId,evidenceRef:"cas://"+proof});
      } else {
        const spec = {kind:"browser.operator.submit",target,payload:caller};
        const {result} = await ledger.run({scope:system.id,actor:"operator:"+unitId,operation:spec.kind,
          requestId:scenario,input:caller},async ctx=>{
          const id = await ctx.effect(spec);
          await trackUnitCall(ctx.db,caller,id,"interactive");
          return {result:await ledger.claimEffect(id,spec,async()=>{},60_000,ctx.db)};
        });
        await ledger.finishEffect(result,"uncertain");
        settle = () => api("effects/"+result.effectId+"/reconcile",{requestId:"observe-"+scenario,state:scenario,target,
          specHash:hash(spec.payload),fence:result.fence,evidence});
      }
      app.operator.reconcileInterruptedRuns();
      const review = (await (await api("recovery")).json()).items.find((row:{unit_run_id:string})=>row.unit_run_id===active.id);
      expect(review).toMatchObject({state:"open",reason:"UNIT_RESULT_UNKNOWN"});
      const path = "recovery/"+active.id+"/";
      const input = {reviewId:review.id,attempt:active.attempt,runId:run.id};
      const claim = async (requestId:string) => (await (await api(path+"claim",{...input,requestId})).json()).result.token;
      let token = await claim("claim");
      const resolve = async (requeue=true,requestId="retry") => (await api(path+"resolve",
        {...input,token,requeue,requestId,resolution:"not_applied",evidence})).json();
      expect((await resolve()).code).toBe(scenario==="machine"?"UNIT_RECOVERY_TASK_ACTIVE":"UNIT_RECOVERY_EFFECT_PENDING");
      expect((await settle()).status).toBe(200);
      if (scenario==="confirmed") {
        expect((await resolve()).code).toBe("UNIT_RECOVERY_EFFECT_APPLIED");
        expect(store.listUnitRuns(run.id).find(row=>row.id===active.id)?.status).toBe("waiting_resources");
        continue;
      }
      if (scenario==="machine") {
        expect((await resolve()).code).toBe("UNIT_RECOVERY_RECEIPT_REVIEW_REQUIRED");
        expect((await resolve(false,"review-web")).result.state).toBe("reviewed");
        token = await claim("claim-after-web");
        const receipt = await resources.blob.put(canonicalBytes({job:"interrupted"}));
        const owner = (await executor.task(taskId))!.authority!;
        await executor.observeReceipt(executor.localOwner,taskId,owner.allocationId,receipt);
        expect((await resolve()).code).toBe("UNIT_RECOVERY_RECEIPT_REVIEW_REQUIRED");
        const reviewed = await resolve(false,"review-job");
        expect(reviewed.result.state).toBe("reviewed");
        expect(new TextDecoder().decode(await resources.blob.get(reviewed.result.evidenceRef.slice(6)))).toContain(receipt);
        token = await claim("claim-reviewed");
      }
      expect((await resolve()).result.state).toBe("released");
      expect((await resolve()).replay).toBe(true);
      expect(store.listUnitRuns(run.id).find(row=>row.id===active.id)?.status).toBe("queued");
    }
  } finally {
    await app.shutdown();
    await rm(root,{recursive:true,force:true,maxRetries:3});
  }
});

test("stale UnitRuns fence pending calls until an administrator records evidence and explicitly releases them", { timeout: 20_000 }, async () => {
  for (const mode of ["sync", "async"] as const) {
    const root = mkdtempSync(join(tmpdir(), "mao-unit-review-"));
    const sync = mode === "sync" ? createApp({ storageRoot: root, dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false }) : undefined;
    const asynchronous = mode === "async" ? createAsyncApp({root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" }, dispatchers: {} }) : undefined;
    const app = (sync ?? asynchronous)!;
    const api = async (suffix: string, body?: object) => app.fetch(new Request("http://localhost/api/v1/recovery" + suffix,
      body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}));
    try {
      const store = await app.store;
      const system = await store.createBusinessSystem({name:"Recovery"});
      const project = store instanceof SqliteStore ? store.createIntake({name:"Recovery", business_system_id:system.id})
        : await store.createProject({name:"Recovery", businessSystemId:system.id});
      const unitId = project.id + ":operator";
      if (!(store instanceof SqliteStore)) await store.createBusinessUnit({ id: unitId, name: "Caller", kind: "operator",
        status: "ready", metadata: {}, projectId: project.id, businessSystemId: system.id });
      const { db } = await app.management.start();
      for (const kind of ["native", "browser", "database", "execution", "interactive"] as const) {
        const owner = { ...createUnitRunOwner(), pid: 2147483647 };
        const run = store instanceof SqliteStore ? store.createBusinessRun(system.id)! : await store.createBusinessRun({businessSystemId: system.id});
        const active = store instanceof SqliteStore ? store.claimUnitRun(run.id, unitId, "official", owner)!
          : (await store.claimUnitRun(run.id, unitId, owner.token))!;
        const caller = { unitId, unitRunId: active.id, runId: run.id };
        const call = "sha256:" + ({ native:"1", browser:"2", database:"3", execution:"4", interactive:"5" }[kind]).repeat(64);
        await trackUnitCall(store.db, caller, call, kind);
        if (kind === "browser") await store.db.query("INSERT INTO browser_machine_calls(id,revision,digest,state) VALUES(?,?,?,?)")
          .run(call,1,call,JSON.stringify({ phase: "running", steps: [] }));
        if (kind === "execution") await db.query("INSERT INTO execution_tasks(task_id,state,host_id,body) VALUES(?,?,?,?)")
          .run("machine:" + call, "running", "fixture", JSON.stringify({state:"running",spec:{ taskId:"machine:" + call }}));
        if (sync) sync.operator.reconcileInterruptedRuns();
        else expect(await (await asynchronous!.store).recoverStaleUnitRuns("9999-01-01T00:00:00.000Z")).toEqual([]);
        const check = async () => (await store.listUnitRuns(run.id)).find(row => row.id === active.id);
        const reason = kind === "browser" ? "UNIT_HOST_BOUND" : "UNIT_RESULT_UNKNOWN";
        expect(await check()).toMatchObject({ status:"waiting_resources", error:reason });
        expect((await check())?.sessionId).toBeUndefined();
        expect(await store.claimUnitRun(run.id, unitId, "other")).toBeUndefined();
        expect(await store.resumeResourceRuns()).toEqual([]);
        const list = await (await api("")).json();
        const review = list.items.find((row: {unit_run_id: string}) => row.unit_run_id === active.id);
        expect(review).toMatchObject({state:"open", reason});
        expect(review).not.toHaveProperty("claim_token");
        const input = { reviewId:review.id, runId:run.id, attempt:active.attempt };
        const claim = "/" + active.id + "/claim", resolve = "/" + active.id + "/resolve";
        const claimed = await (await api(claim, { ...input, requestId:"claim" })).json();
        expect(claimed.result.token).toBeTruthy();
        expect((await api(claim, { ...input, requestId:"rival" })).status).toBe(409);
        const command = { ...input, requestId:"resolve", token:claimed.result.token, requeue:kind !== "database",
          resolution: kind === "browser" ? "rebound" : kind === "database" ? "applied" : "not_applied" };
        expect((await api(resolve, command)).status).toBe(409);
        const evidence = {reference:"review-123", conclusion:"Checked the original receipt."};
        expect((await api(resolve, {...command,evidence,token:"other"})).status).toBe(409);
        expect((await api(resolve, {...command,evidence,resolution:"applied",requeue:true})).status).toBe(409);
        expect((await check())?.status).toBe("waiting_resources");
        if (kind === "execution") {
          expect((await api(resolve, { ...command, evidence })).status).toBe(409);
          await db.query("UPDATE execution_tasks SET state='result_unknown' WHERE task_id=?").run("machine:" + call);
        }
        const decided = await (await api(resolve, { ...command,evidence })).json();
        expect(decided.result.evidenceRef).toMatch(/^cas:\/\/sha256:/);
        expect((await (await api(resolve, { ...command,evidence })).json()).replay).toBe(true);
        expect((await check())?.status).toBe(kind === "database" ? "waiting_resources" : "queued");
        if (kind === "database") {
          expect((await api(claim, { ...input, requestId:"again" })).status).toBe(409);
          expect(await store.claimUnitRun(run.id, unitId, "replay")).toBeUndefined();
        }
      }
    } finally {
      await app.shutdown();
      await rm(root, { recursive:true, force:true, maxRetries:3 });
    }
  }
});

test("fences Operator outcomes and official session updates to the active claim", () => {
  const store = new SqliteStore(":memory:", ":memory:");
  try {
    const system = store.createBusinessSystem({ name: "Owner test" });
    const project = store.createIntake({ business_system_id: system.id, name: "Project" });
    const unitId = `${project.id}:operator`;
    const run = store.createBusinessRun(system.id)!;
    const owner = createUnitRunOwner();
    const unit = store.claimUnitRun(run.id, unitId, "session", owner)!;
    const stranger = createUnitRunOwner();

    store.noteUnitSession(unit.id, "wrong session", stranger.token);
    expect(store.getUnitRun(run.id, unit.id)?.sessionId).toBe("session");
    expect(store.completeUnitRun(unit.id, "completed")).toBeUndefined();
    expect(store.completeUnitRun(unit.id, "completed", [], undefined, stranger.token)).toBeUndefined();
    expect(store.interruptUnitRun(unit.id, stranger.token)).toBeUndefined();
    store.noteUnitSession(unit.id, "official session", owner.token);
    expect(store.completeUnitRun(unit.id, "completed", ["material://result"], undefined, owner.token)).toMatchObject({
      status: "completed", sessionId: "official session", outputs: ["material://result"],
    });
    expect(store.completeUnitRun(unit.id, "failed", [], "late failure", owner.token)).toBeUndefined();
  } finally { store.close(); }
});

test("startup settles only Operator claims whose local owner has exited", async () => {
  await checkStartupRecovery(false);
  // On Linux, also verify the recovered branch cannot bypass Machine delivery
  // by embedding a product in an otherwise successful Harness response.
  if (unitRunProcessScope) await checkStartupRecovery(true);
});

async function checkStartupRecovery(directProduct: boolean) {
  const root = mkdtempSync(join(tmpdir(), "mao-operator-recovery-"));
  const dbPath = join(root, "factory.db");
  const seed = new SqliteStore(dbPath, dbPath);
  let app: ReturnType<typeof startServer> | undefined;
  try {
    seed.saveHarnessProfile({ runtime: "codex", role: "operator", baseUrl: "", model: "fixture", mode: "session" });
    const system = seed.createBusinessSystem({ name: "Recovery DAG" });
    const source = seed.createIntake({ business_system_id: system.id, name: "Interrupted branch" });
    const target = seed.createIntake({ business_system_id: system.id, name: "Dependent branch" });
    const independent = seed.createIntake({ business_system_id: system.id, name: "Independent branch" });
    const sourceId = `${source.id}:operator`, targetId = `${target.id}:operator`, independentId = `${independent.id}:operator`;
    seed.updateBusinessSystemMetadata(system.id, { graph: { edges: [{ source: sourceId, target: targetId }] } });

    const dead = createUnitRunOwner();
    const run = seed.createBusinessRun(system.id, "test", {}, [], true)!;
    const interrupted = seed.claimUnitRun(run.id, sourceId, "session-dead", { ...dead, pid: 2147483647 })!;
    seed.db.query("UPDATE unit_runs SET outputs=? WHERE id=?").run(JSON.stringify(["material://retained"]), interrupted.id);
    const retained: string[] = [];
    for (const owner of [createUnitRunOwner(), { ...createUnitRunOwner(), pid: 2147483647, scope: "foreign-scope" }, undefined]) {
      const other = seed.createBusinessRun(system.id, "test", {}, [], true)!;
      retained.push(seed.claimUnitRun(other.id, sourceId, "session-retained", owner)!.id);
    }
    seed.close();

    const launches: string[] = [];
    app = startServer({
      port: 0, dbPath, legacyPath: dbPath,
      operator: { spawn: (argv) => {
        launches.push(argv.at(-1) ?? "");
        const body = new TextEncoder().encode([
          ...(directProduct ? [{ type: "mao.record", record_type: "material", kind: "build.report", ref: "material://recovered-output", title: "Recovery report", summary: "Queued branch completed" }] : []),
          { type: "result", text: "Queued branch completed" },
        ].map(record => JSON.stringify(record)).join("\n") + "\n");
        return { stdout: new ReadableStream({ start(controller) { controller.enqueue(body); controller.close(); } }), kill() {} };
      } },
    });
    const store = app.store;
    if (!unitRunProcessScope) {
      expect(store.getUnitRun(run.id, interrupted.id)).toMatchObject({ status: "failed", error: "CONTROL_PLANE_RESTART", sessionId: "session-dead" });
      expect(app.events.after().filter(({ type }) => type === "operator.run.failed").length).toBe(1);
      return;
    }
    const deadline = Date.now() + 2000;
    const terminal = directProduct ? "failed" : "completed";
    while (store.listUnitRuns(run.id).find(({ unitId }) => unitId === independentId)?.status !== terminal && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(launches).toHaveLength(1);
    const statuses = new Map(store.listUnitRuns(run.id).map((unit) => [unit.unitId, unit]));
    expect(statuses.get(sourceId)).toMatchObject({ status: "failed", error: "CONTROL_PLANE_RESTART", sessionId: "session-dead", outputs: ["material://retained"] });
    expect(statuses.get(targetId)).toMatchObject({ status: "blocked", error: "predecessor-failed" });
    const branch = statuses.get(independentId)!;
    expect(branch.status).toBe(terminal);
    expect(branch.outputs).toEqual([]);
    expect(store.listArtifacts(independent.id)).toEqual([]);
    if (directProduct) expect(branch.error).toBe("operator-direct-product-forbidden");
    expect(store.getBusinessRun(run.id)?.status).toBe("failed");
    for (const id of retained) expect(store.db.query("SELECT status FROM unit_runs WHERE id=?").get(id)).toEqual({ status: "running" });
    app.operator.reconcileInterruptedRuns();
    const failures = app.events.after().filter(({ type }) => type === "operator.run.failed");
    expect(failures.map(({ data }) => data)).toMatchObject([
      { id: interrupted.id, error: "CONTROL_PLANE_RESTART" },
      ...(directProduct ? [{ id: branch.id, error: "operator-direct-product-forbidden" }] : []),
    ]);
  } finally {
    await app?.shutdown();
    seed.close();
    await rm(root, { recursive: true, force: true, maxRetries:3 });
  }
}
