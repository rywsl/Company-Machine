import { FactoryError } from "./legacy/errors";
import { canonicalBytes, digestBytes } from "./legacy/foundation";

export type MachineScope = {
  path?: string;
  onManagementPort: boolean;
  onSharedPort?: boolean;
  port?: number;
  access: "machine" | "token";
  publishers: string[];
  postgres?: { mode: "managed" | "binding"; resourceId: string };
};

export function machineBasePath(scope: MachineScope): string {
  return scope.path && (scope.onManagementPort || scope.onSharedPort !== false) ? scope.path + "/" : "/";
}

export type MachineRuntimeManifest = {
  internalPort: number;
  healthPath: string;
  healthProbes?: Record<string,string>;
  runtime?: "bun" | "container" | "node" | "python";
  command?: string[];
  containerfile?: string;
  entrypoint?: string;
  image?: string;
  databaseSchema?: { version: string; reads: string[] };
  tools?: MachineToolManifest[];
  ownership?: MachineOwnership;
};

export type MachineToolManifest = {
  name: string;
  entrypoint: string;
  inputSchema?: unknown;
  outputSchema?: unknown;
  effects?: string[];
  productKinds?: string[];
};

export type MachineOwnershipRule = {
  path: string;
  owner: "foreman" | "operator";
  operators?: string[];
};

export type MachineOwnership = {
  default: "foreman";
  rules: MachineOwnershipRule[];
};

export type MachineActor = {
  role: "foreman" | "operator" | "viewer";
  id: string;
  businessSystemId?: string;
  projectId?: string;
  active?: () => boolean | Promise<boolean>;
};

export const machineWorkspaceTarget = "/factory/machine-workspace";
export const machineWorkspaceEnv = "MAO_MACHINE_WORKSPACE";
export type MachineWorkspace = { root: string; container: boolean; target?: string };

/** Stable identity for one concrete Machine runtime generation. The digest
 * binds the logical Machine, published release, host instance and control
 * generation so callers cannot treat a process name or a bare generation as
 * a portable instance reference. */
export function machineInstanceRef(machineId: string, releaseId: string, instanceId: string, generation: string): string {
  if (![machineId, releaseId, instanceId, generation].every(machineIdentifier)) {
    machineFailure("MACHINE_INSTANCE_INVALID", "Machine 实例身份字段无效");
  }
  return digestBytes(canonicalBytes(["mao.machine-instance/1", machineId, releaseId, instanceId, generation]));
}

export type MachinePublishCandidate = {
  machineId: string;
  businessSystemId: string;
  projectId?: string;
  commit: string;
  sourceRef: string;
  scope: MachineScope;
  runtime: MachineRuntimeManifest;
  lifecycle?: import("./machine-web-policy").WebLifecycle;
  /** Stable configuration-task identity used by runtime, desktop and receipts. */
  configurationTaskRef?: string;
  expectedImageDigest?: string;
};

export type MachinePublishPrepared = { imageDigest: string; activate: () => void; discard: () => Promise<void> };

export type MachineRelease = Omit<MachinePublishCandidate, "expectedImageDigest"> & {
  id: string;
  approvalId: string;
  imageDigest: string;
  publishedBy: string;
  publishedAt: string;
};

export type MachineRequest = { id: string; scope: MachineScope; requestedBy: string; requestedAt: string; reason: string };
export type MachineCodeChangeRequest = {
  gitSource?: {repoId:string;ref:string;oid:string;revisionId:string};
  id: string;
  requestedBy: string;
  requestedAt: string;
  baseCommit: string | null;
  targetCommit: string;
  changedPaths: string[];
  ownershipDigest: string;
  reason: string;
  status: "pending" | "approved" | "rejected";
  decidedBy?: string;
  decidedAt?: string;
  decisionReason?: string;
};
export type MachineDecision = {
  id: string;
  scope: MachineScope;
  requestedBy: string;
  requestedAt: string;
  requestReason: string;
  decidedBy: string;
  decidedAt: string;
  decision: "approve" | "reject" | "revoke";
  reason: string;
};

export type MachineDevelopmentState = {
  editors: string[];
  /** Optional configuration gate. Legacy Machines omit this field and retain
   * the existing approval path until a real configuration task is created. */
  configurationTask?: import("./machine-lifecycle-contract").ConfigurationTask;
  /** Retired configuration tasks remain auditable after a replacement task is created. */
  configurationHistory?: import("./machine-lifecycle-contract").ConfigurationTask[];
  /** Shared runtime lifecycle for the active Web, desktop, Inside or app MCP capability. */
  runtimeLifecycle?: import("./machine-lifecycle-contract").MachineRuntimeLifecycle;
  runtimeLifecycleHistory?: import("./machine-lifecycle-contract").MachineRuntimeLifecycle[];
  /** SQL owns the heads. CAS retains the Git object index and immutable source trees. */
  versions?: { refs: Record<string, string>; objectRoot: string };
  draftBases?: Record<string, { head: string; sharedBase: string | null }>;
  authoredBaseline?: { sourceRef: string; root: string };
  privateRevisions?: Array<{
    id: string;
    commit: string;
    sourceRef?: string;
    tree?: boolean;
    publishedSourceRef?: string;
    publishedReleaseId?: string | null;
    publishedOwnershipDigest?: string;
    owner: string;
    ownershipDigest: string;
    createdAt: string;
  }>;
  codeChangeRequests?: MachineCodeChangeRequest[];
  pending?: MachineRequest;
  approval?: MachineDecision;
  decision?: MachineDecision;
  decisions: MachineDecision[];
  active?: MachineRelease;
  webIntent?: {
    generation:string; previous:string; requestId:string; command:"start"|"stop"|"restart";
    desired:"running"|"stopped"; author:string; requestedAt:string;
  };
  policyDraft?: {
    commit:string; lifecycle:import("./machine-web-policy").WebLifecycle;
    approvalId?:string; releaseId?:string; author:string; createdAt:string;
  };
  releases: MachineRelease[];
  restored?: Omit<MachineRelease, "approvalId" | "publishedBy" | "publishedAt">;
  gitBundleRef?: string;
  error?: { code: string; message: string };
};

export const machineDevelopmentSchema = `
CREATE TABLE IF NOT EXISTS machine_development (
  machine_id VARCHAR(192) PRIMARY KEY,
  business_system_id VARCHAR(192) NOT NULL,
  revision INTEGER NOT NULL,
  state TEXT NOT NULL,
  FOREIGN KEY (machine_id) REFERENCES business_units(id) ON DELETE CASCADE
);`;

export const machineObject = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

export const machineIdentifier = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,191}$/.test(value);

export const machinePort = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= 65_535;

export function machineFailure(code: string, message: string): never {
  throw new FactoryError(code, message);
}

const reserved = new Set(["api", "assets", "_mao", "static", "robots.txt", "favicon.ico", "manifest.json", "health", "healthz", "readyz"]);

export function parseMachineScope(value: unknown): MachineScope {
  const raw = machineObject(value);
  const path = raw?.path;
  if (!raw || path !== undefined && (typeof path !== "string" || path.length > 180
    || !/^\/(?:[a-z0-9][a-z0-9_-]{0,62}\/)*[a-z0-9][a-z0-9_-]{0,62}\/?$/.test(path)
    || reserved.has(path.split("/")[1])) || typeof raw.onManagementPort !== "boolean"
    || raw.onSharedPort !== undefined && typeof raw.onSharedPort !== "boolean"
    || path === undefined && (raw.onManagementPort || raw.onSharedPort)
    || raw.port !== undefined && !machinePort(raw.port) || raw.access !== "machine" && raw.access !== "token"
    || !Array.isArray(raw.publishers) || raw.publishers.length > 64 || !raw.publishers.every(machineIdentifier)
    || Object.keys(raw).some(key => !["path", "onManagementPort", "onSharedPort", "port", "access", "publishers", "postgres"].includes(key))) {
    machineFailure("MACHINE_SCOPE_INVALID", "Machine 路径、端口或公开范围无效");
  }
  const db = machineObject(raw.postgres);
  if (raw.postgres !== undefined && (!db || db.mode !== "managed" && db.mode !== "binding"
    || typeof db.resourceId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(db.resourceId)
    || Object.keys(db).some(key => key !== "mode" && key !== "resourceId"))) {
    machineFailure("MACHINE_SCOPE_INVALID", "Machine PostgreSQL 资源声明无效");
  }
  return { ...(path !== undefined && { path: path.replace(/\/$/, "") }), onManagementPort: raw.onManagementPort,
    ...(raw.onSharedPort !== undefined && { onSharedPort: raw.onSharedPort }),
    ...(raw.port !== undefined && { port: raw.port }), access: raw.access, publishers: [...new Set(raw.publishers)].sort(),
    ...(db && { postgres: { mode: db.mode as "managed" | "binding", resourceId: db.resourceId as string } }) };
}

export function webProbePath(value:unknown):value is string {
  return typeof value==="string" && value.length<=300 &&
    /^\/(?:[A-Za-z0-9_~-][A-Za-z0-9_.~-]*\/)*[A-Za-z0-9_~.-]*$/.test(value) &&
    !value.split("/").some(part=>part==="." || part==="..");
}

export function parseMachineManifest(value: unknown): MachineRuntimeManifest {
  const raw = machineObject(value);
  const probes = machineObject(raw?.healthProbes);
  const databaseSchema = machineObject(raw?.databaseSchema);
  const ownershipRaw = machineObject(raw?.ownership);
  const version = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(value);
  const portable = (path: unknown): path is string => typeof path === "string" && path.length <= 300
    && path.split("/").every(part => /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(part));
  const toolName = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,127}$/.test(value);
  const toolEntries = Array.isArray(raw?.tools) ? raw.tools : undefined;
  const ownershipRules = Array.isArray(ownershipRaw?.rules) ? ownershipRaw.rules : [];
  const validOwnership = ownershipRaw === undefined || ownershipRaw.default === "foreman"
    && ownershipRules.length <= 128 && ownershipRules.every((entry) => {
      const rule = machineObject(entry);
      const operators = rule?.operators;
      return Boolean(rule) && typeof rule!.path === "string" && rule!.path.length > 0 && rule!.path.length <= 300
        && (rule!.path.endsWith("/**") || portable(rule!.path))
        && (rule!.owner === "foreman" || rule!.owner === "operator")
        && (operators === undefined || Array.isArray(operators) && operators.length <= 64 && operators.every(machineIdentifier))
        && Object.keys(rule!).every(key => ["path", "owner", "operators"].includes(key));
    });
  const validTools = toolEntries === undefined || toolEntries.length <= 128 && toolEntries.every((entry) => {
    const tool = machineObject(entry);
    return Boolean(tool) && toolName(tool!.name) && portable(tool!.entrypoint)
      && (tool!.effects === undefined || Array.isArray(tool!.effects) && tool!.effects.length <= 32 && tool!.effects.every((item) => typeof item === "string" && item.length <= 160))
      && (tool!.productKinds === undefined || Array.isArray(tool!.productKinds) && tool!.productKinds.length <= 64 && tool!.productKinds.every((item) => typeof item === "string" && item.length <= 160))
      && Object.keys(tool!).every(key => ["name", "entrypoint", "inputSchema", "outputSchema", "effects", "productKinds"].includes(key));
  }) && new Set((toolEntries ?? []).map((entry) => machineObject(entry)?.name)).size === (toolEntries ?? []).length;
  if (!raw || !machinePort(raw.internalPort)
    || raw.runtime !== undefined && raw.runtime !== "bun" && raw.runtime !== "container" && raw.runtime !== "node" && raw.runtime !== "python"
    || raw.healthPath !== undefined && !webProbePath(raw.healthPath)
    || raw.healthProbes !== undefined && (!probes || Object.keys(probes).length>24 ||
      Object.entries(probes).some(([key,path])=>!/^[a-z][a-z0-9_]{0,47}$/.test(key) || !webProbePath(path)))
    || raw.command !== undefined && (!Array.isArray(raw.command) || !raw.command.length || raw.command.length > 32
      || raw.command.some(arg => typeof arg !== "string" || !arg.length || arg.length > 2048 || /[\x00-\x1f\x7f]/.test(arg)))
    || raw.containerfile !== undefined && !portable(raw.containerfile)
    || raw.entrypoint !== undefined && !portable(raw.entrypoint)
    || raw.image !== undefined && (typeof raw.image !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}@sha256:[0-9a-f]{64}$/.test(raw.image) || raw.containerfile !== undefined || raw.entrypoint !== undefined)
    || !validTools || !validOwnership
    || raw.databaseSchema !== undefined && (!databaseSchema || !version(databaseSchema.version) || !Array.isArray(databaseSchema.reads)
      || databaseSchema.reads.length > 32 || !databaseSchema.reads.every(version) || Object.keys(databaseSchema).some(key => key !== "version" && key !== "reads"))
    || Object.keys(raw).some(key => !["internalPort", "healthPath", "healthProbes", "runtime", "command", "containerfile", "entrypoint", "image", "databaseSchema", "tools", "ownership"].includes(key))) {
    machineFailure("MACHINE_MANIFEST_INVALID", "machine.web.json 的启动配置无效");
  }
  const tools = (toolEntries ?? []).map((entry) => {
    const tool = machineObject(entry)!;
    return { name: tool.name as string, entrypoint: tool.entrypoint as string,
      ...(Object.hasOwn(tool, "inputSchema") && { inputSchema: tool.inputSchema }),
      ...(Object.hasOwn(tool, "outputSchema") && { outputSchema: tool.outputSchema }),
      ...(Array.isArray(tool.effects) && { effects: [...new Set(tool.effects as string[])] }),
      ...(Array.isArray(tool.productKinds) && { productKinds: [...new Set(tool.productKinds as string[])] }) };
  });
  const ownership: MachineOwnership = { default: "foreman", rules: ownershipRules.map((entry) => {
    const rule = machineObject(entry)!;
    return { path: rule.path as string, owner: rule.owner as "foreman" | "operator",
      ...(Array.isArray(rule.operators) && { operators: [...new Set(rule.operators as string[])] }) };
  }) };
  return { internalPort: raw.internalPort, healthPath: raw.healthPath as string | undefined ?? "/",
    ...(probes && {healthProbes:{...probes} as Record<string,string>}),
    runtime: (raw.runtime as MachineRuntimeManifest["runtime"] | undefined) ?? "bun",
    ...(raw.command && { command: raw.command as string[] }),
    ...(raw.containerfile && { containerfile: raw.containerfile }),
    ...(raw.entrypoint && { entrypoint: raw.entrypoint }),
    ...(typeof raw.image === "string" && { image: raw.image }),
    ...(tools.length && { tools }),
    ...(ownershipRules.length || ownershipRaw !== undefined ? { ownership } : {}),
    ...(databaseSchema && { databaseSchema: { version: databaseSchema.version as string, reads: [...new Set(databaseSchema.reads as string[])] } }) };
}

export function machineOwnership(manifest: MachineRuntimeManifest): MachineOwnership {
  return manifest.ownership ?? { default: "foreman", rules: [] };
}

export function machineOwnershipDigest(manifest: MachineRuntimeManifest): string {
  return digestBytes(canonicalBytes(machineOwnership(manifest)));
}

export type MachineTrial = {
  revisionId: string; owner: string; sourceRef: string; publishedSourceRef: string; ownershipDigest: string; key: string;
  tree?: boolean;
};

export function privateMachineTrial(state: MachineDevelopmentState | undefined, owner: string, revisionId: string,
  publishedSourceRef?: string): MachineTrial {
  const revision = state?.privateRevisions?.find(item => item.id === revisionId && item.owner === owner);
  if (!state || !revision || !(state.editors?.includes(owner) || state.approval?.scope.publishers.includes(owner))) {
    machineFailure("MACHINE_REVISION_FORBIDDEN", "私有修订仅供仍获开发授权的所有者试运行。请通过 machine.dev.status 核对授权和修订");
  }
  if (!publishedSourceRef || revision.publishedSourceRef !== publishedSourceRef
    || revision.publishedOwnershipDigest !== revision.ownershipDigest
    || revision.publishedReleaseId !== (state.active?.id ?? null)
    || !revision.sourceRef || !/^cas:\/\/sha256:[a-f0-9]{64}$/.test(revision.sourceRef)
    || !/^sha256:[a-f0-9]{64}$/.test(revision.ownershipDigest)
    || state.active && revision.ownershipDigest !== machineOwnershipDigest(state.active.runtime)) {
    machineFailure("MACHINE_REVISION_STALE", "发布基线或归属已变更，请用 machine.dev.checkout 重新检出，合并后提交新修订");
  }
  return { revisionId, owner, sourceRef: revision.sourceRef, publishedSourceRef, ownershipDigest: revision.ownershipDigest,
    ...(revision.tree && { tree: true }),
    key: digestBytes(canonicalBytes([owner, revisionId])) };
}

export function machinePathOwner(manifest: MachineRuntimeManifest, path: string, operatorId?: string): "foreman" | "operator" {
  const normalized = path.replaceAll("\\", "/").replace(/^\.\//, "");
  const rule = machineOwnership(manifest).rules.find((candidate) => {
    const prefix = candidate.path.endsWith("/**") ? candidate.path.slice(0, -3).replace(/\/$/, "") : undefined;
    return prefix ? (normalized === prefix || normalized.startsWith(prefix + "/")) : normalized === candidate.path;
  });
  if (!rule) return "foreman";
  if (rule.owner === "foreman") return "foreman";
  return !rule.operators?.length || (operatorId !== undefined && rule.operators.includes(operatorId)) ? "operator" : "foreman";
}
