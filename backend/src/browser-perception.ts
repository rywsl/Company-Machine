import { crc32, deflateSync } from "node:zlib";
import { digestBytes, randomUuid, SystemClock, type Clock } from "./legacy/foundation";
import { PerceptionLoop, PublicationHistory, type ContinuousPolicy } from "./continuous-perception";
import { FactoryError } from "./legacy/errors";
import type { BrowserActionResult } from "./managed-browser";
import type { VisualSource, BrowserScreenshot } from "./browser-vision";
import { decodeChromeViewport } from "./ui-experience-png";

export type BrowserPerceptionScope = Readonly<{
  businessSystemId: string;
  projectId: string;
  unitId: string;
  runId: string;
  unitRunId: string;
  kind: "session" | "machine";
  resourceId: string;
  accountId: string;
  tabId: string;
  origin: string;
}>;
type Source = "browser" | "vision" | "fused";
type ObjectBox = { ref: string; box: number[] | null; role?: string; score?: number };
type Row = ObjectBox & {
  source: Source;
  index?: number;
  publicLabel?: string;
  agreement: string;
  peer?: string;
  parent?: string;
  layer?: string;
  visual?: ObjectBox;
};
type FrameInput = {
  rgb: Uint8Array;
  width: number;
  height: number;
  elements: readonly { role: string; box: number[] | null; publicLabel?: string }[];
};
export type BrowserPerceptionSession = {
  observe(frame: FrameInput): number;
  advance?(frame: FrameInput, sourceSequence?: number, active?: () => boolean): Promise<number>;
  inspect(
    frame: number,
    source: Source,
    details: boolean,
  ): {
    frame: number;
    width: number;
    height: number;
    epoch: number;
    quality: string;
    keyframes: readonly string[];
    objects: readonly Row[];
    details?: readonly { ref: string; box: number[]; score: number }[];
  };
  read(frame: number, region: number[]): Uint8Array;
  close(): void;
};
export type BrowserPerceptionHost = {
  continuous?: ContinuousPolicy;
  authorize(scope: BrowserPerceptionScope, mode: "observe" | "pixels"): Promise<boolean>;
  open(): BrowserPerceptionSession;
};

// The installed host is trusted code. No path, model, token or browser object
// is supplied by a guest. Only the public geometry and the pixel buffer cross.
type Observation = { page: BrowserActionResult; document: string; layout?: readonly number[] };
type Context = {
  host: BrowserPerceptionHost;
  scope: BrowserPerceptionScope;
  initial: Observation;
  grantVersion?: string;
  captured?: Uint8Array;
  capturedAge?: number;
  page: BrowserActionResult;
  read: () => Promise<Observation>;
  check: () => Promise<void>;
  incarnation: () => Promise<string>;
  source: () => Promise<VisualSource>;
};
type Session = {
  scope: BrowserPerceptionScope;
  id: string;
  generation: string;
  host: BrowserPerceptionHost;
  workspace: BrowserPerceptionSession;
  releases: () => void;
  timer?: ReturnType<typeof setTimeout>;
  expires: number;
  latest: number;
  issued: Map<number, number>;
  history: PublicationHistory;
  loop?: PerceptionLoop;
  policy?: ContinuousPolicy;
  advancing?: Promise<number>;
  revision: number;
  ready?: { shape: string; pixels: string; png?: string; capturedAt: number };
};
type Query = {
  source: Source;
  viewId?: string;
  frame?: number;
  details: boolean;
  region?: number[];
  since?: { viewId: string; frame: number };
};
export type PerceptionAttachment = (image: Uint8Array, width: number, height: number) => BrowserScreenshot;
// Avoid retaining the capture or the per-request lease through listener closures.
function listen(visual: VisualSource, host: BrowserPerceptionHost, scope: BrowserPerceptionScope, drop: () => void) {
  return visual.onAccessChange(() => {
    void visual
      .check()
      .then(() => host.authorize(scope, "observe"))
      .then((ok) => {
        if (ok !== true) drop();
      }, drop);
  });
}
const denied = () => new FactoryError("BROWSER_PERCEPTION_DENIED", "当前任务没有这项画面读取授权");
const expired = () => new FactoryError("BROWSER_PERCEPTION_EXPIRED", "该画面已失效，请重新观察当前页面");
const invalid = () => new FactoryError("BROWSER_PERCEPTION_INVALID", "请核对观察来源、画面编号和读取范围");
const unavailable = () => new FactoryError("BROWSER_PERCEPTION_UNAVAILABLE", "当前无法读取视觉结构");
function check(value: unknown): asserts value {
  if (!value) throw unavailable();
}
export function validBox(box: unknown, w: number, h: number): box is number[] {
  return (
    Array.isArray(box) &&
    box.length === 4 &&
    box.every(Number.isSafeInteger) &&
    box[0] >= 0 &&
    box[1] >= 0 &&
    box[0] < box[2] &&
    box[1] < box[3] &&
    box[2] <= w &&
    box[3] <= h
  );
}
export function perceptionQuery(value: unknown, defaultSource: Source = "fused"): Query {
  if (value === undefined) return { source: defaultSource, details: false };
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    !Object.keys(value).every((k) => ["source", "frame", "viewId", "details", "region", "since"].includes(k))
  )
    throw invalid();
  const { source = defaultSource, frame, viewId, details = false, region, since } = value as Record<string, unknown>;
  let previous: Query["since"];
  if (since !== undefined) {
    if (
      !since ||
      typeof since !== "object" ||
      Array.isArray(since) ||
      Object.keys(since).length !== 2 ||
      !Object.hasOwn(since, "viewId") ||
      !Object.hasOwn(since, "frame") ||
      frame !== undefined ||
      region !== undefined ||
      details
    )
      throw invalid();
    const ref = since as Record<string, unknown>;
    if (
      typeof ref.viewId !== "string" ||
      !/^[-a-f0-9]{36}$/.test(ref.viewId) ||
      typeof ref.frame !== "number" ||
      !Number.isSafeInteger(ref.frame) ||
      ref.frame < 1
    )
      throw invalid();
    previous = { viewId: ref.viewId, frame: ref.frame };
  }
  if (
    (source !== "browser" && source !== "vision" && source !== "fused") ||
    typeof details !== "boolean" ||
    (frame === undefined) !== (viewId === undefined) ||
    (frame !== undefined &&
      (typeof frame !== "number" ||
        !Number.isSafeInteger(frame) ||
        frame <= 0 ||
        typeof viewId !== "string" ||
        !/^[-a-f0-9]{36}$/.test(viewId))) ||
    (region !== undefined && (frame === undefined || !validBox(region, 8192, 8192))) ||
    (source === "browser" && details)
  )
    throw invalid();
  return {
    source,
    frame: frame as number | undefined,
    viewId: viewId as string | undefined,
    details,
    ...(previous && { since: previous }),
    ...(region !== undefined && { region: [...(region as number[])] }),
  };
}

function rgbFrame(png: Uint8Array, page: BrowserActionResult) {
  const { width, height, bytes, channels } = decodeChromeViewport(png);
  const vp = page.viewport;
  check(vp && [vp.width, vp.height].every((n) => Number.isSafeInteger(n) && n > 0 && n <= 8192));
  const sx = width / vp.width,
    sy = height / vp.height;
  check(Math.abs(sx - sy) <= 0.005);
  let rgb = bytes;
  if (channels === 4) {
    rgb = new Uint8Array(width * height * 3);
    for (let i = 0, j = 0; i < bytes.length; i += 4) {
      check(bytes[i + 3] === 255);
      rgb[j++] = bytes[i];
      rgb[j++] = bytes[i + 1];
      rgb[j++] = bytes[i + 2];
    }
  }
  const elements = (page.elements ?? []).map((el) => {
    const b = el.box;
    if (b !== undefined) check(validBox(b, vp.width, vp.height));
    const role = el.role ?? (el.tag === "a" ? "link" : el.tag);
    const box = b ? [Math.floor(b[0] * sx), Math.floor(b[1] * sy), Math.ceil(b[2] * sx), Math.ceil(b[3] * sy)] : null;
    if (box) {
      box[2] = Math.min(width, box[2]);
      box[3] = Math.min(height, box[3]);
      check(validBox(box, width, height));
    }
    return { box, role: /^[a-z_]{1,40}$/.test(role) ? role : "unknown", publicLabel: el.label.slice(0, 240) };
  });
  check(elements.length <= 120);
  return { rgb, width, height, elements };
}
function encode(rgb: Uint8Array, width: number, height: number) {
  check(rgb instanceof Uint8Array && rgb.length === width * height * 3);
  const word = (v: number) => {
    const n = Buffer.alloc(4);
    n.writeUInt32BE(v >>> 0);
    return n;
  };
  function chunk(name: string, data: Uint8Array) {
    const bytes = Buffer.concat([Buffer.from(name), data]);
    return Buffer.concat([word(data.length), bytes, word(crc32(bytes))]);
  }
  const stride = width * 3,
    rows = new Uint8Array(height * (stride + 1));
  for (let y = 0; y < height; y++) rows.set(rgb.subarray(y * stride, (y + 1) * stride), 1 + y * (stride + 1));
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", Buffer.concat([word(width), word(height), Buffer.from([8, 2, 0, 0, 0])])),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", new Uint8Array()),
  ]);
}

export { encode as encodePerceptionPng };

const shape = ({ page, document, layout }: Observation) =>
  JSON.stringify([document, page.url, page.viewport, layout, page.elements, page.captcha?.found]);
const layoutDigest = (observation: Observation) => digestBytes(new TextEncoder().encode(shape(observation)));
function calibrated({ layout }: Observation) {
  check(layout?.length === 4 && layout.every(Number.isFinite) && layout[2] > 0 && layout[3] === 1);
}
function pixelDigest(input: FrameInput) {
  return input.width + "x" + input.height + ":" + digestBytes(input.rgb);
}
// Keep only a digest of a validated image. Large, noisy screenshots are poor
// candidates for a second hash. Always fall back to exact RGB comparison.
function pngDigest(bytes: Uint8Array) {
  return bytes.byteLength <= 1024 * 1024 ? digestBytes(bytes) : undefined;
}
const validRef = (v: string) => typeof v === "string" && /^[brg][0-9_]{1,60}$/.test(v);
export function presentPerception(
  viewId: string,
  frame: number,
  q: Query,
  view: ReturnType<BrowserPerceptionSession["inspect"]>,
  elementCount = 0,
  current?: BrowserActionResult,
) {
  const { width, height, quality, epoch } = view;
  check(
    view.frame === frame &&
      [width, height, epoch].every((n) => Number.isSafeInteger(n) && n > 0) &&
      width <= 8192 &&
      height <= 8192 &&
      width * height <= 16777216 &&
      ["exact", "reduced", "coarse", "media_skipped"].includes(quality) &&
      view.objects.length <= 512 &&
      view.keyframes.length <= 8,
  );
  if ((q.region || q.details) && quality !== "exact") throw Error("MCU_EXACT_UNAVAILABLE");
  const item = (v: ObjectBox) => {
    check(
      validRef(v.ref) &&
        (v.box === null || validBox(v.box, width, height)) &&
        (v.score === undefined || (Number.isFinite(v.score) && v.score >= 0 && v.score <= 1)),
    );
    return {
      ref: v.ref,
      box: v.box && [...v.box],
      role: typeof v.role === "string" && /^[a-z_]{1,60}$/.test(v.role) ? v.role : "unknown",
      ...(v.score !== undefined && { score: v.score }),
      can_act: false as const,
    };
  };
  const objects = view.objects.map((row) => {
    check(
      ["browser", "vision", "fused"].includes(row.source) &&
        (q.source === "fused" || q.source === row.source) &&
        ["browser_only", "vision_only", "conflict", "ambiguous", "spatial"].includes(row.agreement),
    );
    const { index } = row;
    check(
      row.source === "vision"
        ? index === undefined
        : index !== undefined && Number.isSafeInteger(index) && index >= 0 && index < elementCount,
    );
    const element = index === undefined ? undefined : current?.elements?.[index];
    return {
      ...item(row),
      source: row.source,
      agreement: row.agreement,
      ...(index !== undefined && { index }),
      ...(element && {
        label: element.label,
        ...(element.annotations?.length && { annotations: element.annotations }),
      }),
      // MAO gives every current structural row a string, including unnamed
      // controls. The adapter omits empty text on replay.
      ...(!element &&
        index !== undefined &&
        quality === "exact" && { label: typeof row.publicLabel === "string" ? row.publicLabel.slice(0, 240) : "" }),
      ...(row.peer && validRef(row.peer) && { peer: row.peer }),
      ...(row.parent && validRef(row.parent) && { parent: row.parent }),
      ...(row.layer && ["unknown", "ui", "overlay", "content"].includes(row.layer) && { layer: row.layer }),
      ...(row.visual && { visual: item(row.visual) }),
    };
  });
  check(!q.details || (Array.isArray(view.details) && view.details.length <= 12));
  return {
    viewId,
    frame,
    source: q.source,
    width,
    height,
    epoch,
    quality,
    retained: q.frame !== undefined,
    keyframes: view.keyframes.filter((k) =>
      ["before", "reaction", "verified", "correction", "scene", "sample", "open"].includes(k),
    ),
    objects,
    ...(q.details && { details: view.details!.map(item) }),
  };
}

// Both sources publish only the region they actually verified, and neither
// can exchange an expired pixel tile for a later observation.
export async function publishPerception(
  result: ReturnType<typeof presentPerception>,
  region: number[] | undefined,
  workspace: {
    inspect(frame: number, source: "vision", details: false): { quality: string };
    read(frame: number, region: number[]): Uint8Array;
  },
  guard: () => Promise<void>,
  valid: () => boolean,
  attach: PerceptionAttachment,
) {
  if (!valid()) throw expired();
  if (!region) return result;
  if (!validBox(region, result.width, result.height)) throw invalid();
  const { frame } = result;
  const [l, t, r, b] = region;
  const first = workspace.read(frame, region);
  check(first instanceof Uint8Array && first.length === (r - l) * (b - t) * 3);
  // A native reader may reuse its own scratch buffer on the next call.
  const rgb = Buffer.from(first);
  const image = encode(rgb, r - l, b - t);
  await guard();
  if (!valid()) throw expired();
  if (workspace.inspect(frame, "vision", false).quality !== "exact") throw Error("MCU_EXACT_UNAVAILABLE");
  // A video tile may already have expired while its frame is still exact.
  const retained = workspace.read(frame, region);
  if (retained.length !== rgb.length || !rgb.equals(retained) || !valid()) throw expired();
  return { ...result, region, attachment: attach(image, r - l, b - t) };
}

// One pool per attempt mailbox. No credential or browser action is retained.
// Reading old evidence never refreshes either the native TTL or this idle timer.
export class BrowserPerceptionPool {
  private readonly sessions = new Map<string, Session>();
  private readonly pending = new Map<
    string,
    { scope: BrowserPerceptionScope; cancelled: boolean; continuous: boolean }
  >();
  private closed = false;
  constructor(
    private readonly attach: PerceptionAttachment,
    private readonly maxSessions = 4,
    private readonly idleMs = 60000,
    private readonly clock: Clock = new SystemClock(),
  ) {
    check(
      Number.isSafeInteger(maxSessions) &&
        maxSessions > 0 &&
        maxSessions <= 16 &&
        Number.isSafeInteger(idleMs) &&
        idleMs > 0,
    );
  }
  private drop(key: string, s: Session | undefined) {
    if (!s || this.sessions.get(key) !== s) return;
    this.sessions.delete(key);
    clearTimeout(s.timer);
    s.loop?.stop();
    s.ready = undefined;
    // Teardown is best effort. A failed native destructor must not strand
    // sibling workspaces or prevent attempt mailbox cleanup.
    s.issued.clear();
    try {
      s.releases();
    } catch {
      // This identity was detached above. Continue releasing its native state.
    }
    const close = () => {
      try {
        s.workspace.close();
      } catch {
        // No frame can be reached. Retrying a native destructor risks double free.
      }
    };
    if (s.advancing) void s.advancing.then(close, close);
    else close();
  }
  invalidate(unitRunId: string, kind: BrowserPerceptionScope["kind"], resourceId?: string) {
    const matches = (scope: BrowserPerceptionScope) =>
      scope.unitRunId === unitRunId && scope.kind === kind && (!resourceId || scope.resourceId === resourceId);
    for (const task of this.pending.values()) if (matches(task.scope)) task.cancelled = true;
    for (const [key, s] of this.sessions) if (matches(s.scope)) this.drop(key, s);
  }
  // The operation can target either a session or a Machine bound to this
  // tab. A sample crossing dispatch cannot stand in for the reaction.
  action(accountId: string, tabId: string, challenge = false) {
    for (const task of this.pending.values()) {
      if (task.continuous && task.scope.accountId === accountId && task.scope.tabId === tabId) task.cancelled = true;
    }
    for (const [key, s] of this.sessions) {
      if (!s.loop || s.scope.accountId !== accountId || s.scope.tabId !== tabId) continue;
      s.revision++;
      s.ready = undefined;
      if (challenge || s.advancing) this.drop(key, s);
    }
  }
  private watch(key: string, session: Session, visual: VisualSource, scope: BrowserPerceptionScope) {
    return listen(visual, session.host, scope, () => this.drop(key, session));
  }
  private start(key: string, s: Session, visual: VisualSource, document: string) {
    if (s.loop || !s.host.continuous || !visual.snapshot) return;
    // Capture only the durable, read-only projection. The foreground Context
    // owns a short-lived lease, annotated page, and possibly a PNG.
    s.policy = { ...s.host.continuous };
    s.loop = new PerceptionLoop(
      s.policy,
      () => this.warm(key, s, visual, document),
      () => this.drop(key, s),
    );
    s.loop.start();
  }
  private async warm(key: string, s: Session, visual: VisualSource, document: string) {
    if (this.pending.has(key)) return;
    const revision = s.revision;
    const active = () => {
      if (
        this.closed ||
        this.sessions.get(key) !== s ||
        this.clock.monotonic() >= s.expires ||
        !s.policy ||
        s.policy.intervalMs !== s.host.continuous?.intervalMs ||
        s.policy.maxAgeMs !== s.host.continuous.maxAgeMs
      )
        throw expired();
      return s.revision === revision;
    };
    const guard = async () => {
      if (!active()) return false;
      await visual.check(true);
      if ((await s.host.authorize(s.scope, "observe")) !== true) throw denied();
      if (visual.currentDocument && (await visual.currentDocument()) !== document) throw expired();
      return active();
    };
    const snapshot = async () => {
      const shot = await visual.snapshot!();
      if (shot.document !== document || shot.page.captcha?.found || new URL(shot.page.url).origin !== s.scope.origin)
        throw expired();
      calibrated(shot);
      return shot;
    };
    if (!(await guard()) || this.pending.has(key)) return;
    const before = await snapshot();
    const layout = layoutDigest(before);
    if (!(await guard()) || this.pending.has(key)) return;
    const capturedAt = this.clock.monotonic();
    const bytes = await visual.capture(true, "perception");
    if (!(await guard())) return;
    const after = await snapshot();
    if (!(await guard())) return;
    if (layoutDigest(after) !== layout) {
      s.ready = undefined;
      return;
    }
    // A new capture and both layout/authority checks still happen every tick.
    const png = pngDigest(bytes);
    if (png && s.ready?.shape === layout && s.ready.png === png) {
      s.ready.capturedAt = capturedAt;
      return;
    }
    const data = rgbFrame(bytes, before.page);
    const pixels = pixelDigest(data);
    if (s.ready?.shape === layout && s.ready.pixels === pixels) {
      s.ready.png = png;
      s.ready.capturedAt = capturedAt;
      return;
    }
    s.ready = undefined;
    if (this.pending.has(key)) return;
    const frame = await this.advance(s, data, active);
    if (!(await guard())) return;
    const view = s.workspace.inspect(frame, "fused", false);
    presentPerception(s.id, frame, { source: "fused", details: false }, view, data.elements.length);
    if (!visual.currentDocument) await snapshot();
    if (!(await guard())) return;
    // Only foreground publications may grant a frame for later pixel reads.
    if (view.quality === "exact") s.ready = { shape: layout, pixels, png, capturedAt };
  }
  private async advance(s: Session, data: FrameInput, active?: () => boolean) {
    let frame: number;
    if (active && s.workspace.advance) {
      s.advancing = s.workspace.advance(data, undefined, active);
      try {
        frame = await s.advancing;
      } finally {
        s.advancing = undefined;
      }
    } else frame = s.workspace.observe(data);
    check(Number.isSafeInteger(frame) && frame > s.latest);
    s.latest = frame;
    return frame;
  }
  close() {
    this.closed = true;
    for (const [key, s] of this.sessions) this.drop(key, s);
  }
  private renew(key: string, s: Session) {
    clearTimeout(s.timer);
    s.expires = this.clock.monotonic() + this.idleMs / 1000;
    s.timer = setTimeout(() => this.drop(key, s), this.idleMs);
    (s.timer as unknown as { unref?: () => void }).unref?.();
  }
  async observe(ctx: Context, q: Query, explicit: boolean) {
    const { host, scope, initial, page } = ctx;
    const started = this.clock.monotonic();
    const key = JSON.stringify(scope);
    if (this.closed) throw expired();
    if (this.pending.has(key)) throw new FactoryError("BROWSER_PERCEPTION_BUSY", "上一次观察尚未结束");
    const task = { scope, cancelled: false, continuous: !!host.continuous };
    this.pending.set(key, task);
    let s = this.sessions.get(key);
    let rejectedQuery = false;
    let processing = false;
    const valid = () =>
      !task.cancelled && !this.closed && (!s || (this.sessions.get(key) === s && this.clock.monotonic() < s.expires));
    const grant = async (mode: "observe" | "pixels") => {
      try {
        return (await host.authorize(scope, mode)) === true;
      } catch {
        return false;
      }
    };
    try {
      if (s && (s.host !== host || !valid())) {
        this.drop(key, s);
        s = undefined;
      }
      if (s?.loop) {
        await s.loop.settle();
        if (!valid()) throw expired();
      }
      await ctx.check();
      if (!(await grant("observe"))) {
        this.drop(key, s);
        if (explicit) throw denied();
        await ctx.check();
        return;
      }
      if (q.region && !(await grant("pixels"))) {
        rejectedQuery = true;
        throw denied();
      }
      const incarnation = await ctx.incarnation();
      const policy = host.continuous && { ...host.continuous };
      const generation = JSON.stringify([incarnation, initial.document, ctx.grantVersion, policy]);
      if (s && s.generation !== generation) {
        this.drop(key, s);
        s = undefined;
      }
      if (!incarnation || !initial.document || page.captcha?.found || new URL(page.url).origin !== scope.origin) {
        this.drop(key, s);
        if (explicit) throw expired();
        await ctx.check();
        return;
      }
      if (q.frame !== undefined && (!s || s.id !== q.viewId || !s.issued.has(q.frame))) {
        rejectedQuery = true;
        throw expired();
      }
      const visual = await ctx.source();
      const guard = async (publishing = false) => {
        await visual.check();
        if (!(await grant("observe")) || (q.region && !(await grant("pixels")))) throw denied();
        if ((await ctx.incarnation()) !== incarnation) throw expired();
        await ctx.check();
        if (policy?.intervalMs !== host.continuous?.intervalMs || policy?.maxAgeMs !== host.continuous?.maxAgeMs)
          throw expired();
        if (publishing) {
          // Same-origin reload during inference or encoding keeps the same target.
          const current = visual.currentDocument ? await visual.currentDocument() : (await ctx.read()).document;
          if (current !== initial.document) throw expired();
        }
        if (!valid()) throw expired();
      };
      await guard();
      // A fresh acquisition is bracketed by two authorized layout snapshots.
      // A reread only verifies the current document, never takes a screenshot.
      const current = q.frame === undefined;
      const continuous = current && visual.snapshot && policy;
      const layout = continuous ? layoutDigest(initial) : undefined;
      let capturedAt = started;
      let precomputed = false;
      const verify = async () => {
        const after = await ctx.read();
        if (
          after.document !== initial.document ||
          after.page.captcha?.found ||
          new URL(after.page.url).origin !== scope.origin ||
          (current && shape(after) !== shape(initial))
        )
          throw expired();
        await guard();
      };
      let bytes: Uint8Array | undefined;
      if (continuous && s?.ready && s.ready.shape === layout) {
        // Pixels can still match after the native frame itself has aged out.
        // Reacquire instead of promoting degraded or evicted evidence.
        processing = true;
        try {
          if (s.workspace.inspect(s.latest, "fused", false).quality !== "exact") s.ready = undefined;
        } catch (error) {
          if (!(error instanceof Error) || error.message !== "MCU_EXPIRED") throw error;
          s.ready = undefined;
        }
        processing = false;
      }
      if (continuous && s?.ready && !ctx.captured && s.ready.shape === layout) {
        await verify();
        if (s.ready && (this.clock.monotonic() - s.ready.capturedAt) * 1000 <= continuous.maxAgeMs) {
          capturedAt = s.ready.capturedAt;
          precomputed = true;
        }
      }
      if (!precomputed) {
        capturedAt = ctx.captured ? started - (ctx.capturedAge ?? 0) : this.clock.monotonic();
        if (current) bytes = ctx.captured ?? (await visual.capture(undefined, "perception"));
        await verify();
      }
      processing = true;
      if (!s) {
        if (!bytes) throw expired();
        if (this.sessions.size >= this.maxSessions) {
          const victim = [...this.sessions].find(([id]) => !this.pending.has(id));
          if (!victim) throw unavailable();
          this.drop(...victim);
        }
        const session: Session = {
          id: randomUuid(),
          scope,
          generation,
          host,
          workspace: host.open(),
          expires: 0,
          latest: 0,
          issued: new Map(),
          history: new PublicationHistory(),
          revision: 0,
          releases: () => {},
        };
        s = session;
        this.sessions.set(key, s);
        this.renew(key, s);
        session.releases = this.watch(key, session, visual, scope);
        if (continuous && (this.clock.monotonic() - capturedAt) * 1000 > continuous.maxAgeMs) {
          // Opening a cold model may take longer than the freshness budget.
          // Keep the authorized workspace and sample again under current grants.
          processing = false;
          await guard(true);
          if (ctx.captured) {
            // The icon matcher bound its annotations to that particular PNG.
            rejectedQuery = true;
            throw expired();
          }
          capturedAt = this.clock.monotonic();
          bytes = await visual.capture(undefined, "perception");
          await verify();
          processing = true;
        }
      }
      let frame = current ? s.latest : q.frame;
      let pixels: string | undefined;
      let png: string | undefined;
      let elementCount = initial.page.elements?.length ?? 0;
      if (bytes) {
        calibrated(initial);
        const data = rgbFrame(bytes, initial.page);
        if (continuous && !ctx.captured && q.source === "fused") png = pngDigest(bytes);
        elementCount = data.elements.length;
        pixels = continuous ? pixelDigest(data) : undefined;
        if (s.ready && pixels && s.ready.shape === layout && s.ready.pixels === pixels) precomputed = true;
        else {
          s.ready = undefined;
          frame = await this.advance(s, data, continuous ? valid : undefined);
        }
      }
      if (frame === undefined || !valid()) throw expired();
      // Check once more after inference, then re-read the requested version
      // following the final reclamation sweep.
      processing = false;
      await guard(true);
      processing = true;
      const view = s.workspace.inspect(frame, q.source, q.details);
      const result = presentPerception(
        s.id,
        frame,
        q,
        view,
        current ? elementCount : s.issued.get(frame),
        current ? page : undefined,
      );
      if (continuous) {
        processing = false;
        await guard(true);
        processing = true;
      }
      const published = await publishPerception(result, q.region, s.workspace, () => guard(true), valid, this.attach);
      if (!valid()) throw expired();
      const now = this.clock.monotonic();
      const ageMs = (now - capturedAt) * 1000;
      if (continuous && (!Number.isFinite(ageMs) || ageMs < 0 || ageMs > continuous.maxAgeMs)) {
        s.ready = undefined;
        rejectedQuery = true;
        throw expired();
      }
      if (current) {
        if (layout && pixels && !ctx.captured && view.quality === "exact" && q.source === "fused")
          s.ready = { shape: layout, pixels, png, capturedAt };
        s.issued.set(frame, elementCount);
        if (s.issued.size > 128) s.issued.delete(s.issued.keys().next().value!);
        this.sessions.delete(key);
        this.sessions.set(key, s);
        this.renew(key, s);
        this.start(key, s, visual, initial.document);
      }
      return s.history.publish(
        published,
        q.since,
        continuous
          ? {
              ageMs,
              waitMs: (now - started) * 1000,
              precomputed,
            }
          : undefined,
      );
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      if (error instanceof FactoryError && error.code === "BROWSER_PERCEPTION_INVALID") throw error;
      if (["MCU_EXPIRED", "MCU_EXACT_UNAVAILABLE", "MCU_MEDIA_SKIPPED"].includes(code)) {
        if (task.continuous && q.frame === undefined) this.drop(key, s);
        throw expired();
      }
      if (task.cancelled) {
        this.drop(key, s);
        // Revoking a session can also invalidate this task. Keep the
        // authoritative host failure instead of masking it as an old frame.
        if (error instanceof FactoryError) throw error;
        throw expired();
      }
      if (!rejectedQuery) this.drop(key, s);
      if (
        !explicit &&
        processing &&
        (!(error instanceof FactoryError) || error.code === "BROWSER_PERCEPTION_UNAVAILABLE")
      ) {
        await ctx.check();
        if (this.closed) throw expired();
        return;
      }
      if (error instanceof FactoryError) throw error;
      throw unavailable();
    } finally {
      this.pending.delete(key);
    }
  }
}
