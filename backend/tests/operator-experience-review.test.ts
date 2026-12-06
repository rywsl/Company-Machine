import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SqliteStore } from "../src/db";
import { AsyncBusinessStore } from "../src/async-db";
import { AsyncProviderStateDatabase } from "../src/state-database";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";
import { FakeClock } from "../src/legacy/foundation";
import { defaultPlatformSettings, validatePlatformSettingsPatch } from "../src/platform-settings";
import { operatorOutputGate, verifyOutputRecord, verifyPrintedDocument } from "../src/operator-output-gate";
import { foremanPatrolCancelledEvent, foremanPatrolScheduledEvent, foremanPatrolSkippedEvent, experienceReviewStateKey, legacyExperienceReviewOccurrence } from "../src/operator-experience-review";

for (const backend of ["sync", "async"]) {
  test(`${backend} dispatches a scheduled patrol only for changes and coalesces missed occurrences`, async () => {
    const clock = new FakeClock();
    const store = backend === "sync" ? new SqliteStore(":memory:", ":memory:", { clock })
      : await AsyncBusinessStore.open(AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" })), { clock });
    try {
      await store.setPlatformRecord("platform_settings", { autonomy: { experienceReviewIntervalHours: 2 } });
      const [first] = await store.scheduledForemanPatrols(1);
      clock.advance(2 * 3600);
      await store.appendEvent("operator.signal.recovered", { reason: "no new evidence" });
      await Promise.all([store.recoverScheduledTasks(), store.recoverScheduledTasks()]);
      expect(await store.listQueuedForemanMessageIds()).toEqual([]);
      expect((await store.scheduledForemanPatrols(1))[0].id).not.toBe(first.id);
      const skipped = async () => (await store.eventsAfter()).filter(event => event.type === foremanPatrolSkippedEvent).map(event => event.data);
      expect(await skipped()).toEqual([{ ...first, reason: "no_changes" }]);

      await store.appendEvent("artifact.created", { artifactId: "new-output" });
      clock.advance(8 * 3600);
      await Promise.all([store.recoverScheduledTasks(), store.recoverScheduledTasks()]);
      const [scheduled] = await store.listQueuedForemanMessageIds();
      const [turn] = (await store.listTalkMessages()).filter(message => message.metadata.kind === "foreman_patrol");
      expect(turn.metadata).toMatchObject({ title: "厂长巡检", scheduled_at: store.timestamp() });
      expect(turn.metadata).not.toHaveProperty("unit_ids");
      expect(turn.body).toContain("产物验收");
      expect((await store.eventsAfter()).filter(event => event.type === foremanPatrolScheduledEvent)).toHaveLength(1);

      await store.db.query("INSERT INTO operator_skill_heads(unit_id,skill_key,review_pending_at) VALUES (?,?,?)")
        .run("example", "lesson", store.timestamp());
      const [overlapping] = await store.scheduledForemanPatrols(1);
      clock.advance(2 * 3600);
      await Promise.all([store.recoverScheduledTasks(), store.recoverScheduledTasks()]);
      expect(await store.listQueuedForemanMessageIds()).toEqual([scheduled]);
      expect(await skipped()).toEqual([{ ...first, reason: "no_changes" }, { ...overlapping, reason: "patrol_active" }]);
      if (store instanceof SqliteStore) store.cancelForemanTurn(scheduled, "queued");
      else await store.cancelForemanMessage(scheduled);
      clock.advance(2 * 3600);
      await store.recoverScheduledTasks();
      const [next] = await store.listQueuedForemanMessageIds();
      expect(next).toBeDefined();
      expect(next).not.toBe(scheduled);
      const later = (await store.listTalkMessages()).find(message => message.metadata.kind === "foreman_patrol" && message.metadata.previous_patrol_at);
      expect(later?.body).toContain("上次巡检发起于");
      expect((await store.eventsAfter()).filter(event => event.type === foremanPatrolScheduledEvent)).toHaveLength(2);
    } finally { await store.close(); }
  });

  test(`${backend} cancels multiple scheduled patrols independently and preserves pending work`, async () => {
    const clock = new FakeClock();
    const store = backend === "sync" ? new SqliteStore(":memory:", ":memory:", { clock })
      : await AsyncBusinessStore.open(AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" })), { clock });
    try {
      await store.setPlatformRecord("platform_settings", { autonomy: { experienceReviewIntervalHours: 2 } });
      const dueInHours = (hours: number) => new Date(clock.now().getTime() + hours * 3_600_000).toISOString();
      await store.db.query("INSERT INTO operator_skill_heads(unit_id,skill_key,review_pending_at) VALUES (?,?,?)").run("one", "example", store.timestamp());
      await store.setPlatformRecord("platform_settings", { autonomy: { experienceReviewIntervalHours: 80_000_000 } });
      expect((await store.scheduledForemanPatrols(1))[0]?.scheduledAt).toBe(dueInHours(80_000_000));
      await store.recoverScheduledTasks();
      expect(await store.listQueuedForemanMessageIds()).toEqual([]);
      await store.setPlatformRecord("platform_settings", { autonomy: { experienceReviewIntervalHours: 2 } });
      const [first, second, third, fourth] = await store.scheduledForemanPatrols(4);
      expect(first.scheduledAt).toBe(dueInHours(2));
      expect(second.scheduledAt).toBe(dueInHours(4));
      expect(await store.listQueuedForemanMessageIds()).toEqual([]);

      const skippedAt = store.timestamp();
      const skips = await Promise.all([store.cancelScheduledForemanPatrol(second.id), store.cancelScheduledForemanPatrol(second.id)]);
      for (const receipt of skips) {
        expect(receipt && ("patrol" in receipt ? receipt.patrol : receipt)).toEqual({ ...second, cancelledAt: skippedAt });
      }
      expect(await store.scheduledForemanPatrols(3)).toEqual([first, third, fourth]);
      await store.cancelScheduledForemanPatrol(first.id);
      expect(await store.scheduledForemanPatrols(2)).toEqual([third, fourth]);
      expect((await store.eventsAfter()).filter(event => event.type === foremanPatrolCancelledEvent)).toHaveLength(2);

      clock.advance(2 * 3600);
      await store.recoverScheduledTasks();
      expect(await store.listQueuedForemanMessageIds()).toEqual([]);
      expect((await store.eventsAfter()).filter(event => event.type === foremanPatrolSkippedEvent)).toEqual([]);
      clock.advance(2 * 3600);
      await store.recoverScheduledTasks();
      expect(await store.listQueuedForemanMessageIds()).toEqual([]);
      clock.advance(2 * 3600);
      await Promise.all([store.recoverScheduledTasks(), store.recoverScheduledTasks()]);
      expect(await store.listQueuedForemanMessageIds()).toHaveLength(1);
      expect((await store.eventsAfter()).filter(event => event.type === foremanPatrolScheduledEvent)).toHaveLength(1);
      expect(await store.cancelScheduledForemanPatrol(third.id)).toBeUndefined();
      expect(await store.scheduledForemanPatrols(1)).toEqual([fourth]);

      await store.setPlatformRecord("platform_settings", { autonomy: { experienceReviewIntervalHours: 3 } });
      expect((await store.scheduledForemanPatrols(1))[0]?.scheduledAt).toBe(dueInHours(3));
      expect(await store.cancelScheduledForemanPatrol(fourth.id)).toBeUndefined();
    } finally { await store.close(); }
  });

  test(`${backend} migrates a legacy skipped experience review from the existing schedule`, async () => {
    const clock = new FakeClock();
    const store = backend === "sync" ? new SqliteStore(":memory:", ":memory:", { clock })
      : await AsyncBusinessStore.open(AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" })), { clock });
    try {
      const settings = { autonomy: { experienceReviewIntervalHours: 2 } };
      await store.setPlatformRecord("platform_settings", settings);
      const previous = { lastReview: "2025-12-31T23:00:00.000Z", lastSkip: { id: "old-id", scheduledAt: "2026-01-01T01:00:00.000Z", skippedAt: store.timestamp() } };
      await store.setPlatformRecord(experienceReviewStateKey, previous);
      await store.db.query("INSERT INTO operator_skill_heads(unit_id,skill_key,review_pending_at) VALUES (?,?,?)")
        .run("example", "legacy", store.timestamp());
      const [next] = await store.scheduledForemanPatrols(1);
      expect(next.scheduledAt).toBe("2026-01-01T03:00:00.000Z");
      const legacy = legacyExperienceReviewOccurrence(store.timestamp(), previous, settings);
      expect(legacy?.scheduledAt).toBe(next.scheduledAt);
      expect(await store.cancelScheduledForemanPatrol(previous.lastSkip.id)).toBeDefined();
      expect(await store.cancelScheduledForemanPatrol(legacy!.id)).toBeDefined();
      expect((await store.scheduledForemanPatrols(1))[0]?.scheduledAt).toBe("2026-01-01T05:00:00.000Z");
    } finally { await store.close(); }
  });

  test(`${backend} restores the patrol schedule and exact cancellations after restarting`, async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-patrol-restart-"));
    const path = join(root, "state.db");
    const clock = new FakeClock();
    const open = () => backend === "sync" ? Promise.resolve(new SqliteStore(path, ":memory:", { clock }))
      : AsyncBusinessStore.open(AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: `sqlite://${path.replaceAll("\\", "/")}` })), { clock });
    let store: SqliteStore | AsyncBusinessStore | undefined;
    try {
      store = await open();
      await store.setPlatformRecord("platform_settings", { autonomy: { experienceReviewIntervalHours: 2 } });
      const [first, second, third] = await store.scheduledForemanPatrols(3);
      await store.cancelScheduledForemanPatrol(first.id);
      await store.appendEvent("operator.run.waiting_foreman", { runId: "needs-foreman" });
      await store.close();
      store = undefined;

      clock.advance(2 * 3600);
      store = await open();
      expect(await store.scheduledForemanPatrols(2)).toEqual([second, third]);
      await store.recoverScheduledTasks();
      expect(await store.listQueuedForemanMessageIds()).toEqual([]);
      clock.advance(2 * 3600);
      await store.recoverScheduledTasks();
      expect(await store.listQueuedForemanMessageIds()).toHaveLength(1);
      expect(await store.scheduledForemanPatrols(1)).toEqual([third]);
    } finally {
      await store?.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test(`${backend} pauses automatic patrols and resumes at the next valid slot`, async () => {
    const clock = new FakeClock();
    const store = backend === "sync" ? new SqliteStore(":memory:", ":memory:", { clock })
      : await AsyncBusinessStore.open(AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" })), { clock });
    const settings = (foremanPatrolEnabled: boolean) => ({ autonomy: { foremanPatrolEnabled, experienceReviewIntervalHours: 2 } });
    const toggle = (wasEnabled: boolean, enabled: boolean) => store instanceof SqliteStore
      ? store.db.transaction(() => {
        store.setPlatformRecord("platform_settings", settings(enabled));
        store.applyForemanPatrolSetting(wasEnabled, enabled);
      }).immediate()
      : store.updateSettingsWithPatrol(db => store.setPlatformRecord("platform_settings", settings(enabled), db));
    try {
      await store.setPlatformRecord("platform_settings", { autonomy: { experienceReviewIntervalHours: 2 } });
      const [, , , fourth, fifth] = await store.scheduledForemanPatrols(5);
      await store.cancelScheduledForemanPatrol(fourth.id);
      await store.appendEvent("artifact.created", { artifactId: "before-pause" });
      clock.advance(2 * 3600);
      await store.recoverScheduledTasks();
      const [waiting] = await store.listQueuedForemanMessageIds();
      expect(waiting).toBeDefined();
      const running = await store.enqueueForemanTalk({ role: "system", body: "巡检运行中", metadata: { kind: "foreman_patrol" } });
      await store.claimForemanMessage(running.envelope.id, "patrol-owner");
      const ordinary = await store.enqueueForemanTalk({ role: "user", body: "保留此任务" });

      await toggle(true, false);
      await toggle(false, false);
      expect(await store.scheduledForemanPatrols(5)).toEqual([]);
      expect(await store.cancelScheduledForemanPatrol(fifth.id)).toBeUndefined();
      expect(await store.getForemanMessage(waiting)).toMatchObject({ status: "cancelled" });
      expect(await store.retryCancelledForemanTurn(waiting)).toMatchObject({ code: "FOREMAN_PATROL_PAUSED" });
      expect(await store.ownsForemanClaim(running.envelope.id, "patrol-owner")).toBe(true);
      expect(await store.listQueuedForemanMessageIds()).toEqual([ordinary.envelope.id]);
      await store.completeForemanMessage(running.envelope.id, "patrol-owner");
      await store.appendEvent("artifact.created", { artifactId: "during-pause" });
      clock.advance(4 * 3600);
      await store.recoverScheduledTasks();
      expect(await store.listQueuedForemanMessageIds()).toEqual([ordinary.envelope.id]);

      await toggle(false, true);
      await toggle(true, true);
      expect(await store.scheduledForemanPatrols(1)).toEqual([fifth]);
      await store.recoverScheduledTasks();
      expect(await store.listQueuedForemanMessageIds()).toEqual([ordinary.envelope.id]);
      clock.advance(4 * 3600);
      await store.recoverScheduledTasks();
      expect(await store.listQueuedForemanMessageIds()).toHaveLength(2);
      expect((await store.eventsAfter()).filter(event => event.type === foremanPatrolScheduledEvent).at(-1)?.data)
        .toMatchObject({ scheduledAt: fifth.scheduledAt });
    } finally { await store.close(); }
  });
}

test("experience review accepts a positive whole number of hours and defaults to one day", () => {
  expect(defaultPlatformSettings().autonomy.experienceReviewIntervalHours).toBe(24);
  expect(defaultPlatformSettings().autonomy.foremanPatrolEnabled).toBe(true);
  expect(validatePlatformSettingsPatch({ autonomy: { foremanPatrolEnabled: false } }))
    .toEqual({ autonomy: { foremanPatrolEnabled: false } });
  for (const value of [0, "false", null]) {
    expect(() => validatePlatformSettingsPatch({ autonomy: { foremanPatrolEnabled: value } })).toThrow();
  }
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
