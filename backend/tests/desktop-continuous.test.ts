import { expect, test } from "bun:test";
import { DesktopPerceptionPool, type DesktopPerceptionHost } from "../src/desktop-perception";
import { FakeClock } from "../src/legacy/foundation";

const owner = { businessSystemId: "system", projectId: "project", unitId: "unit", runId: "run", unitRunId: "attempt" };
const surfaceId = "desktop";
const cursor = ({ frame, viewId }: { frame: number; viewId: string }) => ({ frame, viewId });

async function until(done: () => boolean) {
  for (let i = 0; i < 400; i++) {
    if (done()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw Error("missing background progress");
}

function hold() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { release, promise };
}

function fixture(intervalMs = 10) {
  const clock = new FakeClock();
  const pool = new DesktopPerceptionPool(() => {
    throw Error("unexpected attachment");
  }, clock);
  const state = {
    active: true,
    granted: true,
    pixels: false,
    generation: "a",
    sequence: 40,
    width: 2,
    bit: 0,
    captures: 0,
    opens: 0,
    closed: 0,
    sync: 0,
    reads: 0,
    coldOpenMs: 0,
    skip: 0,
    quality: "exact",
    revoked: () => {},
    afterCapture: async () => {},
    duringAdvance: async () => {},
    duringInspect: () => {},
    asynchronous: true,
    experience: undefined as "write" | "read" | undefined,
    advanced: [] as Array<number | undefined>,
    inspected: [] as Array<[number, string, boolean]>,
    compared: [] as number[][],
  };
  // Deliberately reuse the capture buffer. A one-bit change must be noticed.
  const scratch = new Uint8Array(9);
  const host: DesktopPerceptionHost = {
    continuous: { intervalMs, maxAgeMs: 100 },
    async authorize(scope) {
      expect(scope).toEqual({ ...owner, surfaceId });
      return state.granted
        ? { generation: state.generation, pixels: state.pixels, experience: state.experience }
        : undefined;
    },
    async capture(_, generation) {
      expect(generation).toBe(state.generation);
      state.captures++;
      state.sequence += 1 + state.skip;
      state.skip = 0;
      const rgb = scratch.subarray(0, state.width * 3);
      rgb[rgb.length - 1] = state.bit;
      await state.afterCapture();
      return { rgb, width: state.width, height: 1, sequence: state.sequence };
    },
    onRevoke(_, __, callback) {
      state.revoked = callback;
      return () => {};
    },
    open() {
      state.opens++;
      clock.advance(state.coldOpenMs / 1000);
      let current = 0;
      const width = state.width;
      return {
        observe() {
          state.sync++;
          return ++current;
        },
        advance: state.asynchronous
          ? async (input, sequence, active) => {
              expect(active?.()).toBe(true);
              expect(Object.keys(input).sort()).toEqual(["height", "rgb", "width"]);
              state.advanced.push(sequence);
              await state.duringAdvance();
              return ++current;
            }
          : undefined,
        inspect(frame, source, details) {
          state.inspected.push([frame, source, details]);
          state.duringInspect();
          return {
            frame,
            epoch: 1,
            width,
            height: 1,
            quality: state.quality,
            keyframes: ["scene"],
            objects: [
              { ref: "r" + frame, box: [0, 0, 1, 1], source, agreement: "vision_only", publicLabel: "private" },
            ],
            ...(details && { details: [] }),
          };
        },
        comparePixels(a, b) {
          state.compared.push([a, b]);
          return "changed";
        },
        read() {
          state.reads++;
          throw Error("unauthorized pixel read");
        },
        close() {
          state.closed++;
        },
      };
    },
  };
  const read = async (perception?: Record<string, unknown>) =>
    (await pool.observe(host, owner, { surfaceId, perception }, () => state.active)).perception;
  return { host, state, clock, pool, read };
}

async function exercise(run: (setup: ReturnType<typeof fixture>) => Promise<void>, intervalMs?: number) {
  const f = fixture(intervalMs);
  try {
    await run(f);
  } finally {
    f.pool.close();
  }
}

const rejects = (p: Promise<unknown>, code: string) =>
  expect(p).rejects.toHaveProperty("code", "DESKTOP_PERCEPTION_" + code);

test("desktop continuous prewarms effective pages without issuing unpublished frames", () =>
  exercise(async ({ state, read }) => {
    const first = await read();
    expect(first).toMatchObject({ frame: 1, timing: { ageMs: 0, waitMs: 0, precomputed: false } });
    await until(() => state.captures >= 3);
    expect(state.advanced).toEqual([41]);
    expect(state.inspected).toEqual([[1, "vision", false]]);
    state.bit = 1;
    await until(() => state.inspected.length === 2);
    expect(state.inspected[1]).toEqual([2, "vision", false]);
    await rejects(read({ viewId: first.viewId, frame: 2 }), "EXPIRED");
    expect(state.compared).toEqual([]);
    expect(state.reads).toBe(0);
    const captures = state.captures;
    const second = await read({ since: cursor(first) });
    expect(second).toMatchObject({
      frame: 2,
      objects: [],
      timing: { precomputed: true },
      delta: { previous: 1, unchangedObjects: 1, retained: [[0, "r2"]] },
    });
    expect(state.captures).toBe(captures);
    expect(state.advanced).toEqual([41, 42]);
    expect(state.compared).toEqual([[1, 2]]);
    expect(JSON.stringify(second)).not.toContain("private");
    expect(await read(cursor(second))).not.toHaveProperty("timing");
    expect(await read()).not.toHaveProperty("pixelChange");
    expect(state.compared).toEqual([[1, 2]]);
    expect(state.sync).toBe(0);
  }));

test("desktop continuous keeps real source gaps across identical captures", () =>
  exercise(async ({ state, read }) => {
    await read();
    await until(() => state.captures >= 3);
    state.skip = 2;
    await until(() => state.advanced.length === 2);
    expect(state.advanced).toEqual([41, 44]);
    state.skip = -1;
    await until(() => state.closed === 1);
    expect(state.advanced).toEqual([41, 44]);
  }));

test("desktop continuous retires unsequenced legacy sessions and keeps default reads synchronous", async () => {
  await exercise(async ({ state, host, read }) => {
    delete host.continuous;
    await read();
    expect(await read()).not.toHaveProperty("timing");
    expect(state.sync).toBe(2);
    expect(state.advanced).toEqual([]);
  });
  await exercise(async ({ state, read }) => {
    state.asynchronous = false;
    await read();
    state.skip = 1;
    await until(() => state.closed === 1);
    expect(state.sync).toBe(1);
  });
});

test("desktop continuous refreshes cold starts and stale or evicted effective pages once", () =>
  exercise(async ({ state, clock, read }) => {
    state.coldOpenMs = 400;
    expect(await read()).toMatchObject({ timing: { waitMs: 400, ageMs: 0, precomputed: false } });
    expect(state.captures).toBe(2);
    expect(state.advanced).toEqual([42]);
    clock.advance(0.2);
    state.bit = 1;
    expect((await read()).frame).toBe(2);
    expect(state.captures).toBe(3);
    state.duringInspect = () => {
      state.duringInspect = () => {};
      throw Error("MCU_EXPIRED");
    };
    expect((await read()).frame).toBe(3);
    expect(state.captures).toBe(4);
    expect(state.advanced).toEqual([42, 43, 44]);
    state.duringInspect = () => clock.advance(0.2);
    await rejects(read(), "EXPIRED");
    expect(state.captures).toBe(5);
    expect(state.closed).toBe(1);
  }, 60000));

test("desktop continuous refresh never reuses an expired grant after slow initialization", () =>
  exercise(async ({ state, read }) => {
    state.coldOpenMs = 400;
    state.afterCapture = async () => {
      if (state.captures === 2) state.granted = false;
    };
    await rejects(read(), "DENIED");
    expect(state.advanced).toEqual([]);
    expect(state.closed).toBe(1);
  }));

test("desktop continuous serializes requests against native inference and defers native disposal", async () => {
  for (const revoke of [false, true]) {
    await exercise(async ({ state, read }) => {
      await read();
      const barrier = hold();
      state.duringAdvance = () => barrier.promise;
      state.bit = 1;
      await until(() => state.advanced.length === 2);
      const next = read();
      await rejects(read(), "BUSY");
      expect(state.inspected).toHaveLength(1);
      if (revoke) {
        state.revoked();
        await rejects(next, "EXPIRED");
        expect(state.closed).toBe(0);
        barrier.release();
        await until(() => state.closed === 1);
        expect(state.inspected).toHaveLength(1);
      } else {
        barrier.release();
        expect((await next).frame).toBe(2);
        expect(state.inspected).toHaveLength(3);
        expect(state.captures).toBe(2);
      }
    });
  }
});

test("desktop continuous cancels pending capture on scope grant size or policy change", async () => {
  for (const field of ["active", "granted", "generation", "width", "pixels", "experience", "policy", "revoke"]) {
    await exercise(async ({ state, host, read }) => {
      const first = await read();
      state.afterCapture = async () => {
        if (field === "active") state.active = false;
        if (field === "granted") state.granted = false;
        if (field === "generation") state.generation = "changed";
        if (field === "width") state.width++;
        if (field === "pixels") state.pixels = true;
        if (field === "experience") state.experience = "write";
        if (field === "policy") delete host.continuous;
        if (field === "revoke") state.revoked();
      };
      state.bit = 1;
      await until(() => state.closed === 1);
      expect(state.advanced).toEqual([41]);
      expect(state.inspected).toHaveLength(1);
      expect(state.reads).toBe(0);
      await rejects(read(cursor(first)), ["active", "granted"].includes(field) ? "DENIED" : "EXPIRED");
    });
  }
});

test("desktop continuous idle time never renews from polling or replay", () =>
  exercise(async ({ state, clock, read }) => {
    const first = await read();
    clock.advance(59);
    state.bit = 1;
    await until(() => state.inspected.length === 2);
    expect((await read(cursor(first))).retained).toBe(true);
    const captures = state.captures;
    clock.advance(1);
    await until(() => state.closed === 1);
    expect(state.captures).toBe(captures);
    await rejects(read(cursor(first)), "EXPIRED");
  }));

test("desktop continuous refuses guest policy injection and suppresses deltas under experience grants", () =>
  exercise(async ({ state, read, clock }) => {
    await rejects(read({ continuous: true }), "INVALID");
    expect(state.captures).toBe(0);
    state.experience = "write";
    const first = await read();
    clock.advance(0.2);
    state.bit = 1;
    const next = await read({ since: cursor(first) });
    expect(next).not.toHaveProperty("delta");
    expect(next.objects).toHaveLength(1);
  }, 60000));

test("desktop continuous keeps rejected or revoked first frames out of history", async () => {
  for (const revoke of [false, true]) {
    await exercise(async ({ state, read }) => {
      const barrier = hold();
      state.duringAdvance = () => barrier.promise;
      const first = read();
      await until(() => state.advanced.length === 1);
      if (revoke) state.revoked();
      else state.granted = false;
      barrier.release();
      await rejects(first, revoke ? "EXPIRED" : "DENIED");
      expect(state.closed).toBe(1);
      expect(state.inspected).toHaveLength(0);
      state.granted = true;
      expect((await read()).frame).toBe(1);
      expect(state.opens).toBe(2);
    });
  }
});

test("desktop continuous never publishes a degraded or revoked prewarm as a fresh hit", async () => {
  for (const revoke of [false, true]) {
    await exercise(async ({ state, read }) => {
      const first = await read();
      state.bit = 1;
      if (revoke)
        state.duringInspect = () => {
          state.granted = false;
        };
      else state.quality = "coarse";
      await until(() => (revoke ? state.closed > 0 : state.inspected.length >= 2));
      if (revoke) {
        await rejects(read(cursor(first)), "DENIED");
      } else {
        state.quality = "exact";
        const captures = state.captures;
        const latest = await read();
        expect(latest.frame).toBeGreaterThan(2);
        expect(latest).toMatchObject({ timing: { precomputed: false } });
        expect(state.captures).toBe(captures + 1);
      }
    });
  }
});
