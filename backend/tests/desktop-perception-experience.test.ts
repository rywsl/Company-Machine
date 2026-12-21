import { expect, test } from "bun:test";
import { SqliteStore } from "../src/db";
import { DesktopPerceptionPool, type DesktopPerceptionHost } from "../src/desktop-perception";
import { FakeClock } from "../src/legacy/foundation";
import { createUnitRunOwner } from "../src/unit-run-owner";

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
  };
  const host: DesktopPerceptionHost = {
    async authorize() {
      return { generation: state.generation, pixels: true, experience: state.experience };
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
            objects: state.duplicate ? [row, row] : [row],
            ...(details && { details: [{ ref: "g" + frame + "_1", box: [2, 2, 5, 5], score: 0.96 }] }),
          };
        },
        experienceEvidence() {
          state.samples++;
          return { prototype: state.bytes, iconGroup: "f".repeat(64), surround: new Uint8Array(144) };
        },
        async matchExperience({ candidates }) {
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
    async revokeElsewhere() {
      const other = new DesktopPerceptionPool(() => {
        throw Error("no image");
      }, clock);
      try {
        await other.annotate(
          host,
          caller,
          { surfaceId, annotation: { id: detail.id, revision: 1, revoke: true } },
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
