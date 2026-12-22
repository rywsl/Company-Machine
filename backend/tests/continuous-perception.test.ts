import { test, expect } from "bun:test";
import { PerceptionLoop, PublicationHistory } from "../src/continuous-perception";

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const cursor = { viewId: "session", frame: 1 };
function page(frame: number, label = "0") {
  return {
    ...cursor,
    frame,
    epoch: 1,
    source: "vision",
    retained: false,
    width: 200,
    height: 100,
    quality: "exact",
    objects: [
      { ref: "r" + frame + "_1", box: [0, 0, 200, 100], role: "window" },
      { ref: "r" + frame + "_2", box: [0, 0, 50, 50], parent: "r" + frame + "_1", role: "control" },
      { ref: "r" + frame + "_3", box: [50, 50, 100, 100], parent: "r" + frame + "_1", role: "text", label },
    ],
  };
}

test("incremental reads only compare the last compatible published page and rotate current aliases", () => {
  const history = new PublicationHistory();
  const first = page(1);
  history.publish(first);
  first.objects[2].label = "mutated";
  const next = history.publish(page(4, "3"), cursor, { ageMs: 10, waitMs: 2, precomputed: true });
  expect(next.objects).toHaveLength(1);
  expect(next).toMatchObject({
    frame: 4,
    objects: [{ label: "3", ref: "r4_3", parent: "r4_1" }],
    timing: { ageMs: 10, waitMs: 2, precomputed: true },
    delta: {
      previous: 1,
      unchangedObjects: 2,
      changes: [{ index: 2, type: "text_changed" }],
      invalidated: [0, 1, 2],
      retained: [
        [0, "r4_1"],
        [1, "r4_2"],
      ],
    },
  });
  const again = history.publish(page(4, "3"), { ...cursor, frame: 4 });
  expect(again).toMatchObject({
    objects: [],
    delta: { unchangedObjects: 3, changes: [], retained: [], invalidated: [] },
  });
  expect(history.publish(page(4, "edit"), { ...cursor, frame: 4 })).not.toHaveProperty("delta");
  expect(history.publish(page(4, "edit"), { ...cursor, frame: 4 })).not.toHaveProperty("delta");
  expect(history.publish(page(5, "edit"), { ...cursor, frame: 4 })).not.toHaveProperty("delta");
  expect(history.publish(page(6, "edit"), { ...cursor, frame: 5 })).toHaveProperty("delta");
  expect(history.publish(page(9), cursor)).not.toHaveProperty("delta");
});

test("expired views, annotations and incomplete pages cannot produce a misleading delta", () => {
  for (const change of [
    { quality: "coarse" },
    { epoch: 7 },
    { width: 201 },
    { source: "fused" },
    { retained: true },
    { viewId: "other" },
    { details: [] },
    { annotation_count: 0 },
    { matched_details: [] },
    { objects: [{ ...page(1).objects[0], annotations: ["note"] }] },
  ]) {
    const history = new PublicationHistory();
    history.publish(page(1));
    expect(history.publish({ ...page(2), ...change }, cursor)).not.toHaveProperty("delta");
  }
  const history = new PublicationHistory();
  history.publish(page(1));
  history.publish({ ...page(2), retained: true });
  expect(history.publish(page(3, "3"), cursor)).toHaveProperty("delta");
});

test("the perception loop bounds concurrent captures and releases waiters when revoked", async () => {
  let started!: () => void,
    unblock!: () => void,
    count = 0,
    failed = 0;
  const began = new Promise<void>((resolve) => {
    started = resolve;
  });
  const blocked = new Promise<void>((resolve) => {
    unblock = resolve;
  });
  const loop = new PerceptionLoop(
    { intervalMs: 1, maxAgeMs: 100 },
    async () => {
      count++;
      started();
      await blocked;
      throw Error("late rejection");
    },
    () => {
      failed++;
    },
  );
  loop.start();
  loop.start();
  await began;
  const done = loop.settle();
  await pause(10);
  expect(count).toBe(1);
  loop.stop();
  await done;
  unblock();
  loop.start();
  await pause(5);
  expect([count, failed]).toEqual([1, 0]);
});

test("failed capture stops scheduling and untrusted cadence is rejected", async () => {
  const policy = { intervalMs: 1, maxAgeMs: 200 };
  for (const n of [0, -1, 0.5, Infinity, 60_001]) {
    expect(
      () =>
        new PerceptionLoop(
          { ...policy, intervalMs: n },
          async () => {},
          () => {},
        ),
    ).toThrow();
    expect(
      () =>
        new PerceptionLoop(
          { ...policy, maxAgeMs: n },
          async () => {},
          () => {},
        ),
    ).toThrow();
  }
  let calls = 0,
    failed = 0;
  const loop = new PerceptionLoop(
    policy,
    async () => {
      calls++;
      throw Error("denied");
    },
    () => {
      failed++;
    },
  );
  loop.start();
  await pause(30);
  expect([calls, failed]).toEqual([1, 1]);
});
