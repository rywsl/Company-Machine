import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runPerceptionWakeAcceptance } from "../../tools/verify-perception-wake";

test("persists a controlled watch and resumes one isolated Harness turn without polling", { timeout: 10_000 }, async () => {
  const sandbox = mkdtempSync(join(tmpdir(), "mao-wake-"));
  const root = join(sandbox, "evidence");
  try {
    const report = await runPerceptionWakeAcceptance(root, "smoke");
    expect(report.failure).toBeNull();
    expect(report.passed).toBe(true);
    expect(report.tenMinuteAcceptance).toBe(false);
    expect(report.registered).toBe(true);
    expect(report.waitCleared).toBe(true);
    expect(report.counts).toMatchObject({
      harnessCalls: 2, idleHarnessCalls: 0, resumes: 1, wakeCount: 1, delivered: 1, acknowledgedThrough: 1,
    });
    expect(report.counts.samples).toBeGreaterThan(1);
    expect(report.timing.idleWallMs).toBeGreaterThanOrEqual(report.durationMs);
    expect(report.timing.idleMonotonicMs).toBeGreaterThanOrEqual(report.durationMs);
    expect(report.event?.requiresAck).toBe(true);
    const rows: { stage: string; artifactVerified?: boolean; monotonicMs: number }[] =
      readFileSync(join(root, "timeline.jsonl"), "utf8").trim().split("\n").map((line: string) => JSON.parse(line));
    expect(rows.filter(row => row.stage !== "watch-sample").map(row => row.stage)).toEqual([
      "start", "harness-enter", "watch-registered", "harness-exit", "wait-persisted",
      "fixture-complete", "committed-event", "harness-enter", "wake-received", "continued", "harness-exit", "end",
    ]);
    const samples = rows.filter(row => row.stage === "watch-sample");
    expect(samples.length).toBe(report.counts.samples);
    expect(samples.filter(row => row.artifactVerified)).toEqual([samples.at(-1)!]);
    expect(rows.every((row, i) => i === 0 || row.monotonicMs >= rows[i - 1].monotonicMs)).toBe(true);
    expect(JSON.parse(readFileSync(join(root, "report.json"), "utf8"))).toEqual(report);
    const continued = JSON.parse(readFileSync(join(root, "continued.json"), "utf8"));
    expect(continued.eventId).toBe(report.event?.eventId);
    await expect(runPerceptionWakeAcceptance(root, "smoke")).rejects.toThrow();
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});
