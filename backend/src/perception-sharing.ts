import { createHash } from "node:crypto";
import { FactoryError } from "./legacy/errors";
import type { SharingPolicy } from "./perception-lease";

/** All fields are bound by the trusted driver, never by an agent request. */
export type CaptureIdentity = Readonly<{
  source: object;
  sourceId: string;
  generation: string;
  isolationDomain: string;
  scope: string;
  permissions: string;
  sharingPolicy: SharingPolicy;
  leaseId: string;
}>;
type Capture = Readonly<{
  signal: AbortSignal;
  sourceGeneration: string;
  shareable?: boolean;
  action?: unknown;
  targetId?: string;
  refreshStructure?: boolean;
  consistency?: string;
  freshness?: unknown;
}>;
type RawFrame = Readonly<{
  sourceSequence: number | null;
  sourceGeneration: string;
  independent: boolean;
  uncertaintyMs?: number;
  input: {
    width: number; height: number; rgb: Uint8Array;
    elements?: readonly { role: string; box: readonly number[] | null; publicLabel?: string }[];
  };
}>;
type Flight = {
  controller: AbortController;
  result: Promise<ReturnType<typeof snapshot>>;
  waiters: number;
  leases: Set<string>;
};

function denied() {
  return new FactoryError("PERCEPTION_CAPTURE_DENIED", "采集源、授权或租约已失效");
}

// Explicit allowlist. In particular, never copy an encoder result, topology,
// previous frame, evidence, action confirmation or agent-specific driver state.
function copyFrame(raw: RawFrame) {
  const { width, height, rgb, elements } = raw.input;
  const input = {
    width, height, rgb: new Uint8Array(rgb),
    ...(elements && { elements: elements.map(({ role, box, publicLabel }) => ({
      role, box: box && [...box], ...(publicLabel !== undefined && { publicLabel }),
    })) }),
  };
  return {
    input, independent: raw.independent, sourceSequence: raw.sourceSequence, sourceGeneration: raw.sourceGeneration,
    ...(raw.uncertaintyMs !== undefined && { uncertaintyMs: raw.uncertaintyMs }),
  };
}

function snapshot(raw: RawFrame, generation: string) {
  // Keep the MCU source-loss signal distinct so its observation store drops
  // the old generation instead of treating it as a transient driver error.
  if (raw.sourceGeneration !== generation) throw new FactoryError("PERCEPTION_CAPTURE_SOURCE_CHANGED", "MCU_SOURCE_CHANGED");
  if (raw.independent !== true) throw new FactoryError("PERCEPTION_CAPTURE_STALE", "MCU_STALE_CAPTURE");
  const { width, height, rgb } = raw.input;
  if (!(rgb instanceof Uint8Array) || !Number.isSafeInteger(width) || !Number.isSafeInteger(height) ||
      width <= 0 || height <= 0 || rgb.length !== width * height * 3) throw denied();
  const frame = copyFrame(raw);
  const { rgb: pixels, ...layout } = frame.input;
  const pixelDigest = createHash("sha256").update(JSON.stringify(layout)).update(pixels).digest("hex");
  return { ...frame, pixelDigest };
}

/** Coalesce concurrent, explicitly shareable background reads only. The
 * digest is a change hint, never sufficient to reuse a workspace encoding. */
export class PerceptionSharing {
  private readonly sources = new WeakMap<object, Map<string, Flight>>();
  private readonly subscribers = new Map<string, Set<AbortController>>();
  private captures = 0;
  private checks = 0;
  private joined = 0;
  private inFlight = 0;

  stats() {
    return { captures: this.captures, checks: this.checks, joined: this.joined, inFlight: this.inFlight };
  }

  revoke(leaseId: string) {
    for (const subscriber of this.subscribers.get(leaseId) ?? []) subscriber.abort();
    this.subscribers.delete(leaseId);
  }

  wrap<R extends Capture>(
    identity: CaptureIdentity,
    authorize: (request: R) => boolean | Promise<boolean>,
    read: (request: R) => Promise<RawFrame>,
  ) {
    const { source, sourceId, generation, isolationDomain, scope, permissions, sharingPolicy, leaseId } = identity;
    if (!source || typeof source !== "object" || !["private", "capture"].includes(sharingPolicy) ||
        ![sourceId, generation, isolationDomain, scope, permissions, leaseId].every(s => typeof s === "string" && s.trim()))
      throw denied();
    const key = JSON.stringify([sourceId, generation, isolationDomain, scope, permissions]);
    const pool = this.sources.get(source) ?? new Map<string, Flight>();
    this.sources.set(source, pool);
    return async (request: R) => {
      if (request.signal.aborted || request.sourceGeneration !== generation) throw denied();
      const waiter = new AbortController();
      const subscribers = this.subscribers.get(leaseId) ?? new Set<AbortController>();
      subscribers.add(waiter);
      this.subscribers.set(leaseId, subscribers);
      const abort = () => waiter.abort();
      request.signal.addEventListener("abort", abort, { once: true });
      const cancelled = new Promise<never>((_, reject) =>
        waiter.signal.addEventListener("abort", () => reject(denied()), { once: true }));
      const check = async () => {
        if (waiter.signal.aborted || await Promise.race([cancelled, authorize(request)]) !== true || waiter.signal.aborted)
          throw denied();
      };
      let flight: Flight | undefined;
      let producer = false;
      try {
        await check();
        if (waiter.signal.aborted) throw denied();
        const share = sharingPolicy === "capture" && request.shareable === true &&
          request.action === undefined && request.targetId === undefined && !request.refreshStructure &&
          request.freshness === undefined && (request.consistency === undefined || request.consistency === "latest");
        const current = share && pool.get(key);
        if (current && !current.controller.signal.aborted && !current.leases.has(leaseId)) {
          flight = current;
          this.joined++;
        } else {
          producer = true;
          const controller = new AbortController();
          const result = Promise.resolve().then(async () => {
            if (controller.signal.aborted) throw denied();
            this.captures++;
            const raw = await read({ ...request, signal: controller.signal });
            if (controller.signal.aborted) throw denied();
            const frame = snapshot(raw, generation);
            this.checks++;
            return frame;
          }).finally(() => {
            this.inFlight--;
            if (pool.get(key) === flight) pool.delete(key);
          });
          this.inFlight++;
          flight = { controller, result, waiters: 0, leases: new Set() };
          if (share && !current) pool.set(key, flight);
        }
        flight.leases.add(leaseId);
        flight.waiters++;
        const frame = await Promise.race([cancelled, flight.result]);
        await check();
        if (waiter.signal.aborted) throw denied();
        return { ...copyFrame(frame), pixelDigest: frame.pixelDigest };
      } finally {
        request.signal.removeEventListener("abort", abort);
        subscribers.delete(waiter);
        if (!subscribers.size && this.subscribers.get(leaseId) === subscribers) this.subscribers.delete(leaseId);
        if (flight && --flight.waiters === 0) {
          if (pool.get(key) === flight) pool.delete(key);
          flight.controller.abort();
        }
        // Keep the producing driver's slot busy until it stops touching its
        // buffers, even when its own lease was the first subscriber to leave.
        if (producer && waiter.signal.aborted) await flight?.result.catch(() => {});
      }
    };
  }
}
