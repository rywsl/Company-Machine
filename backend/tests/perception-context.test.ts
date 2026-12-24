import { expect, test } from "bun:test";
import {
  appendPerceptionTail, buildPerceptionContext, compactPerceptionHistory, deliveredPerceptionRefs, estimatePerceptionTokens,
  perceptionRows, type PerceptionHistoryEntry,
} from "../src/perception-context";
import {
  PerceptionImageDelivery, type PerceptionImageHost, type PerceptionImageRequest, type PerceptionImageUsage,
} from "../src/perception-images";
import { decodeChromeViewport } from "../src/ui-experience-png";

test("prioritizes verified changes without inventing text or object identity", () => {
  const text = { verified: true, before: "0", after: "3" };
  const identity = { verified: true, objectId: "display" };
  const input = { frame: 105, previous: 104, ageMs: 22.5, unchangedObjects: 24 };
  const summary = buildPerceptionContext({ ...input, estimate: (s) => Math.ceil(s.length / 4),
    changes: [
      { index: 1, priority: "background", type: "added" },
      { index: 2, priority: "plan", type: "text_changed", identity: { ...identity, verified: false }, text },
      { index: 3, priority: "anomaly", type: "text_changed", identity, text: { ...text, verified: false } },
      { index: 4, priority: "target", type: "text_changed", text },
      { index: 5, priority: "focus", type: "text_changed", identity, text },
    ] });
  expect(JSON.parse(summary.tail)).toEqual({ ...input, ageMs: 23, pendingEvents: [], changes: [
    { index: 5, priority: "focus", type: "text_changed", object: "display", before: "0", after: "3" },
    { index: 4, priority: "target", type: "changed" },
    { index: 3, priority: "anomaly", type: "changed", object: "display" },
    { index: 2, priority: "plan", type: "changed" },
  ] });
  const idle = buildPerceptionContext({ ...input, changes: [{ index: 1, priority: "background", type: "added" }] });
  expect([idle.tail, idle.newTokens, idle.images, idle.visualTokens]).toEqual(["", 0, 0, 0]);
  const capped = buildPerceptionContext({ ...input, maxChanges: 60, estimate: () => 10,
    changes: Array.from({ length: 40 }, (_, index) => ({ index, type: "added", priority: "unknown" })) });
  expect(JSON.parse(capped.tail).changes.length).toBe(32);
  expect(capped.omitted).toBe(8);
  const large = buildPerceptionContext({ ...input, changes: [
    { index: 5, priority: "focus", type: "text_changed", identity, text: { ...text, after: "x".repeat(500) } },
  ] });
  expect(JSON.parse(large.tail).changes).toEqual([{ index: 5, priority: "focus", type: "changed", object: "display" }]);
  expect(large.newTokens).toBeLessThanOrEqual(256);
});

test("summarizes initial geometry and verified deltas without returning a full page", () => {
  const frame = 12;
  const structure = { frame, objects: [
    { box: [2, 4, 40, 20], role: "button", ref: "private_id", name: "private_name", publicLabel: "private_title" },
    { box: [-1, 0, 20, 40], role: "private_role" },
  ] };
  const first = buildPerceptionContext({ frame, ageMs: 5, structure });
  expect(first.pageTokens).toBe(0);
  expect(first.tail).not.toContain("private");
  expect(JSON.parse(first.tail)).toMatchObject({ baseline: "initial", changes: [
    { type: "added", index: 0, box: [2, 4, 40, 20], role: "button", priority: "unknown" },
  ] });
  const now = { frame: 13, previous: frame, structure, ageMs: 0 };
  const idle = buildPerceptionContext({ ...now, unchangedObjects: 2, changes: [] });
  expect(idle.tail).toBe("");
  expect(idle.newTokens).toBe(0);
  const later = buildPerceptionContext({ ...now, unchangedObjects: 1, changes: [
    { index: 0, type: "changed", priority: "background" },
    { index: 1, type: "text_changed", priority: "focus", identity: { verified: true, objectId: "display" },
      text: { verified: true, before: "0", after: "3" }, box: [4, 4, 50, 30], role: "display" },
  ] });
  expect(JSON.parse(later.tail)).toMatchObject({
    frame: 13, previous: 12, unchangedObjects: 1, pendingEvents: [],
    changes: [{ index: 1, type: "text_changed", before: "0", after: "3", object: "display", box: [4, 4, 50, 30] }],
  });
  expect(later.newTokens).toBeLessThanOrEqual(256);
});

test("delivers only budgeted desktop correction references and active teaching labels", () => {
  const row = { source: "vision", can_act: false, role: "button", box: [150, 120, 220, 150],
    ref: "r_6_42_3_1_3_0", sources: [3], name: "保存设置", purpose: "设置".repeat(80),
    group: 1, inferred: false, interacted: true, publicLabel: "private" };
  const other = { ...row, ref: "r_6_42_3_0_8", sources: [], name: "private", purpose: "private" };
  const structure = { frame: 42, revision: 3, active: [3], objects: [row, other] };
  const data = { ageMs: 14, frame: 42, revision: 3, structure, changes: [
    { ...row, index: 0, priority: "unknown", type: "added" },
    { ...other, index: 1, priority: "unknown", type: "added" },
  ] } as const;
  for (const extra of [{}, { previous: 42, previousRevision: 2, unchangedObjects: 18 }]) {
    const summary = buildPerceptionContext({ ...data, ...extra });
    const body = JSON.parse(summary.tail);
    expect(body).toMatchObject({ frame: 42, revision: 3, changes: [
      { index: 0, type: "added", ref: row.ref, box: row.box, name: row.name, sources: [3] },
    ] });
    expect(body.previousRevision === 2 ? body.revisionChanged : body.baseline === "initial").toBeTrue();
    expect(summary.newTokens).toBeLessThanOrEqual(256);
    expect(summary.tail).not.toMatch(/private|purpose|publicLabel|text_changed/);
    expect(summary.omitted).toBe(1);
    expect(deliveredPerceptionRefs(summary)).toEqual([row.ref]);
    expect(deliveredPerceptionRefs({ ...summary, overBudget: true })).toEqual([]);
  }
  const expanded = buildPerceptionContext({ ...data, page: structure, maxSummaryTokens: 1200 });
  expect(expanded.pageTokens).toBe(estimatePerceptionTokens(structure));
  expect(expanded.newTokens).toBeLessThanOrEqual(2048);
  expect(deliveredPerceptionRefs(expanded)).toEqual([row.ref, other.ref]);
  expect(JSON.parse(expanded.tail).changes[0]).toMatchObject({ purpose: row.purpose,
    group: 1, inferred: false, interacted: true });
  expect(expanded.tail).not.toContain("private");
  const state = buildPerceptionContext({ ...data, previous: 41, unchangedObjects: 1,
    changes: [{ ...data.changes[1], type: "changed" }] });
  expect(JSON.parse(state.tail).changes[0]).toMatchObject({ type: "changed", ref: other.ref, interacted: true });
  expect(state.newTokens).toBeLessThanOrEqual(256);
  const denied = buildPerceptionContext({ ...data, page: structure, maxTokens: expanded.pageTokens - 1 });
  expect(denied.overBudget).toBeTrue();
  expect(deliveredPerceptionRefs(denied)).toEqual([]);
});

test("rejects removed, stale, unbound and unverified desktop annotation evidence", () => {
  const row = { source: "vision", can_act: false, ref: "r_6_42_3_0_1", box: [1, 2, 40, 20],
    name: "private", purpose: "private", sources: [2] };
  const structure = { frame: 42, revision: 3, active: [2], objects: [row] };
  const change = { ...row, index: 0, priority: "focus", type: "changed" } as const;
  const data = { ageMs: 1, frame: 42, previous: 41, revision: 3, structure, changes: [change] };
  for (const patch of [{ frame: 43 }, { revision: 4 }, { structure: undefined },
    { changes: [{ ...change, type: "removed" as const }] }, { changes: [{ ...change, index: 1 }] },
    { changes: [{ ...change, ref: "v6:r1" }] }, { changes: [{ ...change, box: [2, 3, 4, 6] }] },
    ...[{ can_act: true }, { source: "browser" }, { ref: "r_6_42_3_0_3" }].map(fields => ({
      structure: { ...structure, objects: [{ ...row, ...fields }] },
    }))]) {
    const summary = buildPerceptionContext({ ...data, ...patch });
    expect(summary.tail).not.toMatch(/private|sources|ref/);
    expect(deliveredPerceptionRefs(summary)).toEqual([]);
  }
  for (const patch of [{ structure: { ...structure, active: [] } },
    { changes: [{ ...change, sources: [1] }] }, { changes: [{ ...change, sources: [] }] }]) {
    const summary = buildPerceptionContext({ ...data, ...patch });
    expect(summary.tail).not.toMatch(/private|sources/);
    expect(deliveredPerceptionRefs(summary)).toEqual([row.ref]);
  }
});

test("resets broken continuity and preserves same-frame revisions and anomaly references", () => {
  const base = { frame: 14, previous: 14, previousRevision: 0, revision: 1, ageMs: 6 };
  const edited = buildPerceptionContext(base);
  expect(JSON.parse(edited.tail)).toMatchObject({ revisionChanged: true, previousRevision: 0, revision: 1, changes: [] });
  const reset = buildPerceptionContext({ ...base, continuityGap: true, pendingEvents: ["dialog-alert"], changes: [
    { index: 0, type: "text_changed", priority: "anomaly", identity: { verified: true, objectId: "dialog" },
      text: { verified: true, before: "old-message", after: "new-message" }, box: [2, 4, 36, 21], role: "dialog" },
    { index: 1, type: "removed", priority: "focus", identity: { verified: true, objectId: "old-control" } },
  ] });
  expect(JSON.parse(reset.tail)).toMatchObject({ baseline: "reset", continuityGap: true, pendingEvents: ["dialog-alert"],
    changes: [{ index: 0, type: "added", object: "dialog", role: "dialog", box: [2, 4, 36, 21] }] });
  expect(reset.tail).not.toMatch(/previous|old-|new-|text_changed|revisionChanged/);
});

test("falls back to structural evidence when verified text or geometry exceeds the summary budget", () => {
  const change = { index: 1, type: "text_changed", priority: "focus", role: "display", box: [0, 1, 300, 44],
    text: { verified: true, before: "0", after: "3" }, identity: { verified: true, objectId: "display" } } as const;
  const data = { frame: 1234, previous: 1233, ageMs: 0, unchangedObjects: 4, changes: [change] };
  const tight = buildPerceptionContext({ ...data, maxSummaryTokens: 213 });
  expect(JSON.parse(tight.tail).changes[0]).toMatchObject({ type: "text_changed", object: "display", before: "0", after: "3" });
  expect(tight.newTokens).toBeLessThanOrEqual(213);
  expect(buildPerceptionContext({ ...data, maxTokens: 4 }).overBudget).toBeTrue();
  const repeated = buildPerceptionContext({ ...data, changes: [change, change], maxSummaryTokens: 1024 });
  expect(JSON.parse(repeated.tail).changes).toHaveLength(1);
  expect(repeated.omitted).toBe(1);
});

test("keeps the stable prefix and leaves oversized events pending", () => {
  const page = { title: "面板" };
  const pendingEvents = ["interrupt", "interrupt"];
  const input = { frame: 1, ageMs: 5, page, pendingEvents };
  const summary = buildPerceptionContext(input);
  expect(summary.pageTokens).toBe(estimatePerceptionTokens(page));
  expect(summary.newTokens).toBe(summary.pageTokens + Buffer.byteLength(summary.tail));
  expect(JSON.parse(summary.tail).pendingEvents).toEqual(["interrupt"]);
  expect(summary.tail.includes("面板")).toBe(false);
  const prior = Object.freeze([{ content: "system" }, { content: "receipt" }]);
  const wrap = (content: string) => ({ content });
  const next = appendPerceptionTail(prior, summary, wrap);
  expect(next[0]).toBe(prior[0]);
  expect(next[1]).toBe(prior[1]);
  expect(next[2]).toEqual(wrap(summary.tail));
  const overflow = buildPerceptionContext({ ...input, maxTokens: summary.newTokens - 1 });
  expect(overflow.overBudget).toBe(true);
  expect(overflow.tail).toBe("");
  expect(appendPerceptionTail(prior, overflow, wrap)).toBe(prior);
  expect(pendingEvents).toEqual(["interrupt", "interrupt"]);
  expect(buildPerceptionContext({ ...input, maxTokens: 1 }).overBudget).toBe(true);
  expect(() => buildPerceptionContext({ ...input, estimate: () => 0 })).toThrow();
});

test("compacts superseded observations only at justified stage boundaries", () => {
  const history: PerceptionHistoryEntry<string>[] = [
    { message: "old", kind: "observation", tokens: 20, superseded: true },
    { message: "pin", kind: "observation", tokens: 10, superseded: true, reusable: true },
    { message: "safety", kind: "critical", tokens: 10, superseded: true },
    { message: "action", kind: "receipt", tokens: 10, superseded: true },
    { message: "plan", kind: "decision", tokens: 10, superseded: true },
    { message: "proof", kind: "evidence", tokens: 10, superseded: true },
    { message: "latest", kind: "observation", tokens: 10 },
  ];
  const base = { stageBoundary: true, capacity: 300, contextTokens: 80, expectedRemainingTokens: 80 };
  const expensive = { ...base, cacheHitRatio: 1, hitInputPrice: 1, missInputPrice: 10, outputPrice: 10,
    expectedReuses: 1, rewriteTokens: 5 };
  expect(compactPerceptionHistory(history, expensive)).toBe(history);
  expect(compactPerceptionHistory(history, { ...base, capacity: 100, stageBoundary: false })).toBe(history);
  for (const policy of [{ ...expensive, cacheHitRatio: 0 }, { ...base, capacity: 120 },
    { ...base, qualityDegraded: true }, { ...base, imageCount: 2, firstResponseMs: 400, latencyTargetMs: 100 }]) {
    expect(compactPerceptionHistory(history, policy)).toEqual(history.slice(1));
  }
});

function fixture() {
  const reads: number[][] = [];
  const charges: PerceptionImageUsage[] = [];
  const attachments: Uint8Array[] = [];
  const host: PerceptionImageHost<Uint8Array> = {
    leaseId: "lease", scopeId: "scope", sourceGeneration: "desktop-1", frame: 9,
    structureVersion: 2, width: 1280, height: 720, expiresAt: 2000, now: () => 1000,
    authorized: () => true,
    read: (box) => {
      reads.push(box);
      const [x, y, right, bottom] = box;
      const pixels = new Uint8Array((right - x) * (bottom - y) * 3);
      let pos = 0;
      for (let j = y; j < bottom; j++) {
        for (let i = x; i < right; i++) {
          pixels[pos++] = i;
          pixels[pos++] = j;
          pixels[pos++] = 87;
        }
      }
      return pixels;
    },
    estimate: (_w, _h, detail) => detail === "low" ? 10 : 80,
    charge: (usage) => { charges.push(usage); return true; },
    attach: (png) => { attachments.push(png); return png; },
  };
  return { host, reads, charges, attachments, delivery: new PerceptionImageDelivery() };
}
const first = { ref: "r1", box: [1, 2, 3, 4] };
const second = { ref: "r2", box: [41, 42, 45, 46] };
const mosaic = { relevant: true, level: 3, regions: [first, second], mosaic: true } as const;

test("delivers bounded aspect-fit images and exact local pixels on demand", () => {
  const { host, reads, charges, attachments, delivery } = fixture();
  expect(delivery.deliver({ relevant: true, level: 0 }, host)).toBeUndefined();
  expect(delivery.deliver({ relevant: false, level: 5 }, host)).toBeUndefined();
  expect([reads.length, charges.length, attachments.length]).toEqual([0, 0, 0]);
  for (const [level, w, h] of [[1, 384, 216], [2, 640, 360], [5, 1280, 720]] as const) {
    const result = delivery.deliver({ relevant: true, level }, host)!;
    const decoded = decodeChromeViewport(result.attachment);
    expect([decoded.width, decoded.height]).toEqual([w, h]);
    expect(result.metadata.tiles[0].sourceBox).toEqual([0, 0, 1280, 720]);
    expect(result.usage).toEqual({ images: 1, visualTokens: level === 1 ? 10 : 80 });
    expect(result.metadata.inputAllowed).toBe(false);
  }
  const resized = delivery.deliver({ relevant: true, level: 3, regions: [{ ref: "r3", box: [0, 0, 1024, 512] }] }, host)!;
  expect([resized.metadata.width, resized.metadata.height]).toEqual([512, 256]);
  expect(resized.metadata.tiles[0].scaleX).toBe(0.5);
  expect([...decodeChromeViewport(resized.attachment).bytes.slice(0, 3)]).toEqual([1, 1, 87]);
  const exact = delivery.deliver({ relevant: true, level: 4, regions: [first] }, host)!;
  expect([...decodeChromeViewport(exact.attachment).bytes]).toEqual([1, 2, 87, 2, 2, 87, 1, 3, 87, 2, 3, 87]);
  expect(exact.metadata.tiles[0].imageBox).toEqual([0, 0, 2, 2]);
  expect(exact.metadata.tiles[0].scaleY).toBe(1);
  expect(reads.slice(-2)).toEqual([[0, 0, 1024, 512], first.box]);
  expect(attachments.length).toBe(5);
});

test("deduplicates images before charging and honors budget refusal", () => {
  const { host, charges, attachments, delivery } = fixture();
  const request = { relevant: true, level: 4, regions: [first] } as const;
  expect(delivery.deliver(request, { ...host, charge: () => false })).toBeUndefined();
  expect(attachments.length).toBe(0);
  delivery.deliver(request, host);
  expect(delivery.deliver(request, { ...host, frame: 10 })).toBeUndefined();
  expect(charges.length).toBe(1);
  delivery.deliver(request, { ...host, leaseId: "another" });
  delivery.deliver(request, { ...host, scopeId: "another" });
  delivery.deliver(request, { ...host, sourceGeneration: "another" });
  delivery.deliver(request, { ...host, now: () => 2000, expiresAt: 3000 });
  expect(attachments.length).toBe(5);
  delivery.clear();
  expect(() => delivery.deliver(request, { ...host, estimate: () => 0 })).toThrow();
  expect(charges.length).toBe(5);
});

test("numbers mosaics and revalidates the original reference without accepting coordinates", () => {
  const { host, delivery, reads } = fixture();
  const { metadata, attachment } = delivery.deliver(mosaic, host)!;
  expect(reads).toEqual([first.box, second.box]);
  expect(metadata.tiles.map((tile) => tile.number)).toEqual(["01", "02"]);
  expect(metadata.inputAllowed).toBe(false);
  expect(Object.isFrozen(metadata.tiles[0].sourceBox)).toBe(true);
  expect(JSON.stringify(metadata).includes(first.ref)).toBe(false);
  const { bytes, width } = decodeChromeViewport(attachment);
  for (const [i, tile] of metadata.tiles.entries()) {
    const [x, y, right] = tile.imageBox;
    const pos = (y * width + x) * 3;
    expect([...bytes.slice(pos, pos + 3)]).toEqual(i ? [41, 42, 87] : [1, 2, 87]);
    const secondDigit = ((y - 15) * width + Math.floor((x + right - 14) / 2) + 8) * 3;
    expect(bytes[secondDigit]).toBe(i ? 255 : 0);
    expect(bytes[secondDigit + 6]).toBe(255);
  }
  const calls: string[] = [];
  const verify = (ref: string) => { calls.push(ref); return "fresh"; };
  expect(delivery.reacquire(metadata, "02", host, verify)).toBe("fresh");
  for (const number of ["1", "00", "03", "10,21", "[1,2]", "01 "]) {
    expect(() => delivery.reacquire(metadata, number, host, verify)).toThrow();
  }
  expect(() => delivery.reacquire({ ...metadata }, "01", host, verify)).toThrow();
  for (const stale of [{ leaseId: "lease-2" }, { frame: 10 }, { structureVersion: 3 }, { scopeId: "new" },
    { sourceGeneration: "desktop-2" }, { now: () => 2000 }, { authorized: () => false }]) {
    expect(() => delivery.reacquire(metadata, "01", { ...host, ...stale }, verify)).toThrow();
  }
  delivery.clear();
  expect(() => delivery.reacquire(metadata, "01", host, verify)).toThrow();
  expect(calls).toEqual(["r2"]);
});

test("current structure projects unchanged rows while hiding private fields and over-budget targets", () => {
  const base = { box: [1, 2, 9, 10], role: "button", source: "vision", can_act: false, label: "private" };
  const a = "r_6_7_2_0_1", b = "r_6_7_2_0_2";
  const page = { frame: 7, revision: 2, width: 16, height: 16, active: [2],
    objects: [{ ...base, ref: a, shape: "model" }, { ...base, ref: b, shape: "private", sources: [2], name: "Confirmed" }] };
  const rows = perceptionRows(page, 7, 2, 128)!;
  expect(rows).toMatchObject({ objectCount: 2, objectsOmitted: 1, objects: [{ ref: a, box: base.box, shape: "model" }] });
  expect(JSON.stringify(rows)).not.toContain("private");
  const summary = buildPerceptionContext({ frame: 7, revision: 2, ageMs: 0, changes: [], includeObservation: true });
  expect(deliveredPerceptionRefs({ ...summary, tail: JSON.stringify({
    frame: 7, structureRevision: 2, changes: [], ...rows,
  }) })).toEqual([a]);
  expect(perceptionRows(page, 7, 2, 500)!.objects[1]).toMatchObject({ ref: b, name: "Confirmed" });
  expect(JSON.stringify(perceptionRows(page, 7, 3, 500))).not.toContain(a);
});

test("event tails sort and deduplicate details while reporting every omitted event", () => {
  const event = (sequence: number) => ({ eventId: "event-" + sequence, sequence, type: "FAILED",
    priority: "P1" as const, requiresAck: true });
  const summary = buildPerceptionContext({ ageMs: 0, maxSummaryTokens: 8000, maxTokens: 8000,
    pendingEventDetails: [event(2), event(1), event(2), { ...event(3), sequence: -1 }], eventsOmitted: 2 });
  expect(JSON.parse(summary.tail)).toMatchObject({
    events: [event(1), event(2)], eventsOmitted: 4,
  });
  expect(JSON.parse(summary.tail)).not.toHaveProperty("frame");
  const capped = buildPerceptionContext({ ageMs: 0, maxSummaryTokens: 20_000, maxTokens: 20_000,
    pendingEventDetails: Array.from({ length: 40 }, (_, i) => event(40 - i)) });
  expect(JSON.parse(capped.tail).events).toHaveLength(32);
  expect(JSON.parse(capped.tail).eventsOmitted).toBe(8);
});

test("rejects invalid regions and rechecks authorization before pixel and attachment access", () => {
  const { host, delivery, reads, charges, attachments } = fixture();
  const requests: PerceptionImageRequest[] = [
    { ...mosaic, level: 5 }, { ...mosaic, mosaic: false }, { ...mosaic, regions: [first, first] },
    { ...mosaic, regions: Array(17).fill(first) }, { relevant: true, level: 3 },
    ...[[0, 1, 0, 5], [-1, 0, 1, 4], [1, 2, 3, 721], [1.2, 2, 3, 4], [1, 2, 3]].map((box) =>
      ({ ...mosaic, regions: [{ ...first, box }, second] })),
  ];
  for (const bad of requests) expect(() => delivery.deliver(bad, host)).toThrow();
  for (const bad of [{ expiresAt: 1000 }, { scopeId: "" }, { width: 8193 }, { width: 8192, height: 8192 },
    { authorized: (_box: readonly number[], ref?: string) => ref !== second.ref }]) {
    expect(() => delivery.deliver(mosaic, { ...host, ...bad })).toThrow();
  }
  expect(reads.length).toBe(0);
  let allowed = true;
  const authorized = () => allowed;
  expect(() => delivery.deliver(mosaic, { ...host, authorized,
    read: (box) => { allowed = false; return host.read(box); } })).toThrow();
  expect(reads).toEqual([first.box]);
  expect(charges.length).toBe(0);
  allowed = true;
  expect(() => delivery.deliver(mosaic, { ...host, authorized, charge: () => { allowed = false; return true; } })).toThrow();
  expect(() => delivery.deliver(mosaic, { ...host, charge: () => { delivery.clear(); return true; } })).toThrow();
  expect(() => delivery.deliver(mosaic, { ...host, read: () => new Uint8Array(3) })).toThrow();
  expect(attachments.length).toBe(0);
});
