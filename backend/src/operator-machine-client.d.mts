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
type RegionFields = {
  box: readonly [number, number, number, number];
  kind: string;
  name: string;
  purpose: string;
  layer: "unknown" | "ui" | "overlay" | "content";
  parent: string | null;
};
type RegionUpdate = { [K in keyof RegionFields]: Pick<RegionFields, K> & Partial<RegionFields> }[keyof RegionFields];
export type PerceptionCorrection =
  | { op: "relate"; anchor: RegionFields["box"]; box: RegionFields["box"]; name: string;
      alignX?: "left" | "center" | "right" | "relative"; alignY?: "top" | "center" | "bottom" | "relative";
      part?: "icon" | "region" | "point" | "segment" | "polygon"; points?: [number,number][];
      parents?: RegionFields["box"][]; peers?: RegionFields["box"][]; motion?: "ordered" | "reorder";
      reveal?: "always" | "hover" | "focus" | "selected" | "expanded" | "unknown"; trigger?: RegionFields["box"] }
  | { op: "unrelate"; id: string }
  | ({ op: "add"; replace?: number } & Pick<RegionFields, "box"> & Partial<RegionFields>)
  | ({ op: "update"; target: string; replace?: number } & RegionUpdate)
  | { op: "hallucination"; target: string; replace?: number }
  | { op: "revoke"; revision: number };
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
  correct: Call<Lease & { kind?: "desktop"; frame: number; structureRevision: number; change: PerceptionCorrection }>;
  watch: Call<Lease & { watch: import("./perception-watch").PerceptionWatchRequest; waitForWake?: boolean }>;
  events: Readonly<{ read: Call<Lease & { after?: number }>; ack: Call<Lease & { through: number }> }>;
  execute: Call<Target & { plan: object; async?: boolean }>;
  executeAsync: Call<Target & { plan: object }>;
  execution: Readonly<{ status: Call<Execution>; interrupt: Call<Execution> }>;
  recover: Call<Lease & { recovery: { segmentId: string } }>;
  experience: Call<Lease & { experience: { experienceId: string; version: number } }>;
}>;
