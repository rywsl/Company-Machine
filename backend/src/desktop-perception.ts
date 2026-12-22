import { isDeepStrictEqual } from "node:util";
import {
  desktopStore,
  desktopTargets,
  matchDesktopExperience,
  saveDesktopExperience,
  type DesktopExperienceDb,
  type DesktopExperienceSession,
} from "./desktop-experience";
import { parseUiAnnotation, type DesktopExperienceCache, type UiAnnotation } from "./ui-experience";
import { FactoryError } from "./legacy/errors";
import { digestBytes, randomUuid, SystemClock, type Clock } from "./legacy/foundation";
import { PerceptionLoop, PublicationHistory, type ContinuousPolicy } from "./continuous-perception";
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
type Capture = Image & { sequence: number; capturedAt: number };
type Grant = Readonly<{ generation: string; pixels: boolean; experience?: "read" | "write" }>;
type PixelStatus = "unchanged" | "changed" | "unknown";
export type DesktopPerceptionSession = DesktopExperienceSession & {
  observe(image: Image): number;
  advance?(image: Image, sourceSequence?: number, active?: () => boolean): Promise<number>;
  inspect(frame: number, source: "vision", details: boolean): ReturnType<BrowserPerceptionSession["inspect"]>;
  // Compare complete exact frames in place. Missing tiles must yield "unknown".
  comparePixels?(previous: number, current: number): PixelStatus;
  read(frame: number, region: number[]): Uint8Array;
  close(): void;
};

// The owner binds the surface to a specific live source. Rotate generation on
// reconnect, regrant or reassignment. A guest never supplies an address or lease.
export type DesktopPerceptionHost = {
  continuous?: ContinuousPolicy;
  authorize(scope: DesktopPerceptionScope): Promise<Grant | undefined>;
  approveExperience?(
    scope: DesktopPerceptionScope,
    generation: string,
    annotation: Readonly<Omit<UiAnnotation, "status">>,
  ): Promise<boolean>;
  capture(scope: DesktopPerceptionScope, generation: string): Promise<Image & { sequence: number }>;
  onRevoke?(scope: DesktopPerceptionScope, generation: string, invalidate: () => void): () => void;
  open(): DesktopPerceptionSession;
};

type Stream = {
  policy: ContinuousPolicy;
  loop: PerceptionLoop;
  grant: Grant;
  sourceSequence: number;
  ready?: { pixels: string; capturedAt: number };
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
  targets: Map<string, string>;
  experienceCache: DesktopExperienceCache;
  history: PublicationHistory;
  stream?: Stream;
  advancing?: boolean;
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
  if (retiredFrame(error)) return new DesktopError("EXPIRED");
  return new DesktopError("UNAVAILABLE");
}

function comparePublished(entry: Entry, current: number) {
  const { session, publishedExact: previousFrame } = entry;
  if (previousFrame === undefined || previousFrame === current || !entry.issued.has(previousFrame)) return;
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

function inspectVision(entry: Entry, frame: number, details: boolean) {
  const view = entry.session.inspect(frame, "vision", details);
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
  return view;
}

function samePolicy(entry: Entry) {
  const desired = entry.host.continuous;
  return entry.stream
    ? desired?.intervalMs === entry.stream.policy.intervalMs && desired.maxAgeMs === entry.stream.policy.maxAgeMs
    : desired === undefined;
}

function fresh(stream: Stream, now: number) {
  return !!stream.ready && (now - stream.ready.capturedAt) * 1000 <= stream.policy.maxAgeMs;
}

function retiredFrame(error: unknown) {
  return error instanceof Error && ["MCU_EXPIRED", "MCU_MEDIA_SKIPPED", "MCU_EXACT_UNAVAILABLE"].includes(error.message);
}

function closeSession(entry: Entry) {
  try {
    entry.session.close();
  } catch {
    // All handles have been detached. Do not retry a native destructor.
  }
}

// One pool per attempt. Only foreground reads of the current surface renew it.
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
    entry.targets.clear();
    if (entry.stream) {
      entry.stream.loop.stop();
      entry.stream.ready = undefined;
    }
    entry.experienceCache.previous = undefined;
    try {
      entry.unsubscribe?.();
    } catch {
      // Already detached. One failing source must not keep sibling sessions alive.
    }
    // Revocation detaches immediately. Never free an in-flight native session.
    if (!entry.advancing) closeSession(entry);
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
      targets: new Map(),
      experienceCache: {},
      history: new PublicationHistory(),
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
  private async authorize(
    host: DesktopPerceptionHost,
    scope: DesktopPerceptionScope,
    active: () => boolean | Promise<boolean>,
    valid: () => boolean,
  ) {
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
      (grant.experience !== undefined && grant.experience !== "read" && grant.experience !== "write") ||
      !(await active())
    )
      throw new DesktopError("DENIED");
    if (!valid()) throw new DesktopError("EXPIRED");
    return { generation: grant.generation, pixels: grant.pixels, experience: grant.experience };
  }

  private async capture(
    host: DesktopPerceptionHost,
    scope: DesktopPerceptionScope,
    generation: string,
    guard: () => Promise<void>,
  ) {
    const capturedAt = this.clock.monotonic();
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
    return { rgb, width, height, sequence, capturedAt };
  }

  private async advance(key: string, entry: Entry, capture: Capture) {
    const { width, height, rgb, sequence, capturedAt } = capture;
    const { session, stream } = entry;
    const missing = sequence - entry.sequence - 1;
    if (
      this.entries.get(key) !== entry ||
      this.clock.monotonic() >= entry.until ||
      !samePolicy(entry) ||
      missing < 0 ||
      width !== entry.width ||
      height !== entry.height ||
      (stream && entry.sequence > 0 && missing > 0 && !session.advance) ||
      (stream && (this.clock.monotonic() - capturedAt) * 1000 > stream.policy.maxAgeMs)
    )
      throw new DesktopError("EXPIRED");
    const pixels = stream ? digestBytes(rgb) : undefined;
    if (stream?.ready && missing === 0 && stream.ready.pixels === pixels) {
      entry.sequence = sequence;
      stream.ready.capturedAt = capturedAt;
      return true;
    }
    // Collapse only verified adjacent duplicates. Missing source observations
    // still produce a gap, even if the image after the gap looks identical.
    if (stream) {
      stream.ready = undefined;
      stream.sourceSequence += 1 + missing;
    }
    entry.targets.clear();
    entry.advancing = true;
    try {
      const image = { width, height, rgb };
      const frame = stream && session.advance
        ? await session.advance(image, stream.sourceSequence, () =>
            !this.closed && this.entries.get(key) === entry && samePolicy(entry) && this.clock.monotonic() < entry.until,
          )
        : session.observe(image);
      if (this.entries.get(key) !== entry) throw new DesktopError("EXPIRED");
      if (!Number.isSafeInteger(frame) || frame <= entry.latest) throw new DesktopError("UNAVAILABLE");
      entry.latest = frame;
      entry.sequence = sequence;
      if (stream && pixels) stream.ready = { pixels, capturedAt };
      return false;
    } finally {
      entry.advancing = false;
      if (this.entries.get(key) !== entry) closeSession(entry);
    }
  }

  private stream(
    key: string,
    entry: Entry,
    scope: DesktopPerceptionScope,
    active: () => boolean | Promise<boolean>,
    grant: Grant,
  ) {
    const policy = entry.host.continuous;
    if (!policy) return;
    const valid = () =>
      !this.closed && this.entries.get(key) === entry && this.clock.monotonic() < entry.until && samePolicy(entry);
    const guard = async () => {
      if (!valid()) throw new DesktopError("EXPIRED");
      const current = await this.authorize(entry.host, scope, active, valid);
      if (!isDeepStrictEqual(current, grant)) throw new DesktopError("DENIED");
    };
    const warm = async () => {
      if (this.busy.has(key)) return;
      await guard();
      if (!valid() || this.busy.has(key)) return;
      const capture = await this.capture(entry.host, scope, grant.generation, guard);
      const duplicate = await this.advance(key, entry, capture);
      if (duplicate) return;
      await guard();
      if (!valid()) return;
      const view = inspectVision(entry, entry.latest, false);
      presentPerception(entry.id, entry.latest, { source: "vision", details: false }, view);
      await guard();
      if (view.quality !== "exact") entry.stream!.ready = undefined;
    };
    entry.stream = {
      policy: { ...policy },
      grant,
      sourceSequence: 0,
      loop: new PerceptionLoop(policy, warm, () => this.drop(key, entry)),
    };
  }

  async annotate(
    host: DesktopPerceptionHost,
    caller: Omit<DesktopPerceptionScope, "surfaceId">,
    args: Record<string, unknown>,
    active: () => boolean | Promise<boolean>,
    db: DesktopExperienceDb,
  ) {
    const { surfaceId } = parse({ surfaceId: args.surfaceId });
    const note = parseUiAnnotation(args.annotation, "desktop");
    const revoke = "revoke" in note;
    const { viewId, frame, target } = args;
    if (
      !Object.keys(args).every(
        (k) => k === "surfaceId" || k === "annotation" || (!revoke && ["viewId", "frame", "target"].includes(k)),
      ) ||
      (!revoke &&
        (typeof target !== "string" ||
          !/^[rg][0-9_]{1,60}$/.test(target) ||
          typeof frame !== "number" ||
          !Number.isSafeInteger(frame) ||
          frame <= 0 ||
          typeof viewId !== "string"))
    )
      throw new DesktopError("INVALID");
    const scope = Object.freeze({ ...caller, surfaceId });
    const key = JSON.stringify(scope);
    if (this.closed) throw new DesktopError("EXPIRED");
    if (this.busy.has(key) || this.busy.size >= this.limit) throw new DesktopError("BUSY");
    this.busy.add(key);
    const entry = this.entries.get(key);
    const valid = () => {
      if (this.closed) return false;
      if (revoke) return true;
      const now = this.clock.monotonic();
      return !!entry && this.entries.get(key) === entry && now < entry.until && (!entry.stream || fresh(entry.stream, now));
    };
    try {
      if (entry?.stream) await entry.stream.loop.settle();
      const check = async () => {
        const grant = await this.authorize(host, scope, active, valid).catch((error) => {
          if (entry?.stream && error instanceof DesktopError && error.code === "DESKTOP_PERCEPTION_DENIED")
            this.drop(key, entry);
          throw error;
        });
        if (entry?.stream && (!samePolicy(entry) || !isDeepStrictEqual(grant, entry.stream.grant))) {
          this.drop(key, entry);
          if (!revoke) throw new DesktopError("EXPIRED");
        }
        if (grant.experience !== "write") throw new DesktopError("DENIED");
        return grant.generation;
      };
      const generation = await check();
      const guard = async () => {
        if ((await check()) !== generation) throw new DesktopError("EXPIRED");
      };
      const store = desktopStore(db, scope, guard, () => this.clock.now().toISOString());
      if (revoke) return await saveDesktopExperience(store, note);
      if (
        !entry ||
        entry.host !== host ||
        entry.generation !== generation ||
        entry.id !== viewId ||
        entry.latest !== frame ||
        typeof target !== "string" ||
        !entry.targets.has(target)
      )
        throw new DesktopError("EXPIRED");
      const negative = () => entry.session.supportsNegative === true && !!entry.session.matchExperience;
      if (note.kind === "hallucination" && (!negative() || !host.approveExperience || !entry.session.experienceEvidence))
        throw new DesktopError("DENIED");
      const details = target.startsWith("g");
      const inspect = () => {
        if (!valid()) return;
        const raw = inspectVision(entry, frame, details);
        if (raw.quality !== "exact") return;
        const view = presentPerception(entry.id, frame, { source: "vision", details }, raw);
        if (desktopTargets(view).get(target) === entry.targets.get(target) && valid()) return view;
      };
      const view = inspect();
      if (!view) throw new DesktopError("EXPIRED");
      const request = { scope, generation, frame };
      if (negative()) {
        // A second attempt may have taught this very target since it was published.
        await matchDesktopExperience(store, entry.session, request, view, "teach", entry.experienceCache);
        if (!desktopTargets(view).has(target)) throw new DesktopError("EXPIRED");
      }
      return await saveDesktopExperience(store, note, {
        host,
        session: entry.session,
        request,
        target,
        valid: () => (note.kind !== "hallucination" || negative()) && !!inspect(),
      });
    } catch (error) {
      if (
        error instanceof FactoryError &&
        ["UI_EXPERIENCE_INVALID", "UI_EXPERIENCE_NO_EVIDENCE", "UI_EXPERIENCE_CONFLICT"].includes(error.code)
      )
        throw new FactoryError(error.code, "请重新核对当前控件和标注版本");
      throw translate(error);
    } finally {
      this.busy.delete(key);
    }
  }
  async observe(
    host: DesktopPerceptionHost,
    caller: Omit<DesktopPerceptionScope, "surfaceId">,
    args: Record<string, unknown>,
    active: () => boolean | Promise<boolean>,
    db?: DesktopExperienceDb,
  ) {
    const started = this.clock.monotonic();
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
    const authorize = () => this.authorize(host, scope, active, valid);
    let keep = false;
    try {
      if (entry && (entry.host !== host || !valid() || !samePolicy(entry))) {
        this.drop(key, entry);
        entry = undefined;
      }
      if (entry?.stream) {
        await entry.stream.loop.settle();
        if (!valid()) throw new DesktopError("EXPIRED");
      }
      const grant = await authorize();
      if (!valid()) throw new DesktopError("EXPIRED");
      const { generation, pixels, experience } = grant;
      if (entry && !experience) entry.experienceCache.previous = undefined;
      if (entry && (entry.generation !== generation || (entry.stream && !isDeepStrictEqual(entry.stream.grant, grant)))) {
        this.drop(key, entry);
        entry = undefined;
      }
      const guard = async () => {
        const current = await authorize();
        if (current.generation !== generation) throw new DesktopError("EXPIRED");
        if (entry && !samePolicy(entry)) throw new DesktopError("EXPIRED");
        if (host.continuous && !isDeepStrictEqual(current, grant)) throw new DesktopError("DENIED");
        if (q.region && !current.pixels) throw new DesktopError("DENIED");
        if (experience && !current.experience) throw new DesktopError("DENIED");
      };
      if (q.region && !pixels) {
        keep = true;
        throw new DesktopError("DENIED");
      }
      let frame = q.frame;
      let precomputed = false;
      let refreshed = false;
      if (frame !== undefined) {
        if (!entry || entry.id !== q.viewId || !entry.issued.has(frame)) {
          keep = true;
          throw new DesktopError("EXPIRED");
        }
      } else if (entry?.stream && fresh(entry.stream, this.clock.monotonic())) {
        frame = entry.latest;
        precomputed = true;
      } else {
        let capture = await this.capture(host, scope, generation, guard);
        if (!valid()) throw new DesktopError("EXPIRED");
        const { width, height, sequence } = capture;
        if (entry && sequence <= entry.sequence) {
          keep = !entry.stream;
          throw new DesktopError("EXPIRED");
        }
        if (entry && (width !== entry.width || height !== entry.height)) {
          this.drop(key, entry);
          entry = undefined;
        }
        if (!entry) {
          entry = this.create(key, scope, host, generation, width, height);
          this.stream(key, entry, scope, active, grant);
          if (entry.stream) {
            await guard();
            if (!valid()) throw new DesktopError("EXPIRED");
            if ((this.clock.monotonic() - capture.capturedAt) * 1000 > entry.stream.policy.maxAgeMs) {
              // Loading native weights may outlive the initial snapshot.
              capture = await this.capture(host, scope, generation, guard);
              if (capture.sequence <= sequence) throw new DesktopError("EXPIRED");
              refreshed = true;
            }
          }
        }
        precomputed = await this.advance(key, entry, capture);
        frame = entry.latest;
      }
      let result: ReturnType<typeof presentPerception>;
      for (;;) {
        await guard();
        if (!valid()) throw new DesktopError("EXPIRED");
        try {
          const view = inspectVision(entry, frame, q.details);
          if (!valid()) throw new DesktopError("EXPIRED");
          result = presentPerception(entry.id, frame, q, view);
          if (q.frame || !entry.stream) break;
          if (precomputed && result.quality !== "exact") entry.stream.ready = undefined;
          if (fresh(entry.stream, this.clock.monotonic())) break;
        } catch (error) {
          if (!precomputed || !retiredFrame(error) || !entry.stream) throw error;
          entry.stream.ready = undefined;
        }
        // A native frame can expire independently. Refresh once, never swap
        // a historical reference for another frame or retry without a grant.
        if (refreshed) throw new DesktopError("EXPIRED");
        refreshed = true;
        await guard();
        if (!valid()) throw new DesktopError("EXPIRED");
        const capture = await this.capture(host, scope, generation, guard);
        precomputed = await this.advance(key, entry, capture);
        frame = entry.latest;
      }
      const latest = !q.region && frame === entry.latest && result.quality === "exact";
      const original = latest && db && experience ? structuredClone(result) : undefined;
      const notes =
        original && db && entry.session.matchExperience
          ? await matchDesktopExperience(
              desktopStore(db, scope, guard, () => this.clock.now().toISOString()),
              entry.session,
              { scope, generation, frame },
              result,
              "read",
              entry.experienceCache,
            )
          : undefined;
      const perception = q.region
        ? await publishPerception(result, q.region, entry.session, guard, valid, this.attach)
        : result;
      // Detail inference can outlive the grant. Keep comparison synchronous
      // after this check. Crop publication checks its own grant.
      if (!q.region) await guard();
      if (!valid()) throw new DesktopError("EXPIRED");
      if (original) {
        const current = inspectVision(entry, frame, q.details);
        if (
          !isDeepStrictEqual(presentPerception(entry.id, frame, q, current), original) ||
          !valid() ||
          current.quality !== "exact"
        )
          throw new DesktopError("EXPIRED");
        if (entry.session.experienceEvidence) {
          for (const ref of entry.targets.keys()) if (q.details || !ref.startsWith("g")) entry.targets.delete(ref);
          if (experience === "write") {
            for (const [ref, geometry] of desktopTargets(result)) entry.targets.set(ref, geometry);
          }
        }
      }
      const freshExact = !perception.retained && perception.quality === "exact";
      const pixelChange = freshExact ? comparePublished(entry, frame) : undefined;
      if (!valid()) throw new DesktopError("EXPIRED");
      const now = this.clock.monotonic();
      const ready = !perception.retained && entry.stream?.ready;
      const timing = ready
        ? { ageMs: (now - ready.capturedAt) * 1000, waitMs: (now - started) * 1000, precomputed }
        : undefined;
      if (timing && timing.ageMs > entry.stream!.policy.maxAgeMs) throw new DesktopError("EXPIRED");
      const published = entry.history.publish(
        { ...perception, ...notes, ...(pixelChange && { pixelChange }) },
        experience ? undefined : q.since,
        timing,
      );
      if (!perception.retained) {
        entry.publishedExact = freshExact ? frame : undefined;
        if (entry.stream && !freshExact) entry.stream.ready = undefined;
        entry.issued.add(frame);
        if (entry.issued.size > 128) entry.issued.delete(entry.issued.values().next().value!);
        this.renew(key, entry);
        entry.stream?.loop.start();
      }
      return { perception: published };
    } catch (error) {
      const failure = translate(error);
      if (!keep && (!retiredFrame(error) || (entry?.stream && !q.frame)) && failure.code !== "DESKTOP_PERCEPTION_INVALID")
        this.drop(key, entry);
      throw failure;
    } finally {
      this.busy.delete(key);
    }
  }
}
