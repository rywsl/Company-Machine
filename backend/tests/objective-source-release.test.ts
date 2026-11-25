import { expect, test } from "bun:test";
import { FakeClock } from "../src/legacy/foundation";
import { ObjectiveGrantStore } from "../src/objective-grants";
import { releaseObjectiveSource } from "../src/objective-source-release";
import { assertIdentifier } from "../src/sql";
import { AsyncProviderStateDatabase, type AsyncStateDatabase } from "../src/state-database";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";

function remote(db: AsyncStateDatabase): AsyncStateDatabase {
  return {
    dialect: "postgres",
    exec: db.exec.bind(db),
    query: <T>(statement: string) => {
      if (statement.includes("information_schema.columns")) {
        return {
          all: (name: string) => db.query<T>(`PRAGMA table_info(${assertIdentifier(name)})`).all(),
          get: async () => { throw new Error("metadata uses all"); },
          run: async () => { throw new Error("metadata is read-only"); },
        };
      }
      return db.query<T>(statement.replace(/ FOR UPDATE$/, ""));
    },
    transaction: (work) => db.transaction((tx) => work(remote(tx))),
    close: db.close.bind(db),
  };
}

test("source release drains archived work, then fences the grant independently of destination acceptance", async () => {
  const clock = new FakeClock(new Date("2026-11-25T00:00:00.000Z"));
  const source = remote(AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" })));
  const target = remote(AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" })));
  try {
    for (const db of [source, target]) {
      await ObjectiveGrantStore.open(db, clock);
      await db.exec('CREATE TABLE epoch_pointers(name TEXT PRIMARY KEY,"commit" TEXT)');
      await db.query("INSERT INTO epoch_pointers VALUES('active','fixture')").run();
      await db.query("INSERT INTO objectives VALUES (?,?,?,?,?,?,NULL,?,?,?)")
        .run("objective", "asset", '{"expires_at":"2099-01-01T00:00:00.000Z"}', "{}", "paused",
          "2026-11-25T00:00:00.000Z", "cold", "human:source", "2026-11-25T00:00:00.000Z");
    }
    const sourceGrants = await ObjectiveGrantStore.open(source, clock);
    const targetGrants = await ObjectiveGrantStore.open(target, clock);
    await target.query("INSERT INTO objective_restore_state VALUES(1,9,NULL,NULL)").run();
    await source.query("INSERT INTO objectives VALUES (?,?,?,?,?,?,NULL,?,?,?)")
      .run("unrelated", "other-asset", '{"expires_at":"2099-01-01T00:00:00.000Z"}', "{}", "active",
        "2026-11-25T00:00:00.000Z", "", "human:source", "2026-11-25T00:00:00.000Z");
    const release = (transfer = "fixture-transfer") => releaseObjectiveSource(source, "objective", transfer, "human:source", clock);
    await expect(release()).rejects.toMatchObject({ detail: { reason: "source_schema_incomplete" } });
    const tables = [
      "objective_cycles(id TEXT,objective_id TEXT,state TEXT)",
      "objective_cycle_inboxes(cycle_id TEXT,inbox_id TEXT,objective_id TEXT)",
      "foreman_outbox(id TEXT,status TEXT)",
      "objective_dispatches(cycle_id TEXT,state TEXT)",
      "objective_closeout_claims(cycle_id TEXT,claim_until TEXT)",
      "execution_origins(objective_id TEXT,kind TEXT,execution_id TEXT)",
      "run_requests(run_id TEXT,cycle_id TEXT)",
      "run_node_jobs(run_id TEXT,job_id TEXT)",
      "runs(id TEXT,state TEXT)",
      "jobs(id TEXT,state TEXT)",
      "job_events(job_id TEXT,kind TEXT)",
      "service_operations(job_id TEXT,state TEXT)",
      "receipts(job_id TEXT,status TEXT)",
      "objective_model_requests(objective_id TEXT,settled_at TEXT)",
    ];
    for (const declaration of tables) await source.exec(`CREATE TABLE ${declaration}`);
    await source.query("INSERT INTO execution_origins VALUES('objective','run','run')").run();
    await source.query("INSERT INTO runs VALUES('run','RUNNING')").run();
    await expect(release()).rejects.toMatchObject({ detail: { reason: "unfinished_run" } });
    await source.query("UPDATE runs SET state='FAILED'").run();
    await source.query("INSERT INTO run_node_jobs VALUES('run','job')").run();
    await source.query("INSERT INTO jobs VALUES('job','DEAD')").run();
    await source.query("INSERT INTO service_operations VALUES('job','fetching')").run();
    await expect(release()).rejects.toMatchObject({ detail: { reason: "service_unresolved" } });
    await source.query("UPDATE service_operations SET state='completed'").run();
    await source.query("INSERT INTO objective_model_requests VALUES('objective',NULL)").run();
    await expect(release()).rejects.toMatchObject({ detail: { reason: "model_request_unsettled" } });
    await source.query("UPDATE objective_model_requests SET settled_at='2026-11-25T00:00:00.000Z'").run();
    expect((await sourceGrants.get("objective")).state).toBe("paused");
    const [record, replay] = await Promise.all([release(), release()]);
    expect(replay).toEqual(record);
    expect(record).toMatchObject({ objective_id: "objective", transfer_id: "fixture-transfer", released_by: "human:source" });
    await expect(sourceGrants.change("objective", "resume", "human:source"))
      .rejects.toMatchObject({ code: "OBJECTIVE_STATE_INVALID", detail: { state: "revoked" } });
    await expect(release("second-transfer")).rejects.toMatchObject({ detail: { reason: "source_already_released" } });
    expect((await sourceGrants.get("unrelated")).state).toBe("active");
    await expect(targetGrants.change("objective", "resume", "human:target")).rejects.toMatchObject({
      detail: { reason: "restore_needs_acceptance", restore_generation: 9 },
    });
    expect(await targetGrants.acceptRestore(9, "human:target")).toMatchObject({ restore_generation: 9, accepted_by: "human:target" });
    expect((await targetGrants.get("objective")).state).toBe("paused");
    expect(await sourceGrants.get("objective")).toMatchObject({ state: "revoked", reason: "source_ownership_released" });
    await expect(sourceGrants.change("objective", "resume", "human:source"))
      .rejects.toMatchObject({ code: "OBJECTIVE_STATE_INVALID", detail: { state: "revoked" } });
    await sourceGrants.change("unrelated", "pause", "human:source", "cold second root");
    expect(await releaseObjectiveSource(source, "unrelated", "fixture-transfer", "human:source", clock))
      .toMatchObject({ objective_id: "unrelated", transfer_id: "fixture-transfer" });
  } finally { await Promise.all([source.close(), target.close()]); }
});
