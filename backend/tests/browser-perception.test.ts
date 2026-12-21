import { expect, test } from "bun:test";
import { BrowserPerceptionPool, perceptionQuery, type BrowserPerceptionHost } from "../src/browser-perception";
import { decodeChromeViewport } from "../src/ui-experience-png";

// 3x5 RGB fixture also used to check Chrome decoding in ui-experience.test.ts.
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAMAAAAFCAIAAAAPE8H1AAAAKUlEQVR4nGNgF1HUs/YITcpnrOmcpg4GTKUwwPzuS7UfGLCUlpaqgwEAb4YPOmDn0boAAAAASUVORK5CYII=",
  "base64",
);
function fixture(limit = 2, ttl = 60000) {
  const stats = {
    observe: true,
    pixels: true,
    closed: 0,
    opens: 0,
    captures: 0,
    attachments: 0,
    inferences: 0,
    document: "loader",
    reloadDuring: undefined as "observe" | "read" | undefined,
    teardownFailure: undefined as "release" | "close" | undefined,
    grade: "exact",
    grades: new Map<number, string>(),
    fail: false,
    loseDuringRead: false,
    expireTileAfterEncoding: false,
    reads: 0,
    loseAfterInference: false,
    evicted: false,
  };
  const pool = new BrowserPerceptionPool(
    (image, width, height) => {
      stats.attachments++;
      expect([...decodeChromeViewport(image).bytes]).toEqual([35, 35, 35]);
      return { path: "one.png", mediaType: "image/png", width, height };
    },
    limit,
    ttl,
  );
  const host: BrowserPerceptionHost = {
    authorize: async (_, mode) => stats[mode],
    open: () => {
      stats.opens++;
      let seq = 0;
      return {
        observe(input) {
          stats.inferences++;
          if (stats.fail) throw Error("host diagnostics must stay local");
          expect(input.elements).toEqual([{ role: "button", box: [0, 1, 3, 3], publicLabel: "" }]);
          if (stats.loseAfterInference) stats.observe = false;
          if (stats.reloadDuring === "observe") stats.document = "new-loader";
          return ++seq;
        },
        inspect(frame, source, details) {
          if (stats.evicted) throw Error("MCU_EXPIRED");
          return {
            frame,
            epoch: 1,
            width: 3,
            height: 5,
            quality: stats.grades.get(frame) ?? stats.grade,
            keyframes: ["verified"],
            objects: [
              {
                ref: "r1",
                source: "vision",
                box: [0, 1, 3, 3],
                role: "unknown",
                agreement: "vision_only",
                publicLabel: "private",
                can_act: true,
                token: "secret",
              },
            ],
            ...(details && { details: [{ ref: "g" + frame + "_1", box: [0, 0, 1, 1], score: 0.5 }] }),
          };
        },
        read() {
          stats.reads++;
          if (stats.expireTileAfterEncoding && stats.reads === 2) throw Error("MCU_MEDIA_SKIPPED");
          if (stats.loseDuringRead) stats.pixels = false;
          if (stats.reloadDuring === "read") stats.document = "new-loader";
          return new Uint8Array([35, 35, 35]);
        },
        close() {
          stats.closed++;
          if (stats.teardownFailure === "close" && stats.closed === 1) throw Error("native close failed");
        },
      };
    },
  };
  const listeners = new Set<() => void>();
  const scope = {
    unitId: "unit",
    unitRunId: "attempt",
    runId: "run",
    businessSystemId: "system",
    projectId: "project",
    accountId: "a",
    tabId: "tab",
    kind: "session" as const,
    resourceId: "a",
    origin: "https://example.org",
  };
  const page = {
    url: scope.origin,
    title: "Example",
    viewport: { width: 3, height: 5 },
    elements: [{ tag: "button", box: [0, 1, 3, 3], label: "", selector: "#secret" }],
  };
  const layout = [0, 0, 1, 1];
  const snapshot = () => ({ page, document: stats.document, layout: [...layout] });
  const source = {
    check: async () => {},
    currentDocument: undefined as (() => Promise<string>) | undefined,
    capture: async () => {
      stats.captures++;
      return png;
    },
    subscribe: async () => {},
    onAccessChange: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (stats.teardownFailure === "release" && listeners.size === 1) throw Error("unsubscribe failed");
      };
    },
  };
  const read = (query?: unknown, resourceId = "a") =>
    pool.observe(
      {
        scope: { ...scope, resourceId },
        host,
        initial: snapshot(),
        page,
        check: async () => {},
        source: async () => source,
        incarnation: async () => "tab-1",
        read: async () => snapshot(),
      },
      perceptionQuery(query),
      query !== undefined,
    );
  return { stats, pool, source, read, listeners, layout };
}

test("perception accepts only bound frame queries and never publishes the host interface", async () => {
  for (const invalid of [
    null,
    { input: "x" },
    { library: "x" },
    { frame: 1 },
    { viewId: "bad" },
    { source: "other" },
    { source: "browser", details: true },
    { region: [0, 0, 1, 1] },
    { frame: 1, viewId: "a".repeat(36), region: [0, 0, 1, 9000] },
  ]) {
    expect(() => perceptionQuery(invalid)).toThrow();
  }
  const { read, pool, stats } = fixture();
  try {
    const first = (await read())!;
    expect(first.objects[0]).toEqual({
      ref: "r1",
      source: "vision",
      box: [0, 1, 3, 3],
      role: "unknown",
      agreement: "vision_only",
      can_act: false,
    });
    const { viewId, frame } = first;
    await expect(read({ frame: 900, viewId })).rejects.toHaveProperty("code", "BROWSER_PERCEPTION_EXPIRED");
    await expect(read({ frame, viewId, region: [0, 0, 4, 5] })).rejects.toHaveProperty(
      "code",
      "BROWSER_PERCEPTION_INVALID",
    );
    expect(await read({ viewId, frame, source: "vision", region: [0, 0, 1, 1] })).toMatchObject({
      attachment: { width: 1, height: 1 },
    });
    expect(stats).toMatchObject({ captures: 1, opens: 1, closed: 0, attachments: 1 });
    stats.grade = "reduced";
    await expect(read({ viewId, frame, details: true })).rejects.toHaveProperty("code", "BROWSER_PERCEPTION_EXPIRED");
  } finally {
    pool.close();
  }
});

test("perception evicts bounded workspaces and releases subscriptions on idle and close", async () => {
  const { read, pool, stats, listeners } = fixture(2);
  try {
    const { viewId, frame } = (await read())!;
    await read(undefined, "b");
    await read(undefined, "c");
    expect(stats.closed).toBe(1);
    expect(listeners.size).toBe(2);
    await expect(read({ viewId, frame })).rejects.toHaveProperty("code", "BROWSER_PERCEPTION_EXPIRED");
    stats.observe = false;
    for (const f of listeners) f();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(stats.closed).toBe(3);
    expect(listeners.size).toBe(0);
  } finally {
    pool.close();
  }
  const short = fixture(1, 80);
  try {
    const { viewId, frame } = (await short.read())!;
    await new Promise((resolve) => setTimeout(resolve, 110));
    await expect(short.read({ viewId, frame })).rejects.toHaveProperty("code", "BROWSER_PERCEPTION_EXPIRED");
    expect(short.stats.closed).toBe(1);
    expect(short.listeners.size).toBe(0);
  } finally {
    short.pool.close();
  }
});

test("perception closes in-flight reads and refuses competing publication on one session", async () => {
  const { read, pool, stats, source } = fixture();
  let start!: () => void;
  let release!: () => void;
  const started = new Promise<void>((resolve) => {
    start = resolve;
  });
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  source.capture = async () => {
    start();
    await hold;
    return png;
  };
  const pending = read();
  await started;
  await expect(read()).rejects.toHaveProperty("code", "BROWSER_PERCEPTION_BUSY");
  pool.close();
  release();
  await expect(pending).rejects.toHaveProperty("code", "BROWSER_PERCEPTION_EXPIRED");
  expect(stats.opens).toBe(0);
  expect(stats.attachments).toBe(0);
});

test("perception rechecks grants after native inference and before publishing any crop", async () => {
  const { read, pool, stats } = fixture();
  try {
    stats.loseAfterInference = true;
    await expect(read({})).rejects.toHaveProperty("code", "BROWSER_PERCEPTION_DENIED");
    expect(stats.closed).toBe(1);
    stats.loseAfterInference = false;
    stats.observe = true;
    const { viewId, frame } = (await read())!;
    stats.loseDuringRead = true;
    await expect(read({ viewId, frame, region: [0, 0, 1, 1] })).rejects.toHaveProperty(
      "code",
      "BROWSER_PERCEPTION_DENIED",
    );
    expect(stats.closed).toBe(2);
    expect(stats.attachments).toBe(0);
  } finally {
    pool.close();
  }
});

test("optional native failure preserves ordinary observation and explicit reads report unavailable", async () => {
  const { read, pool, stats } = fixture();
  try {
    stats.fail = true;
    expect(await read()).toBeUndefined();
    await expect(read({ source: "vision" })).rejects.toHaveProperty("code", "BROWSER_PERCEPTION_UNAVAILABLE");
    expect(stats.closed).toBe(2);
    stats.fail = false;
    const { viewId, frame } = (await read())!;
    stats.evicted = true;
    await expect(read({ viewId, frame })).rejects.toHaveProperty("code", "BROWSER_PERCEPTION_EXPIRED");
    stats.evicted = false;
    expect((await read())!.viewId).toBe(viewId);
  } finally {
    pool.close();
  }
});

test("perception rejects same-origin reloads during inference and crop reads", async () => {
  for (const directCheck of [true, false]) {
    for (const stage of ["observe", "read"] as const) {
      const { read, pool, stats, source, listeners } = fixture();
      try {
        // Only the loader changes. URL, target, layout, grants and pixels agree.
        if (directCheck) source.currentDocument = async () => stats.document;
        stats.reloadDuring = stage;
        const query: Record<string, unknown> = {};
        if (stage === "read") {
          const { viewId, frame } = (await read())!;
          Object.assign(query, { viewId, frame, region: [0, 0, 1, 1] });
        }
        await expect(read(query)).rejects.toHaveProperty("code", "BROWSER_PERCEPTION_EXPIRED");
        expect(stats).toMatchObject({ document: "new-loader", captures: 1, closed: 1, attachments: 0 });
        expect(listeners.size).toBe(0);
      } finally {
        pool.close();
      }
    }
  }
});

test("perception releases every subscription and workspace despite teardown failures", async () => {
  for (const failure of ["release", "close"] as const) {
    const { read, pool, stats, listeners } = fixture();
    try {
      await read();
      await read(undefined, "b");
      expect(listeners.size).toBe(2);
      stats.teardownFailure = failure;
      pool.close();
      pool.close();
      expect(stats.closed).toBe(2);
      expect(listeners.size).toBe(0);
      await expect(read()).rejects.toHaveProperty("code", "BROWSER_PERCEPTION_EXPIRED");
    } finally {
      pool.close();
    }
  }
});

test("perception rejects degraded details and crops without dropping other frames", async () => {
  const { read, pool, stats } = fixture();
  try {
    const { viewId, frame } = (await read())!;
    const newer = (await read())!;
    expect(newer.viewId).toBe(viewId);
    expect(newer.frame).toBeGreaterThan(frame);
    for (const quality of ["reduced", "coarse", "media_skipped"]) {
      stats.grades.set(frame, quality);
      for (const extra of [{ details: true }, { region: [0, 0, 1, 1] }]) {
        await expect(read({ viewId, frame, ...extra })).rejects.toHaveProperty("code", "BROWSER_PERCEPTION_EXPIRED");
      }
      expect(await read({ viewId, frame, source: "vision" })).toMatchObject({ retained: true, quality });
      expect(await read({ viewId, frame: newer.frame, details: true })).toMatchObject({
        retained: true,
        quality: "exact",
        details: [{ ref: "g" + newer.frame + "_1", can_act: false }],
      });
    }
    // The frame stays exact but an individual media tile expires during PNG encoding.
    stats.expireTileAfterEncoding = true;
    await expect(read({ viewId, frame: newer.frame, region: [0, 0, 1, 1] })).rejects.toHaveProperty(
      "code",
      "BROWSER_PERCEPTION_EXPIRED",
    );
    expect(stats).toMatchObject({ captures: 2, reads: 2, opens: 1, closed: 0, attachments: 0 });
  } finally {
    pool.close();
  }
});

test("perception refuses uncalibrated viewport scales before inference", async () => {
  const { read, pool, stats, layout } = fixture();
  try {
    // The before/after layout snapshots agree even under pinch zoom.
    for (const scale of [0, 0.5, 1.25, NaN, Infinity]) {
      layout[3] = scale;
      await expect(read({ source: "fused" })).rejects.toHaveProperty("code", "BROWSER_PERCEPTION_UNAVAILABLE");
    }
    expect(stats.inferences).toBe(0);
    layout[3] = 1;
    expect((await read({ source: "fused" }))!.quality).toBe("exact");
    expect(stats.inferences).toBe(1);
  } finally {
    pool.close();
  }
});

test("perception invalidates pending captures only within the selected attempt and resource", async () => {
  const { read, pool, stats, source, listeners } = fixture();
  try {
    const capture = source.capture;
    source.capture = async () => {
      const bytes = await capture();
      pool.invalidate("other-attempt", "session", "b");
      pool.invalidate("attempt", "machine", "b");
      pool.invalidate("attempt", "session", "a");
      return bytes;
    };
    const { frame, viewId } = (await read({}, "b"))!;
    // The cancelled acquisition has not opened its first workspace yet.
    await expect(read({}, "a")).rejects.toHaveProperty("code", "BROWSER_PERCEPTION_EXPIRED");
    expect(stats).toMatchObject({ captures: 2, opens: 1, closed: 0, attachments: 0 });
    expect(await read({ frame, viewId }, "b")).toMatchObject({ frame, viewId, retained: true });
    source.capture = capture;
    const next = (await read({}, "a"))!;
    expect(next.viewId).not.toBe(viewId);
    pool.invalidate("attempt", "session", "a");
    expect(stats.closed).toBe(1);
    expect(listeners.size).toBe(1);
    await expect(read({ frame: next.frame, viewId: next.viewId }, "a")).rejects.toHaveProperty(
      "code",
      "BROWSER_PERCEPTION_EXPIRED",
    );
    expect(await read({ frame, viewId }, "b")).toMatchObject({ retained: true });
  } finally {
    pool.close();
  }
});
