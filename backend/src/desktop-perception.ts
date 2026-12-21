import { FactoryError } from "./legacy/errors";
import { randomUuid, SystemClock, type Clock } from "./legacy/foundation";
import {
  perceptionQuery,
  presentPerception,
  publishPerception,
  type BrowserPerceptionSession,
  type PerceptionAttachment,
} from "./browser-perception";

export type DesktopPerceptionScope = Readonly<{
  businessSystemId: string;
  projectId: string;
  unitId: string;
  runId: string;
  unitRunId: string;
  surfaceId: string;
}>;
type Image = { width: number; height: number; rgb: Uint8Array };
type Grant = Readonly<{ generation: string; pixels: boolean }>;
type PixelStatus = "unchanged" | "changed" | "unknown";
export type DesktopPerceptionSession = {
  observe(image: Image): number;
  inspect(frame: number, source: "vision", details: boolean): ReturnType<BrowserPerceptionSession["inspect"]>;
  // Compare complete exact frames in place. Missing tiles must yield "unknown".
  comparePixels?(previous: number, current: number): PixelStatus;
  read(frame: number, region: number[]): Uint8Array;
  close(): void;
};

// The owner binds the surface to a specific live source. Rotate generation on
// reconnect, regrant or reassignment. A guest never supplies an address or lease.
export type DesktopPerceptionHost = {
  authorize(scope: DesktopPerceptionScope): Promise<Grant | undefined>;
  capture(scope: DesktopPerceptionScope, generation: string): Promise<Image & { sequence: number }>;
  onRevoke?(scope: DesktopPerceptionScope, generation: string, invalidate: () => void): () => void;
  open(): DesktopPerceptionSession;
};

type Entry = {
  host: DesktopPerceptionHost;
  id: string;
  generation: string;
  session: DesktopPerceptionSession;
  width: number;
  height: number;
  latest: number;
  publishedExact?: number;
  sequence: number;
  issued: Set<number>;
  until: number;
  timer?: ReturnType<typeof setTimeout>;
  unsubscribe?: () => void;
};
const errors = {
  INVALID: "请核对桌面来源、画面编号和读取范围",
  EXPIRED: "该画面已经失效，请重新观察授权桌面",
  DENIED: "当前工位没有此桌面或像素的读取授权",
  BUSY: "上一次桌面观察尚未结束",
  UNAVAILABLE: "暂时无法取得桌面观察结果",
};
class DesktopError extends FactoryError {
  constructor(kind: keyof typeof errors) {
    super("DESKTOP_PERCEPTION_" + kind, errors[kind]);
  }
}

function parse(args: Record<string, unknown>) {
  const { surfaceId } = args;
  if (
    typeof surfaceId !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/.test(surfaceId) ||
    !Object.keys(args).every((k) => k === "surfaceId" || k === "perception")
  )
    throw new DesktopError("INVALID");
  const query = perceptionQuery(args.perception, "vision");
  if (query.source !== "vision") throw new DesktopError("INVALID");
  return { surfaceId, query };
}

function translate(error: unknown) {
  if (error instanceof DesktopError) return error;
  if (error instanceof FactoryError) {
    if (error.code === "BROWSER_PERCEPTION_INVALID") return new DesktopError("INVALID");
    if (error.code === "BROWSER_PERCEPTION_EXPIRED") return new DesktopError("EXPIRED");
  }
  if (error instanceof Error && ["MCU_EXPIRED", "MCU_MEDIA_SKIPPED", "MCU_EXACT_UNAVAILABLE"].includes(error.message))
    return new DesktopError("EXPIRED");
  return new DesktopError("UNAVAILABLE");
}

function comparePublished(entry: Entry, current: number) {
  const { session, publishedExact: previousFrame } = entry;
  if (previousFrame === undefined || !entry.issued.has(previousFrame)) return;
  let status: PixelStatus = "unknown";
  try {
    if (!session.comparePixels) return;
    const value = session.comparePixels(previousFrame, current);
    if (value === "unchanged" || value === "changed") status = value;
  } catch {
    // Eviction or comparison failure must not invalidate the current observation.
  }
  return { previousFrame, status };
}

// One pool is owned by one attempt. Replays never renew a source, inspect a
// different surface or advance the model. Only fresh captures extend its life.
export class DesktopPerceptionPool {
  private readonly entries = new Map<string, Entry>();
  private readonly busy = new Set<string>();
  private closed = false;
  constructor(
    private readonly attach: PerceptionAttachment,
    private readonly clock: Clock = new SystemClock(),
    private readonly limit = 4,
    private readonly idleMs = 60000,
  ) {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 16 || !Number.isSafeInteger(idleMs) || idleMs <= 0)
      throw new DesktopError("INVALID");
  }
  private drop(key: string, entry: Entry | undefined) {
    if (!entry || this.entries.get(key) !== entry) return;
    this.entries.delete(key);
    clearTimeout(entry.timer);
    entry.issued.clear();
    try {
      entry.unsubscribe?.();
    } catch {
      // Already detached. One failing source must not keep sibling sessions alive.
    }
    try {
      entry.session.close();
    } catch {
      // All handles have been detached. Do not retry a native destructor.
    }
  }
  close() {
    this.closed = true;
    for (const [key, entry] of this.entries) this.drop(key, entry);
  }
  private renew(key: string, entry: Entry) {
    this.entries.delete(key);
    this.entries.set(key, entry);
    clearTimeout(entry.timer);
    entry.until = this.clock.monotonic() + this.idleMs / 1000;
    entry.timer = setTimeout(() => this.drop(key, entry), this.idleMs);
    (entry.timer as unknown as { unref?: () => void }).unref?.();
  }
  private create(
    key: string,
    scope: DesktopPerceptionScope,
    host: DesktopPerceptionHost,
    generation: string,
    width: number,
    height: number,
  ) {
    if (this.entries.size >= this.limit) {
      const victim = [...this.entries].find(([name]) => !this.busy.has(name));
      if (!victim) throw new DesktopError("BUSY");
      this.drop(...victim);
    }
    const entry: Entry = {
      id: randomUuid(),
      generation,
      host,
      width,
      height,
      sequence: 0,
      latest: 0,
      issued: new Set(),
      session: host.open(),
      until: 0,
    };
    this.renew(key, entry);
    try {
      const unsubscribe = host.onRevoke?.(scope, generation, () => this.drop(key, entry));
      if (this.entries.get(key) !== entry) {
        unsubscribe?.();
        throw new DesktopError("DENIED");
      }
      entry.unsubscribe = unsubscribe;
      return entry;
    } catch (error) {
      this.drop(key, entry);
      throw error;
    }
  }
  async observe(
    host: DesktopPerceptionHost,
    caller: Omit<DesktopPerceptionScope, "surfaceId">,
    args: Record<string, unknown>,
    active: () => boolean | Promise<boolean>,
  ) {
    let parsed: ReturnType<typeof parse>;
    try {
      parsed = parse(args);
    } catch (error) {
      throw translate(error);
    }
    const { surfaceId, query: q } = parsed;
    const scope = Object.freeze({ ...caller, surfaceId });
    const key = JSON.stringify(scope);
    if (this.closed) throw new DesktopError("EXPIRED");
    if (this.busy.has(key) || this.busy.size >= this.limit) throw new DesktopError("BUSY");
    this.busy.add(key);
    let entry = this.entries.get(key);
    const valid = () =>
      !this.closed && (!entry || (this.entries.get(key) === entry && this.clock.monotonic() < entry.until));
    const authorize = async () => {
      if (!(await active())) throw new DesktopError("DENIED");
      let grant: Grant | undefined;
      try {
        grant = await host.authorize(scope);
      } catch {
        throw new DesktopError("DENIED");
      }
      if (
        !grant ||
        typeof grant.generation !== "string" ||
        !grant.generation.trim() ||
        grant.generation.length > 256 ||
        typeof grant.pixels !== "boolean" ||
        !(await active())
      )
        throw new DesktopError("DENIED");
      if (!valid()) throw new DesktopError("EXPIRED");
      return { generation: grant.generation, pixels: grant.pixels };
    };
    let keep = false;
    try {
      if (entry && (entry.host !== host || !valid())) {
        this.drop(key, entry);
        entry = undefined;
      }
      const { generation, pixels } = await authorize();
      if (entry && entry.generation !== generation) {
        this.drop(key, entry);
        entry = undefined;
      }
      const guard = async () => {
        const current = await authorize();
        if (current.generation !== generation) throw new DesktopError("EXPIRED");
        if (q.region && !current.pixels) throw new DesktopError("DENIED");
      };
      if (q.region && !pixels) {
        keep = true;
        throw new DesktopError("DENIED");
      }
      let frame = q.frame;
      if (frame !== undefined) {
        if (!entry || entry.id !== q.viewId || !entry.issued.has(frame)) {
          keep = true;
          throw new DesktopError("EXPIRED");
        }
      } else {
        const { rgb, width, height, sequence } = await host.capture(scope, generation);
        await guard();
        if (
          ![width, height, sequence].every((n) => Number.isSafeInteger(n) && n > 0) ||
          width > 8192 ||
          height > 8192 ||
          width * height > 16777216 ||
          !(rgb instanceof Uint8Array) ||
          rgb.length !== width * height * 3
        )
          throw new DesktopError("UNAVAILABLE");
        if (entry && sequence <= entry.sequence) {
          keep = true;
          throw new DesktopError("EXPIRED");
        }
        if (entry && (width !== entry.width || height !== entry.height)) {
          this.drop(key, entry);
          entry = undefined;
        }
        entry ??= this.create(key, scope, host, generation, width, height);
        frame = entry.session.observe({ width, height, rgb });
        if (!Number.isSafeInteger(frame) || frame <= entry.latest) throw new DesktopError("UNAVAILABLE");
        entry.latest = frame;
        entry.sequence = sequence;
        entry.issued.add(frame);
        if (entry.issued.size > 128) entry.issued.delete(entry.issued.values().next().value!);
        this.renew(key, entry);
      }
      await guard();
      const view = entry.session.inspect(frame, "vision", q.details);
      if (
        view.width !== entry.width ||
        view.height !== entry.height ||
        view.objects.some(
          (row) =>
            row.source !== "vision" ||
            row.visual !== undefined ||
            row.peer !== undefined ||
            row.index !== undefined ||
            row.agreement !== "vision_only",
        )
      )
        throw new DesktopError("UNAVAILABLE");
      const result = presentPerception(entry.id, frame, q, view);
      const perception = q.region
        ? await publishPerception(result, q.region, entry.session, guard, valid, this.attach)
        : result;
      // Detail inference can outlive the grant. Keep comparison synchronous
      // after this check. Crop publication checks its own grant.
      if (!q.region) await guard();
      if (!valid()) throw new DesktopError("EXPIRED");
      const freshExact = !perception.retained && perception.quality === "exact";
      const pixelChange = freshExact ? comparePublished(entry, frame) : undefined;
      if (!valid()) throw new DesktopError("EXPIRED");
      if (!perception.retained) entry.publishedExact = freshExact ? frame : undefined;
      return { perception: { ...perception, ...(pixelChange && { pixelChange }) } };
    } catch (error) {
      const failure = translate(error);
      const retired =
        error instanceof Error && ["MCU_EXPIRED", "MCU_MEDIA_SKIPPED", "MCU_EXACT_UNAVAILABLE"].includes(error.message);
      if (!keep && !retired && failure.code !== "DESKTOP_PERCEPTION_INVALID") this.drop(key, entry);
      throw failure;
    } finally {
      this.busy.delete(key);
    }
  }
}
