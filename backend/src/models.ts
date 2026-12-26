/** Domain contracts shared by the storage and HTTP layers. */

import type { HarnessInterfaceType } from "./harness-interfaces";
import type { BusinessArchitecture, ProductionLifecycleState, ProductionUnitContract } from "./production-architecture";

export type BusinessSystemStatus = "active" | "disabled" | "archived";

export interface BusinessSystem {
  id: string;
  name: string;
  description?: string;
  status: BusinessSystemStatus;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  /** Canonical production architecture; legacy systems may omit this field. */
  productionArchitecture?: BusinessArchitecture;
}

export function businessSystemDisabled(system: Pick<BusinessSystem, "status">): boolean {
  return system.status === "disabled" || system.status === "archived";
}

export function businessSystemHidden(system: Pick<BusinessSystem, "status" | "metadata">): boolean {
  return system.status === "archived" || system.metadata.hidden === true;
}

export type BusinessUnitKind = "operator" | "machine";
export type BusinessUnitStatus = "pending" | "ready" | "running" | "blocked" | "archived";

export interface BusinessUnit {
  id: string;
  businessSystemId: string;
  projectId?: string;
  kind: BusinessUnitKind;
  name: string;
  harnessRuntime?: string;
  profileId?: string;
  model?: string;
  machineRef?: string;
  status: BusinessUnitStatus;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  /** New systems expose one explicit business production unit per primary Operator/Machine pair. */
  productionUnit?: ProductionUnitContract;
}

export function callableMachineUnit(unit: Pick<BusinessUnit, "kind" | "metadata">): boolean {
  return unit.kind === "machine" && (Object.hasOwn(unit.metadata, "authoredMachine") || Object.hasOwn(unit.metadata, "browserMachine"));
}

export type BusinessRunStatus = "queued" | "running" | "paused" | "completed" | "failed" | "cancelled";
export type UnitRunStatus = "queued" | "running" | "paused" | "waiting_resources" | "completed" | "failed" | "blocked" | "cancelled";

export interface BusinessRun {
  id: string;
  businessSystemId: string;
  externalId?: string;
  idempotencyKey?: string;
  status: BusinessRunStatus;
  trigger: string;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface UnitRun {
  id: string;
  runId: string;
  unitId: string;
  attempt: number;
  status: UnitRunStatus;
  sessionId?: string;
  inputs: string[];
  outputs: string[];
  error?: string;
  coordinationId?: string;
  contextRef?: string;
  createdAt: string;
  updatedAt: string;
}

export type MachineAttemptStatus = "running" | "completed" | "failed";

export interface MachineAttempt {
  unitRunId: string;
  attempt: number;
  sessionId: string;
  ownerToken?: string;
  status: MachineAttemptStatus;
  error?: string;
  startedAt: string;
  finishedAt?: string;
}

export type BusinessConversionStatus = "planned" | "running" | "completed" | "failed";

export interface BusinessConversion {
  id: string;
  businessSystemId: string;
  kind: string;
  summary: string;
  status: BusinessConversionStatus;
  inputs: string[];
  outputs: string[];
  producer?: { operator?: string; machine?: string; harness?: string; runId?: string; unitRunId?: string; attempt?: number; callId?: string; revisionId?: string; ownershipDigest?: string; configurationTaskRef?: string };
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export type ProjectSourceKind = "repo_url" | "uploaded_file" | "local_folder";

export interface ProjectSource {
  id: string;
  projectId: string;
  kind: ProjectSourceKind;
  repoUrl?: string;
  fileRef?: string;
  localFolder?: string;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export type ProjectSourcePatch = { id: string; remove: true } | {
  id: string;
  remove?: undefined;
  repoUrl?: string | null;
  fileRef?: string | null;
  metadata?: Record<string, unknown>;
};

export interface ProjectUpdate {
  name?: string;
  requirements?: string | null;
  sources?: ProjectSourcePatch[];
}

export interface Artifact {
  id: string;
  projectId: string;
  sourceId?: string;
  /** A human-readable business record that can travel between Harnesses. */
  recordType?: "artifact" | "material";
  kind: string;
  ref: string;
  title?: string;
  description?: string;
  metadata: Record<string, unknown>;
  summary?: string;
  purpose?: string;
  status?: ProductionLifecycleState | string;
  phaseKey?: string;
  version?: string;
  supersedes?: string;
  producer?: { operator?: string; machine?: string; harness?: string; runId?: string; unitRunId?: string; attempt?: number; callId?: string; revisionId?: string; ownershipDigest?: string; configurationTaskRef?: string };
  files?: Array<{ ref: string; path?: string; mediaType?: string; digest?: string; size?: number }>;
  inputs?: string[];
  outputs?: string[];
  lineage?: string[];
  createdAt: string;
}

export type Material = Artifact & { recordType: "material" };

export type SecretRequestStatus = "requested" | "available" | "denied" | "revoked" | "expired";

export interface SecretRequest {
  id: string;
  projectId: string;
  name: string;
  vaultRef: string;
  status: SecretRequestStatus;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface Event<T = unknown> {
  id: string;
  seq: number;
  type: string;
  data: T;
  createdAt: string;
}

export interface Project {
  id: string;
  businessSystemId?: string;
  name: string;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  sources: ProjectSource[];
  secretRequests: SecretRequest[];
}

export interface TalkMessage {
  id: string;
  role: string;
  body: string;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface ForemanEnvelope {
  id: string;
  messageId: string;
  text: string;
  status: "queued" | "claimed" | "processing" | "paused" | "done" | "failed" | "cancelled";
  createdAt: string;
  queuedAt?: string;
  claimedAt?: string;
  startedAt?: string;
  lastEventAt?: string;
  completedAt?: string;
  elapsedMs?: number;
  businessStatus?: "not_started" | "in_progress" | "applied" | "no_change" | "blocked_environment" | "blocked_input" | "failed"
    | "diagnosis_pending" | "verification_pending" | "verified";
  businessReason?: string;
  runtimeBlock?: { count: number; firstAt: string; lastAt: string; executionMode: "native_host" | "trusted_container" };
}

export type ActionRequestStatus = "open" | "applied" | "resolved" | "waiting_human" | "failed" | "cancelled";
export type ActionReceiptOutcome = "applied" | "returned" | "no_change" | "failed";

/** Durable recovery handle for a capability or resource action. */
export interface ActionRequest {
  id: string;
  correlationId: string;
  source: "operator_signal" | "foreman" | "system";
  sourceId: string;
  runId?: string;
  unitRunId?: string;
  foremanInboxId?: string;
  kind: string;
  summary: string;
  payload: Record<string, unknown>;
  status: ActionRequestStatus;
  createdAt: string;
  updatedAt: string;
}

export interface ActionReceipt {
  id: string;
  actionId: string;
  correlationId: string;
  outcome: ActionReceiptOutcome;
  result: Record<string, unknown>;
  reason?: string;
  createdAt: string;
}

export type OperatorSignalKind = "permission_request" | "secret_request" | "resource_request" | "blocked" | "failed" | "artifact_produced" | "completed" | "question";
export type OperatorSignalSeverity = "info" | "warning" | "blocking" | "error";
export type OperatorSignalStatus = "queued" | "acknowledged" | "resolved" | "denied" | "expired" | "cancelled";

export interface OperatorSignal {
  question?: import("./operator-signal").OperatorQuestion;
  id: string;
  runId: string;
  unitRunId: string;
  unitId: string;
  businessSystemId: string;
  projectId?: string;
  kind: OperatorSignalKind;
  severity: OperatorSignalSeverity;
  summary: string;
  detail?: string;
  requiredResource?: string;
  requestedAction?: string;
  permissionRequest?: import("./runtime-revisions").OperatorSandboxGrant;
  refs: string[];
  source: "harness" | "script" | "platform" | "resource_dispatch" | "operator-binding-fault";
  requiresAction: boolean;
  dedupeKey: string;
  status: OperatorSignalStatus;
  createdAt: string;
}

export type ForemanTurnState = Pick<ForemanEnvelope, "id" | "messageId" | "status" | "createdAt" | "queuedAt" | "claimedAt" | "startedAt" | "lastEventAt" | "completedAt" | "elapsedMs" | "businessStatus" | "businessReason" | "runtimeBlock"> & { cancellable: boolean; error?: string };

export interface HarnessProfile {
  id: string;
  runtime: string;
  role: "operator" | "foreman" | string;
  interfaceType?: HarnessInterfaceType;
  baseUrl: string;
  model: string;
  mode: string;
  executionMode?: "trusted_container" | "native_host";
  /** Explicit Harness capability mode for Operator containers. */
  harnessAccess?: "standard" | "full_container";
  thinkingEffort?: string;
  contextTokens?: number;
  maxTurns?: number;
  image?: string;
  imageOrigin?: "managed" | "pinned";
  network?: string;
  secretRef?: string;
  verification?: { state: string; reason?: string; reasonCode?: string; responseKind?: string; responseText?: string; checkedAt: string };
  updatedAt: string;
}

