import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AsyncProviderStateDatabase } from "../src/state-database";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";
import { AsyncWarehouse } from "../src/legacy/async-warehouse";
import { CounterIds, FakeClock } from "../src/legacy/foundation";

describe("Promise-only legacy warehouse", () => {
  test("stores, seals, traces and materializes beans through Bun.SQL SQLite", async () => {
    const root = mkdtempSync(join(tmpdir(), "async-warehouse-"));
    const provider = new BunSqliteStateProvider({ dsn: "sqlite://:memory:" });
    const database = AsyncProviderStateDatabase.from(provider);
    const warehouse = await AsyncWarehouse.open(root, database, new FakeClock(), new CounterIds());
    const source = join(root, "source.txt");
    await writeFile(source, "async warehouse\n", "utf8");
    const input = await warehouse.add({ type: "note.text@1.0", meta: { origin: "test" }, files: { "note.txt": source } });
    const output = await warehouse.add({ type: "note.text@1.0", files: {} });
    await warehouse.sealMany([[input.id, { chars: 16 }], [output.id, { chars: 0 }]], "job-async", `sha256:${"a".repeat(64)}`);
    await warehouse.recordLineage("job-async", { source: [input.id] }, { result: [output.id] });
    const trace = await warehouse.lineage(output.id, "up");
    expect(trace.jobs).toEqual([{ jobId: "job-async", inputs: { source: [input.id] }, outputs: { result: [output.id] } }]);
    expect((await warehouse.list()).map((bean) => bean.id)).toEqual([input.id, output.id]);
    const destination = join(root, "materialized");
    await warehouse.materialize(input.id, destination, "bean");
    expect(await readFile(join(destination, "payload", "note.txt"), "utf8")).toBe("async warehouse\n");
    expect(await warehouse.verify()).toEqual([]);
    await database.close();
    await rm(root, { recursive: true, force: true });
  });

  test("keeps idempotent sealing and rejects conflicting facts", async () => {
    const root = mkdtempSync(join(tmpdir(), "async-warehouse-"));
    const provider = new BunSqliteStateProvider({ dsn: "sqlite://:memory:" });
    const database = AsyncProviderStateDatabase.from(provider);
    const warehouse = await AsyncWarehouse.open(root, database, new FakeClock(), new CounterIds());
    const bean = await warehouse.add({ type: "note.text@1.0", files: {} });
    const digest = `sha256:${"b".repeat(64)}`;
    await warehouse.sealMany([[bean.id, { chars: 1 }]], null, digest);
    await warehouse.sealMany([[bean.id, { chars: 1 }]], null, digest);
    await expect(warehouse.sealMany([[bean.id, { chars: 2 }]], null, digest)).rejects.toMatchObject({ code: "FACTS_CONFLICT" });
    await database.close();
    await rm(root, { recursive: true, force: true });
  });
});
