import { expect, test } from "bun:test";
import { SqliteStore } from "../src/db";
import { AsyncBusinessStore } from "../src/async-db";
import { AsyncProviderStateDatabase } from "../src/state-database";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";
import { FakeClock } from "../src/legacy/foundation";
import { defaultPlatformSettings, validatePlatformSettingsPatch } from "../src/platform-settings";
import { operatorOutputGate, verifyOutputRecord, verifyPrintedDocument } from "../src/operator-output-gate";
import { experienceReviewSkippedEvent, experienceReviewStateKey } from "../src/operator-experience-review";

for (const backend of ["sync", "async"]) {
  test(`${backend} reviews only changed experience at the configured interval, once for the whole factory`, async () => {
    const clock = new FakeClock();
    const store = backend === "sync" ? new SqliteStore(":memory:", ":memory:", { clock })
      : await AsyncBusinessStore.open(AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" })), { clock });
    try {
      clock.advance(72 * 3600);
      expect(await store.queueExperienceReview()).toBeUndefined();
      expect(await store.scheduledExperienceReview()).toBeUndefined();
      for (const unit of ["one","two"]) {
        await store.db.query("INSERT INTO operator_skill_heads(unit_id,skill_key,review_pending_at) VALUES (?,?,?)").run(unit, "example", store.timestamp());
      }
      clock.advance(2 * 3600);
      expect(await store.queueExperienceReview()).toBeUndefined();
      await store.setPlatformRecord("platform_settings", { autonomy: { experienceReviewIntervalHours: 2 } });
      const first = await store.queueExperienceReview();
      expect(first?.message.metadata.kind).toBe("operator_experience_review");
      expect(first?.message.metadata).not.toHaveProperty("unit_ids");
      clock.advance(48 * 3600);
      expect(await store.queueExperienceReview()).toBeUndefined();
      await store.db.query("UPDATE operator_skill_heads SET review_pending_at=? WHERE unit_id=?").run(store.timestamp(), "two");
      expect(await store.queueExperienceReview()).toBeUndefined();
      expect(await store.scheduledExperienceReview()).toBeUndefined();
      if (store instanceof SqliteStore) store.cancelForemanTurn(first!.envelope.id, "queued");
      else await store.cancelForemanMessage(first!.envelope.id);
      const next = await store.queueExperienceReview();
      expect(next?.envelope.id).toBeDefined();
      expect(next?.envelope.id).not.toBe(first?.envelope.id);
      expect(await store.queueExperienceReview()).toBeUndefined();
    } finally { await store.close(); }
  });

  test(`${backend} skips one experience review occurrence and preserves changes for the next review`, async () => {
    const clock = new FakeClock();
    const store = backend === "sync" ? new SqliteStore(":memory:", ":memory:", { clock })
      : await AsyncBusinessStore.open(AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" })), { clock });
    try {
      await store.setPlatformRecord("platform_settings", { autonomy: { experienceReviewIntervalHours: 2 } });
      const dueInHours = (hours: number) => new Date(clock.now().getTime() + hours * 3_600_000).toISOString();
      await store.db.query("INSERT INTO operator_skill_heads(unit_id,skill_key,review_pending_at) VALUES (?,?,?)").run("one", "example", store.timestamp());
      await store.setPlatformRecord("platform_settings", { autonomy: { experienceReviewIntervalHours: 80_000_000 } });
      expect((await store.scheduledExperienceReview())?.scheduledAt).toBe(dueInHours(80_000_000));
      expect(await store.queueExperienceReview()).toBeUndefined();
      await store.setPlatformRecord("platform_settings", { autonomy: { experienceReviewIntervalHours: 2 } });
      const first = (await store.scheduledExperienceReview())!;
      expect(first.scheduledAt).toBe(dueInHours(2));
      expect(await store.scheduledExperienceReview()).toEqual(first);
      expect(await store.getPlatformRecord(experienceReviewStateKey)).toBeUndefined();
      expect(await store.listQueuedForemanMessageIds()).toEqual([]);

      const skippedAt = store.timestamp();
      const skips = await Promise.all([store.skipScheduledExperienceReview(first.id), store.skipScheduledExperienceReview(first.id)]);
      for (const receipt of skips) {
        expect(receipt && ("review" in receipt ? receipt.review : receipt)).toEqual({ ...first, skippedAt });
      }
      expect((await store.eventsAfter()).filter(event => event.type === experienceReviewSkippedEvent)).toHaveLength(1);
      const next = (await store.scheduledExperienceReview())!;
      expect(next.id).not.toBe(first.id);
      expect(next.scheduledAt).toBe(dueInHours(4));
      expect(await store.scheduledExperienceReview()).toEqual(next);

      clock.advance(2 * 3600);
      expect(await store.queueExperienceReview()).toBeUndefined();
      expect(await store.scheduledExperienceReview()).toEqual(next);
      clock.advance(2 * 3600);
      const [task, duplicate] = await Promise.all([store.queueExperienceReview(), store.queueExperienceReview()]);
      expect([task, duplicate].filter(Boolean)).toHaveLength(1);
      expect((task ?? duplicate)?.message.metadata.kind).toBe("operator_experience_review");
      expect(await store.scheduledExperienceReview()).toBeUndefined();
      expect(await store.skipScheduledExperienceReview(next.id)).toBeUndefined();
    } finally { await store.close(); }
  });
}

test("experience review accepts a positive whole number of hours and defaults to one day", () => {
  expect(defaultPlatformSettings().autonomy.experienceReviewIntervalHours).toBe(24);
  for (const value of [0, -2, 0.5, "6", null]) {
    expect(() => validatePlatformSettingsPatch({ autonomy: { experienceReviewIntervalHours: value } })).toThrow();
  }
});

test("printed output binds the exact visible field and collected bytes to the current attempt", () => {
  const gate = operatorOutputGate({ kind: "document", printed_document: { html: "file.html", pdf: "file.pdf",
    fields: [{ input: "label", selector: "#label" }] } })!;
  const checks = [{ selector: "#label", text: "睿=&<>" }];
  const receipt = { html: "file.html", pdf: "file.pdf", htmlDigest: "h", pdfDigest: "p", checks };
  const receipts = new Map([[receipt.pdf, receipt]]);
  const inputs = ["label=睿=&<>"];
  const files = [{ path: receipt.html, digest: "h" }, { path: receipt.pdf, digest: "p" }];
  expect(() => verifyOutputRecord({ kind: "document", files: [{ staged: receipt.pdf }] }, gate)).toThrow("file-required");
  verifyPrintedDocument(gate, inputs, receipts, files);
  expect(() => verifyPrintedDocument(gate, ["label=瑞=&<>"], receipts, files)).toThrow("field-mismatch");
  expect(() => verifyPrintedDocument(gate, inputs, new Map(), files)).toThrow("receipt-missing");
  expect(() => verifyPrintedDocument(gate, inputs, receipts, [...files.slice(0,1), { path: receipt.pdf, digest: "changed" }])).toThrow("file-changed");
});
