import { describe, expect, test } from "bun:test";
import { AsyncProviderStateDatabase } from "../src/state-database";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";
import { AsyncReceiptRepository } from "../src/legacy/async-receipts";
import { CounterIds, FakeClock } from "../src/legacy/foundation";

describe("Promise-only legacy receipts", () => {
  test("claims, publishes, settles, lists and voids idempotently", async () => {
    const provider = new BunSqliteStateProvider({ dsn: "sqlite://:memory:" });
    const database = AsyncProviderStateDatabase.from(provider);
    const receipts = await AsyncReceiptRepository.open(database, new FakeClock(), new CounterIds());
    const claimed = await receipts.claim({ station: "Station:publish@1.0", key: "key-1", jobId: "job-1", inputs: { source: ["bean-1"] }, verifyMethod: "harness" });
    expect(claimed.kind).toBe("new");
    const published = await receipts.publish(claimed.receipt.id, { target: "target", locator: { id: "external-1" }, items: [{ bean: "bean-1", locator: "external-1" }] });
    expect(published.status).toBe("published");
    expect((await receipts.settle(published.id, { ok: true, detail: "verified" })).status).toBe("verified");
    const duplicate = await receipts.claim({ station: "Station:publish@1.0", key: "key-1", jobId: "job-2", inputs: {}, verifyMethod: "harness" });
    expect(duplicate).toMatchObject({ kind: "duplicate", receipt: { id: published.id, status: "verified" } });
    expect((await receipts.list({ status: "verified" })).map((receipt) => receipt.id)).toEqual([published.id]);
    expect((await receipts.void(published.id, { by: "test", reason: "cleanup" })).status).toBe("void");
    await database.close();
  });

  test("rejects a second active claim and preserves failed receipts", async () => {
    const provider = new BunSqliteStateProvider({ dsn: "sqlite://:memory:" });
    const database = AsyncProviderStateDatabase.from(provider);
    const receipts = await AsyncReceiptRepository.open(database, new FakeClock(), new CounterIds());
    const first = await receipts.claim({ station: "Station:publish@1.0", key: "key-2", jobId: "job-1", inputs: {}, verifyMethod: "harness" });
    await expect(receipts.claim({ station: "Station:publish@1.0", key: "key-2", jobId: "job-2", inputs: {}, verifyMethod: "harness" })).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
    await receipts.publish(first.receipt.id, { target: "target", locator: {} });
    await receipts.settle(first.receipt.id, { ok: false, detail: "rejected" });
    await expect(receipts.claim({ station: "Station:publish@1.0", key: "key-2", jobId: "job-3", inputs: {}, verifyMethod: "harness" })).rejects.toMatchObject({ code: "RECEIPT_UNVERIFIED_EXISTS" });
    await database.close();
  });

  test("reserves a long key across receipt states and allows repeated voids", async () => {
    const database = AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" }));
    const clock = new FakeClock();
    const ids = new CounterIds();
    try {
      let receipts = await AsyncReceiptRepository.open(database, clock, ids);
      const request = { station: "Station:publish@1.0", key: "x".repeat(1024), inputs: {}, verifyMethod: "harness" };
      const first = await receipts.claim({ ...request, jobId: "one" });
      await receipts.publish(first.receipt.id, { target: "target", locator: {} });
      receipts = await AsyncReceiptRepository.open(database, clock, ids);
      await expect(receipts.claim({ ...request, jobId: "two" })).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
      await receipts.void(first.receipt.id, { by: "test", reason: "verified absent" });
      const second = await receipts.claim({ ...request, jobId: "two" });
      await receipts.void(second.receipt.id, { by: "test", reason: "verified absent" });
      expect((await receipts.claim({ ...request, jobId: "three" })).kind).toBe("new");
    } finally { await database.close(); }
  });
});
