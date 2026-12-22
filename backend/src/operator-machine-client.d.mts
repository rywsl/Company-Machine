/** The client is embedded as source text for provisioned Operator workspaces. */
declare const source: string;
export default source;

type Surface = { surfaceId: string; kind?: "desktop" | "browser" };
type Intent = {
  mode: "off" | "on_demand" | "watch" | "continuous" | "interactive";
  purpose: string;
  durationMs?: number;
  focus?: readonly string[];
};
type Lease = Surface & { leaseId: string };
type Target = (Lease & { perception?: never }) | (Surface & { perception: Intent; leaseId?: never });
type Execution = Lease & { executionId: string };
type ReadOptions = {
  includePage?: boolean;
  targetId?: string;
  timeoutMs?: number;
  freshness?: Partial<Record<"maxPixelAgeMs" | "maxEncodingAgeMs" | "maxStructureAgeMs" | "maxTargetValidationAgeMs", number>>;
  image?: import("./perception-images").PerceptionImageRequest;
} & (
  | { consistency?: "latest" | "fresh"; actionId?: never; require?: never }
  | { consistency: "afterAction"; actionId: string; require?: readonly ("captured_after_dispatch" | "source_confirmed" | "effect_observed" | "business_verified")[] }
);
type Call<T> = (args: T, options?: { signal?: AbortSignal }) => Promise<Record<string, unknown>>;
export declare const mcu: Readonly<{
  perception: Readonly<{
    start: Call<Surface & Intent>;
    update: Call<Lease & Partial<Intent>>;
    status: Call<Lease>;
    pause: Call<Lease>;
    resume: Call<Lease>;
    stop: Call<Lease>;
  }>;
  observe: Call<Target & ReadOptions>;
  watch: Call<Lease & { watch: import("./perception-watch").PerceptionWatchRequest; waitForWake?: boolean }>;
  events: Readonly<{ read: Call<Lease & { after?: number }>; ack: Call<Lease & { through: number }> }>;
  execute: Call<Target & { plan: object; async?: boolean }>;
  executeAsync: Call<Target & { plan: object }>;
  execution: Readonly<{ status: Call<Execution>; interrupt: Call<Execution> }>;
  recover: Call<Lease & { recovery: { segmentId: string } }>;
  experience: Call<Lease & { experience: { experienceId: string; version: number } }>;
}>;
