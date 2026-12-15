import type { ArchiveReviewReason } from "./archive-review";
import type { Substitution } from "./archive-linked-credentials";

export type ResourceObject = Record<string, unknown>;

/** Private connection settings supplied by a local resource provider. */
export const resourceConnection = Symbol("resourceConnection");
export type ResourceConnection = { dsn: string; signingKey?: string };

export function inlineResourceConnection(config: ResourceObject): ResourceConnection | undefined {
  return (config as ResourceObject & { [resourceConnection]?: ResourceConnection })[resourceConnection];
}

export type ExternalResourceDeclaration = {
  id: string;
  adapter: string;
  required: boolean;
  dependsOn: string[];
  description?: string;
};

export type ResourceSensitivity = "non-sensitive" | "sensitive" | "unknown";

export type ResourceFile = { key: string; ref: string; size: number; sensitivity: ResourceSensitivity };

export type ExternalResource = ExternalResourceDeclaration & {
  status: "included" | "omitted";
  version?: string;
  snapshotAt?: string;
  files: ResourceFile[];
  sensitivity: ResourceSensitivity;
  review?: {
    policyVersion: string;
    records: number;
    redacted: number;
    digest: string;
    decisionDigest: string;
    reason?: ArchiveReviewReason;
  };
};

export type ResourcePart = { key: string; path: string };
export type ReviewRecord = (record: unknown, canRedact?: (path: readonly string[], existing: unknown, operation: "replace" | "remove") => boolean) => Promise<unknown | undefined>;

export interface ExternalResourceAdapter {
  readonly version: string;
  capture(config: ResourceObject, directory: string, review: ReviewRecord, includeSensitive: boolean, substitutions?: readonly Substitution[]): Promise<ResourcePart[] | undefined>;
  restore(config: ResourceObject, files: ReadonlyMap<string, string>, restoreKey: string, substitutions?: readonly Substitution[]): Promise<void>;
  verifyBinding?(config: ResourceObject): Promise<void>;
  captureBinding?(config: ResourceObject): ResourceObject;
}

export function resourceObject(value: unknown): ResourceObject | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as ResourceObject : undefined;
}

export function resourceIdentifier(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(value)) throw new Error("invalid business data resource identifier");
  return value;
}

export function resourceFileKey(value: unknown): string {
  const key = resourceIdentifier(value);
  if (key.endsWith(".") || /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(key)) throw new Error("invalid portable business data resource file name");
  return key;
}

export function resourceSettingName(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(value)) throw new Error("invalid resource environment variable name");
  return value;
}

export function resourceSetting(value: unknown): string {
  const stored = process.env[resourceSettingName(value)];
  if (!stored) throw new Error("business data resource credential unavailable");
  return stored;
}
