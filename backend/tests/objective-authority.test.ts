// @external-acceptance-file
import { expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { VaultStore } from "../src/vault";
import { createAsyncApp } from "../src/async-server";
import { ObjectiveContractAuthority } from "../src/objective-authority";
import { ObjectiveBudgetLedger } from "../src/objective-budget";
import { ObjectiveGrantStore } from "../src/objective-grants";
import { canonicalJson, FakeClock } from "../src/legacy/foundation";
import { loadSnapshot } from "../src/legacy/snapshot";
import { AsyncProviderStateDatabase, type AsyncStateDatabase } from "../src/state-database";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";

const fixture = "tests/fixtures/registry-m2";

function contract() {
  return {
    key: "acceptance/uppercase",
    kind: "contract",
    summary: "Uppercase output retains its measured text facts.",
    scope: { subject: "factory" },
    data: {
      registry: ["Policy:tool-default@1"],
      files: ["fixtures/note/ok.txt"],
      cases: [{
        name: "uppercase", kind: "job", subject: "station:upper@1", tags: ["normal"], uses_target: true,
        assert: "out.outputs.note[0].facts.has_lower == false",
      }],
    },
  };
}

function database(dsn = "sqlite://:memory:") {
  return AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn }));
}

test("remote Objective restore acceptance fences resume and records one actor per generation", async () => {
  for (const dialect of ["postgres", "mysql"] as const) {
    const fixture = database();
    const clock = new FakeClock(new Date("2026-11-25T00:00:00.000Z"));
    let lockedReads = 0;
    const remote = (db: AsyncStateDatabase): AsyncStateDatabase => ({
      dialect,
      exec: db.exec.bind(db),
      query: <T>(sql: string) => {
        if (sql.endsWith(" FOR UPDATE")) lockedReads++;
        return db.query<T>(sql.replace(/ FOR UPDATE$/, ""));
      },
      transaction: (work) => db.transaction((tx) => work(remote(tx))),
      close: db.close.bind(db),
    });
    try {
      const store = await ObjectiveGrantStore.open(remote(fixture), clock);
      await fixture.exec('CREATE TABLE epoch_pointers (name VARCHAR(64) PRIMARY KEY, "commit" VARCHAR(128) NOT NULL)');
      await fixture.query("INSERT INTO objectives VALUES(?,?,?,?,?,?,NULL,?,?,?)")
        .run("fixture", "asset", '{"expires_at":"2099-01-01T00:00:00.000Z"}', "{}", "paused",
          "2026-11-25T00:00:00.000Z", "restore_needs_acceptance", "human:source", "2026-11-25T00:00:00.000Z");
      const resume = () => store.change("fixture", "resume", "human:tester");
      await expect(resume()).rejects.toMatchObject({ code: "OBJECTIVE_INVALID", detail: { field: "epoch" } });
      await fixture.query("INSERT INTO objective_restore_state VALUES(1,4,NULL,NULL)").run();
      await expect(resume()).rejects.toMatchObject({
        code: "OBJECTIVE_STATE_INVALID", detail: { reason: "restore_needs_acceptance", restore_generation: 4 },
      });
      await expect(store.acceptRestore(3, "human:tester")).rejects.toMatchObject({ code: "OBJECTIVE_STATE_INVALID" });
      const results = await Promise.all([store.acceptRestore(4, "human:first"), store.acceptRestore(4, "human:second")]);
      expect(results[0]).toMatchObject({ restore_generation: 4, accepted_at: "2026-11-25T00:00:00.000Z" });
      expect(results[1]).toEqual(results[0]);
      await expect(resume()).rejects.toMatchObject({ code: "OBJECTIVE_INVALID", detail: { field: "epoch" } });
      await fixture.query("UPDATE objective_restore_state SET restore_generation=5,accepted_at=NULL,accepted_by=NULL").run();
      await expect(resume()).rejects.toMatchObject({
        code: "OBJECTIVE_STATE_INVALID", detail: { reason: "restore_needs_acceptance", restore_generation: 5 },
      });
      expect(lockedReads).toBeGreaterThan(0);
    } finally { await fixture.close(); }
  }
});

test("objective budget reservations remain single-use across workers, UTC midnight and restart", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-objective-budget-"));
  const dsn = "sqlite://" + join(root, "objective.db");
  const main = database(dsn);
  const worker = database(dsn);
  const clock = new FakeClock(new Date("2026-11-25T23:59:50.000Z"));
  try {
    const objectives = await ObjectiveGrantStore.open(main, clock);
    const ledger = await ObjectiveBudgetLedger.open(main, clock);
    const parallel = await ObjectiveBudgetLedger.open(worker, clock);
    const id = "fixture-objective";
    const grant = canonicalJson({ total_usd: 0.7, daily_usd: 0.4, expires_at: "2026-12-01T00:00:00.000Z" });
    await main.query("INSERT INTO objectives (id,asset_id,grant_json,standards,state,next_due_at,reason,by_actor,updated_at) VALUES (?,?,?,?,?,?,?,?,?)")
      .run(id, "fixture-asset", grant, "{}", "active", "2026-11-25T23:59:50.000Z", "", "human:fixture", "2026-11-25T23:59:50.000Z");
    expect(await ledger.reserve(id, "first", 0.35)).toEqual({ created: true, terminal: false, unknown: false });
    expect(await parallel.reserve(id, "first", 0.35)).toEqual({ created: false, terminal: false, unknown: false });
    await expect(parallel.reserve(id, "first", 0.2)).rejects.toMatchObject({ code: "OBJECTIVE_STATE_INVALID" });
    await expect(parallel.reserve(id, "too-much-today", 0.1)).rejects.toMatchObject({ code: "OBJECTIVE_BUDGET_EXCEEDED", detail: { scope: "daily" } });
    await ledger.finish(id, "first", "unknown");
    expect(await parallel.reserve(id, "first", 0.35)).toEqual({ created: false, terminal: false, unknown: true });
    await expect(parallel.finish(id, "first", "release")).rejects.toMatchObject({ code: "OBJECTIVE_STATE_INVALID" });
    expect(await objectives.get(id)).toMatchObject({ spent_usd: 0, reserved_usd: 0.35 });
    clock.advance(15);
    expect(await parallel.reserve(id, "new-day", 0.25)).toEqual({ created: true, terminal: false, unknown: false });
    await parallel.finish(id, "first", "settle", 0.3);
    expect(await objectives.get(id)).toMatchObject({ spent_usd: 0.3, reserved_usd: 0.25 });
    await expect(ledger.reserve(id, "remaining-cap", 0.16)).rejects.toMatchObject({ code: "OBJECTIVE_BUDGET_EXCEEDED", detail: { scope: "total" } });
    const race = await Promise.allSettled([ledger.reserve(id, "remaining-cap", 0.15), parallel.reserve(id, "rival", 0.15)]);
    expect(race.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
    const rejected = race.find((outcome): outcome is PromiseRejectedResult => outcome.status === "rejected");
    expect(rejected?.reason).toMatchObject({ code: "OBJECTIVE_BUDGET_EXCEEDED" });
    const winner = race[0].status === "fulfilled" ? "remaining-cap" : "rival";
    await ledger.finish(id, winner, "settle", 0.25);
    expect(await objectives.get(id)).toMatchObject({ state: "paused", reason: "billing_overrun", spent_usd: 0.55, reserved_usd: 0.25 });
    await objectives.change(id, "revoke", "human:fixture", "stop");
    await ledger.finish(id, "new-day", "release");
    await ledger.finish(id, "new-day", "release");
    await expect(ledger.reserve(id, "after-revocation", 0)).rejects.toMatchObject({ code: "OBJECTIVE_FORBIDDEN" });
    expect(await parallel.balances(id)).toEqual({ spent_usd: 0.55, reserved_usd: 0 });
  } finally {
    await worker.close();
    await main.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("host authority freezes the registry standards of an immutable factory job contract", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-objective-authority-"));
  const registry = join(root, "registry");
  cpSync(fixture, registry, { recursive: true });
  const dsn = "sqlite://" + join(root, "authority.db");
  const db = database(dsn);
  let reopened: ReturnType<typeof database> | undefined;
  try {
    const authority = await ObjectiveContractAuthority.open(db);
    const baseline = await loadSnapshot(registry);
    const input = contract();
    const asset = await authority.register(input, "fixture-author");
    expect(asset.id).toMatch(/^asset:sha256:[a-f0-9]{64}$/);
    expect(await authority.register({ ...input, data: { ...input.data, files: [...input.data.files, ...input.data.files] } }, "second-author")).toEqual(asset);
    await expect(authority.requireAuthorized(asset.id, baseline)).rejects.toMatchObject({ code: "ASSET_NOT_AUTHORIZED" });
    await db.exec('CREATE TABLE epoch_pointers (name VARCHAR(64) PRIMARY KEY, "commit" VARCHAR(128) NOT NULL)');
    await db.query('INSERT INTO epoch_pointers(name,"commit") VALUES (?,?)').run("active", "previous");
    await expect(authority.authorize(asset.id, baseline, "host-admin", { requireActiveEpoch: true })).rejects.toMatchObject({ code: "ASSET_CONTEXT_STALE" });
    expect(await db.query("SELECT 1 FROM asset_authorizations").all()).toEqual([]);
    await db.query('UPDATE epoch_pointers SET "commit"=? WHERE name=?').run(baseline.epoch, "active");
    const authorization = await authority.authorize(asset.id, baseline, "host-admin", { requireActiveEpoch: true });
    expect(authorization.by).toBe("host-admin");
    expect(Object.keys(authorization.standards.registry)).toEqual(["Policy:tool-default@1", "Station:upper@1", "Type:note.text@1.0"]);
    expect(Object.keys(authorization.standards.files)).toEqual(["fixtures/note/empty.txt", "fixtures/note/ok.txt"]);
    expect(await authority.authorize(asset.id, baseline, "another-audit-label")).toEqual(authorization);

    reopened = database(dsn);
    const recovered = await ObjectiveContractAuthority.open(reopened);
    writeFileSync(join(registry, "unrelated.txt"), "unrelated registry file");
    expect(await recovered.requireAuthorized(asset.id, await loadSnapshot(registry))).toEqual(authorization);
    writeFileSync(join(registry, "fixtures/note/empty.txt"), "the validator fixture changed");
    const changedSample = await loadSnapshot(registry);
    await expect(recovered.requireAuthorized(asset.id, changedSample)).rejects.toMatchObject({ code: "ASSET_CONTEXT_STALE" });
    await expect(recovered.authorize(asset.id, changedSample, "host-admin")).rejects.toMatchObject({ code: "ASSET_CONTEXT_STALE" });
    const revision = await recovered.register({ ...input, data: { ...input.data, revision: "Update validator fixture" } }, "fixture-author");
    expect(revision.id).not.toBe(asset.id);
    expect((await recovered.authorize(revision.id, changedSample, "host-admin")).standards_digest).not.toBe(authorization.standards_digest);

    writeFileSync(join(registry, "fixtures/note/empty.txt"), readFileSync(join(fixture, "fixtures/note/empty.txt")));
    const station = join(registry, "stations/upper.yaml");
    writeFileSync(station, readFileSync(station, "utf8").replace("guarantees: [non_empty, shouting]", "guarantees: [non_empty]"));
    await expect(recovered.requireAuthorized(asset.id, await loadSnapshot(registry))).rejects.toMatchObject({ code: "ASSET_CONTEXT_STALE" });
  } finally {
    await reopened?.close();
    await db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("authority rejects unsupported cases and invalid MRL before authorizing anything", async () => {
  const db = database();
  try {
    const authority = await ObjectiveContractAuthority.open(db);
    const input = contract();
    for (const changed of [
      { ...input, scope: { subject: "agent:fixture" } },
      { ...input, evidence: [{ kind: "job", id: "self-report" }] },
      { ...input, data: { ...input.data, cases: [{ ...input.data.cases[0], kind: "turn" }] } },
      { ...input, data: { ...input.data, files: ["../other-factory.txt"] } },
      { ...input, data: { ...input.data, cases: [{ ...input.data.cases[0], assert: "unexpected == false" }] } },
    ]) {
      await expect(authority.register(changed, "fixture")).rejects.toMatchObject({ code: "ASSET_CONTRACT_INVALID" });
    }
    expect(await db.query("SELECT 1 FROM asset_records").all()).toEqual([]);
    const missing = await authority.register({ ...input, data: { ...input.data, registry: ["Policy:missing@1"] } }, "fixture");
    await expect(authority.authorize(missing.id, await loadSnapshot(fixture), "host-admin")).rejects.toMatchObject({ code: "ASSET_CONTRACT_INVALID" });
    expect(await db.query("SELECT 1 FROM asset_authorizations").all()).toEqual([]);
  } finally {
    await db.close();
  }
});

test("host CLI freezes Registry contracts and manages durable versioned objective grants", { timeout: 120_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-objective-cli-"));
  const registry = join(root, "registry");
  const file = join(root, "contract.json");
  const databasePath = join(root, "factory.db");
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] =>
      typeof entry[1] === "string" && entry[0] !== "FACTORY_REGISTRY")),
    FACTORY_ROOT: root,
    FACTORY_DB_PATH: databasePath,
    BUSINESS_DB_PATH: databasePath,
    MAO_SQLITE_DSN: "sqlite://" + databasePath,
    MAO_STORAGE_MODE: "local",
    MAO_STATE_PROVIDER: "sqlite",
    MAO_BLOB_PROVIDER: "local",
    MAO_SECRET_PROVIDER: "local",
    MAO_VAULT_PATH: join(root, "vault.json"),
    MAO_VAULT_KEY_PATH: join(root, "vault.key"),
  };
  const run = (argv: string[]) => {
    const result = Bun.spawnSync(argv, { env, stdout: "pipe", stderr: "pipe" });
    expect(new TextDecoder().decode(result.stderr)).toBe("");
    expect(result.exitCode).toBe(0);
    return new TextDecoder().decode(result.stdout).trim();
  };
  const git = (...args: string[]) => run(["git", "-C", registry, "-c", "core.autocrlf=false", ...args]);
  const factory = (...args: string[]) => run([Bun.which("bun")!, "run", "backend/src/cli.ts", ...args]);
  try {
    cpSync(fixture, registry, { recursive: true });
    mkdirSync(join(registry, "agents"));
    writeFileSync(join(registry, "agents", "text-reviewer.yaml"), Bun.YAML.stringify({
      apiVersion: "mao/v1", kind: "Agent", metadata: { name: "text-reviewer", version: 1 },
      spec: { runtime: "script@1", charter: "Verify text", policy: "tool-default@1", lines: ["note-pipeline@1"],
        budget: { daily_usd: 1, turn_usd: 0.1, turn_timeout: "30s" } },
    }));
    writeFileSync(join(root, "factory.json"), JSON.stringify({
      assets: { environment: { domain: "text" } }, governance: { registry: "registry" },
      foreman: { mode: "resident" }, continuity: { enabled: true },
    }));
    writeFileSync(file, JSON.stringify(contract()));
    git("init", "--quiet", "--initial-branch=main", "--template=");
    git("add", ".");
    git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "--quiet", "-m", "Fixture");
    factory("epoch", "init", git("rev-parse", "HEAD"));
    const configuredValue = "contract-fixture-configured-credential";
    new VaultStore(env.MAO_VAULT_PATH, env.MAO_VAULT_KEY_PATH, undefined, env).put("vault://fixture/contract", configuredValue);
    writeFileSync(file, JSON.stringify({ ...contract(), summary: configuredValue }));
    const rejected = Bun.spawnSync([Bun.which("bun")!, "run", "backend/src/cli.ts", "asset", "put", file, "--by", "human:author"], { env, stdout: "pipe", stderr: "pipe" });
    expect(rejected.exitCode).toBe(1);
    expect(new TextDecoder().decode(rejected.stderr)).toContain("资产登记包含已配置的密钥");
    expect(new TextDecoder().decode(rejected.stderr)).not.toContain(configuredValue);
    writeFileSync(file, JSON.stringify(contract()));
    const registered = JSON.parse(factory("asset", "put", file, "--by", "human:author"));
    const authorized = JSON.parse(factory("knowledge", "authorize", registered.id, "--by", "human:administrator"));
    expect(authorized.asset_id).toBe(registered.id);
    expect(authorized.by).toBe("human:administrator");
    expect(authorized.standards.files["fixtures/note/empty.txt"]).toMatch(/^sha256:[a-f0-9]{64}$/);
    const objective = { key: "observe-text-quality", kind: "objective", summary: "Text quality objective", scope: { subject: "factory" },
      requires: [registered.id], data: { intent: "Maintain assessed output quality", observation_scope: "Factory text runs", contract: registered.id } };
    writeFileSync(file, JSON.stringify(objective));
    const version = JSON.parse(factory("asset", "put", file, "--by", "human:author"));
    expect(version.document.data).toEqual(objective.data);
    expect(JSON.parse(factory("asset", "put", file, "--by", "human:other"))).toEqual(version);
    const grantFile = join(root, "grant.json");
    const grant = { agents: ["text-reviewer"], lines: ["Line:note-pipeline@1"], total_usd: 1, daily_usd: 0.25, every_s: 300,
      max_cycle_s: 3600, expires_at: "2099-01-01T00:00:00.000Z",
      extensions: { agent_prefixes: ["text."], line_prefixes: ["text."], max_risk_tier: "T2", policies: ["Policy:tool-default@1"] } };
    writeFileSync(grantFile, JSON.stringify(grant));
    const activated = JSON.parse(factory("objective", "authorize", version.id, "--grant", grantFile, "--by", "human:owner"));
    expect(activated).toMatchObject({ asset_id: version.id, grant, state: "active", active_cycle: null, spent_usd: 0, reserved_usd: 0 });
    expect(JSON.parse(factory("objective", "authorize", version.id, "--grant", grantFile, "--by", "human:retry"))).toEqual(activated);
    expect(JSON.parse(factory("objective", "ls"))).toEqual([activated]);
    let dispatched = 0;
    const options = { root, env, dispatchers: { foreman: async () => { dispatched++; } } };
    const first = createAsyncApp(options);
    const second = createAsyncApp(options);
    try {
      const store = await first.store;
      await first.legacy;
      await second.legacy;
      const epoch = git("rev-parse", "HEAD");
      for (const [id, line, sinkMode] of [["kept", "Line:note-pipeline@1", "execute"], ["foreign", "Line:unrelated@1", "execute"], ["shadow", "Line:note-pipeline@1", "dry-run"]]) {
        await store.db.query("INSERT INTO runs (id,line,epoch,state,plan,plan_digest,inputs,budget_cap_usd,trigger,created_at,updated_at,sink_mode) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
          .run(id, line, epoch, "SUCCEEDED", "{}", "fixture-digest", "{}", 0, "{}", activated.next_due_at, activated.next_due_at, sinkMode);
      }
      await store.db.exec("CREATE TABLE objective_restore_state(singleton INTEGER PRIMARY KEY,restore_generation INTEGER,accepted_at TEXT,accepted_by TEXT)");
      await store.db.query("INSERT INTO objective_restore_state VALUES(1,4,NULL,NULL)").run();
      await first.recoverQueuedWork();
      expect(await store.db.query("SELECT id FROM objective_cycles").all()).toEqual([]);
      await (await ObjectiveGrantStore.open(store.db)).acceptRestore(4, "human:owner");
      await first.recoverQueuedWork();
      const cursor = await store.db.query<{ watermark: number }>("SELECT COALESCE(MAX(seq),0) AS watermark FROM events").get();
      await second.recoverQueuedWork();
      const cycles = await store.db.query<{ id: string; state: string; watermark: number; context: string }>(
        "SELECT id,state,watermark,context FROM objective_cycles WHERE objective_id=?",
      ).all(activated.id);
      expect(cycles).toHaveLength(1);
      expect(cycles[0]).toMatchObject({ state: "discovering", watermark: Number(cursor?.watermark) });
      const discovery = JSON.parse(cycles[0].context);
      expect(discovery).toMatchObject({ epoch, recent_runs: [{ id: "kept", line: "Line:note-pipeline@1" }] });
      const observation = await store.db.query<{ document: string; by_actor: string }>("SELECT document,by_actor FROM asset_records WHERE id=?").get(discovery.observation_asset);
      expect(observation?.by_actor).toBe("system:objective-discovery");
      expect(JSON.parse(observation!.document)).toMatchObject({ evidence: [{ kind: "run", id: "kept" }], requires: [version.id], data: { cycle_id: cycles[0].id } });
      expect(JSON.parse(factory("objective", "show", activated.id)).active_cycle).toBe(cycles[0].id);
      expect(dispatched).toBe(0);
    } finally { await first.shutdown(); await second.shutdown(); }
    expect(JSON.parse(factory("objective", "pause", activated.id, "--reason", "inspect", "--by", "human:owner"))).toMatchObject({ state: "paused", reason: "inspect" });
    expect(JSON.parse(factory("objective", "resume", activated.id, "--by", "human:owner"))).toMatchObject({ state: "active", next_due_at: activated.next_due_at });
    expect(JSON.parse(factory("objective", "revoke", activated.id, "--reason", "retired", "--by", "human:owner"))).toMatchObject({ state: "revoked", reason: "retired" });
    expect(JSON.parse(factory("objective", "show", activated.id))).toMatchObject({ state: "revoked" });
    const invalidGrant = Bun.spawnSync([Bun.which("bun")!, "run", "backend/src/cli.ts", "objective", "resume", activated.id, "--by", "human:owner"], { env, stdout: "pipe", stderr: "pipe" });
    expect(invalidGrant.exitCode).toBe(1);
    const persisted = database(env.MAO_SQLITE_DSN);
    try {
      expect(await persisted.query("SELECT kind,ref_id FROM asset_edges WHERE asset_id=?").all(version.id))
        .toEqual([{ kind: "requires", ref_id: registered.id }]);
      const authority = await ObjectiveContractAuthority.open(persisted);
      const pending = await authority.register({ ...contract(), summary: "New unauthorised standard" }, "human:author");
      await expect(authority.registerObjective({ ...objective, requires: [pending.id], data: { ...objective.data, contract: pending.id } }, "human:author"))
        .rejects.toMatchObject({ code: "ASSET_NOT_AUTHORIZED" });
      await expect(authority.registerObjective({ ...objective, requires: [] }, "human:author"))
        .rejects.toMatchObject({ code: "OBJECTIVE_INVALID" });
    } finally { await persisted.close(); }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
