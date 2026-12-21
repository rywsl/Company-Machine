import { expect, test } from "bun:test";
import { SqliteStore } from "../src/db";
import { desktopStore, type DesktopExperienceSession } from "../src/desktop-experience";
import { DesktopPerceptionPool, type DesktopPerceptionHost } from "../src/desktop-perception";
import { FakeClock } from "../src/legacy/foundation";
import { createUnitRunOwner } from "../src/unit-run-owner";
import type { UiExperienceCandidate } from "../src/ui-experience";

const surfaceId = "editor";
const tool = {
  id: "panel",
  revision: 0,
  kind: "tool",
  semanticKey: "toggle",
  label: "面板",
  context: "工具栏",
  meaning: "打开面板",
  verify: "核对标题",
};
const detail = { ...tool, id: "hint", kind: "situation", meaning: "面板已展开" };
const negative = { ...tool, id: "video-mark", kind: "hallucination", meaning: "视频画面内的装饰标记" };
function fixture() {
  const store = new SqliteStore(":memory:", ":memory:");
  const system = store.createBusinessSystem({ name: "Layout" });
  const project = store.createIntake({ name: "Draft", business_system_id: system.id, skip_default_units: true });
  const unit = store.createBusinessUnit({
    businessSystemId: system.id,
    projectId: project.id,
    id: "editor",
    name: "Editor",
    kind: "operator",
    status: "ready",
    metadata: {},
  });
  const run = store.createBusinessRun(system.id)!;
  const owner = createUnitRunOwner();
  const attempt = store.claimUnitRun(run.id, unit.id, "view", owner)!;
  const caller = {
    businessSystemId: system.id,
    projectId: project.id,
    unitId: unit.id,
    runId: run.id,
    unitRunId: attempt.id,
  };
  const clock = new FakeClock();
  const pool = new DesktopPerceptionPool(
    (_image, width, height) => ({ width, height, path: "crop.png", mediaType: "image/png" }),
    clock,
  );
  const state = {
    generation: "local-only",
    experience: "write" as "read" | "write" | undefined,
    quality: "exact",
    epoch: 1,
    sequence: 0,
    box: [0, 0, 10, 10],
    samples: 0,
    bytes: new Uint8Array(160),
    review: async () => true,
    beforeReturn: async () => {},
    hits: [] as any[],
    duplicate: false,
    supportsNegative: false,
    acceptsNegative: undefined as DesktopExperienceSession["acceptsNegative"],
    inspectCandidates: (_items: readonly UiExperienceCandidate[]) => {},
    child: false,
    matchedIds: [] as string[],
    matchCalls: 0,
    pixels: true,
    surround: new Uint8Array(144) as Uint8Array | undefined,
  };
  const host: DesktopPerceptionHost = {
    async authorize() {
      return { generation: state.generation, pixels: state.pixels, experience: state.experience };
    },
    async capture() {
      return { width: 16, height: 12, rgb: new Uint8Array(16 * 12 * 3), sequence: ++state.sequence };
    },
    async approveExperience() {
      return state.review();
    },
    open() {
      let n = 0;
      return {
        get supportsNegative() {
          return state.supportsNegative ? true as const : undefined;
        },
        get acceptsNegative() {
          return state.acceptsNegative;
        },
        observe: () => ++n,
        inspect(frame, source, details) {
          const row = { ref: "r1", box: state.box, role: "pane", source, agreement: "vision_only" };
          return {
            frame,
            epoch: state.epoch,
            width: 16,
            height: 12,
            quality: state.quality,
            keyframes: [],
            objects: state.duplicate ? [row, row] : state.child ? [row, { ...row, ref: "r2", parent: "r1" }] : [row],
            ...(details && { details: [{ ref: "g" + frame + "_1", box: [2, 2, 5, 5], score: 0.96 }] }),
          };
        },
        experienceEvidence() {
          state.samples++;
          return { prototype: state.bytes, iconGroup: "f".repeat(64), surround: state.surround };
        },
        async matchExperience({ candidates }) {
          state.matchCalls++;
          state.matchedIds = candidates.map((note) => note.id);
          state.inspectCandidates(candidates);
          for (const c of candidates) c.meaning = "host-only";
          await state.beforeReturn();
          return state.hits;
        },
        read: () => new Uint8Array(3),
        close() {},
      };
    },
  };
  const active = () => store.ownsRunningUnitRun(attempt.id, owner.token);
  const read = async (perception: Record<string, unknown> = {}): Promise<any> =>
    (await pool.observe(host, caller, { surfaceId, perception }, active, store.db)).perception;
  const write = (args: Record<string, unknown>) =>
    pool.annotate(host, caller, { surfaceId, ...args }, active, store.db);
  function here({ frame, viewId }: { frame: number; viewId: string }) {
    return { frame, viewId };
  }
  return {
    read,
    write,
    here,
    state,
    clock,
    host,
    async seed(id: string, note = tool) {
      const records = desktopStore(store.db, { ...caller, surfaceId }, async () => {
        if (!active()) throw Error("claim ended");
      }, () => clock.now().toISOString());
      await records.save(
        { ...note, id },
        async () => ({ prototype: state.bytes, iconGroup: "f".repeat(64), surround: state.surround }),
        async () => true,
      );
    },
    async revokeElsewhere(id = detail.id) {
      const other = new DesktopPerceptionPool(() => {
        throw Error("no image");
      }, clock);
      try {
        await other.annotate(
          host,
          caller,
          { surfaceId, annotation: { id, revision: 1, revoke: true } },
          active,
          store.db,
        );
      } finally {
        other.close();
      }
    },
    close() {
      pool.close();
      store.close();
    },
  };
}

test("desktop annotations require current published targets and explicit write access", async () => {
  const { read, write, here, state, clock, close } = fixture();
  try {
    state.experience = "read";
    const start = here(await read());
    const req = { ...start, target: "r1", annotation: tool };
    await expect(write(req)).rejects.toHaveProperty("code", "DESKTOP_PERCEPTION_DENIED");
    state.experience = "write";
    await expect(write(req)).rejects.toHaveProperty("code", "DESKTOP_PERCEPTION_EXPIRED");
    await read(start);
    await expect(write({ ...req, scope: {} })).rejects.toHaveProperty("code", "DESKTOP_PERCEPTION_INVALID");
    await expect(write({ ...req, annotation: { ...tool, status: "verified" } })).rejects.toHaveProperty(
      "code",
      "UI_EXPERIENCE_INVALID",
    );
    await read({ ...start, details: true, region: [0, 0, 1, 1] });
    const hidden = { ...req, target: "g1_1" };
    await expect(write(hidden)).rejects.toHaveProperty("code", "DESKTOP_PERCEPTION_EXPIRED");
    state.epoch++;
    await expect(write(req)).rejects.toHaveProperty("code", "DESKTOP_PERCEPTION_EXPIRED");
    expect(state.samples).toBe(0);
    state.epoch--;
    await read({ ...start, details: true });
    state.review = async () => {
      state.bytes[0]++;
      return true;
    };
    await expect(write(hidden)).rejects.toHaveProperty("code", "UI_EXPERIENCE_CONFLICT");
    state.review = async () => {
      state.experience = "read";
      return true;
    };
    await expect(write(hidden)).rejects.toHaveProperty("code", "DESKTOP_PERCEPTION_DENIED");
    state.experience = "write";
    state.review = async () => {
      await expect(read()).rejects.toHaveProperty("code", "DESKTOP_PERCEPTION_BUSY");
      return true;
    };
    expect(await write(hidden)).toEqual({ id: "panel", revision: 1, status: "verified" });
    state.duplicate = true;
    const next = here(await read());
    await expect(write({ ...req, ...next })).rejects.toHaveProperty("code", "DESKTOP_PERCEPTION_EXPIRED");
    await expect(write(hidden)).rejects.toHaveProperty("code", "DESKTOP_PERCEPTION_EXPIRED");
    state.duplicate = false;
    const last = here(await read());
    state.review = async () => {
      await clock.sleep(61);
      return true;
    };
    await expect(write({ ...last, target: "r1", annotation: detail })).rejects.toHaveProperty(
      "code",
      "DESKTOP_PERCEPTION_EXPIRED",
    );
    expect((await read()).annotation_count).toBe(0);
  } finally {
    close();
  }
});

test("desktop hallucinations require explicit host capability and leave raw evidence intact", async () => {
  const { read, write, here, state, host, close } = fixture();
  try {
    const frame = here(await read({ details: true }));
    const request = { ...frame, target: "g1_1", annotation: negative };
    await expect(write(request)).rejects.toHaveProperty("code", "DESKTOP_PERCEPTION_DENIED");
    state.supportsNegative = true;
    const review = host.approveExperience;
    delete host.approveExperience;
    await expect(write(request)).rejects.toHaveProperty("code", "DESKTOP_PERCEPTION_DENIED");
    host.approveExperience = review;
    expect(state.samples).toBe(0);
    state.surround = undefined;
    await expect(write(request)).rejects.toHaveProperty("code", "UI_EXPERIENCE_NO_EVIDENCE");
    state.surround = new Uint8Array(144);
    state.review = async () => false;
    expect(await write(request)).toEqual({ id: negative.id, revision: 1, status: "candidate" });
    state.hits = [{ id: negative.id, revision: 1, target: request.target }];
    const inspect = () => read({ ...frame, details: true });
    expect((await inspect()).suppressed_count).toBe(0);
    state.review = async () => true;
    expect(await write({ ...request, annotation: { ...negative, revision: 1 } })).toEqual({
      id: negative.id,
      revision: 2,
      status: "verified",
    });
    state.hits[0].revision = 2;
    // A previously issued ref is also unusable before the caller requests a new view.
    await expect(write({ ...request, annotation: tool })).rejects.toHaveProperty("code", "DESKTOP_PERCEPTION_EXPIRED");
    const filtered = await inspect();
    expect(filtered).toMatchObject({ suppressed_count: 1, annotation_count: 0, annotated_count: 0, details: [] });
    expect(filtered.objects).toHaveLength(1);
    expect(JSON.stringify(filtered)).not.toMatch(/hallucination|video-mark|prototype|surround|iconGroup/);
    await expect(write({ ...request, annotation: tool })).rejects.toHaveProperty("code", "DESKTOP_PERCEPTION_EXPIRED");
    const crop = await read({ ...frame, region: [2, 2, 3, 3] });
    expect(crop.attachment).toMatchObject({ width: 1, height: 1 });
    expect(crop.suppressed_count).toBeUndefined();
    state.pixels = false;
    await expect(read({ ...frame, region: [2, 2, 3, 3] })).rejects.toHaveProperty("code", "DESKTOP_PERCEPTION_DENIED");
    state.experience = "read";
    expect((await inspect()).details).toEqual([]);
    state.supportsNegative = false;
    state.matchedIds = [];
    const unfiltered = await inspect();
    expect(unfiltered.suppressed_count).toBeUndefined();
    expect(unfiltered.details[0].ref).toBe(request.target);
    expect(state.matchedIds).toEqual([]);
    state.supportsNegative = true;
    state.hits[0].target = "r1";
    const next = await read();
    expect(next.objects).toEqual([]);
    expect(next.suppressed_count).toBe(1);
    expect((await read(frame)).objects).toHaveLength(1);
    expect((await inspect()).suppressed_count).toBeUndefined();
    state.quality = "reduced";
    expect((await read(here(next))).objects).toHaveLength(1);
    state.quality = "exact";
    state.experience = "write";
    expect(await write({ annotation: { id: negative.id, revision: 2, revoke: true } })).toMatchObject({
      revision: 3, status: "revoked",
    });
    expect((await read(here(next))).objects).toHaveLength(1);
    expect(state.sequence).toBe(2);
  } finally {
    close();
  }
});

test("desktop negative matchers receive empty authorized reads after revocation without publishing stale hits", async () => {
  const { read, write, here, state, close } = fixture();
  try {
    const first = here(await read());
    expect(state.matchCalls).toBe(0);
    state.supportsNegative = true;
    state.hits = [{ id: negative.id, revision: 1, target: "r1" }];
    expect((await read(first)).objects).toHaveLength(1);
    expect(state.matchCalls).toBe(1);
    expect(state.matchedIds).toEqual([]);
    await write({ ...first, target: "r1", annotation: negative });
    expect(state.matchCalls).toBe(1);
    expect((await read(first)).suppressed_count).toBe(1);
    expect(state.matchedIds).toEqual([negative.id]);
    await write({ annotation: { id: negative.id, revision: 1, revoke: true } });
    expect(state.matchCalls).toBe(2);
    state.experience = "read";
    const restored = await read(first);
    expect(state.matchCalls).toBe(3);
    expect(state.matchedIds).toEqual([]);
    expect(restored).toMatchObject({ suppressed_count: 0, annotation_count: 0, annotated_count: 0 });
    expect(restored.objects.map((row: any) => row.ref)).toEqual(["r1"]);
    await read({ ...first, region: [0, 0, 1, 1] });
    state.experience = undefined;
    await read(first);
    expect(state.matchCalls).toBe(3);
  } finally {
    close();
  }
});

test("desktop suppresses at 256 verified records and preserves positives without suppression on overflow", async () => {
  const { read, write, here, state, seed, close } = fixture();
  try {
    state.supportsNegative = true;
    const key = { ...here(await read()), details: true };
    await write({ ...here(key), target: "r1", annotation: negative });
    // The fake clock pins timestamps. ID ordering puts the negative in
    // position 256 and a conflicting positive just outside the window.
    for (let n = 0; n < 255; n++) await seed("p" + n);
    state.hits = [
      { id: negative.id, revision: 1, target: "r1" },
      { id: "p0", revision: 1, target: "g1_1" },
      { id: "zz-conflict", revision: 1, target: "r1" },
    ];
    const full = await read(key);
    expect(state.matchedIds).toHaveLength(256);
    expect(state.matchedIds.at(-1)).toBe(negative.id);
    expect(full.suppressed_count).toBe(1);
    expect(full.objects).toEqual([]);
    state.beforeReturn = () => seed("zz-conflict");
    const changed = await read(key);
    expect(changed.suppressed_count).toBe(0);
    expect(changed.objects).toHaveLength(1);
    state.beforeReturn = async () => {};
    const overflow = await read(key);
    expect(overflow).toMatchObject({ suppressed_count: 0, annotation_count: 1, annotated_count: 1 });
    expect(overflow.objects).toHaveLength(1);
    expect(overflow.details[0].annotations[0].id).toBe("p0");
    expect(state.matchedIds).toHaveLength(255);
    expect(state.matchedIds).not.toContain(negative.id);
    expect(state.matchedIds).not.toContain("zz-conflict");
    await write({ annotation: { id: "zz-conflict", revision: 1, revoke: true } });
    expect((await read(key)).suppressed_count).toBe(1);
  } finally {
    close();
  }
});

test("desktop prefilter skips only selected negatives and rejects stale, mutated or invented matches", async () => {
  const { read, here, state, seed, close } = fixture();
  try {
    state.supportsNegative = true;
    const frame = here(await read({ details: true }));
    const inspect = () => read({ ...frame, details: true });
    await seed("accept", negative);
    await seed("skip", negative);
    await seed("one");
    await seed("two", { ...tool, meaning: "关闭面板" });
    const seen: unknown[] = [];
    state.acceptsNegative = (...args) => {
      seen.push(args);
      return args[0] === "accept";
    };
    const hit = { id: "accept", revision: 1, target: "r1" };
    state.hits = [hit, { ...hit, id: "skip", target: "g1_1" }];
    const originals: unknown[] = [];
    state.inspectCandidates = (items) => {
      const note = items.find((item) => item.id === "accept")!;
      originals.push([note.meaning, note.prototype![0], note.surround![0]]);
      note.id = "skip";
      note.prototype![0] = 42;
      note.surround![0] = 37;
    };
    const filtered = await inspect();
    expect(seen).toEqual([["accept", 1, "f".repeat(64)], ["skip", 1, "f".repeat(64)]]);
    expect(state.matchedIds).toEqual(["accept", "one", "two"]);
    expect(filtered.suppressed_count).toBe(1);
    expect(filtered.objects).toEqual([]);
    expect(filtered.details.map((d: any) => d.ref)).toEqual(["g1_1"]);
    state.hits = [hit, { ...hit, id: "one" }, { ...hit, id: "two" }];
    expect(await inspect()).toMatchObject({ suppressed_count: 0, annotation_count: 0 });
    expect(originals).toEqual([[negative.meaning, 0, 0], [negative.meaning, 0, 0]]);
    state.inspectCandidates = () => {};
    state.hits = [hit];
    // The skipped record still belongs to the version fence. Only its revision changes.
    state.beforeReturn = () => seed("skip", { ...negative, revision: 1 });
    expect((await inspect()).suppressed_count).toBe(0);
    state.beforeReturn = async () => {};
    expect((await inspect()).suppressed_count).toBe(1);
    expect(seen.at(-1)).toEqual(["skip", 2, "f".repeat(64)]);
    state.acceptsNegative = () => false;
    expect((await inspect()).suppressed_count).toBe(0);
    expect(state.matchedIds).toEqual(["one", "two"]);
    state.acceptsNegative = (() => Promise.resolve(true)) as any;
    expect((await inspect()).suppressed_count).toBe(0);
    state.acceptsNegative = () => {
      throw Error("unexpected prefilter");
    };
    state.supportsNegative = false;
    expect((await inspect()).suppressed_count).toBeUndefined();
    expect(state.matchedIds).toEqual(["one", "two"]);
  } finally {
    close();
  }
});

test("desktop prefilter counts every verified row and delivers empty reads across overflow and revocation", async () => {
  const { read, here, state, seed, revokeElsewhere, close } = fixture();
  try {
    state.supportsNegative = true;
    const frame = here(await read());
    for (let n = 0; n < 256; n++) await seed("n" + n, negative);
    let visits = 0;
    state.acceptsNegative = (id) => {
      visits++;
      return id === "n0";
    };
    state.hits = [{ id: "n0", revision: 1, target: "r1" }];
    expect((await read(frame)).suppressed_count).toBe(1);
    expect(visits).toBe(256);
    expect(state.matchedIds).toEqual(["n0"]);
    state.beforeReturn = () => seed("zz-outside");
    expect((await read(frame)).suppressed_count).toBe(0);
    state.beforeReturn = async () => {};
    const before = state.matchCalls;
    expect((await read(frame)).suppressed_count).toBe(0);
    expect(state.matchCalls).toBe(before + 1);
    expect(state.matchedIds).toEqual([]);
    expect(visits).toBe(512);
    await revokeElsewhere("zz-outside");
    expect((await read(frame)).suppressed_count).toBe(1);
    await revokeElsewhere("n0");
    expect((await read(frame)).suppressed_count).toBe(0);
    expect(state.matchCalls).toBe(before + 3);
    expect(state.matchedIds).toEqual([]);
    state.acceptsNegative = undefined;
    expect((await read(frame)).suppressed_count).toBe(0);
    expect(state.matchedIds).toHaveLength(255);
  } finally {
    close();
  }
});

test("desktop negative matches preserve ambiguous targets, annotated containers and current revisions", async () => {
  const { read, write, here, state, close, revokeElsewhere } = fixture();
  try {
    state.supportsNegative = true;
    const first = here(await read({ details: true }));
    const save = (annotation: unknown) => write({ ...first, target: "r1", annotation });
    for (const item of [negative, tool, detail, { ...tool, id: "other", meaning: "关闭" }]) await save(item);
    const hit = { id: negative.id, revision: 1, target: "r1" };
    const positive = { ...hit, id: tool.id };
    const local = { id: detail.id, revision: 1, parent: "r1", box: [2, 2, 5, 5] };
    const inspect = async (...hits: unknown[]) => {
      state.hits = hits;
      return read({ ...first, details: true });
    };
    for (const hits of [
      [hit, hit],
      [hit, { ...hit, target: "g1_1" }],
      [{ ...hit, revision: 0 }],
      [{ ...hit, target: "g2_1" }],
      [{ ...hit, parent: "r1" }],
      [{ ...local, id: negative.id }],
      [{ ...hit, unexpected: true }],
      [hit, positive, { ...positive, id: "other" }],
    ]) {
      const result = await inspect(...hits);
      expect(result.suppressed_count).toBe(0);
      expect(result.objects).toHaveLength(1);
      expect(result.details).toHaveLength(1);
      expect(result.annotation_count).toBe(0);
    }
    const conflict = await inspect(positive, hit);
    expect(conflict.suppressed_count).toBe(0);
    expect(conflict.objects[0].annotations.map((item: any) => item.id)).toEqual([tool.id]);
    const container = await inspect(hit, local);
    expect(container).toMatchObject({ suppressed_count: 0, annotation_count: 1, annotated_count: 1 });
    expect(container.objects[0].details[0].annotations[0].id).toBe(detail.id);
    state.child = true;
    expect((await inspect(hit)).objects.map((o: any) => o.ref)).toEqual(["r1", "r2"]);
    const leaf = await inspect({ ...hit, target: "r2" });
    expect(leaf.suppressed_count).toBe(1);
    expect(leaf.objects.map((o: any) => o.ref)).toEqual(["r1"]);
    state.child = false;
    state.duplicate = true;
    expect((await inspect(hit)).objects).toHaveLength(2);
    state.duplicate = false;
    state.beforeReturn = () => revokeElsewhere(negative.id);
    expect((await inspect(hit)).suppressed_count).toBe(0);
    state.beforeReturn = async () => {};
    expect((await inspect(hit)).objects).toHaveLength(1);
  } finally {
    close();
  }
});

test("desktop experience joins verified revisions without exporting host evidence", async () => {
  const { read, write, here, state, close, revokeElsewhere } = fixture();
  try {
    const first = here(await read());
    for (const note of [tool, detail, { ...tool, id: "other", meaning: "关闭面板" }])
      await write({ ...first, target: "r1", annotation: note });
    const hit = { id: tool.id, revision: 1, target: "r1" };
    const local = { id: detail.id, revision: 1, box: [2, 2, 5, 5] };
    state.hits = [
      hit,
      hit,
      { ...hit, id: "other" },
      { ...hit, id: detail.id },
      local,
      { ...local, parent: "r1" },
      { ...local, parent: "missing" },
      { ...local, box: [11, 11, 12, 12], parent: "r1" },
      { ...local, box: [0, 0, 17, 1] },
      { ...local, target: "r1" },
      { ...hit, revision: 2 },
      { ...hit, target: "r99" },
      { ...hit, secret: "hidden" },
    ];
    const one = await read();
    const note = { ...detail, revision: 1, status: "verified" };
    const row = { box: local.box, annotations: [note], can_act: false };
    expect(one).toMatchObject({
      annotation_count: 3,
      annotated_count: 3,
      objects: [{ annotations: [note], details: [row] }],
      matched_details: [row],
    });
    expect(one.matched_details).toEqual([row]);
    expect(JSON.stringify(one)).not.toMatch(/host-only|local-only|surround|prototype|iconGroup|anchor|secret/);
    expect((await read(first)).annotation_count).toBeUndefined();
    expect((await read({ ...here(one), region: [0, 0, 1, 1] })).annotation_count).toBeUndefined();
    state.hits = [{ ...hit, target: "g2_1" }];
    const shown = await read({ ...here(one), details: true });
    expect(shown.details[0].annotations).toEqual([{ ...tool, revision: 1, status: "verified" }]);
    state.beforeReturn = revokeElsewhere;
    state.hits = [{ ...hit, id: detail.id }];
    const revoked = await read(here(one));
    expect(revoked.annotation_count).toBe(0);
    expect(revoked.objects[0].annotations).toBeUndefined();
    state.beforeReturn = async () => {
      state.box[0] = 1;
    };
    await expect(read()).rejects.toHaveProperty("code", "DESKTOP_PERCEPTION_EXPIRED");
    state.hits = [hit];
    state.beforeReturn = async () => {};
    const next = await read();
    expect(next.annotation_count).toBe(1);
    state.beforeReturn = async () => {
      state.experience = undefined;
    };
    await expect(read()).rejects.toHaveProperty("code", "DESKTOP_PERCEPTION_DENIED");
    state.beforeReturn = async () => {};
    expect((await read()).annotation_count).toBeUndefined();
  } finally {
    close();
  }
});
