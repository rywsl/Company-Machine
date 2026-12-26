// @external-acceptance-file
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ManagedBrowser } from "../src/managed-browser";
import { BrowserPerceptionPool, perceptionQuery, type BrowserPerceptionHost } from "../src/browser-perception";
import type { VisualSource } from "../src/browser-vision";
import { FakeClock } from "../src/legacy/foundation";
import { FactoryError } from "../src/legacy/errors";

// The two 2x1 RGB images differ only in the last bit of the last pixel.
const images = [
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAACklEQVR4nGOAAAAABwABTcTAjQAAAABJRU5ErkJggg==",
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAC0lEQVR4nGMAA0YAAAgAAp5Fm4oAAAAASUVORK5CYII=",
].map((s) => Buffer.from(s, "base64"));

async function until(ready: () => boolean, attempts = 400) {
  for (let n = 0; n < attempts; n++) {
    if (ready()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw Error("No background progress");
}

function barrier() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { release, wait };
}

function fixture() {
  const clock = new FakeClock();
  const pool = new BrowserPerceptionPool(
    () => {
      throw Error("unexpected attachment");
    },
    2,
    60000,
    clock,
  );
  const scope = {
    businessSystemId: "system",
    projectId: "project",
    unitId: "unit",
    runId: "run",
    unitRunId: "attempt",
    kind: "session" as const,
    resourceId: "grant",
    accountId: "account",
    tabId: "tab",
    origin: "https://example.org",
  };
  const state = {
    live: true,
    observe: true,
    loader: "one",
    tab: "first",
    grant: "a",
    version: 0,
    label: "First",
    scroll: 0,
    captures: 0,
    background: 0,
    snapshots: 0,
    leases: 0,
    inspected: [] as [number, string, boolean][],
    opens: 0,
    closed: 0,
    advances: 0,
    captureHook: () => {},
    captureBytes: (version: number) => images[version],
    inferHook: async () => {},
    sync: false,
    degraded: false,
    coldOpenMs: 0,
  };
  const snapshot = () => ({
    document: state.loader,
    layout: [0, state.scroll, 1, 1],
    page: {
      url: scope.origin + "/page",
      title: "Fixture",
      viewport: { width: 2, height: 1 },
      elements: [{ tag: "button", label: state.label, selector: "hidden", box: [0, 0, 1, 1] }],
    },
  });
  const host: BrowserPerceptionHost = {
    continuous: { intervalMs: 10, maxAgeMs: 150 },
    authorize: async (_, mode) => mode === "observe" && state.observe,
    open: () => {
      state.opens++;
      clock.advance(state.coldOpenMs / 1000);
      let sequence = 0;
      return {
        observe() {
          if (!state.sync) throw Error("must await advance");
          state.advances++;
          return ++sequence;
        },
        ...(!state.sync && {
          advance: async (_, __, active) => {
            expect(active?.()).toBe(true);
            state.advances++;
            await state.inferHook();
            return ++sequence;
          },
        }),
        inspect(frame, source, details) {
          state.inspected.push([frame, source, details]);
          return {
            frame,
            epoch: 1,
            width: 2,
            height: 1,
            quality: state.degraded ? "reduced" : "exact",
            keyframes: [],
            objects: [
              {
                ref: "b" + frame,
                source: "browser",
                role: "button",
                box: [0, 0, 1, 1],
                index: 0,
                agreement: "browser_only",
                publicLabel: "native",
              },
            ],
          };
        },
        read() {
          throw Error("background must never read pixels for publication");
        },
        close() {
          state.closed++;
        },
      };
    },
  };
  const listeners = new Set<() => void>();
  const source = (): VisualSource => {
    const { grant, tab } = state;
    return {
      check: async () => {
        if (!state.live || state.grant !== grant || state.tab !== tab) throw Error("access revoked");
      },
      snapshot: async () => {
        state.snapshots++;
        return snapshot();
      },
      currentDocument: async () => state.loader,
      capture: async (background, purpose) => {
        expect(purpose).toBe("perception");
        state.captures++;
        if (background) {
          state.background++;
          state.captureHook();
        }
        return state.captureBytes(state.version);
      },
      onAccessChange: (fn) => {
        listeners.add(fn);
        return () => {
          listeners.delete(fn);
        };
      },
      subscribe: async () => {},
    };
  };
  const read = async (query: unknown = {}, captured?: Uint8Array) => {
    let leaseValid = true;
    const check = async () => {
      if (!leaseValid) state.leases++;
      if (!leaseValid || !state.live) throw Error("invalid lease");
    };
    const initial = snapshot();
    try {
      return (await pool.observe(
        {
          host,
          scope,
          initial,
          captured,
          page: initial.page,
          grantVersion: state.grant,
          incarnation: async () => state.tab,
          check,
          source: async () => source(),
          read: async () => {
            await check();
            return snapshot();
          },
        },
        perceptionQuery(query),
        true,
      ))!;
    } finally {
      leaseValid = false;
    }
  };
  return { state, host, pool, scope, clock, listeners, read };
}

test("browser continuous sampling warms fused pages, compares every pixel and never retains request leases", async () => {
  const { state, read, pool, clock } = fixture();
  try {
    const first = await read();
    await until(() => state.background >= 2);
    expect(state.advances).toBe(1);
    state.version = 1;
    await until(() => state.inspected.length >= 2);
    expect(state.inspected).toEqual([
      [1, "fused", false],
      [2, "fused", false],
    ]);
    expect(state.leases).toBe(0);
    await expect(read({ viewId: first.viewId, frame: 2 })).rejects.toHaveProperty("code", "BROWSER_PERCEPTION_EXPIRED");
    const foreground = state.captures - state.background;
    const second = await read();
    expect(second).toMatchObject({ frame: 2, retained: false, timing: { precomputed: true } });
    expect(state.captures - state.background).toBe(foreground);
    expect(state.advances).toBe(2);
    clock.advance(0.2);
    expect((await read()).frame).toBe(2);
    expect(state.captures - state.background).toBe(foreground + 1);
    expect(state.advances).toBe(2);
    // A matcher-provided PNG is stronger evidence than a recent warm page.
    expect((await read({}, images[0])).frame).toBe(3);
    expect(state.advances).toBe(3);
  } finally {
    pool.close();
  }
});

test("browser repeated PNGs still check layout and reject corrupt replacements", async () => {
  const { state, read, pool } = fixture();
  try {
    const image = Buffer.from(images[0]);
    state.captureBytes = () => image;
    await read();
    await until(() => state.background >= 2);
    expect(state.advances).toBe(1);
    state.scroll++;
    await until(() => state.advances === 2);
    image[image.length - 1] ^= 1;
    await until(() => state.closed === 1);
    expect(state.advances).toBe(2);
  } finally {
    pool.close();
  }
});

test("browser precomputation never becomes the since baseline until published", async () => {
  const { state, pool, read } = fixture();
  try {
    state.sync = true;
    const { viewId, frame } = await read();
    state.label = "Changed";
    await until(() => state.inspected.length >= 2);
    const next = await read({ since: { viewId, frame } });
    expect(next).toMatchObject({
      frame: 2,
      viewId,
      objects: [{ label: "Changed", can_act: false }],
      delta: { previous: frame, changes: [{ type: "text_changed", index: 0 }] },
    });
    expect(JSON.stringify(next)).not.toContain("hidden");
    state.loader = "two";
    const rebound = await read({ since: { viewId, frame: 2 } });
    expect(rebound.viewId).not.toBe(viewId);
    expect(rebound).not.toHaveProperty("delta");
    expect(state.closed).toBe(1);
  } finally {
    pool.close();
  }
});

test("browser dispatch isolates tabs and discards a capture crossing an action or a layout change", async () => {
  const { state, pool, read, scope } = fixture();
  try {
    const first = await read();
    pool.action(scope.accountId, "elsewhere");
    expect((await read()).frame).toBe(first.frame);
    pool.action(scope.accountId, scope.tabId);
    expect((await read()).frame).toBe(2);
    state.captureHook = () => {
      if (state.background % 2) state.scroll++;
      else pool.action(scope.accountId, scope.tabId);
    };
    state.version = 1;
    await until(() => state.background >= 3);
    expect(state.advances).toBe(2);
    state.captureHook = () => {};
    await until(() => state.advances >= 3);
    expect((await read()).frame).toBe(3);
  } finally {
    pool.close();
  }
});

test("browser background stops on grant, visual source, tab or document change and never renews idle expiry", async () => {
  for (const reason of ["grant", "visual", "tab", "document", "idle", "access"] as const) {
    const { state, pool, read, clock, listeners } = fixture();
    try {
      await read();
      await until(() => state.background >= 1);
      if (reason === "grant") state.grant = "b";
      if (reason === "visual") state.live = false;
      if (reason === "tab") state.tab = "new";
      if (reason === "document") state.loader = "new";
      if (reason === "access") state.observe = false;
      if (reason === "idle") {
        clock.advance(59);
        state.version = 1;
        await until(() => state.advances >= 2);
        clock.advance(2);
      }
      await until(() => state.closed === 1);
      expect(listeners.size).toBe(0);
      expect(state.leases).toBe(0);
    } finally {
      pool.close();
    }
  }
});

test("cancelling browser inference detaches readers, forbids stale merges and closes after the worker settles", async () => {
  const { state, pool, read } = fixture();
  const hold = barrier();
  try {
    const first = await read();
    state.inferHook = () => hold.wait;
    state.version = 1;
    await until(() => state.advances >= 2);
    const waiting = read();
    await expect(read()).rejects.toHaveProperty("code", "BROWSER_PERCEPTION_BUSY");
    pool.invalidate("attempt", "session", "grant");
    await expect(waiting).rejects.toHaveProperty("code", "BROWSER_PERCEPTION_EXPIRED");
    expect(state.closed).toBe(0);
    state.inferHook = async () => {};
    const next = await read();
    expect(next.viewId).not.toBe(first.viewId);
    hold.release();
    await until(() => state.closed === 1);
    expect(state.inspected).toEqual([
      [1, "fused", false],
      [1, "fused", false],
    ]);
    expect((await read()).viewId).toBe(next.viewId);
  } finally {
    hold.release();
    pool.close();
  }
});

test("in-flight invalidation preserves a session denial and never publishes its frame", async () => {
  const { state, pool, read } = fixture();
  try {
    state.inferHook = async () => {
      pool.invalidate("attempt", "session", "grant");
      throw new FactoryError("BROWSER_SESSION_UNAVAILABLE", "会话授权已撤回");
    };
    await expect(read()).rejects.toHaveProperty("code", "BROWSER_SESSION_UNAVAILABLE");
    expect(state.inspected).toHaveLength(0);
    expect(state.closed).toBe(1);
  } finally {
    pool.close();
  }
});

test("browser dispatch cancels in-flight native advances and retires that workspace", async () => {
  const { state, pool, read, scope, host } = fixture();
  const hold = barrier();
  let allowed: (() => boolean) | undefined;
  const open = host.open;
  host.open = () => {
    const session = open();
    const advance = session.advance!;
    session.advance = (data, sequence, active) => {
      allowed = active;
      return advance(data, sequence, active);
    };
    return session;
  };
  try {
    const first = await read();
    state.inferHook = () => hold.wait;
    state.version = 1;
    await until(() => state.advances >= 2);
    expect(allowed?.()).toBe(true);
    pool.action(scope.accountId, scope.tabId);
    expect(() => allowed?.()).toThrow();
    expect(state.closed).toBe(0);
    hold.release();
    await until(() => state.closed === 1);
    expect((await read()).viewId).not.toBe(first.viewId);
  } finally {
    hold.release();
    pool.close();
  }
});

test("browser since rejects malformed cursors, retained or detail requests and guest policy controls", () => {
  const since = { viewId: "1".repeat(36), frame: 3 };
  for (const bad of [null, 1, [], { ...since, frame: 0 }, { ...since, viewId: "x" }, { ...since, extra: true }])
    expect(() => perceptionQuery({ since: bad })).toThrow();
  for (const query of [
    { since, ...since },
    { since, details: true },
    { since, region: [0, 0, 1, 1] },
    { continuous: true },
  ])
    expect(() => perceptionQuery(query)).toThrow();
});

test("browser cold open refreshes stale pixels without recycling the workspace or rebinding matcher evidence", async () => {
  for (const matched of [false, true]) {
    const { state, pool, read } = fixture();
    try {
      state.coldOpenMs = 1000;
      if (matched) {
        await expect(read({}, images[0])).rejects.toHaveProperty("code", "BROWSER_PERCEPTION_EXPIRED");
        expect(state.advances).toBe(0);
      }
      const current = await read();
      expect(current).toMatchObject({ frame: 1, timing: { ageMs: 0, waitMs: matched ? 0 : 1000 } });
      expect(state.opens).toBe(1);
      expect(state.captures - state.background).toBe(matched ? 1 : 2);
      expect(state.advances).toBe(1);
    } finally {
      pool.close();
    }
  }
});

test("browser stale inference is not issued and degraded pages cannot renew a ready snapshot", async () => {
  const { state, pool, read, clock } = fixture();
  try {
    state.inferHook = async () => {
      clock.advance(1);
    };
    await expect(read()).rejects.toHaveProperty("code", "BROWSER_PERCEPTION_EXPIRED");
    state.inferHook = async () => {};
    const { frame, viewId } = await read();
    expect(frame).toBe(2);
    expect(state.opens).toBe(1);
    await expect(read({ viewId, frame: 1 })).rejects.toHaveProperty("code", "BROWSER_PERCEPTION_EXPIRED");
    state.degraded = true;
    expect((await read()).frame).toBe(3);
    state.degraded = false;
    expect((await read()).frame).toBe(4);
  } finally {
    pool.close();
  }
});

test("browser policy withdrawal stops sampling and a synchronous host stays on demand", async () => {
  const { state, pool, read, host } = fixture();
  try {
    const first = await read();
    host.continuous = undefined;
    await until(() => state.closed === 1);
    state.sync = true;
    const next = await read();
    expect(next.viewId).not.toBe(first.viewId);
    expect(next).not.toHaveProperty("timing");
    expect((await read()).frame).toBe(2);
    expect(state.background).toBe(0);
  } finally {
    pool.close();
  }
});

const chrome = process.env.MAO_TEST_CHROME_EXECUTABLE;
if (chrome)
  test(
    "managed browser precomputes a local page under live authority without retaining its action lease",
    { timeout: 45000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), "mao-browser-continuous-"));
      const site = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: () =>
          new Response('<button id="change" onclick="this.textContent=2">1</button>', {
            headers: { "content-type": "text/html" },
          }),
      });
      const browser = new ManagedBrowser({ root, executable: chrome, allowLoopback: true });
      const pool = new BrowserPerceptionPool(() => {
        throw Error("unexpected attachment");
      });
      try {
        browser.setEnabled(true);
        await until(() => browser.status().state === "ready", 3000);
        const { id: account } = browser.createAccount({ id: "fixture", name: "Test" });
        const origin = site.url.origin;
        const { id: tab } = await browser.openTab(account, origin);
        const owner = { kind: "agent" as const, id: "operator", origins: [origin] };
        const first = await browser.claim(account, tab, owner);
        await browser.perform(account, tab, first.token, { type: "waitFor", selector: "#change" });
        let granted = true;
        const visual = await browser.visualSource(account, tab, origin, async () => granted);
        const initial = await visual.snapshot!();
        expect(initial.page.elements?.[0].label).toBe("1");
        const warmed: string[] = [];
        let closed = false;
        const host: BrowserPerceptionHost = {
          continuous: { intervalMs: 40, maxAgeMs: 5000 },
          authorize: async () => granted,
          open: () => {
            let width = 0,
              height = 0,
              frame = 0,
              label = "";
            return {
              observe(data) {
                ({ width, height } = data);
                label = data.elements[0].publicLabel ?? "";
                return ++frame;
              },
              inspect(frame) {
                warmed.push(label);
                return { frame, epoch: 1, width, height, quality: "exact", keyframes: [], objects: [] };
              },
              read() {
                throw Error("unexpected crop");
              },
              close() {
                closed = true;
              },
            };
          },
        };
        await pool.observe(
          {
            scope: {
              accountId: account,
              tabId: tab,
              origin,
              unitId: "u",
              unitRunId: "a",
              runId: "r",
              businessSystemId: "s",
              projectId: "p",
              kind: "session",
              resourceId: "g",
            },
            host,
            initial,
            page: initial.page,
            read: visual.snapshot!,
            check: () => visual.check(),
            incarnation: () => browser.incarnation(account, tab),
            source: async () => visual,
          },
          perceptionQuery({}),
          true,
        );
        expect(browser.release(account, tab, first.token)).toBe(true);
        const second = await browser.claim(account, tab, owner);
        await browser.perform(account, tab, second.token, { type: "click", selector: "#change" });
        await until(() => warmed.includes("2"), 2000);
        expect(browser.release(account, tab, second.token)).toBe(true);
        const human = await browser.claim(account, tab, { kind: "human", id: "viewer" });
        await expect(visual.snapshot!()).rejects.toHaveProperty("code", "BROWSER_VISUAL_ACCESS_ENDED");
        await until(() => closed, 2000);
        browser.release(account, tab, human.token);
        granted = false;
        await expect(visual.capture(true)).rejects.toHaveProperty("code", "BROWSER_VISUAL_ACCESS_ENDED");
      } finally {
        pool.close();
        await browser.close();
        site.stop();
        rmSync(root, { recursive: true, force: true, maxRetries: 3 });
      }
    },
  );
