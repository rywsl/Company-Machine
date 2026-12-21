import { expect, test } from "bun:test";
import { DesktopPerceptionPool, type DesktopPerceptionHost } from "../src/desktop-perception";
import { FakeClock } from "../src/legacy/foundation";
import { decodeChromeViewport } from "../src/ui-experience-png";

const caller = { businessSystemId: "system", projectId: "project", unitId: "unit", runId: "run", unitRunId: "attempt" };
const surfaceId = "workbench";
const region = [1, 0, 3, 1];
const privateValue = "host-private";
type Image = Parameters<ReturnType<DesktopPerceptionHost["open"]>["observe"]>[0];
type Frame = { viewId: string; frame: number };
type Values = Record<string, unknown>;
function replay({ viewId, frame }: Frame, extra: Values = {}) {
  return { viewId, frame, ...extra };
}
function rejects(pending: Promise<unknown>, reason: string) {
  return expect(pending).rejects.toHaveProperty("code", "DESKTOP_PERCEPTION_" + reason);
}

function fixture(limit: number) {
  const clock = new FakeClock();
  const listeners = new Set<() => void>();
  const images: Uint8Array[] = [];
  const pool = new DesktopPerceptionPool(
    (image, width, height) => {
      images.push(image);
      return { width, height, path: "crop.png", mediaType: "image/png" };
    },
    clock,
    limit,
    60000,
  );
  const state = {
    active: true,
    generation: "grant-1",
    pixels: true,
    granted: true,
    grants: 0,
    captures: 0,
    opens: 0,
    closes: 0,
    observations: 0,
    reads: 0,
    sequence: 0,
    width: 3,
    image: {} as Values,
    row: {} as Values,
    quality: "exact",
    repeatFrame: false,
    scratch: undefined as Uint8Array | undefined,
    afterCapture: async () => {},
    afterObserve: () => {},
    afterRead: (bytes: Uint8Array) => {
      void bytes;
    },
  };
  const host: DesktopPerceptionHost = {
    async authorize(scope) {
      state.grants++;
      expect(Object.isFrozen(scope)).toBe(true);
      return state.granted ? { generation: state.generation, pixels: state.pixels } : undefined;
    },
    async capture(scope, generation) {
      expect(generation).toBe(state.generation);
      expect(scope.unitId).toBe(caller.unitId);
      state.captures++;
      const width = state.width,
        height = 2,
        sequence = ++state.sequence;
      const rgb = Uint8Array.from({ length: width * height * 3 }, (_, i) => i + sequence);
      await state.afterCapture();
      return { width, height, rgb, sequence, ...state.image };
    },
    onRevoke(_scope, _generation, invalidate) {
      listeners.add(invalidate);
      return () => listeners.delete(invalidate);
    },
    open() {
      state.opens++;
      const frames = new Map<number, Image>();
      return {
        observe(input) {
          expect(Object.keys(input).sort()).toEqual(["height", "rgb", "width"]);
          state.observations++;
          const frame = state.repeatFrame ? 1 : frames.size + 1;
          frames.set(frame, input);
          state.afterObserve();
          return frame;
        },
        inspect(frame, source, details) {
          const { width, height } = frames.get(frame)!;
          return {
            frame,
            width,
            height,
            epoch: 1,
            quality: state.quality,
            keyframes: ["scene", privateValue],
            lease: privateValue,
            objects: [
              { ref: "r1", source, box: [0, 0, width, height], role: "window", layer: "ui", agreement: "vision_only" },
              {
                ref: "r2",
                source,
                box: [1, 0, 3, 1],
                parent: "r1",
                layer: "overlay",
                score: 0.75,
                agreement: "vision_only",
                can_act: true,
                publicLabel: privateValue,
                token: privateValue,
                ...state.row,
              },
            ],
            ...(details && {
              details: [{ ref: "g" + frame + "_1", box: [0, 0, 1, 1], score: 0.7, text: privateValue }],
            }),
          };
        },
        read(frame, [l, t, r, b]) {
          state.reads++;
          const { width, rgb } = frames.get(frame)!;
          const bytes = state.scratch ?? new Uint8Array((r - l) * (b - t) * 3);
          for (let y = t; y < b; y++)
            bytes.set(rgb.subarray((y * width + l) * 3, (y * width + r) * 3), (y - t) * (r - l) * 3);
          state.afterRead(bytes);
          return bytes;
        },
        close() {
          state.closes++;
          frames.clear();
        },
      };
    },
  };
  const call = (args: Values, who = caller, current = host) => pool.observe(current, who, args, () => state.active);
  const read = async (perception?: Values, id = surfaceId) => (await call({ surfaceId: id, perception })).perception;
  return { host, pool, read, call, state, clock, listeners, images };
}

async function exercise(run: (f: ReturnType<typeof fixture>) => Promise<void>, limit = 4) {
  const f = fixture(limit);
  try {
    await run(f);
  } finally {
    f.pool.close();
  }
  expect(f.listeners.size).toBe(0);
  expect(f.state.closes).toBe(f.state.opens);
}

test("desktop replays pinned vision frames and exact pixel crops without recapture", () =>
  exercise(async ({ read, state, images }) => {
    const first = await read();
    const second = await read({ source: "vision" });
    expect(second).not.toHaveProperty("pixelChange");
    expect(second).toMatchObject({
      viewId: first.viewId,
      frame: 2,
      source: "vision",
      retained: false,
      keyframes: ["scene"],
    });
    const old = await read(replay(first, { details: true, region }));
    expect(old).toMatchObject({
      retained: true,
      frame: 1,
      quality: "exact",
      region,
      details: [{ ref: "g1_1", can_act: false }],
      attachment: { path: "crop.png", width: 2, height: 1, mediaType: "image/png" },
    });
    expect(old.objects).toEqual(first.objects);
    expect(old.objects[1]).toMatchObject({
      source: "vision",
      ref: "r2",
      parent: "r1",
      layer: "overlay",
      can_act: false,
    });
    expect(JSON.stringify(old)).not.toMatch(/host-private|publicLabel|lease|token|grant-1|sequence/);
    await read(replay(second, { region }));
    expect(images.map((image) => [...decodeChromeViewport(image).bytes])).toEqual([
      [4, 5, 6, 7, 8, 9],
      [5, 6, 7, 8, 9, 10],
    ]);
    expect(state).toMatchObject({ captures: 2, observations: 2, reads: 4, opens: 1 });
  }));

test("desktop compares fresh exact pixels independently of changing object counts and replay", () =>
  exercise(async ({ read, host, state, images }) => {
    const open = host.open;
    const pairs: number[][] = [];
    host.open = () => {
      const session = open();
      return {
        ...session,
        inspect(...args) {
          const view = session.inspect(...args);
          const objects = Array.from({ length: view.frame === 1 ? 39 : 44 }, (_, i) => ({
            ...view.objects[0],
            ref: "r" + (i + 1),
          }));
          return { ...view, objects, pixelChange: { status: privateValue } };
        },
        comparePixels(previous, current) {
          pairs.push([previous, current]);
          return current === 2 ? "unchanged" : "changed";
        },
      };
    };
    state.pixels = false;
    state.image = { rgb: new Uint8Array(18) };
    const first = await read();
    expect(first.objects).toHaveLength(39);
    expect(first).not.toHaveProperty("pixelChange");
    const second = await read();
    expect(second.objects).toHaveLength(44);
    expect(second.pixelChange).toEqual({ previousFrame: 1, status: "unchanged" });
    expect(await read(replay(first))).not.toHaveProperty("pixelChange");
    expect(await read(replay(second, { details: true }))).not.toHaveProperty("pixelChange");
    state.image = {};
    expect((await read()).pixelChange).toEqual({ previousFrame: 2, status: "changed" });
    expect(await read(undefined, "other")).not.toHaveProperty("pixelChange");
    state.width = 4;
    expect(await read()).not.toHaveProperty("pixelChange");
    state.generation = "grant-2";
    expect(await read()).not.toHaveProperty("pixelChange");
    expect(pairs).toEqual([
      [1, 2],
      [2, 3],
    ]);
    expect(state.reads).toBe(0);
    expect(images).toHaveLength(0);
  }));

test("desktop limits pixel status to trusted values and keeps only published exact baselines", () =>
  exercise(async ({ read, host, state }) => {
    const open = host.open;
    const pairs: number[][] = [];
    host.open = () => ({
      ...open(),
      comparePixels(previous, current) {
        pairs.push([previous, current]);
        if (current === 3) throw Error("MCU_MEDIA_SKIPPED");
        if (current === 4) return { status: "changed", privateValue } as unknown as "changed";
        return "unknown";
      },
    });
    await read();
    state.quality = "reduced";
    await rejects(read({ details: true }), "EXPIRED");
    state.quality = "exact";
    for (const previousFrame of [1, 3, 4])
      expect((await read()).pixelChange).toEqual({ previousFrame, status: "unknown" });
    state.quality = "coarse";
    expect(await read()).not.toHaveProperty("pixelChange");
    state.quality = "exact";
    expect(await read()).not.toHaveProperty("pixelChange");
    expect(pairs).toEqual([
      [1, 3],
      [3, 4],
      [4, 5],
    ]);
  }));

test("desktop compares pixels after the final grant check and rejects revocation during comparison", async () => {
  for (const invalidateDuringCompare of [false, true])
    await exercise(async ({ read, host, state, listeners }) => {
      const open = host.open;
      let comparisons = 0;
      host.open = () => {
        const session = open();
        return {
          ...session,
          inspect(...args) {
            if (args[0] === 2 && !invalidateDuringCompare) state.granted = false;
            return session.inspect(...args);
          },
          comparePixels() {
            comparisons++;
            for (const invalidate of listeners) invalidate();
            return "changed";
          },
        };
      };
      await read();
      await rejects(read(), invalidateDuringCompare ? "EXPIRED" : "DENIED");
      expect(comparisons).toBe(invalidateDuringCompare ? 1 : 0);
      expect(state.closes).toBe(1);
    });
});

test("desktop rejects invalid requests before authorization and redacts host diagnostics", () =>
  exercise(async ({ call, read, state }) => {
    for (const args of [
      {},
      { surfaceId: "../other" },
      { surfaceId: "127.0.0.1:5900" },
      { surfaceId, address: "other" },
      { surfaceId, unitId: "other" },
      { surfaceId, action: "click" },
    ])
      await rejects(call(args), "INVALID");
    for (const perception of [
      { source: "browser" },
      { source: "fused" },
      { frame: 1 },
      { viewId: "bad" },
      { region },
      { details: 1 },
      { frame: 1, viewId: "a".repeat(36), region: [0, 0, 1.5, 1] },
      { generation: "other" },
      { library: "other" },
      { pixelChange: { previousFrame: 1, status: "unchanged" } },
    ])
      await rejects(read(perception), "INVALID");
    expect(state).toMatchObject({ grants: 0, captures: 0, opens: 0 });
    state.afterCapture = async () => {
      throw Error(privateValue);
    };
    const failure = await read().catch((e: Error) => e);
    expect(failure).toHaveProperty("code", "DESKTOP_PERCEPTION_UNAVAILABLE");
    expect(String(failure)).not.toContain(privateValue);
    expect(JSON.stringify(failure)).not.toContain(privateValue);
  }));

test("desktop rejects malformed captures and browser rows from the visual host", () =>
  exercise(async ({ read, state, images }) => {
    for (const image of [
      { width: 0 },
      { width: 8193 },
      { height: 1.5 },
      { sequence: 0 },
      { sequence: NaN },
      { rgb: new Uint8Array(17) },
      { rgb: [] },
    ]) {
      state.image = image;
      await rejects(read(), "UNAVAILABLE");
    }
    expect(state.observations).toBe(0);
    state.image = {};
    for (const row of [
      { source: "browser" },
      { index: 0 },
      { peer: "b1" },
      { visual: {} },
      { agreement: "spatial" },
      { score: NaN },
      { box: [0, 0, 4, 1] },
    ]) {
      state.row = row;
      await rejects(read(), "UNAVAILABLE");
    }
    expect(images).toHaveLength(0);
  }));

test("desktop scopes frames to the attempt, surface, host and grant generation", () =>
  exercise(async ({ read, call, host, state, listeners }) => {
    const first = await read(),
      perception = replay(first);
    await rejects(read(perception, "other"), "EXPIRED");
    await rejects(call({ surfaceId, perception }, { ...caller, unitRunId: "other" }), "EXPIRED");
    expect((await read(perception)).retained).toBe(true);
    await rejects(call({ surfaceId, perception }, caller, { ...host }), "EXPIRED");
    expect(state.closes).toBe(1);
    const second = await read();
    const staleListener = [...listeners][0];
    state.generation = "grant-2";
    await rejects(read(replay(second)), "EXPIRED");
    state.sequence = 0;
    const third = await read();
    expect(third.viewId).not.toBe(second.viewId);
    staleListener();
    expect((await read(replay(third))).retained).toBe(true);
    for (const invalidate of listeners) invalidate();
    await rejects(read(replay(third)), "EXPIRED");
    expect(state).toMatchObject({ captures: 3, closes: 3 });
  }));

test("desktop retires resized sessions and rejects unsequenced captures and duplicate frames", () =>
  exercise(async ({ read, state }) => {
    const first = await read();
    const current = await read();
    for (const sequence of [2, 1]) {
      state.image = { sequence };
      await rejects(read(), "EXPIRED");
    }
    expect(state.observations).toBe(2);
    expect((await read(replay(first))).retained).toBe(true);
    state.image = {};
    state.width = 4;
    const resized = await read();
    expect(resized.width).toBe(4);
    expect(resized.viewId).not.toBe(current.viewId);
    await rejects(read(replay(current)), "EXPIRED");
    state.repeatFrame = true;
    await rejects(read(), "UNAVAILABLE");
    await rejects(read(replay(resized)), "EXPIRED");
    expect(state).toMatchObject({ opens: 2, closes: 2 });
  }));

test("desktop rechecks access around capture, native inference and pixel publication", () =>
  exercise(async ({ read, state, images }) => {
    state.granted = false;
    await rejects(read(), "DENIED");
    expect(state.captures).toBe(0);
    state.granted = true;
    state.afterCapture = async () => {
      state.generation = "replacement";
    };
    await rejects(read(), "EXPIRED");
    expect(state.opens).toBe(0);
    state.afterCapture = async () => {};
    state.afterObserve = () => {
      state.active = false;
    };
    await rejects(read(), "DENIED");
    expect(state.closes).toBe(1);
    state.active = true;
    state.afterObserve = () => {};
    const current = await read();
    state.pixels = false;
    await rejects(read(replay(current, { region })), "DENIED");
    expect(state.reads).toBe(0);
    expect((await read(replay(current))).retained).toBe(true);
    state.pixels = true;
    state.afterRead = () => {
      state.pixels = false;
    };
    await rejects(read(replay(current, { region })), "DENIED");
    expect(state.closes).toBe(2);
    expect(images).toHaveLength(0);
  }));

test("desktop rejects degraded or changed pixels without exposing an attachment", () =>
  exercise(async ({ read, state, images }) => {
    const first = await read();
    await rejects(read(replay(first, { region: [0, 0, 4, 1] })), "INVALID");
    for (const quality of ["reduced", "coarse", "media_skipped"]) {
      state.quality = quality;
      expect((await read(replay(first))).quality).toBe(quality);
      await rejects(read(replay(first, { region })), "EXPIRED");
      await rejects(read(replay(first, { details: true })), "EXPIRED");
    }
    expect(state.reads).toBe(0);
    state.quality = "exact";
    state.afterRead = () => {
      if (state.reads === 2) throw Error("MCU_MEDIA_SKIPPED");
    };
    await rejects(read(replay(first, { region })), "EXPIRED");
    expect((await read(replay(first))).retained).toBe(true);
    state.afterRead = (bytes) => {
      if (state.reads === 4) bytes[0] ^= 1;
    };
    await rejects(read(replay(first, { region })), "EXPIRED");
    expect(state.reads).toBe(4);
    expect(images).toHaveLength(0);
  }));

test("desktop rejects a crop overwritten in a reused native read buffer", () =>
  exercise(async ({ read, state, images }) => {
    const first = await read();
    state.scratch = new Uint8Array(12).subarray(3, 9);
    state.afterRead = (bytes) => {
      if (state.reads === 2) bytes.fill(255);
    };
    await rejects(read(replay(first, { region })), "EXPIRED");
    expect(state.reads).toBe(2);
    expect(images).toHaveLength(0);
  }));

test("desktop serializes one surface and cancels pending work on revocation or close", async () => {
  for (const close of [false, true])
    await exercise(async ({ read, pool, state, listeners, images }) => {
      await read();
      let start!: () => void, release!: () => void;
      const started = new Promise<void>((resolve) => {
        start = resolve;
      });
      const hold = new Promise<void>((resolve) => {
        release = resolve;
      });
      state.afterCapture = async () => {
        start();
        await hold;
      };
      const pending = read();
      await started;
      await rejects(read(), "BUSY");
      if (close) pool.close();
      else for (const revoke of listeners) revoke();
      release();
      await rejects(pending, "EXPIRED");
      if (close) await rejects(read(), "EXPIRED");
      expect(state).toMatchObject({ captures: 2, observations: 1, closes: 1 });
      expect(images).toHaveLength(0);
    });
});

test("desktop bounds sessions and frame history without renewing either on replay", () =>
  exercise(async ({ read, clock, state }) => {
    const first = await read();
    const second = await read(undefined, "b");
    await read(replay(first));
    await read(undefined, "c");
    await rejects(read(replay(first)), "EXPIRED");
    clock.advance(59);
    expect((await read(replay(second), "b")).retained).toBe(true);
    clock.advance(1);
    await rejects(read(replay(second), "b"), "EXPIRED");
    const old = await read();
    for (let i = 0; i < 127; ++i) await read();
    expect((await read(replay(old))).retained).toBe(true);
    const latest = await read();
    await rejects(read(replay(old)), "EXPIRED");
    expect((await read(replay(latest))).retained).toBe(true);
    expect(state.captures).toBe(132);
  }, 2));
