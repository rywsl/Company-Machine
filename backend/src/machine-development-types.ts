import { FactoryError } from "./legacy/errors";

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
  command?: string[];
  containerfile?: string;
  entrypoint?: string;
  image?: string;
  databaseSchema?: { version: string; reads: string[] };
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

export type MachinePublishCandidate = {
  machineId: string;
  businessSystemId: string;
  projectId?: string;
  commit: string;
  sourceRef: string;
  scope: MachineScope;
  runtime: MachineRuntimeManifest;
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
  pending?: MachineRequest;
  approval?: MachineDecision;
  decision?: MachineDecision;
  decisions: MachineDecision[];
  active?: MachineRelease;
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

export function parseMachineManifest(value: unknown): MachineRuntimeManifest {
  const raw = machineObject(value);
  const databaseSchema = machineObject(raw?.databaseSchema);
  const version = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(value);
  const portable = (path: unknown): path is string => typeof path === "string" && path.length <= 300
    && path.split("/").every(part => /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(part));
  if (!raw || !machinePort(raw.internalPort)
    || raw.healthPath !== undefined && (typeof raw.healthPath !== "string" || raw.healthPath.length > 300
      || !/^\/(?:[A-Za-z0-9_~-][A-Za-z0-9_.~-]*\/)*[A-Za-z0-9_~.-]*$/.test(raw.healthPath)
      || raw.healthPath.split("/").some(part => part === "." || part === ".."))
    || raw.command !== undefined && (!Array.isArray(raw.command) || !raw.command.length || raw.command.length > 32
      || raw.command.some(arg => typeof arg !== "string" || !arg.length || arg.length > 2048 || /[\x00-\x1f\x7f]/.test(arg)))
    || raw.containerfile !== undefined && !portable(raw.containerfile)
    || raw.entrypoint !== undefined && !portable(raw.entrypoint)
    || raw.image !== undefined && (typeof raw.image !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}@sha256:[0-9a-f]{64}$/.test(raw.image) || raw.containerfile !== undefined || raw.entrypoint !== undefined)
    || raw.databaseSchema !== undefined && (!databaseSchema || !version(databaseSchema.version) || !Array.isArray(databaseSchema.reads)
      || databaseSchema.reads.length > 32 || !databaseSchema.reads.every(version) || Object.keys(databaseSchema).some(key => key !== "version" && key !== "reads"))
    || Object.keys(raw).some(key => !["internalPort", "healthPath", "command", "containerfile", "entrypoint", "image", "databaseSchema"].includes(key))) {
    machineFailure("MACHINE_MANIFEST_INVALID", "machine.web.json 的启动配置无效");
  }
  return { internalPort: raw.internalPort, healthPath: raw.healthPath as string | undefined ?? "/",
    ...(raw.command && { command: raw.command as string[] }),
    ...(raw.containerfile && { containerfile: raw.containerfile }),
    ...(raw.entrypoint && { entrypoint: raw.entrypoint }),
    ...(typeof raw.image === "string" && { image: raw.image }),
    ...(databaseSchema && { databaseSchema: { version: databaseSchema.version as string, reads: [...new Set(databaseSchema.reads as string[])] } }) };
}
