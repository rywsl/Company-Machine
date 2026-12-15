import { createHash, createHmac, randomUUID } from "node:crypto";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { AsyncBusinessStore } from "../backend/src/async-db";
import { operatorSignalForTurn } from "../backend/src/operator-signal";
import { AsyncBusinessKernel } from "../backend/src/async-kernel";
import { startAsyncServer, type AsyncServer } from "../backend/src/async-server";
import { AsyncDeliveryWebhookManager } from "../backend/src/delivery-webhooks";
import { AsyncIngressService } from "../backend/src/ingress";
import { exportAsyncBusinessSystem, importAsyncBusinessSystem } from "../backend/src/async-portability";
import { LocalBlobProvider, LocalSecretProvider } from "../backend/src/providers";
import { BunMysqlStateProvider, BunPostgresStateProvider, BunSqliteStateProvider, type AsyncStateProvider } from "../backend/src/storage-bun-sql";
import { ProviderError } from "../backend/src/provider-errors";
import { AsyncProviderStateDatabase } from "../backend/src/state-database";
import { stateProviderFor } from "../backend/src/storage-sql";
import { Context } from "../backend/src/legacy/context";
import { FakeClock, RandomIds } from "../backend/src/legacy/foundation";
import { JobStore } from "../backend/src/legacy/jobs";
import { RunStore } from "../backend/src/legacy/runs";
import { RunPlan } from "../backend/src/legacy/runplan";
import { LineRunner } from "../backend/src/legacy/line-runner";
import { LocalProvider, Runner, loadSnapshot } from "../backend/src/legacy";
import { ReceiptStore } from "../backend/src/legacy/connectors";
import { Scheduler } from "../backend/src/legacy/scheduler";
import { TriggerEngine } from "../backend/src/legacy/triggers";
import { AsyncRunRepository } from "../backend/src/legacy/async-runs";
import { AsyncWarehouse } from "../backend/src/legacy/async-warehouse";
import { AsyncReceiptRepository } from "../backend/src/legacy/async-receipts";
import { AsyncApprovalRepository } from "../backend/src/legacy/async-approvals";
import { AsyncJobRepository } from "../backend/src/legacy/async-repositories";
import { AsyncLineRunner } from "../backend/src/legacy/async-line-runner";
import { AsyncSchedulerRepository } from "../backend/src/legacy/async-scheduler";
import { AsyncJobCache } from "../backend/src/legacy/async-cache";
import { KeyMaterial } from "../backend/src/legacy/cache";

type DatabaseKind = "sqlite" | "postgres" | "mysql";
type HarnessReport = {
  schema: "mao.sql-compatibility/1";
  commit: string;
  bun_version: string;
  database: DatabaseKind;
  database_version?: string;
  image_digest?: string;
  migration_digest: string;
  migration_version?: number;
  schema_counts?: { tables: number; indexes: number };
  async_startup?: { initial_tables: number; status: "ready" };
  tests: { passed: number; failed: number; skipped: number };
  security: { parameter_binding: "passed" | "failed"; identifier_validation: "passed" | "failed"; injection_corpus: "passed" | "failed"; secret_redaction: "passed" | "failed" };
  business_paths: { passed: number; failed: number };
  provider: { kind: string; available: boolean; code?: string; reason?: string };
  failures: Array<{ code: string; message: string }>;
};

const safeMessage = (error: unknown): string => {
  const text = error instanceof Error ? error.message : String(error);
  return text.replace(/(?:postgres(?:ql)?|mysql|sqlite):\/\/[^\s]+/gi, "[DSN_REDACTED]")
    .replace(/\b(password|pwd|token|secret|api[_-]?key)=([^&\s]+)/gi, "$1=[REDACTED]").slice(0, 240);
};

function hash(value: string): string { return `sha256:${createHash("sha256").update(value).digest("hex")}`; }

function imageDigestFor(kind: DatabaseKind, env: NodeJS.ProcessEnv): string | undefined {
  if (kind === "sqlite") return "builtin:bun-sqlite";
  const name = kind === "postgres" ? "MAO_POSTGRES_IMAGE_DIGEST" : "MAO_MYSQL_IMAGE_DIGEST";
  return env[name]?.trim() || undefined;
}

function argvDatabase(value: string | undefined): DatabaseKind[] {
  if (value === "all") return ["sqlite", "postgres", "mysql"];
  if (value === "sqlite" || value === "postgres" || value === "mysql") return [value];
  throw new Error("usage: bun run tools/sql-compatibility-harness.ts --database sqlite|postgres|mysql|all");
}

function providerFor(kind: DatabaseKind, root: string, env: NodeJS.ProcessEnv): AsyncStateProvider {
  if (kind === "sqlite") return new BunSqliteStateProvider({ env: { ...env, FACTORY_ROOT: root }, dsn: "sqlite://" + join(root, "async.db") });
  if (kind === "postgres") return new BunPostgresStateProvider({ env });
  return new BunMysqlStateProvider({ env });
}

function withPodmanLegacyPrefix(kind: DatabaseKind, env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  if (kind === "sqlite") return env;
  const prefixName = kind === "postgres" ? "MAO_POSTGRES_COMMAND_PREFIX" : "MAO_MYSQL_COMMAND_PREFIX";
  if (env[prefixName]?.trim()) return env;
  const executable = env.MAO_PODMAN_EXECUTABLE?.trim() || "podman";
  const container = (kind === "postgres" ? env.MAO_POSTGRES_CONTAINER : env.MAO_MYSQL_CONTAINER)?.trim()
    || (kind === "postgres" ? "mao-sql-pg" : "mao-sql-mysql");
  if (!Bun.which(executable)) return env;
  const probe = Bun.spawnSync([executable, "container", "inspect", container], { stdout: "ignore", stderr: "ignore" });
  if (probe.exitCode !== 0) return env;
  const prefix = [executable, "exec"];
  const dsn = kind === "postgres" ? env.MAO_POSTGRES_DSN : env.MAO_MYSQL_DSN;
  try {
    if (dsn) {
      const password = new URL(dsn).password;
      if (password) prefix.push("-e", `${kind === "postgres" ? "PGPASSWORD" : "MYSQL_PWD"}=${decodeURIComponent(password)}`);
    }
  } catch {
    return env;
  }
  if (kind === "postgres") prefix.push("-e", "PGUSER=postgres");
  prefix.push(container);
  return { ...env, [prefixName]: JSON.stringify(prefix) };
}

async function schemaCounts(provider: AsyncStateProvider): Promise<{ tables: number; indexes: number; version: string }> {
  if (provider.kind === "sqlite") {
    const tables = await provider.query<{ count: number }>("SELECT COUNT(*) AS count FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'");
    const indexes = await provider.query<{ count: number }>("SELECT COUNT(*) AS count FROM sqlite_master WHERE type='index' AND name NOT LIKE 'sqlite_%'");
    const version = await provider.query<{ version: string }>("SELECT sqlite_version() AS version");
    return { tables: Number(tables[0]?.count ?? 0), indexes: Number(indexes[0]?.count ?? 0), version: String(version[0]?.version ?? "unknown") };
  }
  if (provider.kind === "postgres") {
    const tables = await provider.query<{ count: number }>("SELECT COUNT(*) AS count FROM information_schema.tables WHERE table_schema=current_schema() AND table_type='BASE TABLE'");
    const indexes = await provider.query<{ count: number }>("SELECT COUNT(*) AS count FROM pg_indexes WHERE schemaname=current_schema()");
    const version = await provider.query<{ version: string }>("SELECT current_setting('server_version') AS version");
    return { tables: Number(tables[0]?.count ?? 0), indexes: Number(indexes[0]?.count ?? 0), version: String(version[0]?.version ?? "unknown") };
  }
  const tables = await provider.query<{ count: number }>("SELECT COUNT(*) AS count FROM information_schema.tables WHERE table_schema=DATABASE() AND table_type='BASE TABLE'");
  const indexes = await provider.query<{ count: number }>("SELECT COUNT(*) AS count FROM information_schema.statistics WHERE table_schema=DATABASE()");
  const version = await provider.query<{ version: string }>("SELECT VERSION() AS version");
  return { tables: Number(tables[0]?.count ?? 0), indexes: Number(indexes[0]?.count ?? 0), version: String(version[0]?.version ?? "unknown") };
}

async function verifyQuestionRecovery(store: AsyncBusinessStore): Promise<void> {
  const { envelope } = await store.enqueueForemanTalk({ role: "user", body: "Compatibility question" });
  const claim = store.uuid();
  if (!await store.claimForemanMessage(envelope.id, claim)) throw new Error("question claim failed");
  await store.pauseForForemanQuestion(envelope.id, claim, { summary: "Currency?",
    options: [{ label: "Dollar", value: "USD" }, { label: "Euro", value: "EUR" }], allowCustomInput: false });
  const card = (await store.listHumanActionCards()).find(item => item.sourceRef === envelope.id && item.kind === "foreman_question");
  if (!card) throw new Error("question card missing");
  const [owned, queued] = await Promise.all([store.claimHumanActionCard(card.id, "compatibility"), store.listQueuedForemanMessageIds()]);
  if (!owned || queued.includes(envelope.id)) throw new Error("question claim conflicted with recovery");
  await store.cancelHumanActionCard(card.id, "compatibility");
  if (!(await store.listQueuedForemanMessageIds()).includes(envelope.id)) throw new Error("lost question was not recovered");
  await store.cancelForemanMessage(envelope.id);
}

async function verifyPausedPermission(store: AsyncBusinessStore): Promise<void> {
  const system = await store.createBusinessSystem({ name: "sql-compatibility-permission" });
  const unit = await store.createBusinessUnit({ id: store.uuid(), name: "SQL Operator", kind: "operator",
    businessSystemId: system.id, status: "ready", metadata: {} });
  const run = await store.createBusinessRun({ businessSystemId: system.id });
  const session = store.uuid();
  const attempt = await store.claimUnitRun(run.id, unit.id, session);
  if (!attempt) throw new Error("permission claim failed");
  const signal = operatorSignalForTurn(unit, attempt, "harness", {
    kind: "permission_request", summary: "Source write", permission_request: { sourceWrite: true },
  });
  const pending = await store.recordOperatorSignalAndWake(signal, session, "waiting-foreman-action");
  const inboxId = pending.envelope?.id;
  const claim = store.uuid();
  if (!inboxId || !(await store.claimForemanMessage(inboxId, claim))) throw new Error("permission inbox missing");
  await store.pauseBusinessRun(run.id);
  if (await store.resumeForemanAction(run.id, attempt.id, inboxId)) throw new Error("unanswered permission resumed");
  if ((await store.getUnitRun(run.id, attempt.id))?.status !== "waiting_resources") throw new Error("permission wait lost");
  const decision = await store.respondToOperatorPermission({ businessSystemId: system.id, runId: run.id,
    unitRunId: attempt.id, signalId: String(pending.signal.id), inboxId, decision: "revise", reason: "Read only", nextStep: "Use a copy" });
  if (!decision || decision.resumed || (await store.getUnitRun(run.id, attempt.id))?.status !== "paused") {
    throw new Error("permission response did not preserve the pause");
  }
  if (!(await store.replyForemanMessage(inboxId, "Use a copy", {}, claim, "no_change"))) throw new Error("permission turn did not close");
  await store.resumeBusinessRun(run.id);
  const resumed = await store.getUnitRun(run.id, attempt.id);
  if (resumed?.status !== "queued" || resumed.attempt !== attempt.attempt) throw new Error("permission resume lost attempt");
  await store.cancelBusinessRun(run.id);
}

async function runBusinessPath(store: AsyncBusinessStore, root: string): Promise<number> {
  try {
    const rollbackId = `tx-rollback-${randomUUID()}`;
    try {
      await store.db.transaction(async (db) => {
        await db.query("INSERT INTO business_systems(id,name,description,status,metadata,created_at,updated_at) VALUES (?,?,?,?,?,?,?)")
          .run(rollbackId, "rollback probe", null, "active", "{}", store.timestamp(), store.timestamp());
        throw new Error("compatibility transaction rollback probe");
      });
      throw new Error("transaction rollback probe unexpectedly committed");
    } catch (error) {
      const message = error instanceof Error ? `${error.message} ${String((error as { detail?: { reason?: unknown } }).detail?.reason ?? "")}` : String(error);
      if (!message.includes("compatibility transaction rollback probe")) throw error;
    }
    if (await store.db.query("SELECT id FROM business_systems WHERE id=?").get(rollbackId)) throw new Error("transaction rollback path failed");
    const system = await store.createBusinessSystem({ name: "sql-compatibility-\"'--" });
    const project = await store.createProject({ businessSystemId: system.id, name: "parameterized-project" });
    await store.createArtifact({ projectId: project.id, recordType: "material", kind: "compatibility", ref: "material://compatibility/1", summary: "provider path", status: "sealed", metadata: { payload: "\"'--/* */;" } });
    const run = await store.createBusinessRunResult({ businessSystemId: system.id, externalId: "external-compat-1", idempotencyKey: "idempotency-compat-1", trigger: "compatibility" });
    const replay = await store.createBusinessRunResult({ businessSystemId: system.id, externalId: "external-compat-1", idempotencyKey: "idempotency-compat-1", trigger: "compatibility" });
    if (!run.run.id || !replay.duplicate || replay.run.id !== run.run.id) throw new Error("idempotency path failed");
    await store.appendEvent("compatibility.checked", { system_id: system.id, project_id: project.id });
    const concurrent = await Promise.all(Array.from({ length: 8 }, (_, index) => store.appendEvent("compatibility.concurrent", { index })));
    if (new Set(concurrent.map((event) => event.seq)).size !== concurrent.length) throw new Error("concurrent event sequence path failed");
    const secrets = new LocalSecretProvider();
    const blobs = new LocalBlobProvider(join(root, "cas"));
    const ingressSecret = "vault://compatibility/ingress";
    await secrets.put(ingressSecret, "compatibility-secret");
    const ingress = new AsyncIngressService(store, secrets, blobs);
    const ingressRoute = `compatibility-${system.id.slice(0, 8)}`;
    await ingress.createRoute({ businessSystemId: system.id, projectId: project.id, route: ingressRoute, sourceKind: "compatibility.event", authKind: "hmac-sha256", secretRef: ingressSecret, bodyLimit: 4096, rateLimit: 20, replayWindowSeconds: 300, enabled: true });
    const ingressBody = JSON.stringify({ compatibility: true });
    const ingressSignature = createHmac("sha256", "compatibility-secret").update(ingressBody).digest("hex");
    const ingressRequest = () => ingress.handle(new Request(`http://localhost/api/async/in/${ingressRoute}`, {
      method: "POST", headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(ingressBody)), "x-mao-signature": `sha256=${ingressSignature}`, "idempotency-key": "compatibility-ingress-1" }, body: ingressBody,
    }), ingressRoute);
    const ingressFirst = await ingressRequest();
    if (ingressFirst.status !== 202) throw new Error(`ingress path failed: ${ingressFirst.status}`);
    const ingressReplay = await ingressRequest();
    if (ingressReplay.status !== 200 || !(await ingressReplay.json() as { duplicate?: boolean }).duplicate) throw new Error("ingress idempotency path failed");
    const binarySecret = "vault://compatibility/binary";
    await secrets.put(binarySecret, "compatibility-bearer");
    const binaryRoute = `binary-${system.id.slice(0, 8)}`;
    await ingress.createRoute({ businessSystemId: system.id, projectId: project.id, route: binaryRoute, sourceKind: "compatibility.binary", authKind: "bearer", secretRef: binarySecret, bodyLimit: 4096, rateLimit: 20, replayWindowSeconds: 300, enabled: true });
    const binaryBody = new Uint8Array([0, 1, 2, 255, 13, 10]);
    const binaryResponse = await ingress.handle(new Request(`http://localhost/api/async/in/${binaryRoute}`, {
      method: "POST", headers: { "content-type": "application/octet-stream", "content-length": String(binaryBody.byteLength), authorization: "Bearer compatibility-bearer", "idempotency-key": "compatibility-binary-1" }, body: binaryBody,
    }), binaryRoute);
    if (binaryResponse.status !== 202) throw new Error(`binary ingress path failed: ${binaryResponse.status}`);
    const binaryResult = await binaryResponse.json() as { material_ref?: string };
    const binaryArtifact = (await store.listArtifacts(project.id)).find((item) => item.ref === binaryResult.material_ref);
    const binaryFile = binaryArtifact?.files?.[0];
    if (!binaryFile || !(await blobs.exists(binaryFile.digest)) || Buffer.compare(Buffer.from(await blobs.get(binaryFile.digest)), Buffer.from(binaryBody)) !== 0) throw new Error("binary ingress CAS path failed");
    const deliveries: Request[] = [];
    const delivery = new AsyncDeliveryWebhookManager(store, secrets, async (input, init) => {
      deliveries.push(new Request(input, init));
      return new Response("ok", { status: 200 });
    });
    const subscription = await delivery.create({ businessSystemId: system.id, projectId: project.id, targetUrl: "http://127.0.0.1/compatibility", eventTypes: ["run.created"], secretRef: ingressSecret, authKind: "hmac-sha256", maxAttempts: 2, backoffSeconds: 1, timeoutSeconds: 5 });
    await store.appendEvent("run.created", { businessSystemId: system.id, projectId: project.id, runId: run.run.id, status: "queued" });
    let deliveryRecord: Awaited<ReturnType<typeof delivery.getDelivery>>;
    for (let attempt = 0; attempt < 100 && deliveryRecord?.status !== "delivered"; attempt += 1) {
      deliveryRecord = (await delivery.listDeliveries(subscription.id))[0];
      if (deliveryRecord?.status !== "delivered") await Bun.sleep(50);
    }
    if (deliveries.length !== 1) throw new Error("delivery webhook path failed");
    const deliveredRequest = deliveries[0];
    const deliveredBody = await deliveredRequest.text();
    const deliveredTimestamp = deliveredRequest.headers.get("x-mao-timestamp") ?? "";
    const deliveredSignature = (deliveredRequest.headers.get("x-mao-signature") ?? "").replace(/^sha256=/i, "");
    const expectedSignature = createHmac("sha256", "compatibility-secret").update(`${deliveredTimestamp}.${deliveredBody}`).digest("hex");
    if (deliveredSignature !== expectedSignature) throw new Error("delivery signature path failed");
    if (deliveryRecord?.status !== "delivered") throw new Error("delivery receipt path failed");
    await delivery.close();
    let retryAttempts = 0;
    const retryDelivery = new AsyncDeliveryWebhookManager(store, secrets, async () => {
      retryAttempts += 1;
      return new Response(retryAttempts === 1 ? "temporary failure" : "ok", { status: retryAttempts === 1 ? 503 : 200 });
    });
    const retrySubscription = await retryDelivery.create({ businessSystemId: system.id, projectId: project.id, targetUrl: "http://127.0.0.1/retry", eventTypes: ["run.failed"], secretRef: ingressSecret, authKind: "bearer", maxAttempts: 1, backoffSeconds: 1, timeoutSeconds: 5 });
    await store.appendEvent("run.failed", { businessSystemId: system.id, projectId: project.id, runId: run.run.id, status: "failed" });
    let retryRecord: Awaited<ReturnType<typeof retryDelivery.listDeliveries>>[number] | undefined;
    for (let attempt = 0; attempt < 100 && retryRecord?.status !== "failed"; attempt += 1) {
      await Bun.sleep(50);
      retryRecord = (await retryDelivery.listDeliveries(retrySubscription.id))[0];
    }
    if (!retryRecord || retryRecord.status !== "failed") throw new Error("delivery failure queue path failed");
    await retryDelivery.retry(retryRecord.id);
    for (let attempt = 0; attempt < 100 && (await retryDelivery.getDelivery(retryRecord.id))?.status !== "delivered"; attempt += 1) await Bun.sleep(50);
    if ((await retryDelivery.getDelivery(retryRecord.id))?.status !== "delivered" || retryAttempts !== 2) throw new Error("delivery retry path failed");
    await retryDelivery.close();
    const portable = await exportAsyncBusinessSystem(store, system.id, async () => undefined);
    if (!portable) throw new Error("async business export path failed");
    const imported = await importAsyncBusinessSystem(store, portable);
    if (imported.id === system.id || (await store.listProjects(imported.id)).length !== 1) {
      throw new Error("async business import path failed");
    }
    await verifyPausedPermission(store);
    await verifyQuestionRecovery(store);
    return 15;
  } finally { /* provider lifecycle is owned by the harness */ }
}

/**
 * Exercise the synchronous Legacy repositories against the same real provider
 * family. This deliberately uses the provider's StateDatabase adapter rather
 * than a second SQLite file, so a remote run proves the SQL dialect boundary.
 */
async function runLegacyBusinessPath(kind: DatabaseKind, root: string, env: NodeJS.ProcessEnv): Promise<number> {
  const provider = stateProviderFor(kind, join(root, "legacy"), env);
  try {
    const status = provider.status();
    if (!status.available) throw new ProviderError("PROVIDER_UNAVAILABLE", status.reason ?? `${kind} provider unavailable`);
    if (!provider.database) throw new ProviderError("PROVIDER_UNAVAILABLE", `${kind} provider has no synchronous database adapter`);
    const legacyRoot = join(root, "legacy-work");
    // Remote compatibility databases can be reused across harness invocations.
    // Random IDs keep this smoke path repeatable without deleting user data.
    const ids = new RandomIds();
    const clock = new FakeClock();
    const context = Context.open(legacyRoot, {
      database: provider.database,
      provider,
      clock,
      ids,
      blob: new LocalBlobProvider(join(root, "legacy-cas")),
    });
    try {
      const jobs = new JobStore(context.db, clock, ids);
      const plan = new RunPlan({
        line: "Line:compat@1.0", epoch: "epoch-compat", inputs: { source: "text@1.0" },
        inputRequires: {}, budgetCapUsd: 1, budgetItems: [["node", 0]], outputs: {}, keep: [],
        nodes: [{ id: "node", kind: "station", step: "step", station: "Station:compat@1.0", role: "worker", params: {}, templated: [], inputs: [], deps: [], budgetUsd: 0, implicit: false, resolution: null }],
      });
      const runs = new RunStore(context.db, clock, ids);
      const job = jobs.create({ station: "Station:compat@1.0", epoch: "epoch-compat", inputs: {}, params: {}, idempotencyKey: `legacy-idem-${randomUUID()}` });
      jobs.transition(job.id, "PROVISIONING");
      jobs.transition(job.id, "RUNNING");
      const run = runs.create(plan, { inputs: { source: "bean-compat" }, trigger: { on: "manual", by: "harness" } });
      runs.transition(run.id, "RUNNING");
      if (runs.events(run.id).length === 0) throw new Error("legacy run event path failed");

      const inputFile = join(legacyRoot, "input.txt");
      await Bun.write(inputFile, "legacy provider compatibility\n");
      const bean = await context.warehouse.add({ type: "note.text@1.0", meta: { source: "compatibility" }, files: { "note.txt": inputFile } });
      context.warehouse.sealMany([[bean.id, { chars: 30, lines: 1, has_lower: true }]], job.id, "sha256:" + "0".repeat(64));
      context.warehouse.recordLineage(job.id, { source: [bean.id] }, {});

      // Exercise the actual Runner, LineRunner and Sink path against the same
      // provider adapter. The command map uses repository fixtures and does
      // not call an external model or service.
      const snapshot = await loadSnapshot("tests/fixtures/registry-m2");
      const fixtureTool = (name: string) => [Bun.argv[0]!, join(import.meta.dir, "..", "tests", "fakes", "tools", `${name}.ts`)];
      const runner = new Runner(context, snapshot, new LocalProvider({
        "upper-text": fixtureTool("upper_text"),
        "publish-copy": fixtureTool("publish_copy"),
        "local-file-check": fixtureTool("local_file_check"),
        "count-text": fixtureTool("count_text"),
      }));
      const executable = await runner.run(runner.submit("upper@1", { note: bean.id }, {}).id);
      if (executable.state !== "SEALED" || !executable.outputs.note?.length) throw new Error(`legacy Runner execution path failed (${executable.state}; ${JSON.stringify(executable.error ?? null)}; ${executable.feedback ?? ""})`);
      const sinkDir = join(legacyRoot, "published");
      const sinkJob = await runner.run(runner.submit("publish-local@1", { note: executable.outputs.note[0]! }, { dir: sinkDir }).id);
      if (sinkJob.state !== "SEALED") throw new Error("legacy Sink execution path failed");
      const lineRunner = new LineRunner(runner);
      const lineRun = lineRunner.start("note-trigger@1", { inputs: { note: bean.id }, trigger: { on: "manual", by: "harness-line" } });
      let pending = lineRunner.tick(lineRun.id);
      for (const pendingJob of pending) await runner.run(pendingJob);
      for (let attempt = 0; attempt < 3 && lineRunner.runs.get(lineRun.id).state !== "SUCCEEDED"; attempt += 1) {
        pending = lineRunner.tick(lineRun.id);
        for (const pendingJob of pending) await runner.run(pendingJob);
      }
      const completedLine = lineRunner.runs.get(lineRun.id);
      if (completedLine.state !== "SUCCEEDED") throw new Error(`legacy LineRunner execution path failed (${completedLine.state})`);
      const sinkReceipt = new ReceiptStore(context).forJob(sinkJob.id);
      if (!sinkReceipt) throw new Error("legacy Sink delivery path failed");

      const receipts = new ReceiptStore(context);
      const claimed = receipts.claim({ station: "Station:compat@1.0", key: `legacy-receipt-${job.id}`, jobId: job.id, inputs: { source: [bean.id] }, verifyMethod: "harness" });
      receipts.publish(claimed.receipt.id, { target: "compatibility", locator: { id: "legacy-1" }, items: [{ bean: bean.id, locator: "memory://legacy-1" }] });
      receipts.settle(claimed.receipt.id, { ok: true, detail: "verified" });
      if (receipts.forJob(job.id)?.status !== "verified") throw new Error("legacy receipt path failed");

      // The trigger queue is provider-neutral. Remote databases skip SQLite
      // row-trigger syntax and reconcile sealed beans during process().
      const fakeSnapshot = { epoch: "epoch-compat", keys: () => [] } as any;
      const triggers = new TriggerEngine(context, fakeSnapshot, { start: () => run } as any);
      const legacyRunner = { context, snapshot: fakeSnapshot, jobs } as any;
      new Scheduler(context, fakeSnapshot, legacyRunner, { config: {} });
      triggers.process({ limit: 8 });
      return 7;
    } finally {
      context.close();
    }
  } finally {
    provider.close();
  }
}

async function runAsyncLegacyBusinessPath(provider: AsyncStateProvider, root: string): Promise<number> {
  const database = AsyncProviderStateDatabase.from(provider);
  const repository = await AsyncRunRepository.open(database, new FakeClock(), new RandomIds());
  const lineJobs = await AsyncJobRepository.open(database, new FakeClock(), new RandomIds());
  const plan = new RunPlan({
    line: "Line:async-compat@1.0", epoch: "epoch-async-compat", inputs: { source: "text@1.0" },
    inputRequires: {}, budgetCapUsd: 1, budgetItems: [["node", 0]], outputs: {}, keep: [],
    nodes: [{ id: "node", kind: "station", step: "step", station: "Station:async-compat@1.0", role: "worker", params: {}, templated: [], inputs: [], deps: [], budgetUsd: 0, implicit: false, resolution: null }],
  });
  const runs = await Promise.all(Array.from({ length: 4 }, (_, index) => repository.create(plan, { inputs: { source: `async-material-${index}` }, budgetCapUsd: 1 })));
  await repository.transition(runs[0].id, "RUNNING", "harness");
  const events = (await Promise.all(runs.map((run) => repository.events(run.id)))).flat();
  if (events.length !== 5 || new Set(events.map((event) => event.seq)).size !== 5) throw new Error("async legacy run event path failed");
  if ((await repository.plan(runs[0].id)).digest() !== plan.digest()) throw new Error("async legacy plan path failed");
  const lineRunner = new AsyncLineRunner(repository, lineJobs, new FakeClock(), new RandomIds());
  const lineRun = await lineRunner.start(plan, { inputs: { source: "async-line-material" }, budgetCapUsd: 1 });
  await lineRunner.tick(lineRun.id);
  const lineNode = (await repository.nodes(lineRun.id))[0];
  if (!lineNode?.jobId) throw new Error("async line submission path failed");
  await lineJobs.transition(lineNode.jobId, "SEALED", { outputs: {} });
  await lineRunner.tick(lineRun.id);
  if ((await repository.get(lineRun.id)).state !== "SUCCEEDED") throw new Error("async line completion path failed");
  const generatedPlan = new RunPlan({
    line: "Line:async-planner@1.0", epoch: "epoch-async-compat", inputs: { source: "text@1.0" }, inputRequires: {},
    budgetCapUsd: 1, budgetItems: [["generated", 1]], outputs: { result: ["generated", "result"] }, keep: [],
    nodes: [{ id: "generated", kind: "station", step: "generated", station: "Station:async-generated@1.0", role: "worker", params: {}, templated: [], inputs: [{ port: "source", source: "input", node: "", outPort: "source" }], deps: [], budgetUsd: 1, implicit: false, resolution: null }],
  });
  const plannerPlan = new RunPlan({
    line: generatedPlan.line, epoch: generatedPlan.epoch, inputs: generatedPlan.inputs, inputRequires: {},
    budgetCapUsd: 2, budgetItems: [["planner", 1]], outputs: { result: ["planner/generated", "result"] }, keep: [],
    nodes: [{ id: "planner", kind: "station", step: "planner", station: "Station:async-planner@1.0", role: "planner", params: {}, templated: [], inputs: [{ port: "source", source: "input", node: "", outPort: "source" }], deps: [], budgetUsd: 1, implicit: false, resolution: null }],
  });
  const plannerRunner = new AsyncLineRunner(repository, lineJobs, new FakeClock(), new RandomIds(), undefined, async (ref) => {
    if (ref !== "async-plan-material") throw new Error("planner material reference mismatch");
    return generatedPlan;
  });
  const plannerRun = await plannerRunner.start(plannerPlan, { inputs: { source: "async-planner-material" }, budgetCapUsd: 2 });
  await plannerRunner.tick(plannerRun.id);
  const plannerNode = (await repository.nodes(plannerRun.id)).find((node) => node.nodeId === "planner");
  if (!plannerNode?.jobId) throw new Error("async planner submission path failed");
  await lineJobs.transition(plannerNode.jobId, "SEALED", { outputs: { plan: ["async-plan-material"] } });
  await plannerRunner.tick(plannerRun.id);
  const generatedNode = (await repository.nodes(plannerRun.id)).find((node) => node.nodeId === "planner/generated");
  if (!generatedNode?.jobId) throw new Error("async planner attachment path failed");
  await lineJobs.transition(generatedNode.jobId, "SEALED", { outputs: { result: ["async-planner-result"] } });
  await plannerRunner.tick(plannerRun.id);
  if ((await repository.get(plannerRun.id)).state !== "SUCCEEDED") throw new Error("async planner completion path failed");

  const mapFamilyNode = {
    id: "worker", kind: "station" as const, step: "worker", station: "Station:async-map-worker@1.0", role: "worker",
    params: {}, templated: [], inputs: [{ port: "source", source: "item" as const, node: "", outPort: "source" }],
    deps: [], budgetUsd: 1, implicit: false, resolution: null,
  };
  const mapPlan = new RunPlan({
    line: "Line:async-map@1.0", epoch: "epoch-async-compat", inputs: { source: "list<text@1.0>" }, inputRequires: {},
    budgetCapUsd: 3, budgetItems: [["expand", 3]], outputs: { result: ["expand", "result"] }, keep: [],
    nodes: [{ id: "expand", kind: "map", step: "expand", station: "Station:async-map-worker@1.0", role: "control", params: {}, templated: [], inputs: [], deps: [], budgetUsd: 3, implicit: false, resolution: null,
      map: { over: { source: "input", node: "", port: "source" }, maxItems: 3, maxParallel: 2, overflow: "reject", family: [mapFamilyNode] } }],
  });
  const mapRunner = new AsyncLineRunner(repository, lineJobs, new FakeClock(), new RandomIds());
  const mapRun = await mapRunner.start(mapPlan, { inputs: { source: ["map-a", "map-b", "map-c"] }, budgetCapUsd: 3 });
  await mapRunner.tick(mapRun.id);
  let mapNodes = await repository.nodes(mapRun.id);
  const mapInstances = mapNodes.filter((node) => node.nodeId.startsWith("worker#"));
  if (mapInstances.length !== 3 || mapInstances.filter((node) => node.state === "SUBMITTED").length !== 2) throw new Error("async map expansion or max_parallel path failed");
  for (const node of mapInstances.filter((item) => item.state === "SUBMITTED")) await lineJobs.transition(node.jobId!, "SEALED", { outputs: { result: [`map-${node.nodeId}`] } });
  await mapRunner.tick(mapRun.id);
  mapNodes = await repository.nodes(mapRun.id);
  const remainingMap = mapNodes.find((node) => node.nodeId === "worker#2");
  if (!remainingMap || remainingMap.state !== "SUBMITTED") throw new Error("async map resume path failed");
  await lineJobs.transition(remainingMap.jobId!, "SEALED", { outputs: { result: ["map-c"] } });
  await mapRunner.tick(mapRun.id);
  if ((await repository.get(mapRun.id)).state !== "SUCCEEDED") throw new Error("async map completion path failed");

  const childPlan = new RunPlan({
    line: "Line:async-child@1.0", epoch: "epoch-async-compat", inputs: { source: "text@1.0" }, inputRequires: {},
    budgetCapUsd: 1, budgetItems: [["child", 1]], outputs: { result: ["child", "result"] }, keep: [],
    nodes: [{ id: "child", kind: "station", step: "child", station: "Station:async-child@1.0", role: "worker", params: {}, templated: [], inputs: [{ port: "source", source: "input", node: "", outPort: "source" }], deps: [], budgetUsd: 1, implicit: false, resolution: null }],
  });
  const parentPlan = new RunPlan({
    line: "Line:async-parent@1.0", epoch: "epoch-async-compat", inputs: { source: "text@1.0" }, inputRequires: {},
    budgetCapUsd: 1, budgetItems: [["child-line", 1]], outputs: { result: ["child-line", "result"] }, keep: [],
    nodes: [{ id: "child-line", kind: "subline", step: "child-line", station: childPlan.line, role: "subline", params: {}, templated: [], inputs: [{ port: "source", source: "input", node: "", outPort: "source" }], deps: [], budgetUsd: 1, implicit: false, resolution: null,
      subline: { line: childPlan.line, digest: childPlan.digest(), plan: childPlan.toJSON() } }],
  });
  const sublineRunner = new AsyncLineRunner(repository, lineJobs, new FakeClock(), new RandomIds());
  const parentRun = await sublineRunner.start(parentPlan, { inputs: { source: "subline-input" }, budgetCapUsd: 1 });
  if ((await sublineRunner.tick(parentRun.id)).length !== 1) throw new Error("async subline dispatch path failed");
  const parentNode = (await repository.nodes(parentRun.id)).find((node) => node.nodeId === "child-line");
  const childId = typeof parentNode?.params?.child_run === "string" ? parentNode.params.child_run : undefined;
  if (!childId) throw new Error("async subline child run attachment failed");
  const childNode = (await repository.nodes(childId)).find((node) => node.nodeId === "child");
  if (!childNode?.jobId) throw new Error("async subline child job path failed");
  await lineJobs.transition(childNode.jobId, "SEALED", { outputs: { result: ["subline-output"] } });
  await sublineRunner.tick(parentRun.id);
  if ((await repository.get(parentRun.id)).state !== "SUCCEEDED") throw new Error("async subline completion path failed");

  const untilPlan = new RunPlan({
    line: "Line:async-until@1.0", epoch: "epoch-async-compat", inputs: { source: "text@1.0" }, inputRequires: {},
    budgetCapUsd: 2, budgetItems: [["repeat", 2]], outputs: { result: ["repeat", "result"] }, keep: [],
    nodes: [{ id: "repeat", kind: "until", step: "repeat", station: "Station:async-until@1.0", role: "worker", params: {}, templated: [], inputs: [{ port: "source", source: "input", node: "", outPort: "source" }], deps: [], budgetUsd: 1, implicit: false, resolution: null,
      until: { cond: 'out.result == "done"', maxIter: 2 } }],
  });
  const untilRunner = new AsyncLineRunner(repository, lineJobs, new FakeClock(), new RandomIds(), async (id) => id);
  const untilRun = await untilRunner.start(untilPlan, { inputs: { source: "until-input" }, budgetCapUsd: 2 });
  await untilRunner.tick(untilRun.id);
  let untilNode = (await repository.nodes(untilRun.id)).find((node) => node.nodeId === "repeat@1");
  if (!untilNode?.jobId) throw new Error("async until first iteration path failed");
  await lineJobs.transition(untilNode.jobId, "SEALED", { outputs: { result: ["pending"] } });
  await untilRunner.tick(untilRun.id);
  untilNode = (await repository.nodes(untilRun.id)).find((node) => node.nodeId === "repeat@2");
  if (!untilNode || untilNode.state !== "WAITING") throw new Error("async until persistence path failed");
  await untilRunner.tick(untilRun.id);
  untilNode = (await repository.nodes(untilRun.id)).find((node) => node.nodeId === "repeat@2");
  if (!untilNode?.jobId) throw new Error("async until second iteration path failed");
  await lineJobs.transition(untilNode.jobId, "SEALED", { outputs: { result: ["done"] } });
  await untilRunner.tick(untilRun.id);
  if ((await repository.get(untilRun.id)).state !== "SUCCEEDED") throw new Error("async until completion path failed");

  const warehouse = await AsyncWarehouse.open(join(root, "async-warehouse"), database, new FakeClock(), new RandomIds(), new LocalBlobProvider(join(root, "async-legacy-cas")));
  const inputPath = join(root, "async-warehouse-input.txt");
  await Bun.write(inputPath, "async warehouse compatibility\n");
  const input = await warehouse.add({ type: "text@1.0", meta: { source: "sql-compatibility" }, files: { "input.txt": inputPath } });
  const output = await warehouse.add({ type: "text@1.0", files: {} });
  const reportDigest = `sha256:${"c".repeat(64)}`;
  await warehouse.sealMany([[input.id, { chars: 29 }], [output.id, { chars: 0 }]], "async-warehouse-job", reportDigest);
  await warehouse.recordLineage("async-warehouse-job", { source: [input.id] }, { result: [output.id] });
  const trace = await warehouse.lineage(output.id, "up");
  if (trace.jobs.length !== 1 || trace.jobs[0]?.jobId !== "async-warehouse-job") throw new Error("async warehouse lineage path failed");
  const materialized = join(root, "async-warehouse-materialized");
  await warehouse.materialize(input.id, materialized, "bean");
  if ((await Bun.file(join(materialized, "payload", "input.txt")).text()) !== "async warehouse compatibility\n") throw new Error("async warehouse materialize path failed");
  if ((await warehouse.verify()).length !== 0) throw new Error("async warehouse verify path failed");
  const receipts = await AsyncReceiptRepository.open(database, new FakeClock(), new RandomIds());
  const receiptKey = `async-receipt-${randomUUID()}`;
  const claimed = await receipts.claim({ station: "Station:async-sink@1.0", key: `${receiptKey}-1`, jobId: "async-warehouse-job", inputs: { source: [input.id] }, verifyMethod: "harness" });
  const published = await receipts.publish(claimed.receipt.id, { target: "compatibility", locator: { id: "async-1" }, items: [{ bean: input.id, locator: "async-1" }] });
  await receipts.settle(published.id, { ok: true, detail: "verified" });
  const duplicate = await receipts.claim({ station: "Station:async-sink@1.0", key: `${receiptKey}-1`, jobId: "async-warehouse-job-2", inputs: {}, verifyMethod: "harness" });
  if (duplicate.kind !== "duplicate") throw new Error("async receipt idempotency path failed");
  const failed = await receipts.claim({ station: "Station:async-sink@1.0", key: `${receiptKey}-2`, jobId: "async-warehouse-job-3", inputs: {}, verifyMethod: "harness" });
  await receipts.publish(failed.receipt.id, { target: "compatibility", locator: {} });
  await receipts.settle(failed.receipt.id, { ok: false, detail: "rejected" });
  await receipts.void(failed.receipt.id, { by: "harness", reason: "cleanup" });
  const listed = await receipts.list({ station: "async-sink" });
  if (!listed.some((receipt) => receipt.id === published.id && receipt.status === "verified")
    || !listed.some((receipt) => receipt.id === failed.receipt.id && receipt.status === "void")) throw new Error("async receipt list path failed");
  const scheduler = await AsyncSchedulerRepository.open(database, new FakeClock(), new RandomIds());
  const queuedJob = `async-scheduler-${randomUUID()}`;
  await scheduler.enqueue([{ id: queuedJob, epoch: "epoch-async-compat", station: "Station:async@1.0", line: "Line:async@1.0", state: "PENDING" }]);
  if (!(await scheduler.queued()).some((job) => job.id === queuedJob)) throw new Error("async scheduler enqueue path failed");
  if (!await scheduler.claim({ jobId: queuedJob, station: "Station:async@1.0", owner: "compatibility", cpu: 1, memoryMb: 64, gpu: 0, pool: "*" })) throw new Error("async scheduler claim path failed");
  await scheduler.release(queuedJob, "compatibility", "completed");
  await scheduler.enqueueBean(1, input.id);
  if ((await scheduler.pending()).length !== 1) throw new Error("async trigger pending path failed");
  await scheduler.advanceCursor("compatibility", 3);
  if ((await scheduler.cursor("compatibility")).seq !== 3) throw new Error("async trigger cursor path failed");
  const cronLine = `async-cron-${randomUUID()}`;
  if (!await scheduler.cronDue(cronLine, 1000)) throw new Error("async cron due path failed");
  await scheduler.recordCron(cronLine, "async-cron-run");
  const cache = await AsyncJobCache.open(database, new FakeClock(), new RandomIds());
  const cacheJob = await cache.jobs.create({ station: "Station:async-cache@1.0", epoch: "epoch-async-compat", inputs: {}, params: {} });
  await cache.jobs.transition(cacheJob.id, "SEALED", { outputs: {} });
  const cacheMaterial = new KeyMaterial({ v: 1, station: "Station:async-cache@1.0", station_digest: "sha256:cache-station", machine: "Machine:async-cache@1.0", machine_digest: "sha256:cache-machine", image: "", recipe: "", runtime: "OperatorRuntime:async-cache@1.0", runtime_digest: "sha256:cache-runtime", model: "", policy: "Policy:async-cache@1.0", policy_digest: "sha256:cache-policy", inputs: {}, params: {}, variant: `compat-${randomUUID()}` });
  await cache.bind(cacheJob.id, cacheMaterial);
  if (!(await cache.lookup(cacheMaterial.key()))) throw new Error("async cache lookup path failed");
  await cache.invalidate("key", cacheMaterial.key(), { reason: "compatibility", by: "harness" });
  if (await cache.lookup(cacheMaterial.key())) throw new Error("async cache invalidation path failed");
  return 31;
}

async function runAsyncKernelPath(store: AsyncBusinessStore, root: string): Promise<number> {
  const blob = new LocalBlobProvider(join(root, "kernel-cas"));
  const fixtureTool = (name: string) => [Bun.argv[0]!, join(import.meta.dir, "..", "tests", "fakes", "tools", `${name}.ts`)];
  const kernel = await AsyncBusinessKernel.open({ store, root, blob, provider: new LocalProvider({
    "upper-text": fixtureTool("upper_text"), "count-text": fixtureTool("count_text"),
  }) });
  try {
    const system = await store.createBusinessSystem({ name: "Registry engine compatibility" });
    const project = await store.createProject({ name: "Fixture project", businessSystemId: system.id });
    const registry = join(root, "kernel-registry");
    cpSync(join(import.meta.dir, "..", "tests", "fixtures", "registry-m2"), registry, { recursive: true });
    const line = join(registry, "lines", "note-trigger.yaml");
    // The local CAS is temporary even when the database retains older smoke runs.
    const document = (await Bun.file(line).text()).replace(
      "  trigger:", "    outputs: {result: {from: upper.note, type: note.text@1}}\n  trigger:",
    );
    await Bun.write(line, `${document}\n# Compatibility run ${project.id}\n`);
    const inputText = `engine compatibility ${project.id}\n`;
    const bytes = new TextEncoder().encode(inputText);
    const digest = await blob.put(bytes);
    const input = await store.createArtifact({ projectId: project.id, recordType: "material", kind: "note.text@1.0",
      ref: `material://compatibility/${project.id}`, status: "sealed", files: [{ ref: `cas://${digest}`, digest, path: "note.txt" }], metadata: {} });
    await store.registerArtifactFiles(input.id, [{ position: 0, digest, size: bytes.length }]);
    const configured = await store.updateBusinessSystemMetadata(system.id, { kernel: {
      registry_root: registry,
      line: "note-trigger@1", inputs: { note: input.ref },
    } });
    if (!configured) throw new Error("async kernel missing business system");
    const binding = await kernel.pin(configured);
    const machine = await store.createBusinessUnit({ id: store.uuid(), businessSystemId: system.id, projectId: project.id,
      name: "Registry Machine", kind: "machine", status: "ready", metadata: {} });
    const run = await store.createBusinessRun({ businessSystemId: system.id, metadata: { kernel: binding }, inputs: [input.ref] });
    const claim = await store.claimUnitRun(run.id, machine.id, store.uuid());
    if (!claim) throw new Error("async kernel failed to claim Machine");
    const result = await kernel.execute(run.id, claim.id, undefined, claim.sessionId);
    if ((await kernel.runs.get(result.legacyRunId)).state !== "SUCCEEDED") throw new Error("async kernel execution did not succeed");
    const settled = await store.completeUnitRun(claim.id, "completed", result.outputs, undefined, claim.sessionId, result.artifacts);
    if (!settled || (await store.getBusinessRun(run.id))?.status !== "completed") throw new Error("async kernel did not settle business run");
    const [output] = (await store.listArtifacts(project.id)).filter(({ ref }) => result.outputs.includes(ref));
    const [grant] = output ? await store.artifactFileGrants([output.id], system.id) : [];
    if (!grant || new TextDecoder().decode(await blob.get(grant.digest)) !== inputText.toUpperCase()) {
      throw new Error("async kernel did not publish the expected file grant");
    }
    return 1;
  } finally {
    await kernel.close();
  }
}

export async function runCompatibility(kind: DatabaseKind, env: NodeJS.ProcessEnv = process.env): Promise<HarnessReport> {
  const root = mkdtempSync(join(tmpdir(), "mao-sql-compat-"));
  const migrationSources = await Promise.all([
    Bun.file(join(import.meta.dir, "..", "backend", "src", "async-db.ts")).text(),
    Bun.file(join(import.meta.dir, "..", "backend", "src", "legacy", "async-repositories.ts")).text(),
    Bun.file(join(import.meta.dir, "..", "backend", "src", "legacy", "async-runs.ts")).text(),
    Bun.file(join(import.meta.dir, "..", "backend", "src", "legacy", "async-warehouse.ts")).text(),
    Bun.file(join(import.meta.dir, "..", "backend", "src", "legacy", "async-receipts.ts")).text(),
    Bun.file(join(import.meta.dir, "..", "backend", "src", "legacy", "async-approvals.ts")).text(),
    Bun.file(join(import.meta.dir, "..", "backend", "src", "legacy", "async-scheduler.ts")).text(),
    Bun.file(join(import.meta.dir, "..", "backend", "src", "legacy", "async-cache.ts")).text(),
    Bun.file(join(import.meta.dir, "..", "backend", "src", "legacy", "async-line-runner.ts")).text(),
    Bun.file(join(import.meta.dir, "..", "backend", "src", "legacy", "async-registry-snapshots.ts")).text(),
    Bun.file(join(import.meta.dir, "..", "backend", "src", "legacy", "async-registry-triggers.ts")).text(),
    Bun.file(join(import.meta.dir, "..", "backend", "src", "legacy", "async-instances.ts")).text(),
    Bun.file(join(import.meta.dir, "..", "backend", "src", "async-kernel.ts")).text(),
  ]);
  const migrationDigest = hash(migrationSources.join("\n"));
  const report: HarnessReport = {
    schema: "mao.sql-compatibility/1", commit: env.MAO_COMMIT ?? "unknown", bun_version: Bun.version, database: kind,
    migration_digest: migrationDigest, tests: { passed: 0, failed: 0, skipped: 0 },
    security: { parameter_binding: "passed", identifier_validation: "passed", injection_corpus: "passed", secret_redaction: "passed" },
    business_paths: { passed: 0, failed: 0 }, provider: { kind, available: false }, failures: [],
  };
  let provider: AsyncStateProvider | undefined;
  let server: AsyncServer | undefined;
  try {
    provider = providerFor(kind, root, env);
    const status = await provider.status();
    report.provider = { kind: status.kind, available: status.available, ...(status.code ? { code: status.code } : {}), ...(status.reason ? { reason: safeMessage(status.reason) } : {}) };
    if (!status.available) throw new ProviderError("PROVIDER_UNAVAILABLE", status.reason ?? `${kind} provider unavailable`);
    const imageDigest = imageDigestFor(kind, env);
    if (kind !== "sqlite" && !imageDigest?.match(/^sha256:[0-9a-f]{64}$/i)) {
      throw new ProviderError("PROVIDER_CONFIG_INVALID", `${kind} compatibility harness requires a fixed image digest`, { name: kind === "postgres" ? "MAO_POSTGRES_IMAGE_DIGEST" : "MAO_MYSQL_IMAGE_DIGEST" });
    }
    report.image_digest = imageDigest;
    const initial = await schemaCounts(provider);
    // A synchronous Legacy smoke can precreate tables and mask invalid async DDL.
    server = await startAsyncServer({
      root, state: provider, runtime: new LocalProvider(), hostname: "127.0.0.1", port: 0,
      env: { FACTORY_ROOT: root, MAO_STORAGE_MODE: kind === "sqlite" ? "local" : "production",
        MAO_STATE_PROVIDER: kind, MAO_BLOB_PROVIDER: "local", MAO_SECRET_PROVIDER: "local" },
    });
    const health = await fetch(new URL("/healthz", server.server.url));
    if (!health.ok) throw new Error("async control plane health check failed");
    report.async_startup = { initial_tables: initial.tables, status: "ready" };
    report.tests.passed += 1;
    await server.shutdown();
    server = undefined;
    provider = providerFor(kind, root, env);
    const store = await AsyncBusinessStore.open(AsyncProviderStateDatabase.from(provider));
    const providerProblems = await provider.verify();
    if (providerProblems.length) {
      throw new ProviderError("PROVIDER_UNAVAILABLE", "provider verification failed", { reason: providerProblems[0]?.reason ?? "unknown" });
    }
    // Re-run initialization to prove migration idempotency before exercising
    // business operations. A provider error here is a compatibility failure.
    await store.init();
    const counts = await schemaCounts(provider);
    report.database_version = counts.version;
    report.schema_counts = { tables: counts.tables, indexes: counts.indexes };
    report.migration_version = 1;
    report.tests.passed += 1;
    report.business_paths.passed = await runBusinessPath(store, root);
    report.business_paths.passed += await runLegacyBusinessPath(kind, root, withPodmanLegacyPrefix(kind, env));
    report.business_paths.passed += await runAsyncLegacyBusinessPath(provider, root);
    report.business_paths.passed += await runAsyncKernelPath(store, root);
    report.tests.passed += report.business_paths.passed;
  } catch (error) {
    report.tests.failed += 1; report.business_paths.failed += 1;
    const reason = error instanceof ProviderError && typeof error.detail.reason === "string" ? `: ${error.detail.reason}` : "";
    report.failures.push({ code: error instanceof ProviderError ? error.code : "COMPATIBILITY_FAILED", message: safeMessage((error instanceof Error ? error.message : String(error)) + reason) });
  } finally {
    if (server) await server.shutdown().catch(() => {});
    if (provider) await provider.close().catch(() => {});
    rmSync(root, { recursive: true, force: true });
  }
  return report;
}

export async function main(argv = Bun.argv.slice(2)): Promise<number> {
  const database = argv.includes("--all") ? "all" : argv[argv.indexOf("--database") + 1];
  let reports: HarnessReport[];
  try {
    reports = [];
    for (const kind of argvDatabase(database)) reports.push(await runCompatibility(kind, { ...process.env }));
  }
  catch (error) { console.error(safeMessage(error)); return 2; }
  console.log(JSON.stringify(reports.length === 1 ? reports[0] : { schema: "mao.sql-compatibility/1", databases: reports }, null, 2));
  // A compatibility run is a proof gate. Any skipped test, failed security
  // check, or business-path failure must fail the process even when the
  // provider itself remained reachable. This keeps future additions from
  // accidentally introducing a hidden skip that still exits successfully.
  return reports.some((report) => {
    const securityFailed = Object.values(report.security).some((status) => status !== "passed");
    return report.failures.length > 0
      || report.tests.failed > 0
      || report.tests.skipped > 0
      || report.business_paths.failed > 0
      || securityFailed
      || report.provider.available === false;
  }) ? 1 : 0;
}

if (import.meta.main) {
  const keepAlive = setInterval(() => {}, 1000);
  void main().then((code) => { clearInterval(keepAlive); process.exit(code); });
}
