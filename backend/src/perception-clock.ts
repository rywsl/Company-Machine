import { SystemClock, type Clock } from "./legacy/foundation";

const system = new SystemClock();

/** Persist wall time only. The scheduler and local traces use process-relative milliseconds. */
export function perceptionWallMs(clock: Clock = system) { return clock.now().getTime(); }
export function perceptionMonotonicMs(clock: Clock = system) { return clock.monotonic() * 1000; }
