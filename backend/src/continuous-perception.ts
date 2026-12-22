import { isDeepStrictEqual } from "node:util";

// Supplied by a trusted host. A guest cannot open a feed or change its cadence.
export type ContinuousPolicy = Readonly<{ intervalMs: number; maxAgeMs: number }>;
export type PublicationTiming = Readonly<{ ageMs: number; waitMs: number; precomputed: boolean }>;

export class PerceptionLoop {
  private timer?: ReturnType<typeof setTimeout>;
  private running?: Promise<void>;
  private stopped = false;
  private release?: () => void;
  private readonly interval: number;

  constructor(
    policy: ContinuousPolicy,
    private readonly tick: () => Promise<void>,
    private readonly fail: () => void,
  ) {
    if (![policy.intervalMs, policy.maxAgeMs].every((n) => Number.isSafeInteger(n) && n > 0 && n <= 60_000))
      throw new RangeError("Invalid continuous perception policy");
    this.interval = policy.intervalMs;
  }

  start() {
    if (this.stopped || this.timer !== undefined || this.running) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (this.stopped) return;
      const work = Promise.resolve().then(() => {
        if (!this.stopped) return this.tick();
      });
      this.running = new Promise<void>((resolve) => {
        this.release = resolve;
      });
      // Never queue captures behind slow inference. Cancellation detaches
      // waiters immediately. The owner closes the session after native work.
      void work.then(
        () => {
          this.finish();
          this.start();
        },
        () => {
          if (this.stopped) return;
          this.stop();
          try {
            this.fail();
          } catch {
            /* A failed source is already stopped. */
          }
        },
      );
    }, this.interval);
    (this.timer as unknown as { unref?: () => void }).unref?.();
  }

  private finish() {
    this.release?.();
    this.release = undefined;
    this.running = undefined;
  }

  settle(): Promise<void> {
    return this.running ?? Promise.resolve();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.finish();
  }
}

type Cursor = Readonly<{ viewId: string; frame: number }>;
type Row = {
  ref: string;
  box: number[] | null;
  role?: string;
  label?: string;
  parent?: string;
  peer?: string;
  visual?: unknown;
};
type Page = Cursor & {
  width: number;
  height: number;
  source: string;
  quality: string;
  retained: boolean;
  objects: Row[];
  details?: unknown;
  epoch: number;
};

function comparable(page: Page, index: number, positions: Map<string, number>) {
  const { ref: _, parent, peer, ...body } = page.objects[index];
  // Frame aliases rotate on every observation. Only compress identical
  // presentation slots. A slot is never an assertion of object identity.
  return {
    ...body,
    parent: parent ? (positions.get(parent) ?? parent) : undefined,
    peer,
  };
}

function changes(previous: Page, current: Page) {
  const positions = (p: Page) => new Map(p.objects.map((row, i) => [row.ref, i]));
  const before = positions(previous),
    after = positions(current);
  if (before.size !== previous.objects.length || after.size !== current.objects.length) return;
  const events: { index: number; type: "added" | "changed" | "text_changed" }[] = [];
  const retained: Array<[number, string]> = [];
  const objects = current.objects.filter((row, index) => {
    if (index >= previous.objects.length) {
      events.push({ index, type: "added" });
      return true;
    }
    const a = comparable(previous, index, before);
    const b = comparable(current, index, after);
    if (isDeepStrictEqual(a, b)) {
      if (row.ref !== previous.objects[index].ref) retained.push([index, row.ref]);
      return false;
    }
    const text =
      typeof a.label === "string" &&
      typeof b.label === "string" &&
      a.label !== b.label &&
      isDeepStrictEqual({ ...a, label: b.label }, b);
    events.push({ index, type: text ? "text_changed" : "changed" });
    return true;
  });
  const invalidated = previous.objects.flatMap((row, i) => (!after.has(row.ref) ? [i] : []));
  return {
    objects,
    delta: {
      previous: previous.frame,
      count: current.objects.length,
      changes: events,
      unchangedObjects: current.objects.length - objects.length,
      retained,
      invalidated,
    },
  };
}

/** One client-visible baseline per authorized session. Never store pixels,
 * retained crops, credentials, experience notes or unprojected native pages.
 * Omitted rows are copied by slot and rebound to the supplied current aliases.
 */
export class PublicationHistory {
  private previous?: Page;
  private ambiguousFrame?: number;

  publish<T extends Page>(page: T, since?: Cursor, timing?: PublicationTiming) {
    const result = timing ? { ...page, timing } : page;
    if (page.retained || page.details !== undefined) return result;
    const prior = this.previous;
    if (this.ambiguousFrame === page.frame) return result;
    this.ambiguousFrame = undefined;
    if (
      page.quality !== "exact" ||
      "annotation_count" in page ||
      "annotated_count" in page ||
      "matched_details" in page ||
      "suppressed_count" in page ||
      page.objects.some((row) => "annotations" in row || "details" in row)
    ) {
      this.previous = undefined;
      this.ambiguousFrame = page.frame;
      return result;
    }
    const { viewId, frame, source, width, height, quality, retained, objects, epoch } = page;
    // Same-frame edits and source switches make every cursor for that
    // frame ambiguous. Resume compression only after a new full baseline.
    if (
      prior?.frame === frame &&
      (prior.viewId !== viewId ||
        prior.epoch !== epoch ||
        prior.source !== source ||
        prior.width !== width ||
        prior.height !== height ||
        !isDeepStrictEqual(prior.objects, objects))
    ) {
      this.previous = undefined;
      this.ambiguousFrame = frame;
      return result;
    }
    this.previous = structuredClone({ viewId, frame, source, width, height, quality, retained, objects, epoch });
    if (
      !since ||
      !prior ||
      prior.viewId !== viewId ||
      since.viewId !== viewId ||
      prior.frame !== since.frame ||
      prior.frame > frame ||
      prior.source !== source ||
      prior.width !== width ||
      prior.height !== height ||
      prior.epoch !== epoch
    )
      return result;
    const update = changes(prior, page);
    return update ? { ...result, ...update } : result;
  }
}
