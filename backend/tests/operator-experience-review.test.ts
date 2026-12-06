import { expect, test } from "bun:test";
import { SqliteStore } from "../src/db";
import { AsyncBusinessStore } from "../src/async-db";
import { AsyncProviderStateDatabase } from "../src/state-database";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";
import { FakeClock } from "../src/legacy/foundation";
import { defaultPlatformSettings, validatePlatformSettingsPatch } from "../src/platform-settings";
import { operatorOutputGate, verifyOutputRecord, verifyPrintedDocument } from "../src/operator-output-gate";

for (const backend of ["sync", "async"]) {
  test(`${backend} reviews only changed experience at the configured interval, once for the whole factory`, async () => {
    const clock = new FakeClock();
    const store = backend === "sync" ? new SqliteStore(":memory:", ":memory:", { clock })
      : await AsyncBusinessStore.open(AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" })), { clock });
    try {
      clock.advance(72 * 3600);
      expect(await store.queueExperienceReview()).toBeUndefined();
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
      if (store instanceof SqliteStore) store.cancelForemanTurn(first!.envelope.id, "queued");
      else await store.cancelForemanMessage(first!.envelope.id);
      const next = await store.queueExperienceReview();
      expect(next?.envelope.id).toBeDefined();
      expect(next?.envelope.id).not.toBe(first?.envelope.id);
      expect(await store.queueExperienceReview()).toBeUndefined();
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
