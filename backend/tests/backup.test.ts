// @external-acceptance-file
import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, readdirSync, rmSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { AsyncBusinessStore } from "../src/async-db";
import { AsyncBusinessKernel } from "../src/async-kernel";
import { assertObjectiveOperationsResolved, createBackup, restoreBackup, stageDrainedBackup, verifyBackup } from "../src/backup";
import { AsyncDeliveryWebhookManager } from "../src/delivery-webhooks";
import { reviewEffect } from "../src/effect-review";
import { pendingUnitRecovery, resolveUnitRecovery } from "../src/unit-recovery-admin";
import { SqliteStore } from "../src/db";
import { Context } from "../src/legacy/context";
import { canonicalJson } from "../src/legacy/foundation";
import { compileRunPlan } from "../src/legacy/runplan";
import { LocalProvider } from "../src/legacy/sandbox";
import { ObjectiveContractAuthority } from "../src/objective-authority";
import { ObjectiveBudgetLedger } from "../src/objective-budget";
import { ObjectiveDiscovery } from "../src/objective-discovery";
import { ObjectiveTaskDispatchStore } from "../src/objective-dispatch";
import { ObjectiveGrantStore } from "../src/objective-grants";
import { registryRecovery } from "../src/registry-recovery";
import { LocalBlobProvider, LocalSecretProvider } from "../src/providers";
import { UnavailableVaultStore } from "../src/vault";
import { createGitGateway } from "../src/git-gateway";
import { mapRevision } from "../src/git-history";
import { verifyGatewayBundle } from "../src/git-recovery";
import { AsyncProviderStateDatabase } from "../src/state-database";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";
import { runCommand, type CommandResult } from "../runtime/podman";
import { resolveGitExecutable } from "../runtime/git";

test("objective backup trusts the current service journal over an earlier fetch event", () => {
  const db = new Database(":memory:");
  try {
    db.exec(`
      CREATE TABLE execution_origins (kind TEXT, execution_id TEXT);
      CREATE TABLE job_events (job_id TEXT, kind TEXT, data TEXT, seq INTEGER);
      CREATE TABLE service_operations (job_id TEXT, state TEXT);
      INSERT INTO execution_origins VALUES ('job','job-1');
      INSERT INTO job_events VALUES ('job-1','service.submit','{"task_id":"task-1"}',1), ('job-1','service.fetch','{}',2);
      INSERT INTO service_operations VALUES ('job-1','fetching'), ('other-job','submitting');
    `);
    const tables = new Set(["execution_origins", "job_events", "service_operations"]);
    expect(() => assertObjectiveOperationsResolved(db, tables)).toThrow("目标服务操作仍需对账");
    db.exec("UPDATE service_operations SET state='completed' WHERE job_id='job-1'");
    assertObjectiveOperationsResolved(db, tables);
  } finally {
    db.close();
  }
});

async function inTemporaryDirectory(run: (root: string) => Promise<void>): Promise<void> {
  const root = join("tmp", `backup-${randomUUID()}`);
  mkdirSync(root, { recursive: true });
  try { await run(root); }
  finally {
    if (process.platform === "win32") makeFixtureRemovable(root);
    for (let attempt = 1; ; attempt += 1) {
      try {
        rmSync(root, { recursive: true, force: true });
        break;
      } catch (error) {
        const code = (error as { code?: string }).code;
        if (attempt === 6 || process.platform !== "win32" || !["EBUSY", "EPERM", "ENOTEMPTY"].includes(code ?? "")) throw error;
        await new Promise((resolve) => setTimeout(resolve, attempt * 100));
      }
    }
  }
}

test("file backup refuses a remote state provider", async () => {
  const previousMode = process.env.MAO_STORAGE_MODE;
  const previousState = process.env.MAO_STATE_PROVIDER;
  process.env.MAO_STORAGE_MODE = "production";
  process.env.MAO_STATE_PROVIDER = "postgres";
  try {
    await expect(createBackup({ root: "tmp/remote-backup-source" }, "tmp/remote-backup-target"))
      .rejects.toMatchObject({ code: "BACKUP_UNSUPPORTED" });
  } finally {
    if (previousMode === undefined) delete process.env.MAO_STORAGE_MODE;
    else process.env.MAO_STORAGE_MODE = previousMode;
    if (previousState === undefined) delete process.env.MAO_STATE_PROVIDER;
    else process.env.MAO_STATE_PROVIDER = previousState;
  }
});

function makeFixtureRemovable(path: string): void {
  const info = lstatSync(path);
  if (info.isDirectory()) {
    for (const name of readdirSync(path) as string[]) makeFixtureRemovable(join(path, name));
  } else if (info.isFile() && (info.mode & 0o200) === 0) chmodSync(path, info.mode | 0o200);
}

async function git(root: string, ...args: string[]): Promise<string> {
  const result = await runCommand([resolveGitExecutable(), "-C", root, ...args], {
    env: { GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
  });
  const decoder = new TextDecoder();
  if (result.exitCode !== 0) throw new Error(decoder.decode(result.stderr));
  return decoder.decode(result.stdout).trimEnd();
}

function assertCliExit(operation: string, result: CommandResult, expected: number): void {
  if (result.exitCode === expected) return;
  const decoder = new TextDecoder();
  throw new Error(`factory command ${operation} exited ${result.exitCode} (expected ${expected})\n${decoder.decode(result.stderr)}${decoder.decode(result.stdout)}`);
}

async function registryFixture(root: string): Promise<string> {
  mkdirSync(root);
  await git(root, "init", "--template=", "--initial-branch", "main");
  await Bun.write(join(root, "station.yaml"), "name: example\n");
  await git(root, "add", "station.yaml");
  await git(root, "-c", "user.name=Backup Test", "-c", "user.email=backup@example.test", "-c", "commit.gpgsign=false", "commit", "--quiet", "-m", "Registry fixture");
  return git(root, "rev-parse", "HEAD");
}

test("backs up a shared WAL database and warehouse and restores business IDs and bytes", async () => inTemporaryDirectory(async (root) => {
  const source = join(root, "source");
  const destination = join(root, "backup");
  const restoreRoot = join(root, "restored");
  const context = Context.open(source);
  const dbPath = join(source, "factory.db");
  const store = new SqliteStore(dbPath, dbPath);
  try {
    await Bun.write(join(source, "input.txt"), "portable material\n");
    const bean = await context.warehouse.add({ type: "note.text@1.0", files: { "note.txt": join(source, "input.txt") } });
    context.warehouse.sealMany([[bean.id, { chars: 17 }]], null, `sha256:${"a".repeat(64)}`);
    const system = store.createBusinessSystem({ name: "Sales" });
    const project = store.createIntake({ name: "Invoices", business_system_id: system.id, repo_url: "https://example.test/invoices" });
    const materialBytes = "completed invoice\n";
    const materialFile = join(source, "invoice.txt");
    await Bun.write(materialFile, materialBytes);
    const digest = await context.warehouse.putFile(materialFile);
    const material = store.addArtifact({
      projectId: project.id, kind: "invoice", recordType: "material", ref: "material://invoice",
      files: [{ ref: "cas://" + digest, path: "invoice.txt" }], metadata: {},
    });
    store.registerArtifactFiles(material.id, [{ position: 0, digest, size: Buffer.byteLength(materialBytes) }]);
    const run = store.createBusinessRun(system.id)!;
    const request = store.createSecretRequest({ projectId: project.id, name: "PAYMENT_KEY", vaultRef: "vault://secret/sample", status: "available" });
    context.db.exec("CREATE TABLE job_execution_locks(job_id TEXT, pid INTEGER); INSERT INTO job_execution_locks VALUES ('job-a', 42)");
    await Bun.write(join(source, "vault.json"), "vault-data-not-for-backup");
    await Bun.write(join(source, "vault.key"), "vault-key-not-for-backup");
    await Bun.write(join(source, "secrets", "manifest.json"), JSON.stringify({ LEGACY_KEY: { status: "declared" } }));
    await Bun.write(join(source, "secrets", "values", "LEGACY_KEY"), "secret-not-for-backup");
    await Bun.write(join(source, "jobs", "job-a", "2", "logs", "stdout"), "attempt output\n");
    await Bun.write(join(source, "foreman", "sessions", "session-a", "logs", "trace", "events.log"), "session log\n");
    const manifest = await createBackup({ root: source, withLogs: true }, destination);
    expect(manifest).toMatchObject({ format: "mao-backup/bun/1", databases: { factory: "factory.db", business: "factory.db" }, secrets: ["LEGACY_KEY", "PAYMENT_KEY"], with_logs: true });
    expect(manifest.files.map(({ path }) => path)).toEqual([
      `cas/sha256/${bean.payload[0].digest.slice(7, 9)}/${bean.payload[0].digest.slice(9)}`,
      `cas/sha256/${digest.slice(7, 9)}/${digest.slice(9)}`,
      "factory.db", "logs/foreman/sessions/session-a/trace/events.log", "logs/jobs/job-a/2/stdout",
    ].sort());
    expect(await verifyBackup(destination)).toEqual({ ok: true, problems: [] });

    const restored = await restoreBackup(destination, restoreRoot);
    expect(restored.secrets_missing).toEqual(manifest.secrets);
    expect(existsSync(join(restoreRoot, "vault.key"))).toBe(false);
    expect(await Bun.file(join(restoreRoot, "jobs", "job-a", "2", "logs", "stdout")).text()).toBe("attempt output\n");
    expect(await Bun.file(join(restoreRoot, "foreman", "sessions", "session-a", "logs", "trace", "events.log")).text()).toBe("session log\n");
    const restoredContext = Context.open(restoreRoot);
    const restoredStore = new SqliteStore(restored.factory_database, restored.factory_database);
    try {
      expect(restoredStore.listBusinessSystems().map(({ id }) => id)).toEqual([system.id]);
      expect(restoredStore.listBusinessUnits(system.id).map(({ id }) => id)).toEqual(store.listBusinessUnits(system.id).map(({ id }) => id));
      expect(restoredStore.listBusinessRuns(system.id).map(({ id }) => id)).toEqual([run.id]);
      expect(restoredStore.artifactFileGrants(system.id, [material.id])).toEqual([
        { artifactId: material.id, position: 0, digest, size: Buffer.byteLength(materialBytes) },
      ]);
      expect(await Bun.file(restoredContext.warehouse.blobPath(digest)).text()).toBe(materialBytes);
      expect(restoredStore.getSecretRequest(request.id)?.status).toBe("requested");
      expect(store.getSecretRequest(request.id)?.status).toBe("available");
      expect(restoredContext.db.query("SELECT * FROM job_execution_locks").all()).toEqual([]);
      await restoredContext.warehouse.materialize(bean.id, join(root, "materialized"), "port");
      expect(await Bun.file(join(root, "materialized", "note.txt")).text()).toBe("portable material\n");
      expect(await restoredContext.warehouse.verify()).toEqual([]);
    } finally {
      restoredStore.close();
      restoredContext.close();
    }
  } finally {
    store.close();
    context.close();
  }
}));

test("historical recovery holds queued and in-flight units, Foreman turns and deliveries until verified",{timeout:30000},async () => inTemporaryDirectory(async (root) => {
  const source = join(root, "source");
  const destination = join(root, "backup");
  const restoreRoot = join(root, "restored");
  const context = Context.open(source);
  const store = new SqliteStore(join(source, "factory.db"), join(source, "factory.db"));
  try {
    const system = store.createBusinessSystem({ name: "Restore" });
    store.createBusinessUnit({ id: "operator-restore", businessSystemId: system.id, kind: "operator", name: "Operator", status: "ready", metadata: {} });
    const run = store.createBusinessRun(system.id)!;
    const unitRun = store.listUnitRuns(run.id)[0]!;
    store.db.query("UPDATE unit_runs SET status='running' WHERE id=?").run(unitRun.id);
    store.db.query("INSERT INTO unit_run_owners(unit_run_id,token,scope,pid) VALUES (?,?,?,?)").run(unitRun.id, "old-owner", "old-scope", 12);
    store.db.query("INSERT INTO machine_attempts(unit_run_id,attempt,session_id,owner_token,status,error,started_at,finished_at) VALUES (?,?,?,?,?,?,?,NULL)")
      .run(unitRun.id, 1, "old-session", "old-owner", "running", null, "2026-11-24T00:00:00.000Z");
    const message = store.addTalkMessage({ role: "user", body: "恢复这轮" });
    const envelope = store.queueForemanMessage(message.id, message.body);
    expect(store.claimForemanMessage(envelope.id)?.status).toBe("claimed");

    const fresh=store.createBusinessRun(system.id,"manual",{},[],true)!;
    const waiting=store.createBusinessRun(system.id,"manual",{},[],true)!;
    store.db.query("UPDATE unit_runs SET status='waiting_resources',error='SANDBOX_GRANT_UNSUPPORTED' WHERE run_id=?").run(waiting.id);
    const paused=store.createBusinessRun(system.id,"manual",{},[],true)!;
    store.pauseBusinessRun(paused.id);
    const next=store.addTalkMessage({role:"user",body:"尚未派发"});
    const unopened=store.queueForemanMessage(next.id,next.body);
    store.ensureDeliverySchema();
    for(const id of ["before","sent"])store.createDelivery({id,subscriptionId:"sub",eventId:id,eventType:"run.completed",
      payload:"{}",createdAt:store.timestamp(),updatedAt:store.timestamp()});
    store.db.exec("UPDATE deliveries SET status='delivering',claim_token='old' WHERE id='sent'");
    const unsafe=join(root,"not-drained");
    await expect(stageDrainedBackup({root:source},join(root,"drain-backup"),unsafe)).rejects.toMatchObject({
      code:"MANAGEMENT_DRAIN_REQUIRED",detail:{blockers:{runningMachines:1,runningUnits:1,foremanClaims:1,delivering:1}}
    });
    expect(existsSync(unsafe)).toBe(false);
    await createBackup({ root: source }, destination);
    await restoreBackup(destination, restoreRoot);

    const restored = new SqliteStore(join(restoreRoot, "factory.db"), join(restoreRoot, "factory.db"));
    const db=managementDatabase(restored);
    const blob=new LocalBlobProvider(join(restoreRoot,"cas"));
    const ledger=new CommandLedger(db);
    try {
      const frozen=await ledger.status();
      expect(frozen.phase).toBe("frozen");
      expect(restored.listRecoverableBusinessRunIds()).toEqual([]);
      for(const id of [run.id,fresh.id])
        expect(restored.listUnitRuns(id)[0]).toMatchObject({status:"waiting_resources",error:"UNIT_RESULT_UNKNOWN"});
      expect(restored.db.query("SELECT * FROM unit_run_owners").all()).toEqual([]);
      expect(restored.db.query("SELECT status,error FROM machine_attempts WHERE unit_run_id=?").get(unitRun.id)).toEqual({ status: "failed", error: "restore-reset" });
      expect(restored.getForemanMessage(envelope.id)).toMatchObject({ status: "paused", claimedAt: undefined, businessReason:"restore-review" });
      expect(restored.getForemanMessage(unopened.id)?.status).toBe("paused");
      expect(restored.listRecoverableDeliveries()).toEqual([]);
      await ledger.activateNewAuthority(frozen.epoch,{oldWriterIsolated:true,continuityVerified:true});
      const current=new CommandLedger(db);
      await current.open();
      const provider=await AsyncBusinessStore.open(db);
      expect(restored.resumeForemanTurn(envelope.id)?.foremanTurn.status).toBe("paused");
      expect((await provider.resumeForemanMessage(unopened.id))?.status).toBe("paused");
      expect(restored.retryDelivery("before")).toBe(false);
      expect(await provider.retryDelivery("sent")).toBe(false);
      const evidence={reference:"manual:test",conclusion:"checked the recipient"};
      const pending=await pendingUnitRecovery(db);
      expect(pending).toHaveLength(4);
      for(const row of pending) {
        const details={runId:row.run_id,attempt:row.attempt,reviewId:row.id};
        const claim=await resolveUnitRecovery(current,blob,row.unit_run_id,"claim",{...details,requestId:randomUUID()});
        if(!("token" in claim.result))throw Error("missing review claim");
        const data={...details,token:claim.result.token,requestId:randomUUID(),requeue:true,resolution:"not_applied"};
        await expect(resolveUnitRecovery(current,blob,row.unit_run_id,"resolve",data)).rejects.toThrow();
        await resolveUnitRecovery(current,blob,row.unit_run_id,"resolve",{...data,evidence});
      }
      expect(restored.listUnitRuns(run.id)[0]?.status).toBe("queued");
      expect(restored.listRecoverableBusinessRunIds()).toEqual([fresh.id]);
      expect(restored.listUnitRuns(waiting.id)[0]).toMatchObject({status:"waiting_resources",error:"SANDBOX_GRANT_UNSUPPORTED"});
      expect(restored.listUnitRuns(paused.id)[0]?.status).toBe("paused");
      const effects=await db.query("SELECT * FROM management_effects WHERE state='uncertain'").all();
      expect(effects).toHaveLength(4);
      for(const row of effects) {
        const applied=["foreman:"+envelope.id,"delivery:sent"].includes(row.target_id);
        const data={requestId:randomUUID(),target:row.target_id,specHash:row.spec_hash,fence:row.fence,state:applied?"confirmed":"failed"};
        await expect(reviewEffect(current,blob,row.effect_id,data)).rejects.toMatchObject({code:"MANAGEMENT_EVIDENCE_REQUIRED"});
        await reviewEffect(current,blob,row.effect_id,{...data,evidence});
        expect((await reviewEffect(current,blob,row.effect_id,{...data,evidence})).replay).toBe(true);
      }
      expect(restored.getForemanMessage(envelope.id)?.status).toBe("done");
      expect(restored.resumeForemanTurn(envelope.id)?.foremanTurn.status).toBe("done");
      expect(restored.getForemanMessage(unopened.id)?.status).toBe("paused");
      expect((await provider.resumeForemanMessage(unopened.id))?.status).toBe("queued");
      expect(restored.listRecoverableDeliveries()).toEqual([]);
      expect(restored.retryDelivery("sent")).toBe(false);
      expect(restored.retryDelivery("before")).toBe(true);
      expect(store.getForemanMessage(envelope.id)?.status).toBe("claimed");
      expect(store.listUnitRuns(run.id)[0]?.status).toBe("running");
    } finally { await db.close();restored.close(); }
  } finally { store.close(); context.close(); }
}));

test("historical replay quarantines unscanned events once and reopens stale negative reviews",{timeout:30000},async()=>inTemporaryDirectory(async root=>{
  const source=join(root,"source"),backup=join(root,"backup"),copy=join(root,"copy");
  const ctx=Context.open(source);
  const original=new SqliteStore(join(source,"factory.db"),join(source,"factory.db"));
  const connection=managementDatabase(original);
  let systemId:string,eventId:string,inbox:string;
  try {
    const system=original.createBusinessSystem({name:"Deferred"});
    systemId=system.id;
    const store=await AsyncBusinessStore.open(connection);
    const at=store.timestamp();
    await store.createDeliveryWebhook({id:"sub",businessSystemId:system.id,targetUrl:"https://receiver.invalid/hook",
      eventTypes:'["run.completed"]',secretRef:"vault://test",authKind:"bearer",enabled:true,maxAttempts:3,
      backoffSeconds:1,timeoutSeconds:2,createdAt:at,updatedAt:at});
    const event=await store.appendEvent("run.completed",{businessSystemId:system.id});
    eventId=event.id;
    expect(await store.listDeliveries()).toEqual([]);
    // A previous negative review may already have been retried on the lost writer.
    const msg=original.addTalkMessage({role:"user",body:"pending"});
    inbox=original.queueForemanMessage(msg.id,msg.body).id;
    original.pauseForemanTurn(inbox,"queued",undefined,undefined,"restore-not-applied");
    await store.createDelivery({id:"previous",subscriptionId:"sub",eventId:"previous",eventType:"run.completed",
      payload:"{}",createdAt:at,updatedAt:at});
    original.db.exec("UPDATE deliveries SET status='failed',last_error='confirmed_not_applied' WHERE id='previous'");
    await createBackup({root:source},backup);
  } finally {await connection.close();original.close();ctx.close();}
  await restoreBackup(backup,copy);
  const restored=new SqliteStore(join(copy,"factory.db"),join(copy,"factory.db"));
  const db=managementDatabase(restored);
  const ledger=new CommandLedger(db);
  const sent:string[]=[];
  const managers:AsyncDeliveryWebhookManager[]=[];
  try {
    const frozen=await ledger.status();
    expect(frozen.phase).toBe("frozen");
    await ledger.activateNewAuthority(frozen.epoch,{oldWriterIsolated:true,continuityVerified:true});
    const current=new CommandLedger(db);
    await current.open();
    const store=await AsyncBusinessStore.open(db);
    const fresh=await store.appendEvent("run.completed",{businessSystemId:systemId});
    const secret={kind:"local" as const,get:async()=>"synthetic",has:async()=>true,put:async()=>{},delete:async()=>true,
      status:()=>({kind:"local",mode:"local" as const,available:true})};
    for(let i=0;i<2;i++)managers.push(new AsyncDeliveryWebhookManager(store,secret,async(_,init)=>{
      sent.push(JSON.parse(String(init?.body)).event_id);
      return new Response("ok");
    },async()=>current));
    for(let i=0;i<250;i++){
      if((await store.listDeliveries()).some(row=>row.event_id===fresh.id&&row.status==="delivered"))break;
      await new Promise(resolve=>setTimeout(resolve,20));
    }
    await Promise.all(managers.map(manager=>manager.close()));
    managers.length=0;
    expect(sent).toEqual([fresh.id]);
    const rows=(await store.listDeliveries()).filter(row=>row.event_id===eventId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({status:"failed",last_error:"restore-review",attempts:0});
    expect(await store.retryDelivery(String(rows[0].id))).toBe(false);
    expect(await store.retryDelivery("previous")).toBe(false);
    expect((await store.resumeForemanMessage(inbox))?.businessReason).toBe("restore-review");
    const held=await db.query("SELECT target_id FROM management_effects WHERE state='uncertain'").all();
    expect(held.map(row=>row.target_id).sort()).toEqual(["delivery:"+rows[0].id,"delivery:previous","foreman:"+inbox].sort());
  } finally {await Promise.all(managers.map(manager=>manager.close()));await db.close();restored.close();}
}));

test("reports corrupt and missing blobs, extra files, and unsafe paths before restore", async () => inTemporaryDirectory(async (root) => {
  const source = join(root, "source");
  const destination = join(root, "backup");
  const restoreRoot = join(root, "restored");
  const context = Context.open(source);
  try {
    await Bun.write(join(root, "input.txt"), "test");
    const bean = await context.warehouse.add({ type: "note.text@1.0", files: { "note.txt": join(root, "input.txt") } });
    const manifest = await createBackup({ root: source }, destination);
    const blob = manifest.files.find(({ path }) => path.startsWith("cas/"))!;
    await Bun.write(join(destination, blob.path), "bad!");
    await Bun.write(join(destination, "extra.txt"), "extra");
    expect(await verifyBackup(destination)).toMatchObject({ ok: false, problems: [
      { kind: "blob", path: bean.payload[0].digest }, { kind: "extra", path: "extra.txt" }, { kind: "mismatch", path: blob.path },
    ] });
    await expect(restoreBackup(destination, restoreRoot)).rejects.toMatchObject({ code: "BACKUP_CORRUPT" });
    expect(existsSync(restoreRoot)).toBe(false);
    unlinkSync(join(destination, blob.path));
    expect((await verifyBackup(destination)).problems).toContainEqual({ kind: "missing", path: blob.path });
    await Bun.write(join(destination, "manifest.json"), JSON.stringify({ ...manifest, files: [...manifest.files, { ...blob, path: "../input.txt" }] }));
    expect(await verifyBackup(destination)).toEqual({ ok: false, problems: [{ kind: "manifest", path: "manifest.json" }] });
    await expect(createBackup({ root: source }, destination)).rejects.toMatchObject({ code: "BACKUP_TARGET_NOT_EMPTY" });
    await expect(restoreBackup(destination, source)).rejects.toMatchObject({ code: "BACKUP_TARGET_NOT_EMPTY" });
    expect(await Bun.file(context.warehouse.blobPath(bean.payload[0].digest)).text()).toBe("test");
  } finally { context.close(); }
}));

test("backs up split business and warehouse databases and recovers their separate paths", async () => inTemporaryDirectory(async (root) => {
  const source = join(root, "source");
  const destination = join(root, "backup");
  const restoreRoot = join(root, "restored");
  const dedicated = join(root, "business.sqlite");
  const context = Context.open(source);
  const store = new SqliteStore(dedicated, join(source, "factory.db"));
  try {
    const system = store.createBusinessSystem({ name: "Operations" });
    mkdirSync(destination);
    const manifest = await createBackup({ root: source, businessDatabase: dedicated }, destination);
    expect(manifest.databases).toEqual({ factory: "factory.db", business: "business.db" });
    expect(await verifyBackup(destination)).toEqual({ ok: true, problems: [] });
    const restored = await restoreBackup(destination, restoreRoot);
    const restoredStore = new SqliteStore(restored.business_database!, restored.factory_database);
    try { expect(restoredStore.listBusinessSystems().map(({ id }) => id)).toEqual([system.id]); }
    finally { restoredStore.close(); }
  } finally {
    store.close();
    context.close();
  }
}));

test("keeps expired Bean history after blob collection and rejects a missing live blob", async () => inTemporaryDirectory(async (root) => {
  const source = join(root, "source");
  const destination = join(root, "backup");
  const restoreRoot = join(root, "restored");
  const context = Context.open(source);
  try {
    const input = join(root, "input.txt");
    await Bun.write(input, "expired bytes");
    const bean = await context.warehouse.add({ type: "note.text@1.0", files: { "note.txt": input } });
    unlinkSync(context.warehouse.blobPath(bean.payload[0].digest));
    await expect(createBackup({ root: source }, destination)).rejects.toMatchObject({ code: "BACKUP_SOURCE_CORRUPT" });
    expect(existsSync(destination)).toBe(false);
    const expiredAt = "2026-01-02T03:04:00Z";
    context.db.query("UPDATE beans SET expired_at=? WHERE id=?").run(expiredAt, bean.id);
    const manifest = await createBackup({ root: source }, destination);
    expect(manifest.files.map(({ path }) => path)).toEqual(["factory.db"]);
    expect(await verifyBackup(destination)).toEqual({ ok: true, problems: [] });
    await restoreBackup(destination, restoreRoot);
    const restored = Context.open(restoreRoot);
    try {
      expect(restored.warehouse.get(bean.id).expiredAt).toBe(expiredAt);
      await expect(restored.warehouse.materialize(bean.id, join(root, "materialized"), "port")).rejects.toMatchObject({ code: "BEAN_EXPIRED" });
    } finally { restored.close(); }
  } finally { context.close(); }
}));

test("requires referenced project uploads in a split database checkpoint", async () => inTemporaryDirectory(async (root) => {
  const source = join(root, "source");
  const database = join(root, "business.db");
  const destination = join(root, "backup");
  const context = Context.open(source);
  const store = new SqliteStore(database, join(source, "factory.db"));
  try {
    const material = join(root, "project.md");
    const bytes = "project input kept independently of its host path";
    await Bun.write(material, bytes);
    const digest = await context.warehouse.putFile(material);
    const ref = `cas://${digest}`;
    store.db.query("INSERT INTO intake_uploads (digest,size) VALUES (?,?)").run(digest, bytes.length);
    const project = store.createIntake({ name: "Portable project", files: [{ name: "project.md", digest, ref }] });
    const manifest = await createBackup({ root: source, businessDatabase: database }, destination);
    const payload = manifest.files.find((file) => file.sha256 === digest)!;
    expect(payload.path).toMatch(/^cas\//);
    expect(await verifyBackup(destination)).toEqual({ ok: true, problems: [] });
    const restoredRoot = join(root, "restored");
    const restored = await restoreBackup(destination, restoredRoot);
    const restoredStore = new SqliteStore(restored.business_database!, restored.factory_database);
    try {
      expect(restoredStore.getProject(project.id)?.sources[0]).toMatchObject({ fileRef: ref });
      expect(await Bun.file(join(restoredRoot, payload.path)).text()).toBe(bytes);
    } finally { restoredStore.close(); }
    unlinkSync(join(destination, payload.path));
    await Bun.write(join(destination, "manifest.json"), JSON.stringify({ ...manifest, files: manifest.files.filter((file) => file.sha256 !== digest) }));
    expect(await verifyBackup(destination)).toEqual({ ok: false, problems: [{ kind: "blob", path: digest }] });
    unlinkSync(context.warehouse.blobPath(digest));
    await expect(createBackup({ root: source, businessDatabase: database }, join(root, "incomplete")))
      .rejects.toMatchObject({ code: "BACKUP_SOURCE_CORRUPT", detail: { path: digest } });
  } finally {
    store.close();
    context.close();
  }
}));

test("creates, verifies and restores a checkpoint through the factory CLI", { timeout: 120_000 }, async () => inTemporaryDirectory(async (root) => {
  const source = join(root, "source");
  const destination = join(root, "backup");
  const restoreRoot = join(root, "restored");
  const registry = join(root, "example registry");
  const oid = await registryFixture(registry);
  const database = join(source, "factory.db");
  const store = new SqliteStore(database, database);
  try {
    const system = store.createBusinessSystem({ name: "CLI restore" });
    const run = (args: string[]) => runCommand([Bun.argv[0], join(import.meta.dir, "../src/cli.ts"), "backup", ...args], {
      env: { BUSINESS_DB_PATH: database, FACTORY_DB_PATH: database },
    });
    const json = (bytes: Uint8Array) => JSON.parse(new TextDecoder().decode(bytes));
    const created = await run(["create", destination, "--root", source, "--registry", registry, "--json"]);
    assertCliExit("create", created, 0);
    expect(json(created.stdout)).toMatchObject({ format: "mao-backup/bun/1", registry: { head_oid: oid } });
    const [verify, restored, positional] = await Promise.all([
      run(["verify", destination, "--json"]),
      run(["restore", destination, "--root", restoreRoot, "--json"]),
      run(["restore", destination, join(root, "restored-positional"), "--json"]),
    ]);
    assertCliExit("verify", verify, 0);
    expect(json(verify.stdout)).toEqual({ ok: true, problems: [] });
    assertCliExit("restore --root", restored, 0);
    const report = json(restored.stdout);
    expect(report.business_database).toBe(report.factory_database);
    expect(await git(report.registry, "rev-parse", "HEAD")).toBe(oid);
    assertCliExit("restore", positional, 0);
    expect(await git(json(positional.stdout).registry, "rev-parse", "HEAD")).toBe(oid);
    const result = new SqliteStore(report.business_database, report.factory_database);
    try { expect(result.listBusinessSystems().map(({ id }) => id)).toEqual([system.id]); }
    finally { result.close(); }
    await Bun.write(join(destination, "extra.txt"), "extra");
    const corrupt = await run(["verify", destination, "--json"]);
    assertCliExit("verify corrupt backup", corrupt, 1);
    expect(json(corrupt.stdout)).toMatchObject({ ok: false, problems: [{ kind: "extra", path: "extra.txt" }] });
  } finally { store.close(); }
}));

test("historical Registry restores require fresh acceptance even without any Objective grants",async()=>inTemporaryDirectory(async folder=>{
  const source=resolve(folder,"original");
  mkdirSync(source);
  const db=new Database(join(source,"factory.db"),{create:true});
  try {
    db.exec('CREATE TABLE epoch_pointers(name TEXT PRIMARY KEY,"commit" TEXT); INSERT INTO epoch_pointers VALUES(\'active\',\'revision\')');
  } finally {db.close();}
  const planned=await stageDrainedBackup({root:source},join(folder,"checkpoint"),join(folder,"planned"));
  expect(planned.restore_generation).toBeUndefined();
  for(const [input,generation] of [["checkpoint",1],["another",2]] as const) {
    const copy=await restoreBackup(join(folder,input),join(folder,"recovered-"+generation));
    expect(copy.restore_generation).toBe(generation);
    const database=AsyncProviderStateDatabase.from(new BunSqliteStateProvider({dsn:"sqlite://"+copy.factory_database}));
    try {
      expect(await registryRecovery(database)).toEqual({pending:true});
      const host=await ObjectiveGrantStore.open(database);
      if(generation>1)await expect(host.acceptRestore(generation-1,"previous")).rejects.toHaveProperty("code","OBJECTIVE_STATE_INVALID");
      expect(await registryRecovery(database)).toEqual({pending:true});
      const accepted=await host.acceptRestore(generation,"current");
      expect(await registryRecovery(database)).toEqual({pending:false,acceptedAt:Date.parse(accepted.accepted_at!)});
    } finally {await database.close();}
    if(generation===1)await createBackup({root:copy.root},join(folder,"another"));
  }
}));

test("Objective CLI waits for the restoring SQLite writer before checking host acceptance", {timeout:30_000}, async()=>inTemporaryDirectory(async folder=>{
  const root=resolve(folder);
  const file=join(root,"factory.db");
  await Bun.write(join(root,"factory.json"),canonicalJson({governance:{registry:"registry"},foreman:{mode:"resident"},
    continuity:{enabled:true},assets:{environment:{domain:"text"}}}));
  const writer=new Database(file,{create:true});
  try {
    writer.exec(`CREATE TABLE objective_restore_state(singleton INTEGER PRIMARY KEY, restore_generation INTEGER, accepted_at TEXT, accepted_by TEXT);
      BEGIN EXCLUSIVE; INSERT INTO objective_restore_state VALUES(1,7,NULL,NULL)`);
    // Signal after loading the CLI. Hold the write lock through the start of
    // the command so even a slow process launch exercises the overlap.
    const child=Bun.spawn([process.execPath,"--no-env-file","--no-install","-e",`
      import {main} from "./backend/src/cli.ts";
      console.log("ready");
      process.exitCode=await main(["objective","resume","paused","--by","human:owner","--root",process.env.FACTORY_ROOT]);
    `],{cwd:resolve(import.meta.dir,"../.."),env:{SYSTEMROOT:process.env.SYSTEMROOT,HOME:root,USERPROFILE:root,
      TEMP:root,TMP:root,TMPDIR:root,FACTORY_ROOT:root,MAO_STORAGE_MODE:"local",
      MAO_STATE_PROVIDER:"sqlite",MAO_BLOB_PROVIDER:"local",MAO_SECRET_PROVIDER:"local",MAO_SQLITE_DSN:"sqlite://"+file,
      BUSINESS_DB_PATH:file,FACTORY_DB_PATH:file},stdin:"ignore",stdout:"pipe",stderr:"pipe",timeout:20_000});
    const stderr=new Response(child.stderr).text();
    try {
      const reader=child.stdout.getReader();
      expect(new TextDecoder().decode((await reader.read()).value).trim()).toBe("ready");
      await new Promise(resolve=>setTimeout(resolve,250));
      writer.exec("COMMIT");
      const [exit,reason]=await Promise.all([child.exited,stderr]);
      expect({exit,reason:reason.trim()}).toEqual({exit:1,reason:"宿主必须先确认本次恢复"});
      expect(writer.query("SELECT accepted_at FROM objective_restore_state").get()?.accepted_at).toBeNull();
    } finally {
      if(child.exitCode===null)child.kill();
      await child.exited;
    }
  } finally {writer.close();}
}));

test("local CLI restore cancels copied Objective Runs and requires acceptance before resuming grants", { timeout: 120_000 }, async () => inTemporaryDirectory(async (root) => {
  const source = resolve(root, "source");
  const backup = resolve(root, "backup");
  const restored = resolve(root, "restored");
  const registry = join(source, "registry");
  const config = { governance: { registry: "registry" }, foreman: { mode: "resident" }, continuity: { enabled: true },
    assets: { environment: { domain: "text" } } };
  cpSync("tests/fixtures/registry-m2", registry, { recursive: true });
  mkdirSync(join(registry, "agents"));
  await Bun.write(join(registry, "agents", "restore-review.yaml"), Bun.YAML.stringify({
    apiVersion: "mao/v1", kind: "Agent", metadata: { name: "restore-review", version: 1 },
    spec: { runtime: "script@1", charter: "Review local text", policy: "tool-default@1", lines: ["note-every@1"],
      budget: { daily_usd: 1, turn_usd: 0.1, turn_timeout: "30s" } },
  }));
  await git(registry, "init", "--quiet", "--initial-branch=main", "--template=");
  await git(registry, "add", ".");
  await git(registry, "-c", "user.name=Backup Test", "-c", "user.email=backup@example.test", "-c", "commit.gpgsign=false", "commit", "--quiet", "-m", "Objective Registry");
  const epoch = await git(registry, "rev-parse", "HEAD");
  await Bun.write(join(source, "factory.json"), canonicalJson(config));
  const open = (path: string) => AsyncBusinessStore.open(AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: `sqlite://${join(path, "factory.db")}` })));
  const run = (path: string, args: string[]) => runCommand([Bun.argv[0], join(import.meta.dir, "../src/cli.ts"), ...args, "--root", path], {
    env: { MAO_STORAGE_MODE: "local", MAO_STATE_PROVIDER: "sqlite", MAO_BLOB_PROVIDER: "local", MAO_SECRET_PROVIDER: "local",
      MAO_SQLITE_DSN: `sqlite://${join(path, "factory.db")}`, BUSINESS_DB_PATH: join(path, "factory.db"), FACTORY_DB_PATH: join(path, "factory.db") },
  });
  const parse = (bytes: Uint8Array) => JSON.parse(new TextDecoder().decode(bytes));
  const store = await open(source);
  const blob = new LocalBlobProvider(join(source, "cas"));
  const kernel = await AsyncBusinessKernel.open({ store, blob, root: source, provider: new LocalProvider({}) });
  const at = "2026-01-01T00:00:00.000Z";
  let activeId!: string;
  let pendingId!: string;
  let historicalId!: string;
  let staleJobId!: string;
  let inactive!: unknown[];
  try {
    const snapshot = await kernel.snapshots.capture(registry, epoch);
    const { db, clock } = store;
    await db.exec('CREATE TABLE epoch_pointers (name VARCHAR(64) PRIMARY KEY, "commit" VARCHAR(128) NOT NULL)');
    await db.query('INSERT INTO epoch_pointers (name,"commit") VALUES (?,?)').run("active", epoch);
    const grants = await ObjectiveGrantStore.open(db, clock);
    const authority = await ObjectiveContractAuthority.open(db, clock);
    const contract = await authority.register({
      key: "restore/contract", kind: "contract", summary: "Verify local counts", scope: { subject: "factory" },
      data: { cases: [{ name: "normal", kind: "job", subject: "station:note-to-text@1", tags: ["normal"], uses_target: true,
        assert: "true" }] },
    }, "human:author");
    await kernel.snapshots.withSnapshot(epoch, (frozen) => authority.authorize(contract.id, frozen, "human:owner"));
    const objective = await authority.registerObjective({
      key: "restore/objective", kind: "objective", summary: "Review counted notes", scope: { subject: "factory" }, requires: [contract.id],
      data: { contract: contract.id, intent: "Review counted notes", observation_scope: "Local Runs" },
    }, "human:owner");
    const grant = { agents: ["restore-review"], lines: ["Line:note-every@1"], total_usd: 1, daily_usd: 1, every_s: 300, max_cycle_s: 3600,
      expires_at: "2099-01-01T00:00:00.000Z" };
    activeId = (await kernel.snapshots.withSnapshot(epoch, (frozen) => grants.authorize(objective.id, grant, frozen, "human:owner"))).id;
    await ObjectiveDiscovery.open(source, db, blob, clock);
    await ObjectiveTaskDispatchStore.open(db, clock);
    await db.exec("CREATE TABLE objective_closeout_claims(cycle_id TEXT PRIMARY KEY,owner TEXT NOT NULL,generation INTEGER NOT NULL,claim_until TEXT NOT NULL)");
    await db.query("INSERT INTO objective_cycles(id,objective_id,number,state,checks,evidence,watermark,context,created_at) VALUES(?,?,1,'executing','[]','{}',0,?,?)")
      .run("cycle", activeId, canonicalJson({ epoch }), at);
    await db.query("UPDATE objectives SET active_cycle='cycle' WHERE id=?").run(activeId);
    await db.query("INSERT INTO objective_closeout_claims VALUES('cycle','old-host',1,?)").run(at);
    const { envelope } = await store.enqueueForemanTalk({ body: "Plan local work", role: "system", metadata: {} });
    await db.query("INSERT INTO objective_cycle_inboxes VALUES('cycle',?,?,?)").run(envelope.id, activeId, at);
    await store.claimForemanMessage(envelope.id, "planner-claim");
    const activePlanner = await run(source, ["backup", "create", backup]);
    assertCliExit("objective planner is still claimed", activePlanner, 1);
    expect(new TextDecoder().decode(activePlanner.stderr)).toContain("先结束 Foreman 计划认领");
    expect(existsSync(backup)).toBe(false);
    await db.query("UPDATE foreman_outbox SET claimed_at=? WHERE id=?").run(at, envelope.id);
    for (const state of ["expired", "revoked", "active"]) {
      const ends = state === "revoked" ? grant.expires_at : at;
      await db.query("INSERT INTO objectives VALUES(?,?,?,?,?,?,NULL,?,?,?)").run(`historic-${state}`, `asset-${state}`,
        canonicalJson({ ...grant, expires_at: ends }), "{}", state, at, "historical", "human:old", at);
    }
    inactive = await db.query("SELECT * FROM objectives WHERE id LIKE 'historic-%' ORDER BY id").all();
    await db.exec("CREATE TABLE objective_restore_state(singleton INTEGER PRIMARY KEY CHECK(singleton=1),restore_generation INTEGER NOT NULL,accepted_at TEXT,accepted_by TEXT)");
    await db.query("INSERT INTO objective_restore_state VALUES (1,3,?,'old-host')").run(at);
    const plan = compileRunPlan(snapshot, "note-every@1");
    pendingId = (await kernel.runs.create(plan, { inputs: {}, trigger: { on: "objective" } })).id;
    historicalId = (await kernel.runs.create(plan, { inputs: {}, trigger: { on: "objective" } })).id;
    await db.query("UPDATE runs SET state='SUCCEEDED',spent_usd=0.2 WHERE id=?").run(historicalId);
    const job = await kernel.jobs.create({ station: "Station:note-to-text@1", epoch, inputs: {}, params: {} });
    staleJobId = job.id;
    for (const [kind, id, task] of [["run", pendingId, "pending"], ["run", historicalId, "historical"], ["job", staleJobId, "pending"]]) {
      await db.query("INSERT INTO execution_origins VALUES(?,?,?,'cycle',?,'objective','cycle')").run(kind, id, activeId, task);
    }
    const budget = await ObjectiveBudgetLedger.open(db, clock);
    await budget.reserve(activeId, "objective-closeout:cycle", 0);
    await budget.reserve(activeId, "unknown-external-charge", 0.1);
    await budget.finish(activeId, "unknown-external-charge", "unknown");
    await kernel.jobs.appendEvent(staleJobId, "service.submit.started", { attempt: 1 });
    const refused = await run(source, ["backup", "create", backup]);
    assertCliExit("unresolved service backup", refused, 1);
    expect(new TextDecoder().decode(refused.stderr)).toContain("目标服务操作仍需对账");
    expect(existsSync(backup)).toBe(false);
    await kernel.jobs.appendEvent(staleJobId, "service.submit", { attempt: 1, task_id: "accounted-fixture-task" });
    await kernel.jobs.appendEvent(staleJobId, "service.fetch", { count: 1 });
    const created = await run(source, ["backup", "create", backup]);
    assertCliExit("objective backup create", created, 0);
    expect((await grants.get(activeId)).state).toBe("active");
    expect((await kernel.runs.get(pendingId)).state).toBe("PENDING");
  } finally {
    await kernel.close();
    await store.close();
  }
  const restoredResult = await run(restored, ["backup", "restore", backup]);
  assertCliExit("objective backup restore", restoredResult, 0);
  expect(parse(restoredResult.stdout)).toMatchObject({ root: restored, restore_generation: 4 });
  await Bun.write(join(restored, "factory.json"), canonicalJson(config));

  const copy = await open(restored);
  const recovered = await AsyncBusinessKernel.open({ store: copy, root: restored, blob: new LocalBlobProvider(join(restored, "cas")),
    provider: new LocalProvider({}) });
  try {
    const grants = await ObjectiveGrantStore.open(copy.db, copy.clock);
    expect(await grants.get(activeId)).toMatchObject({ state: "paused", reason: "restore_needs_acceptance", active_cycle: null, reserved_usd: 0.1 });
    expect(await copy.db.query("SELECT * FROM objectives WHERE id LIKE 'historic-%' ORDER BY id").all()).toEqual(inactive);
    expect(await copy.db.query("SELECT state,checks FROM objective_cycles WHERE id='cycle'").get()).toEqual({
      state: "failed", checks: canonicalJson([{ reason: "restore_needs_acceptance" }]),
    });
    expect(await copy.db.query("SELECT * FROM objective_closeout_claims").all()).toEqual([]);
    expect(await copy.db.query("SELECT status,claim_token FROM foreman_outbox WHERE text='Plan local work'").get())
      .toEqual({ status: "cancelled", claim_token: null });
    expect(await copy.db.query("SELECT kind FROM budget_entries WHERE operation_id='unknown-external-charge' ORDER BY kind").all())
      .toEqual([{ kind: "reserve" }, { kind: "unknown" }]);

    await recovered.recover();
    expect(await copy.db.query("SELECT * FROM async_cron_fires").all()).toEqual([]);
    expect((await recovered.runs.list()).filter(item=>item.trigger.on==="cron")).toEqual([]);
    expect(await recovered.runs.get(pendingId)).toMatchObject({ state: "CANCELLED", error: { code: "RESTORE_CANCELLED" } });
    expect(await recovered.runs.get(historicalId)).toMatchObject({ state: "SUCCEEDED", spentUsd: 0.2 });
    expect(await recovered.jobs.get(staleJobId)).toMatchObject({ state: "DEAD", error: { code: "RESTORE_CANCELLED" } });
    const resume = () => run(restored, ["objective", "resume", activeId, "--by", "human:owner"]);
    const blocked = await resume();
    assertCliExit("resume prior to host acceptance", blocked, 1);
    expect(new TextDecoder().decode(blocked.stderr)).toContain("宿主必须先确认本次恢复");
    const wrong = await run(restored, ["objective", "accept-restore", "3", "--by", "human:owner"]);
    assertCliExit("accept obsolete restore generation", wrong, 1);
    await recovered.recover();
    expect(await copy.db.query("SELECT * FROM async_cron_fires").all()).toEqual([]);
    const accepted = await run(restored, ["objective", "accept-restore", "4", "--by", "human:owner"]);
    assertCliExit("accept current restore generation", accepted, 0);
    expect(parse(accepted.stdout)).toMatchObject({ restore_generation: 4, accepted_by: "human:owner" });
    expect((await grants.get(activeId)).state).toBe("paused");
    const resumed = await resume();
    assertCliExit("resume accepted objective", resumed, 0);
    expect(parse(resumed.stdout)).toMatchObject({ state: "active", active_cycle: null });
    expect((await recovered.runs.get(pendingId)).state).toBe("CANCELLED");
  } finally {
    await recovered.close();
    await copy.close();
  }
}));

test("restores a Registry Git bundle including HEAD, tags and factory refs", { timeout: 120_000 }, async () => inTemporaryDirectory(async (root) => {
  const source = join(root, "live");
  const registry = join(root, "source registry");
  const destination = join(root, "backup");
  const restoreRoot = join(root, "restored");
  const oid = await registryFixture(registry);
  await git(registry, "tag", "release-1");
  await git(registry, "update-ref", "refs/factory/active", oid);
  await git(registry, "update-ref", "refs/changesets/review", oid);
  await Bun.write(join(registry, "untracked.txt"), "keep local\n");
  Context.open(source).close();
  const manifest = await createBackup({ root: source, registry }, destination);
  expect(manifest.registry).toMatchObject({
    bundle: "registry.bundle", head: "refs/heads/main", head_oid: oid,
    refs: { "refs/heads/main": oid, "refs/tags/release-1": oid, "refs/factory/active": oid, "refs/changesets/review": oid },
  });
  expect(await verifyBackup(destination)).toEqual({ ok: true, problems: [] });
  const restored = await restoreBackup(destination, restoreRoot);
  expect(await git(restored.registry!, "symbolic-ref", "HEAD")).toBe("refs/heads/main");
  expect(await git(restored.registry!, "rev-parse", "refs/factory/active")).toBe(oid);
  expect(await git(restored.registry!, "rev-parse", "refs/tags/release-1")).toBe(oid);
  expect(await Bun.file(join(restored.registry!, "station.yaml")).text()).toBe("name: example\n");
  expect(existsSync(join(restored.registry!, "untracked.txt"))).toBe(false);
  expect(existsSync(join(restoreRoot, "registry.bundle"))).toBe(false);
  expect(existsSync(join(restored.registry!, ".git", "FETCH_HEAD"))).toBe(false);

  manifest.registry!.refs["refs/factory/active"] = "b".repeat(oid.length);
  await Bun.write(join(destination, "manifest.json"), JSON.stringify(manifest));
  expect(await verifyBackup(destination)).toEqual({ ok: false, problems: [{ kind: "bundle", path: "registry.bundle" }] });
  const invalidTarget = join(root, "invalid-restore");
  await expect(restoreBackup(destination, invalidTarget)).rejects.toMatchObject({ code: "BACKUP_CORRUPT" });
  expect(existsSync(invalidTarget)).toBe(false);
}));

test("recovers a detached Registry HEAD whose commit has no named ref", { timeout: 120_000 }, async () => inTemporaryDirectory(async (root) => {
  const source = join(root, "live");
  const registry = join(root, "source-registry");
  const destination = join(root, "backup");
  const oid = await registryFixture(registry);
  await git(registry, "checkout", "--detach", oid);
  await git(registry, "update-ref", "-d", "refs/heads/main");
  Context.open(source).close();
  const manifest = await createBackup({ root: source, registry }, destination);
  expect(manifest.registry).toMatchObject({ head: null, head_oid: oid, refs: {} });
  const restored = await restoreBackup(destination, join(root, "restored"));
  expect(await git(restored.registry!, "rev-parse", "HEAD")).toBe(oid);
  const symbolic = await runCommand(["git", "-C", restored.registry!, "symbolic-ref", "--quiet", "HEAD"]);
  expect(symbolic.exitCode).toBe(1);
}));

import { MachineGit } from "../src/machine-git";
import { LocalMachineGit } from "../src/machine-git-local";
import { CommandLedger } from "../src/management-command";
import { ResourceManager } from "../src/management-resources";
import { managementDatabase } from "../src/management-plane";
import { createHash } from "node:crypto";

test("backup restores independent Machine commits and freezes a fresh authority with verified revision roots",{timeout:30000},async()=>inTemporaryDirectory(async root=>{
  const source=join(root,"source"),target=join(root,"checkpoint"),restored=join(root,"restored");
  const path=join(source,"factory.db");
  const store=new SqliteStore(path,path);
  const blob=new LocalBlobProvider(join(source,"cas"));
  const db=managementDatabase(store);
  const ledger=new CommandLedger(db);
  const resources=new ResourceManager(ledger,blob);
  const key=createHash("sha256").update("builder").digest("hex");
  const unborn=createHash("sha256").update("unborn").digest("hex");
  try {
    const initial=await ledger.status();
    const {result:ws}=await resources.checkout({requestId:"ws",resourceId:"project:builder"});
    const revision=await resources.write({requestId:"patch",workspaceId:ws.workspaceId,expectedDraft:null,changes:{"app.ts":"return 1"},submit:true});
    const git=new MachineGit(source,"builder",blob,false);
    await new MachineGit(source,"unborn",blob,false).ensure();
    await git.ensure();
    mkdirSync(join(source,"code"),{recursive:true});
    await Bun.write(join(source,"code","app.ts"),"return 1");
    const first=await git.commit({root:source,container:false},"code","main",null,"begin","developer");
    await git.branch("dev",first.commit);
    await createGitGateway(db,blob,new LocalSecretProvider(new UnavailableVaultStore()),source,ledger,resources);
    const native=new LocalMachineGit(join(source,"machine-git",key));
    const bundle=(await native.bundle([]))!;
    const gitDigest=await blob.put(bundle);
    const refs=Object.fromEntries(await native.refs());
    await db.query("INSERT INTO management_git_repositories(repo_id,generation,bundle_ref,refs_json,grants_json) VALUES(?,1,?,?,?)")
      .run("builder","cas://"+gitDigest,canonicalJson(refs),"[]");
    await mapRevision(db,"builder",{oid:first.commit,revisionId:revision.result.revisionId,treeDigest:revision.result.treeDigest},true);
    await Bun.write(join(source,"machine-git",key,"config"),"[credential]\n helper = private-host\n");
    const backup=await createBackup({root:source},target);
    expect(backup.files.some(f=>f.path==="machine-bundles/"+key+".bundle")).toBe(true);
    expect(backup.files.some(f=>f.path==="machine-bundles/"+unborn+".empty" && f.size===0)).toBe(true);
    expect((await verifyBackup(target)).ok).toBe(true);
    await restoreBackup(target,restored);
    const inspected=new Database(join(restored,"factory.db"),{readonly:true});
    try {
      const authority=inspected.query("SELECT * FROM management_authority").get()!;
      expect(authority.phase).toBe("frozen");
      expect(authority.incarnation).not.toBe(initial.epoch.split(".")[0]);
      expect(inspected.query("SELECT tree_digest FROM management_revisions").get()!.tree_digest).toBe(revision.result.treeDigest);
      const restoredRepo=inspected.query("SELECT bundle_ref,refs_json FROM management_git_repositories WHERE repo_id='builder'").get()!;
      const restoredOid=inspected.query("SELECT git_oid FROM management_git_mappings WHERE repo_id='builder'").get()!.git_oid;
      expect(restoredOid).toBe(first.commit);
      expect(JSON.parse(restoredRepo.refs_json)).toEqual(refs);
      const restoredPack=await new LocalBlobProvider(join(restored,"cas")).get(restoredRepo.bundle_ref.slice(6));
      expect(()=>verifyGatewayBundle(restoredPack,refs,[restoredOid])).not.toThrow();
    } finally { inspected.close(); }
    const bare=join(restored,"machine-git",key);
    expect((await new LocalMachineGit(join(restored,"machine-git",unborn)).refs()).size).toBe(0);
    expect((await new LocalMachineGit(bare).refs()).get("refs/heads/dev")).toBe(first.commit);
    expect(await Bun.file(join(bare,"config")).text()).not.toContain("private-host");
    await db.query("UPDATE management_git_repositories SET refs_json='{}' WHERE repo_id='builder'").run();
    await expect(createBackup({root:source},join(root,"bad-git"))).rejects.toHaveProperty("code","BACKUP_SOURCE_CORRUPT");
    await db.query("UPDATE management_git_repositories SET refs_json=? WHERE repo_id='builder'").run(canonicalJson(refs));
    unlinkSync(blob.blobPath(revision.result.treeDigest));
    await expect(createBackup({root:source},join(root,"missing-tree"))).rejects.toThrow();
  }finally{await db.close();store.close();}
}));
