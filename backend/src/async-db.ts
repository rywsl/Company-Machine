import { resourceTurnReply } from "./foreman-resource-reply";
import type { PlatformLocale } from "./platform-settings";
import { providerProfilesSchema, providerRunPlansSchema } from "./provider-business-schema";
import { sqliteEventIndexes } from "./sqlite-event-log";
import { countRecentIngress, ingressIdentity } from "./ingress-policy";
import { addAttachment, attachmentKey } from "./foreman-attachments";
import { localProfileOverride } from "./platform-settings";
import { assetWindowQueries, deliveryWindowQuery, runUnitQuery, runWindowQueries, runWindowResult, type AssetFilter, type RunWindow } from "./web-windows";
import { callRegistration, verifyRegistration, originalReceipt, confirmExisting, sharedFileGrant, permittedInputFile, type RegistrationRow } from "./machine-call-receipt";
import { claimedCapability, policyChangeCard, pauseActiveUnits, readyAfterWait, resumePausedRun, resumePausedUnits, currentPermissionWait, retireOperatorWaits, currentPermission, resumePermissionWait } from "./permission-wait";
import { answersForAttempt, pendingQuestion, questionAnswer, questionByInbox, questionCardInput, questionHistory, questionPayload,
  liveQuestionCard, missingQuestionInboxes, recoverQuestionInbox, waitingQuestionInbox, resumeQuestion, returnedQuestions, type QuestionRow } from "./operator-question";
import type { ForemanQuestion } from "./foreman-mailbox";
import { insertSetupReview, planSetup, requireProjectRunScope, reservationKey, setupReviewOrigin, setupReviewQueued, setupReviewReceipt, setupReviewTask, type Reservation, type SetupRequest } from "./production-setup";
import { savedThinkingEffort } from "./thinking-capabilities";
import { excludeCancelledForemanTalk } from "./foreman-talk-source";
import { inboxExpression } from "./foreman-history";
import { activeActionSql } from "./pending-actions";
import { availableForemanTurn, businessRecycleSchema } from "./business-recycle";
import { cancelInboxCards, clearCancelledDisposition, cancelledForemanMessage, cancelledRetryContext, cancelledRetryFailure, cancelledRetryKey, cancelledRetrySignal, cancelledSource, foremanResultRun, retryCancelledAction, retryCancelledFault, retryCancelledInput, retryCancelledSignal, retryCancelledWait, retryResultContext, type CancelledRetrySource, type CancelledSourceRow, type RetryResultContext } from "./foreman-cancelled";
import { createHash } from "node:crypto";
import { canResumeNetworkWait, fillHistoricalNetworkFeedback, historicalNetworkFeedback, historicalNetworkReplies, networkResumedEvent, resolveNetworkAction, resolveNetworkSignal, resumeNetworkWait, selectNetworkWaits, type NetworkWait } from "./operator-network-recovery";
import { cancelForemanActions, cancelForemanFaults, cancelForemanSignals, waitingActionInbox, requeueForemanSql, type WaitingActionInbox } from "./foreman-action-retry";
import { isPlatformNetworkRequest, operatorPermissionFeedbackQuery, pendingPermissionResponse, permissionFeedback, permissionTurnDisposition, permissionTurnSignals, readOperatorPermissionFeedback, returnedPermissionForResume, type OperatorPermissionFeedbackRow, type OperatorPermissionResponse, type OperatorPermissionResponseResult, type PermissionSignalRow } from "./operator-permission-feedback";
import { browserAuthorizationSchema } from "./browser-authorization";
import { operatorLoginTicket, type OperatorLogin } from "./operator-browser-login";
import { cancelledLoginWait } from "./operator-login-cancel";
import { businessResourceGrantSchema, businessResourceSource, resourceWaitReady, type BusinessResourceBinding, type BusinessResourceWait } from "./business-resource-grants";
import { browserTicketForWait, completedBrowserTurn, ordinaryBrowserWait, ordinaryLoginState, resumedBrowserOutcome,
  waitingForBrowser, type BrowserTicketForWait, operatorResourceProof, operatorResourceRequest, operatorResourceWait, rebuiltResourceOutcome, rebuiltTurn, appliedNonResourceSignal, lockResourceRuns,
  resourceTurnOutcome, resumeResourceWait, type RebuiltTurn, type ResourceProof, type ResourceWait } from "./operator-resource-proof";
import { FactoryError } from "./legacy/errors";
import { projectSecretConnectorUpdate } from "./project-secret-update";
import { registryRunRelease } from "./registry-run-route";
import { canonicalJson, randomUuid, SystemClock, type Clock } from "./legacy/foundation";
import { activeGraphReleaseId, architectureRelease, graphBaseline, graphEditorSnapshot, graphPublicationChecks, graphRevision, insertArchitectureRelease, matchesArchitecture, type PublishedGraph } from "./business-graph-authority";
import { businessSystemDisabled, callableMachineUnit, type ActionReceipt, type ActionReceiptOutcome, type ActionRequest, type ActionRequestStatus, type Artifact, type BusinessConversion, type BusinessRun, type BusinessSystem, type BusinessUnit, type Event, type ForemanEnvelope, type Project, type ProjectSource, type ProjectUpdate, type SecretRequest, type SecretRequestStatus, type TalkMessage, type UnitRun } from "./models";
import { isMachineProducerProof, sameMachineProducerProof, type MachineProducerProof } from "./machine-provenance";
import type { IngressRequest, IngressRoute, IngressTargetBinding } from "./db";
import { factoryLinkFromRow, factoryLinkProblem, factoryLinksQuery, factoryLinksSchema, lockedFactoryLinksQueries, type FactoryLink, type FactoryLinkMutation, type FactoryLinkRow } from "./factory-links";
import { factoryInputAssetsQuery, factoryInputCandidates, factoryRunInputSchema, insertRunUpstreamInput, rawFactoryInputs, rawInputUnavailable, runInputFileFromRow, selectFactoryInputOutputs, selectLocalInputAssets, selectLocalInputOutputs, selectRunUpstreamInput, selectRunUpstreamInputFiles, upstreamInputUnavailable, type FactoryInputAccess, type FactoryInputAssetRow, type FactoryInputOutputRow, type FactoryInputSelection, type RunInputFileRow, type RunMaterialReference } from "./factory-run-inputs";
import { foremanExperienceSchema } from "./foreman-experience";
import { runningUnitActivityProjects, unitActivityChangedEvent } from "./factory-workarea-counts";
import { businessRunInputs, preserveBusinessRunParameters } from "./business-run-parameters";
import { restoreAsyncDeliveryHistory } from "./production-history";
import { deliveryAvailable, evaluateDelivery, externalInputs, freezeProduction, frozenProduction, productionDeliverySchema, productionInputs, productPortId, productReceiptInsert, productReceiptValues, requireProductionMachines, selectArtifactGate, selectFrozen, selectProducts, selectSources, type FrozenRow, type ProductRow, type SourceRow, type ProductionReceipt } from "./production-delivery";
import { architectureGraph, architectureInputGraph, containsProductionArchitecture, parseBusinessArchitecture, readBusinessArchitecture, validateBusinessArchitecture, type BusinessArchitecture } from "./production-architecture";
import { repositoryReference, repositorySourcesToRemove } from "./project-sources";
import { authoredProjectPublication, authoredProjectSourceReceipt, type AuthoredProjectPublication, type AuthoredProjectSnapshot } from "./authored-project-source";
import type { AsyncStorageProviders } from "./storage-factory";
import { asyncTableColumns, fenceAsyncWrites, readSnapshot, type WriteGuard, type AsyncStateDatabase } from "./state-database";
import { artifactHistory, freezeRunHistory, machineProductHistory, productionHistorySchema, type CapturedUnit } from "./production-lineage";
import { assertPublicationResources, checkPublicationAuthority, providerCatalog, previousPublication, publicationAuthority, providerPublication, providerRunPublication, publishedUnit, publicationWrites, type PublicationRequest } from "./production-releases";
import { readReleaseInputs, recordReleaseInputs, releaseInputDigest } from "./production-releases";
import { graphOwnerParams, graphOwnerQuery, pendingProductionReview, priorScriptKey, scriptRevision, scriptTarget, type ScriptGuard, type GraphGuard } from "./production-coordination";
import { acceptsConversation, activeConversation, conversationId, conversationKey, excludeConversationCards, foremanSessionsSchema, foremanSessionIndex, lockConversationTurn, pendingConversationScope, retiredQuestion, reviewScope, type Conversation } from "./foreman-sessions";
import { clearNativeReview, foremanPlanModeKey, foremanPlanScope, foremanQuestionScope, parseForemanDecision, foremanPlansSchema, nextForemanPlan, planExecutionInput, planOwnerQuery, projectForemanPlan, type ForemanPlanRow, type ForemanPlanPatch, type ForemanPlanEntry, type ForemanDecision, type ForemanDecisionStatus } from "./foreman-plans";
import { archivePublicationSchema } from "./archive-publications";
import { archiveInstallationSchema } from "./archive-installation-schema";
import { authoredMachineStateSchema } from "./authored-machine-state";
import { boundBrowser, insertReview, pendingExecution, pendingReview, pendingUnitCalls, recoveryReview, unitRecoveryHold, type RecoveryCall } from "./unit-recovery";
import { machineDevelopmentSchema } from "./machine-development-types";
import { factoryHistory, factoryJoinDecision, insertJoinClaim, releaseJoinWaits, selectFactoryPlan, selectJoinClaim,
  selectJoinSources, selectTargetContinuations, type FactoryAdmission, type FactoryJoin, type FactoryJoinClaim, type FactoryStateRow } from "./factory-run";
import { factoryRunContinuation, factoryRunDispatchEvent, factoryRunPlan, factoryRunSchema, factoryTargetUnavailable, insertFactoryRunContinuation, runAcceptanceFailure, selectFactoryRunContinuation, selectFactoryRunEdges, selectPendingFactoryRunContinuations, updateFactoryRunContinuation, type FactoryRunContinuationRow, type FactoryRunEdge, type FactoryRunRequest } from "./factory-run";
import { buildInClause, insertIgnore, upsert } from "./sql";
import { resolveOperatorBinding, type OperatorBinding, type OperatorBindingFailure, type OperatorConfigurationTask } from "./operator-binding";
import { dispatchBindingEvidence } from "./operator-dispatch-evidence";
import { activeForemanProfileKey } from "./harness-verification";
import { operatorBindingFaultReasons, operatorFaultEnvelopes, operatorFaultSchema, operatorFaultSignal, operatorFaultSignals, operatorFaultSource, recoverableOperatorFaults, verifiedOperatorFaults, type OperatorFaultDetails } from "./operator-faults";
import { recoverProviderRepairs } from "./machine-supervision";
import { operatorSkillSchema } from "./operator-skills";
import { activeForemanPatrol, cancellablePatrolId, consumeExperienceChanges, duePatrol, experienceReviewStateKey,
  foremanPatrolCancelledEvent, foremanPatrolMessage, foremanPatrolScheduledEvent, foremanPatrolSchema, foremanPatrolSkippedEvent, foremanPatrolWork,
  futurePatrolStart, initialPatrolSchedule, insertPatrolCancellation, lastSkippedExperienceReview, legacyExperienceReviewOccurrence,
  parsePatrolOccurrenceId, patrolCancellation, patrolCancellationReceipt, patrolInterval, patrolOccurrence, pendingExperienceReview,
  foremanPatrolEnabled, isForemanPatrolKind, patrolTurnPaused, queuedSystemTurns, readPatrolSchedule, scheduledPatrols, upcomingPatrolCancellations, type PatrolCancellationRow } from "./operator-experience-review";
import { checkFaultRetryBinding, checkRebuiltUnits, rebuildLink, rebuildOwner, rebuildPlan, rebuildReceipt, rebuildUnits, rebuildWrites, replayRisk, retryRisk,
  recordedUnitEffects, RunRebuildError, verifiedRebuild, type RebuildLink, type RebuildOwner, type RebuildSource, type RebuildUnit } from "./operator-run-rebuild";
import { hasMatchingOperatorFaultContract, insertOperatorFaultVerification, linkedVerifiedOperatorFaults, markOperatorFaultVerification, operatorFaultContract, operatorFaultVerificationSource, operatorFaultVerificationUnavailable, type OperatorFaultVerification } from "./operator-faults";
import { recoverableOperatorFaultParams, retryFaultedUnit, unitFaultDetails } from "./operator-faults";
import { executionFaultInbox, executionFaultReason, recordExecutionFault, resumableProgram, type ExecutionFault } from "./operator-faults";
import { checkFollowupEffects, faultTurnOutcome, faultVerificationStarted, followupEvidence, unattendedFaults, verifiedFaultEnvelope, type UnattendedFault } from "./operator-faults";
import { retryAncestors, verifiedRetryAncestors, type RetryAncestor } from "./operator-faults";
import { cancelFaultExternalWaitRecord, cancellableFaultExternalWait, faultExternalAction, faultExternalWake, faultFollowUpOwner,
  isSameFaultExternalWait, parseFaultExternalWait, wakeDigest, type CancellableFaultExternalWait,
  type FaultExternalAction, type FaultExternalWait, type FaultExternalWaitCancellation } from "./operator-faults";
import { operatorCredentialKey } from "./operator-credential-delegation";
import { currentHarnessOrigin, reserveNativeLogin, type HarnessOrigin, type HarnessHost } from "./foreman-host";
import { harnessCredentialVariable, resolveOfficialHarness } from "./harness";
import { operatorCredentialWait, wakeCredentialDiagnosis } from "./harness-credential-card";
import { cancelOperatorCredentialCards } from "./operator-faults";
import { validateOperatorSandboxGrant, type ImprovementRequest, type OperatorSandboxGrant, type RuntimeControlRequest, type RuntimePermissionGrant, type RuntimeRevision } from "./runtime-revisions";
import { businessGraphMaterialIdentity, businessGraphSampleLimit, businessGraphSampleRefs, businessGraphSampleRows, mergeBusinessGraphInputs, runBusinessGraphShadow, type BusinessGraphInputChange, type BusinessGraphShadowReport } from "./business-graph-shadow";
import { claimOfflineGraphPlan, graphShadowDeclarations, graphShadowFixtureDigest, prepareOfflineGraphPlan, type GraphShadowProviderApproval, type OfflineGraphEvidence, type OfflineGraphPlan, type ShadowOperatorCase } from "./business-graph-harness-shadow";
import type { CtlResponse } from "./legacy/factoryctl";
import type { HarnessCostReceipt } from "./harness";
import type { DeepSeekCheckpointReceipt, DeepSeekCheckpointSource, DeepSeekCheckpointWriter } from "./deepseek-checkpoint-handoff";
import { humanActionCardTtlSeconds, humanActionClaimTimeoutSeconds, redactHumanActionText, type HumanActionCard, type HumanActionCardKind } from "./human-action-cards";
import { businessConversionIdentity, conversionRowsById, planConversionUpgrade, sqliteConversionsNeedUpgrade, uniqueConversionIndex, type ConversionIdentityRow } from "./business-conversions";
import { sqliteBusinessIndexes } from "./sqlite-business-indexes";

export const operatorHarnessWaitReasons: readonly string[] = operatorBindingFaultReasons;
const operatorHarnessWaitClause = buildInClause(operatorHarnessWaitReasons);
const dispatchWaitClause = buildInClause([...operatorHarnessWaitReasons, "machine-dispatcher-not-configured"]);
export const packageAcceptanceTrigger = "package-acceptance";
const packageAcceptanceKeyPrefix = packageAcceptanceTrigger + ":";

class ForemanMailboxRejection extends Error {
  constructor(readonly reply: CtlResponse) { super("Foreman mailbox write rejected"); }
}

const json = (value: unknown): string => JSON.stringify(value ?? {});
const booleanValue = (value: unknown): boolean => value === true || value === 1 || value === "1";
const secretField = /(secret|token|password|api[_-]?key|authorization|cookie|local[_-]?folder|host[_-]?path)/i;
function redactStoredValue(value: unknown, key = ""): unknown {
  if (secretField.test(key)) return "[REDACTED]";
  if (typeof value === "string") return redactHumanActionText(value) ?? value;
  if (Array.isArray(value)) return value.map((item) => redactStoredValue(item));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, redactStoredValue(item, name)]));
  return value;
}
const parseJson = (value: unknown): Record<string, unknown> => {
  if (typeof value !== "string" || value.length === 0) return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch { return {}; }
};
const elapsedMilliseconds = (start: string | null | undefined, end: string): number => {
  const startMs = start ? Date.parse(start) : Number.NaN;
  const endMs = Date.parse(end);
  return Number.isFinite(startMs) && Number.isFinite(endMs) ? Math.max(0, endMs - startMs) : 0;
};

type ArtifactInput = Omit<Artifact, "id" | "createdAt">;
type UnitOutputs = { unitRunId: string; attempt: number; projectId?: string; refs: string[] };
const deliveryRecordId = (ref: string) => ref.replace(/^(?:artifact|record|material):\/\//, "");

// Each reference needs two bound parameters. Stay below SQLite's traditional limit per statement.
function* deliveryRefBatches(refs: string[]) {
  const unique = [...new Set(refs)];
  for (let start = 0; start < unique.length; start += 400) {
    const batch = unique.slice(start, start + 400);
    yield { batch, ids: buildInClause(batch.map(deliveryRecordId)), names: buildInClause(batch) };
  }
}
export type AsyncArtifactFileGrant = { position: number; digest: string; size: number };
type ConversionInput = Omit<BusinessConversion, "id" | "createdAt" | "updatedAt">;
export type AsyncUnitRunArtifact = ArtifactInput & { fileGrants?: readonly AsyncArtifactFileGrant[]; conversion?: Pick<ConversionInput, "kind" | "summary" | "inputs" | "producer" | "metadata"> };
type RunEdge = { source: string; target: string };
type ImprovementDraft = { businessSystemId: string; projectId?: string; sourceRunId?: string; artifactRefs?: string[]; materialRefs?: string[]; feedback: string; createdBy?: string };
export type RuntimeControlEffects = {
  dispatchRunIds: string[];
  interrupted: Array<{ runId: string; unitRunId: string; sessionId: string }>;
};
const runtimeField = (input: Record<string, unknown>, camel: string, snake: string) => {
  const value = input[camel] ?? input[snake];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
};
type GraphReleaseRow = { id: string; graph: string; base_graph: string; base_release_id: string | null; created_at: string; published_at: string | null; shadow_report?: string | null; offline_shadow?: string | null };
const graphRelease = (row: GraphReleaseRow) => ({
  id: row.id, graph: parseJson(row.graph), baseReleaseId: row.base_release_id,
  baseRevision: graphRevision(row.base_release_id, row.base_graph),
  status: row.published_at ? "published" as const : "draft" as const, createdAt: row.created_at, publishedAt: row.published_at,
  ...(row.shadow_report ? { shadow: JSON.parse(row.shadow_report) as BusinessGraphShadowReport } : {}),
  ...(row.offline_shadow ? { offlineShadow: JSON.parse(row.offline_shadow) as OfflineGraphEvidence } : {}),
});
export type AsyncHarnessProfile = Record<string, unknown> & { id: string; runtime: string; role: string; interface_type?: string; model?: string; base_url?: string; image?: string; image_origin?: "managed" | "pinned"; network?: string; harness_access?: "standard" | "full_container" };
type ForemanExecution = {
  origin?:HarnessOrigin;
  profile: AsyncHarnessProfile;
  credentialRef?: string;
  scopeKey: string;
  profileKey: string;
  resumeId?: string;
};
type UnitExecution = {
  origin?:HarnessOrigin;
  unit: BusinessUnit; profile?: AsyncHarnessProfile; credentialRef?: string;
  bindingFailure?: OperatorBindingFailure;
  bindingEvidence?: ReturnType<typeof dispatchBindingEvidence>;
  revision?: { id: string; summary: string; configuration: Record<string, unknown>; capabilities: Record<string, unknown> };
  resumeId?: string;
  checkpointEngine?: string;
};
type ProjectIntakeInput = { name: string; businessSystemId?: string; requirements?: string; repoUrl?: string; localFolder?: string; fileRef?: string; fileRefs?: string[]; uploaded?: ReadonlyMap<string, string>; authoredSource?: AuthoredProjectSnapshot };
const dueDelivery = "((status='queued' AND (next_attempt_at IS NULL OR next_attempt_at<=?)) OR (status='delivering' AND (claim_until IS NULL OR claim_until<=?)))";

function businessGraph(value: unknown) {
  const source = value && typeof value === "object" ? value as Record<string, unknown> : undefined;
  const architectureValue = source?.productionArchitecture ?? source?.production_architecture;
  const architecture = architectureValue && typeof architectureValue === "object" && typeof (architectureValue as any).systemId === "string"
    ? parseBusinessArchitecture(architectureValue, (architectureValue as any).systemId, { allowLegacy: true }) : undefined;
  if (architecture) {
    const graph = architectureGraph(architecture);
    return { nodes: new Set(graph.nodes.map((node) => String(node.id))), edges: graph.edges.flatMap((edge): RunEdge[] =>
      typeof edge.source === "string" && typeof edge.target === "string" ? [{ source: edge.source, target: edge.target }] : []) };
  }
  const graph = source?.graph && typeof source.graph === "object" ? source.graph as Record<string, unknown> : source;
  const nodes = Array.isArray(graph?.nodes) ? new Set(graph.nodes.flatMap((node) =>
    node && typeof node.id === "string" ? [node.id as string] : [])) : undefined;
  const edges = Array.isArray(graph?.edges) ? graph.edges.flatMap((edge): RunEdge[] =>
    typeof edge?.source === "string" && typeof edge?.target === "string"
      ? [{ source: edge.source, target: edge.target }] : []) : [];
  return { nodes, edges };
}

export { businessConversionIdentity };

function mergedConversionStatus(current: BusinessConversion["status"], incoming: BusinessConversion["status"]): BusinessConversion["status"] {
  const rank: Record<BusinessConversion["status"], number> = { planned: 0, running: 1, failed: 2, completed: 3 };
  return rank[incoming] > rank[current] ? incoming : current;
}

function providerErrorText(error: unknown): string {
  if (error instanceof Error) {
    const detail = "detail" in error && error.detail && typeof error.detail === "object" && "reason" in error.detail
      ? String(error.detail.reason)
      : "";
    return `${error.message} ${detail}`;
  }
  return String(error);
}

function isAlreadyApplied(error: unknown, kind: "column" | "index"): boolean {
  const message = providerErrorText(error);
  if (kind === "column") return /duplicate column|column .* already exists|duplicate field/i.test(message);
  return /duplicate key|duplicate.*index|already exists/i.test(message);
}

function splitSqlScript(script: string): string[] {
  const statements: string[] = [];
  let start = 0;
  let quote: string | undefined;
  for (let index = 0; index < script.length; index += 1) {
    const character = script[index];
    const next = script[index + 1];
    if (quote) {
      if (character === quote) {
        if (next === quote) index += 1;
        else quote = undefined;
      }
      continue;
    }
    if (character === "'" || character === '"' || character === "`") {
      quote = character;
      continue;
    }
    if (character === ";") {
      const statement = script.slice(start, index).trim();
      if (statement) statements.push(statement);
      start = index + 1;
    }
  }
  const tail = script.slice(start).trim();
  if (tail) statements.push(tail);
  return statements;
}

/**
 * Promise-only business repository used by Bun.SQL providers.
 *
 * The legacy `SqliteStore` remains available to the station compatibility
 * path. This repository deliberately has no sync query, statement or
 * transaction surface. A database supplied here must implement
 * `AsyncStateDatabase`, so PostgreSQL, MySQL and SQLite use identical code.
 */
type BusinessStoreOptions = {
  harnessHost?:HarnessHost;
  clock?: Clock;
  uuid?: () => string;
  graphShadowProvider?: GraphShadowProviderApproval;
  harnessDirectory?: {
    profiles: () => Promise<AsyncHarnessProfile[]>;
    secretRef: (id: string) => Promise<string | undefined>;
  };
};

// Keep the interpolated predicate on one SQL line so Bun.SQL SQLite reports the UPDATE count.
const visibleActionCard = "NOT EXISTS (SELECT 1 FROM business_recycle_bin AS recycle "
  + "WHERE recycle.business_system_id=human_action_cards.business_system_id) AND NOT EXISTS (SELECT 1 FROM projects AS project "
  + "JOIN business_recycle_bin AS recycle ON recycle.business_system_id=project.business_system_id "
  + "WHERE project.id=human_action_cards.project_id)";

const visibleDelivery = `NOT EXISTS (
  SELECT 1 FROM delivery_webhooks AS webhook JOIN business_recycle_bin AS recycle ON recycle.business_system_id=webhook.business_system_id
  WHERE webhook.id=deliveries.subscription_id
)`;

export class AsyncBusinessStore {
  readonly harnessHost?:HarnessHost;
  readonly clock: Clock;
  readonly uuid: () => string;
  private readonly eventListeners = new Set<(event: Event) => void | Promise<void>>();
  private readonly transactionEvents = new WeakMap<AsyncStateDatabase, Event[]>();

  private readonly graphShadowProvider?: GraphShadowProviderApproval;
  private readonly harnessDirectory?: BusinessStoreOptions["harnessDirectory"];
  private permissionGrantColumn: "grant" | "grant_json" = "grant_json";

  get db(){return this.connection;}
  private writeGuard?:WriteGuard;
  fenceWrites(guard:WriteGuard){
    if(this.writeGuard)throw new Error("Writer authority is already bound");
    this.writeGuard=guard;
    this.connection=fenceAsyncWrites(this.connection,guard);
  }
  constructor(private connection: AsyncStateDatabase, options: BusinessStoreOptions = {}) {
    this.harnessHost=options.harnessHost;
    this.graphShadowProvider = options.graphShadowProvider;
    this.harnessDirectory = options.harnessDirectory;
    this.clock = options.clock ?? new SystemClock();
    this.uuid = options.uuid ?? randomUuid;
  }

  static async open(db: AsyncStateDatabase, options: BusinessStoreOptions = {}): Promise<AsyncBusinessStore> {
    const store = new AsyncBusinessStore(db, options);
    await store.init();
    return store;
  }

  timestamp(): string { return this.clock.now().toISOString(); }
  onEvent(listener: (event: Event) => void | Promise<void>): () => void { this.eventListeners.add(listener); return () => this.eventListeners.delete(listener); }

  private async atomic<T>(work: (database: AsyncStateDatabase) => Promise<T>): Promise<T> {
    const events: Event[] = [];
    const value = await this.db.transaction(async (database) => {
      const parent = this.transactionEvents.get(database);
      this.transactionEvents.set(database, events);
      try {
        const value = await work(database);
        if (parent) parent.push(...events);
        if (parent) events.length = 0;
        return value;
      } finally {
        if (parent) this.transactionEvents.set(database, parent);
        else this.transactionEvents.delete(database);
      }
    });
    for (const event of events) this.notifyEvent(event);
    return value;
  }

  private notifyEvent(event: Event): void {
    for (const listener of this.eventListeners) queueMicrotask(() => { void Promise.resolve(listener(event)).catch(() => {}); });
  }

  async checkReadiness(): Promise<void> {
    await this.db.query("SELECT 1").get();
  }

  async init(): Promise<void> {
    const schema = `
      CREATE TABLE IF NOT EXISTS business_systems (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT, status TEXT NOT NULL,
        metadata TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      ${factoryLinksSchema}
      ${businessRecycleSchema}
      ${foremanPlansSchema}
      ${foremanSessionsSchema}
      ${productionHistorySchema}
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY, business_system_id TEXT, name TEXT NOT NULL,
        metadata TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS foreman_source_grants (
        source_id VARCHAR(191) PRIMARY KEY, project_id VARCHAR(191) NOT NULL, digest VARCHAR(80) NOT NULL
      );
      CREATE TABLE IF NOT EXISTS project_sources (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL, kind TEXT NOT NULL,
        repo_url TEXT, file_ref TEXT, local_folder TEXT, metadata TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS production_operator_reviews (
        id TEXT PRIMARY KEY,business_system_id TEXT NOT NULL,project_id TEXT NOT NULL,stage_key TEXT NOT NULL,
        origin_id TEXT NOT NULL,review_id TEXT NOT NULL,returned_at TEXT
      );
      CREATE TABLE IF NOT EXISTS production_operator_reservations (
        id TEXT PRIMARY KEY,business_system_id TEXT NOT NULL,stage_key TEXT NOT NULL,
        unit_id TEXT NOT NULL,project_id TEXT NOT NULL,name TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS business_units (
        id TEXT PRIMARY KEY, business_system_id TEXT NOT NULL, project_id TEXT,
        kind TEXT NOT NULL, name TEXT NOT NULL, harness_runtime TEXT, profile_id TEXT, model TEXT,
        machine_ref TEXT, status TEXT NOT NULL, metadata TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      ${authoredMachineStateSchema}
      ${machineDevelopmentSchema}
      ${archiveInstallationSchema}
      ${archivePublicationSchema}
      CREATE TABLE IF NOT EXISTS business_graph_releases (
        id TEXT PRIMARY KEY, business_system_id TEXT NOT NULL, graph TEXT NOT NULL,
        base_graph TEXT NOT NULL, base_release_id TEXT, created_at TEXT NOT NULL, published_at TEXT
      );
      CREATE INDEX IF NOT EXISTS async_graph_release_system ON business_graph_releases(business_system_id,created_at,id);
      ${graphShadowDeclarations};
      CREATE TABLE IF NOT EXISTS artifacts (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL, source_id TEXT, kind TEXT NOT NULL,
        ref TEXT NOT NULL, metadata TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS artifacts_project_created ON artifacts(project_id,created_at,id);
      CREATE TABLE IF NOT EXISTS ingress_routes (
        id TEXT PRIMARY KEY, business_system_id TEXT NOT NULL, project_id TEXT NOT NULL,
        route TEXT NOT NULL, source_kind TEXT NOT NULL, target_line TEXT, input_port TEXT,
        auth_kind TEXT NOT NULL, secret_ref TEXT NOT NULL, auth_header TEXT,
        body_limit INTEGER NOT NULL DEFAULT 5242880, rate_limit INTEGER NOT NULL DEFAULT 60,
        replay_window_s INTEGER NOT NULL DEFAULT 300, enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        UNIQUE(business_system_id, route)
      );
      CREATE TABLE IF NOT EXISTS ingress_requests (
        id TEXT PRIMARY KEY, route_id TEXT NOT NULL, business_system_id TEXT NOT NULL,
        project_id TEXT NOT NULL, external_id TEXT, idempotency_key TEXT,
        status TEXT NOT NULL, material_ref TEXT, run_id TEXT, content_type TEXT,
        body_digest TEXT, body_size INTEGER NOT NULL DEFAULT 0, error TEXT, target_binding TEXT,
        received_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        UNIQUE(route_id, idempotency_key), UNIQUE(route_id, external_id)
      );
      CREATE TABLE IF NOT EXISTS ingress_replays (
        route_id TEXT NOT NULL, nonce TEXT NOT NULL, observed_at TEXT NOT NULL,
        PRIMARY KEY(route_id, nonce)
      );
      CREATE INDEX IF NOT EXISTS async_ingress_system ON ingress_requests(business_system_id, received_at, id);
      CREATE INDEX IF NOT EXISTS ingress_route_window ON ingress_requests(route_id, received_at);
      CREATE TABLE IF NOT EXISTS artifact_file_grants (
        artifact_id TEXT NOT NULL, position INTEGER NOT NULL, digest TEXT NOT NULL, size INTEGER NOT NULL,
        PRIMARY KEY (artifact_id, position)
      );
      CREATE TABLE IF NOT EXISTS business_runs (
        id TEXT PRIMARY KEY, business_system_id TEXT NOT NULL, status TEXT NOT NULL,
        trigger TEXT NOT NULL, metadata TEXT NOT NULL DEFAULT '{}', external_id TEXT,
        idempotency_key TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        UNIQUE(business_system_id, external_id), UNIQUE(business_system_id, idempotency_key)
      );
      CREATE TABLE IF NOT EXISTS unit_runs (
        id TEXT PRIMARY KEY, run_id TEXT NOT NULL, unit_id TEXT NOT NULL, status TEXT NOT NULL,
        attempt INTEGER NOT NULL DEFAULT 1, session_id TEXT, inputs TEXT NOT NULL DEFAULT '[]', outputs TEXT NOT NULL DEFAULT '[]', error TEXT,
        coordination_id TEXT, context_ref TEXT, production_contract TEXT, production_receipt TEXT,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(run_id, unit_id)
      );
      CREATE INDEX IF NOT EXISTS business_runs_system ON business_runs(business_system_id,created_at,id);
      CREATE INDEX IF NOT EXISTS unit_runs_activity ON unit_runs(status,run_id,unit_id);
      ${providerRunPlansSchema}
      ${factoryRunSchema}
      ${factoryRunInputSchema}
      ${foremanExperienceSchema}
      CREATE TABLE IF NOT EXISTS async_unit_execution (
        unit_run_id TEXT PRIMARY KEY, binding TEXT NOT NULL, official_session_id TEXT, checkpoint_engine VARCHAR(64)
      );
      CREATE TABLE IF NOT EXISTS async_unit_checkpoint_handoff (
        unit_run_id TEXT PRIMARY KEY, state TEXT NOT NULL
      );
      ${operatorFaultSchema}
      ${productionDeliverySchema}
      ${operatorSkillSchema}
      ${foremanPatrolSchema}
      CREATE TABLE IF NOT EXISTS async_harness_cost_receipts (
        invocation_id VARCHAR(64) PRIMARY KEY, role VARCHAR(16) NOT NULL, owner_id VARCHAR(255) NOT NULL,
        source VARCHAR(32) NOT NULL, official_session_id VARCHAR(128) NOT NULL,
        amount_microusd BIGINT NOT NULL, created_at VARCHAR(64) NOT NULL
      );
      CREATE TABLE IF NOT EXISTS unit_secret_requests (
        unit_run_id TEXT NOT NULL, request_id TEXT NOT NULL, PRIMARY KEY (unit_run_id, request_id)
      );
      CREATE INDEX IF NOT EXISTS unit_secret_by_request ON unit_secret_requests(request_id);
      ${browserAuthorizationSchema}
      ${businessResourceGrantSchema}
      CREATE TABLE IF NOT EXISTS business_conversions (
        id TEXT PRIMARY KEY, business_system_id TEXT NOT NULL, kind TEXT NOT NULL, summary TEXT NOT NULL,
        status TEXT NOT NULL, inputs TEXT NOT NULL DEFAULT '[]', outputs TEXT NOT NULL DEFAULT '[]', producer TEXT,
        metadata TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL, updated_at TEXT NOT NULL, identity_digest TEXT
      );
      CREATE TABLE IF NOT EXISTS secret_requests (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL, name TEXT NOT NULL, vault_ref TEXT NOT NULL,
        status TEXT NOT NULL, metadata TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS human_action_cards (
        id TEXT PRIMARY KEY, correlation_id TEXT, kind TEXT NOT NULL, status TEXT NOT NULL,
        business_system_id TEXT, project_id TEXT, source_ref TEXT,
        title TEXT NOT NULL, summary TEXT NOT NULL, detail TEXT,
        payload TEXT NOT NULL DEFAULT '{}', answer_schema TEXT NOT NULL DEFAULT '{}',
        idempotency_key TEXT NOT NULL UNIQUE, claim_token TEXT, claimed_by TEXT,
        answer TEXT, answered_by TEXT, expires_at TEXT, claim_expires_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS human_action_cards_status ON human_action_cards(status, created_at, id);
      CREATE TABLE IF NOT EXISTS human_action_answers (
        id TEXT PRIMARY KEY, card_id TEXT NOT NULL, claim_token TEXT NOT NULL,
        answer TEXT NOT NULL, answered_by TEXT NOT NULL, created_at TEXT NOT NULL,
        UNIQUE(card_id, claim_token)
      );
      CREATE TABLE IF NOT EXISTS validator_runs (
        id TEXT PRIMARY KEY, validator_id TEXT NOT NULL, request_id TEXT NOT NULL,
        card_id TEXT, status TEXT NOT NULL, verification_digest TEXT, reason TEXT,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS validator_runs_request ON validator_runs(request_id, created_at, id);
      CREATE TABLE IF NOT EXISTS business_talk_messages (
        id TEXT PRIMARY KEY, role TEXT NOT NULL, body TEXT NOT NULL,
        metadata TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS async_foreman_run_results (
        run_id VARCHAR(128) PRIMARY KEY, source_inbox_id VARCHAR(128) NOT NULL,
        project_id VARCHAR(128), result_seq BIGINT, result_status VARCHAR(128),
        result_inbox_id VARCHAR(128) UNIQUE
      );
      CREATE INDEX IF NOT EXISTS async_foreman_pending_run_results ON async_foreman_run_results(result_inbox_id,result_seq);
      CREATE TABLE IF NOT EXISTS foreman_mailbox_receipts (
        message_id TEXT NOT NULL, request_id TEXT NOT NULL, digest TEXT NOT NULL, reply TEXT NOT NULL,
        PRIMARY KEY(message_id, request_id)
      );
      CREATE TABLE IF NOT EXISTS foreman_outbox (
        id TEXT PRIMARY KEY, message_id TEXT NOT NULL, text TEXT NOT NULL,
        status TEXT NOT NULL, created_at TEXT NOT NULL, queued_at TEXT,
        claimed_at TEXT, started_at TEXT, last_event_at TEXT, completed_at TEXT,
        elapsed_ms INTEGER, business_status TEXT, business_reason TEXT,
        queue_seq INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS async_foreman_execution (
        inbox_id VARCHAR(128) PRIMARY KEY, scope_key VARCHAR(64) NOT NULL, profile_key VARCHAR(64) NOT NULL,
        binding TEXT NOT NULL, official_session_id TEXT
      );
      CREATE TABLE IF NOT EXISTS async_foreman_sessions (
        scope_key VARCHAR(64) PRIMARY KEY, inbox_id VARCHAR(128), profile_key VARCHAR(64), official_session_id TEXT, source_inbox_id VARCHAR(128)
      );
      CREATE TABLE IF NOT EXISTS business_events (
        seq BIGINT PRIMARY KEY, id TEXT NOT NULL UNIQUE,
        type TEXT NOT NULL, data TEXT NOT NULL, created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS business_sequences (
        name TEXT PRIMARY KEY, value BIGINT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS improvement_requests (
        id TEXT PRIMARY KEY, business_system_id TEXT NOT NULL, project_id TEXT, source_run_id TEXT,
        artifact_refs TEXT NOT NULL DEFAULT '[]', material_refs TEXT NOT NULL DEFAULT '[]', feedback TEXT NOT NULL,
        decision TEXT, target_run_id TEXT, status TEXT NOT NULL, created_by TEXT NOT NULL,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS runtime_revisions (
        id TEXT PRIMARY KEY, business_system_id TEXT NOT NULL, target_kind TEXT NOT NULL, target_id TEXT NOT NULL,
        parent_revision_id TEXT, capabilities TEXT NOT NULL DEFAULT '{}', configuration TEXT NOT NULL DEFAULT '{}',
        patch_summary TEXT NOT NULL, patch_digest TEXT, created_by TEXT NOT NULL, status TEXT NOT NULL,
        created_at TEXT NOT NULL, activated_at TEXT
      );
      CREATE TABLE IF NOT EXISTS runtime_control_requests (
        id TEXT PRIMARY KEY, business_system_id TEXT NOT NULL, target_kind TEXT NOT NULL, target_id TEXT NOT NULL,
        revision_id TEXT, kind TEXT NOT NULL, scope TEXT NOT NULL, reason TEXT NOT NULL, status TEXT NOT NULL,
        created_by TEXT NOT NULL, created_at TEXT NOT NULL, applied_at TEXT
      );
      CREATE TABLE IF NOT EXISTS runtime_permission_grants (
        id TEXT PRIMARY KEY, signal_id ${this.dbDialect === "mysql" ? "VARCHAR(128)" : "TEXT"} NOT NULL, revision_id TEXT NOT NULL, control_id TEXT NOT NULL UNIQUE,
        business_system_id TEXT NOT NULL, target_id TEXT NOT NULL, unit_run_id TEXT NOT NULL,
        grant_json ${this.dbDialect === "mysql" ? "LONGTEXT" : "TEXT"} NOT NULL, grant_digest TEXT NOT NULL, reason TEXT NOT NULL, created_by TEXT NOT NULL, created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS operator_foreman_signals (
        attempt INTEGER,
        id TEXT PRIMARY KEY, run_id TEXT NOT NULL, unit_run_id TEXT NOT NULL, unit_id TEXT NOT NULL,
        business_system_id TEXT NOT NULL, project_id TEXT, kind TEXT NOT NULL, severity TEXT NOT NULL,
        summary TEXT NOT NULL, detail TEXT, required_resource TEXT, requested_action TEXT,
        permission_request TEXT, refs TEXT NOT NULL DEFAULT '[]', source TEXT NOT NULL, requires_action INTEGER NOT NULL DEFAULT 1,
        dedupe_key TEXT NOT NULL UNIQUE, status TEXT NOT NULL, foreman_inbox_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS action_requests (
        id TEXT PRIMARY KEY, correlation_id TEXT, source TEXT NOT NULL, source_id TEXT NOT NULL,
        run_id TEXT, unit_run_id TEXT, foreman_inbox_id TEXT, kind TEXT NOT NULL,
        summary TEXT NOT NULL, payload TEXT NOT NULL DEFAULT '{}', status TEXT NOT NULL,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        UNIQUE(source, source_id)
      );
      CREATE TABLE IF NOT EXISTS action_receipts (
        id TEXT PRIMARY KEY, correlation_id TEXT, action_id TEXT NOT NULL UNIQUE, outcome TEXT NOT NULL,
        result TEXT NOT NULL DEFAULT '{}', reason TEXT, created_at TEXT NOT NULL
      );
      ${providerProfilesSchema}
      CREATE TABLE IF NOT EXISTS delivery_webhooks (
        id TEXT PRIMARY KEY, business_system_id TEXT NOT NULL, project_id TEXT,
        target_url TEXT NOT NULL, event_types TEXT NOT NULL, secret_ref TEXT NOT NULL,
        auth_kind TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
        max_attempts INTEGER NOT NULL DEFAULT 5, backoff_seconds INTEGER NOT NULL DEFAULT 30,
        timeout_seconds INTEGER NOT NULL DEFAULT 15, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS deliveries (
        id TEXT PRIMARY KEY, subscription_id TEXT NOT NULL, event_id TEXT NOT NULL,
        event_type TEXT NOT NULL, payload TEXT NOT NULL, status TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0, next_attempt_at TEXT, last_error TEXT,
        response_status INTEGER, response_summary TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        UNIQUE(subscription_id, event_id)
      );
      CREATE TABLE IF NOT EXISTS platform_kv (
        key TEXT PRIMARY KEY, value TEXT NOT NULL DEFAULT '{}', updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS foreman_outbox_queue ON foreman_outbox(status, queue_seq, id);
      CREATE INDEX IF NOT EXISTS async_talk_history ON business_talk_messages(created_at,id);
      CREATE INDEX IF NOT EXISTS async_improvement_system ON improvement_requests(business_system_id,created_at,id);
      CREATE INDEX IF NOT EXISTS async_improvement_target_run ON improvement_requests(target_run_id${this.dbDialect === "mysql" ? "(128)" : ""});
      CREATE INDEX IF NOT EXISTS async_revision_target ON runtime_revisions(business_system_id,target_kind,target_id,created_at,id);
      CREATE INDEX IF NOT EXISTS async_signal_system ON operator_foreman_signals(business_system_id,created_at,id);
      CREATE INDEX IF NOT EXISTS action_requests_status ON action_requests(status,created_at,id);
      CREATE INDEX IF NOT EXISTS action_requests_unit ON action_requests(unit_run_id,updated_at,id);
      CREATE INDEX IF NOT EXISTS async_delivery_webhook_system ON delivery_webhooks(business_system_id,created_at,id);
      CREATE INDEX IF NOT EXISTS async_delivery_subscription ON deliveries(subscription_id,created_at,id);
    `;
    const schemaSql = this.dbDialect === "mysql"
      ? schema
        .replace(/\bTEXT\b/g, "LONGTEXT")
        .replace(/\b(id|business_system_id|project_id|route_id|external_id|idempotency_key|dedupe_key|unit_id|unit_run_id|request_id|run_id|target_run_id|artifact_id|digest|identity_digest|source_key|legacy_id|message_id|target_id|revision_id|control_id|action_id|nonce|route|status|created_at|updated_at|received_at|queued_at|type|kind|name|target_kind|scope|role|runtime|business_status|event_id|subscription_id|card_id|claim_token|source|source_id|key)\s+LONGTEXT\b/g, "$1 VARCHAR(255)")
        .replace(/VARCHAR\(255\)/g, "VARCHAR(128)")
        .replace(/\btrigger\s+LONGTEXT\b/g, "`trigger` LONGTEXT")
        .replace(/LONGTEXT NOT NULL DEFAULT '[^']*'/g, "LONGTEXT NOT NULL")
        .replace(/CREATE INDEX IF NOT EXISTS /g, "CREATE INDEX ")
      : schema;
    for (const statement of splitSqlScript(schemaSql)) {
      try {
        await this.db.exec(statement);
      } catch (error) {
        // MySQL has no portable CREATE INDEX IF NOT EXISTS syntax. The
        // schema is intentionally repeatable, so an existing index is a
        // successful migration outcome for that dialect.
        const message = error instanceof Error
          ? `${error.message} ${"detail" in error && error.detail && typeof error.detail === "object" && "reason" in error.detail ? String(error.detail.reason) : ""}`
          : String(error);
        if (this.dbDialect !== "mysql" || !/^CREATE INDEX /i.test(statement) || !/duplicate|already exists/i.test(message)) throw error;
      }
    }
    const upgradingDelivery = !(await asyncTableColumns(this.db, "unit_runs")).has("production_contract");
    const legacyColumnType = this.dbDialect === "mysql" ? "VARCHAR(128)" : "TEXT";
    for (const statement of [
      "ALTER TABLE business_graph_releases ADD COLUMN shadow_report TEXT",
      `ALTER TABLE business_graph_releases ADD COLUMN offline_shadow ${this.dbDialect === "mysql" ? "LONGTEXT" : "TEXT"}`,
      `ALTER TABLE unit_runs ADD COLUMN waiting_foreman_id ${legacyColumnType}`,
      "ALTER TABLE unit_runs ADD COLUMN attempt INTEGER NOT NULL DEFAULT 1",
      `ALTER TABLE unit_runs ADD COLUMN accepted_output_contract ${this.dbDialect === "mysql" ? "LONGTEXT" : "TEXT"}`,
      `ALTER TABLE unit_runs ADD COLUMN production_contract ${this.dbDialect === "mysql" ? "LONGTEXT" : "TEXT"}`,
      `ALTER TABLE unit_runs ADD COLUMN production_receipt ${this.dbDialect === "mysql" ? "LONGTEXT" : "TEXT"}`,
      `ALTER TABLE unit_runs ADD COLUMN coordination_id ${legacyColumnType}`,
      `ALTER TABLE unit_runs ADD COLUMN context_ref ${this.dbDialect === "mysql" ? "LONGTEXT" : "TEXT"}`,
      "ALTER TABLE async_unit_execution ADD COLUMN checkpoint_engine VARCHAR(64)",
      `ALTER TABLE business_runs ADD COLUMN external_id ${legacyColumnType}`,
      `ALTER TABLE business_runs ADD COLUMN idempotency_key ${legacyColumnType}`,
      "ALTER TABLE async_foreman_sessions ADD COLUMN source_inbox_id VARCHAR(128)",
      "ALTER TABLE operator_foreman_signals ADD COLUMN attempt INTEGER",
      `ALTER TABLE operator_foreman_signals ADD COLUMN dedupe_key ${legacyColumnType}`,
      `ALTER TABLE operator_foreman_signals ADD COLUMN foreman_inbox_id ${legacyColumnType}`,
      `ALTER TABLE operator_foreman_signals ADD COLUMN permission_request ${this.dbDialect === "mysql" ? "LONGTEXT" : "TEXT"}`,
      "ALTER TABLE operator_foreman_signals ADD COLUMN updated_at TEXT",
      `ALTER TABLE business_conversions ADD COLUMN identity_digest ${this.dbDialect === "mysql" ? "VARCHAR(128)" : "TEXT"}`,
      `ALTER TABLE foreman_outbox ADD COLUMN claim_token ${legacyColumnType}`,
      "ALTER TABLE foreman_outbox ADD COLUMN conversation_id VARCHAR(128)",
      `ALTER TABLE ingress_routes ADD COLUMN input_port ${legacyColumnType}`,
      `ALTER TABLE ingress_requests ADD COLUMN target_binding ${this.dbDialect === "mysql" ? "LONGTEXT" : "TEXT"}`,
      `ALTER TABLE human_action_cards ADD COLUMN correlation_id ${legacyColumnType}`,
      `ALTER TABLE human_action_cards ADD COLUMN expires_at ${legacyColumnType}`,
      `ALTER TABLE human_action_cards ADD COLUMN claim_expires_at ${legacyColumnType}`,
      `ALTER TABLE action_requests ADD COLUMN correlation_id ${legacyColumnType}`,
      `ALTER TABLE action_receipts ADD COLUMN correlation_id ${legacyColumnType}`,
      `ALTER TABLE async_harness_profiles ADD COLUMN interface_type ${this.dbDialect === "mysql" ? "VARCHAR(32)" : "TEXT"} NOT NULL DEFAULT 'openai'`,
      "ALTER TABLE async_harness_profiles ADD COLUMN image_origin VARCHAR(16)",
      `ALTER TABLE async_harness_profiles ADD COLUMN harness_access ${this.dbDialect === "mysql" ? "VARCHAR(32)" : "TEXT"} NOT NULL DEFAULT 'standard'`,
      `ALTER TABLE business_units ADD COLUMN profile_id ${legacyColumnType}`,
    ]) {
      try { await this.db.exec(statement); }
      catch (error) {
        if (!isAlreadyApplied(error, "column")) throw error;
      }
    }
    await this.db.query("UPDATE async_harness_profiles SET interface_type='anthropic' WHERE (runtime='claude-code' OR runtime LIKE '%claude%') AND (interface_type IS NULL OR interface_type='openai')").run();
    await this.db.query("UPDATE async_harness_profiles SET interface_type='gemini' WHERE (runtime='antigravity-cli' OR runtime LIKE '%gemini%') AND (interface_type IS NULL OR interface_type='openai')").run();
    // The signal wake-up columns were added after the initial async schema.
    // Backfill deterministic keys before adding the uniqueness boundary so an
    // upgraded local database remains replay-safe.
    const legacySignals = await this.db.query<{ id: string; run_id: string; unit_run_id: string; kind: string; summary: string; dedupe_key?: string; updated_at?: string; created_at: string }>(
      "SELECT id,run_id,unit_run_id,kind,summary,dedupe_key,updated_at,created_at FROM operator_foreman_signals",
    ).all();
    for (const row of legacySignals) {
      if (!row.dedupe_key) {
        const key = `${row.run_id}:${row.unit_run_id}:${row.kind}:${row.summary}:${row.id}`;
        await this.db.query("UPDATE operator_foreman_signals SET dedupe_key=?,updated_at=COALESCE(updated_at,?) WHERE id=?").run(key, row.created_at, row.id);
      } else if (!row.updated_at) {
        await this.db.query("UPDATE operator_foreman_signals SET updated_at=? WHERE id=?").run(row.created_at, row.id);
      }
    }
    const upgradeConversions = async (db: AsyncStateDatabase) => {
      const { duplicates, updates } = planConversionUpgrade(await db.query<ConversionIdentityRow>(conversionRowsById).all());
      for (const id of duplicates) await db.query("DELETE FROM business_conversions WHERE id=?").run(id);
      for (const { id, digest } of updates) await db.query("UPDATE business_conversions SET identity_digest=? WHERE id=?").run(digest, id);
      try {
        await db.exec(this.dbDialect === "mysql" ? uniqueConversionIndex.replace(" IF NOT EXISTS", "") : uniqueConversionIndex);
      } catch (error) {
        if (!isAlreadyApplied(error, "index")) throw error;
      }
    };
    if (this.dbDialect === "sqlite") {
      await this.db.exec("CREATE INDEX IF NOT EXISTS unit_runs_run ON unit_runs(run_id,status,created_at,id)");
      for (const statement of sqliteBusinessIndexes) await this.db.exec(statement);
      for (let attempt = 0; await this.db.query(sqliteConversionsNeedUpgrade).get(); attempt++) {
        // Two controllers can open the same file. Avoid upgrading a shared
        // read lock: acquire the writer before reading the rows to migrate.
        try {
          if (!await this.db.query("SELECT 1 FROM business_conversions LIMIT 1").get()) await this.db.exec(uniqueConversionIndex);
          else await this.db.transaction(async db => {
            await db.exec("UPDATE business_conversions SET identity_digest=identity_digest WHERE 0");
            if (await db.query(sqliteConversionsNeedUpgrade).get()) await upgradeConversions(db);
          });
          break;
        } catch (error) {
          if (attempt >= 6 || !/database is locked/i.test(providerErrorText(error))) throw error;
          await new Promise<void>(resolve => setTimeout(resolve, 10 * 2 ** attempt));
        }
      }
    } else {
      await upgradeConversions(this.db);
    }
    try {
      const index = "CREATE UNIQUE INDEX IF NOT EXISTS async_signal_dedupe ON operator_foreman_signals(dedupe_key)";
      await this.db.exec(this.dbDialect === "mysql" ? index.replace(" IF NOT EXISTS", "") : index);
    } catch (error) {
      if (!isAlreadyApplied(error, "index")) throw error;
    }
    try {
      const index = "CREATE UNIQUE INDEX IF NOT EXISTS async_permission_grant_signal ON runtime_permission_grants(signal_id)";
      await this.db.exec(this.dbDialect === "mysql" ? index.replace(" IF NOT EXISTS", "") : index);
    } catch (error) {
      if (!isAlreadyApplied(error, "index")) throw error;
    }
    for (const statement of [
      foremanSessionIndex,
      "CREATE UNIQUE INDEX IF NOT EXISTS business_runs_external_id ON business_runs(business_system_id,external_id)",
      "CREATE UNIQUE INDEX IF NOT EXISTS business_runs_idempotency_key ON business_runs(business_system_id,idempotency_key)",
    ]) {
      try { await this.db.exec(this.dbDialect === "mysql" ? statement.replace(" IF NOT EXISTS", "") : statement); }
      catch (error) {
        if (!isAlreadyApplied(error, "index")) throw error;
      }
    }
    for (const name of ["business_events", "foreman_outbox", "factory_links"] as const) {
      await this.db.query(insertIgnore(this.dbDialect, "business_sequences", ["name", "value"], ["name"], ["?", "?"])).run(name, 0);
    }
    if (this.dbDialect === "sqlite" && !(await asyncTableColumns(this.db, "runtime_permission_grants")).has("grant_json")) {
      this.permissionGrantColumn = "grant";
    }
    await this.ensureDeliverySchema();
    if (this.dbDialect === "sqlite") {
      for (const statement of sqliteEventIndexes) await this.db.exec(statement);
    }
    if (upgradingDelivery) await restoreAsyncDeliveryHistory(this.db);
  }

  private businessSystemFromRow(row: any): BusinessSystem {
    const metadata = parseJson(row.metadata);
    const value = { id: row.id, name: row.name, description: row.description ?? undefined, status: row.status,
      metadata, createdAt: row.created_at, updatedAt: row.updated_at } as BusinessSystem;
    const architecture = readBusinessArchitecture(value);
    if (architecture && !activeGraphReleaseId(metadata, architecture)) delete metadata.graphReleaseId;
    return architecture ? { ...value, productionArchitecture: architecture } : value;
  }

  private businessUnitFromRow(row: any): BusinessUnit {
    const metadata = parseJson(row.metadata);
    const productionUnit = metadata.productionUnit && typeof metadata.productionUnit === "object"
      ? metadata.productionUnit as BusinessUnit["productionUnit"] : undefined;
    return { id: row.id, businessSystemId: row.business_system_id, projectId: row.project_id ?? undefined,
      kind: row.kind, name: row.name, harnessRuntime: row.harness_runtime ?? undefined, profileId: row.profile_id ?? undefined,
      model: row.model ?? undefined, machineRef: row.machine_ref ?? undefined, status: row.status, metadata,
      createdAt: row.created_at, updatedAt: row.updated_at, ...(productionUnit ? { productionUnit } : {}) };
  }

  private ingressRouteFromRow(row: any): IngressRoute {
    return { id: row.id, businessSystemId: row.business_system_id, projectId: row.project_id, route: row.route,
      sourceKind: row.source_kind, targetLine: row.target_line ?? undefined, inputPort: row.input_port ?? undefined, authKind: row.auth_kind,
      secretRef: row.secret_ref, authHeader: row.auth_header ?? undefined, bodyLimit: Number(row.body_limit),
      rateLimit: Number(row.rate_limit), replayWindowSeconds: Number(row.replay_window_s), enabled: booleanValue(row.enabled),
      createdAt: row.created_at, updatedAt: row.updated_at };
  }

  private ingressRequestFromRow(row: any): IngressRequest {
    const target = parseJson(row.target_binding);
    return { id: row.id, routeId: row.route_id, businessSystemId: row.business_system_id, projectId: row.project_id,
      externalId: row.external_id ?? undefined, idempotencyKey: row.idempotency_key ?? undefined, status: row.status,
      materialRef: row.material_ref ?? undefined, runId: row.run_id ?? undefined, contentType: row.content_type ?? undefined,
      bodyDigest: row.body_digest ?? undefined, bodySize: Number(row.body_size ?? 0), error: row.error ?? undefined,
      ...(typeof target.route === "string" ? { targetBinding: target as IngressTargetBinding } : {}),
      receivedAt: row.received_at, updatedAt: row.updated_at };
  }

  private projectFromRow(row: any): Project {
    return { id: row.id, businessSystemId: row.business_system_id ?? undefined, name: row.name,
      metadata: parseJson(row.metadata), createdAt: row.created_at, updatedAt: row.updated_at,
      sources: [], secretRequests: [] };
  }

  private envelopeFromRow(row: any): ForemanEnvelope {
    return { id: row.id, messageId: row.message_id, text: row.text, status: row.status,
      createdAt: row.created_at, queuedAt: row.queued_at ?? undefined, claimedAt: row.claimed_at ?? undefined,
      startedAt: row.started_at ?? undefined, lastEventAt: row.last_event_at ?? undefined,
      completedAt: row.completed_at ?? undefined, elapsedMs: row.elapsed_ms ?? undefined,
      businessStatus: row.business_status ?? "not_started", businessReason: row.business_reason ?? undefined };
  }

  async listBusinessSystems(includeRecycled = false): Promise<BusinessSystem[]> {
    const rows = await this.db.query(`SELECT * FROM business_systems WHERE (?=1 OR NOT EXISTS (
      SELECT 1 FROM business_recycle_bin AS recycle WHERE recycle.business_system_id=business_systems.id))
      ORDER BY created_at`).all(Number(includeRecycled));
    return this.verifyGraphPublications(this.db, rows.map((row) => this.businessSystemFromRow(row)));
  }

  private async verifyGraphPublications(db: AsyncStateDatabase, systems: BusinessSystem[]) {
    for (const check of graphPublicationChecks(systems)) {
      check.verify(await db.query<PublishedGraph>(check.sql).all(...check.params));
    }
    return systems;
  }

  async listFactoryLinks(sourceSystemId?: string): Promise<FactoryLink[]> {
    const { sql, params } = factoryLinksQuery(sourceSystemId);
    return (await this.db.query<FactoryLinkRow>(sql).all(...params)).map(factoryLinkFromRow);
  }

  async mutateFactoryLink(link: FactoryLink, connect: boolean): Promise<FactoryLinkMutation> {
    return this.atomic(async (db): Promise<FactoryLinkMutation> => {
      const { sourceSystemId, targetSystemId } = link;
      for (const systemId of [sourceSystemId, targetSystemId].sort()) {
        if (!await this.lockAvailableBusinessSystem(db, systemId)) return { code: "FACTORY_LINK_SYSTEM_NOT_FOUND" };
      }
      await db.query("UPDATE business_sequences SET value=value WHERE name='factory_links'").run();
      const queries = lockedFactoryLinksQueries(this.dbDialect);
      const exists = await db.query(queries.find).get(sourceSystemId, targetSystemId);
      if (Boolean(exists) === connect) return { changed: false };
      if (connect) {
        const rows = await db.query<FactoryLinkRow>(queries.list).all();
        const problem = factoryLinkProblem(link, rows.map(factoryLinkFromRow));
        if (problem) return { code: problem };
        await db.query("INSERT INTO factory_links(source_system_id,target_system_id) VALUES (?,?)").run(sourceSystemId, targetSystemId);
      } else {
        await db.query("DELETE FROM factory_links WHERE source_system_id=? AND target_system_id=?").run(sourceSystemId, targetSystemId);
      }
      const event = await this.appendEventWith(db, connect ? "factory.link.connected" : "factory.link.disconnected", link);
      return { changed: true, event };
    });
  }

  async getBusinessSystem(id: string): Promise<BusinessSystem | undefined> {
    const row = await this.db.query(`SELECT * FROM business_systems WHERE id=? AND NOT EXISTS (
      SELECT 1 FROM business_recycle_bin AS recycle WHERE recycle.business_system_id=business_systems.id)`).get(id);
    return row ? (await this.verifyGraphPublications(this.db, [this.businessSystemFromRow(row)]))[0] : undefined;
  }

  private async lockAvailableBusinessSystem(database: AsyncStateDatabase, id: string): Promise<BusinessSystem | undefined> {
    if (this.dbDialect === "sqlite") await database.query("UPDATE business_systems SET updated_at=updated_at WHERE id=?").run(id);
    const lock = this.dbDialect === "sqlite" ? "" : " FOR UPDATE";
    const systemQuery = "SELECT * FROM business_systems WHERE id=?" + lock;
    const recycleQuery = "SELECT 1 FROM business_recycle_bin WHERE business_system_id=?" + lock;
    const row = await database.query(systemQuery).get(id);
    if (!row || row.status === "archived" && await database.query(recycleQuery).get(id)) return undefined;
    return (await this.verifyGraphPublications(database, [this.businessSystemFromRow(row)]))[0];
  }

  private async requireAvailableBusinessSystem(database: AsyncStateDatabase, id: string): Promise<void> {
    if (!await this.lockAvailableBusinessSystem(database, id)) {
      throw new FactoryError("BUSINESS_SYSTEM_NOT_FOUND", "business system was not found");
    }
  }

  async applyProductionSetup(request: SetupRequest) {
    return this.atomic(async db => {
      const { systemId } = request;
      const system = request.action === "validate"
        ? await db.query("SELECT * FROM business_systems WHERE id=? AND NOT EXISTS (SELECT 1 FROM business_recycle_bin WHERE business_system_id=?)")
          .get(systemId, systemId).then(row => row ? this.businessSystemFromRow(row) : undefined)
        : await this.lockAvailableBusinessSystem(db, systemId);
      const rows = await db.query("SELECT * FROM business_units WHERE business_system_id=? ORDER BY kind,created_at,id").all(systemId);
      const units = rows.map((row: any) => this.businessUnitFromRow(row));
      const reservations = await db.query("SELECT * FROM production_operator_reservations WHERE business_system_id=?").all(systemId) as Reservation[];
      const safeInput = redactStoredValue(request.input) as Record<string, unknown>;
      const plan = planSetup({ ...request, input: safeInput }, system, units, reservations);
      if(plan.architecture&&!request.guard&&await pendingProductionReview(db,systemId))
        return {status:409,body:{code:"BUSINESS_GRAPH_COMPETITION"} as Record<string,unknown>,event:undefined};
      if (request.guard && system && plan.architecture) {
        const {owner,read}=request.guard;
        if (!await db.query(graphOwnerQuery).get(...graphOwnerParams(owner,systemId)))
          throw new FactoryError("FOREMAN_CLAIM_INACTIVE","当前工单已失效");
        if ((system.metadata.graphReleaseId??null)!==read.releaseId || (await providerCatalog(db,systemId)).resourcesDigest!==read.resources
          || await pendingProductionReview(db,systemId))
          return {status:409,body:{code:"BUSINESS_ARCHITECTURE_REVISION_CONFLICT"} as Record<string,unknown>,event:undefined};
      }
      if (plan.review) {
        const { id, stageKey, projectId, origin } = plan.review;
        const source = await db.query<{ metadata: string }>(setupReviewOrigin).get(origin);
        const metadata = parseJson(source?.metadata);
        if (metadata.project_id !== projectId || metadata.business_system_id !== systemId) return { ...plan, event: undefined };
        const prior = await db.query<{ review_id: string; returned_at?: string }>("SELECT review_id,returned_at FROM production_operator_reviews WHERE id=?").get(id);
        if (prior) return setupReviewQueued(prior.review_id, true, !!prior.returned_at);
        const task = await this.insertForemanTalk(db, setupReviewTask(systemId, stageKey, projectId));
        await db.query(insertSetupReview).run(id, systemId, projectId, stageKey, origin, task.envelope.id);
        return setupReviewQueued(task.envelope.id, false);
      }
      const r = plan.reservation;
      if (r) {
        await db.query("INSERT INTO production_operator_reservations(id,business_system_id,stage_key,unit_id,project_id,name) VALUES(?,?,?,?,?,?)")
          .run(reservationKey(systemId, r.stage_key), systemId, r.stage_key, r.unit_id, r.project_id, r.name);
      }
      const architecture = plan.architecture;
      if (!system || !architecture) return { ...plan, event: undefined };
      for (const item of plan.newUnits ?? []) units.push(await this.createBusinessUnit(item, db));
      const now = this.timestamp();
      for (const patch of plan.mappings ?? []) {
        const unit = units.find(item => item.id === patch.id)!;
        const metadata = redactStoredValue({ ...unit.metadata, ...patch.metadata });
        await db.query("UPDATE business_units SET metadata=?,updated_at=? WHERE id=? AND business_system_id=?")
          .run(json(metadata), now, patch.id, systemId);
      }
      for (const contract of architecture.units) {
        await db.query("DELETE FROM production_operator_reservations WHERE id=? AND unit_id=?")
          .run(reservationKey(systemId, contract.stageKey), contract.primaryOperatorId);
      }
      const graphReleaseId = this.uuid();
      const { metadata, params } = architectureRelease(system, architecture, plan.version, graphReleaseId, now);
      await db.query(insertArchitectureRelease).run(...params);
      for (const write of publicationWrites(this.dbDialect, {businessId:systemId,graphId:graphReleaseId,graph:params[2],
        baseId:params[4],at:now,action:"setup"},await providerCatalog(db,systemId))) await db.query(write.sql).run(...write.args);
      await db.query("UPDATE business_systems SET metadata=?,updated_at=? WHERE id=?").run(json(metadata), now, systemId);
      const event = await this.appendEventWith(db, "business.architecture.updated", { businessSystemId: systemId, revisionId: architecture.revisionId, graphReleaseId, source: request.action });
      return { ...plan, event };
    });
  }

  async updateBusinessSystemMetadata(id: string, metadata: Record<string, unknown>): Promise<BusinessSystem | undefined> {
    const { portability: _portability, portable_registry_binding: _registry,
      bundleInstallationId: _bundle, packageInstallationId: _package, ...changes } = metadata;
    return this.atomic(async (db) => {
      const current = await this.lockAvailableBusinessSystem(db, id);
      if (!current) return undefined;
      const updatedAt = this.timestamp();
      const { graph: requestedGraph, graphReleaseId: _release, ...fields } = changes;
      const graphControlled = current.metadata.graphReleaseId || (requestedGraph !== undefined
        && await db.query("SELECT unit_id FROM business_graph_shadow_cases WHERE business_system_id=? LIMIT 1").get(id));
      const merged = { ...current.metadata, ...fields, ...(graphControlled || requestedGraph === undefined ? {} : { graph: requestedGraph }) };
      await db.query("UPDATE business_systems SET metadata=?,updated_at=? WHERE id=?").run(json(merged), updatedAt, id);
      return { ...current, metadata: merged, updatedAt };
    });
  }

  async updateBusinessSystemControl(id: string, input: { status?: BusinessSystem["status"]; hidden?: boolean; factoryJoin?: FactoryJoin }): Promise<BusinessSystem | undefined> {
    return this.atomic(async (db) => {
      const current = await this.lockAvailableBusinessSystem(db, id);
      if (!current) return undefined;
      const status = input.status ?? current.status;
      const metadata = { ...current.metadata, ...(input.hidden === undefined ? {} : { hidden: input.hidden }),
        ...(input.factoryJoin === undefined ? {} : { factory_join: input.factoryJoin }) };
      const updatedAt = this.timestamp();
      await db.query("UPDATE business_systems SET status=?,metadata=?,updated_at=? WHERE id=?")
        .run(status, json(metadata), updatedAt, id);
      return { ...current, status, metadata, updatedAt };
    });
  }

  async updateBusinessUnitMetadata(businessSystemId: string, id: string, metadata: Record<string, unknown>): Promise<BusinessUnit | undefined> {
    return this.atomic(async (db) => {
      if (!await this.lockAvailableBusinessSystem(db, businessSystemId)) return undefined;
      const current = await db.query("SELECT * FROM business_units WHERE id=? AND business_system_id=?").get(id, businessSystemId) as any;
      if (!current) return undefined;
      const merged = redactStoredValue({ ...parseJson(current.metadata), ...metadata }) as Record<string, unknown>;
      const updatedAt = this.timestamp();
      await db.query("UPDATE business_units SET metadata=?,updated_at=? WHERE id=? AND business_system_id=?")
        .run(json(merged), updatedAt, id, businessSystemId);
      return this.businessUnitFromRow(await db.query("SELECT * FROM business_units WHERE id=? AND business_system_id=?").get(id, businessSystemId));
    });
  }

  async saveForemanDecision(scopeKey: string, decisionKey: string, value: unknown, sourceTurnId: string | undefined, status: ForemanDecisionStatus = "confirmed", db = this.db): Promise<ForemanDecision> {
    const at = this.timestamp();
    const serialized = value === undefined ? null : JSON.stringify(redactStoredValue(value));
    await db.query(upsert(this.dbDialect, "foreman_decisions", ["scope_key", "decision_key", "value", "source_turn_id", "confirmed_at", "status"], ["scope_key", "decision_key"], ["value", "source_turn_id", "confirmed_at", "status"]))
      .run(scopeKey, decisionKey, serialized, sourceTurnId ?? null, status === "confirmed" ? at : null, status);
    return { scopeKey, decisionKey, ...(value === undefined ? {} : { value }), ...(sourceTurnId ? { sourceTurnId } : {}), ...(status === "confirmed" ? { confirmedAt: at } : {}), status };
  }

  async listForemanDecisions(scopeKey: string, conversation?: string): Promise<ForemanDecision[]> {
    const pendingScope = conversation ? conversationKey(conversation) : scopeKey;
    const rows = await this.db.query(`SELECT * FROM foreman_decisions WHERE (scope_key=? AND status<>'pending')
      OR (scope_key=? AND status='pending') ORDER BY decision_key`).all(scopeKey, pendingScope);
    return rows.map((row: any) => ({
      scopeKey: row.scope_key, decisionKey: row.decision_key, ...(row.value === null ? {} : { value: parseForemanDecision(row.value) }),
      ...(row.source_turn_id ? { sourceTurnId: row.source_turn_id } : {}), ...(row.confirmed_at ? { confirmedAt: row.confirmed_at } : {}), status: row.status,
    }));
  }

  async listGraphReleases(systemId: string,includeHistory=true) {
    const system = await this.getBusinessSystem(systemId);
    if (!system) return undefined;
    const rows = includeHistory ? await this.db.query<GraphReleaseRow>("SELECT * FROM business_graph_releases WHERE business_system_id=? ORDER BY created_at DESC,id DESC").all(systemId) : [];
    const units = Array.isArray((system.metadata.graph as { nodes?: unknown })?.nodes) ? [] : await this.db.query<{ id: string; kind: string }>(
      "SELECT id,kind FROM business_units WHERE business_system_id=? AND status<>'archived' ORDER BY created_at,id",
    ).all(systemId);
    const graph = graphBaseline(system.metadata.graph, units);
    const activeReleaseId = system.metadata.graphReleaseId ?? null;
    return { items: rows.map(graphRelease), activeReleaseId, architectureManaged: Boolean(system.productionArchitecture),
      ...(!activeReleaseId && !system.productionArchitecture && { baseGraph: graphEditorSnapshot(graph) }),
      baseRevision: graphRevision(activeReleaseId, json(graph)) };
  }

  async changeGraphRelease(
    systemId: string,
    action: { kind: "draft"; expectedRevision?: unknown; graph: Record<string, unknown>; offlineSamples?: ShadowOperatorCase[] }
      | { kind: "apply"; guard?:GraphGuard; expectedRevision?: unknown; graph: Record<string, unknown> }
      | { kind: "publish"; id: string; expectedRevision?: unknown; expectedInputChanges?: BusinessGraphInputChange[]; request?: PublicationRequest }
      | { kind: "rollback"; guard?:GraphGuard; expectedRevision?: unknown; id: string; request?: PublicationRequest },
  ) {
    return this.atomic(async (db) => {
      const request = "request" in action ? action.request : undefined;
      if (request) {
        const lock=this.dbDialect==="postgres"?" FOR SHARE":this.dbDialect==="mysql"?" LOCK IN SHARE MODE":"";
        checkPublicationAuthority(request,await db.query(publicationAuthority+lock).get());
      }
      const system = await this.lockAvailableBusinessSystem(db, systemId);
      if (!system) return { error: "system" as const };
      const metadata = system.metadata;
      const units = await db.query<{ id: string; kind: string }>(
        "SELECT id,kind FROM business_units WHERE business_system_id=? AND status<>'archived' ORDER BY created_at,id",
      ).all(systemId);
      const currentGraph = json(graphBaseline(metadata.graph, units));
      const architecture = readBusinessArchitecture({ id: systemId, metadata });
      let activeReleaseId = activeGraphReleaseId(metadata, architecture) ?? null;
      if (architecture && (activeReleaseId || action.kind !== "apply" || !matchesArchitecture(action.graph, architecture))) {
        return { error: "architecture" as const };
      }
      if (architecture) {
        const available = await db.query("SELECT * FROM business_units WHERE business_system_id=? AND status<>'archived'").all(systemId);
        if (validateBusinessArchitecture(architecture, available.map(row => this.businessUnitFromRow(row))).errors.length)
          return { error: "architecture" as const };
      }
      if ("expectedRevision" in action && action.expectedRevision !== undefined
        && action.expectedRevision !== graphRevision(activeReleaseId, currentGraph)) return { error: "stale" as const };
      const prior = "id" in action ? await db.query<GraphReleaseRow>(
        "SELECT * FROM business_graph_releases WHERE business_system_id=? AND id=?",
      ).get(systemId, action.id) : undefined;
      if (action.kind === "publish") {
        if (!prior) return { error: "release" as const };
        if (prior.id === activeReleaseId) return { release: graphRelease(prior) };
        if (prior.published_at || prior.base_release_id !== activeReleaseId || prior.base_graph !== currentGraph) return { error: "stale" as const };
      }
      if (action.kind === "rollback" && !prior?.published_at) return { error: "release" as const };
      const resources = await providerCatalog(db, systemId);
      if((action.kind==="publish"||action.kind==="apply"&&!action.guard)&&await pendingProductionReview(db,systemId))
        return {error:"stale" as const};
      if ((action.kind==="apply"||action.kind==="rollback")&&action.guard) {
        if (!await db.query(graphOwnerQuery).get(...graphOwnerParams(action.guard.owner,systemId)))
          throw new FactoryError("FOREMAN_CLAIM_INACTIVE","当前工单已失效");
        if(resources.resourcesDigest!==action.guard.read.resources||await pendingProductionReview(db,systemId))
          return {error:"stale" as const};
      }
      if (request) assertPublicationResources(resources,request,
        action.kind === "rollback" ? await db.query(previousPublication).get(systemId,action.id) : undefined);
      const graph = "graph" in action ? preserveBusinessRunParameters(metadata.graph, action.graph) : parseJson(prior?.graph);
      if (!architecture && containsProductionArchitecture(graph)) return { error: "architecture" as const };
      const allowed = new Map(units.map(({ id, kind }) => [id, kind]));
      if (!Array.isArray(graph.nodes) || graph.nodes.some((node) => !allowed.has(node.id) || node.type !== undefined && node.type !== allowed.get(node.id))) {
        return { error: "units" as const };
      }
      const now = this.timestamp();
      if (action.kind === "draft" && action.offlineSamples?.length) {
        const graphUnits = new Set((graph.nodes as Array<{ id: string }>).map(({ id }) => id));
        if (action.offlineSamples.some(({ unitId }) => allowed.get(unitId) !== "operator" || !graphUnits.has(unitId))) return { error: "offline-samples" as const };
        const declaration = db.query(upsert(this.dbDialect, "business_graph_shadow_cases",
          ["business_system_id", "unit_id", "sample"], ["business_system_id", "unit_id"], ["sample"]));
        for (const sample of action.offlineSamples) await declaration.run(systemId, sample.unitId, json(sample));
      }
      const offlinePlan = await this.offlineGraphPlan(db, systemId, graph, true);
      const priorOffline = prior?.offline_shadow ? JSON.parse(prior.offline_shadow) as OfflineGraphEvidence : undefined;
      if (action.kind !== "draft" && offlinePlan.cases.length && (priorOffline?.digest !== offlinePlan.digest || priorOffline.state !== "passed")) {
        return { error: "offline-required" as const };
      }
      if (prior && (await db.query(readReleaseInputs).get(prior.id, systemId))?.input_hash !== releaseInputDigest(prior.graph, resources))
        return { error: "stale" as const };
      const offlineEvidence = priorOffline ?? (offlinePlan.cases.length ? {
        digest: offlinePlan.digest, state: "not_performed", cases: offlinePlan.cases.map(({ sample }) => ({ unitId: sample.unitId, state: "not_performed" })),
      } satisfies OfflineGraphEvidence : undefined);
      const offlineShadow = offlineEvidence ? json(offlineEvidence) : null;
      const shadow = await this.shadowBusinessGraph(db, systemId, graph, action.kind === "publish" ? action.expectedInputChanges : undefined);
      const shadowReport = shadow ? json(shadow) : null;
      if (action.kind === "rollback" && shadow.state === "failed") {
        await this.appendEventWith(db,"business.graph.shadow.failed",{businessSystemId:systemId,releaseId:action.id,shadow});
        return {error:"shadow" as const,shadow};
      }
      if (shadow?.state === "failed" && (action.kind === "apply" || action.kind === "publish")) {
        const releaseId = prior?.id ?? this.uuid();
        if (prior) await db.query("UPDATE business_graph_releases SET shadow_report=? WHERE id=?").run(shadowReport, releaseId);
        else await db.query("INSERT INTO business_graph_releases(id,business_system_id,graph,base_graph,base_release_id,created_at,published_at,shadow_report) VALUES (?,?,?,?,?,?,?,?)")
          .run(releaseId, systemId, json(graph), currentGraph, activeReleaseId, now, null, shadowReport);
        await this.appendEventWith(db, "business.graph.shadow.failed", { businessSystemId: systemId, releaseId, shadow });
        return { error: "shadow" as const, shadow };
      }
      if (action.kind !== "draft" && !activeReleaseId) {
        activeReleaseId = this.uuid();
        await db.query("INSERT INTO business_graph_releases(id,business_system_id,graph,base_graph,base_release_id,created_at,published_at) VALUES (?,?,?,?,?,?,?)")
          .run(activeReleaseId, systemId, currentGraph, currentGraph, null, now, now);
        await db.query(recordReleaseInputs).run(activeReleaseId,systemId,releaseInputDigest(currentGraph,resources));
      }
      const release = action.kind === "publish" && prior ? { ...prior, published_at: now, shadow_report: shadowReport } : {
        id: this.uuid(), graph: json(graph), base_graph: currentGraph, base_release_id: activeReleaseId, created_at: now,
        published_at: action.kind === "draft" ? null : now, shadow_report: shadowReport,
      };
      if (action.kind === "publish") {
        await db.query("UPDATE business_graph_releases SET published_at=?,base_release_id=?,shadow_report=? WHERE id=?")
          .run(now, activeReleaseId, shadowReport, release.id);
        release.base_release_id = activeReleaseId;
      } else {
        await db.query("INSERT INTO business_graph_releases(id,business_system_id,graph,base_graph,base_release_id,created_at,published_at,shadow_report) VALUES (?,?,?,?,?,?,?,?)")
          .run(release.id, systemId, release.graph, release.base_graph, release.base_release_id, release.created_at, release.published_at, shadowReport);
        await db.query(recordReleaseInputs).run(release.id,systemId,releaseInputDigest(release.graph,resources));
      }
      if (offlineShadow) await db.query("UPDATE business_graph_releases SET offline_shadow=? WHERE id=?").run(offlineShadow, release.id);
      if (action.kind !== "draft") {
        for (const write of publicationWrites(this.dbDialect, {businessId:systemId,graphId:release.id,graph:release.graph,
          baseId:release.base_release_id,at:now,action:action.kind,request,rollbackOf:action.kind==="rollback"?action.id:undefined,
          shadow:shadowReport,offline:offlineShadow},resources)) await db.query(write.sql).run(...write.args);
      }
      if (release.published_at) {
        await db.query("UPDATE business_systems SET metadata=?,updated_at=? WHERE id=?")
          .run(json({ ...metadata, graph, graphReleaseId: release.id }), now, systemId);
      }
      await this.appendEventWith(db, release.published_at ? "business.graph.published" : "business.graph.drafted", {
        businessSystemId: systemId, releaseId: release.id, baseReleaseId: release.base_release_id,
        ...(shadow ? { shadow } : {}),
        ...(action.kind === "rollback" ? { rollbackReleaseId: action.id } : {}),
      });
      return { release: graphRelease({ ...release, offline_shadow: offlineShadow }) };
    });
  }

  private async offlineGraphPlan(db: AsyncStateDatabase, systemId: string, graph: Record<string, unknown>, lock = false): Promise<OfflineGraphPlan> {
    const nodes = new Set((Array.isArray(graph.nodes) ? graph.nodes : []).map(({ id }) => id));
    const declarations = (await db.query<{ unit_id: string; sample: string }>(
      "SELECT unit_id,sample FROM business_graph_shadow_cases WHERE business_system_id=? ORDER BY unit_id",
    ).all(systemId)).filter(({ unit_id }) => nodes.has(unit_id));
    if (!declarations.length) return prepareOfflineGraphPlan(graph, []);
    if (lock && this.dbDialect !== "sqlite") {
      await db.query("SELECT id FROM async_harness_profiles WHERE role='operator' ORDER BY id FOR UPDATE").all();
      const units = buildInClause(declarations.map(({ unit_id }) => unit_id));
      await db.query(`SELECT id FROM business_units WHERE id IN (${units.sql}) ORDER BY id FOR UPDATE`).all(...units.params);
    }
    const profiles = await this.listHarnessProfiles(db);
    const cases: OfflineGraphPlan["cases"] = [];
    for (const { unit_id, sample: raw } of declarations) {
      const unit = await this.getExecutionUnit(db, unit_id);
      const resolved = unit?.kind === "operator" && unit.status !== "archived" ? resolveOperatorBinding(unit, profiles) : undefined;
      const profile = resolved && !("reason" in resolved) ? resolved.profile : undefined;
      const binding = unit && profile && resolved && !("reason" in resolved) ? {
        unitId: unit.id, profileId: profile.id, runtime: resolved.definition.id, model: resolved.model,
        image: profile.image, network: profile.network ?? "none", baseUrl: profile.base_url,
        profileVersion: typeof profile.updated_at === "string" ? profile.updated_at : undefined,
        revisionId: (await this.getExecutionRevision(db, unit))?.id,
      } : undefined;
      const sample = JSON.parse(raw) as ShadowOperatorCase;
      const provider = this.graphShadowProvider;
      const approval = sample.network === "egress" && provider?.systemId === systemId
        && provider.baseUrl === sample.baseUrl && provider.fixtureDigest === graphShadowFixtureDigest(sample) ? provider : undefined;
      cases.push({ sample, binding, approval });
    }
    return prepareOfflineGraphPlan(graph, cases);
  }

  async claimGraphOfflineShadow(systemId: string, releaseId: string) {
    return this.atomic(async (db) => {
      const system = await this.lockAvailableBusinessSystem(db, systemId);
      if (system?.productionArchitecture) return { error: "architecture" as const };
      const row = await db.query<GraphReleaseRow>("SELECT * FROM business_graph_releases WHERE business_system_id=? AND id=?").get(systemId, releaseId);
      if (!system || !row) return { error: "release" as const };
      const plan = await this.offlineGraphPlan(db, systemId, parseJson(row.graph), true);
      if (!plan.cases.length) return { error: "samples" as const };
      const prior = graphRelease(row).offlineShadow;
      const claim = claimOfflineGraphPlan(plan, prior, this.uuid(), this.timestamp());
      if (!claim) return { error: "running" as const };
      await db.query("UPDATE business_graph_releases SET offline_shadow=? WHERE business_system_id=? AND id=?").run(json(claim), systemId, releaseId);
      return { plan, attemptId: claim.attemptId };
    });
  }

  async saveGraphOfflineShadow(systemId: string, releaseId: string, attemptId: string, evidence: OfflineGraphEvidence) {
    return this.atomic(async (db) => {
      const system = await this.lockAvailableBusinessSystem(db, systemId);
      const row = await db.query<GraphReleaseRow>("SELECT * FROM business_graph_releases WHERE business_system_id=? AND id=?").get(systemId, releaseId);
      if (!row || graphRelease(row).offlineShadow?.attemptId !== attemptId) return false;
      if (!system || system.productionArchitecture || (await this.offlineGraphPlan(db, systemId, parseJson(row.graph), true)).digest !== evidence.digest) {
        await db.query("UPDATE business_graph_releases SET offline_shadow=? WHERE business_system_id=? AND id=?")
          .run(json({ ...evidence, state: "not_performed" }), systemId, releaseId);
        return false;
      }
      await db.query("UPDATE business_graph_releases SET offline_shadow=? WHERE business_system_id=? AND id=?").run(json(evidence), systemId, releaseId);
      await this.appendEventWith(db, "business.graph.offline_shadow.completed", { businessSystemId: systemId, releaseId, evidence });
      return true;
    });
  }

  private async shadowBusinessGraph(db: AsyncStateDatabase, systemId: string, graph: Record<string, unknown>, expectedInputChanges?: BusinessGraphInputChange[]): Promise<BusinessGraphShadowReport> {
    const runs = await db.query<{ id: string }>(businessGraphSampleRows).all(systemId, businessGraphSampleLimit);
    const plan = db.query<{ edges: string }>("SELECT edges FROM async_business_run_plans WHERE run_id=?");
    const unitRuns = db.query("SELECT * FROM unit_runs WHERE run_id=? ORDER BY created_at,id");
    const samples = await Promise.all(runs.map(async ({ id }) => {
      const [row, units] = await Promise.all([plan.get(id), unitRuns.all(id)]);
      return { id, edges: row ? JSON.parse(row.edges) as RunEdge[] : undefined, units: units.map((unit) => this.unitRunFromRow(unit)) };
    }));
    const records = await this.resolveBusinessMaterialRefs(systemId, businessGraphSampleRefs(samples), db);
    const ids = [...new Set(records.flatMap(({ record }) => record ? [record.id] : []))];
    const grants = await this.artifactFileGrants(ids, systemId, db);
    const materials = new Map<string, string>();
    for (const { ref, record } of records) {
      if (!record) continue;
      const identity = businessGraphMaterialIdentity(record, grants.filter(({ artifactId }) => artifactId === record.id));
      if (identity) materials.set(ref, identity);
    }
    return runBusinessGraphShadow(graph, samples, materials, expectedInputChanges);
  }

  async listBusinessSystemSummaries(): Promise<Array<Pick<BusinessSystem, "id" | "name" | "status"> & { description?: string }>> {
    const rows = await this.db.query(`SELECT id,name,status,description FROM business_systems WHERE NOT EXISTS (
      SELECT 1 FROM business_recycle_bin AS recycle WHERE recycle.business_system_id=business_systems.id) ORDER BY created_at`).all();
    return rows.map((row: any) => ({ id: row.id, name: row.name, status: row.status, ...(row.description ? { description: row.description } : {}) }));
  }

  async countProjectsByBusinessSystem(): Promise<Map<string, number>> {
    const rows = await this.db.query<{ id: string; count: number }>(`SELECT business_system_id AS id,COUNT(*) AS count FROM projects
      WHERE business_system_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM business_recycle_bin AS recycle WHERE recycle.business_system_id=projects.business_system_id
      ) GROUP BY business_system_id`).all();
    return new Map(rows.map(({ id, count }) => [id, Number(count)]));
  }

  private async appendUnitActivityChanged(db: AsyncStateDatabase, businessSystemId: string, projectId?: string | null) {
    await this.appendEventWith(db, unitActivityChangedEvent, { businessSystemId, ...(projectId ? { projectId } : {}) });
  }

  private async appendUnitActivityByDefinition(db: AsyncStateDatabase, unitId: string) {
    const unit = await db.query<{ business_system_id: string; project_id: string | null }>("SELECT business_system_id,project_id FROM business_units WHERE id=?").get(unitId);
    if (unit) await this.appendUnitActivityChanged(db, unit.business_system_id, unit.project_id);
  }

  async createBusinessSystem(input: Partial<BusinessSystem> & { name: string }, db = this.db): Promise<BusinessSystem> {
    const timestamp = this.timestamp();
    const { graphReleaseId: _unpublished, ...metadata } = input.metadata ?? {};
    const value: BusinessSystem = { id: input.id ?? this.uuid(), name: input.name,
      description: input.description, status: input.status ?? "active", metadata,
      createdAt: timestamp, updatedAt: timestamp };
    await db.query("INSERT INTO business_systems(id,name,description,status,metadata,created_at,updated_at) VALUES (?,?,?,?,?,?,?)")
      .run(value.id, value.name, value.description ?? null, value.status, json(value.metadata), timestamp, timestamp);
    return value;
  }

  async listProjects(businessSystemId?: string): Promise<Project[]> {
    const scope = businessSystemId === undefined ? "" : " AND business_system_id=?";
    const rows = await this.db.query(`SELECT * FROM projects
      WHERE NOT EXISTS (SELECT 1 FROM business_recycle_bin AS recycle WHERE recycle.business_system_id=projects.business_system_id)
      ${scope} ORDER BY created_at,id`).all(...(businessSystemId === undefined ? [] : [businessSystemId]));
    return rows.map((row) => this.projectFromRow(row));
  }

  async listForemanSources(projectId: string): Promise<ProjectSource[]> {
    const sources = await this.listProjectSources(projectId);
    if (!sources.some(source => source.kind === "uploaded_file")) return sources;
    const grants = await this.db.query<{ source_id: string; digest: string }>(
      "SELECT source_id,digest FROM foreman_source_grants WHERE project_id=?").all(projectId);
    const bound = new Map(grants.map(row => [row.source_id, "cas://" + row.digest]));
    return sources.map(source => source.kind === "uploaded_file" && bound.get(source.id) !== source.fileRef
      ? { ...source, fileRef: undefined, metadata: {} } : source);
  }

  async listProjectSources(projectId: string): Promise<ProjectSource[]> {
    const rows = await this.db.query(`SELECT * FROM project_sources WHERE project_id=? AND NOT EXISTS (
      SELECT 1 FROM projects AS project JOIN business_recycle_bin AS recycle ON recycle.business_system_id=project.business_system_id
      WHERE project.id=project_sources.project_id) ORDER BY created_at,id`).all(projectId);
    return rows.map((row: any) => ({ id: row.id, projectId: row.project_id, kind: row.kind, repoUrl: row.repo_url ?? undefined,
      fileRef: row.file_ref ?? undefined, localFolder: row.local_folder ?? undefined, metadata: parseJson(row.metadata), createdAt: row.created_at }));
  }

  async transaction<T>(work: (database: AsyncStateDatabase) => Promise<T>): Promise<T> {
    return this.atomic(work);
  }

  async createProject(input: { id?: string; businessSystemId?: string; name: string; metadata?: Record<string, unknown> }): Promise<Project> {
    const timestamp = this.timestamp();
    const value: Project = { id: input.id ?? this.uuid(), businessSystemId: input.businessSystemId,
      name: input.name, metadata: input.metadata ?? {}, createdAt: timestamp, updatedAt: timestamp,
      sources: [], secretRequests: [] };
    return this.atomic(async (db) => {
      if (value.businessSystemId) await this.requireAvailableBusinessSystem(db, value.businessSystemId);
      await db.query("INSERT INTO projects(id,business_system_id,name,metadata,created_at,updated_at) VALUES (?,?,?,?,?,?)")
        .run(value.id, value.businessSystemId ?? null, value.name, json(value.metadata), timestamp, timestamp);
      return value;
    });
  }

  async getProject(id: string): Promise<Project | undefined> {
    const row = await this.db.query(`SELECT * FROM projects WHERE id=? AND NOT EXISTS (
      SELECT 1 FROM business_recycle_bin AS recycle WHERE recycle.business_system_id=projects.business_system_id)`).get(id);
    return row ? this.projectFromRow(row) : undefined;
  }

  async publishAuthoredProjectSource(input: AuthoredProjectPublication, snapshot: AuthoredProjectSnapshot) {
    return this.atomic(async (transaction) => {
      await transaction.query("UPDATE projects SET id=id WHERE id=?").run(input.projectId);
      const row = await transaction.query(`SELECT * FROM projects WHERE id=? AND NOT EXISTS (
        SELECT 1 FROM business_recycle_bin AS recycle WHERE recycle.business_system_id=projects.business_system_id)`).get(input.projectId) as any;
      if (!row) return undefined;
      const sources = await transaction.query("SELECT * FROM project_sources WHERE project_id=? ORDER BY created_at,id").all(input.projectId);
      const project = {
        ...this.projectFromRow(row),
        sources: sources.map((item: any) => ({ id: item.id, projectId: item.project_id, kind: item.kind, repoUrl: item.repo_url ?? undefined,
          fileRef: item.file_ref ?? undefined, localFolder: item.local_folder ?? undefined, metadata: parseJson(item.metadata), createdAt: item.created_at })),
      };
      if (!project.businessSystemId) return undefined;
      const { source, changed, metadata } = authoredProjectPublication(project, input, snapshot);
      if (!changed) return { projectId: project.id, systemId: project.businessSystemId, ...authoredProjectSourceReceipt(source) };
      const sourceId = source?.id ?? this.uuid();
      const timestamp = this.timestamp();
      if (source) {
        await transaction.query("UPDATE project_sources SET kind=?,repo_url=NULL,file_ref=?,local_folder=NULL,metadata=? WHERE id=? AND project_id=?")
          .run(snapshot.kind, snapshot.ref, json(metadata), sourceId, project.id);
      } else {
        await transaction.query("INSERT INTO project_sources (id,project_id,kind,file_ref,metadata,created_at) VALUES (?,?,?,?,?,?)")
          .run(sourceId, project.id, snapshot.kind, snapshot.ref, json(metadata), timestamp);
      }
      await transaction.query("UPDATE projects SET updated_at=? WHERE id=?").run(timestamp, project.id);
      await transaction.query("DELETE FROM foreman_source_grants WHERE source_id=?").run(sourceId);
      await transaction.query("INSERT INTO foreman_source_grants(source_id,project_id,digest) VALUES(?,?,?)")
        .run(sourceId, project.id, snapshot.metadata.digest);
      const result = { projectId: project.id, systemId: project.businessSystemId, sourceId, sourceDigest: snapshot.metadata.digest };
      await this.appendEventWith(transaction, "project.source.published", result);
      return result;
    });
  }

  async updateProject(id: string, input: ProjectUpdate): Promise<Project | undefined> {
    return this.atomic(async (transaction) => {
      await transaction.query("UPDATE projects SET id=id WHERE id=?").run(id);
      const row = await transaction.query(`SELECT * FROM projects WHERE id=? AND NOT EXISTS (
        SELECT 1 FROM business_recycle_bin AS recycle WHERE recycle.business_system_id=projects.business_system_id)`).get(id) as any;
      if (!row) return undefined;
      const sourceRows = await transaction.query("SELECT * FROM project_sources WHERE project_id=? ORDER BY created_at,id").all(id);
      const current: Project = {
        ...this.projectFromRow(row),
        sources: sourceRows.map((item: any) => ({ id: item.id, projectId: item.project_id, kind: item.kind, repoUrl: item.repo_url ?? undefined,
          fileRef: item.file_ref ?? undefined, localFolder: item.local_folder ?? undefined, metadata: redactStoredValue(parseJson(item.metadata)) as Record<string, unknown>, createdAt: item.created_at })),
      };
      const timestamp = this.timestamp();
      const metadata = { ...current.metadata };
      if (input.requirements !== undefined) {
        if (input.requirements === null || input.requirements.trim() === "") delete metadata.requirements;
        else metadata.requirements = input.requirements.trim();
      }
      repositorySourcesToRemove(current.sources, input.sources ?? [], metadata.requirements);
      const name = input.name === undefined ? current.name : input.name;
      await transaction.query("UPDATE projects SET name=?,metadata=?,updated_at=? WHERE id=?")
        .run(name, json(redactStoredValue(metadata)), timestamp, id);
      if (name !== current.name) {
        await transaction.query("UPDATE business_units SET name=? WHERE project_id=? AND kind='operator' AND name=?")
          .run(`${name} Operator`, id, `${current.name} Operator`);
        await transaction.query("UPDATE business_units SET name=? WHERE project_id=? AND kind='machine' AND name=?")
          .run(name, id, current.name);
      }
      for (const patch of input.sources ?? []) {
        const source = current.sources.find((item) => item.id === patch.id);
        if (!source) throw new Error("project source was not found");
        if (patch.remove) {
          await transaction.query("DELETE FROM project_sources WHERE id=? AND project_id=?").run(source.id, id);
          await this.appendEventWith(transaction, "project.source.detached", {
            projectId: id, businessSystemId: current.businessSystemId, sourceId: source.id, repository: repositoryReference(source.repoUrl),
          });
          continue;
        }
        const repoUrl = patch.repoUrl === undefined ? source.repoUrl : patch.repoUrl ?? undefined;
        const fileRef = patch.fileRef === undefined ? source.fileRef : patch.fileRef ?? undefined;
        const sourceMetadata = patch.metadata === undefined ? source.metadata : Object.fromEntries(Object.entries(patch.metadata).map(([key, value]) => [key, value === "[REDACTED]" && source.metadata[key] !== undefined ? source.metadata[key] : value]));
        await transaction.query("UPDATE project_sources SET repo_url=?,file_ref=?,metadata=? WHERE id=? AND project_id=?")
          .run(repoUrl ?? null, fileRef ?? null, json(redactStoredValue(sourceMetadata)), source.id, id);
      }
      const updatedRow = await transaction.query("SELECT * FROM projects WHERE id=?").get(id);
      if (!updatedRow) return undefined;
      const updatedSources = await transaction.query("SELECT * FROM project_sources WHERE project_id=? ORDER BY created_at,id").all(id);
      return {
        ...this.projectFromRow(updatedRow),
        sources: updatedSources.map((item: any) => ({ id: item.id, projectId: item.project_id, kind: item.kind, repoUrl: item.repo_url ?? undefined,
          fileRef: item.file_ref ?? undefined, localFolder: item.local_folder ?? undefined, metadata: redactStoredValue(parseJson(item.metadata)) as Record<string, unknown>, createdAt: item.created_at })),
      };
    });
  }

  async listIngressRoutes(businessSystemId?: string): Promise<IngressRoute[]> {
    const scope = businessSystemId === undefined ? "" : " AND business_system_id=?";
    const rows = await this.db.query(`SELECT * FROM ingress_routes WHERE NOT EXISTS (
      SELECT 1 FROM business_recycle_bin AS recycle WHERE recycle.business_system_id=ingress_routes.business_system_id)
      ${scope} ORDER BY business_system_id,route,id`).all(...(businessSystemId === undefined ? [] : [businessSystemId]));
    return rows.map((row: any) => this.ingressRouteFromRow(row));
  }

  async getIngressRoute(id: string): Promise<IngressRoute | undefined> {
    const row = await this.db.query(`SELECT * FROM ingress_routes WHERE id=? AND NOT EXISTS (
      SELECT 1 FROM business_recycle_bin AS recycle WHERE recycle.business_system_id=ingress_routes.business_system_id)`).get(id);
    return row ? this.ingressRouteFromRow(row as any) : undefined;
  }

  async countRecentIngress(routeId: string, cutoff: string): Promise<number> {
    const row = await this.db.query<{ count: number }>(countRecentIngress).get(routeId, cutoff);
    return Number(row?.count ?? 0);
  }

  async createIngressRoute(input: Omit<IngressRoute, "id" | "createdAt" | "updatedAt">): Promise<IngressRoute> {
    const now = this.timestamp();
    const value: IngressRoute = { ...input, id: this.uuid(), createdAt: now, updatedAt: now };
    await this.db.query("INSERT INTO ingress_routes(id,business_system_id,project_id,route,source_kind,target_line,input_port,auth_kind,secret_ref,auth_header,body_limit,rate_limit,replay_window_s,enabled,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .run(value.id, value.businessSystemId, value.projectId, value.route, value.sourceKind, value.targetLine ?? null, value.inputPort ?? null, value.authKind, value.secretRef, value.authHeader ?? null, value.bodyLimit, value.rateLimit, value.replayWindowSeconds, value.enabled ? 1 : 0, now, now);
    return value;
  }

  async getIngressRouteByPath(route: string): Promise<IngressRoute | undefined> {
    const row = await this.db.query(`SELECT * FROM ingress_routes WHERE route=? AND NOT EXISTS (
      SELECT 1 FROM business_recycle_bin AS recycle WHERE recycle.business_system_id=ingress_routes.business_system_id)
      ORDER BY id LIMIT 1`).get(route);
    return row ? this.ingressRouteFromRow(row) : undefined;
  }

  async findIngressRequest(routeId: string, idempotencyKey?: string, externalId?: string): Promise<IngressRequest | undefined> {
    if (!idempotencyKey && !externalId) return undefined;
    const row = idempotencyKey
      ? await this.db.query("SELECT * FROM ingress_requests WHERE route_id=? AND idempotency_key=?").get(routeId, idempotencyKey)
      : await this.db.query("SELECT * FROM ingress_requests WHERE route_id=? AND external_id=?").get(routeId, externalId);
    return row ? this.ingressRequestFromRow(row) : undefined;
  }

  async lookupIngressIdentity(routeId: string, idempotencyKey?: string, externalId?: string, bodyDigest?: string, database = this.db): Promise<
    { status: "duplicate"; request: IngressRequest } | { status: "identity-conflict" } | undefined
  > {
    const byKey = idempotencyKey ? await database.query("SELECT * FROM ingress_requests WHERE route_id=? AND idempotency_key=?").get(routeId, idempotencyKey) : undefined;
    const byEvent = externalId ? await database.query("SELECT * FROM ingress_requests WHERE route_id=? AND external_id=?").get(routeId, externalId) : undefined;
    return ingressIdentity(byKey ? this.ingressRequestFromRow(byKey) : undefined,
      byEvent ? this.ingressRequestFromRow(byEvent) : undefined, bodyDigest);
  }

  async recordIngressReplay(routeId: string, nonce: string, observedAt = this.timestamp()): Promise<boolean> {
    const result = await this.db.query(insertIgnore(this.dbDialect, "ingress_replays", ["route_id", "nonce", "observed_at"], ["route_id", "nonce"])).run(routeId, nonce, observedAt);
    return Number(result.changes ?? 0) === 1;
  }

  async createIngressRequest(input: Omit<IngressRequest, "id" | "receivedAt" | "updatedAt">): Promise<IngressRequest> {
    const now = this.timestamp();
    const value: IngressRequest = { ...input, id: this.uuid(), receivedAt: now, updatedAt: now };
    await this.insertIngressRequest(this.db, value);
    return value;
  }

  private async insertIngressRequest(database: AsyncStateDatabase, request: IngressRequest): Promise<void> {
    await database.query("INSERT INTO ingress_requests(id,route_id,business_system_id,project_id,external_id,idempotency_key,status,material_ref,run_id,content_type,body_digest,body_size,error,target_binding,received_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .run(request.id, request.routeId, request.businessSystemId, request.projectId, request.externalId ?? null, request.idempotencyKey ?? null, request.status, request.materialRef ?? null,
        request.runId ?? null, request.contentType ?? null, request.bodyDigest ?? null, request.bodySize, request.error ?? null, request.targetBinding ? json(request.targetBinding) : null, request.receivedAt, request.updatedAt);
  }

  async getIngressRequest(id: string): Promise<IngressRequest | undefined> {
    const row = await this.db.query(`SELECT * FROM ingress_requests WHERE id=? AND NOT EXISTS (
      SELECT 1 FROM business_recycle_bin AS recycle WHERE recycle.business_system_id=ingress_requests.business_system_id)`).get(id);
    return row ? this.ingressRequestFromRow(row) : undefined;
  }

  async listIngressRequests(businessSystemId?: string, limit = 100): Promise<IngressRequest[]> {
    const bounded = Math.max(1, Math.min(200, Math.trunc(limit)));
    const scope = businessSystemId === undefined ? "" : " AND business_system_id=?";
    const rows = await this.db.query(`SELECT * FROM ingress_requests WHERE NOT EXISTS (
      SELECT 1 FROM business_recycle_bin AS recycle WHERE recycle.business_system_id=ingress_requests.business_system_id)
      ${scope} ORDER BY received_at DESC,id DESC LIMIT ?`).all(...(businessSystemId === undefined ? [] : [businessSystemId]), bounded);
    return rows.map((row: any) => this.ingressRequestFromRow(row));
  }

  async updateIngressRequest(id: string, patch: Partial<IngressRequest>, expected?: readonly IngressRequest["status"][]): Promise<IngressRequest | undefined> {
    const columns = { status: "status", materialRef: "material_ref", runId: "run_id", bodyDigest: "body_digest", bodySize: "body_size", error: "error" } as const;
    const keys = (Object.keys(columns) as Array<keyof typeof columns>).filter((key) => Object.hasOwn(patch, key));
    const assignments = [...keys.map((key) => columns[key] + "=?"), "updated_at=?"];
    const predicate = expected ? `AND status IN (${expected.map(() => "?").join(",")})` : "";
    const updated = await this.db.query(`UPDATE ingress_requests SET ${assignments.join(",")} WHERE id=? ${predicate}`)
      .run(...keys.map((key) => patch[key] ?? null), this.timestamp(), id, ...(expected ?? []));
    if (expected && !updated.changes) return undefined;
    return this.getIngressRequest(id);
  }

  private async persistIngressMaterial(transaction: AsyncStateDatabase, request: IngressRequest, draft: ArtifactInput, fileGrants: readonly AsyncArtifactFileGrant[]): Promise<Artifact> {
    const material = await this.createArtifactInTransaction(transaction, draft, { businessSystemId: request.businessSystemId, fileGrants });
    await this.registerUnitArtifactFiles(transaction, material, fileGrants);
    await this.appendEventWith(transaction, "ingress.validated", { request_id: request.id, business_system_id: request.businessSystemId,
      project_id: request.projectId, material_ref: material.ref, validation: material.metadata.validation });
    return material;
  }

  async acceptIngressRequest(request: IngressRequest, nonce: string | undefined, cutoff: string, material?: { draft: ArtifactInput; fileGrants: readonly AsyncArtifactFileGrant[] }): Promise<
    { status: "accepted"; request: IngressRequest } | { status: "duplicate"; request: IngressRequest } | { status: "replay" | "identity-conflict" | "rate-limited" | "route-changed" }
  > {
    return this.atomic(async (transaction) => {
      if (!await this.lockAvailableBusinessSystem(transaction, request.businessSystemId)) return { status: "route-changed" };
      const route = await transaction.query(`SELECT * FROM ingress_routes WHERE id=?${this.dbDialect === "sqlite" ? "" : " FOR UPDATE"}`).get(request.routeId);
      if (!route || !booleanValue(route.enabled) || route.project_id !== request.projectId || route.business_system_id !== request.businessSystemId) return { status: "route-changed" };
      const existing = await this.lookupIngressIdentity(request.routeId, request.idempotencyKey, request.externalId, request.bodyDigest, transaction);
      if (existing) return existing;
      if (nonce && await transaction.query("SELECT 1 FROM ingress_replays WHERE route_id=? AND nonce=?").get(request.routeId, nonce)) return { status: "replay" };
      const recent = await transaction.query<{ count: number }>(countRecentIngress).get(request.routeId, cutoff);
      if (Number(recent?.count ?? 0) >= Number(route.rate_limit)) return { status: "rate-limited" };
      if (nonce) {
        const recorded = await transaction.query(insertIgnore(this.dbDialect, "ingress_replays", ["route_id", "nonce", "observed_at"], ["route_id", "nonce"]))
          .run(request.routeId, nonce, request.receivedAt);
        if (!recorded.changes) return { status: "replay" };
      }
      await this.insertIngressRequest(transaction, request);
      if (material) await this.persistIngressMaterial(transaction, request, material.draft, material.fileGrants);
      return { status: "accepted", request };
    });
  }

  async listStagedIngressRequestIds(): Promise<string[]> {
    const rows = await this.db.query<{ id: string }>(`SELECT id FROM ingress_requests WHERE status='materializing'
      AND material_ref IS NOT NULL AND target_binding IS NOT NULL AND run_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM business_recycle_bin AS recycle WHERE recycle.business_system_id=ingress_requests.business_system_id)
      ORDER BY received_at,id`).all();
    return rows.map(({ id }) => id);
  }

  async cancelUnlinkedIngressRequest(id: string): Promise<boolean> {
    const result = await this.db.query(`UPDATE ingress_requests SET status='cancelled',updated_at=? WHERE id=? AND run_id IS NULL
      AND status NOT IN ('completed','cancelled')`).run(this.timestamp(), id);
    return Boolean(result.changes);
  }

  async enqueueStagedIngressRequest(id: string, retry = false): Promise<{ request: IngressRequest; created: boolean } | undefined> {
    return this.atomic(async (transaction) => {
      const owner = await transaction.query<{ business_system_id: string }>("SELECT business_system_id FROM ingress_requests WHERE id=?").get(id);
      if (!owner || !await this.lockAvailableBusinessSystem(transaction, owner.business_system_id)) return undefined;
      const row = await transaction.query(`SELECT * FROM ingress_requests WHERE id=?${this.dbDialect === "sqlite" ? "" : " FOR UPDATE"}`).get(id);
      if (!row) return undefined;
      const request = this.ingressRequestFromRow(row);
      if (request.runId) return { request, created: false };
      const eligible = retry ? ["failed", "rejected", "cancelled"] : ["materializing"];
      if (!eligible.includes(request.status) || !request.materialRef || !request.targetBinding) return undefined;
      const target = request.targetBinding;
      let run: BusinessRun;
      try {
        run = await this.insertBusinessRun(transaction, {
          businessSystemId: request.businessSystemId,
          trigger: retry ? "ingress-retry" : "ingress",
          externalId: request.externalId ? `${request.routeId}:${request.externalId}` : undefined,
          idempotencyKey: request.idempotencyKey ? `${request.routeId}:${request.idempotencyKey}` : `ingress:${id}`,
          metadata: { source_request_id: id, ingress_route: target.route, ...(target.kernel ? { kernel: target.kernel } : {}) },
          inputs: [request.materialRef],
        });
      } catch (error) {
        if (!(error instanceof FactoryError) || error.code !== "REGISTRY_ROUTE_CHANGED") throw error;
        const updatedAt = this.timestamp();
        await transaction.query("UPDATE ingress_requests SET status='failed',error=?,updated_at=? WHERE id=?").run(error.code, updatedAt, id);
        return { request: { ...request, status: "failed", error: error.code, updatedAt }, created: false };
      }
      const at = this.timestamp();
      const error = run.status === "failed" ? "business-run-has-no-executable-units" : undefined;
      const status = run.status === "paused" ? "running" : run.status;
      await transaction.query("UPDATE ingress_requests SET status=?,run_id=?,error=?,updated_at=? WHERE id=?")
        .run(status, run.id, error ?? null, at, id);
      return { request: { ...request, status, runId: run.id, error, updatedAt: at }, created: true };
    });
  }

  async createIntake(input: ProjectIntakeInput): Promise<Project> {
    return this.atomic(async (transaction) => {
      if (input.businessSystemId) await this.requireAvailableBusinessSystem(transaction, input.businessSystemId);
      return this.insertIntake(transaction, input);
    });
  }

  private async insertIntake(transaction: AsyncStateDatabase, input: ProjectIntakeInput): Promise<Project> {
    const timestamp = this.timestamp();
    const project: Project = {
      id: this.uuid(), businessSystemId: input.businessSystemId, name: input.name,
      metadata: input.requirements?.trim() ? { requirements: input.requirements.trim() } : {},
      createdAt: timestamp, updatedAt: timestamp, sources: [], secretRequests: [],
    };
    await transaction.query("INSERT INTO projects(id,business_system_id,name,metadata,created_at,updated_at) VALUES (?,?,?,?,?,?)")
      .run(project.id, project.businessSystemId ?? null, project.name, json(redactStoredValue(project.metadata)), timestamp, timestamp);
    const sources: Array<Pick<ProjectSource, "kind" | "repoUrl" | "localFolder" | "fileRef"> & { metadata?: Record<string, unknown> }> = [];
    if (input.authoredSource) sources.push({ kind: input.authoredSource.kind, fileRef: input.authoredSource.ref, metadata: input.authoredSource.metadata });
    else if (input.repoUrl) sources.push({ kind: "repo_url", repoUrl: input.repoUrl });
    if (input.localFolder) sources.push({ kind: "local_folder", localFolder: input.localFolder });
    const files = new Set([...(input.fileRefs ?? []), ...(input.fileRef ? [input.fileRef] : [])]);
    for (const fileRef of files) {
      const name = input.uploaded?.get(fileRef);
      sources.push({ kind: "uploaded_file", fileRef, ...(name && { metadata: { name, digest: fileRef.slice(6) } }) });
    }
    for (const source of sources) {
      const row = { ...source, id: this.uuid(), projectId: project.id, metadata: source.metadata ?? {}, createdAt: timestamp };
      await transaction.query("INSERT INTO project_sources(id,project_id,kind,repo_url,file_ref,local_folder,metadata,created_at) VALUES (?,?,?,?,?,?,?,?)")
        .run(row.id, row.projectId, row.kind, row.repoUrl ?? null, row.fileRef ?? null, row.localFolder ?? null, json(row.metadata), timestamp);
      if (row.kind === "uploaded_file" && row.fileRef && (input.uploaded?.has(row.fileRef) || row.fileRef === input.authoredSource?.ref)) {
        await transaction.query("INSERT INTO foreman_source_grants(source_id,project_id,digest) VALUES(?,?,?)")
          .run(row.id, project.id, row.fileRef.slice(6));
      }
      project.sources.push(row);
    }
    return project;
  }

  async onboardProject(input: ProjectIntakeInput): Promise<{ project: Project; envelope: ForemanEnvelope } | undefined>;
  async onboardProject(input: ProjectIntakeInput, notify: false): Promise<{ project: Project; envelope?: ForemanEnvelope } | undefined>;
  async onboardProject(input: ProjectIntakeInput, notify = true): Promise<{ project: Project; envelope?: ForemanEnvelope } | undefined> {
    return this.atomic(async (transaction) => {
      let system: BusinessSystem;
      if (input.businessSystemId) {
        const existing = await this.lockAvailableBusinessSystem(transaction, input.businessSystemId);
        if (!existing) return undefined;
        system = existing;
      } else {
        system = await this.createBusinessSystem({ name: input.name, metadata: { intake: true } }, transaction);
        await this.appendEventWith(transaction, "business-system.created", system);
      }
      const project = await this.insertIntake(transaction, { ...input, businessSystemId: system.id });
      const existing = await transaction.query<{ id: string; kind: string }>(
        "SELECT id,kind FROM business_units WHERE business_system_id=? AND status<>'archived' ORDER BY created_at,id",
      ).all(system.id);
      const machine = await this.createBusinessUnit({
        id: project.id + ":machine", businessSystemId: system.id, projectId: project.id,
        kind: "machine", name: project.name, status: "ready", metadata: { source: "intake" },
      }, transaction);
      const operator = await this.createBusinessUnit({
        id: project.id + ":operator", businessSystemId: system.id, projectId: project.id,
        kind: "operator", name: project.name + " Operator", status: "pending", metadata: { source: "intake" },
      }, transaction);
      if (!system.productionArchitecture && !system.metadata.graphReleaseId) {
        const authored = system.metadata.graph as { nodes?: unknown[]; edges?: unknown[] } | undefined;
        const shadow = await transaction.query("SELECT 1 FROM business_graph_shadow_cases WHERE business_system_id=? LIMIT 1").get(system.id);
        const graph = shadow ? authored ?? { nodes: existing.map(({ id, kind }) => ({ id, type: kind })), edges: [] } : {
          ...authored,
          nodes: [...(Array.isArray(authored?.nodes) ? authored.nodes : existing.map((unit) => ({ id: unit.id, type: unit.kind }))),
            { id: machine.id, type: machine.kind }, { id: operator.id, type: operator.kind }],
          edges: [...(Array.isArray(authored?.edges) ? authored.edges : []), { source: machine.id, target: operator.id, kind: "material" }],
        };
        if (graph !== authored) await transaction.query("UPDATE business_systems SET metadata=?,updated_at=? WHERE id=?")
          .run(json({ ...system.metadata, graph }), this.timestamp(), system.id);
      }
      const metadata = { source: "project-intake", business_system_id: system.id, project_id: project.id };
      await this.appendEventWith(transaction, "project.intake.created", { projectId: project.id, businessSystemId: system.id });
      if (!notify) return { project };
      const { envelope } = await this.insertForemanTalk(transaction, {
        body: "项目「" + project.name + "」已提交。请识别项目、配置 Operator 与 Machine，并说明生产所需的项目资源。" + (input.requirements?.trim() ? " 业务需求：" + input.requirements.trim() : ""),
        metadata,
      });
      return { project, envelope };
    });
  }

  async createBusinessUnit(input: Omit<BusinessUnit, "createdAt" | "updatedAt">, db?: AsyncStateDatabase): Promise<BusinessUnit> {
    if (!db) return this.atomic(async (transaction) => {
      await this.requireAvailableBusinessSystem(transaction, input.businessSystemId);
      return this.createBusinessUnit(input, transaction);
    });
    const timestamp = this.timestamp();
    const value: BusinessUnit = { ...input, createdAt: timestamp, updatedAt: timestamp };
    await db.query("INSERT INTO business_units(id,business_system_id,project_id,kind,name,harness_runtime,profile_id,model,machine_ref,status,metadata,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .run(value.id, value.businessSystemId, value.projectId ?? null, value.kind, value.name, value.harnessRuntime ?? null,
        value.profileId ?? null, value.model ?? null, value.machineRef ?? null, value.status, json(value.metadata), timestamp, timestamp);
    return value;
  }

  async listBusinessUnits(businessSystemId: string): Promise<BusinessUnit[]> {
    const rows = await this.db.query(`SELECT * FROM business_units WHERE business_system_id=? AND NOT EXISTS (
      SELECT 1 FROM business_recycle_bin AS recycle WHERE recycle.business_system_id=business_units.business_system_id)
      ORDER BY kind,created_at,id`).all(businessSystemId);
    return rows.map((row: any) => this.businessUnitFromRow(row));
  }

  async updateOperatorBinding(businessSystemId: string, id: string, binding: OperatorBinding): Promise<BusinessUnit | undefined> {
    return this.atomic(async (db) => {
      if (!await this.lockAvailableBusinessSystem(db, businessSystemId)) return undefined;
      const current = await db.query("SELECT metadata,profile_id FROM business_units WHERE id=? AND business_system_id=? AND kind='operator'").get(id, businessSystemId) as { metadata?: string; profile_id: string | null } | undefined;
      if (!current) return undefined;
      const metadata = { ...parseJson(current.metadata), operator_mode: "harness" };
      const result = await db.query("UPDATE business_units SET harness_runtime=?, profile_id=?, model=?, metadata=?, updated_at=? WHERE id=? AND business_system_id=? AND kind='operator'")
        .run(binding.harnessRuntime, binding.profileId === undefined ? current.profile_id : binding.profileId, binding.model ?? null, json(metadata), this.timestamp(), id, businessSystemId);
      return result.changes ? this.getExecutionUnit(db, id) : undefined;
    });
  }

  async updateBusinessUnitScript(businessSystemId: string, id: string, source: string, updatedBy = "foreman",guard?:ScriptGuard): Promise<BusinessUnit | undefined> {
    return this.atomic(async (db) => {
      if (!await this.lockAvailableBusinessSystem(db, businessSystemId)) return undefined;
      const current = await db.query("SELECT * FROM business_units WHERE id=? AND business_system_id=? AND kind='operator'"+(this.dbDialect==="sqlite"?"":" FOR UPDATE")).get(id, businessSystemId) as any;
      if (!current) return undefined;
      if(guard) {
        if(guard.owner&&!await db.query(graphOwnerQuery).get(...graphOwnerParams(guard.owner,businessSystemId)))
          throw new FactoryError("FOREMAN_CLAIM_INACTIVE","当前工单已失效");
        const unit=this.businessUnitFromRow(current);
        if(guard.projectId&&guard.projectId!==unit.projectId)throw new FactoryError("FORBIDDEN_SCOPE","工位归属已变化");
        const prior=unit.metadata.script as {source?:string}|undefined;
        if(unit.metadata.operator_mode==="script"&&prior?.source===source)return unit;
        if(scriptRevision(unit)!==guard.expected||await pendingProductionReview(db,businessSystemId,scriptTarget(businessSystemId,id)))
          throw new FactoryError("BUSINESS_SCRIPT_REVISION_CONFLICT","脚本已变化");
        await this.setPlatformRecord(priorScriptKey(unit),{baseRevision:guard.expected},db);
      }
      const timestamp = this.timestamp();
      const metadata = { ...parseJson(current.metadata), operator_mode: "script", script: { language: "javascript", source, updated_at: timestamp, updated_by: updatedBy } };
      await db.query("UPDATE business_units SET metadata=?, updated_at=? WHERE id=? AND business_system_id=? AND kind='operator'")
        .run(json(metadata), timestamp, id, businessSystemId);
      return this.getExecutionUnit(db, id);
    });
  }

  async getBusinessUnit(id: string): Promise<BusinessUnit | undefined> {
    return this.getExecutionUnit(this.db, id);
  }

  private async getExecutionUnit(db: AsyncStateDatabase, id: string): Promise<BusinessUnit | undefined> {
    const row = await db.query(`SELECT * FROM business_units WHERE id=? AND NOT EXISTS (
      SELECT 1 FROM business_recycle_bin AS recycle WHERE recycle.business_system_id=business_units.business_system_id)`).get(id);
    return row ? this.businessUnitFromRow(row) : undefined;
  }

  private async getExecutionRevision(db: AsyncStateDatabase, unit: BusinessUnit, id?: string) {
    const query = db.query<{ id: string; patch_summary: string; configuration: string; capabilities: string }>(
      "SELECT id,patch_summary,configuration,capabilities FROM runtime_revisions WHERE business_system_id=? AND target_kind=? AND target_id=? AND "
      + (id ? "id=?" : "status='active' ORDER BY activated_at DESC,id DESC LIMIT 1"),
    );
    const row = await query.get(unit.businessSystemId, unit.kind, unit.id, ...(id ? [id] : []));
    return row ? { id: row.id, summary: row.patch_summary, configuration: parseJson(row.configuration), capabilities: parseJson(row.capabilities) } : undefined;
  }

  private async writeUnitExecution(db: AsyncStateDatabase, unitRunId: string, binding: UnitExecution) {
    const statement = upsert(this.dbDialect, "async_unit_execution",
      ["unit_run_id", "binding", "official_session_id"], ["unit_run_id"], ["binding", "official_session_id"]);
    const { resumeId, checkpointEngine: _checkpointEngine, ...snapshot } = binding;
    await db.query(statement).run(unitRunId, json(snapshot), resumeId ?? null);
  }

  private async captureUnitExecution(db: AsyncStateDatabase, unit: BusinessUnit): Promise<UnitExecution> {
    const harness = unit.kind === "operator" && unit.metadata.operator_mode !== "script";
    const profiles = harness ? await this.listHarnessProfiles(db) : [];
    const binding = harness ? resolveOperatorBinding(unit, profiles) : undefined;
    const bindingFailure = binding && "reason" in binding ? binding : undefined;
    const profile = binding && !("reason" in binding) ? binding.profile : undefined;
    const credentialRef = profile ? await this.getHarnessProfileSecretRef(profile.id, db) : undefined;
    const bindingEvidence = binding ? { ...dispatchBindingEvidence(unit, profiles), credentialConfigured: profile ? Boolean(credentialRef) : null } : undefined;
    return { unit, profile, bindingFailure, bindingEvidence, credentialRef, revision: await this.getExecutionRevision(db, unit) };
  }

  async getUnitExecution(unitRunId: string, db = this.db): Promise<UnitExecution | undefined> {
    const row = await db.query<{ binding: string; official_session_id: string | null; checkpoint_engine: string | null }>(
      "SELECT binding,official_session_id,checkpoint_engine FROM async_unit_execution WHERE unit_run_id=?",
    ).get(unitRunId);
    if (!row) return undefined;
    const binding = JSON.parse(row.binding) as UnitExecution;
    return { ...binding, resumeId: row.official_session_id ?? undefined, checkpointEngine: row.checkpoint_engine ?? undefined };
  }

  async bindUnitCheckpointEngine(unitRunId: string, claimId: string, engineId: string): Promise<void> {
    if (!/^[a-f0-9]{64}$/.test(engineId)) throw new Error("operator-session-engine-identity-unavailable");
    await this.atomic(async (db) => {
      const owner = await db.query("SELECT id FROM unit_runs WHERE id=? AND status='running' AND session_id=?" + (this.dbDialect === "sqlite" ? "" : " FOR UPDATE"))
        .get(unitRunId, claimId);
      if (!owner) throw new Error("unit-run-claim-lost");
      const execution = await this.getUnitExecution(unitRunId, db);
      if (!execution) throw new Error("unit-execution-plan-unavailable");
      if (execution.checkpointEngine && execution.checkpointEngine !== engineId) throw new Error("operator-session-engine-mismatch");
      if (!execution.checkpointEngine && execution.resumeId && this.dbDialect !== "sqlite") throw new Error("operator-session-engine-unrecorded");
      if (!execution.checkpointEngine) {
        await db.query("UPDATE async_unit_execution SET checkpoint_engine=? WHERE unit_run_id=?").run(engineId, unitRunId);
      }
    });
  }

  private async lockCheckpointClaim(db: AsyncStateDatabase, unitRunId: string, claimId: string): Promise<void> {
    const owner = await db.query("SELECT id FROM unit_runs WHERE id=? AND status='running' AND session_id=?"
      + (this.dbDialect === "sqlite" ? "" : " FOR UPDATE")).get(unitRunId, claimId);
    if (!owner || !await this.validHarnessHost("operator",unitRunId,db)) throw new Error("unit-run-claim-lost");
  }

  private async checkpointHandoff(unitRunId: string, db = this.db): Promise<DeepSeekCheckpointWriter | DeepSeekCheckpointReceipt | undefined> {
    const row = await db.query<{ state: string }>("SELECT state FROM async_unit_checkpoint_handoff WHERE unit_run_id=?").get(unitRunId);
    return row ? JSON.parse(row.state) as DeepSeekCheckpointWriter | DeepSeekCheckpointReceipt : undefined;
  }

  async getUnitCheckpointReceipt(unitRunId: string): Promise<DeepSeekCheckpointReceipt | undefined> {
    const state = await this.checkpointHandoff(unitRunId);
    return state?.kind === "published" ? state : undefined;
  }

  async getDrainedUnitCheckpoint(unitRunId: string): Promise<DeepSeekCheckpointSource | undefined> {
    const state = await this.checkpointHandoff(unitRunId);
    if (state?.kind !== "source" || !state.containerId || !state.drainedSessionId) return undefined;
    return {
      image: state.image, engineId: state.engineId, claimId: state.claimId, containerId: state.containerId,
      scope: { unitRunId, sessionId: state.drainedSessionId, generation: state.generation, bindingDigest: state.bindingDigest },
    };
  }

  async markUnitCheckpointDrained(unitRunId: string, claimId: string, generation: number, sessionId: string): Promise<void> {
    await this.atomic(async (db) => {
      await this.lockCheckpointClaim(db, unitRunId, claimId);
      const state = await this.checkpointHandoff(unitRunId, db);
      const execution = await this.getUnitExecution(unitRunId, db);
      if (state?.kind !== "source" || state.claimId !== claimId || state.generation !== generation || !state.containerId
        || execution?.resumeId !== sessionId || (state.drainedSessionId && state.drainedSessionId !== sessionId)) {
        throw new Error("operator-session-handoff-drain-lost");
      }
      await db.query("UPDATE async_unit_checkpoint_handoff SET state=? WHERE unit_run_id=?").run(json({ ...state, drainedSessionId: sessionId }), unitRunId);
    });
  }

  async verifyUnitCheckpointAdoption(unitRunId: string, claimId: string, receipt: DeepSeekCheckpointReceipt): Promise<void> {
    await this.atomic(async (db) => {
      await this.lockCheckpointClaim(db, unitRunId, claimId);
      const state = await this.checkpointHandoff(unitRunId, db);
      if (state?.kind !== "published" || json(state) !== json(receipt)) throw new Error("operator-session-handoff-adoption-lost");
    });
  }

  async reserveUnitCheckpointWriter(unitRunId: string, writer: Omit<DeepSeekCheckpointWriter, "kind" | "generation">, receipt?: DeepSeekCheckpointReceipt): Promise<number> {
    return this.atomic(async (db) => {
      await this.lockCheckpointClaim(db, unitRunId, writer.claimId);
      const state = await this.checkpointHandoff(unitRunId, db);
      if (receipt ? state?.kind !== "published" || json(state) !== json(receipt) : state !== undefined) {
        throw new Error("operator-session-handoff-writer-conflict");
      }
      const execution = await this.getUnitExecution(unitRunId, db);
      if (!execution || (receipt ? execution.resumeId !== receipt.source.scope.sessionId
        || receipt.source.scope.bindingDigest !== writer.bindingDigest || receipt.source.image !== writer.image
        : execution.resumeId || (execution.checkpointEngine && execution.checkpointEngine !== writer.engineId))) {
        throw new Error("operator-session-handoff-binding-mismatch");
      }
      const generation = receipt ? receipt.source.scope.generation + 1 : 1;
      const next: DeepSeekCheckpointWriter = { ...writer, kind: "source", generation };
      const statement = upsert(this.dbDialect, "async_unit_checkpoint_handoff", ["unit_run_id", "state"], ["unit_run_id"], ["state"]);
      await db.query(statement).run(unitRunId, json(next));
      await db.query("UPDATE async_unit_execution SET checkpoint_engine=? WHERE unit_run_id=?").run(writer.engineId, unitRunId);
      return generation;
    });
  }

  async verifyUnitCheckpointExport(source: DeepSeekCheckpointSource, publish?: DeepSeekCheckpointReceipt, recoveryClaimId?: string): Promise<void> {
    await this.atomic(async (db) => {
      const { unitRunId, sessionId, generation, bindingDigest } = source.scope;
      await this.lockCheckpointClaim(db, unitRunId, recoveryClaimId ?? source.claimId);
      const writer = await this.checkpointHandoff(unitRunId, db);
      const execution = await this.getUnitExecution(unitRunId, db);
      if (writer?.kind !== "source" || writer.claimId !== source.claimId || writer.generation !== generation
        || writer.engineId !== source.engineId || writer.bindingDigest !== bindingDigest || writer.image !== source.image
        || writer.containerId !== source.containerId || execution?.resumeId !== sessionId
        || (recoveryClaimId !== undefined && (recoveryClaimId === source.claimId || writer.drainedSessionId !== sessionId))) {
        throw new Error("operator-session-handoff-export-lost");
      }
      if (publish) {
        if (json(publish.source) !== json(source) || publish.blobDigest !== "sha256:" + publish.envelopeDigest) {
          throw new Error("operator-session-handoff-export-lost");
        }
        await db.query("UPDATE async_unit_checkpoint_handoff SET state=? WHERE unit_run_id=?").run(json(publish), unitRunId);
      }
    });
  }

  async recordUnitCheckpointContainer(unitRunId: string, claimId: string, generation: number, containerId: string): Promise<void> {
    await this.atomic(async (db) => {
      await this.lockCheckpointClaim(db, unitRunId, claimId);
      const writer = await this.checkpointHandoff(unitRunId, db);
      if (writer?.kind !== "source" || writer.claimId !== claimId || writer.generation !== generation || writer.containerId) {
        throw new Error("operator-session-handoff-writer-lost");
      }
      await db.query("UPDATE async_unit_checkpoint_handoff SET state=? WHERE unit_run_id=?").run(json({ ...writer, containerId }), unitRunId);
    });
  }

  async prepareUnitExecution(run: UnitRun): Promise<UnitExecution | undefined> {
    const current = await this.getUnitExecution(run.id);
    const awaitingImage = (binding?: UnitExecution) => binding?.profile?.execution_mode === "trusted_container" && !binding.profile.image;
    if (current?.unit.metadata.operator_mode === "script") return { ...current, profile: undefined, bindingFailure: undefined, bindingEvidence: undefined };
    if ((current?.profile && !awaitingImage(current)) || current?.bindingFailure || current?.unit.kind === "machine") return current;
    return this.atomic(async (db) => {
      const lockedRun = await this.lockBusinessRun(db, run.runId);
      if (!lockedRun || lockedRun.status === "cancelled") return undefined;
      const attempt = await db.query<{ attempt: number }>("SELECT attempt FROM unit_runs WHERE id=?").get(run.id);
      if (Number(attempt?.attempt) !== run.attempt) return undefined;
      const pinned = await this.getUnitExecution(run.id, db);
      if (pinned?.profile && awaitingImage(pinned) && !pinned.resumeId && !pinned.checkpointEngine && run.error !== "worker-stale-recovered") {
        const ready = (await this.listHarnessProfiles(db)).find(item => item.id === pinned.profile!.id && item.runtime === pinned.profile!.runtime && item.execution_mode === "trusted_container" && item.image);
        if (ready?.image) {
          pinned.profile = { ...pinned.profile, image: ready.image, image_origin: ready.image_origin };
          await this.writeUnitExecution(db, run.id, pinned);
        }
      }
      if (pinned?.unit.metadata.operator_mode === "script") return { ...pinned, profile: undefined, bindingFailure: undefined, bindingEvidence: undefined };
      if (pinned?.profile || pinned?.bindingFailure || pinned?.unit.kind === "machine") return pinned;
      const latest = await this.getExecutionUnit(db, run.unitId);
      if (!latest || latest.status === "archived") return undefined;
      // A migrated SQLite run may have no provider-side binding. Reconstruct
      // its original approved inputs before picking a Harness or script.
      const publication=await providerRunPublication(db,lockedRun.businessSystemId,run.runId);
      const unit=publishedUnit(publication,pinned
        ? {...pinned.unit,harnessRuntime:latest.harnessRuntime,profileId:latest.profileId,model:latest.model}
        : latest);
      const binding = await this.captureUnitExecution(db, unit);
      if (pinned) binding.revision = pinned.revision;
      await this.writeUnitExecution(db, run.id, binding);
      return binding;
    });
  }

  private async resetOperatorExecution(db: AsyncStateDatabase, unitRunId: string, unit: BusinessUnit): Promise<void> {
    const run=await db.query<{run_id:string}>("SELECT run_id FROM unit_runs WHERE id=?").get(unitRunId);
    if(run)unit=publishedUnit(await providerRunPublication(db,unit.businessSystemId,run.run_id),unit);
    await db.query("DELETE FROM async_unit_checkpoint_handoff WHERE unit_run_id=?").run(unitRunId);
    await db.query("DELETE FROM async_unit_execution WHERE unit_run_id=?").run(unitRunId);
    if (unit.status !== "archived") await this.writeUnitExecution(db, unitRunId, await this.captureUnitExecution(db, unit));
  }

  private async refreshUnitRuntimeBinding(db: AsyncStateDatabase, unitRunId: string, revisionId?: string): Promise<void> {
    const binding = await this.getUnitExecution(unitRunId, db);
    if (!binding) return;
    if (revisionId) binding.revision = await this.getExecutionRevision(db, binding.unit, revisionId);
    await this.writeUnitExecution(db, unitRunId, { ...binding, resumeId: undefined });
  }

  async saveUnitOfficialSession(unitRunId: string, claimId: string, sessionId: string) {
    if(this.harnessHost)return this.atomic(async db=>{
      await this.lockCheckpointClaim(db,unitRunId,claimId);
      await db.query("UPDATE async_unit_execution SET official_session_id=? WHERE unit_run_id=?").run(sessionId,unitRunId);
    });
    await this.db.query(`UPDATE async_unit_execution SET official_session_id=? WHERE unit_run_id=?
      AND EXISTS (SELECT 1 FROM unit_runs WHERE id=? AND status='running' AND session_id=?)`)
      .run(sessionId, unitRunId, unitRunId, claimId);
  }

  private async createArtifactInTransaction(transaction: AsyncStateDatabase, input: ArtifactInput, consequence?: { run?: BusinessRun; businessSystemId?: string; fileGrants?: readonly AsyncArtifactFileGrant[] }): Promise<Artifact> {
    const existing = await transaction.query("SELECT * FROM artifacts WHERE project_id=? AND ref=? ORDER BY created_at,id LIMIT 1").get(input.projectId, input.ref) as any;
    if (existing) {
      return { ...parseJson(existing.metadata), id: existing.id, projectId: existing.project_id, sourceId: existing.source_id ?? undefined,
        kind: existing.kind, ref: existing.ref, createdAt: existing.created_at } as Artifact;
    }
    const value: Artifact = { ...input, id: this.uuid(), createdAt: this.timestamp(),
      ...(input.phaseKey ? { phaseKey: input.phaseKey } : {}),
      ...(input.version ? { version: input.version } : {}),
      ...(input.supersedes ? { supersedes: input.supersedes } : {}) };
    const stored = { ...value, phase_key: value.phaseKey, version: value.version, supersedes: value.supersedes };
    await transaction.query("INSERT INTO artifacts(id,project_id,source_id,kind,ref,metadata,created_at) VALUES (?,?,?,?,?,?,?)")
      .run(value.id, value.projectId, value.sourceId ?? null, value.kind, value.ref, json(stored), value.createdAt);
    for (const write of artifactHistory(this.dbDialect,value,consequence?.run?.id)) await transaction.query(write.sql).run(...write.args);
    const project = consequence ? undefined : await transaction.query<{ business_system_id: string | null }>("SELECT business_system_id FROM projects WHERE id=?").get(value.projectId);
    const recordRef = `${value.recordType ?? "material"}://${value.id}`;
    await this.appendEventWith(transaction, value.recordType === "material" ? "material.created" : "artifact.created", {
      artifactId: value.id, projectId: value.projectId, recordType: value.recordType, kind: value.kind, ref: value.ref,
      businessSystemId: consequence?.run?.businessSystemId ?? consequence?.businessSystemId ?? project?.business_system_id ?? undefined, runId: consequence?.run?.id,
      status: value.status, artifact_refs: value.recordType === "artifact" ? [recordRef] : [], material_refs: value.recordType === "material" ? [recordRef] : [],
      file_refs: [...new Set(consequence?.fileGrants?.map(({ digest }) => `cas://${digest}`) ?? [])],
      summary: value.summary, files: value.files ?? [], inputs: value.inputs ?? [], outputs: value.outputs ?? [], lineage: value.lineage ?? [],
    });
    return value;
  }

  async createArtifact(input: ArtifactInput): Promise<Artifact> {
    return this.atomic((transaction) => this.createArtifactInTransaction(transaction, input));
  }

  /** Record a business value idempotently by its project-scoped reference. */
  async recordBusinessArtifact(input: ArtifactInput): Promise<Artifact> {
    return this.atomic(async (transaction) => {
      const existing = await transaction.query("SELECT * FROM artifacts WHERE project_id=? AND ref=? ORDER BY created_at,id LIMIT 1")
        .get(input.projectId, input.ref) as any;
      if (existing) {
        const prior = this.artifactFromRow(existing);
        if (prior.kind !== input.kind || prior.recordType !== (input.recordType ?? "artifact")) throw new Error("BUSINESS_ARTIFACT_IDENTITY_CONFLICT");
        return prior;
      }
      const value = await this.createArtifactInTransaction(transaction, input);
      if (input.supersedes) {
        const previous = await transaction.query("SELECT * FROM artifacts WHERE id=? AND project_id=?").get(input.supersedes, input.projectId) as any;
        if (!previous) throw new Error("BUSINESS_ARTIFACT_SUPERSEDES_NOT_FOUND");
        const metadata = { ...parseJson(previous.metadata), status: "superseded", superseded_by: value.id };
        await transaction.query("UPDATE artifacts SET metadata=? WHERE id=?").run(json(metadata), input.supersedes);
      }
      return value;
    });
  }

  async recordMachineOutputs(input: {
    machineId: string; operatorId?: string; runId: string; unitRunId: string; attempt: number; callId: string;
    revisionId?: string; ownershipDigest?: string; configurationTaskRef?: string; products: readonly Record<string, unknown>[];
  }): Promise<string[]> {
    return this.atomic(async (transaction) => {
      const run = await this.lockBusinessRun(transaction, input.runId);
      const machine = await this.getExecutionUnit(transaction, input.machineId);
      const row = await transaction.query("SELECT * FROM unit_runs WHERE run_id=? AND id=?").get(input.runId, input.unitRunId);
      const unitRun = row && this.unitRunFromRow(row);
      if (!machine || machine.kind !== "machine" || !run || !unitRun || unitRun.runId !== run.id || unitRun.status !== "running"
        || unitRun.attempt !== input.attempt || !machine.projectId
        || machine.status === "archived" || input.operatorId !== undefined
        && (unitRun.unitId !== input.operatorId || (await this.getExecutionUnit(transaction, input.operatorId))?.kind !== "operator")) throw new Error("MACHINE_OUTPUT_CONTEXT_INVALID");
      const submitted: MachineProducerProof = {
        machine: machine.id, ...(input.operatorId && { operator: input.operatorId }), runId: input.runId,
        unitRunId: input.unitRunId, attempt: input.attempt, callId: input.callId,
        ...(input.revisionId && { revisionId: input.revisionId }), ...(input.ownershipDigest && { ownershipDigest: input.ownershipDigest }),
        ...(input.configurationTaskRef && { configurationTaskRef: input.configurationTaskRef }),
      };
      const registration = await transaction.query<RegistrationRow>(callRegistration).get(machine.id, input.callId, unitRun.id, unitRun.attempt);
      const { proof, projectId, saved, shared } = verifyRegistration(registration, machine, unitRun, run.businessSystemId, submitted, input.products);
      if (!isMachineProducerProof(proof)) throw new Error("MACHINE_PRODUCER_REQUIRED");
      if (shared && !await transaction.query("SELECT id FROM business_systems WHERE id=? AND status='active'").get(machine.businessSystemId))
        throw new Error("MACHINE_SHARED_OUTPUT_UNAUTHORIZED");
      const outputs: string[] = [];
      for (const [index, product] of input.products.entries()) {
        const rawRecordType = product.record_type ?? product.recordType;
        if (rawRecordType !== undefined && rawRecordType !== "artifact" && rawRecordType !== "material") throw new Error("MACHINE_PRODUCT_INVALID");
        const recordType = rawRecordType === "artifact" ? "artifact" : "material";
        const kind = typeof product.kind === "string" && product.kind.trim() ? product.kind : undefined;
        const summary = typeof product.summary === "string" && product.summary.trim() ? product.summary : undefined;
        if (!kind || !summary) throw new Error("MACHINE_PRODUCT_INVALID");
        const ref = typeof product.ref === "string" && product.ref.trim() ? product.ref : `machine://${machine.id}/${input.callId}/${index}`;
        const productInputs = Array.isArray(product.inputs) ? product.inputs.filter((value): value is string => typeof value === "string") : unitRun.inputs;
        const productLineage = Array.isArray(product.lineage) ? product.lineage.filter((value): value is string => typeof value === "string") : unitRun.inputs;
        const records=await this.resolveBusinessRunMaterialRefs(run.businessSystemId,input.runId,
          [...new Set([...productInputs,...productLineage])].filter(ref=>/^(?:material|artifact|record):\/\//.test(ref)),transaction);
        if(records.some(row=>!row.record))throw new Error("MACHINE_PRODUCT_INPUT_INVALID");
        const declaredFiles = product.files;
        if (declaredFiles !== undefined && (!Array.isArray(declaredFiles) || declaredFiles.some((file) => {
          if (!file || typeof file !== "object" || Array.isArray(file)) return true;
          const item = file as Record<string, unknown>;
          return typeof item.ref !== "string" || !/^cas:\/\/sha256:[0-9a-f]{64}$/.test(item.ref)
            || !/^sha256:[0-9a-f]{64}$/.test(String(item.digest)) || !Number.isSafeInteger(item.size) || (item.size as number) < 0;
        }))) throw new Error("MACHINE_PRODUCT_FILE_INVALID");
        if (shared && Array.isArray(declaredFiles)) {
          for (const file of declaredFiles) {
            const matches = await transaction.query<{ id: string; ref: string }>(sharedFileGrant).all(projectId, file.digest, file.size);
            if (file.ref !== "cas://" + file.digest || !permittedInputFile(matches, unitRun.inputs)) throw new Error("MACHINE_PRODUCT_FILE_UNAUTHORIZED");
          }
        }
        const existing = await transaction.query("SELECT * FROM artifacts WHERE project_id=? AND ref=? ORDER BY created_at,id LIMIT 1").get(projectId, ref) as any;
        if (existing) {
          const previous = { ...parseJson(existing.metadata), id: existing.id, projectId: existing.project_id, kind: existing.kind, ref: existing.ref, createdAt: existing.created_at } as Artifact;
          if (!sameMachineProducerProof(previous.producer, proof) || previous.kind !== kind || (previous.recordType ?? recordType) !== recordType)
            throw new Error("MACHINE_OUTPUT_IDENTITY_CONFLICT");
          const key = `${recordType}://${previous.id}`;
          const original = await transaction.query<{ producer: string }>(originalReceipt).get(unitRun.id, proof.attempt, previous.id);
          confirmExisting(original, proof, key, saved?.registered?.[index]);
          if (proof.attempt < unitRun.attempt) await transaction.query(productReceiptInsert(this.dbDialect))
            .run(...productReceiptValues(unitRun.id, unitRun.attempt, previous.id, proof, productPortId(product), true));
          outputs.push(key);
          continue;
        }
        if (saved?.registered) throw new Error("MACHINE_OUTPUT_ORIGINAL_MISSING");
        const artifact = await this.createArtifactInTransaction(transaction, {
          projectId, recordType, kind, ref, summary,
          title: typeof product.title === "string" ? product.title : undefined,
          description: typeof product.description === "string" ? product.description : undefined,
          purpose: typeof product.purpose === "string" ? product.purpose : undefined,
          status: typeof product.status === "string" ? product.status : "produced",
          producer: proof,
          files: Array.isArray(product.files) ? product.files as Artifact["files"] : undefined,
          inputs: productInputs,
          outputs: Array.isArray(product.outputs) ? product.outputs.filter((value): value is string => typeof value === "string") : [],
          lineage: productLineage,
          metadata: {
            schema: "mao.business-record/1",
            machine_output: true,
            ...(product.metadata && typeof product.metadata === "object" ? product.metadata as Record<string, unknown> : {}),
            ...(product.evidence && typeof product.evidence === "object" && !Array.isArray(product.evidence) ? { evidence: product.evidence } : {}),
            ...(productPortId(product) && { portId: productPortId(product) }),
          },
        }, { run });
        if (!isMachineProducerProof(artifact.producer)) throw new Error("MACHINE_PRODUCER_REQUIRED");
        const fileGrants = (artifact.files ?? []).flatMap((file, position) => typeof file.digest === "string" && typeof file.size === "number"
          ? [{ position, digest: file.digest, size: file.size }] : []);
        if (fileGrants.length) await this.registerUnitArtifactFiles(transaction, artifact, fileGrants);
        for(const write of machineProductHistory(this.dbDialect,artifact,records))await transaction.query(write.sql).run(...write.args);
        const conversionInputs = [...new Set([...productInputs, ...productLineage])];
        if (conversionInputs.length) {
          const conversionKind = typeof product.conversionKind === "string" && product.conversionKind.trim() ? product.conversionKind : "record-production";
          const conversionSummary = typeof product.conversionSummary === "string" && product.conversionSummary.trim() ? product.conversionSummary : summary;
          await this.createBusinessConversionInTransaction(transaction, {
            businessSystemId: run.businessSystemId, kind: conversionKind, summary: conversionSummary, status: "completed",
            inputs: conversionInputs, outputs: [artifact.ref], producer: proof,
            metadata: { artifact_id: artifact.id, machine_output: true, schema: "mao.business-record/1" },
          }, run.id);
        }
        await transaction.query(productReceiptInsert(this.dbDialect))
          .run(...productReceiptValues(unitRun.id, proof.attempt, artifact.id, proof, productPortId(product)));
        if (proof.attempt < unitRun.attempt) await transaction.query(productReceiptInsert(this.dbDialect))
          .run(...productReceiptValues(unitRun.id, unitRun.attempt, artifact.id, proof, productPortId(product), true));
        outputs.push(`${artifact.recordType ?? recordType}://${artifact.id}`);
      }
      if (saved && !saved.registered) await transaction.query("UPDATE authored_machine_calls SET output=? WHERE id=?")
        .run(json({ ...saved, registered: outputs }), input.callId);
      return outputs;
    });
  }

  async listArtifacts(projectId: string): Promise<Artifact[]> {
    const rows = await this.db.query(`SELECT * FROM artifacts WHERE project_id=? AND NOT EXISTS (
      SELECT 1 FROM projects AS project JOIN business_recycle_bin AS recycle ON recycle.business_system_id=project.business_system_id
      WHERE project.id=artifacts.project_id) ORDER BY created_at,id`).all(projectId);
    return rows.map((row: any) => {
      const stored = parseJson(row.metadata);
      return { ...stored, id: row.id, projectId: row.project_id, sourceId: row.source_id ?? undefined,
        kind: row.kind, ref: row.ref, phaseKey: typeof stored.phase_key === "string" ? stored.phase_key : stored.phaseKey,
        version: typeof stored.version === "string" ? stored.version : undefined,
        supersedes: typeof stored.supersedes === "string" ? stored.supersedes : undefined,
        createdAt: row.created_at } as Artifact;
    });
  }

  async listBusinessSystemArtifacts(businessSystemId: string): Promise<Artifact[]> {
    const rows = await this.db.query(`SELECT artifacts.* FROM artifacts JOIN projects ON projects.id=artifacts.project_id
      WHERE projects.business_system_id=? AND NOT EXISTS (
        SELECT 1 FROM business_recycle_bin AS recycle WHERE recycle.business_system_id=projects.business_system_id)
      ORDER BY artifacts.created_at,artifacts.id`).all(businessSystemId);
    return rows.map(row => this.systemArtifactFromRow(row));
  }

  private systemArtifactFromRow(row: any): Artifact {
    const stored = parseJson(row.metadata);
    return { ...stored, id: row.id, projectId: row.project_id, sourceId: row.source_id ?? undefined,
      kind: row.kind, ref: row.ref, phaseKey: typeof stored.phase_key === "string" ? stored.phase_key : stored.phaseKey,
      version: typeof stored.version === "string" ? stored.version : undefined,
      supersedes: typeof stored.supersedes === "string" ? stored.supersedes : undefined,
      createdAt: row.created_at } as Artifact;
  }

  private webAssetFromRow(row: any) {
    const artifact = this.artifactFromRow(row);
    artifact.recordType = artifact.recordType === "material" || (artifact as { record_type?: string }).record_type === "material" ? "material" : "artifact";
    return { artifact, systemId: row.business_system_id };
  }

  async webAssetById(id: string) {
    const row = await this.db.query(`SELECT a.*,p.business_system_id FROM artifacts a JOIN projects p ON p.id=a.project_id
      WHERE a.id=? AND p.business_system_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM business_recycle_bin r WHERE r.business_system_id=p.business_system_id)`).get(id);
    return row ? this.webAssetFromRow(row) : undefined;
  }

  async projectAssetWindow(projectIds: string[], limit: number, older?: { createdAt: string; id: string }, filter: AssetFilter = "all") {
    if (!projectIds.length) return { records: [], total: 0, olderCursor: null };
    return readSnapshot(this.db, async db => {
      const query = assetWindowQueries(projectIds, limit, older, db.dialect, filter);
      const total = Number((await db.query(query.count).get(...projectIds))!.total);
      const rows = await db.query(query.page).all(...query.params);
      const records = rows.slice(0, limit).map(row => this.webAssetFromRow(row));
      const last = records.at(-1)?.artifact;
      return { records, total, olderCursor: last && rows.length > limit
        ? Buffer.from(JSON.stringify({ created_at: last.createdAt, id: last.id })).toString("base64url") : null };
    });
  }

  private async runOutputGroups(db: AsyncStateDatabase, businessSystemId: string, runId: string): Promise<UnitOutputs[]> {
    const rows = await db.query<{ id: string; attempt: number; outputs: string; binding: string | null; project_id: string | null }>(`
      SELECT u.id,u.attempt,u.outputs,e.binding,b.project_id FROM unit_runs u
      JOIN business_runs r ON r.id=u.run_id
      LEFT JOIN async_unit_execution e ON e.unit_run_id=u.id LEFT JOIN business_units b ON b.id=u.unit_id
      WHERE r.business_system_id=? AND u.run_id=? ORDER BY u.id`).all(businessSystemId, runId);
    return rows.flatMap(row => {
      const refs = JSON.parse(row.outputs) as string[];
      if (!refs.length) return [];
      const projectId = row.binding ? (JSON.parse(row.binding) as UnitExecution).unit.projectId : row.project_id ?? undefined;
      return [{ unitRunId: row.id, attempt: Number(row.attempt), projectId, refs }];
    });
  }

  async resolveRunDeliveryOutputs(businessSystemId: string, runId: string, snapshot: unknown) {
    const groups: UnitOutputs[] = Array.isArray(snapshot) ? snapshot.filter(group =>
      typeof group?.unitRunId === "string" && Number.isSafeInteger(group.attempt) && Array.isArray(group.refs)
      && group.refs.every((ref: unknown) => typeof ref === "string")) : await this.runOutputGroups(this.db, businessSystemId, runId);
    const byId = new Map<string, Artifact>();
    const byRef = new Map<string, Artifact[]>();
    for (const { ids, names } of deliveryRefBatches(groups.flatMap(group => group.refs))) {
      const rows = await this.db.query(`SELECT a.* FROM artifacts a JOIN projects p ON p.id=a.project_id
        WHERE p.business_system_id=? AND (a.id IN (${ids.sql}) OR a.ref IN (${names.sql}))
        AND NOT EXISTS (SELECT 1 FROM business_recycle_bin r WHERE r.business_system_id=p.business_system_id)
        ORDER BY a.created_at DESC,a.id DESC`).all(businessSystemId, ...ids.params, ...names.params);
      for (const row of rows) {
        const record = this.artifactFromRow(row);
        if (byId.has(record.id)) continue;
        byId.set(record.id, record);
        const matches = byRef.get(record.ref) ?? [];
        matches.push(record);
        byRef.set(record.ref, matches);
      }
    }
    const resolved = new Map<string, { ref: string; record: Artifact }>();
    for (const group of groups) {
      for (const ref of group.refs) {
        const matches = byRef.get(ref) ?? [];
        // A called Machine can produce a record outside its Operator's project.
        const record = matches.find(({ producer }) => producer?.runId === runId && producer.unitRunId === group.unitRunId && producer.attempt === group.attempt)
          ?? byId.get(deliveryRecordId(ref))
          ?? matches.find(item => item.projectId === group.projectId);
        if (record) resolved.set(record.id, { ref, record });
      }
    }
    return [...resolved.values()];
  }

  async projectDeliveryLineage(projectId: string, refs: string[]): Promise<string[]> {
    const result: string[] = [];
    for (const { batch, ids, names } of deliveryRefBatches(refs)) {
      const rows = await this.db.query<{ id: string; ref: string }>(`SELECT id,ref FROM artifacts
        WHERE project_id=? AND (id IN (${ids.sql}) OR ref IN (${names.sql}))`).all(projectId, ...ids.params, ...names.params);
      const localIds = new Set(rows.map(row => row.id)), localRefs = new Set(rows.map(row => row.ref));
      result.push(...batch.filter(ref => localIds.has(deliveryRecordId(ref)) || localRefs.has(ref)));
      if (result.length >= 100) break;
    }
    return result.slice(0, 100);
  }

  async resolveBusinessMaterialRefs(businessSystemId: string, refs: readonly string[], db = this.db, requireDelivery = false): Promise<Array<{ ref: string; record?: Artifact }>> {
    const gate = requireDelivery ? ", " + selectArtifactGate : "";
    const byId = db.query(`SELECT artifact.*${gate} FROM artifacts AS artifact JOIN projects AS project ON project.id=artifact.project_id
      WHERE artifact.id=? AND project.business_system_id=? AND NOT EXISTS (
        SELECT 1 FROM business_recycle_bin AS recycle WHERE recycle.business_system_id=project.business_system_id)`);
    const byRef = db.query(`SELECT artifact.*${gate} FROM artifacts AS artifact JOIN projects AS project ON project.id=artifact.project_id
      WHERE artifact.ref=? AND project.business_system_id=? AND NOT EXISTS (
        SELECT 1 FROM business_recycle_bin AS recycle WHERE recycle.business_system_id=project.business_system_id)
      ORDER BY artifact.created_at DESC,artifact.id DESC LIMIT 1`);
    return Promise.all([...new Set(refs)].map(async (ref) => {
      const row = await byId.get(ref.replace(/^(?:artifact|record|material):\/\//, ""), businessSystemId) ?? await byRef.get(ref, businessSystemId);
      return { ref, record: row && deliveryAvailable(row) ? this.artifactFromRow(row) : undefined };
    }));
  }

  async invalidBusinessInputRefs(businessSystemId: string, refs: readonly string[], requireComplete = false): Promise<string[]> {
    const explicit = refs.filter((ref) => /^(?:artifact|record|material):\/\//.test(ref));
    return (await this.resolveBusinessMaterialRefs(businessSystemId, explicit, this.db, requireComplete))
      .flatMap(({ ref, record }) => !record || (requireComplete && record.status === "partial") ? [ref] : []);
  }

  async factoryRunInputCandidates(targetSystemId: string, canRead: FactoryInputAccess, refs?: string[], db = this.db) {
    const { sql, params } = factoryInputAssetsQuery(targetSystemId, refs, refs !== undefined && this.dbDialect !== "sqlite");
    const assets = await db.query<FactoryInputAssetRow>(sql).all(...params);
    const outputs = assets.length ? await db.query<FactoryInputOutputRow>(selectFactoryInputOutputs).all(targetSystemId) : [];
    return factoryInputCandidates(assets, outputs, canRead, (row) => this.artifactFromRow(row));
  }

  async rawRunInputs(systemId: string, db = this.db) {
    const assets = await db.query<FactoryInputAssetRow>(selectLocalInputAssets).all(systemId);
    const outputs = assets.length ? await db.query<FactoryInputOutputRow>(selectLocalInputOutputs).all(systemId) : [];
    return rawFactoryInputs(assets, outputs, (row) => this.artifactFromRow(row));
  }

  async resolveBusinessRunMaterialRefs(businessSystemId: string, runId: string, refs: readonly string[], db = this.db): Promise<RunMaterialReference[]> {
    const upstream = db.query(selectRunUpstreamInput);
    const files = db.query<RunInputFileRow>(selectRunUpstreamInputFiles);
    return Promise.all((await this.resolveBusinessMaterialRefs(businessSystemId, refs, db, true)).map(async ({ ref, record }) => {
      const granted = await upstream.get(runId, businessSystemId, ref);
      if (!granted) return { ref, record };
      if (!deliveryAvailable(granted)) return { ref };
      const artifact = this.artifactFromRow(granted);
      const upstreamFiles = artifact.files?.length ? (await files.all(runId, businessSystemId, ref)).map(runInputFileFromRow) : [];
      return { ref, record: artifact, upstream: true, upstreamFiles };
    }));
  }

  async invalidBusinessRunInputRefs(businessSystemId: string, runId: string, refs: readonly string[], db = this.db): Promise<string[]> {
    return (await this.resolveBusinessRunMaterialRefs(businessSystemId, runId, refs.filter((ref) => /^(?:artifact|material|record):\/\//.test(ref)), db))
      .flatMap(({ ref, record }) => record ? [] : [ref]);
  }

  private artifactFromRow(row: any): Artifact {
    const stored = parseJson(row.metadata);
    const metadata = stored.metadata && typeof stored.metadata === "object" && !Array.isArray(stored.metadata) ? stored.metadata : stored;
    const recordType = stored.recordType ?? stored.record_type;
    return { ...stored, metadata, recordType, id: row.id, projectId: row.project_id, sourceId: row.source_id ?? undefined,
      kind: row.kind, ref: row.ref, createdAt: row.created_at } as Artifact;
  }

  async updateArtifactMetadata(id: string, patch: Record<string, unknown>): Promise<Artifact | undefined> {
    const row = await this.db.query("SELECT * FROM artifacts WHERE id=?").get(id) as any;
    if (!row) return undefined;
    const metadata = { ...parseJson(row.metadata), ...patch };
    await this.db.query("UPDATE artifacts SET metadata=? WHERE id=?").run(json(metadata), id);
    return { ...metadata, id: row.id, projectId: row.project_id, sourceId: row.source_id ?? undefined, kind: row.kind, ref: row.ref, createdAt: row.created_at } as Artifact;
  }

  async registerArtifactFiles(artifactId: string, files: ReadonlyArray<{ position: number; digest: string; size: number }>): Promise<void> {
    await this.atomic(async (transaction) => {
      for (const file of files) {
        await transaction.query("DELETE FROM artifact_file_grants WHERE artifact_id=? AND position=?").run(artifactId, file.position);
        await transaction.query("INSERT INTO artifact_file_grants(artifact_id,position,digest,size) VALUES (?,?,?,?)").run(artifactId, file.position, file.digest, file.size);
      }
    });
  }

  async artifactFileGrants(artifactIds: readonly string[], businessSystemId?: string, db = this.db): Promise<Array<AsyncArtifactFileGrant & { artifactId: string }>> {
    if (!artifactIds.length) return [];
    const inClause = buildInClause(artifactIds);
    const rows = await db.query(`SELECT file_grant.artifact_id,file_grant.position,file_grant.digest,file_grant.size FROM artifact_file_grants AS file_grant
      JOIN artifacts AS artifact ON artifact.id=file_grant.artifact_id JOIN projects AS project ON project.id=artifact.project_id
      WHERE file_grant.artifact_id IN (${inClause.sql})${businessSystemId === undefined ? "" : " AND project.business_system_id=?"}
      AND NOT EXISTS (SELECT 1 FROM business_recycle_bin AS recycle WHERE recycle.business_system_id=project.business_system_id)
      ORDER BY file_grant.artifact_id,file_grant.position`).all(...inClause.params, ...(businessSystemId === undefined ? [] : [businessSystemId]));
    return rows.map((row: any) => ({ artifactId: row.artifact_id, position: Number(row.position), digest: row.digest, size: Number(row.size) }));
  }

  async projectArtifactFile(projectId: string, artifactId: string, digest: string): Promise<{ size: number; path?: string; mediaType?: string } | undefined> {
    const row = await this.db.query<{ size: number; position: number; metadata: string }>(`SELECT file_grant.size,file_grant.position,artifact.metadata
      FROM artifact_file_grants AS file_grant JOIN artifacts AS artifact ON artifact.id=file_grant.artifact_id
      WHERE artifact.project_id=? AND artifact.id=? AND file_grant.digest=? AND NOT EXISTS (
        SELECT 1 FROM projects AS project JOIN business_recycle_bin AS recycle ON recycle.business_system_id=project.business_system_id
        WHERE project.id=artifact.project_id) ORDER BY file_grant.position LIMIT 1`).get(projectId, artifactId, digest);
    if (!row) return undefined;
    const files = parseJson(row.metadata).files;
    const file = Array.isArray(files) ? files[row.position] : undefined;
    return {
      size: Number(row.size),
      ...(typeof file?.path === "string" ? { path: file.path } : {}),
      ...(typeof file?.mediaType === "string" ? { mediaType: file.mediaType } : {}),
    };
  }

  private async registerUnitArtifactFiles(transaction: AsyncStateDatabase, artifact: Artifact, grants: readonly AsyncArtifactFileGrant[]): Promise<void> {
    const existing = await transaction.query<AsyncArtifactFileGrant>("SELECT position,digest,size FROM artifact_file_grants WHERE artifact_id=?").all(artifact.id);
    if (existing.length && (existing.length !== grants.length || existing.some((entry) => !grants.some((grant) => Number(entry.position) === grant.position && entry.digest === grant.digest && Number(entry.size) === grant.size)))) {
      throw new Error("record reference already has different file grants");
    }
    for (const { position, digest, size } of grants) {
      const file = artifact.files?.[position];
      if (!file || file.ref !== `cas://${digest}` || !/^sha256:[0-9a-f]{64}$/.test(digest) || !Number.isSafeInteger(size) || size < 0) throw new Error("artifact file grant does not match a declared file");
      if (!existing.length) await transaction.query("INSERT INTO artifact_file_grants(artifact_id,position,digest,size) VALUES (?,?,?,?)").run(artifact.id, position, digest, size);
    }
  }

  async findBusinessRun(input: { businessSystemId: string; externalId?: string; idempotencyKey?: string }): Promise<BusinessRun | undefined> {
    const row = input.idempotencyKey
      ? await this.db.query(`SELECT * FROM business_runs WHERE business_system_id=? AND idempotency_key=? AND NOT EXISTS (
          SELECT 1 FROM business_recycle_bin AS recycle WHERE recycle.business_system_id=business_runs.business_system_id)`).get(input.businessSystemId, input.idempotencyKey)
      : input.externalId
      ? await this.db.query(`SELECT * FROM business_runs WHERE business_system_id=? AND external_id=? AND NOT EXISTS (
          SELECT 1 FROM business_recycle_bin AS recycle WHERE recycle.business_system_id=business_runs.business_system_id)`).get(input.businessSystemId, input.externalId)
      : null;
    return row ? this.businessRunFromRow(row) : undefined;
  }

  async findLegacyForemanBusinessRun(businessSystemId: string, inboxId: string, idempotencyKey?: string): Promise<BusinessRun | undefined> {
    if (!idempotencyKey?.startsWith(`foreman:${inboxId}:`)) return undefined;
    const run = await this.findBusinessRun({ businessSystemId, idempotencyKey });
    return run?.trigger === "foreman" && run.idempotencyKey === idempotencyKey ? run : undefined;
  }

  async rebuildBusinessRun(systemId: string, source: RebuildSource) {
    return this.atomic(async (db) => {
      const system = await this.lockAvailableBusinessSystem(db, systemId);
      const original = await this.lockBusinessRun(db, source.runId);
      const owner = await db.query<RebuildOwner>(rebuildOwner)
        .get(systemId, source.runId, source.unitRunId, source.attempt, source.inboxId);
      if (!system || !original || original.businessSystemId !== systemId || !owner) throw new RunRebuildError("UNAVAILABLE");
      const prior = await db.query<RebuildLink>(rebuildLink).get(source.runId);
      if (prior) {
        const existing = await this.lockBusinessRun(db, prior.run_id);
        const receipt = rebuildReceipt(source, existing, prior, source.projectId, owner);
        return receipt;
      }
      const before = await db.query<RebuildUnit>(rebuildUnits).all(original.id);
      const attempts = (await asyncTableColumns(db, "machine_attempts")).size > 0;
      const risk = await db.query(replayRisk(this.dbDialect, attempts)).get(original.id);
      const plan = rebuildPlan(system, original, source, owner, before, Boolean(risk));
      const run = await this.insertBusinessRun(db, plan);
      const after = await db.query<RebuildUnit>(rebuildUnits).all(run.id);
      const contract = checkRebuiltUnits(source, before, after);
      const receipt = rebuildReceipt(source, run);
      const at = this.timestamp();
      for (const [sql, ...values] of rebuildWrites(source, owner, run, contract.digest, at)) await db.query(sql).run(...values);
      await this.recordActionReceiptIn(db, `action:${owner.signal_id}`, "applied", receipt, "operator-resource-rebuilt", at);
      await this.appendEventWith(db, "run.rebuilt", { ...receipt, runId: run.id, businessSystemId: systemId });
      return receipt;
    });
  }

  async createBusinessRunResult(input: { businessSystemId: string; trigger?: string; metadata?: Record<string, unknown>; externalId?: string; idempotencyKey?: string; inputs?: string[]; parameters?: unknown; dispatch?: boolean; factory?: FactoryRunRequest; upstream?: FactoryInputSelection; rawInputs?: string[]; mailboxProjectId?: string; verificationFor?: OperatorFaultVerification }, foremanInboxId?: string): Promise<{ run: BusinessRun; duplicate: boolean }> {
    if (input.trigger === packageAcceptanceTrigger) throw new Error("BUSINESS_IDEMPOTENCY_RESERVED");
    if (foremanInboxId) {
      return this.atomic(async (transaction) => {
        const source = await transaction.query<{ metadata: string }>(`SELECT talk.metadata FROM foreman_outbox AS inbox
          JOIN business_talk_messages AS talk ON talk.id=inbox.message_id WHERE inbox.id=? AND inbox.status='claimed'`).get(foremanInboxId);
        if (!source) throw new Error("Foreman source was not found or is inactive");
        const legacy = await this.findLegacyForemanBusinessRun(input.businessSystemId, foremanInboxId, input.idempotencyKey);
        if (legacy) return { run: legacy, duplicate: true };
        const projectId = parseJson(source.metadata).project_id;
        const project = typeof projectId === "string" ? await transaction.query<{ business_system_id: string }>(
          "SELECT business_system_id FROM projects WHERE id=?",
        ).get(projectId) : undefined;
        const run = await this.insertBusinessRun(transaction, { ...input, trigger: "foreman", externalId: undefined, idempotencyKey: undefined });
        await transaction.query("INSERT INTO async_foreman_run_results(run_id,source_inbox_id,project_id) VALUES (?,?,?)")
          .run(run.id, foremanInboxId, project?.business_system_id === run.businessSystemId ? projectId : null);
        if (run.status === "failed") {
          const event = await this.appendEventWith(transaction, "run.failed", { runId: run.id, businessSystemId: run.businessSystemId, status: run.status });
          await this.recordForemanRunResult(transaction, run.id, run.status, event.seq);
        }
        return { run, duplicate: false };
      });
    }
    const externalId = input.externalId?.trim() || undefined;
    const idempotencyKey = input.idempotencyKey?.trim() || undefined;
    const key = idempotencyKey?.toLowerCase();
    if (key?.startsWith("foreman:") || key?.startsWith(packageAcceptanceKeyPrefix)) throw new Error("BUSINESS_IDEMPOTENCY_RESERVED");
    const existingByExternal = externalId ? await this.findBusinessRun({ businessSystemId: input.businessSystemId, externalId }) : undefined;
    const existingByIdempotency = idempotencyKey ? await this.findBusinessRun({ businessSystemId: input.businessSystemId, idempotencyKey }) : undefined;
    if (existingByExternal && existingByIdempotency && existingByExternal.id !== existingByIdempotency.id) throw new Error("external_id and idempotency_key address different business runs");
    const existing = existingByIdempotency ?? existingByExternal;
    if (existing) return { run: existing, duplicate: true };
    try {
      const run = await this.atomic((transaction) => this.insertBusinessRun(transaction, { ...input, externalId, idempotencyKey }));
      return { run, duplicate: false };
    } catch (error) {
      if (externalId || idempotencyKey) {
        const byExternal = externalId ? await this.findBusinessRun({ businessSystemId: input.businessSystemId, externalId }) : undefined;
        const byKey = idempotencyKey ? await this.findBusinessRun({ businessSystemId: input.businessSystemId, idempotencyKey }) : undefined;
        if (byExternal && byKey && byExternal.id !== byKey.id) throw new Error("external_id and idempotency_key address different business runs");
        const duplicate = byKey ?? byExternal;
        if (duplicate) return { run: duplicate, duplicate: true };
      }
      throw error;
    }
  }

  async findPackageAcceptanceRun(systemId: string, key?: string, db = this.db): Promise<BusinessRun | undefined> {
    const select = `SELECT * FROM business_runs WHERE business_system_id=? AND ${this.triggerColumn}=?`;
    const row = key === undefined
      ? await db.query(select + " ORDER BY created_at DESC,id DESC LIMIT 1").get(systemId, packageAcceptanceTrigger)
      : await db.query(select + " AND idempotency_key=?").get(systemId, packageAcceptanceTrigger, packageAcceptanceKeyPrefix + key);
    return row ? this.businessRunFromRow(row) : undefined;
  }

  async startPackageAcceptanceRun(system: BusinessSystem, key: string, metadata: Record<string, unknown>, inputs: string[]): Promise<BusinessRun> {
    return this.atomic(async (db) => {
      await db.query("UPDATE business_systems SET updated_at=updated_at WHERE id=?").run(system.id);
      const current = await db.query<{ metadata: string }>("SELECT metadata FROM business_systems WHERE id=?").get(system.id);
      if (!current || current.metadata !== json(system.metadata)) throw new Error("business system changed during acceptance");
      const previous = await this.findPackageAcceptanceRun(system.id, key, db);
      if (previous) return previous;
      const running = await db.query(`SELECT id FROM business_runs WHERE business_system_id=? AND ${this.triggerColumn}=? AND status IN ('queued','running','paused','waiting_resources')`)
        .get(system.id, packageAcceptanceTrigger);
      if (running) throw new Error("another package acceptance run is active");
      return this.insertBusinessRun(db, {
        businessSystemId: system.id, trigger: packageAcceptanceTrigger, idempotencyKey: packageAcceptanceKeyPrefix + key,
        metadata, inputs,
      }, true);
    });
  }

  async verifyPackageAcceptanceExecution(systemId: string, runId: string, db: AsyncStateDatabase): Promise<void> {
    const active = await db.query(`SELECT id FROM business_runs WHERE business_system_id=? AND ${this.triggerColumn}=? AND status IN ('queued','running','paused','waiting_resources')`)
      .get(systemId, packageAcceptanceTrigger);
    if (active) throw new Error("another package acceptance run is active");
    const run = await db.query<{ status: string }>(`SELECT status FROM business_runs WHERE id=? AND business_system_id=? AND ${this.triggerColumn}=?`)
      .get(runId, systemId, packageAcceptanceTrigger);
    const rows = await db.query<{ id: string; unit_id: string; status: string }>("SELECT id,unit_id,status FROM unit_runs WHERE run_id=?").all(runId);
    if (run?.status !== "completed" || !rows.length || rows.some(({ status }) => status !== "completed")) {
      throw new Error("package acceptance run did not complete");
    }
    const system = await db.query<{ metadata: string }>("SELECT metadata FROM business_systems WHERE id=?").get(systemId);
    const graph = businessGraph(parseJson(system?.metadata));
    const current = await this.businessExecutionUnits(db, systemId, graph.nodes);
    if (current.length !== rows.length || current.some(({ id }) => !rows.some(({ unit_id }) => unit_id === id))) {
      throw new Error("buyer units changed during acceptance");
    }
    for (const { id, unit_id } of rows) {
      const unit = await this.getExecutionUnit(db, unit_id);
      const executed = await this.getUnitExecution(id, db);
      if (!unit || !executed) throw new Error("buyer units changed during acceptance");
      const snapshot = await this.captureUnitExecution(db, unit);
      const configuration = ({ unit, profile, credentialRef, revision }: UnitExecution) => {
        const { status: _status, updatedAt: _updatedAt, ...definition } = unit;
        return { definition, profile, credentialRef, revision };
      };
      if (json(configuration(snapshot)) !== json(configuration(executed))) {
        throw new Error("buyer execution configuration changed during acceptance");
      }
    }
  }

  private async businessExecutionUnits(db: AsyncStateDatabase, systemId: string, nodes?: ReadonlySet<string>) {
    const units = await db.query<{ id: string; kind: BusinessUnit["kind"]; metadata: string }>(
      "SELECT id,kind,metadata FROM business_units WHERE business_system_id=? AND status<>'archived' ORDER BY created_at,id",
    ).all(systemId);
    return units.filter(({ id, kind, metadata }) => (!nodes || nodes.has(id)) && !callableMachineUnit({ kind, metadata: parseJson(metadata) }));
  }

  private async insertBusinessRun(transaction: AsyncStateDatabase, input: Parameters<AsyncBusinessStore["createBusinessRunResult"]>[0], packageAcceptance = false, factoryRootRunId?: string): Promise<BusinessRun> {
    const { externalId, idempotencyKey } = input;
    const timestamp = this.timestamp();
    const system = await this.lockAvailableBusinessSystem(transaction, input.businessSystemId);
    if (!system) throw new Error("business system was not found");
    const metadata = system.metadata;
    if (businessSystemDisabled(system)) throw new Error("BUSINESS_SYSTEM_DISABLED");
    const registry=await registryRunRelease(transaction,input.metadata?.kernel);
    const acceptanceState = (metadata.portability as { state?: string } | undefined)?.state;
    if (acceptanceState === "rolled_back" || (acceptanceState === "needs_acceptance") !== packageAcceptance) {
      throw new Error("BUSINESS_ACCEPTANCE_REQUIRED");
    }
    if (!packageAcceptance && typeof metadata.bundleInstallationId === "string") {
      const installation = await transaction.query<{ state: string }>("SELECT state FROM archive_bundle_installations WHERE installation_id=?").get(metadata.bundleInstallationId);
      const peers = installation ? [] : await transaction.query<{ metadata: string }>("SELECT metadata FROM business_systems WHERE metadata LIKE ?").all(`%${metadata.bundleInstallationId}%`);
      if (acceptanceState !== "accepted" || (installation ? installation.state !== "accepted"
        : runAcceptanceFailure(system, peers.map(row => ({ metadata: parseJson(row.metadata) }))))) throw new Error("BUSINESS_ACCEPTANCE_REQUIRED");
    }
    if (input.upstream?.refs.length) await transaction.query("UPDATE business_sequences SET value=value WHERE name='factory_links'").run();
    const upstream = input.upstream?.refs.length ? await this.factoryRunInputCandidates(input.businessSystemId, input.upstream.canRead, input.upstream.refs, transaction) : [];
    const upstreamByRef = new Map(upstream.map((candidate) => [candidate.ref, candidate]));
    if (input.upstream?.refs.some((ref) => !upstreamByRef.has(ref))) throw new Error(upstreamInputUnavailable.code);
    if (input.rawInputs?.length) {
      const raw = new Set((await this.rawRunInputs(input.businessSystemId, transaction)).map(({ id }) => `material://${id}`));
      if (input.rawInputs.some((ref) => !raw.has(ref))) throw new Error(rawInputUnavailable.code);
    }
    const architecture = readBusinessArchitecture({ id: input.businessSystemId, metadata } as BusinessSystem);
    const graphReleaseId = activeGraphReleaseId(metadata, architecture);
    const publication=graphReleaseId ? await providerPublication(transaction,input.businessSystemId,graphReleaseId) : undefined;
    const machines = new Map<string, BusinessUnit>();
    if (architecture || publication?.strict) {
      const rows = await transaction.query("SELECT * FROM business_units WHERE business_system_id=? AND kind='machine'")
        .all(input.businessSystemId);
      for (const row of rows) {
        const unit = this.businessUnitFromRow(row);
        if(!publication?.strict||unit.status!=="archived")machines.set(unit.id,publishedUnit(publication,unit));
      }
    }
    const inputGraph = architecture ? architectureInputGraph(architecture) : metadata.graph;
    if (architecture) {
      const missingExternalInputs = architectureInputGraph(architecture).missingExternalInputs;
      if (missingExternalInputs.length) throw new Error("BUSINESS_INPUT_CONTRACT_MISSING");
    }
    const runInputs = [...new Set(businessRunInputs(inputGraph, [...(input.inputs ?? []), ...(input.rawInputs ?? []), ...(input.upstream?.refs ?? [])], input.parameters))];
    const graph = businessGraph(metadata);
    const executionUnits = await this.businessExecutionUnits(transaction, input.businessSystemId, graph.nodes);
    if (input.mailboxProjectId) {
      const visible = await transaction.query<{ id: string }>("SELECT id FROM business_units WHERE business_system_id=? AND project_id=? AND status<>'archived'")
        .all(input.businessSystemId, input.mailboxProjectId);
      requireProjectRunScope(input.mailboxProjectId, visible, executionUnits, architecture,
        await this.resolveBusinessMaterialRefs(input.businessSystemId, input.inputs ?? [], transaction));
    }
    const unitIds = new Set(executionUnits.map(({ id }) => id));
    const verification = input.verificationFor;
    let verifiedUnit: { id: string; contract: string } | undefined;
    if (verification) {
      await this.lockBusinessRun(transaction, verification.runId);
      const fault = await transaction.query<{ details: string; unit_id: string }>(operatorFaultVerificationSource)
        .get(input.businessSystemId, verification.runId, verification.unitRunId, verification.attempt, verification.inboxId);
      const unit = fault && await this.getExecutionUnit(transaction, fault.unit_id);
      const contract = fault && (JSON.parse(fault.details) as OperatorFaultDetails).outputContract;
      if (input.factory?.mode !== "debug" || !unit || !unitIds.has(unit.id) || contract === undefined || (freezeProduction(architecture, [], machines).get(unit.id)?.digest ?? operatorFaultContract(unit)) !== contract) {
        throw new Error(operatorFaultVerificationUnavailable);
      }
      const attempts = (await asyncTableColumns(transaction, "machine_attempts")).size > 0;
      if (await transaction.query(replayRisk(this.dbDialect, attempts)).get(verification.runId)) throw new RunRebuildError("UNSAFE");
      verifiedUnit = { id: unit.id, contract };
    }
    const edges = graph.edges.filter(({ source, target }) => unitIds.has(source) && unitIds.has(target));
    const { graphReleaseId: _suppliedRelease, publishedReleaseId: _suppliedPublication, factoryMode: _suppliedMode, ...runMetadata } = input.metadata ?? {};
    const kernel = runMetadata.kernel;
    if (kernel && typeof kernel === "object" && "registry_route" in kernel) {
      const { registry_route: _routingWitness, ...binding } = kernel;
      runMetadata.kernel = binding;
    }
    const coordination = runMetadata.coordination && typeof runMetadata.coordination === "object" && !Array.isArray(runMetadata.coordination)
      ? runMetadata.coordination as Record<string, unknown> : undefined;
    const requestedCoordinationId = typeof runMetadata.coordination_id === "string" ? runMetadata.coordination_id
      : typeof coordination?.coordination_id === "string" ? coordination.coordination_id : undefined;
    const contextRef = typeof runMetadata.context_ref === "string" ? runMetadata.context_ref
      : typeof coordination?.context_ref === "string" ? coordination.context_ref
      : typeof coordination?.contextRef === "string" ? coordination.contextRef : undefined;
    const value: BusinessRun = { id: this.uuid(), businessSystemId: input.businessSystemId, status: executionUnits.length ? "queued" : "failed",
      externalId, idempotencyKey, trigger: input.trigger ?? "manual",
      metadata: { ...runMetadata, ...(input.factory ? { factoryMode: input.factory.mode } : {}),
        ...(publication?.strict && {publishedReleaseId:publication.publicationId}), ...(graphReleaseId ? { graphReleaseId } : {}) },
      createdAt: timestamp, updatedAt: timestamp };
    const coordinationId = requestedCoordinationId ?? (contextRef === undefined ? undefined : value.id);
    await transaction.query(`INSERT INTO business_runs(id,business_system_id,status,${this.triggerColumn},metadata,external_id,idempotency_key,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)`)
      .run(value.id, value.businessSystemId, value.status, value.trigger, json(value.metadata), value.externalId ?? null, value.idempotencyKey ?? null, timestamp, timestamp);
    if (verification && verifiedUnit) await transaction.query(insertOperatorFaultVerification)
      .run(value.id, verification.unitRunId, verification.attempt, verifiedUnit.id, verifiedUnit.contract);
    for (const { id, ref } of upstream) await transaction.query(insertRunUpstreamInput).run(value.id, id, ref);
    await transaction.query("INSERT INTO async_business_run_plans(run_id,edges,dispatch_allowed) VALUES (?,?,?)")
      .run(value.id, json(edges), input.dispatch === false ? 0 : 1);
    if (input.factory?.mode === "start" && value.status === "queued") await this.planFactoryRunContinuations(transaction, value, factoryRootRunId, input.factory.canStartTarget, input.factory.join);
    const selectedRecords=await this.resolveBusinessRunMaterialRefs(input.businessSystemId,value.id,architecture?runInputs:
      runInputs.filter(ref=>/^(?:material|artifact|record):\/\//.test(ref)),transaction);
    const contracts = freezeProduction(architecture, selectedRecords, machines);
    if (input.dispatch !== false) requireProductionMachines(input.businessSystemId, contracts.values(), machines);
    const captured:CapturedUnit[]=[];
    for (const unit of executionUnits) {
      const unitRunId = this.uuid();
      const contract = contracts.get(unit.id);
      await transaction.query("INSERT INTO unit_runs(id,run_id,unit_id,status,session_id,inputs,outputs,error,coordination_id,context_ref,created_at,updated_at,production_contract) VALUES (?,?,?,'queued',NULL,?,'[]',NULL,?,?,?,?,?)")
        .run(unitRunId, value.id, unit.id, json(contract ? externalInputs(contract) : runInputs), coordinationId ?? null, contextRef ?? null, timestamp, timestamp, contract ? json(contract) : null);
      const current = await this.getExecutionUnit(transaction, unit.id);
      if (!current) throw new Error("BUSINESS_UNIT_NOT_FOUND");
      const definition=publishedUnit(publication,current);
      const binding=await this.captureUnitExecution(transaction, definition);
      await this.writeUnitExecution(transaction,unitRunId,binding);
      captured.push({unit:definition,unitRunId,revisionId:binding.revision?.id,profileId:binding.profile?.id,contractDigest:contract?.digest});
    }
    for(const write of freezeRunHistory(this.dbDialect,value,edges,captured,[...machines.values()].filter(m=>
      publication?.strict||[...contracts.values()].some(c=>c.primaryMachineId===m.id)),selectedRecords,architecture,publication,registry))
      await transaction.query(write.sql).run(...write.args);
    await this.appendEventWith(transaction, "run.created", {
      runId: value.id, businessSystemId: value.businessSystemId, externalId: value.externalId, idempotencyKey: value.idempotencyKey,
      status: value.status, trigger: value.trigger,
    });
    return value;
  }

  private async planFactoryRunContinuations(transaction: AsyncStateDatabase, run: BusinessRun, rootRunId = run.id, canStartTarget?: FactoryRunRequest["canStartTarget"], join?: FactoryJoin): Promise<void> {
    let edges: FactoryRunEdge[];
    if (rootRunId === run.id) {
      edges = factoryRunPlan(await transaction.query<FactoryRunEdge>(selectFactoryRunEdges).all(), run.businessSystemId, canStartTarget, join);
      if (!edges.length) return;
      await transaction.query("INSERT INTO factory_run_plans(root_run_id,edges) VALUES (?,?)").run(rootRunId, json(edges));
    } else {
      const plan = await transaction.query<{ edges: string }>("SELECT edges FROM factory_run_plans WHERE root_run_id=?").get(rootRunId);
      edges = plan ? JSON.parse(plan.edges) as FactoryRunEdge[] : [];
    }
    const insert = transaction.query(insertFactoryRunContinuation);
    for (const edge of edges) {
      if (edge.source_system_id === run.businessSystemId) await insert.run(run.id, edge.target_system_id, rootRunId);
    }
  }

  async listPendingFactoryRunContinuations(sourceRunId?: string) {
    const sql = selectPendingFactoryRunContinuations + (sourceRunId ? " AND continuation.source_run_id=?" : "")
      + " ORDER BY continuation.source_run_id,continuation.target_system_id";
    return (await this.db.query<FactoryRunContinuationRow>(sql).all(...(sourceRunId ? [sourceRunId] : []))).map(factoryRunContinuation);
  }

  async factoryContinuations(targetSystemId: string, canRead: (systemId: string) => boolean) {
    const history = factoryHistory(canRead);
    const query = this.db.query<FactoryStateRow>(selectTargetContinuations);
    for (let offset = 0; ; ) {
      const rows = await query.all(targetSystemId, offset);
      for (const check of history.append(rows)) check.accept(await this.db.query<{ id: string }>(check.sql).all(...check.params));
      if (history.complete(rows)) return history.items;
      offset += rows.length;
    }
  }

  async resolveFactoryRunContinuation(sourceRunId: string, targetSystemId: string, result: FactoryAdmission) {
    return this.atomic(async (transaction) => {
      const lock = this.dbDialect === "sqlite" ? "" : " FOR UPDATE";
      // Acquire the writer lock before reading competing joins on SQLite.
      if (!lock) await transaction.query("UPDATE business_systems SET updated_at=updated_at WHERE id=?").run(targetSystemId);
      // Expiry locks the target before removing its continuation rows.
      const system = await transaction.query<{ status: string; metadata: string }>("SELECT status,metadata FROM business_systems WHERE id=?" + lock).get(targetSystemId);
      const resume = "resume" in result ? result.resume : undefined;
      const expected = resume ? "waiting_inputs" : "pending";
      const row = await transaction.query<FactoryRunContinuationRow>(selectFactoryRunContinuation + lock).get(sourceRunId, targetSystemId, expected);
      if (!row) return undefined;
      const metadata = parseJson(system?.metadata);
      const bundle = typeof metadata.bundleInstallationId === "string" ? await transaction.query<{ metadata: string }>("SELECT metadata FROM business_systems").all() : [];
      const unavailable = factoryTargetUnavailable(system ?? undefined)
        ?? runAcceptanceFailure({ metadata }, bundle.map((candidate) => ({ metadata: parseJson(candidate.metadata) })))?.code;
      const plan = await transaction.query<{ edges: string }>(selectFactoryPlan).get(row.root_run_id);
      if (!plan) return undefined;
      const edges = JSON.parse(plan.edges) as FactoryRunEdge[];
      const policy = edges.find(edge => edge.target_system_id === targetSystemId)?.policy ?? "per_source";
      const claim = policy !== "per_source" ? await transaction.query<FactoryJoinClaim>(selectJoinClaim + lock).get(row.root_run_id, targetSystemId) : undefined;
      const sources = policy === "all_success" ? await transaction.query<FactoryRunContinuationRow>(selectJoinSources + lock).all(row.root_run_id, targetSystemId) : [];
      const decision = factoryJoinDecision(row, edges, claim, sources, result, system ? { id: targetSystemId, metadata } : undefined, unavailable);
      if (!decision) return undefined;
      if (decision.acquire) {
        await transaction.query(insertJoinClaim).run(row.root_run_id, targetSystemId, sourceRunId, json(decision.sourceRunIds));
        await transaction.query(releaseJoinWaits).run(row.root_run_id, targetSystemId);
      }
      const run = "metadata" in result && decision.status === "started"
        ? await this.insertBusinessRun(transaction, { businessSystemId: targetSystemId, trigger: "factory-line", metadata: result.metadata,
          inputs: resume?.inputs, parameters: resume?.parameters, rawInputs: resume?.rawInputs, upstream: resume?.upstream,
          dispatch: resume?.dispatch, factory: { mode: "start" } }, false, row.root_run_id)
        : undefined;
      const reason = decision.reason ?? (run?.status === "failed" ? "NO_EXECUTABLE_WORKSTATIONS" : undefined);
      const status = run?.status === "failed" ? "failed" : decision.status;
      await transaction.query(updateFactoryRunContinuation).run(status, run?.id ?? null, reason ?? null, sourceRunId, targetSystemId, expected);
      await this.appendEventWith(transaction, factoryRunDispatchEvent, { ...factoryRunContinuation(row), policy, status, childRunId: run?.id, reason });
      return run;
    });
  }

  private async businessRunPlan(database: AsyncStateDatabase, runId: string): Promise<{ edges: RunEdge[]; dispatchAllowed: boolean }> {
    const query = database.query<{ edges: string; dispatch_allowed: number }>("SELECT edges,dispatch_allowed FROM async_business_run_plans WHERE run_id=?");
    let plan = await query.get(runId);
    if (!plan) {
      const system = await database.query<{ metadata: string }>("SELECT system.metadata FROM business_systems AS system JOIN business_runs AS run ON system.id=run.business_system_id WHERE run.id=?").get(runId);
      if (!system) return { edges: [], dispatchAllowed: false };
      const units = await database.query<{ unit_id: string }>("SELECT unit_id FROM unit_runs WHERE run_id=?").all(runId);
      const unitIds = new Set(units.map(({ unit_id }) => unit_id));
      const edges = businessGraph(parseJson(system.metadata)).edges.filter(({ source, target }) => unitIds.has(source) && unitIds.has(target));
      await database.query(insertIgnore(this.dbDialect, "async_business_run_plans", ["run_id", "edges", "dispatch_allowed"], ["run_id"], ["?", "?", "?"]))
        .run(runId, json(edges), 1);
      plan = await query.get(runId);
    }
    return { edges: plan ? JSON.parse(plan.edges) as RunEdge[] : [], dispatchAllowed: booleanValue(plan?.dispatch_allowed) };
  }

  async getBusinessRunPlan(runId: string): Promise<{ edges: RunEdge[]; dispatchAllowed: boolean }> {
    return this.businessRunPlan(this.db, runId);
  }

  async listRecoverableBusinessRunIds(onlyTrigger?: typeof packageAcceptanceTrigger): Promise<string[]> {
    const rows = await this.db.query<{ id: string }>(`SELECT run.id FROM business_runs AS run JOIN business_systems AS system ON system.id=run.business_system_id AND system.status='active' LEFT JOIN async_business_run_plans AS plan ON plan.run_id=run.id
      WHERE run.status IN ('queued','running','failed') AND COALESCE(plan.dispatch_allowed,1)=1
      ${onlyTrigger ? `AND run.${this.triggerColumn}=? AND plan.run_id IS NOT NULL` : ""}
      AND EXISTS (SELECT 1 FROM unit_runs AS unit WHERE unit.run_id=run.id AND
        (unit.status='queued' OR (unit.status='waiting_resources' AND unit.error IN (${dispatchWaitClause.sql}))))
      ORDER BY run.created_at,run.id`).all(...(onlyTrigger ? [onlyTrigger] : []), ...dispatchWaitClause.params);
    return rows.map(({ id }) => id);
  }

  async recoverScriptRepairs() {
    await recoverProviderRepairs(this.db, this.timestamp(), work => this.atomic(work),
      async (tx, message) => (await this.insertForemanTalk(tx, message)).envelope.id);
  }

  async recoverOperatorNetworkWaits(): Promise<void> {
    const candidates = await this.db.query<NetworkWait>(selectNetworkWaits).all();
    for (const candidate of candidates) await this.atomic(async (db) => {
      await this.lockBusinessRun(db, candidate.run_id);
      const wait = await db.query<NetworkWait>(selectNetworkWaits + " AND a.id=?").get(candidate.action_id);
      if (!wait) return;
      const binding = await this.getUnitExecution(wait.unit_run_id, db);
      if (!binding?.profile || binding.unit.kind !== "operator" || !canResumeNetworkWait(binding.profile, binding.revision?.configuration)) return;
      const at = this.timestamp();
      const updated = await db.query(resumeNetworkWait).run(at, wait.unit_run_id, wait.run_id, wait.foreman_inbox_id);
      if (!updated.changes) return;
      const replies = await db.query<{ metadata: string; body: string }>(historicalNetworkReplies).all(`%${wait.foreman_inbox_id}%`);
      await db.query(fillHistoricalNetworkFeedback).run(historicalNetworkFeedback(wait, replies), wait.action_id);
      await db.query(resolveNetworkSignal).run(at, wait.signal_id);
      await db.query(resolveNetworkAction).run(at, wait.action_id);
      await this.appendEventWith(db, "run.unit.resumed", networkResumedEvent(wait));
    });
  }

  async createBusinessRun(input: Parameters<AsyncBusinessStore["createBusinessRunResult"]>[0]): Promise<BusinessRun> {
    return (await this.createBusinessRunResult(input)).run;
  }

  private businessRunFromRow(row: any): BusinessRun {
    return { id: row.id, businessSystemId: row.business_system_id, externalId: row.external_id ?? undefined,
      idempotencyKey: row.idempotency_key ?? undefined, status: row.status, trigger: row.trigger,
      metadata: parseJson(row.metadata), createdAt: row.created_at, updatedAt: row.updated_at };
  }

  async listBusinessRuns(businessSystemId: string, projectIds?: string[]): Promise<BusinessRun[]> {
    const query = runWindowQueries(businessSystemId, projectIds);
    const rows = await this.db.query(query.page).all(...query.params);
    return rows.reverse().map(row => this.businessRunFromRow(row));
  }

  async businessRunWindow(systemId: string, projectIds: string[] | undefined, window: RunWindow | undefined, withUnits: boolean) {
    return readSnapshot(this.db, async db => {
      const query = runWindowQueries(systemId, projectIds, window);
      const runs = (await db.query(query.page).all(...query.params))
        .map(row => ({ ...this.businessRunFromRow(row), units: [] as Pick<UnitRun, "id" | "unitId" | "status">[] }));
      const total = window ? Number((await db.query(query.count).get(...query.countParams))!.total) : runs.length;
      if (withUnits && runs.length) {
        const byId = new Map(runs.map(run => [run.id, run]));
        const units = runUnitQuery(systemId, projectIds, window && [...byId.keys()], false);
        for (const row of await db.query(units.sql).all(...units.params)) {
          byId.get(row.run_id)?.units.push({ id: row.id, unitId: row.unit_id, status: row.status });
        }
      }
      return runWindowResult(runs, total, window);
    });
  }

  async createUnitRun(input: { runId: string; unitId: string; inputs?: string[] }): Promise<UnitRun> {
    const timestamp = this.timestamp();
    const run = await this.db.query<{ metadata: string }>("SELECT metadata FROM business_runs WHERE id=?").get(input.runId);
    const metadata = run ? parseJson(run.metadata) : {};
    const coordination = metadata.coordination && typeof metadata.coordination === "object" && !Array.isArray(metadata.coordination) ? metadata.coordination as Record<string, unknown> : undefined;
    const requestedCoordinationId = typeof metadata.coordination_id === "string" ? metadata.coordination_id
      : typeof coordination?.coordination_id === "string" ? coordination.coordination_id : undefined;
    const contextRef = typeof metadata.context_ref === "string" ? metadata.context_ref
      : typeof coordination?.context_ref === "string" ? coordination.context_ref
      : typeof coordination?.contextRef === "string" ? coordination.contextRef : undefined;
    const coordinationId = requestedCoordinationId ?? (contextRef === undefined ? undefined : input.runId);
    const value: UnitRun = { id: this.uuid(), runId: input.runId, unitId: input.unitId, attempt: 1, status: "queued", inputs: input.inputs ?? [], outputs: [],
      ...(coordinationId === undefined ? {} : { coordinationId }), ...(contextRef === undefined ? {} : { contextRef }), createdAt: timestamp, updatedAt: timestamp };
    await this.db.query(insertIgnore(this.dbDialect, "unit_runs", ["id", "run_id", "unit_id", "status", "session_id", "inputs", "outputs", "error", "coordination_id", "context_ref", "created_at", "updated_at"], ["run_id", "unit_id"], ["?", "?", "?", "'queued'", "NULL", "?", "'[]'", "NULL", "?", "?", "?", "?"])).run(value.id, value.runId, value.unitId, json(value.inputs), coordinationId ?? null, contextRef ?? null, timestamp, timestamp);
    return (await this.listUnitRuns(value.runId)).find((item) => item.unitId === value.unitId) ?? value;
  }

  async listUnitRuns(runId: string): Promise<UnitRun[]> {
    const rows = await this.db.query("SELECT * FROM unit_runs WHERE run_id=? ORDER BY created_at,id").all(runId);
    return rows.map((row) => this.unitRunFromRow(row));
  }

  async getUnitRun(runId: string, id: string): Promise<UnitRun | undefined> {
    const row = await this.db.query("SELECT * FROM unit_runs WHERE run_id=? AND id=?").get(runId, id) as any;
    return row ? this.unitRunFromRow(row) : undefined;
  }

  private unitRunFromRow(row: any): UnitRun {
    return { id: row.id, runId: row.run_id, unitId: row.unit_id, attempt: Number(row.attempt), status: row.status, sessionId: row.session_id ?? undefined,
      inputs: JSON.parse(row.inputs), outputs: JSON.parse(row.outputs), error: row.error ?? undefined,
      ...(row.coordination_id === null || row.coordination_id === undefined ? {} : { coordinationId: row.coordination_id }),
      ...(row.context_ref === null || row.context_ref === undefined ? {} : { contextRef: row.context_ref }),
      createdAt: row.created_at, updatedAt: row.updated_at };
  }

  async setUnitRunInputs(id: string, inputs: string[]): Promise<boolean> {
    const result = await this.db.query("UPDATE unit_runs SET inputs=?,updated_at=? WHERE id=? AND status IN ('queued','waiting_resources')")
      .run(json(inputs), this.timestamp(), id);
    return Boolean(result.changes);
  }

  /** Atomically claims one queued unit for an async worker. */
  async claimUnitRun(runId: string, unitId: string, sessionId: string, upstreamOutputs: readonly string[] = [],
    preparedProfile?: { expected: UnitExecution; prepared: AsyncHarnessProfile; expectedError?: string }, expectedAttempt?: number,
    route?:{remote:boolean;checkpointHandoff:boolean}): Promise<UnitRun | undefined> {
    const at = this.timestamp();
    return this.atomic(async (transaction) => {
      const owningSystem = await this.lockBusinessRunSystem(transaction, runId);
      if (!owningSystem) return undefined;
      const run = await this.lockBusinessRun(transaction, runId);
      if (run?.trigger === packageAcceptanceTrigger && businessSystemDisabled(owningSystem)) return undefined;
      if (!run || run.status === "paused" || run.status === "completed" || run.status === "cancelled" || !(await this.businessRunPlan(transaction, runId)).dispatchAllowed) return undefined;
      const pending = await transaction.query<FrozenRow & { id: string; attempt: number; inputs: string; error: string | null }>("SELECT id,attempt,inputs,error,production_contract FROM unit_runs WHERE run_id=? AND unit_id=?").get(runId, unitId);
      if (!pending || (expectedAttempt !== undefined && Number(pending.attempt) !== expectedAttempt)) return undefined;
      const publication=await providerRunPublication(transaction,run.businessSystemId,runId);
      if(publication) {
        const binding=await this.getUnitExecution(pending.id,transaction);
        if(!binding || canonicalJson(publishedUnit(publication,binding.unit).metadata)!==canonicalJson(binding.unit.metadata))
          throw new FactoryError("PRODUCTION_RELEASE_UNAVAILABLE","已发布工位快照无法核验");
      }
      let preparedBinding: UnitExecution | undefined;
      if (preparedProfile) {
        const binding = await this.getUnitExecution(pending.id, transaction);
        if (!binding?.profile || json(binding) !== json(preparedProfile.expected)
          || (pending.error ?? undefined) !== preparedProfile.expectedError) return undefined;
        if (preparedProfile.prepared.image !== binding.profile.image) {
          if (binding.resumeId || binding.checkpointEngine || pending.error === "worker-stale-recovered") return undefined;
          preparedBinding = { ...binding, profile: { ...binding.profile, image: preparedProfile.prepared.image, image_origin: preparedProfile.prepared.image_origin } };
        }
      }
      const host=this.harnessHost;
      if(host) {
        const binding=preparedBinding??await this.getUnitExecution(pending.id,transaction);
        if(binding?.unit.kind==="operator"&&binding.unit.metadata.operator_mode!=="script") {
          const {profile,unit,origin,credentialRef}=binding;
          if(!host.id||profile?.role!=="operator")return;
          const recovering=!!(binding.resumeId||binding.checkpointEngine||pending.error==="worker-stale-recovered");
          if((recovering||origin)&&route?.remote)return;
          if(recovering&&origin?.hostId!==host.id) {
            const checkpoint=route?.checkpointHandoff&&profile.runtime==="deepseek-harness"&&profile.image
              ? await this.checkpointHandoff(pending.id,transaction):undefined;
            if(!checkpoint||checkpoint.kind!=="published"||!binding.resumeId
              ||checkpoint.source.scope.sessionId!==binding.resumeId||origin?.login)return;
          }
          if(!route?.remote) {
            if(credentialRef!==await this.getHarnessProfileSecretRef(profile.id,transaction))return;
            const definition=resolveOfficialHarness(profile.runtime);
            const variable=definition&&harnessCredentialVariable(definition);
            const delegated=variable&&!credentialRef&&await this.getPlatformRecord(operatorCredentialKey(profile.id),transaction);
            const supplied=variable&&!credentialRef&&unit.projectId&&await transaction.query(
              "SELECT id FROM secret_requests WHERE project_id=? AND name=? AND status='available' LIMIT 1").get(unit.projectId,variable);
            const useVault=!!variable&&!!(credentialRef||delegated||supplied);
            if(recovering&&origin&&!!origin.login===useVault)return;
            const next=useVault?{hostId:host.id}:await reserveNativeLogin(this,transaction,profile,unit.businessSystemId,origin);
            if(!next)return;
            preparedBinding={...binding,origin:next};
          }
        }
      }
      const contract = frozenProduction(pending);
      const inputs = contract ? productionInputs(contract, await transaction.query<SourceRow>(selectSources).all(runId))?.inputs
        : mergeBusinessGraphInputs(JSON.parse(pending.inputs) as string[], upstreamOutputs);
      if (!inputs) return;
      const result = await transaction.query(`UPDATE unit_runs SET status='running',session_id=?,inputs=?,error=NULL,updated_at=? WHERE run_id=? AND unit_id=?
        AND (status='queued' OR (status='waiting_resources' AND error IN (${dispatchWaitClause.sql})))`)
        .run(sessionId, json(inputs), at, runId, unitId, ...dispatchWaitClause.params);
      if (!result.changes) return undefined;
      if (preparedBinding) await this.writeUnitExecution(transaction, pending.id, preparedBinding);
      await transaction.query("UPDATE business_units SET status='running',updated_at=? WHERE id=?").run(at, unitId);
      if (run.status === "queued") {
        await transaction.query("UPDATE business_runs SET status='running',updated_at=? WHERE id=?").run(at, runId);
        await this.updateLinkedImprovements(transaction, run, "running", at);
        await this.appendEventWith(transaction, "run.started", { runId, businessSystemId: run.businessSystemId });
      }
      const row = await transaction.query("SELECT * FROM unit_runs WHERE run_id=? AND unit_id=?").get(runId, unitId);
      await this.appendUnitActivityByDefinition(transaction, unitId);
      return this.unitRunFromRow(row);
    });
  }

  private async lockBusinessRun(transaction: AsyncStateDatabase, runId: string): Promise<BusinessRun | undefined> {
    const row = await transaction.query(`SELECT * FROM business_runs WHERE id=?${this.dbDialect === "sqlite" ? "" : " FOR UPDATE"}`).get(runId);
    return row ? this.businessRunFromRow(row) : undefined;
  }

  private async lockBusinessRunSystem(transaction: AsyncStateDatabase, runId: string): Promise<BusinessSystem | undefined> {
    if (this.dbDialect === "sqlite") {
      await transaction.query(`UPDATE business_systems SET updated_at=updated_at
        WHERE id=(SELECT business_system_id FROM business_runs WHERE id=?)`).run(runId);
    }
    const row = await transaction.query<{ business_system_id: string }>("SELECT business_system_id FROM business_runs WHERE id=?").get(runId);
    return row ? this.lockAvailableBusinessSystem(transaction, row.business_system_id) : undefined;
  }

  async touchUnitRunClaim(id: string, claimId: string): Promise<void> {
    await this.db.query("UPDATE unit_runs SET updated_at=? WHERE id=? AND status='running' AND session_id=?").run(this.timestamp(), id, claimId);
  }

  async ownsUnitRunClaim(id: string, claimId: string): Promise<boolean> {
    if(this.writeGuard&&!await this.writeGuard(this.db).then(()=>true,()=>false))return false;
    if(!await this.validHarnessHost("operator",id))return false;
    return Boolean(await this.db.query("SELECT id FROM unit_runs WHERE id=? AND status='running' AND session_id=? AND (error IS NULL OR error<>'project-secret-updated')").get(id, claimId));
  }

  async unitSecretRestartPending(id: string, claimId: string): Promise<boolean> {
    return Boolean(await this.db.query("SELECT id FROM unit_runs WHERE id=? AND status='running' AND session_id=? AND error='project-secret-updated'").get(id, claimId));
  }

  async requeueAfterSecretUpdate(unitRunId: string, claimId: string): Promise<void> {
    await this.atomic(async (transaction) => {
      const unit = await transaction.query<{ run_id: string; unit_id: string }>("SELECT run_id,unit_id FROM unit_runs WHERE id=? AND status='running' AND session_id=? AND error='project-secret-updated'").get(unitRunId, claimId);
      if (!unit) return;
      const run = await this.lockBusinessRun(transaction, unit.run_id);
      if (!run || run.status === "cancelled" || run.status === "completed") return;
      const changed = await transaction.query("UPDATE unit_runs SET status='queued',session_id=NULL,error=NULL,updated_at=? WHERE id=? AND status='running' AND session_id=? AND error='project-secret-updated'")
        .run(this.timestamp(), unitRunId, claimId);
      if (!changed.changes) return;
      await this.appendUnitActivityByDefinition(transaction, unit.unit_id);
      await this.appendEventWith(transaction, "run.unit.restarted", { runId: run.id, businessSystemId: run.businessSystemId, unitRunId, reason: "project-secret-updated" });
    });
  }

  async recoverStaleUnitRuns(cutoff: string, onlyTrigger?: typeof packageAcceptanceTrigger): Promise<string[]> {
    return this.atomic(async (transaction) => {
      const rows = await transaction.query<any>(
        `SELECT * FROM unit_runs WHERE status='running' AND updated_at < ?
          ${onlyTrigger ? `AND run_id IN (SELECT r.id FROM business_runs r JOIN async_business_run_plans p ON p.run_id=r.id
            WHERE r.${this.triggerColumn}=? AND p.dispatch_allowed=1)` : ""} ORDER BY run_id,id`,
      ).all(cutoff, ...(onlyTrigger ? [onlyTrigger] : []));
      const recovered = [];
      for (const row of rows) {
        const businessRun = await this.lockBusinessRun(transaction, row.run_id);
        if (!businessRun || businessRun.status === "cancelled" || businessRun.status === "completed") continue;
        const at = this.timestamp();
        // Fence the observed owner and lock the row before inspecting outstanding calls.
        // No reader can claim the temporary queued state before this transaction commits.
        const result = await transaction.query(`UPDATE unit_runs SET status='queued',session_id=NULL,error='worker-stale-recovered',updated_at=?
          WHERE id=? AND status='running' AND updated_at < ? AND attempt=? AND ${row.session_id == null ? "session_id IS NULL" : "session_id=?"}`)
          .run(at, row.id, cutoff, row.attempt, ...(row.session_id == null ? [] : [row.session_id]));
        if (result.changes) {
          const unit = (await this.getUnitExecution(row.id, transaction))?.unit ?? await this.getExecutionUnit(transaction, row.unit_id);
          const calls = await transaction.query<RecoveryCall>(pendingUnitCalls + (this.dbDialect === "mysql" ? " FOR UPDATE" : "")).all(row.id, row.attempt);
          const tasks = new Map<string, string>();
          if (calls.some(call => call.kind === "execution") && (await asyncTableColumns(transaction, "execution_tasks")).size) {
            for (const call of calls) if (call.kind === "execution") {
              const task = await transaction.query<{ state: string }>(pendingExecution).get("machine:" + call.call_id);
              if (task) tasks.set(call.call_id, task.state);
            }
          }
          const hold = unitRecoveryHold(unit, calls, tasks, Boolean(await transaction.query(boundBrowser).get(row.unit_id)));
          if (hold) {
            const review = recoveryReview(row.id, row.run_id, Number(row.attempt), hold, at);
            await transaction.query(insertReview).run(...review.args);
            await transaction.query("UPDATE unit_runs SET status='waiting_resources',error=? WHERE id=?").run(hold, row.id);
            await this.appendUnitActivityByDefinition(transaction, row.unit_id);
            await this.appendEventWith(transaction, "run.unit.waiting_resources", { ...review.event, businessSystemId: businessRun.businessSystemId });
            continue;
          }
          recovered.push(row.id);
          await this.appendUnitActivityByDefinition(transaction, row.unit_id);
          await this.appendEventWith(transaction, "run.unit.recovered", { runId: row.run_id, unitRunId: row.id, reason: "WORKER_STALE_RECOVERED" });
          if (await transaction.query(`SELECT 1 FROM unit_runs unit WHERE unit.id=? AND EXISTS (${resumableProgram})`).get(row.id)) continue;
          if (unit) {
            const pending = this.unitRunFromRow({ ...row, status: "queued", error: "worker-stale-recovered" });
            const details = unitFaultDetails(unit, pending);
            if (details) await this.queueOperatorFault(transaction, pending, unit, details);
          }
        }
      }
      return recovered;
    });
  }

  async noteUnitSession(id: string, sessionId: string): Promise<void> {
    // Async session_id is the claim token. Harness cursors live in async_unit_execution.
    await this.db.query("UPDATE unit_runs SET updated_at=? WHERE id=? AND status='running' AND session_id=?")
      .run(this.timestamp(), id, sessionId);
  }

  async getBusinessRun(id: string): Promise<BusinessRun | undefined> {
    const row = await this.db.query(`SELECT * FROM business_runs WHERE id=? AND NOT EXISTS (
      SELECT 1 FROM business_recycle_bin AS recycle WHERE recycle.business_system_id=business_runs.business_system_id)`).get(id);
    return row ? this.businessRunFromRow(row) : undefined;
  }

  async updateBusinessRunMetadata(id: string, patch: Record<string, unknown>): Promise<BusinessRun | undefined> {
    const current = await this.getBusinessRun(id);
    if (!current) return undefined;
    const updatedAt = this.timestamp();
    const metadata = { ...current.metadata, ...patch };
    await this.db.query("UPDATE business_runs SET metadata=?,updated_at=? WHERE id=?").run(json(metadata), updatedAt, id);
    return { ...current, metadata, updatedAt };
  }

  async createBusinessConversion(input: ConversionInput): Promise<BusinessConversion> {
    return this.atomic((transaction) => this.createBusinessConversionInTransaction(transaction, input));
  }

  private async createBusinessConversionInTransaction(transaction: AsyncStateDatabase, input: ConversionInput, runId?: string): Promise<BusinessConversion> {
    const timestamp = this.timestamp();
    const value: BusinessConversion = { ...input, id: this.uuid(), createdAt: timestamp, updatedAt: timestamp };
    const inputJson = json(value.inputs);
    const outputJson = json(value.outputs);
    const identityDigest = businessConversionIdentity(value.businessSystemId, value.kind, value.summary, inputJson, outputJson);
    const existing = await transaction.query<any>("SELECT * FROM business_conversions WHERE identity_digest=?").get(identityDigest);
    if (existing) {
      const status = mergedConversionStatus(existing.status, value.status);
      const metadata = { ...parseJson(existing.metadata), ...(value.metadata ?? {}) };
      const producer = value.producer ?? (existing.producer ? parseJson(existing.producer) : undefined);
      const updatedAt = this.timestamp();
      if (status !== existing.status || producer || Object.keys(value.metadata ?? {}).length) {
        await transaction.query("UPDATE business_conversions SET status=?,producer=?,metadata=?,updated_at=? WHERE id=?")
          .run(status, producer ? json(producer) : null, json(metadata), updatedAt, existing.id);
      }
      const result = { id: existing.id, businessSystemId: existing.business_system_id, kind: existing.kind, summary: existing.summary, status,
        inputs: JSON.parse(existing.inputs), outputs: JSON.parse(existing.outputs), producer, metadata, createdAt: existing.created_at, updatedAt };
      if (status === "completed" && existing.status !== "completed") await this.appendEventWith(transaction, "conversion.completed", { conversionId: result.id, businessSystemId: result.businessSystemId, kind: result.kind, summary: result.summary, inputs: result.inputs, outputs: result.outputs, runId });
      return result;
    }
    await transaction.query("INSERT INTO business_conversions(id,business_system_id,kind,summary,status,inputs,outputs,identity_digest,producer,metadata,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
      .run(value.id, value.businessSystemId, value.kind, value.summary, value.status, inputJson, outputJson, identityDigest, value.producer ? json(value.producer) : null, json(value.metadata), timestamp, timestamp);
    if (value.status === "completed") await this.appendEventWith(transaction, "conversion.completed", { conversionId: value.id, businessSystemId: value.businessSystemId, kind: value.kind, summary: value.summary, inputs: value.inputs, outputs: value.outputs, runId });
    return value;
  }

  async listBusinessConversions(businessSystemId: string): Promise<BusinessConversion[]> {
    const rows = await this.db.query("SELECT * FROM business_conversions WHERE business_system_id=? ORDER BY created_at,id").all(businessSystemId);
    return rows.map((row: any) => ({ id: row.id, businessSystemId: row.business_system_id, kind: row.kind, summary: row.summary, status: row.status, inputs: JSON.parse(row.inputs), outputs: JSON.parse(row.outputs), producer: row.producer ? JSON.parse(row.producer) : undefined, metadata: parseJson(row.metadata), createdAt: row.created_at, updatedAt: row.updated_at }));
  }

  async createSecretRequest(input: { projectId: string; name: string; vaultRef: string; metadata?: Record<string, unknown> }): Promise<SecretRequest> {
    return this.atomic(transaction => this.insertProjectSecretRequest(transaction, input));
  }

  private async insertProjectSecretRequest(transaction: AsyncStateDatabase,
    input: { projectId: string; name: string; vaultRef: string; metadata?: Record<string, unknown> },
  ): Promise<SecretRequest> {
    const timestamp = this.timestamp();
    const metadata = redactStoredValue(input.metadata ?? {}) as Record<string, unknown>;
    const value: SecretRequest = { id: this.uuid(), projectId: input.projectId, name: input.name, vaultRef: input.vaultRef,
      status: "requested", metadata, createdAt: timestamp, updatedAt: timestamp };
    await transaction.query("INSERT INTO secret_requests(id,project_id,name,vault_ref,status,metadata,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)")
      .run(value.id, value.projectId, value.name, value.vaultRef, value.status, json(value.metadata), timestamp, timestamp);
    await this.insertHumanActionCard(transaction, {
      kind: "secret_request", title: "项目资源待配置", summary: `项目需要配置 ${value.name}`,
      detail: typeof value.metadata.purpose === "string" ? value.metadata.purpose : undefined,
      projectId: value.projectId, sourceRef: value.id, payload: { request_id: value.id, name: value.name, scope: value.metadata.scope },
      answerSchema: { type: "object", required: ["value"], properties: { value: { type: "secret" } } }, idempotencyKey: `secret-request:${value.id}`,
    });
    return value;
  }

  async listSecretRequests(projectId?: string, projection: "display" | "composition" = "display"): Promise<SecretRequest[]> {
    const scope = projectId === undefined ? "" : " AND request.project_id=?";
    const rows = await this.db.query(`SELECT request.* FROM secret_requests AS request
      LEFT JOIN projects AS project ON project.id=request.project_id
      WHERE NOT EXISTS (SELECT 1 FROM business_recycle_bin AS recycle WHERE recycle.business_system_id=project.business_system_id)
      ${scope} ORDER BY request.created_at,request.id`).all(...(projectId === undefined ? [] : [projectId]));
    return rows.map((row: any) => ({ id: row.id, projectId: row.project_id, name: row.name, vaultRef: row.vault_ref,
      status: row.status, metadata: projection === "composition" ? parseJson(row.metadata) : redactStoredValue(parseJson(row.metadata)) as Record<string, unknown>,
      createdAt: row.created_at, updatedAt: row.updated_at }));
  }

  private async insertHumanActionCard(db: AsyncStateDatabase, input: { kind: HumanActionCardKind; title: string; summary: string; detail?: string; businessSystemId?: string; projectId?: string; sourceRef?: string; payload?: Record<string, unknown>; answerSchema?: Record<string, unknown>; idempotencyKey: string; expiresAt?: string | null }): Promise<HumanActionCard> {
    const existing = await db.query("SELECT * FROM human_action_cards WHERE idempotency_key=?").get(input.idempotencyKey) as any;
    if (existing) return this.humanActionCardFromRow(existing);
    const at = this.timestamp();
    const ttl = humanActionCardTtlSeconds();
    const expiresAt = input.expiresAt === null ? undefined : input.expiresAt ?? (ttl > 0 ? new Date(Date.parse(at) + ttl * 1_000).toISOString() : undefined);
    const value: HumanActionCard = { id: this.uuid(), correlationId: input.sourceRef ? `corr:${input.sourceRef}` : `corr:${input.idempotencyKey}`, kind: input.kind, status: "open", businessSystemId: input.businessSystemId,
      projectId: input.projectId, sourceRef: input.sourceRef, title: input.title, summary: input.summary, detail: input.detail,
      payload: input.payload ?? {}, answerSchema: input.answerSchema ?? {}, idempotencyKey: input.idempotencyKey, expiresAt, createdAt: at, updatedAt: at };
    await db.query("INSERT INTO human_action_cards(id,correlation_id,kind,status,business_system_id,project_id,source_ref,title,summary,detail,payload,answer_schema,idempotency_key,expires_at,claim_expires_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .run(value.id, value.correlationId, value.kind, value.status, value.businessSystemId ?? null, value.projectId ?? null, value.sourceRef ?? null, value.title, value.summary, value.detail ?? null, json(value.payload), json(value.answerSchema), value.idempotencyKey, value.expiresAt ?? null, null, at, at);
    if (value.kind === "foreman_question" && typeof value.payload.decisionKey === "string") {
      const owningSession = value.sourceRef ? await db.query<{ scope_key: string }>(pendingConversationScope).get(value.sourceRef) : null;
      await this.saveForemanDecision(owningSession?.scope_key ?? foremanQuestionScope(value), value.payload.decisionKey, undefined, value.sourceRef, "pending", db);
    }
    return value;
  }

  async createHumanActionCard(input: { kind: HumanActionCardKind; title: string; summary: string; detail?: string; businessSystemId?: string; projectId?: string; sourceRef?: string; payload?: Record<string, unknown>; answerSchema?: Record<string, unknown>; idempotencyKey: string; expiresAt?: string | null }): Promise<HumanActionCard> {
    return this.atomic((db) => this.insertHumanActionCard(db, input));
  }

  /** Pause a sandbox-incompatible UnitRun before any permission revision is activated. */
  async prepareCapabilityResolution(input: {
    businessSystemId: string; targetId: string; unitRunId: string; grant: unknown; sessionId?: string; signalId?: string; profileId?: string; projectId?: string;
  }, db?: AsyncStateDatabase): Promise<HumanActionCard | undefined> {
    const validated = validateOperatorSandboxGrant(input.grant);
    const prepare = async (transaction: AsyncStateDatabase) => {
      await this.lockRuntimeSystem(transaction, input.businessSystemId);
      const owner = await transaction.query<{run_id:string}>("SELECT run_id FROM unit_runs WHERE id=?").get(input.unitRunId);
      if (!owner || !await this.lockBusinessRun(transaction, owner.run_id)) return;
      const signalId = input.signalId;
      const signal = signalId && await transaction.query<any>(currentPermissionWait).get(input.businessSystemId, input.targetId, signalId, input.unitRunId);
      if (signalId && !signal) throw new Error("PERMISSION_GRANT_SIGNAL_INVALID");
      const row = await transaction.query<any>(`SELECT u.*,b.project_id FROM unit_runs u JOIN business_runs r ON r.id=u.run_id
        JOIN business_units b ON b.id=u.unit_id AND b.business_system_id=r.business_system_id
        WHERE u.id=? AND u.unit_id=? AND r.business_system_id=? AND (r.status IN ('running','queued','failed') OR (r.status='paused' AND u.status='waiting_resources'))`).get(input.unitRunId, input.targetId, input.businessSystemId);
      if (!row || (!signal && !(row.status === "running" && input.sessionId && input.sessionId === row.session_id)
        && !(row.status === "waiting_resources" && row.error === "SANDBOX_GRANT_UNSUPPORTED" && !row.waiting_foreman_id))) return;
      const actionId = signalId ? `action:${signalId}` : undefined;
      if (row.error !== "SANDBOX_GRANT_UNSUPPORTED") {
        const at = this.timestamp();
        const changed = await transaction.query("UPDATE unit_runs SET status='waiting_resources',error='SANDBOX_GRANT_UNSUPPORTED',updated_at=? WHERE id=? AND attempt=? AND status=?")
          .run(at, input.unitRunId, row.attempt, row.status);
        if (!changed.changes) throw new Error("PERMISSION_GRANT_SIGNAL_INVALID");
        if (row.status === "running") await this.appendUnitActivityByDefinition(transaction, row.unit_id);
        if (actionId) await this.recordActionReceiptIn(transaction, actionId, "no_change", { reason: "SANDBOX_GRANT_UNSUPPORTED" }, "capability-resolution-required", at);
        await this.appendEventWith(transaction, "capability.resolution.requested", { businessSystemId: input.businessSystemId, targetId: input.targetId, unitRunId: input.unitRunId, signalId, reason: "SANDBOX_GRANT_UNSUPPORTED" });
      }
      const legacyKey = `capability-resolution:${input.unitRunId}:sandbox-grant:${row.attempt}:${signalId ?? "runtime"}`;
      if (signal?.foreman_inbox_id) {
        const legacy = await transaction.query("SELECT * FROM human_action_cards WHERE idempotency_key=? AND status IN ('open','claimed')").get(legacyKey);
        if (legacy) return this.humanActionCardFromRow(legacy);
      }
      return this.insertHumanActionCard(transaction, {
        kind: "capability_resolution", title: "Operator 沙箱能力需要处理",
        summary: "当前 Operator 没有固定容器镜像，已批准的沙箱权限无法安全执行。",
        detail: "请选择可信镜像、缩小权限、改写 Operator、提交策略变更或暂缓处理。系统不会在未满足能力条件时继续执行。",
        businessSystemId: input.businessSystemId, projectId: input.projectId ?? signal?.project_id ?? row.project_id,
        sourceRef: input.unitRunId,
        payload: { attempt: row.attempt, signal_id: signalId, foreman_inbox_id: signal?.foreman_inbox_id, unit_run_id: input.unitRunId, unit_id: input.targetId, profile_id: input.profileId, grant: validated, reason: "SANDBOX_GRANT_UNSUPPORTED", source_action_id: actionId,
          options: ["provision_trusted_image", "narrow_grant", "deny_and_adapt_operator", "human_policy_change", "defer"] },
        answerSchema: { type: "object", required: ["action"], properties: { action: { enum: ["provision_trusted_image", "narrow_grant", "deny_and_adapt_operator", "human_policy_change", "defer"] } } },
        idempotencyKey: signal?.foreman_inbox_id ? `capability-resolution:inbox:${signal.foreman_inbox_id}`
          : legacyKey,
      });
    };
    return db ? prepare(db) : this.atomic(prepare);
  }

  async reconcileCapabilityResolutionCards(): Promise<void> {
    let rows: Array<{ business_system_id: string; unit_id: string; unit_run_id: string; project_id: string | null; grant: string; signal_id: string | null }> = [];
    try {
      rows = await this.db.query<{ business_system_id: string; unit_id: string; unit_run_id: string; project_id: string | null; grant: string; signal_id: string | null }>(`
        SELECT run.business_system_id,unit.unit_id,unit.id AS unit_run_id,binding.project_id,COALESCE(signal.permission_request,revision.configuration) AS grant,signal.id AS signal_id
        FROM unit_runs unit JOIN business_runs run ON run.id=unit.run_id JOIN business_units binding ON binding.id=unit.unit_id
        LEFT JOIN operator_foreman_signals signal ON signal.unit_run_id=unit.id AND signal.kind='permission_request' AND signal.requires_action=1
          AND signal.status IN ('queued','acknowledged') AND (signal.attempt=unit.attempt OR signal.foreman_inbox_id=unit.waiting_foreman_id)
          AND (unit.waiting_foreman_id IS NULL OR signal.foreman_inbox_id=unit.waiting_foreman_id)
        LEFT JOIN runtime_revisions revision ON revision.business_system_id=run.business_system_id AND revision.target_kind='operator' AND revision.target_id=unit.unit_id AND revision.status='active'
        WHERE unit.status='waiting_resources' AND unit.error='SANDBOX_GRANT_UNSUPPORTED' ORDER BY unit.id`).all();
    } catch { return; }
    for (const row of rows) {
      const parsed = parseJson(row.grant);
      const grant = parsed.sandboxGrant ?? parsed.sandbox_grant ?? parsed;
      try { await this.prepareCapabilityResolution({ businessSystemId: row.business_system_id, targetId: row.unit_id, unitRunId: row.unit_run_id, projectId: row.project_id ?? undefined, grant, signalId: row.signal_id ?? undefined }); } catch { /* retain the durable wait for a later diagnostic */ }
    }
  }

  async listWorkbenchCards(excludeSessions = false) {
    const visible = visibleActionCard + (excludeSessions ? excludeConversationCards : "");
    const rows = await this.db.query(`SELECT * FROM human_action_cards
      WHERE ${visible} AND (${activeActionSql} OR id IN (SELECT id FROM
        (SELECT id FROM human_action_cards WHERE ${visible} ORDER BY created_at DESC,id DESC LIMIT 100) AS recent))
      ORDER BY created_at DESC,id DESC`).all();
    return rows.map((row: any) => this.humanActionCardFromRow(row));
  }

  async listHumanActionCards(limit = 100, businessSystemId?: string, projectId?: string, excludeSessions = false): Promise<HumanActionCard[]> {
    const bounded = Math.max(1, Math.min(500, Math.trunc(limit)));
    const bySystem = businessSystemId === undefined ? "" : " AND business_system_id=?";
    const byProject = projectId === undefined ? "" : " AND project_id=?";
    const rows = await this.db.query(`SELECT * FROM human_action_cards WHERE ${visibleActionCard}${bySystem}${byProject}${excludeSessions ? excludeConversationCards : ""}
      ORDER BY created_at DESC,id DESC LIMIT ?`).all(...(businessSystemId === undefined ? [] : [businessSystemId]),
        ...(projectId === undefined ? [] : [projectId]), bounded);
    return rows.map((row: any) => this.humanActionCardFromRow(row));
  }

  async ensureForemanUnavailableCard(inboxId: string, graceSeconds: number): Promise<HumanActionCard | undefined> {
    const envelope = await this.getForemanMessage(inboxId);
    if (!envelope || envelope.status !== "queued") return undefined;
    const queuedAt = envelope.queuedAt ?? envelope.createdAt;
    if (graceSeconds > 0 && Date.parse(this.timestamp()) < Date.parse(queuedAt) + graceSeconds * 1_000) return undefined;
    const message = await this.getTalkMessage(envelope.messageId);
    const metadata = message?.metadata ?? {};
    if (metadata.execution_fault === true) return;
    return this.createHumanActionCard({ kind: "foreman_unavailable", title: "Foreman 运行环境待处理", summary: "尚未配置 Foreman Harness", detail: graceSeconds > 0 ? `Foreman 在 ${graceSeconds} 秒等待窗口后仍不可用。` : "配置官方 Harness 后可继续处理本轮。",
      businessSystemId: typeof metadata.business_system_id === "string" ? metadata.business_system_id : undefined,
      projectId: typeof metadata.project_id === "string" ? metadata.project_id : undefined, sourceRef: inboxId,
      payload: { state: "waiting_foreman", inbox_id: inboxId, grace_seconds: graceSeconds }, answerSchema: { type: "object", required: ["action"], properties: { action: { enum: ["configure", "acknowledge"] } } }, idempotencyKey: `foreman-unavailable:${inboxId}` });
  }

  async reconcileForemanUnavailableCards(): Promise<number> {
    const profile = (await this.listHarnessProfiles()).find((item) => item.role === "foreman");
    if (!profile || profile.execution_mode === "trusted_container" && !profile.image) return 0;
    const at = this.timestamp();
    return Number((await this.db.query("UPDATE human_action_cards SET status='cancelled',answer=?,answered_by='platform',updated_at=? WHERE kind IN ('foreman_unavailable','foreman_failed') AND status IN ('open','claimed') AND created_at<?")
      .run(json({ action: "auto_resolved", reason: "Foreman 已自动选择可用运行环境" }), at, String(profile.updated_at ?? at))).changes ?? 0);
  }

  async claimHumanActionCard(id: string, by: string): Promise<HumanActionCard | undefined> {
    const token = this.uuid();
    const at = this.timestamp();
    await this.expireHumanActionCards(at);
    const lease = humanActionClaimTimeoutSeconds();
    const claimExpiresAt = lease > 0 ? new Date(Date.parse(at) + lease * 1_000).toISOString() : null;
    const changed = await this.db.query(`UPDATE human_action_cards SET status='claimed',claim_token=?,claimed_by=?,claim_expires_at=?,updated_at=? WHERE id=? AND status='open' AND ${visibleActionCard}`).run(token, by, claimExpiresAt, at, id);
    if (!changed.changes) return undefined;
    const row = await this.db.query("SELECT * FROM human_action_cards WHERE id=?").get(id) as any;
    return row ? this.humanActionCardFromRow(row) : undefined;
  }

  async getOperatorQuestionAnswers(unitRunId: string, attempt: number) {
    return answersForAttempt(await this.db.query<{ result: string }>(returnedQuestions).all(unitRunId), attempt);
  }

  async getPendingOperatorQuestion(inboxId: string, signalId: string) {
    return pendingQuestion(await this.db.query<QuestionRow>(questionByInbox).get(inboxId, signalId));
  }

  private async returnQuestionAnswer(db: AsyncStateDatabase, inboxId: string, row: QuestionRow, value: string, source: "human" | "foreman") {
    const { answer, replay } = questionAnswer(row, value, source);
    const { run_id: runId, unit_run_id: unitRunId, business_system_id: businessSystemId } = row;
    if (replay) return { answer, runId, unitRunId, events: [] as Event[], resumed: false };
    const at = this.timestamp();
    const run = await this.lockBusinessRun(db, runId);
    if (!run || run.status === "cancelled" || run.status === "completed") throw new Error("OPERATOR_QUESTION_STALE");
    const updated = await db.query(resumeQuestion).run(readyAfterWait(run), at, unitRunId, runId, answer.attempt, inboxId);
    if (!updated.changes) throw new Error("OPERATOR_QUESTION_STALE");
    const settled = await db.query("UPDATE operator_foreman_signals SET status='resolved',updated_at=? WHERE id=? AND foreman_inbox_id=? AND status IN ('queued','acknowledged')")
      .run(at, answer.signalId, inboxId);
    if (!settled.changes) throw new Error("OPERATOR_QUESTION_STALE");
    await this.recordActionReceiptIn(db, `action:${answer.signalId}`, "returned", answer, "operator-question-answered", at);
    if (run.status === "paused") return { answer, runId, unitRunId, events: [] as Event[], resumed: false };
    await db.query("UPDATE business_runs SET status='queued',updated_at=? WHERE id=? AND status='failed'").run(at, runId);
    const event = await this.appendEventWith(db, "run.unit.resumed", { runId, unitRunId, businessSystemId, signalId: answer.signalId });
    return { answer, runId, unitRunId, events: [event], resumed: true };
  }

  // Cancellation and retry lock the run first. Follow that order for direct and transferred answers.
  private async lockQuestionRun(db: AsyncStateDatabase, id: string, byCard = false) {
    if (this.dbDialect === "sqlite") return;
    const inbox = byCard ? "(SELECT source_ref FROM human_action_cards WHERE id=? AND kind='foreman_question')" : "?";
    await db.query(`SELECT id FROM business_runs WHERE id IN (
      SELECT run_id FROM operator_foreman_signals WHERE foreman_inbox_id=${inbox} AND requires_action=1
    ) FOR UPDATE`).all(id);
  }

  async answerOperatorQuestion(inboxId: string, claimToken: string, signalId: string, value: string) {
    return this.atomic(async (db) => {
      await this.lockQuestionRun(db, inboxId);
      const owned = await db.query("SELECT id FROM foreman_outbox WHERE id=? AND status='claimed' AND claim_token=?" + (this.dbDialect === "sqlite" ? "" : " FOR UPDATE")).get(inboxId, claimToken);
      if (!owned || !await this.validHarnessHost("foreman",inboxId,db)) throw new Error("OPERATOR_QUESTION_STALE");
      const row = await db.query<QuestionRow>(questionByInbox).get(inboxId, signalId);
      if (!row) throw new Error("OPERATOR_QUESTION_STALE");
      return this.returnQuestionAnswer(db, inboxId, row, value.trim(), "foreman");
    });
  }

  async pauseForForemanQuestion(inboxId: string, claimToken: string, question: ForemanQuestion,
    businessSystemId?: string, projectId?: string) {
    return this.atomic(async (db) => {
      await this.lockQuestionRun(db, inboxId);
      const owned = await db.query("SELECT id FROM foreman_outbox WHERE id=? AND status='claimed' AND claim_token=?" + (this.dbDialect === "sqlite" ? "" : " FOR UPDATE")).get(inboxId, claimToken);
      if (!owned || !await this.validHarnessHost("foreman",inboxId,db)) throw new Error("FOREMAN_QUESTION_CLAIM_LOST");
      if (await db.query(executionFaultInbox).get(inboxId)) throw new Error("FOREMAN_QUESTION_EXECUTION_FAULT");
      const row = question.signalId ? await db.query<QuestionRow>(questionByInbox).get(inboxId, question.signalId) : undefined;
      const history = (await db.query(questionHistory).all(inboxId)).map(card => this.humanActionCardFromRow(card));
      const { previous, input } = questionCardInput(inboxId, question, history, this.timestamp(), businessSystemId, projectId, row);
      if (previous) return { paused: false, answer: previous.answer?.value, events: [] as Event[] };
      const card = await this.insertHumanActionCard(db, input);
      if (!["open", "claimed"].includes(card.status) || card.expiresAt && card.expiresAt <= this.timestamp()) throw new Error("FOREMAN_QUESTION_NOT_ACTIVE");
      const paused = await this.pauseForemanMessageIn(db, inboxId, "waiting-question");
      if (paused?.status !== "paused") throw new Error("FOREMAN_QUESTION_CLAIM_LOST");
      const updated = await this.appendEventWith(db, "human-action.updated", { id: card.id, kind: card.kind, status: card.status,
        businessSystemId: card.businessSystemId, projectId: card.projectId });
      return { paused: true, events: [updated] };
    });
  }

  async answerForemanQuestion(id: string, token: string, answer: Record<string, unknown>, by: string) {
    return this.atomic(async (db) => {
      await this.lockQuestionRun(db, id, true);
      const lock = this.dbDialect === "sqlite" ? "" : " FOR UPDATE";
      const row = await db.query(`SELECT * FROM human_action_cards WHERE id=? AND kind='foreman_question' AND claim_token=? AND ${visibleActionCard}${lock}`).get(id, token);
      if (!row || typeof answer.value !== "string") return undefined;
      const card = this.humanActionCardFromRow(row);
      const upload = card.payload.input === "project_upload";
      if (upload && (answer.action !== "upload" || typeof answer.digest !== "string" || !/^sha256:[0-9a-f]{64}$/.test(answer.digest))) return undefined;
      if (card.status === "answered") {
        const replay = upload ? card.answer?.digest === answer.digest : card.payload.round === undefined || card.answer?.value === answer.value;
        return replay ? { card, events: [] as Event[], dispatchId: undefined, operatorRunId: undefined } : undefined;
      }
      if (card.status !== "claimed" || !card.sourceRef) return undefined;

      // A question references an inbox, not a talk message. Match the effective
      // project scope used when the coordinator created the card.
      const owner = await db.query(planOwnerQuery + lock).get(card.sourceRef);
      if (!owner || !["paused", "queued", "done", "failed"].includes(owner.status)
        || upload && (owner.status !== "paused" || owner.business_reason !== "waiting-question")) return undefined;
      const metadata = parseJson(owner.metadata);
      if (metadata.business_system_id == null && card.projectId) {
        const project = await db.query<{ business_system_id: string | null }>("SELECT business_system_id FROM projects WHERE id=?").get(card.projectId);
        metadata.business_system_id = project?.business_system_id;
      }
      const scope = foremanPlanScope(metadata);
      const now = this.timestamp();
      if (scope !== foremanQuestionScope(card) || card.expiresAt && card.expiresAt <= now || card.claimExpiresAt && card.claimExpiresAt <= now) return undefined;

      const scoped = new AsyncBusinessStore(db, { clock: this.clock, uuid: this.uuid, graphShadowProvider: this.graphShadowProvider });
      scoped.transactionEvents.set(db, this.transactionEvents.get(db)!);
      const signalId = card.payload.operatorSignalId;
      const linked = typeof signalId === "string" ? await db.query<QuestionRow>(questionByInbox).get(card.sourceRef, signalId) : undefined;
      if (signalId !== undefined && (!linked || owner.status !== "paused" || !Number(linked.waiting)
        || linked.business_system_id !== card.businessSystemId || (linked.project_id ?? undefined) !== card.projectId
        || Number(linked.attempt) !== card.payload.operatorAttempt || !pendingQuestion(linked))) return undefined;
      const answered = await scoped.answerHumanActionCard(id, token, answer, by);
      if (!answered) return undefined;
      const resumed = linked ? await this.returnQuestionAnswer(db, card.sourceRef, linked, answer.value.trim(), "human") : undefined;
      const appended = await scoped.appendForemanConversation(card.sourceRef, answer.value, { foreman_question_id: id });
      if (!appended) throw new Error("FOREMAN_QUESTION_INBOX_CHANGED");
      if (typeof card.payload.decisionKey === "string") {
        const pendingScope = reviewScope(metadata, scope);
        if (pendingScope !== scope) await db.query(retiredQuestion).run(pendingScope, card.payload.decisionKey, card.sourceRef);
        await scoped.saveForemanDecision(scope, card.payload.decisionKey, answer.value, card.sourceRef);
      }
      const updated = await this.appendEventWith(db, "human-action.updated", {
        id, kind: card.kind, status: answered.status, businessSystemId: card.businessSystemId, projectId: card.projectId,
      });
      return { card: answered, events: [...(resumed?.events ?? []), ...appended.events, updated], dispatchId: appended.envelope.id,
        operatorRunId: resumed?.resumed ? resumed.runId : undefined };
    });
  }

  async answerHumanActionCard(id: string, claimToken: string, answer: Record<string, unknown>, by: string, options?: { requireClaim: boolean }): Promise<HumanActionCard | undefined> {
    const at = this.timestamp();
    const existing = await this.db.query(`SELECT * FROM human_action_cards WHERE id=? AND ${visibleActionCard}`).get(id) as any;
    if (existing?.status === "answered" || existing?.status === "validated" || existing?.status === "applied") {
      return !options?.requireClaim && existing.claim_token === claimToken ? this.humanActionCardFromRow(existing) : undefined;
    }
    if (options?.requireClaim && ((existing?.expires_at && existing.expires_at <= at) || (existing?.claim_expires_at && existing.claim_expires_at <= at))) return;
    const changed = await this.db.query(`UPDATE human_action_cards SET status='answered',answer=?,answered_by=?,updated_at=? WHERE id=? AND status='claimed' AND claim_token=? AND ${visibleActionCard}`).run(json(answer), by, at, id, claimToken);
    if (!changed.changes) return undefined;
    await this.db.query("INSERT INTO human_action_answers(id,card_id,claim_token,answer,answered_by,created_at) VALUES (?,?,?,?,?,?)")
      .run(this.uuid(), id, claimToken, json(answer), by, at);
    if (existing.kind === "harness_credential" && existing.source_ref && answer.action === "set_credential") {
      for (const [sql, ...params] of wakeCredentialDiagnosis(existing.source_ref, at)) await this.db.query(sql).run(...params);
    }
    const row = await this.db.query("SELECT * FROM human_action_cards WHERE id=?").get(id) as any;
    return row ? this.humanActionCardFromRow(row) : undefined;
  }

  async cancelHumanActionCard(id: string, by: string): Promise<HumanActionCard | undefined> {
    const at = this.timestamp();
    const changed = await this.db.query(`UPDATE human_action_cards SET status='cancelled',claim_token=NULL,claimed_by=NULL,claim_expires_at=NULL,answer=?,answered_by=?,updated_at=? WHERE id=? AND status IN ('open','claimed') AND ${visibleActionCard}`).run(json({ action: "cancel" }), by, at, id);
    if (!changed.changes) return undefined;
    const row = await this.db.query("SELECT * FROM human_action_cards WHERE id=?").get(id) as any;
    return row ? this.humanActionCardFromRow(row) : undefined;
  }

  async deferHumanActionCard(id: string, claimToken: string, by: string): Promise<HumanActionCard | undefined> {
    const at = this.timestamp();
    const changed = await this.db.query(`UPDATE human_action_cards SET status='open',claim_token=NULL,claimed_by=NULL,claim_expires_at=NULL,answer=?,answered_by=?,updated_at=? WHERE id=? AND status='claimed' AND claim_token=? AND ${visibleActionCard}`)
      .run(json({ action: "defer" }), by, at, id, claimToken);
    if (!changed.changes) return undefined;
    const row = await this.db.query("SELECT * FROM human_action_cards WHERE id=?").get(id) as any;
    return row ? this.humanActionCardFromRow(row) : undefined;
  }

  async expireHumanActionCards(now = this.timestamp()): Promise<{ expired: string[]; reclaimed: string[] }> {
    const reclaimedRows = await this.db.query<{ id: string }>("SELECT id FROM human_action_cards WHERE status='claimed' AND claim_expires_at IS NOT NULL AND claim_expires_at<=? AND (expires_at IS NULL OR expires_at>?)").all(now, now);
    if (reclaimedRows.length) await this.db.query("UPDATE human_action_cards SET status='open',claim_token=NULL,claimed_by=NULL,claim_expires_at=NULL,updated_at=? WHERE status='claimed' AND claim_expires_at IS NOT NULL AND claim_expires_at<=? AND (expires_at IS NULL OR expires_at>?)").run(now, now, now);
    const expiredRows = await this.db.query<any>("SELECT * FROM human_action_cards WHERE status IN ('open','claimed') AND expires_at IS NOT NULL AND expires_at<=?").all(now);
    if (expiredRows.length) await this.db.query("UPDATE human_action_cards SET status='expired',claim_token=NULL,claimed_by=NULL,claim_expires_at=NULL,answer=COALESCE(answer,?),answered_by=COALESCE(answered_by,'platform'),updated_at=? WHERE status IN ('open','claimed') AND expires_at IS NOT NULL AND expires_at<=?").run(json({ action: "expired" }), now, now);
    const ttl = humanActionCardTtlSeconds();
    if (ttl > 0) for (const row of expiredRows) {
      const reissueKey = `${row.idempotency_key}:expiry:${row.id}`;
      const expiresAt = new Date(Date.parse(now) + ttl * 1_000).toISOString();
      await this.db.query("INSERT OR IGNORE INTO human_action_cards(id,correlation_id,kind,status,business_system_id,project_id,source_ref,title,summary,detail,payload,answer_schema,idempotency_key,expires_at,claim_expires_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
        .run(this.uuid(), row.correlation_id, row.kind, "open", row.business_system_id, row.project_id, row.source_ref, row.title, row.summary, row.detail,
          row.payload, row.answer_schema, reissueKey, expiresAt, null, now, now);
    }
    return { expired: expiredRows.map(({ id }) => id), reclaimed: reclaimedRows.map(({ id }) => id) };
  }

  private humanActionCardFromRow(row: any): HumanActionCard {
    const payload = parseJson(row.payload) as Record<string, unknown>;
    return { id: row.id, correlationId: row.correlation_id ?? (row.source_ref ? `corr:${row.source_ref}` : `corr:${row.id}`), kind: row.kind, status: row.status, businessSystemId: row.business_system_id ?? undefined,
      projectId: row.project_id ?? undefined, sourceRef: row.source_ref ?? undefined, title: row.title, summary: row.summary,
      detail: row.detail ?? undefined, payload: parseJson(row.payload), answerSchema: parseJson(row.answer_schema),
      idempotencyKey: row.idempotency_key, claimToken: row.claim_token ?? undefined, claimedBy: row.claimed_by ?? undefined,
      answer: row.answer ? parseJson(row.answer) : undefined, answeredBy: row.answered_by ?? undefined,
      expiresAt: row.expires_at ?? undefined, claimExpiresAt: row.claim_expires_at ?? undefined,
      createdAt: row.created_at, updatedAt: row.updated_at,
      priority: payload.priority === "blocking" || payload.priority === "important" ? payload.priority : "normal",
      presentation: payload.presentation === "modal" || payload.presentation === "inbox" ? payload.presentation : "inline",
      deferredUntil: typeof payload.deferred_until === "string" ? payload.deferred_until : undefined,
      affectedRoutes: Array.isArray(payload.affected_routes) ? payload.affected_routes as HumanActionCard["affectedRoutes"] : undefined };
  }

  async getSecretRequest(id: string): Promise<SecretRequest | undefined> {
    const row = await this.db.query(`SELECT request.* FROM secret_requests AS request
      LEFT JOIN projects AS project ON project.id=request.project_id WHERE request.id=? AND NOT EXISTS (
        SELECT 1 FROM business_recycle_bin AS recycle WHERE recycle.business_system_id=project.business_system_id)`).get(id) as any;
    return row ? { id: row.id, projectId: row.project_id, name: row.name, vaultRef: row.vault_ref, status: row.status, metadata: redactStoredValue(parseJson(row.metadata)) as Record<string, unknown>, createdAt: row.created_at, updatedAt: row.updated_at } : undefined;
  }

  async requestUnitSecret(unitRun: UnitRun, projectId: string, name: string, metadata: Record<string, unknown>, createIfMissing = true): Promise<SecretRequest | undefined> {
    return this.atomic(async (transaction) => {
      const run = await this.lockBusinessRun(transaction, unitRun.runId);
      if (!run || run.status === "cancelled" || !unitRun.sessionId) return undefined;
      const current = await transaction.query("SELECT unit.id FROM unit_runs AS unit JOIN business_units AS binding ON binding.id=unit.unit_id WHERE unit.id=? AND unit.status='running' AND unit.session_id=? AND binding.project_id=?").get(unitRun.id, unitRun.sessionId, projectId);
      if (!current) return undefined;
      const existing = await transaction.query<any>(`SELECT * FROM secret_requests WHERE project_id=? AND name=? AND status IN ('requested','available')
        ORDER BY CASE WHEN status='available' THEN 0 ELSE 1 END,created_at DESC,id DESC LIMIT 1`).get(projectId, name);
      if (!existing && !createIfMissing) return undefined;
      const at = this.timestamp();
      const request: SecretRequest = existing ? { id: existing.id, projectId, name, vaultRef: existing.vault_ref, status: existing.status,
        metadata: parseJson(existing.metadata), createdAt: existing.created_at, updatedAt: existing.updated_at }
        : { id: this.uuid(), projectId, name, vaultRef: `vault://secret/${this.uuid()}`, status: "requested", metadata, createdAt: at, updatedAt: at };
      if (!existing) {
        await transaction.query("INSERT INTO secret_requests(id,project_id,name,vault_ref,status,metadata,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)")
          .run(request.id, projectId, name, request.vaultRef, request.status, json(metadata), at, at);
        await this.insertHumanActionCard(transaction, {
          kind: "secret_request", title: "项目资源待配置", summary: `项目需要配置 ${name}`,
          detail: typeof metadata.purpose === "string" ? metadata.purpose : undefined, projectId, sourceRef: request.id,
          payload: { request_id: request.id, name, scope: metadata.scope },
          answerSchema: { type: "object", required: ["value"], properties: { value: { type: "secret" } } },
          idempotencyKey: `secret-request:${request.id}`,
        });
        await this.appendEventWith(transaction, "secret.requested", { id: request.id, projectId, name, status: request.status });
      }
      await transaction.query(insertIgnore(this.dbDialect, "unit_secret_requests", ["unit_run_id", "request_id"], ["unit_run_id", "request_id"], ["?", "?"])).run(unitRun.id, request.id);
      return request;
    });
  }

  async unitSecretRequests(unitRunId: string, projectId: string): Promise<SecretRequest[]> {
    const links = await this.db.query<{ request_id: string }>("SELECT request_id FROM unit_secret_requests WHERE unit_run_id=? ORDER BY request_id").all(unitRunId);
    const requests = await Promise.all(links.map(({ request_id }) => this.getSecretRequest(request_id)));
    return requests.filter((request): request is SecretRequest => request?.projectId === projectId);
  }

  async resumeResourceRuns(requestId?: string): Promise<string[]> {
    return this.atomic(async (transaction) => {
      const rows = await transaction.query<{ id: string; run_id: string }>(`SELECT unit.id,unit.run_id FROM unit_runs AS unit
        JOIN business_runs AS run ON run.id=unit.run_id JOIN business_units AS binding ON binding.id=unit.unit_id
        WHERE unit.status='waiting_resources' AND unit.error='waiting-project-secrets' AND run.status IN ('queued','running','failed','paused')
        AND EXISTS (SELECT 1 FROM unit_secret_requests AS link WHERE link.unit_run_id=unit.id${requestId === undefined ? "" : " AND link.request_id=?"})
        AND NOT EXISTS (SELECT 1 FROM unit_secret_requests AS link LEFT JOIN secret_requests AS request
          ON request.id=link.request_id AND request.project_id=binding.project_id
          WHERE link.unit_run_id=unit.id AND (request.status IS NULL OR request.status<>'available'))`).all(...(requestId === undefined ? [] : [requestId]));
      const runIds = new Set<string>();
      for (const row of rows) {
        const run = await this.lockBusinessRun(transaction, row.run_id);
        if (!run) continue;
        const updated = await transaction.query(`UPDATE unit_runs SET status=?,session_id=NULL,error=NULL,updated_at=? WHERE id=? AND status='waiting_resources' AND error='waiting-project-secrets'`)
          .run(readyAfterWait(run), this.timestamp(), row.id);
        if (updated.changes && run.status !== "paused") runIds.add(row.run_id);
      }
      return [...runIds];
    });
  }

  async cancelOperatorLogin(wait: BusinessResourceWait) {
    await this.atomic(async db => {
      const run = await this.lockBusinessRun(db, wait.run_id);
      if (!run || run.status === "cancelled" || run.status === "completed") return;
      const at = this.timestamp();
      const plan = cancelledLoginWait(wait, at);
      if (!(await db.query(plan.transition).run(...plan.params)).changes) return;
      for (const [sql, ...values] of plan.writes) await db.query(sql).run(...values);
      const inboxId = wait.foreman_inbox_id;
      await this.releaseForemanExecution(db, inboxId);
      await db.query("UPDATE async_foreman_sessions SET source_inbox_id=NULL,profile_key=NULL,official_session_id=NULL WHERE source_inbox_id=? AND inbox_id IS NULL").run(inboxId);
      await db.query("UPDATE async_foreman_execution SET official_session_id=NULL WHERE inbox_id=?").run(inboxId);
      await this.appendEventWith(db, "foreman.message.cancelled", { id: inboxId, inboxId, status: "cancelled", cancellable: false });
      await this.appendEventWith(db, "run.unit.blocked", plan.event);
      if (run.status === "paused" || run.status === "failed" || await db.query(plan.remaining).get(run.id)) return;
      await db.query("UPDATE business_runs SET status='failed',updated_at=? WHERE id=?").run(at, run.id);
      await this.updateLinkedImprovements(db, run, "failed", at);
      const unitOutputs = await this.runOutputGroups(db, run.businessSystemId, run.id);
      const outputs = [...new Set(unitOutputs.flatMap(group => group.refs))];
      const event = await this.appendEventWith(db, "run.failed", { ...plan.event, status: "failed", unitOutputs, outputs });
      await this.recordForemanRunResult(db, run.id, "failed", event.seq);
    });
  }

  async completeBusinessResourceWait(wait: BusinessResourceWait, bindings: BusinessResourceBinding[]): Promise<boolean> {
    return this.atomic(async (transaction) => {
      const run = await this.lockBusinessRun(transaction, wait.run_id);
      if (!run || !["queued", "running", "failed", "paused"].includes(run.status)) return false;
      const at = this.timestamp();
      if (wait.ordinary) {
        const current = await transaction.query<ResourceWait>(ordinaryBrowserWait + " AND signal.id=? AND inbox.id=? AND run.id=?")
          .get(wait.id, wait.foreman_inbox_id, wait.run_id);
        if (!current) return false;
        const result = await this.applyOrdinaryWait(transaction, wait.foreman_inbox_id, current, at, true);
        if (current.foreman_status === "done") {
          const updated = await transaction.query(completedBrowserTurn).run(result.businessStatus, result.reason, wait.foreman_inbox_id, result.reason);
          if (updated.changes && result.businessStatus === "blocked_input") {
            await this.recordActionReceiptIn(transaction, `action:${current.id}`, "no_change", {}, result.reason, at);
          }
        }
        return result.reason === "operator-browser-queued";
      }
      const ready = await transaction.query<{ count: number }>(resourceWaitReady(bindings.length)).get(wait.id, wait.unit_id, ...bindings.map(({ name }) => name));
      if (Number(ready?.count) !== bindings.length) return false;
      const changed = await transaction.query(`UPDATE unit_runs SET status=?,session_id=NULL,error=NULL,waiting_foreman_id=NULL,updated_at=?
        WHERE id=? AND status='waiting_resources' AND waiting_foreman_id=?`).run(readyAfterWait(run), at, wait.unit_run_id, wait.foreman_inbox_id);
      if (!changed.changes) return false;
      await transaction.query("UPDATE operator_foreman_signals SET status='resolved',updated_at=? WHERE id=?").run(at, wait.id);
      await transaction.query("UPDATE foreman_outbox SET business_status='applied',business_reason=NULL WHERE id=? AND status='done' AND business_reason='browser-authorization'")
        .run(wait.foreman_inbox_id);
      await this.recordActionReceiptIn(transaction, `action:${wait.id}`, "applied", { bindings }, undefined, at);
      if (run.status === "paused") return false;
      await transaction.query("UPDATE business_runs SET status='queued',updated_at=? WHERE id=?").run(at, wait.run_id);
      await this.appendEventWith(transaction, "run.unit.resumed", { runId: wait.run_id, unitRunId: wait.unit_run_id, businessSystemId: wait.business_system_id, reason: "resource-granted" });
      return true;
    });
  }

  async answerCapabilityCard(id: string, token: string, answer: Record<string, unknown>, by: string) {
    return this.atomic(async (db) => {
      if (this.dbDialect !== "sqlite") await db.query(`SELECT id FROM business_runs WHERE id IN (
        SELECT run_id FROM unit_runs WHERE id=(SELECT source_ref FROM human_action_cards WHERE id=?)
      ) FOR UPDATE`).all(id);
      const scoped = new AsyncBusinessStore(db, { clock: this.clock, uuid: this.uuid, graphShadowProvider: this.graphShadowProvider });
      scoped.transactionEvents.set(db, this.transactionEvents.get(db)!);
      const at = this.timestamp();
      const row = await db.query(claimedCapability + (this.dbDialect === "sqlite" ? "" : " FOR UPDATE")).get(id, token, at, at);
      if (!row) return;
      const card = this.humanActionCardFromRow(row);
      const unitRunId = card.sourceRef;
      if (!unitRunId || unitRunId !== card.payload.unit_run_id
        || card.payload.attempt !== undefined && Number(card.payload.attempt) !== Number(row.current_attempt)
        || card.payload.foreman_inbox_id && card.payload.foreman_inbox_id !== row.current_inbox) return;
      const actionId = typeof card.payload.source_action_id === "string" ? card.payload.source_action_id : undefined;
      const signalId = card.payload.signal_id;
      if (typeof signalId === "string" && !await db.query(currentPermissionWait)
        .get(card.businessSystemId, card.payload.unit_id, signalId, unitRunId)) return;
      const action = String(answer.action);
      const answered = await scoped.answerHumanActionCard(id, token, answer, by);
      if (!answered) return;
      let runIds: string[];
      if (action === "provision_trusted_image") {
        const profile = (await scoped.listHarnessProfiles()).find(item => item.id === card.payload.profile_id && item.role === "operator");
        if (!profile) throw new Error("OPERATOR_HARNESS_PROFILE_UNAVAILABLE");
        await scoped.saveHarnessProfile({ ...profile, image: String(answer.image), image_origin: "pinned",
          verification: { state: "unverified", reason: "image supplied by capability resolution", checked_at: at } });
        runIds = await scoped.resumeCapabilityRun(unitRunId, actionId);
      } else {
        runIds = await scoped.resolveCapabilityRun(unitRunId, action, answer.grant, actionId);
        if (action === "human_policy_change") await scoped.createHumanActionCard(policyChangeCard(card, unitRunId));
      }
      // Settling the capability also resolves the signal when dispatch is deferred by a pause.
      if ((action === "narrow_grant" || action === "provision_trusted_image") && typeof signalId === "string") {
        await db.query("UPDATE operator_foreman_signals SET status='resolved',updated_at=? WHERE id=? AND foreman_inbox_id=?").run(at, signalId, row.current_inbox);
      }
      return { card: answered, runIds };
    });
  }

  async resumeCapabilityRun(unitRunId: string, actionId?: string): Promise<string[]> {
    return this.atomic(async (transaction) => {
      const row = await transaction.query<{ run_id: string }>("SELECT run_id FROM unit_runs WHERE id=? AND status='waiting_resources' AND error='SANDBOX_GRANT_UNSUPPORTED'").get(unitRunId);
      if (!row) return [];
      const run = await this.lockBusinessRun(transaction, row.run_id);
      if (!run || run.status === "cancelled" || run.status === "completed") return [];
      const at = this.timestamp();
      const updated = await transaction.query(`UPDATE unit_runs SET status=?,session_id=NULL,error=NULL,waiting_foreman_id=NULL,updated_at=? WHERE id=? AND status='waiting_resources' AND error='SANDBOX_GRANT_UNSUPPORTED'`).run(readyAfterWait(run), at, unitRunId);
      if (!updated.changes) return [];
      const dispatchRunIds = run.status === "paused" ? [] : [row.run_id];
      if (dispatchRunIds.length) {
        await transaction.query("UPDATE business_runs SET status='queued',updated_at=? WHERE id=? AND status IN ('running','failed')").run(at, row.run_id);
        await this.appendEventWith(transaction, "run.unit.resumed", { runId: row.run_id, unitRunId, reason: "human-capability-resolution" });
      }
      if (actionId) await this.recordActionReceiptIn(transaction, actionId, "applied", { action: "provision_trusted_image", unitRunId, dispatchRunIds }, undefined, at);
      return dispatchRunIds;
    });
  }

  /** Applies a structured answer to a missing sandbox capability without entering the Foreman prompt. */
  async resolveCapabilityRun(unitRunId: string, action: string, grant?: unknown, actionId?: string): Promise<string[]> {
    return this.atomic(async (transaction) => {
      const row = await transaction.query<{ run_id: string; business_system_id: string; unit_id: string }>(
        "SELECT unit.run_id,run.business_system_id,unit.unit_id FROM unit_runs AS unit JOIN business_runs AS run ON run.id=unit.run_id WHERE unit.id=? AND unit.status='waiting_resources' AND unit.error='SANDBOX_GRANT_UNSUPPORTED'",
      ).get(unitRunId);
      if (!row) return [];
      const run = await this.lockBusinessRun(transaction, row.run_id);
      if (!run || run.status === "cancelled" || run.status === "completed") return [];
      const at = this.timestamp();
      if (action === "deny_and_adapt_operator") {
        await transaction.query("UPDATE unit_runs SET status='blocked',error='CAPABILITY_DENIED_ADAPT_OPERATOR',updated_at=? WHERE id=? AND status='waiting_resources' AND error='SANDBOX_GRANT_UNSUPPORTED'").run(at, unitRunId);
        await transaction.query("UPDATE business_units SET status='blocked',updated_at=? WHERE id=?").run(at, row.unit_id);
        await transaction.query("UPDATE business_runs SET status='failed',updated_at=? WHERE id=? AND status NOT IN ('completed','cancelled','paused')").run(at, row.run_id);
        await this.appendEventWith(transaction, "run.unit.blocked", { runId: row.run_id, unitRunId, businessSystemId: row.business_system_id, error: "CAPABILITY_DENIED_ADAPT_OPERATOR" });
        if (actionId) await this.recordActionReceiptIn(transaction, actionId, "applied", { action, unitRunId, result: "blocked" }, undefined, at);
        return [];
      }
      if (action === "human_policy_change") {
        await this.appendEventWith(transaction, "capability.policy.change.requested", { runId: row.run_id, unitRunId, businessSystemId: row.business_system_id, unitId: row.unit_id, reason: "SANDBOX_GRANT_UNSUPPORTED" });
        if (actionId) await this.recordActionReceiptIn(transaction, actionId, "applied", { action, unitRunId, result: "policy_change_requested" }, undefined, at);
        return [];
      }
      if (action !== "narrow_grant") return [];
      const narrowed = validateOperatorSandboxGrant(grant ?? {});
      if (Object.keys(narrowed).length) throw new Error("CAPABILITY_NARROW_REQUIRES_NO_CONTAINER_GRANT");
      const current = await transaction.query<any>("SELECT * FROM runtime_revisions WHERE business_system_id=? AND target_kind='operator' AND target_id=? AND status='active' ORDER BY created_at DESC,id DESC LIMIT 1").get(row.business_system_id, row.unit_id);
      const revisionId = this.uuid();
      const controlId = this.uuid();
      const summary = "Remove unsupported sandbox grant and continue with native Operator";
      await transaction.query("INSERT INTO runtime_revisions(id,business_system_id,target_kind,target_id,parent_revision_id,capabilities,configuration,patch_summary,patch_digest,created_by,status,created_at,activated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)")
        .run(revisionId, row.business_system_id, "operator", row.unit_id, current?.id ?? null, "{}", "{}", summary, null, "human:capability-card", "active", at, at);
      await transaction.query("UPDATE runtime_revisions SET status='superseded' WHERE business_system_id=? AND target_kind='operator' AND target_id=? AND status='active' AND id<>?").run(row.business_system_id, row.unit_id, revisionId);
      await transaction.query("INSERT INTO runtime_control_requests(id,business_system_id,target_kind,target_id,revision_id,kind,scope,reason,status,created_by,created_at,applied_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
        .run(controlId, row.business_system_id, "operator", row.unit_id, revisionId, "patch", "queued", summary, "applied", "human:capability-card", at, at);
      await transaction.query(`UPDATE unit_runs SET status=?,session_id=NULL,error=NULL,waiting_foreman_id=NULL,updated_at=? WHERE id=? AND status='waiting_resources' AND error='SANDBOX_GRANT_UNSUPPORTED'`).run(readyAfterWait(run), at, unitRunId);
      const dispatchRunIds = run.status === "paused" || !(await this.businessRunPlan(transaction, row.run_id)).dispatchAllowed ? [] : [row.run_id];
      if (run.status !== "paused") {
        await transaction.query("UPDATE business_runs SET status='queued',updated_at=? WHERE id=? AND status IN ('running','failed')").run(at, row.run_id);
        await this.appendEventWith(transaction, "run.unit.resumed", { runId: row.run_id, unitRunId, businessSystemId: row.business_system_id, reason: "human-capability-narrow-grant", revisionId });
      }
      await this.appendEventWith(transaction, "runtime.control.applied", { id: controlId, businessSystemId: row.business_system_id, targetId: row.unit_id, revisionId, reason: summary, createdBy: "human:capability-card", dispatchRunIds });
      if (actionId) await this.recordActionReceiptIn(transaction, actionId, "applied", { action, unitRunId, revisionId, dispatchRunIds }, undefined, at);
      return dispatchRunIds;
    });
  }

  async recoverAppliedForemanActions(): Promise<void> {
    const applied = await this.db.query<{ run_id: string; unit_run_id: string; foreman_inbox_id: string }>(`
      SELECT action.run_id,action.unit_run_id,action.foreman_inbox_id
      FROM action_requests action JOIN action_receipts receipt ON receipt.action_id=action.id
      JOIN unit_runs unit ON unit.id=action.unit_run_id AND unit.run_id=action.run_id
      WHERE ((action.status='applied' AND receipt.outcome='applied') OR (action.status='resolved' AND receipt.outcome='returned'))
        AND unit.status='waiting_resources' AND unit.error='waiting-foreman-action'
        AND action.foreman_inbox_id IS NOT NULL
    `).all();
    for (const row of applied) await this.resumeForemanAction(row.run_id, row.unit_run_id, row.foreman_inbox_id);
  }

  async resumeForemanAction(runId: string, unitRunId: string, inboxId: string): Promise<BusinessRun | undefined> {
    return this.atomic((transaction) => this.resumeForemanActionIn(transaction, runId, unitRunId, inboxId));
  }

  private async resumeForemanActionIn(transaction: AsyncStateDatabase, runId: string, unitRunId: string, inboxId: string) {
    const run = await this.lockBusinessRun(transaction, runId);
    if (!run || run.status === "cancelled" || run.status === "completed") return undefined;
    const at = this.timestamp();
    const paused = await transaction.query<{ waiting_foreman_id: string | null }>(
      "SELECT waiting_foreman_id FROM unit_runs WHERE id=? AND run_id=? AND status='waiting_resources' AND error='waiting-foreman-action'",
    ).get(unitRunId, runId);
    if (!paused || (paused.waiting_foreman_id && paused.waiting_foreman_id !== inboxId)) return undefined;
    const question = await transaction.query<{ payload: string }>(questionPayload).get(runId, unitRunId, inboxId);
    if (question && parseJson(question.payload).question) return;
    const returned = await transaction.query<{ id: string }>(returnedPermissionForResume)
      .get(runId, unitRunId, inboxId, paused.waiting_foreman_id);
    const applied = returned ? undefined : await transaction.query<Pick<PermissionSignalRow, "id" | "kind" | "source" | "required_resource">>(appliedNonResourceSignal).get(runId, unitRunId, inboxId);
    const signal = returned ?? applied;
    if (!signal || (applied && isPlatformNetworkRequest(applied))) return undefined;
    if (applied?.required_resource === "project-source") {
      const receipt = await transaction.query<{ result: string }>(`
        SELECT receipt.result FROM action_receipts AS receipt
        JOIN action_requests AS action ON action.id=receipt.action_id
        JOIN operator_foreman_signals AS signal ON signal.id=action.source_id
        WHERE action.id=? AND receipt.outcome='applied'
          AND (signal.foreman_inbox_id=? OR NOT EXISTS (
            SELECT 1 FROM operator_foreman_signals AS newer
            WHERE newer.unit_run_id=signal.unit_run_id AND newer.id<>signal.id
              AND newer.requires_action=1 AND newer.created_at>=signal.created_at
          ))
      `).get(`action:${signal.id}`, paused.waiting_foreman_id);
      if (parseJson(receipt?.result).projectSourceReady !== true) return undefined;
    }
    const updated = await transaction.query(`UPDATE unit_runs SET status=?,session_id=NULL,error=NULL,waiting_foreman_id=NULL,updated_at=? WHERE id=? AND run_id=? AND status='waiting_resources' AND error='waiting-foreman-action'`)
      .run(readyAfterWait(run), at, unitRunId, runId);
    if (!updated.changes) return undefined;
    if (!returned) await transaction.query("UPDATE operator_foreman_signals SET status='resolved',updated_at=? WHERE id=?").run(at, signal.id);
    if (run.status === "paused") return;
    await this.appendEventWith(transaction, "run.unit.resumed", { runId, unitRunId, businessSystemId: run.businessSystemId });
    return run;
  }

  async markSecretAvailable(id: string): Promise<SecretRequest | undefined> {
    const timestamp = this.timestamp();
    const result = await this.db.query("UPDATE secret_requests SET status='available',updated_at=? WHERE id=? AND status='requested'").run(timestamp, id);
    const value = await this.getSecretRequest(id);
    if (result.changes && value) await this.appendEvent("secret.available", { id: value.id, projectId: value.projectId, name: value.name, status: value.status });
    return value;
  }

  async replaceAvailableSecret(request: SecretRequest, stagedRef: string): Promise<RuntimeControlEffects | undefined> {
    return this.atomic(async (transaction) => {
      const now = this.timestamp();
      const updated = await transaction.query("UPDATE secret_requests SET vault_ref=?,updated_at=? WHERE id=? AND status='available' AND vault_ref=?")
        .run(stagedRef, now, request.id, request.vaultRef);
      if (!updated.changes) return;
      const connector = projectSecretConnectorUpdate(request, stagedRef, now);
      if (connector && !(await transaction.query(connector.sql).run(...connector.values)).changes) {
        throw new FactoryError("SECRET_CONNECTOR_CHANGED", "project secret connector binding changed");
      }
      const linked = await transaction.query<{ id: string; run_id: string; session_id: string }>(`
        SELECT unit.id,unit.run_id,unit.session_id FROM unit_runs AS unit
        JOIN business_units AS binding ON binding.id=unit.unit_id JOIN business_runs AS run ON run.id=unit.run_id
        WHERE binding.kind='operator' AND unit.session_id IS NOT NULL AND (
          (binding.project_id=? AND EXISTS (SELECT 1 FROM unit_secret_requests AS link WHERE link.unit_run_id=unit.id AND link.request_id=?))
          OR EXISTS (SELECT 1 FROM business_resource_uses AS used WHERE used.unit_run_id=unit.id AND used.resource_id=? AND used.claim_key=unit.session_id)
        )
          AND unit.status='running' AND run.status IN ('queued','running','failed') ORDER BY unit.run_id,unit.id
      `).all(request.projectId, request.id, request.id);
      const interrupted: RuntimeControlEffects["interrupted"] = [];
      for (const unit of linked) {
        const run = await this.lockBusinessRun(transaction, unit.run_id);
        if (!run || run.status === "cancelled" || run.status === "completed") continue;
        // Keep the old claim until its worker finishes stopping the container.
        const marked = await transaction.query("UPDATE unit_runs SET error='project-secret-updated',updated_at=? WHERE id=? AND status='running' AND session_id=?")
          .run(now, unit.id, unit.session_id);
        if (marked.changes) interrupted.push({ runId: unit.run_id, unitRunId: unit.id, sessionId: unit.session_id });
      }
      await this.appendEventWith(transaction, "secret.updated", {
        id: request.id, projectId: request.projectId, name: request.name, status: "available", restartedUnits: interrupted.length,
      });
      return { interrupted, dispatchRunIds: [...new Set(interrupted.map(({ runId }) => runId))] };
    });
  }

  async hasProjectSecretReference(ref: string, exceptRequestId = ""): Promise<boolean> {
    return Boolean(await this.db.query("SELECT 1 FROM secret_requests WHERE vault_ref=? AND id<>? AND status IN ('requested','available') LIMIT 1").get(ref, exceptRequestId));
  }

  async recordSecretValidatorRun(input: { requestId: string; cardId?: string; validatorId: string; status: "passed" | "failed" | "inconclusive"; verificationDigest?: string; reason?: string }): Promise<{ id: string; requestId: string; cardId?: string; validatorId: string; status: string; verificationDigest?: string; reason?: string; createdAt: string; updatedAt: string }> {
    const at = this.timestamp();
    const value = { id: this.uuid(), requestId: input.requestId, cardId: input.cardId, validatorId: input.validatorId, status: input.status, verificationDigest: input.verificationDigest, reason: input.reason, createdAt: at, updatedAt: at };
    await this.db.query("INSERT INTO validator_runs(id,validator_id,request_id,card_id,status,verification_digest,reason,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)")
      .run(value.id, value.validatorId, value.requestId, value.cardId ?? null, value.status, value.verificationDigest ?? null, value.reason ?? null, at, at);
    return value;
  }

  async setSecretStatus(id: string, status: SecretRequestStatus): Promise<SecretRequest | undefined> {
    const timestamp = this.timestamp();
    await this.db.query("UPDATE secret_requests SET status=?,updated_at=? WHERE id=?").run(status, timestamp, id);
    const result = await this.getSecretRequest(id);
    if (result) await this.appendEvent(`secret.${status}`, { id: result.id, projectId: result.projectId, name: result.name, status: result.status });
    return result;
  }

  async revokeProjectSecret(request: SecretRequest, rotate = false): Promise<SecretRequest | undefined> {
    if (request.status === "revoked") return rotate ? undefined : request;
    return this.atomic(async (transaction) => {
      const at = this.timestamp();
      const revoked = await transaction.query("UPDATE secret_requests SET status='revoked',updated_at=? WHERE id=? AND vault_ref=? AND status=?")
        .run(at, request.id, request.vaultRef, request.status);
      if (!revoked.changes) return;
      const replacement = `vault://secret/${this.uuid()}`;
      const connector = projectSecretConnectorUpdate(request, replacement, at);
      if (connector) await transaction.query(connector.sql).run(...connector.values);
      await this.appendEventWith(transaction, "secret.revoked", { id: request.id, projectId: request.projectId, name: request.name, status: "revoked" });
      return rotate ? this.insertProjectSecretRequest(transaction, { projectId: request.projectId, name: request.name, vaultRef: replacement,
        metadata: { ...request.metadata, rotated_from: request.id } })
        : { ...request, status: "revoked" as const, updatedAt: at };
    });
  }

  async addTalkMessage(input: { role?: string; body: string; metadata?: Record<string, unknown> }): Promise<TalkMessage> {
    const value: TalkMessage = { id: this.uuid(), role: input.role ?? "user", body: input.body,
      metadata: input.metadata ?? {}, createdAt: this.timestamp() };
    await this.db.query("INSERT INTO business_talk_messages(id,role,body,metadata,created_at) VALUES (?,?,?,?,?)")
      .run(value.id, value.role, value.body, json(value.metadata), value.createdAt);
    return value;
  }

  async getTalkMessage(id: string): Promise<TalkMessage | undefined> {
    const row = await this.db.query("SELECT * FROM business_talk_messages WHERE id=?").get(id);
    return row ? { id: row.id, role: row.role, body: row.body, metadata: parseJson(row.metadata), createdAt: row.created_at } : undefined;
  }

  async listTalkMessages(limit?: number, { excludeCancelled = false } = {}): Promise<TalkMessage[]> {
    const from = `FROM business_talk_messages message${excludeCancelled ? ` WHERE ${excludeCancelledForemanTalk(this.dbDialect)}` : ""}`;
    const rows = limit === undefined
      ? await this.db.query(`SELECT message.* ${from} ORDER BY message.created_at,message.id`).all()
      : (await this.db.query(`SELECT message.* ${from} ORDER BY message.created_at DESC,message.id DESC LIMIT ?`).all(limit)).reverse();
    return rows.map((row: any) => ({ id: row.id, role: row.role, body: row.body, metadata: parseJson(row.metadata), createdAt: row.created_at }));
  }

  async listForemanTalkHistory(scope: { projectId?: string; systemId?: string; excludeMessageId: string; inboxId?: string; followUp?: boolean; conversationId?: string }): Promise<Array<Pick<TalkMessage, "role" | "body">>> {
    type TalkHistoryRow = { id: string; created_at: string; metadata: string; role: string; body: string };
    const history: Array<Pick<TalkMessage, "role" | "body">> = [];
    const pageSize = 64;
    const reset = await this.getPlatformRecord("foreman_session_reset");
    let filter = "id<>?";
    const args: Array<string | number> = [scope.excludeMessageId];
    if (scope.followUp && scope.inboxId) {
      filter += ` AND ${inboxExpression(this.dbDialect)}=?`;
      args.push(scope.inboxId);
    } else if (scope.conversationId) {
      filter += ` AND ${inboxExpression(this.dbDialect)} IN (SELECT id FROM foreman_outbox WHERE conversation_id=?
        AND status='done' AND queue_seq<(SELECT queue_seq FROM foreman_outbox WHERE message_id=?))`;
      args.push(scope.conversationId, scope.excludeMessageId);
    } else if (reset) {
      const cutoff = Number(reset.value.queueSeq);
      const inbox = inboxExpression(this.dbDialect);
      const current = await this.db.query<{ id: string; queue_seq: number }>(scope.inboxId
        ? "SELECT id,queue_seq FROM foreman_outbox WHERE id=?"
        : "SELECT id,queue_seq FROM foreman_outbox WHERE message_id=?").get(scope.inboxId ?? scope.excludeMessageId);
      if (current && current.queue_seq <= cutoff) {
        filter += ` AND ${inbox}=?`;
        args.push(current.id);
      } else {
        // Keep the indexed time window small, then fence late replies by the
        // original queue order. Timestamps alone cannot distinguish tied turns.
        filter += ` AND created_at>=? AND EXISTS (SELECT 1 FROM foreman_outbox owner
          WHERE owner.id=${inbox} AND owner.queue_seq>?)`;
        args.push(reset.updatedAt, cutoff);
      }
    }
    const read = `SELECT id,created_at,metadata,role,body FROM business_talk_messages WHERE ${filter}`;
    const first = this.db.query<TalkHistoryRow>(`${read} ORDER BY created_at DESC,id DESC LIMIT ?`);
    const next = this.db.query<TalkHistoryRow>(`${read} AND (created_at<? OR (created_at=? AND id<?)) ORDER BY created_at DESC,id DESC LIMIT ?`);
    let page = await first.all(...args, pageSize);
    for (;;) {
      for (const row of page) {
        const metadata = parseJson(row.metadata);
        if (metadata.foreman_session_id !== scope.conversationId) continue;
        const matches = scope.projectId ? metadata.project_id === scope.projectId
          : scope.systemId ? metadata.business_system_id === scope.systemId : !metadata.project_id && !metadata.business_system_id;
        if (!matches) continue;
        history.push({ role: row.role, body: row.body });
        if (history.length === 12) return history.reverse();
      }
      if (page.length < pageSize) return history.reverse();
      const cursor = page[page.length - 1];
      page = await next.all(...args, cursor.created_at, cursor.created_at, cursor.id, pageSize);
    }
  }

  async enqueueForemanTalk(input: { role?: string; body: string; metadata?: Record<string, unknown> }, improvement?: ImprovementDraft, humanChat = false, attachmentDigest?: string): Promise<{ message: TalkMessage; envelope: ForemanEnvelope; events: Event[]; improvement?: ImprovementRequest }> {
    return this.atomic(async (transaction) => {
      const id = conversationId(input.metadata);
      const session = id ? await transaction.query<Conversation>("SELECT * FROM foreman_conversations WHERE id=?" +
        (this.dbDialect === "sqlite" ? "" : " FOR UPDATE")).get(id) : null;
      if (id && (!acceptsConversation(session, input.metadata?.business_system_id, input.metadata?.project_id)
        || humanChat && session?.kind !== "chat")) throw new Error("FOREMAN_SESSION_NOT_AVAILABLE");
      if (humanChat) {
        const planMode = session ? Boolean(session.plan_mode) : await this.getForemanPlanMode(transaction);
        const metadata = { ...input.metadata, foreman_mode: planMode ? "plan" : "default" };
        input = { ...input, metadata };
        const reviews = await transaction.query<ForemanPlanRow>("SELECT * FROM foreman_plans WHERE scope_key=? AND status='ready' AND review_token IS NOT NULL" + (this.dbDialect === "sqlite" ? "" : " FOR UPDATE")).all(reviewScope(metadata, foremanPlanScope(metadata)));
        for (const review of reviews) {
          await transaction.query("UPDATE foreman_plans SET review_token=NULL WHERE id=?").run(review.id);
          await this.appendEventWith(transaction, "foreman.plan.updated", { inboxId: review.id, plan: { ...projectForemanPlan(review), nativeReview: false },
            businessSystemId: input.metadata?.business_system_id, projectId: input.metadata?.project_id });
        }
      }
      if (!improvement) return this.insertForemanTalk(transaction, input, attachmentDigest);
      const value = await this.insertImprovement(transaction, improvement);
      const metadata = { ...input.metadata, improvement_id: value.id, business_system_id: value.businessSystemId,
        project_id: value.projectId, run_id: value.sourceRunId, artifact_refs: value.artifactRefs, material_refs: value.materialRefs, feedback: value.feedback };
      return { ...await this.insertForemanTalk(transaction, { ...input, metadata }, attachmentDigest), improvement: value };
    });
  }

  private async lockPatrolRecord(db: AsyncStateDatabase) {
    const key = this.dbDialect === "mysql" ? "`key`" : "key";
    await db.query(insertIgnore(this.dbDialect, "platform_kv", ["key", "value", "updated_at"], ["key"]))
      .run(experienceReviewStateKey, "{}", this.timestamp());
    const row = await db.query<{ value: string }>(`SELECT value FROM platform_kv WHERE ${key}=?${this.dbDialect === "sqlite" ? "" : " FOR UPDATE"}`).get(experienceReviewStateKey);
    return parseJson(row?.value);
  }

  private async lockPatrolState(db: AsyncStateDatabase) {
    const state = await this.lockPatrolRecord(db);
    return this.initializePatrolState(db, state);
  }

  private async initializePatrolState(db: AsyncStateDatabase, state: Record<string, unknown>) {
    const schedule = readPatrolSchedule(state);
    if (schedule) return { state, schedule };
    const first = (await db.query<{ first_change: string | null }>(pendingExperienceReview).get())?.first_change;
    const initialized = initialPatrolSchedule(state, this.clock.now().getTime(), first);
    await this.setPlatformRecord(experienceReviewStateKey, { ...state, ...initialized }, db);
    return { state, schedule: initialized };
  }

  async scheduledForemanPatrols(limit: number) {
    const settings = (await this.getPlatformRecord("platform_settings"))?.value;
    if (!foremanPatrolEnabled(settings)) return [];
    const existing = (await this.getPlatformRecord(experienceReviewStateKey))?.value;
    const schedule = (existing && readPatrolSchedule(existing)) ?? (await this.atomic(db => this.lockPatrolState(db))).schedule;
    const interval = patrolInterval(settings);
    const start = futurePatrolStart(schedule, interval, this.clock.now().getTime());
    if (!Number.isFinite(new Date(start).getTime())) return [];
    const cancellations = await this.db.query<PatrolCancellationRow>(upcomingPatrolCancellations).all(start);
    return scheduledPatrols(start, interval, limit, cancellations);
  }

  async cancelScheduledForemanPatrol(id: string) {
    return this.atomic(async db => {
      const { state, schedule } = await this.lockPatrolState(db);
      const settings = (await this.getPlatformRecord("platform_settings", db))?.value;
      if (!foremanPatrolEnabled(settings)) return;
      const parsedId = parsePatrolOccurrenceId(id);
      const old = parsedId === undefined ? lastSkippedExperienceReview(state.lastSkip) : undefined;
      if (old?.id === id) return { id, scheduledAt: old.scheduledAt, cancelledAt: old.skippedAt };
      const first = parsedId === undefined ? (await db.query<{ first_change: string | null }>(pendingExperienceReview).get())?.first_change : undefined;
      const legacy = first ? legacyExperienceReviewOccurrence(first, state, settings) : undefined;
      const ms = parsedId ?? (legacy?.id === id ? Date.parse(legacy.scheduledAt) : undefined);
      if (ms === undefined) return;
      const existing = await db.query<PatrolCancellationRow>(patrolCancellation).get(ms);
      if (existing) return { ...patrolCancellationReceipt(existing), id };
      if (cancellablePatrolId(id, schedule, patrolInterval(settings), this.clock.now().getTime(), legacy) === undefined) return;
      const at = this.timestamp();
      await db.query(insertPatrolCancellation).run(ms, at);
      const patrol = { ...patrolOccurrence(ms), cancelledAt: at };
      await this.appendEventWith(db, foremanPatrolCancelledEvent, patrol);
      return { ...patrol, id };
    });
  }

  async recoverScheduledTasks() {
    await this.recoverOperatorFaults();
    const settings = (await this.getPlatformRecord("platform_settings"))?.value;
    if (!foremanPatrolEnabled(settings)) return;
    const state = (await this.getPlatformRecord(experienceReviewStateKey))?.value;
    const schedule = state && readPatrolSchedule(state);
    if (schedule && duePatrol(schedule, patrolInterval(settings), this.clock.now().getTime()) === undefined) return;
    await this.atomic(async db => {
      const { state, schedule } = await this.lockPatrolState(db);
      const settings = (await this.getPlatformRecord("platform_settings", db))?.value;
      if (!foremanPatrolEnabled(settings)) return;
      const now = this.timestamp();
      const due = duePatrol(schedule, patrolInterval(settings), Date.parse(now));
      if (due === undefined) return;
      const checked = { ...state, ...schedule, checkedThrough: due };
      if (await db.query(patrolCancellation).get(due)) {
        await this.setPlatformRecord(experienceReviewStateKey, checked, db);
        return;
      }
      if (typeof state.inboxId === "string" && await db.query(activeForemanPatrol).get(state.inboxId)) {
        await this.setPlatformRecord(experienceReviewStateKey, checked, db);
        await this.appendEventWith(db, foremanPatrolSkippedEvent, { ...patrolOccurrence(due), reason: "patrol_active" });
        return;
      }
      const seq = Number((await db.query<{ event_seq: number | null }>(foremanPatrolWork).get(schedule.lastEventSeq))?.event_seq ?? 0);
      const experienceChanges = (await db.query(consumeExperienceChanges).run(now)).changes;
      if (!seq && !experienceChanges) {
        await this.setPlatformRecord(experienceReviewStateKey, checked, db);
        await this.appendEventWith(db, foremanPatrolSkippedEvent, { ...patrolOccurrence(due), reason: "no_changes" });
        return;
      }
      const task = await this.insertForemanTalk(db, foremanPatrolMessage(due, state));
      await this.setPlatformRecord(experienceReviewStateKey, { ...checked, lastReview: now, lastEventSeq: seq || schedule.lastEventSeq, inboxId: task.envelope.id }, db);
      await this.appendEventWith(db, foremanPatrolScheduledEvent, { ...patrolOccurrence(due), inboxId: task.envelope.id });
    });
  }

  private async cancelQueuedForemanPatrols(db: AsyncStateDatabase) {
    for (const { id, metadata } of await db.query<{ id: string; metadata: string }>(queuedSystemTurns).all()) {
      if (isForemanPatrolKind(parseJson(metadata).kind)) await this.cancelForemanMessageWith(db, id, true);
    }
  }

  async updateSettingsWithPatrol<T>(work: (db: AsyncStateDatabase, existing: Record<string, unknown> | undefined) => Promise<T>): Promise<T> {
    return this.atomic(async db => {
      const state = await this.lockPatrolRecord(db);
      const existing = await this.getPlatformRecord("platform_settings", db, true);
      const before = foremanPatrolEnabled(existing?.value);
      const result = await work(db, existing?.value);
      const enabled = foremanPatrolEnabled((await this.getPlatformRecord("platform_settings", db))?.value);
      if (before !== enabled) await this.cancelQueuedForemanPatrols(db);
      if (!before && enabled) {
        const { schedule } = await this.initializePatrolState(db, state);
        await this.setPlatformRecord(experienceReviewStateKey, {
          ...state, ...schedule, checkedThrough: Math.max(schedule.checkedThrough, this.clock.now().getTime()),
        }, db);
      }
      return result;
    });
  }

  async enqueueOperatorConfigurationTasks(tasks: readonly OperatorConfigurationTask[], transaction?: AsyncStateDatabase): Promise<ForemanEnvelope[]> {
    return this.enqueueSupervisionTasks("operator-configuration",tasks,transaction);
  }

  async enqueueSupervisionTasks(kind:"operator-configuration"|"machine-runtime",
    tasks:readonly {key:string;body:string;metadata:Record<string,unknown>}[], transaction?:AsyncStateDatabase): Promise<ForemanEnvelope[]> {
    if (!tasks.length) return [];
    const enqueue = async (db: AsyncStateDatabase) => {
      const queued: ForemanEnvelope[] = [];
      const keyColumn = this.dbDialect === "mysql" ? "`key`" : "key";
      for (const { key, body, metadata } of [...tasks].sort((a, b) => a.key.localeCompare(b.key))) {
        const recordKey = `${kind}:${createHash("sha256").update(key).digest("hex")}`;
        await db.query(insertIgnore(this.dbDialect, "platform_kv", ["key", "value", "updated_at"], ["key"]))
          .run(recordKey, "{}", this.timestamp());
        const row = await db.query<{ value: string }>(`SELECT value FROM platform_kv WHERE ${keyColumn}=?${this.dbDialect === "sqlite" ? "" : " FOR UPDATE"}`).get(recordKey);
        const prior = parseJson(row?.value).inboxId;
        if (typeof prior === "string" && await db.query("SELECT id FROM foreman_outbox WHERE id=? AND status IN ('queued','claimed')").get(prior)) continue;
        const { envelope } = await this.insertForemanTalk(db, { role: "system", body, metadata });
        await this.setPlatformRecord(recordKey, { inboxId: envelope.id }, db);
        queued.push(envelope);
      }
      return queued;
    };
    return transaction ? enqueue(transaction) : this.atomic(enqueue);
  }

  async enqueueObjectiveRuleRequest(requestId: string, body: string, metadata: Record<string, unknown> = {}): Promise<ForemanEnvelope | undefined> {
    return this.atomic(async (transaction) => {
      const existing = await transaction.query<{ foreman_inbox_id: string | null }>("SELECT foreman_inbox_id FROM objective_rule_requests WHERE id=?").get(requestId);
      if (!existing) return undefined;
      if (existing.foreman_inbox_id) return this.envelopeFromRow(await transaction.query("SELECT * FROM foreman_outbox WHERE id=?").get(existing.foreman_inbox_id));
      const { envelope } = await this.insertForemanTalk(transaction, { role: "system", body, metadata: { ...metadata, objective_rule_request_id: requestId } });
      await transaction.query("UPDATE objective_rule_requests SET status='notified',foreman_inbox_id=? WHERE id=? AND status='pending'").run(envelope.id, requestId);
      return envelope;
    });
  }

  private async insertForemanTalk(transaction: AsyncStateDatabase, input: { role?: string; body: string; metadata?: Record<string, unknown> }, attachmentDigest?: string): Promise<{ message: TalkMessage; envelope: ForemanEnvelope; events: Event[] }> {
    const message: TalkMessage = { id: this.uuid(), role: input.role ?? "user", body: input.body,
      metadata: input.metadata ?? {}, createdAt: this.timestamp() };
    await transaction.query("INSERT INTO business_talk_messages(id,role,body,metadata,created_at) VALUES (?,?,?,?,?)")
      .run(message.id, message.role, message.body, json(message.metadata), message.createdAt);
    const next = await this.nextSequence(transaction, "foreman_outbox");
    const envelope: ForemanEnvelope = { id: this.uuid(), messageId: message.id, text: message.body, status: "queued",
      createdAt: message.createdAt, queuedAt: message.createdAt, businessStatus: "not_started" };
    await transaction.query("INSERT INTO foreman_outbox(id,message_id,text,status,created_at,queued_at,business_status,queue_seq,conversation_id) VALUES (?,?,?,?,?,?,?,?,?)")
      .run(envelope.id, envelope.messageId, envelope.text, envelope.status, envelope.createdAt, envelope.queuedAt, envelope.businessStatus, next, conversationId(message.metadata) ?? null);
    if (attachmentDigest) await this.setPlatformRecord(attachmentKey(envelope.id), addAttachment(attachmentDigest), transaction);
    message.metadata = { ...message.metadata, inbox_id: envelope.id };
    await transaction.query("UPDATE business_talk_messages SET metadata=? WHERE id=?").run(json(message.metadata), message.id);
    const events = [
      await this.appendEventWith(transaction, "talk.message.created", message),
      await this.appendEventWith(transaction, "foreman.message.queued", envelope),
    ];
    return { message, envelope, events };
  }

  private async recordForemanRunResult(transaction: AsyncStateDatabase, runId: string, status: BusinessRun["status"], seq: number): Promise<void> {
    const delivery = await transaction.query<{ result_seq: number | null }>("SELECT result_seq FROM async_foreman_run_results WHERE run_id=?").get(runId);
    if (!delivery || delivery.result_seq !== null) return;
    await transaction.query("UPDATE async_foreman_run_results SET result_seq=?,result_status=? WHERE run_id=? AND result_seq IS NULL")
      .run(seq, status, runId);
  }

  async isForemanRunResult(inboxId: string): Promise<boolean> {
    if (await this.db.query("SELECT run_id FROM async_foreman_run_results WHERE result_inbox_id=?").get(inboxId)) return true;
    const result = await this.db.query<CancelledSourceRow>(`SELECT message.id,message.role,message.body,message.metadata,message.created_at
      FROM business_talk_messages message JOIN foreman_outbox inbox ON inbox.message_id=message.id
      WHERE inbox.id=? AND message.role='system'`).get(inboxId);
    const message = cancelledSource(result);
    return Boolean(message && foremanResultRun(message.metadata));
  }

  async deliverObjectiveCycleInboxes(): Promise<void> {
    const at = this.timestamp();
    const due = await this.db.query<{ id: string; objective_id: string }>(`SELECT cycle.id,cycle.objective_id FROM objective_cycles AS cycle
      JOIN objectives AS target ON target.id=cycle.objective_id AND target.active_cycle=cycle.id
      LEFT JOIN objective_cycle_inboxes AS mailbox ON mailbox.cycle_id=cycle.id
      WHERE target.state='active' AND cycle.state='discovering' AND mailbox.inbox_id IS NULL ORDER BY cycle.created_at,cycle.id LIMIT 20`).all();
    for (const cycle of due) await this.atomic(async (db) => {
      await db.query("UPDATE objectives SET state=state WHERE id=?").run(cycle.objective_id);
      const target = await db.query<{ grant_json: string }>("SELECT grant_json FROM objectives WHERE id=? AND state='active' AND active_cycle=?").get(cycle.objective_id, cycle.id);
      if (!target || JSON.parse(target.grant_json).expires_at <= at) return;
      if (await db.query("SELECT inbox_id FROM objective_cycle_inboxes WHERE cycle_id=?").get(cycle.id)) return;
      const { envelope } = await this.insertForemanTalk(db, { role: "system", body: `目标周期 ${cycle.id} 等待厂长审阅观察材料。`, metadata: { kind: "objective_discovery", cycle_id: cycle.id } });
      await db.query("INSERT INTO objective_cycle_inboxes (cycle_id,inbox_id,objective_id,prepared_at) VALUES (?,?,?,?)")
        .run(cycle.id, envelope.id, cycle.objective_id, at);
    });
  }

  async getObjectiveCycleInbox(inboxId: string) {
    if (!(await asyncTableColumns(this.db, "objective_cycle_inboxes")).size) return undefined;
    const row = await this.db.query<{ cycle_id: string; objective_id: string; context: string; state: string; plan_asset: string | null; objective_state: string; grant_json: string; active_cycle: string | null }>(`SELECT mailbox.cycle_id,mailbox.objective_id,cycle.context,cycle.state,cycle.plan_asset,
      target.state AS objective_state,target.grant_json,target.active_cycle FROM objective_cycle_inboxes AS mailbox
      JOIN objective_cycles AS cycle ON cycle.id=mailbox.cycle_id
      JOIN objectives AS target ON target.id=mailbox.objective_id WHERE mailbox.inbox_id=?`).get(inboxId);
    if (!row) return undefined;
    return { cycleId: row.cycle_id, objectiveId: row.objective_id, context: row.context, state: row.state, committedPlan: row.plan_asset,
      active: row.state === "discovering" && row.objective_state === "active" && row.active_cycle === row.cycle_id
        && JSON.parse(row.grant_json).expires_at > this.timestamp() };
  }

  async deliverForemanRunResults(): Promise<void> {
    const due = await this.db.query<{ run_id: string }>(`SELECT run_id FROM async_foreman_run_results
      WHERE result_seq IS NOT NULL AND result_inbox_id IS NULL ORDER BY result_seq LIMIT 100`).all();
    for (const { run_id: runId } of due) {
      await this.atomic(async (transaction) => {
        if (this.dbDialect === "sqlite") await transaction.query("UPDATE async_foreman_run_results SET result_seq=result_seq WHERE run_id=?").run(runId);
        const result = await transaction.query<{ source_inbox_id: string; project_id: string | null; result_seq: number; result_status: string }>(
          `SELECT source_inbox_id,project_id,result_seq,result_status FROM async_foreman_run_results
          WHERE run_id=? AND result_seq IS NOT NULL AND result_inbox_id IS NULL` + (this.dbDialect === "sqlite" ? "" : " FOR UPDATE"),
        ).get(runId);
        if (!result) return;
        const run = await transaction.query<{ business_system_id: string }>("SELECT business_system_id FROM business_runs WHERE id=?").get(runId);
        if (!run) throw new Error("Foreman result refers to a missing business run");
        const { envelope } = await this.insertForemanTalk(transaction, {
          role: "system",
          body: `运行 ${runId} 已结束，状态为 ${result.result_status}。请读取当前运行记录并汇报结果。`,
          metadata: {
            kind: "run_result", run_id: runId, status: result.result_status, event_seq: Number(result.result_seq),
            source_inbox_id: result.source_inbox_id, business_system_id: run.business_system_id,
            ...(result.project_id ? { project_id: result.project_id } : {}),
          },
        });
        await transaction.query("UPDATE async_foreman_run_results SET result_inbox_id=? WHERE run_id=?").run(envelope.id, runId);
      }).catch((error) => {
        // Another SQLite connection may already hold the write lock.
        // The next recovery pass will see results that the other writer did not deliver.
        if (this.dbDialect !== "sqlite" || !/database is locked/i.test(providerErrorText(error))) throw error;
      });
    }
  }

  private async appendEventWith(db: AsyncStateDatabase, type: string, data: unknown): Promise<Event> {
    let enriched = data;
    if (data && typeof data === "object" && !Array.isArray(data)) {
      const record = data as Record<string, unknown>;
      const unitRunId = typeof record.unitRunId === "string" ? record.unitRunId : typeof record.unit_run_id === "string" ? record.unit_run_id : undefined;
      const runId = typeof record.runId === "string" ? record.runId : typeof record.run_id === "string" ? record.run_id : undefined;
      const coordination = unitRunId
        ? await db.query<{ coordination_id: string | null; context_ref: string | null }>("SELECT coordination_id,context_ref FROM unit_runs WHERE id=?").get(unitRunId)
        : runId
        ? await db.query<{ metadata: string }>("SELECT metadata FROM business_runs WHERE id=?").get(runId).then((row) => {
            const metadata = row ? parseJson(row.metadata) : {};
            const value = metadata.coordination && typeof metadata.coordination === "object" && !Array.isArray(metadata.coordination) ? metadata.coordination as Record<string, unknown> : undefined;
            const id = typeof metadata.coordination_id === "string" ? metadata.coordination_id : typeof value?.coordination_id === "string" ? value.coordination_id : undefined;
            const ref = typeof metadata.context_ref === "string" ? metadata.context_ref : typeof value?.context_ref === "string" ? value.context_ref : typeof value?.contextRef === "string" ? value.contextRef : undefined;
            return { coordination_id: id ?? (ref === undefined ? null : runId ?? null), context_ref: ref ?? null };
          })
        : undefined;
      if (coordination?.coordination_id || coordination?.context_ref) {
        enriched = { ...record, ...(coordination.coordination_id ? { coordination_id: coordination.coordination_id } : {}), ...(coordination.context_ref ? { context_ref: coordination.context_ref } : {}) };
      }
    }
    const event: Event = { id: this.uuid(), seq: 0, type, data: enriched, createdAt: this.timestamp() };
    const next = await this.nextSequence(db, "business_events");
    await db.query("INSERT INTO business_events(seq,id,type,data,created_at) VALUES (?,?,?,?,?)").run(next, event.id, type, json(enriched), event.createdAt);
    event.seq = next;
    const current = this.transactionEvents.get(db);
    if (current) current.push(event);
    else this.notifyEvent(event);
    return event;
  }

  /** Allocate a sequence under the provider transaction without MAX()+1 races. */
  private async nextSequence(db: AsyncStateDatabase, name: "business_events" | "foreman_outbox"): Promise<number> {
    await db.query("UPDATE business_sequences SET value=value+1 WHERE name=?").run(name);
    const row = await db.query<{ value: number }>("SELECT value FROM business_sequences WHERE name=?").get(name);
    if (!row) throw new Error(`business sequence is not initialized: ${name}`);
    return Number(row.value);
  }

  async appendEvent(type: string, data: unknown): Promise<Event> { return this.atomic((db) => this.appendEventWith(db, type, data)); }

  /** Append an event inside a caller-owned transaction. Platform imports use
   * this to keep imported records and their audit events atomic. */
  async appendEventInTransaction(database: AsyncStateDatabase, type: string, data: unknown): Promise<Event> {
    return this.appendEventWith(database, type, data);
  }

  async listForemanInbox(limit = 50): Promise<ForemanEnvelope[]> {
    const bounded = Math.max(1, Math.min(200, Math.trunc(limit)));
    const rows = await this.db.query(`SELECT * FROM foreman_outbox WHERE status IN ('queued','claimed','processing')
      AND ${availableForemanTurn(this.dbDialect)} ORDER BY queue_seq,id LIMIT ?`).all(bounded);
    return rows.map((row) => this.envelopeFromRow(row));
  }

  async listForemanTurns(messageIds: readonly string[]): Promise<ForemanEnvelope[]> {
    if (!messageIds.length) return [];
    const ids = buildInClause(messageIds);
    const rows = await this.db.query(`SELECT * FROM foreman_outbox WHERE message_id IN (${ids.sql}) ORDER BY queue_seq,id`).all(...ids.params);
    return rows.map(row => this.envelopeFromRow(row));
  }

  async listQueuedForemanMessageIds(): Promise<string[]> {
    const now = this.timestamp();
    // InnoDB locks the card status index during UPDATE ... NOT EXISTS, conflicting with concurrent claims.
    // Poll without write locks. Only lock an affected inbox and recheck its card after obtaining the lock.
    const missing = await this.db.query<{ id: string }>(missingQuestionInboxes).all(now);
    for (const { id } of missing) {
      await this.atomic(async (db) => {
        const waiting = await db.query(waitingQuestionInbox + (this.dbDialect === "sqlite" ? "" : " FOR UPDATE")).get(id);
        if (!waiting || await db.query(liveQuestionCard).get(id, now)) return;
        await db.query(recoverQuestionInbox).run(now, now, id);
      });
    }
    const rows = await this.db.query<{ id: string }>(`SELECT id FROM foreman_outbox WHERE status='queued'
      AND ${activeConversation} AND ${availableForemanTurn(this.dbDialect)} ORDER BY queue_seq,id`).all();
    return rows.map(({ id }) => id);
  }

  async resumeHarnessRuns(selection: { profileId?: string; unitId?: string; runId?: string }): Promise<string[]> {
    return this.atomic(async (transaction) => {
      const rows = await transaction.query<{ id: string; run_id: string; unit_id: string }>(
        `SELECT unit.id,unit.run_id,unit.unit_id FROM unit_runs AS unit JOIN business_units AS binding ON unit.unit_id=binding.id
        WHERE unit.status='waiting_resources' AND unit.error IN (${operatorHarnessWaitClause.sql}) AND binding.kind='operator' AND binding.status<>'archived'
        ${selection.unitId ? "AND binding.id=?" : ""} ${selection.runId ? "AND unit.run_id=?" : ""}
        ORDER BY unit.run_id,unit.id`).all(...operatorHarnessWaitClause.params, ...(selection.unitId ? [selection.unitId] : []), ...(selection.runId ? [selection.runId] : []));
      if (!rows.length) return [];
      const profiles = await this.listHarnessProfiles(transaction);
      const runIds = new Set<string>();
      for (const row of rows) {
        const run = await this.lockBusinessRun(transaction, row.run_id);
        if (!run || run.status === "cancelled" || run.status === "completed" || run.status === "paused") continue;
        const unit = await this.getExecutionUnit(transaction, row.unit_id);
        if (!unit || unit.status === "archived") continue;
        const resolved = resolveOperatorBinding(unit, profiles);
        if ("reason" in resolved || selection.profileId && resolved.profile.id !== selection.profileId) continue;
        const result = await transaction.query(`UPDATE unit_runs SET status='queued',attempt=attempt+1,session_id=NULL,error=NULL,waiting_foreman_id=NULL,updated_at=?
          WHERE id=? AND status='waiting_resources' AND error IN (${operatorHarnessWaitClause.sql})`)
          .run(this.timestamp(), row.id, ...operatorHarnessWaitClause.params);
        if (result.changes) {
          await this.resetOperatorExecution(transaction, row.id, unit);
          for (const [sql, ...params] of retireOperatorWaits(false, true, this.timestamp(), row.run_id)) await transaction.query(sql).run(...params);
          await this.retireOperatorFaultEnvelopes(transaction, row.run_id, this.timestamp());
          runIds.add(row.run_id);
        }
      }
      return [...runIds];
    });
  }

  async hasRuntimeWaitingRuns(): Promise<boolean> {
    return Boolean(await this.db.query(
      "SELECT id FROM unit_runs WHERE status='waiting_resources' AND error='operator-runtime-unavailable' LIMIT 1",
    ).get());
  }

  async resumeRuntimeRuns(): Promise<string[]> {
    return this.atomic(async (transaction) => {
      const rows = await transaction.query<{ id: string; run_id: string }>("SELECT id,run_id FROM unit_runs WHERE status='waiting_resources' AND error='operator-runtime-unavailable'").all();
      const runIds = new Set<string>();
      for (const row of rows) {
        const run = await this.lockBusinessRun(transaction, row.run_id);
        if (!run || run.status === "paused") continue;
        const result = await transaction.query("UPDATE unit_runs SET status='queued',session_id=NULL,error=NULL,updated_at=? WHERE id=? AND status='waiting_resources' AND error='operator-runtime-unavailable'")
          .run(this.timestamp(), row.id);
        if (result.changes) runIds.add(row.run_id);
      }
      return [...runIds];
    });
  }

  async getForemanMessage(id: string): Promise<ForemanEnvelope | undefined> {
    const row = await this.db.query("SELECT * FROM foreman_outbox WHERE id=?").get(id);
    return row ? this.envelopeFromRow(row) : undefined;
  }

  async setupReviewOriginId(reviewId: string) {
    return (await this.db.query<{ origin_id: string }>("SELECT origin_id FROM production_operator_reviews WHERE review_id=? AND returned_at IS NOT NULL").get(reviewId))?.origin_id;
  }

  private async returnSetupReview(db: AsyncStateDatabase, reviewId: string, outcome: string) {
    const link = await db.query<{ stage_key: string; origin_id: string }>(
      "SELECT stage_key,origin_id FROM production_operator_reviews WHERE review_id=? AND returned_at IS NULL").get(reviewId);
    if (!link) return;
    const changed = await db.query("UPDATE production_operator_reviews SET returned_at=? WHERE review_id=? AND returned_at IS NULL")
      .run(this.timestamp(), reviewId);
    if (!changed.changes) return;
    const scoped = new AsyncBusinessStore(db, { clock: this.clock, uuid: this.uuid, graphShadowProvider: this.graphShadowProvider });
    await scoped.appendForemanConversation(link.origin_id, setupReviewReceipt(link.stage_key, outcome), { setup_review_id: reviewId }, "system");
  }

  private async inheritTalkAttachments(db: AsyncStateDatabase, from: string, to: string) {
    const grant = await this.getPlatformRecord(attachmentKey(from), db);
    if (grant) await this.setPlatformRecord(attachmentKey(to), grant.value, db);
  }

  async appendForemanConversation(id: string, body: string, metadata: Record<string, unknown> = {}, role: "user" | "system" = "user", attachmentDigest?: string): Promise<{ message: TalkMessage; envelope: ForemanEnvelope; events: Event[] } | undefined> {
    return this.atomic(async (db) => {
      const current = await db.query<{ id: string; message_id: string; text: string; status: ForemanEnvelope["status"] }>(
        "SELECT id,message_id,text,status FROM foreman_outbox WHERE id=?" + (this.dbDialect === "sqlite" ? "" : " FOR UPDATE"),
      ).get(id);
      if (!current || current.status === "cancelled") return undefined;
      const original = await db.query<{ metadata: string }>("SELECT metadata FROM business_talk_messages WHERE id=?").get(current.message_id);
      const sourceMetadata = parseJson(original?.metadata);
      const conversation = conversationId(sourceMetadata);
      if (metadata.foreman_session_id !== undefined && metadata.foreman_session_id !== conversation) return;
      if (conversation) {
        const session = await db.query<Conversation>("SELECT * FROM foreman_conversations WHERE id=?" + (this.dbDialect === "sqlite" ? "" : " FOR UPDATE")).get(conversation);
        if (!session || session.status === "closed" || session.status === "paused" && role === "user" && !metadata.foreman_question_id
          || metadata.business_system_id !== undefined && metadata.business_system_id !== session.business_system_id
          || metadata.project_id !== undefined && metadata.project_id !== session.project_id) return;
      }
      if (attachmentDigest) {
        const key = attachmentKey(id);
        const grant = await this.getPlatformRecord(key, db, true);
        await this.setPlatformRecord(key, addAttachment(attachmentDigest, grant?.value), db);
      }
      const message: TalkMessage = {
        id: this.uuid(), role, body,
        metadata: { ...sourceMetadata, ...metadata, inbox_id: id, append_to_inbox_id: id },
        createdAt: this.timestamp(),
      };
      await db.query("INSERT INTO business_talk_messages(id,role,body,metadata,created_at) VALUES (?,?,?,?,?)")
        .run(message.id, message.role, message.body, json(message.metadata), message.createdAt);
      const text = current.text ? `${current.text}\n\n${body}` : body;
      if (current.status === "claimed" || current.status === "processing") {
        await db.query("UPDATE business_talk_messages SET metadata=? WHERE id=?")
          .run(json({ ...sourceMetadata, append_pending: true }), current.message_id);
      }
      const events: Event[] = [await this.appendEventWith(db, "talk.message.created", message)];
      if (["paused", "done", "failed"].includes(current.status)) {
        await db.query("UPDATE foreman_outbox SET text=?,status='queued',claim_token=NULL,claimed_at=NULL,completed_at=NULL,last_event_at=?,business_status='not_started',business_reason='appended' WHERE id=?")
          .run(text, message.createdAt, id);
      } else {
        await db.query("UPDATE foreman_outbox SET text=?,last_event_at=? WHERE id=?").run(text, message.createdAt, id);
      }
      const envelope = this.envelopeFromRow(await db.query("SELECT * FROM foreman_outbox WHERE id=?").get(id));
      if (envelope.status === "queued") events.push(await this.appendEventWith(db, "foreman.message.requeued", { ...envelope, inboxId: id, reason: "appended" }));
      return { message, envelope, events };
    });
  }

  async applyForemanMailboxWrite(inboxId: string, claimToken: string, request: { id: string; digest: string },
    apply: (store: AsyncBusinessStore) => Promise<CtlResponse>): Promise<CtlResponse> {
    const reject = (code: string, message: string): CtlResponse => ({ id: request.id, ok: false, result: null, error: { code, message } });
    try {
      return await this.atomic(async (db) => {
        if (this.dbDialect === "sqlite") {
          await db.query("UPDATE foreman_outbox SET status=status WHERE id=? AND status='claimed' AND claim_token=?").run(inboxId, claimToken);
        }
        const claim = await db.query("SELECT id FROM foreman_outbox WHERE id=? AND status='claimed' AND claim_token=?"
          + (this.dbDialect === "sqlite" ? "" : " FOR UPDATE")).get(inboxId, claimToken);
        if (!claim || !await this.validHarnessHost("foreman",inboxId,db)) return reject("FOREMAN_CLAIM_INACTIVE", "当前工单租约已失效");
        const existing = await db.query<{ digest: string; reply: string }>(
          "SELECT digest,reply FROM foreman_mailbox_receipts WHERE message_id=? AND request_id=?",
        ).get(inboxId, request.id);
        if (existing) return existing.digest === request.digest ? JSON.parse(existing.reply) as CtlResponse
          : reject("FOREMAN_REQUEST_CONFLICT", "请求 id 已用于不同的参数或操作");
        const scoped = new AsyncBusinessStore(db, { clock: this.clock, uuid: this.uuid, graphShadowProvider: this.graphShadowProvider });
        scoped.transactionEvents.set(db, this.transactionEvents.get(db)!);
        const reply = await apply(scoped);
        if (!reply.ok) throw new ForemanMailboxRejection(reply);
        await db.query("INSERT INTO foreman_mailbox_receipts(message_id,request_id,digest,reply) VALUES (?,?,?,?)")
          .run(inboxId, request.id, request.digest, json(reply));
        return reply;
      });
    } catch (error) {
      if (error instanceof ForemanMailboxRejection) return error.reply;
      throw error;
    }
  }

  async recoverStaleForemanClaims(cutoff: string): Promise<string[]> {
    return this.atomic(async (transaction) => {
      const rows = await transaction.query<{ id: string; message_id: string }>(
        "SELECT id,message_id FROM foreman_outbox WHERE status='claimed' AND claimed_at IS NOT NULL AND claimed_at < ?",
      ).all(cutoff);
      if (!rows.length) return [];
      const at = this.timestamp();
      const recovered: string[] = [];
      for (const row of rows) {
        const result = await transaction.query("UPDATE foreman_outbox SET status='queued',claim_token=NULL,claimed_at=NULL,last_event_at=?,business_status='not_started',business_reason='worker-stale-recovered' WHERE id=? AND status='claimed' AND claimed_at < ?")
          .run(at, row.id, cutoff);
        if (!result.changes) continue;
        recovered.push(row.id);
        await this.appendEventWith(transaction, "foreman.message.requeued", { id: row.id, messageId: row.message_id, reason: "STALE_CLAIM_RECOVERED" });
      }
      return recovered;
    });
  }

  async claimForemanMessage(id: string, claimToken = this.uuid()): Promise<ForemanEnvelope | undefined> {
    return this.atomic(async (db) => {
      if (await this.cancelPausedForemanPatrol(db, id)) return;
      const conversation = await this.lockForemanConversation(db, id);
      if (conversation === false) return;
      const at = this.timestamp();
      const result = await db.query(`UPDATE foreman_outbox SET status='claimed',claim_token=?,claimed_at=?,started_at=COALESCE(started_at,?),last_event_at=?,business_status='in_progress'
        WHERE id=? AND status='queued' AND ${availableForemanTurn(this.dbDialect)}`).run(claimToken, at, at, at, id);
      if (!result.changes) return undefined;
      await db.query(clearNativeReview).run(id, id);
      const value = this.envelopeFromRow(await db.query("SELECT * FROM foreman_outbox WHERE id=?").get(id));
      await this.appendEventWith(db, "foreman.message.claimed", { id: value.id, messageId: value.messageId, status: value.status, claimedAt: value.claimedAt });
      return value;
    });
  }

  private async cancelPausedForemanPatrol(db: AsyncStateDatabase, id: string) {
    if (foremanPatrolEnabled((await this.getPlatformRecord("platform_settings", db))?.value)) return false;
    const source = await db.query<{ metadata: string }>(queuedSystemTurns + " AND inbox.id=?").get(id);
    if (!source || !isForemanPatrolKind(parseJson(source.metadata).kind)) return false;
    await this.cancelForemanMessageWith(db, id, true);
    return true;
  }

  async getForemanExecution(id: string, db = this.db): Promise<ForemanExecution | undefined> {
    const row = await db.query<{ scope_key: string; profile_key: string; binding: string; official_session_id: string | null }>(
      "SELECT scope_key,profile_key,binding,official_session_id FROM async_foreman_execution WHERE inbox_id=?",
    ).get(id);
    if (!row) return undefined;
    const binding = JSON.parse(row.binding) as Pick<ForemanExecution, "profile" | "credentialRef" | "origin">;
    return { ...binding, scopeKey: row.scope_key, profileKey: row.profile_key, resumeId: row.official_session_id ?? undefined };
  }

  private async lockForemanConversation(db: AsyncStateDatabase, id: string) {
    if (this.dbDialect === "sqlite") await db.query("UPDATE foreman_outbox SET status=status WHERE id=? AND status='queued'").run(id);
    const conversation = (await db.query<{ conversation_id: string | null }>("SELECT conversation_id FROM foreman_outbox WHERE id=?").get(id))?.conversation_id;
    if (conversation && !await lockConversationTurn(db, id, conversation)) return false;
    return conversation;
  }

  async claimForemanExecution(id: string, claimToken: string, scope: { systemId?: string; projectId?: string },
    profile: AsyncHarnessProfile, credentialRef?: string, expectPinned?: boolean, localObjective=false): Promise<{ envelope: ForemanEnvelope; execution: ForemanExecution } | undefined> {
    return this.atomic(async (db) => {
      if (await this.cancelPausedForemanPatrol(db, id)) return;
      const conversation = await this.lockForemanConversation(db, id);
      if (conversation === false) return;
      const scopeKey = conversation ? conversationKey(conversation)
        : createHash("sha256").update(json([scope.systemId, scope.projectId])).digest("hex");
      const queued = await db.query<{ status: string; queue_seq: number; business_reason: string | null }>(`SELECT status,queue_seq,business_reason FROM foreman_outbox WHERE id=? AND ${availableForemanTurn(this.dbDialect)}`
        + (this.dbDialect === "sqlite" ? "" : " FOR UPDATE")).get(id);
      if (queued?.status !== "queued") return;
      const prior = await this.getForemanExecution(id, db);
      if (prior && prior.scopeKey !== scopeKey) throw new Error("foreman-execution-scope-changed");
      if (expectPinned !== undefined && (Boolean(prior) !== expectPinned || (prior && prior.profile.image !== profile.image))) return undefined;
      let origin:HarnessOrigin|undefined;
      const host=this.harnessHost;
      if(host) {
        if(!host.id||profile.role!=="foreman"||prior&&prior.origin?.hostId!==host.id)return;
        if(queued.business_reason==="worker-stale-recovered"&&!prior?.resumeId)return;
        if(credentialRef!==await this.getHarnessProfileSecretRef(profile.id,db))return;
        if(credentialRef&&!localObjective)origin={hostId:host.id};
        else origin=await reserveNativeLogin(this,db,profile,"factory",prior?.origin);
        if(!origin)return;
      }
      const profileKey = createHash("sha256").update(json([
        profile.id, profile.runtime, profile.model, profile.base_url, profile.image, profile.network, profile.execution_mode, credentialRef,
        ...(origin?[origin.hostId,origin.login?.ownerVersion,origin.login?.version]:[]),
      ])).digest("hex");
      if(host&&prior&&prior.profileKey!==profileKey)return;
      const installed = await db.query(insertIgnore(this.dbDialect, "async_foreman_sessions", ["scope_key"], ["scope_key"])).run(scopeKey);
      await db.query("UPDATE async_foreman_sessions SET inbox_id=inbox_id WHERE scope_key=?").run(scopeKey);
      const scopeRow = await db.query<{ inbox_id: string | null; source_inbox_id: string | null; profile_key: string | null; official_session_id: string | null }>(
        "SELECT inbox_id,source_inbox_id,profile_key,official_session_id FROM async_foreman_sessions WHERE scope_key=?" + (this.dbDialect === "sqlite" ? "" : " FOR UPDATE"),
      ).get(scopeKey);
      if (scopeRow?.inbox_id && scopeRow.inbox_id !== id) {
        const owner = await db.query<{ status: string }>("SELECT status FROM foreman_outbox WHERE id=?").get(scopeRow.inbox_id);
        if (owner?.status === "claimed" || owner?.status === "queued") return;
      }
      const reset = conversation ? undefined : await this.getPlatformRecord("foreman_session_reset", db, this.dbDialect === "mysql");
      const followUp = queued.business_reason === "appended";
      const historical = (reset && queued.queue_seq <= Number(reset.value.queueSeq))
        || (followUp && scopeRow?.source_inbox_id != null && scopeRow.source_inbox_id !== id);
      const legacySession = !host && !conversation && !reset && !followUp && installed.changes && !scope.systemId && !scope.projectId && typeof profile.foreman_session_id === "string"
        ? profile.foreman_session_id : undefined;
      const resumeId = !historical && scopeRow?.profile_key === profileKey ? scopeRow?.official_session_id ?? undefined : legacySession;
      const execution = prior ?? { profile, credentialRef, scopeKey, profileKey, resumeId,origin };
      if (!prior) {
        await db.query("INSERT INTO async_foreman_execution(inbox_id,scope_key,profile_key,binding,official_session_id) VALUES (?,?,?,?,?)")
          .run(id, scopeKey, profileKey, json({ profile, credentialRef,origin }), resumeId ?? null);
      } else if (historical && followUp && prior.resumeId) {
        // A shared native session may have acquired unrelated turns since this
        // inbox finished. Rebuild a follow-up from its own transcript instead.
        execution.resumeId = undefined;
        await db.query("UPDATE async_foreman_execution SET official_session_id=NULL WHERE inbox_id=?").run(id);
      }
      // All turns take the scope lock. Only a current turn may replace the
      // shared cursor, and a reset can withdraw that right while it runs.
      if (historical) await db.query("UPDATE async_foreman_sessions SET inbox_id=? WHERE scope_key=?").run(id, scopeKey);
      else await db.query("UPDATE async_foreman_sessions SET inbox_id=?,source_inbox_id=?,profile_key=NULL,official_session_id=NULL WHERE scope_key=?")
        .run(id, id, scopeKey);
      const at = this.timestamp();
      const updated = await db.query("UPDATE foreman_outbox SET status='claimed',claim_token=?,claimed_at=?,started_at=COALESCE(started_at,?),last_event_at=?,business_status='in_progress' WHERE id=? AND status='queued'")
        .run(claimToken, at, at, at, id);
      if (!updated.changes) throw new Error("foreman-execution-claim-lost");
      await db.query(clearNativeReview).run(id, id);
      const envelope = this.envelopeFromRow(await db.query("SELECT * FROM foreman_outbox WHERE id=?").get(id));
      await this.appendEventWith(db, "foreman.message.claimed", { id: envelope.id, messageId: envelope.messageId, status: envelope.status, claimedAt: envelope.claimedAt });
      return { envelope, execution };
    });
  }

  async validHarnessHost(role:"foreman"|"operator",id:string,tx?:AsyncStateDatabase) {
    if(!this.harnessHost)return true;
    const binding=role==="foreman"?await this.getForemanExecution(id,tx):await this.getUnitExecution(id,tx);
    // Platform notifications, remote dispatch and scripts have no local login.
    if(!binding)return true;
    if("unit" in binding&&!binding.origin)return !binding.resumeId&&!binding.checkpointEngine;
    if(!binding.profile||binding.credentialRef!==await this.getHarnessProfileSecretRef(binding.profile.id,tx))return false;
    const scope="unit" in binding?binding.unit.businessSystemId:"factory";
    return currentHarnessOrigin(this.harnessHost,binding,scope,tx);
  }

  async ownsForemanClaim(id: string, claimToken: string, executionPlanId?: string): Promise<boolean> {
    if(this.writeGuard&&!await this.writeGuard(this.db).then(()=>true,()=>false))return false;
    if(!await this.validHarnessHost("foreman",id))return false;
    if (executionPlanId !== undefined) return Boolean(await this.db.query(`SELECT t.id FROM foreman_outbox t
      JOIN foreman_plans p ON p.execution_id=t.id WHERE t.id=? AND t.status='claimed' AND t.claim_token=?
      AND p.id=? AND p.status='executing'`).get(id, claimToken, executionPlanId));
    return Boolean(await this.db.query("SELECT id FROM foreman_outbox WHERE id=? AND status='claimed' AND claim_token=?").get(id, claimToken));
  }

  async recordHarnessCostReceipt(role: "foreman" | "operator", ownerId: string, claimId: string, receipt: HarnessCostReceipt, repairRound = 0, wakeRound = 0): Promise<boolean> {
    if (receipt.source !== "claude-cli-result" || !/^[a-z0-9_-]{1,128}$/i.test(receipt.sessionId)
      || !Number.isSafeInteger(receipt.amountMicrousd) || receipt.amountMicrousd < 0) throw new Error("harness-cost-receipt-invalid");
    // The same claim can host multiple independent Agent turns during program repair.
    const identity = repairRound > 0 ? [role, ownerId, claimId, repairRound] : [role, ownerId, claimId];
    if (wakeRound > 0) identity.push("perception-wake", wakeRound);
    const invocationId = createHash("sha256").update(json(identity)).digest("hex");
    return this.atomic(async (db) => {
      const local = this.dbDialect === "sqlite";
      if (this.dbDialect === "sqlite") {
        if (role === "foreman") await db.query("UPDATE foreman_outbox SET status=status WHERE id=?").run(ownerId);
        else await db.query("UPDATE unit_runs SET status=status WHERE id=?").run(ownerId);
      }
      const claimQuery = role === "foreman"
        ? local ? "SELECT id FROM foreman_outbox WHERE id=? AND status='claimed' AND claim_token=?"
          : "SELECT id FROM foreman_outbox WHERE id=? AND status='claimed' AND claim_token=? FOR UPDATE"
        : local ? "SELECT id FROM unit_runs WHERE id=? AND status='running' AND session_id=?"
          : "SELECT id FROM unit_runs WHERE id=? AND status='running' AND session_id=? FOR UPDATE";
      const owner = await db.query(claimQuery).get(ownerId, claimId);
      if (!owner || !await this.validHarnessHost(role,ownerId,db)) return false;
      const previous = await db.query<{ source: string; official_session_id: string; amount_microusd: number | bigint | string }>(
        "SELECT source,official_session_id,amount_microusd FROM async_harness_cost_receipts WHERE invocation_id=?").get(invocationId);
      if (previous) {
        if (previous.source !== receipt.source || previous.official_session_id !== receipt.sessionId
          || Number(previous.amount_microusd) !== receipt.amountMicrousd) throw new Error("harness-cost-receipt-conflict");
        return true;
      }
      await db.query("INSERT INTO async_harness_cost_receipts(invocation_id,role,owner_id,source,official_session_id,amount_microusd,created_at) VALUES (?,?,?,?,?,?,?)")
        .run(invocationId, role, ownerId, receipt.source, receipt.sessionId, receipt.amountMicrousd, this.timestamp());
      return true;
    });
  }

  async saveForemanExecutionSession(id: string, claimToken: string, sessionId: string): Promise<boolean> {
    if (!sessionId.trim()) return false;
    return this.atomic(async (db) => {
      const owner = await db.query("SELECT id FROM foreman_outbox WHERE id=? AND status='claimed' AND claim_token=?" + (this.dbDialect === "sqlite" ? "" : " FOR UPDATE"))
        .get(id, claimToken);
      if (!owner) return false;
      if(!await this.validHarnessHost("foreman",id,db))return false;
      await db.query("UPDATE async_foreman_execution SET official_session_id=? WHERE inbox_id=?").run(sessionId, id);
      return true;
    });
  }

  async completeForemanMessage(id: string, claimToken?: string): Promise<ForemanEnvelope | undefined> {
    const at = this.timestamp();
    const current = await this.db.query<{ started_at: string | null; queued_at: string | null; created_at: string }>(
      "SELECT started_at,queued_at,created_at FROM foreman_outbox WHERE id=?",
    ).get(id);
    const elapsedMs = elapsedMilliseconds(current?.started_at ?? current?.queued_at ?? current?.created_at, at);
    const predicate = claimToken ? "id=? AND status='claimed' AND claim_token=?" : "id=? AND status IN ('queued','claimed')";
    const changed = await this.db.query(`UPDATE foreman_outbox SET status='done',completed_at=?,last_event_at=?,elapsed_ms=?,business_status='no_change' WHERE ${predicate}`)
      .run(...(claimToken ? [at, at, elapsedMs, id, claimToken] : [at, at, elapsedMs, id]));
    const value = await this.getForemanMessage(id);
    if (changed.changes && value) await this.appendEvent("foreman.message.completed", { id: value.id, messageId: value.messageId, status: value.status });
    return value;
  }

  private async settleResourceTurn(transaction: AsyncStateDatabase, id: string, linked: PermissionSignalRow[], appended: boolean, at: string) {
    const rebuilt = await transaction.query<RebuiltTurn>(rebuiltTurn).get(id);
    if (rebuilt) return rebuiltResourceOutcome(rebuilt);
    const signal = linked.find(operatorResourceRequest);
    if (!signal) return;
    const resumed = resumedBrowserOutcome(signal);
    if (resumed) return resumed;
    if (appended) return { businessStatus: "not_started" as const, reason: "appended", reply: { status: "appended" } as const };
    const wait = await transaction.query<ResourceWait>(operatorResourceWait + " AND signal.id=?").get(id, signal.id);
    if (!wait) return resourceTurnOutcome(null);
    return this.applyOrdinaryWait(transaction, id, wait, at, false);
  }

  private async applyOrdinaryWait(transaction: AsyncStateDatabase, id: string, wait: ResourceWait, at: string, browserCallback: boolean) {
    const ticket = await transaction.query<BrowserTicketForWait>(browserTicketForWait)
      .get("browser-auth:" + wait.id, wait.business_system_id, wait.project_id, wait.id);
    const proof = await transaction.query<ResourceProof>(operatorResourceProof + (this.dbDialect === "sqlite" ? "" : " FOR UPDATE"))
      .get(wait.unit_id, wait.id, wait.required_resource, wait.required_resource);
    const primaryId = frozenProduction(wait)?.primaryMachineId;
    const primary = primaryId ? await this.getExecutionUnit(transaction, primaryId) : undefined;
    const granted = proof?.kind === "machine" ? await this.getExecutionUnit(transaction, proof.resourceId) : undefined;
    const login = ordinaryLoginState(wait, ticket, proof);
    if (browserCallback && login !== "verified") return resourceTurnOutcome(null);
    const result = resourceTurnOutcome(wait, proof, primary, granted, login, browserCallback);
    const actionId = `action:${wait.id}`;
    if (!result.binding) {
      if (result.reason === "browser-authorization") {
        await transaction.query(waitingForBrowser).run(at, actionId);
      } else if (!browserCallback) {
        await this.recordActionReceiptIn(transaction, actionId, "no_change", {}, result.reason, at);
      }
      return result;
    }
    const changed = await transaction.query(resumeResourceWait)
      .run(readyAfterWait({ status: wait.run_status }), at, wait.unit_run_id, wait.run_id, wait.attempt, id);
    if (!changed.changes) return resourceTurnOutcome(null);
    await transaction.query("UPDATE operator_foreman_signals SET status='resolved',updated_at=? WHERE id=?").run(at, wait.id);
    await this.recordActionReceiptIn(transaction, actionId, "applied", { bindings: [result.binding], attempt: wait.attempt }, result.reason, at);
    if (wait.run_status !== "paused") {
      await transaction.query("UPDATE business_runs SET status='queued',updated_at=? WHERE id=?").run(at, wait.run_id);
      await this.appendEventWith(transaction, "run.unit.resumed", { runId: wait.run_id, unitRunId: wait.unit_run_id, businessSystemId: wait.business_system_id, reason: "resource-granted" });
    }
    return result;
  }

  async replyForemanMessage(id: string, body: string, metadata: Record<string, unknown> = {}, claimToken?: string, businessStatus: "applied" | "no_change" | "blocked_input" = "applied", nativeSessionId?: string, projectSourceReady = false, recoveryReason?: string, promptLocale?: PlatformLocale): Promise<{ message: TalkMessage; envelope: ForemanEnvelope } | undefined> {
    return this.atomic(async (transaction) => {
      if (this.dbDialect !== "sqlite") await transaction.query(lockResourceRuns).all(id);
      const current = await transaction.query("SELECT * FROM foreman_outbox WHERE id=?" + (this.dbDialect === "sqlite" ? "" : " FOR UPDATE")).get(id) as any;
      if (!current || !["queued", "claimed"].includes(String(current.status)) || (claimToken && current.claim_token !== claimToken)) return undefined;
      if(!await this.validHarnessHost("foreman",id,transaction))return;
      const original = await transaction.query<{ metadata: string }>("SELECT metadata FROM business_talk_messages WHERE id=?").get(current.message_id);
      const scope = parseJson(original?.metadata);
      const appended = scope.append_pending === true;
      if (scope.signal_kind === "permission_request" && typeof scope.business_system_id === "string") {
        await this.lockRuntimeSystem(transaction, scope.business_system_id);
      }
      const linkedSignals = await transaction.query<PermissionSignalRow>(permissionTurnSignals).all(id);
      const { pending, reason: permissionReason } = permissionTurnDisposition(linkedSignals, businessStatus);
      if (permissionReason) businessStatus = "no_change";
      const at = this.timestamp();
      const settlement = await this.settleResourceTurn(transaction, id, linkedSignals, appended, at);
      const message: TalkMessage = {
        id: this.uuid(), role: "foreman", body: settlement ? resourceTurnReply(settlement.reply, promptLocale) : body,
        metadata: { ...metadata, business_system_id: scope.business_system_id, project_id: scope.project_id, inbox_id: id, foreman_session_id: scope.foreman_session_id },
        createdAt: at,
      };
      await transaction.query("INSERT INTO business_talk_messages(id,role,body,metadata,created_at) VALUES (?,?,?,?,?)")
        .run(message.id, message.role, message.body, json(message.metadata), message.createdAt);
      const elapsedMs = elapsedMilliseconds(current.started_at ?? current.queued_at ?? current.created_at, at);
      const predicate = claimToken ? "id=? AND status='claimed' AND claim_token=?" : "id=? AND status IN ('queued','claimed')";
      const reason = settlement?.reason ?? permissionReason ?? recoveryReason ?? (businessStatus === "blocked_input" ? "project-source-unavailable" : null);
      if (!appended && scope.source === "production-stage-review") await this.returnSetupReview(transaction, id, businessStatus);
      const fault = linkedSignals.find(signal => signal.fault_status);
      const verifying = Boolean(fault && await transaction.query(faultVerificationStarted).get(fault.id));
      const displayed = settlement?.businessStatus ?? faultTurnOutcome(fault?.fault_status, verifying) ?? businessStatus;
      if (fault && !appended && !verifying && reason?.startsWith("RUN_REBUILD_")) {
        const unit = await transaction.query<{ unit_id: string }>("SELECT unit_id FROM unit_runs WHERE id=?").get(fault.unit_run_id);
        const definition = unit && await this.getExecutionUnit(transaction, unit.unit_id);
        const action = await transaction.query<FaultExternalAction>(faultExternalAction).get(fault.id);
        if (definition && action) {
          const evidence = await this.faultEvidence(transaction, definition, action.last_card_change);
          if (!await transaction.query("SELECT 1 FROM operator_fault_followups WHERE signal_id=? AND evidence_digest=?").get(fault.id, evidence)) {
            await transaction.query("INSERT INTO operator_fault_followups(signal_id,evidence_digest,created_at) VALUES (?,?,?)").run(fault.id, evidence, at);
          }
        }
      }
      const params = claimToken
        ? [appended ? "queued" : "done", appended ? null : at, at, elapsedMs, appended ? "not_started" : displayed, appended ? "appended" : reason, id, claimToken]
        : [appended ? "queued" : "done", appended ? null : at, at, elapsedMs, appended ? "not_started" : displayed, appended ? "appended" : reason, id];
      await transaction.query(`UPDATE foreman_outbox SET status=?,completed_at=?,last_event_at=?,elapsed_ms=?,business_status=?,business_reason=?,claim_token=NULL,claimed_at=NULL WHERE ${predicate}`)
        .run(...params);
      if (appended) await transaction.query("UPDATE business_talk_messages SET metadata=? WHERE id=?")
        .run(json({ ...scope, append_pending: false }), current.message_id);
      const outcome: ActionReceiptOutcome = businessStatus === "applied" ? "applied" : "no_change";
      for (const signal of linkedSignals) {
        if (!signal.requires_action || signal.source === businessResourceSource || settlement) continue;
        if (signal.receipt_reason === "operator-resource-rebuilt") continue;
        if (signal.kind === "question" && parseJson(signal.action_payload).question) {
          if (signal.receipt_outcome !== "returned") await this.recordActionReceiptIn(transaction, `action:${signal.id}`, "no_change", {},
            "operator-question-answer-required", at);
          continue;
        }
        if (signal.kind === "permission_request" && (signal.receipt_outcome === "returned" || signal.receipt_outcome === "applied"
          || signal.receipt_reason === "capability-resolution-required")) continue;
        if (pending.includes(signal)) {
          if (parseJson(signal.receipt_result).decision === "platform") continue;
          const feedback = await this.recordPermissionFeedback(transaction, signal, "revise", body, undefined, at);
          await this.appendEventWith(transaction, "operator.permission.responded", {
            ...feedback, runId: signal.run_id, unitRunId: signal.unit_run_id, businessSystemId: signal.business_system_id, projectId: signal.project_id ?? undefined,
          });
          continue;
        }
        await this.recordActionReceiptIn(transaction, `action:${signal.id}`, outcome, projectSourceReady ? { projectSourceReady: true } : {}, reason ?? undefined, at);
      }
      await this.releaseForemanExecution(transaction, id, claimToken ? nativeSessionId : undefined);
      const envelopeRow = await transaction.query("SELECT * FROM foreman_outbox WHERE id=?").get(id) as any;
      if (settlement) await this.appendEventWith(transaction, "foreman.reply.delta", {
        inboxId: id, text: message.body, businessSystemId: scope.business_system_id, projectId: scope.project_id,
      });
      await this.appendEventWith(transaction, "talk.message.created", message);
      const envelope = this.envelopeFromRow(envelopeRow);
      await this.appendEventWith(transaction, appended ? "foreman.message.requeued" : "foreman.message.completed", {
        ...envelope, inboxId: id, ...(appended ? { reason: "appended" } : {}), businessSystemId: scope.business_system_id, projectId: scope.project_id,
      });
      return { message, envelope };
    });
  }

  async touchForemanClaim(id: string, claimToken: string): Promise<boolean> {
    if(this.harnessHost&&!await this.ownsForemanClaim(id,claimToken))return false;
    const at = this.timestamp();
    const changed = await this.db.query("UPDATE foreman_outbox SET claimed_at=?,last_event_at=? WHERE id=? AND status='claimed' AND claim_token=?").run(at, at, id, claimToken);
    return Boolean(changed.changes) || await this.ownsForemanClaim(id, claimToken);
  }

  async cancelForemanMessage(id: string): Promise<ForemanEnvelope | undefined> {
    return this.atomic(db => this.cancelForemanMessageWith(db, id));
  }

  /** Pause a queued or claimed Foreman turn while retaining its resumable Harness cursor. */
  async pauseForemanMessage(id: string): Promise<ForemanEnvelope | undefined> {
    return this.atomic(db => this.pauseForemanMessageIn(db, id, "paused"));
  }

  private async pauseForemanMessageIn(db: AsyncStateDatabase, id: string, reason: string) {
      const row = await db.query<{ status: string; started_at: string | null; queued_at: string; created_at: string }>(
        "SELECT status,started_at,queued_at,created_at FROM foreman_outbox WHERE id=?",
      ).get(id);
      if (!row || !["queued", "claimed", "processing"].includes(row.status)) return row ? this.envelopeFromRow(await db.query("SELECT * FROM foreman_outbox WHERE id=?").get(id)) : undefined;
      const at = this.timestamp();
      const execution = row.status === "queued" ? undefined : await this.getForemanExecution(id, db);
      const elapsedMs = Math.max(0, Date.parse(at) - Date.parse(row.started_at ?? row.queued_at ?? row.created_at));
      const changed = await db.query("UPDATE foreman_outbox SET status='paused',claim_token=NULL,claimed_at=NULL,last_event_at=?,business_status=?,business_reason=?,elapsed_ms=? WHERE id=? AND status=?")
        .run(at, row.status === "queued" ? "not_started" : "in_progress", reason, elapsedMs, id, row.status);
      if (!changed.changes) return this.envelopeFromRow(await db.query("SELECT * FROM foreman_outbox WHERE id=?").get(id));
      await db.query(clearNativeReview).run(id, id);
      if (execution) await this.releaseForemanExecution(db, id, execution.resumeId);
      const value = this.envelopeFromRow(await db.query("SELECT * FROM foreman_outbox WHERE id=?").get(id));
      const { text: _text, ...state } = value;
      await this.appendEventWith(db, "foreman.message.paused", { ...state, inboxId: id, cancellable: false });
      return value;
  }

  /** Requeue a paused Foreman turn so the coordinator restores its saved session. */
  async resumeForemanMessage(id: string): Promise<ForemanEnvelope | undefined> {
    return this.atomic(async (db) => {
      const at = this.timestamp();
      const changed = await db.query("UPDATE foreman_outbox SET status='queued',claim_token=NULL,claimed_at=NULL,last_event_at=?,business_status='not_started',business_reason='resumed' WHERE id=? AND status='paused' AND COALESCE(business_reason,'')<>'restore-review' AND NOT EXISTS (SELECT 1 FROM foreman_plans WHERE id=? AND status='executing' AND execution_id<>?)").run(at, id, id, id);
      if (changed.changes) await db.query(clearNativeReview).run(id, id);
      const row = await db.query("SELECT * FROM foreman_outbox WHERE id=?").get(id);
      if (!row) return undefined;
      const value = this.envelopeFromRow(row);
      if (changed.changes) {
        const { text: _text, ...state } = value;
        await this.appendEventWith(db, "foreman.message.resumed", { ...state, inboxId: id, cancellable: true });
      }
      return value;
    });
  }

  async cancelForemanMessageWith(db: AsyncStateDatabase, id: string, queuedOnly = false): Promise<ForemanEnvelope | undefined> {
    const at = this.timestamp();
    if (!queuedOnly) await this.lockQuestionRun(db, id);
    const changed = await db.query("UPDATE foreman_outbox SET status='cancelled',claim_token=NULL,claimed_at=NULL,completed_at=?,last_event_at=?,business_status='failed',business_reason='cancelled' WHERE id=? AND status IN ('queued','paused',?)")
      .run(at, at, id, queuedOnly ? "queued" : "claimed");
    const row = await db.query("SELECT * FROM foreman_outbox WHERE id=?").get(id);
    if (!row) return undefined;
    if (changed.changes) {
      const elapsedMs = Math.max(0, Date.parse(at) - Date.parse(row.started_at ?? row.queued_at ?? row.created_at));
      await db.query("UPDATE foreman_outbox SET elapsed_ms=? WHERE id=?").run(elapsedMs, id);
      row.elapsed_ms = elapsedMs;
      await db.query(cancelInboxCards).run(at, id, id);
      await db.query(cancelForemanFaults).run(at, id);
      await db.query(cancelForemanActions).run(at, id);
      await db.query(cancelForemanSignals).run(at, id);
      await this.releaseForemanExecution(db, id);
      await db.query("UPDATE async_foreman_sessions SET source_inbox_id=NULL,profile_key=NULL,official_session_id=NULL WHERE source_inbox_id=? AND inbox_id IS NULL").run(id);
      await db.query("UPDATE async_foreman_execution SET official_session_id=NULL WHERE inbox_id=?").run(id);
      const { text: _text, ...state } = this.envelopeFromRow(row);
      await this.appendEventWith(db, "foreman.message.cancelled", { ...state, inboxId: id, cancellable: false });
    }
    return this.envelopeFromRow(row);
  }

  private async releaseForemanExecution(db: AsyncStateDatabase, id: string, sessionId?: string): Promise<void> {
    const execution = await this.getForemanExecution(id, db);
    if (!execution) return;
    const reusable = sessionId && execution.resumeId === sessionId;
    const released = await db.query("UPDATE async_foreman_sessions SET inbox_id=NULL,source_inbox_id=?,profile_key=?,official_session_id=? WHERE scope_key=? AND inbox_id=? AND source_inbox_id=?")
      .run(reusable ? id : null, reusable ? execution.profileKey : null, reusable ? sessionId : null, execution.scopeKey, id, id);
    if (!released.changes) {
      await db.query("UPDATE async_foreman_sessions SET inbox_id=NULL WHERE scope_key=? AND inbox_id=?").run(execution.scopeKey, id);
    }
  }

  async retryCancelledForemanTurn(id: string) {
    const original = await this.getForemanMessage(id);
    const message = original && await this.getTalkMessage(original.messageId);
    if (!original || !message || original.status !== "cancelled") {
      return { code: "FOREMAN_TURN_NOT_CANCELLED", error: "该厂长轮次未取消" };
    }
    const signal = cancelledRetrySignal(message);
    const run = foremanResultRun(message.metadata);
    return this.atomic(async (db) => {
      if (message.role === "system" && isForemanPatrolKind(message.metadata.kind)) {
        await this.lockPatrolRecord(db);
        if (!foremanPatrolEnabled((await this.getPlatformRecord("platform_settings", db, true))?.value)) return patrolTurnPaused;
      }
      if (signal || run) await this.lockBusinessRun(db, signal?.runId ?? run!.id);
      const locked = await db.query("SELECT id FROM foreman_outbox WHERE id=? AND status='cancelled'"
        + (this.dbDialect === "sqlite" ? "" : " FOR UPDATE")).get(id);
      if (!locked) return { code: "FOREMAN_TURN_NOT_CANCELLED", error: "该厂长轮次未取消" };
      const retryId = (await this.getPlatformRecord(cancelledRetryKey(id), db))?.value.inboxId;
      if (typeof retryId === "string") {
        const row = await db.query("SELECT * FROM foreman_outbox WHERE id=?").get(retryId);
        const envelope = row && this.envelopeFromRow(row);
        const retry = envelope && cancelledSource(await db.query<CancelledSourceRow>(cancelledForemanMessage).get(envelope.messageId));
        return envelope && retry ? { envelope, message: retry, duplicate: true, events: [] }
          : { code: "FOREMAN_RETRY_SOURCE_REPLACED", error: "该厂长轮次已重新提交" };
      }
      const context = signal && await db.query<CancelledRetrySource>(cancelledRetryContext)
        .get(signal.signalId, signal.runId, signal.unitRunId, signal.systemId);
      const failure = cancelledRetryFailure(id, message, context, run && await db.query<RetryResultContext>(retryResultContext).get(run.id));
      if (failure) return failure;
      const conversation = conversationId(message.metadata);
      if (conversation && !await db.query("SELECT id FROM foreman_conversations WHERE id=? AND status='active'"
        + (this.dbDialect === "sqlite" ? "" : " FOR UPDATE")).get(conversation)) throw new Error("FOREMAN_SESSION_NOT_AVAILABLE");
      const queued = await this.insertForemanTalk(db, retryCancelledInput(message, id));
      await this.inheritTalkAttachments(db, id, queued.envelope.id);
      const next = queued.envelope.id;
      if (run) await db.query("UPDATE async_foreman_run_results SET result_inbox_id=? WHERE run_id=? AND result_inbox_id=?").run(next, run.id, id);
      if (signal) {
        const at = this.timestamp();
        await db.query(retryCancelledSignal).run(next, at, signal.signalId, id);
        await db.query(retryCancelledAction).run(next, at, signal.signalId, id);
        await db.query(retryCancelledFault).run(at, signal.signalId);
        await db.query(retryCancelledWait).run(next, signal.unitRunId, id);
        if (context && context.fault_attempt == null && Number(context.requires_action)) {
          await db.query(clearCancelledDisposition).run(`action:${signal.signalId}`);
        }
      }
      await db.query(`INSERT INTO foreman_mailbox_receipts(message_id,request_id,digest,reply)
        SELECT ?,request_id,digest,reply FROM foreman_mailbox_receipts WHERE message_id=?`).run(next, id);
      if (signal && context?.unit_error === "SANDBOX_GRANT_UNSUPPORTED") {
        // The cancelled capability card must be issued again. Keep unrelated successful mutations replayable.
        const receipts = await db.query<{ request_id: string; reply: string }>(
          "SELECT request_id,reply FROM foreman_mailbox_receipts WHERE message_id=?").all(next);
        for (const receipt of receipts) {
          const result = parseJson(receipt.reply).result as Record<string, unknown> | undefined;
          if (result?.status === "needs_human" && result.actionRequestId === `action:${signal.signalId}`) {
            await db.query("DELETE FROM foreman_mailbox_receipts WHERE message_id=? AND request_id=?").run(next, receipt.request_id);
          }
        }
      }
      await this.setPlatformRecord(cancelledRetryKey(id), { inboxId: next }, db);
      return { ...queued, duplicate: false };
    });
  }

  async retryWaitingForemanAction(runId: string, unitRunId: string, actionId: string): Promise<ForemanEnvelope | undefined> {
    return this.atomic(async (db) => {
      if (!(await this.lockBusinessRun(db, runId))) return undefined;
      const target = await db.query<WaitingActionInbox>(waitingActionInbox).get(actionId, runId, unitRunId);
      if (!target) return undefined;
      if (target.action_status !== "open") {
        const at = this.timestamp();
        const changed = await db.query(requeueForemanSql).run(at, at, "retry requested by foreman", target.id, target.status);
        if (!changed.changes) return undefined;
        await db.query("UPDATE unit_runs SET waiting_foreman_id=? WHERE id=? AND run_id=?").run(target.id, unitRunId, runId);
        await db.query("UPDATE action_requests SET status='open',updated_at=? WHERE id=?").run(at, actionId);
        await this.appendEventWith(db, "foreman.message.requeued", {
          inboxId: target.id, runId, unitRunId, actionId, reason: "FOREMAN_ACTION_RETRY", previousReason: target.business_reason,
        });
      }
      return this.envelopeFromRow(await db.query("SELECT * FROM foreman_outbox WHERE id=?").get(target.id));
    });
  }

  async retryForemanMessage(id: string, by = "human", prompt?: string): Promise<ForemanEnvelope | undefined> {
    return this.atomic(async (transaction) => {
      const at = this.timestamp();
      const changed = await transaction.query(requeueForemanSql)
        .run(at, at, `retry requested by ${by}`, id, "failed");
      if (!changed.changes) return undefined;
      if (prompt !== undefined) await transaction.query("UPDATE foreman_outbox SET text=? WHERE id=?").run(prompt, id);
      const envelope = this.envelopeFromRow(await transaction.query("SELECT * FROM foreman_outbox WHERE id=?").get(id));
      await this.appendEventWith(transaction, "foreman.message.requeued", { ...envelope, inboxId: id, reason: "HUMAN_RETRY", by });
      return envelope;
    });
  }

  async authorizeBusinessRun(id: string): Promise<BusinessRun | undefined> {
    return this.atomic(async (transaction) => {
      if (!await this.lockBusinessRunSystem(transaction, id)) return undefined;
      const run = await this.lockBusinessRun(transaction, id);
      if (!run || (run.status !== "queued" && run.status !== "running")) return run;
      await this.businessRunPlan(transaction, id);
      await transaction.query("UPDATE async_business_run_plans SET dispatch_allowed=1 WHERE run_id=?").run(id);
      return run;
    });
  }

  async cancelBusinessRun(id: string): Promise<BusinessRun | undefined> {
    await this.atomic(async (transaction) => {
      if (await this.lockBusinessRunSystem(transaction, id)) await this.cancelBusinessRunIn(transaction, id);
    });
    return this.getBusinessRun(id);
  }

  async cancelBusinessRunIn(transaction: AsyncStateDatabase, id: string, trackRecycleClaims = false): Promise<boolean> {
    const at = this.timestamp();
    const run = await this.lockBusinessRun(transaction, id);
    if (!run || run.status === "completed" || run.status === "cancelled") return false;
    if (trackRecycleClaims) {
      await transaction.query(`INSERT INTO business_recycle_claims(run_id,session_id)
        SELECT DISTINCT run_id,session_id FROM unit_runs WHERE run_id=? AND status='running' AND session_id IS NOT NULL`).run(id);
    }
    const activeProjects = await transaction.query<{ project_id: string | null }>(runningUnitActivityProjects).all(id);
    const updated = await transaction.query("UPDATE unit_runs SET status='cancelled',session_id=NULL,error='run-cancelled',updated_at=? WHERE run_id=? AND status IN ('queued','running','paused','waiting_resources')").run(at, id);
    if (run.status === "failed" && !updated.changes && !await transaction.query(operatorFaultSignals).get(id)
      && !await transaction.query(`${recoverableOperatorFaults} AND unit.run_id=?`).get(...recoverableOperatorFaultParams, id)) return false;
    await transaction.query("UPDATE business_runs SET status='cancelled',updated_at=? WHERE id=?").run(at, id);
    for (const [sql, ...params] of retireOperatorWaits(true, true, at, id)) await transaction.query(sql).run(...params);
    await this.releaseLegacyRunOwners(transaction, id, at, "run-cancelled");
    await transaction.query("UPDATE async_business_run_plans SET dispatch_allowed=0 WHERE run_id=?").run(id);
    await transaction.query(cancelOperatorCredentialCards).run(at, id);
    await transaction.query(`UPDATE foreman_outbox SET status='cancelled',business_status='no_change',business_reason='run-cancelled',completed_at=?
      WHERE status IN ('queued','claimed') AND id IN (${operatorFaultEnvelopes})`).run(at, id);
    await transaction.query(`UPDATE operator_foreman_signals SET status='cancelled',updated_at=? WHERE id IN (${operatorFaultSignals})`).run(at, id);
    await transaction.query(`UPDATE action_requests SET status='cancelled',updated_at=? WHERE source='operator_signal' AND source_id IN (${operatorFaultSignals})`).run(at, id);
    await transaction.query("UPDATE operator_faults SET status='cancelled',updated_at=? WHERE status IN ('open','waiting_human') AND unit_run_id IN (SELECT id FROM unit_runs WHERE run_id=?)").run(at, id);
    await this.updateLinkedImprovements(transaction, run, "failed", at);
    for (const { project_id } of activeProjects) await this.appendUnitActivityChanged(transaction, run.businessSystemId, project_id);
    const event = await this.appendEventWith(transaction, "business.run.cancelled", { runId: id, businessSystemId: run.businessSystemId });
    await this.recordForemanRunResult(transaction, id, "cancelled", event.seq);
    return true;
  }

  // Only SQLite databases previously opened by the full control plane have
  // synchronous Machine attempts and process ownership records.
  private async releaseLegacyRunOwners(db: AsyncStateDatabase, id: string, at: string, reason: string) {
    if (this.dbDialect !== "sqlite") return;
    if ((await asyncTableColumns(db, "machine_attempts")).size) {
      await db.query("UPDATE machine_attempts SET status='failed',error=?,finished_at=? WHERE unit_run_id IN (SELECT id FROM unit_runs WHERE run_id=? AND (?<>'run-paused' OR status='paused')) AND status='running'").run(reason, at, id, reason);
    }
    if ((await asyncTableColumns(db, "unit_run_owners")).size) {
      await db.query("DELETE FROM unit_run_owners WHERE unit_run_id IN (SELECT id FROM unit_runs WHERE run_id=? AND (?<>'run-paused' OR status='paused'))").run(id, reason);
    }
  }

  appendRecycleEvent(transaction: AsyncStateDatabase, type: "business-system.deleted" | "business-system.restored" | "business-system.purged", data: Record<string, unknown>) {
    return this.appendEventWith(transaction, type, data);
  }

  /** Pause an active run while retaining the persisted Harness session/checkpoint. */
  async pauseBusinessRun(id: string): Promise<BusinessRun | undefined> {
    const at = this.timestamp();
    await this.atomic(async (transaction) => {
      if (!await this.lockBusinessRunSystem(transaction, id)) return;
      const run = await this.lockBusinessRun(transaction, id);
      if (!run || (run.status !== "queued" && run.status !== "running")) return;
      const activeProjects = await transaction.query<{ project_id: string | null }>(runningUnitActivityProjects).all(id);
      await transaction.query("UPDATE business_runs SET status='paused',updated_at=? WHERE id=? AND status IN ('queued','running')").run(at, id);
      await transaction.query(pauseActiveUnits).run(at, id);
      await this.releaseLegacyRunOwners(transaction, id, at, "run-paused");
      await transaction.query("UPDATE async_business_run_plans SET dispatch_allowed=0 WHERE run_id=?").run(id);
      for (const { project_id } of activeProjects) await this.appendUnitActivityChanged(transaction, run.businessSystemId, project_id);
      await this.appendEventWith(transaction, "business.run.paused", { runId: id, businessSystemId: run.businessSystemId });
    });
    return this.getBusinessRun(id);
  }

  /** Continue a paused run with its persisted Harness session/checkpoint. */
  async resumeBusinessRun(id: string): Promise<BusinessRun | undefined> {
    const at = this.timestamp();
    await this.atomic(async (transaction) => {
      if (!await this.lockBusinessRunSystem(transaction, id)) return;
      const run = await this.lockBusinessRun(transaction, id);
      if (!run || run.status !== "paused") return;
      await transaction.query(resumePausedUnits).run(at, id);
      await transaction.query(resumePausedRun).run(at, id);
      await this.businessRunPlan(transaction, id);
      await transaction.query("UPDATE async_business_run_plans SET dispatch_allowed=1 WHERE run_id=?").run(id);
      await this.appendEventWith(transaction, "business.run.resumed", { runId: id, businessSystemId: run.businessSystemId });
    });
    return this.getBusinessRun(id);
  }

  async retryBusinessRun(id: string): Promise<BusinessRun | undefined> {
    await this.atomic(async (transaction) => {
      if (!await this.lockBusinessRunSystem(transaction, id)) return;
      const run = await this.lockBusinessRun(transaction, id);
      if (run) await this.retryBusinessRunIn(transaction, run);
    });
    return this.getBusinessRun(id);
  }

  async retryUnitFault(systemId: string, source: OperatorFaultVerification): Promise<BusinessRun | undefined> {
    return this.atomic(async (db) => {
      const run = await this.lockBusinessRun(db, source.runId);
      const row = await db.query("SELECT * FROM business_systems WHERE id=?").get(systemId);
      const system = row ? this.businessSystemFromRow(row) : undefined;
      if (!run || !system || businessSystemDisabled(system) || run.trigger === packageAcceptanceTrigger) return;
      const fault = await db.query<{ unit_id: string; details: string; signal_id: string }>(operatorFaultVerificationSource)
        .get(systemId, source.runId, source.unitRunId, source.attempt, source.inboxId);
      if (!fault) return;
      checkFaultRetryBinding(system, await db.query<FrozenRow>(selectFrozen).get(source.unitRunId));
      const attempts = (await asyncTableColumns(db, "machine_attempts")).size > 0;
      if (await db.query(retryRisk(this.dbDialect, attempts)).get(source.unitRunId)) throw new RunRebuildError("UNSAFE");
      const at = this.timestamp();
      await db.query(retryFaultedUnit).run(at, run.id, source.unitRunId);
      await db.query("UPDATE operator_faults SET details=? WHERE signal_id=?").run(
        json({ ...parseJson(fault.details), foremanRetryTo: source.attempt + 1 }), fault.signal_id);
      for (const [sql, ...params] of retireOperatorWaits(false, true, at, run.id)) await db.query(sql).run(...params);
      const unit = await this.getExecutionUnit(db, fault.unit_id);
      if (unit?.kind === "operator") await this.resetOperatorExecution(db, source.unitRunId, unit);
      await db.query("UPDATE business_runs SET status='queued',updated_at=? WHERE id=? AND status='failed'").run(at, run.id);
      await this.businessRunPlan(db, run.id);
      await db.query("UPDATE async_business_run_plans SET dispatch_allowed=1 WHERE run_id=?").run(run.id);
      await this.appendEventWith(db, "business.run.retried", { runId: run.id, businessSystemId: run.businessSystemId, unitRunId: source.unitRunId, previousAttempt: source.attempt });
      return run.status === "failed" ? { ...run, status: "queued", updatedAt: at } : run;
    });
  }

  private async retryBusinessRunIn(transaction: AsyncStateDatabase, run: BusinessRun): Promise<boolean> {
    if (await transaction.query(pendingReview).get(run.id)) return false;
    if (run.status !== "failed" && run.status !== "cancelled" && run.status !== "running") return false;
    if (await transaction.query(rebuildLink).get(run.id)) return false;
    const at = this.timestamp();
    const activeProjects = await transaction.query<{ project_id: string | null }>(runningUnitActivityProjects).all(run.id);
    const predicate = run.status === "running" ? `status='waiting_resources' AND error IN (${operatorHarnessWaitClause.sql})`
      : `status<>'completed' AND NOT (status='waiting_resources' AND EXISTS (
        SELECT 1 FROM operator_foreman_signals AS wait_signal
        WHERE wait_signal.unit_run_id=unit_runs.id AND wait_signal.foreman_inbox_id=unit_runs.waiting_foreman_id
          AND wait_signal.kind='permission_request' AND wait_signal.source='platform' AND wait_signal.required_resource='sandbox-network'
      ))`;
    const params = [run.id, ...(run.status === "running" ? operatorHarnessWaitClause.params : [])];
    const units = await transaction.query<{ id: string; unit_id: string }>(`SELECT id,unit_id FROM unit_runs WHERE run_id=? AND ${predicate}`).all(...params);
    if (!units.length) return false;
    await transaction.query("DELETE FROM business_recycle_stops WHERE run_id=?").run(run.id);
    await transaction.query(`UPDATE unit_runs SET status='queued',session_id=NULL,outputs='[]',error=NULL,waiting_foreman_id=NULL,accepted_output_contract=NULL,production_receipt=NULL,updated_at=?,
      attempt=attempt+1
      WHERE run_id=? AND ${predicate}`).run(at, ...params);
    for (const row of units) {
      const unit = await this.getExecutionUnit(transaction, row.unit_id);
      if (unit?.kind === "operator") await this.resetOperatorExecution(transaction, row.id, unit);
    }
    for (const [sql, ...params] of retireOperatorWaits(false, true, at, run.id)) await transaction.query(sql).run(...params);
    await this.retireOperatorFaultEnvelopes(transaction, run.id, at);
    if (run.status !== "running") await transaction.query("UPDATE business_runs SET status='queued',updated_at=? WHERE id=?").run(at, run.id);
    await this.updateLinkedImprovements(transaction, run, "planned", at);
    await this.businessRunPlan(transaction, run.id);
    await transaction.query("UPDATE async_business_run_plans SET dispatch_allowed=1 WHERE run_id=?").run(run.id);
    for (const { project_id } of activeProjects) await this.appendUnitActivityChanged(transaction, run.businessSystemId, project_id);
    await this.appendEventWith(transaction, "business.run.retried", { runId: run.id, businessSystemId: run.businessSystemId });
    return true;
  }

  private async retireOperatorFaultEnvelopes(db: AsyncStateDatabase, runId: string, at: string): Promise<void> {
    await db.query(`UPDATE foreman_outbox SET status='cancelled',business_status='no_change',business_reason='operator-attempt-retried',completed_at=?
      WHERE status='queued' AND id IN (${operatorFaultEnvelopes} AND fault.attempt<unit.attempt)`).run(at, runId);
  }

  async completeUnitRun(id: string, status: string, outputs: string[] = [], error?: string | OperatorBindingFailure, expectedSessionId?: string, artifacts: readonly AsyncUnitRunArtifact[] = [], expectedAttempt?: number): Promise<UnitRun | undefined> {
    const at = this.timestamp();
    if (!["completed", "failed", "blocked", "waiting_resources", "cancelled"].includes(status)) return undefined;
    let errorCode = typeof error === "object" ? error.reason : error;
    return this.atomic(async (transaction) => {
      const binding = await transaction.query<{ run_id: string }>("SELECT run_id FROM unit_runs WHERE id=?").get(id);
      if (!binding) return undefined;
      const run = await this.lockBusinessRun(transaction, binding.run_id);
      if (!run || run.status === "cancelled" || run.status === "completed") return undefined;
      const claim = expectedSessionId === undefined ? "status='queued' AND session_id IS NULL" : "status='running' AND session_id=? AND (error IS NULL OR error<>'project-secret-updated')";
      const params = [id, ...(expectedSessionId === undefined ? [] : [expectedSessionId])];
      const row = await transaction.query(`SELECT * FROM unit_runs WHERE id=? AND ${claim}`
        + (this.dbDialect === "sqlite" ? "" : " FOR UPDATE")).get(...params) as any;
      if (!row || (expectedAttempt !== undefined && Number(row.attempt) !== expectedAttempt)) return undefined;
      if(expectedSessionId!==undefined&&!await this.validHarnessHost("operator",id,transaction))return;
      const committedOutputs = new Set(outputs);
      if (status === "completed") {
        for (const { fileGrants, conversion, ...draft } of artifacts) {
          const artifact = await this.createArtifactInTransaction(transaction, draft, { run, fileGrants });
          let output = artifact.ref;
          if (fileGrants?.length) {
            await this.registerUnitArtifactFiles(transaction, artifact, fileGrants);
            output = `${artifact.recordType ?? "material"}://${artifact.id}`;
          }
          if (isMachineProducerProof(artifact.producer) && artifact.producer.runId === run.id
            && artifact.producer.unitRunId === id && artifact.producer.attempt === Number(row.attempt)
            && sameMachineProducerProof(draft.producer, artifact.producer)) {
            await transaction.query(productReceiptInsert(this.dbDialect))
              .run(...productReceiptValues(id, Number(row.attempt), artifact.id, artifact.producer, productPortId(draft)));
          }
          committedOutputs.add(output);
          if (conversion) await this.createBusinessConversionInTransaction(transaction, { ...conversion, businessSystemId: run.businessSystemId,
            status: "completed", outputs: [output], metadata: { ...conversion.metadata, artifact_id: artifact.id, run_id: run.id } }, run.id);
        }
      }
      let receipt: ProductionReceipt | undefined;
      if (status === "completed") {
        const execution = await this.getUnitExecution(id, transaction);
        const definition = execution?.unit ?? await this.getExecutionUnit(transaction, row.unit_id);
        if (definition) {
          const attempt = this.unitRunFromRow({ ...row, outputs: json([...committedOutputs]) });
          const products = await transaction.query<ProductRow>(selectProducts).all(id, attempt.attempt);
          const contract = frozenProduction(row);
          receipt = evaluateDelivery(attempt, definition, contract, products);
          if (receipt.error) { status = "failed"; errorCode = receipt.error; }
          else if (contract) {
            committedOutputs.clear();
            for (const product of receipt.accepted) committedOutputs.add(product.ref);
          }
        }
      }
      await transaction.query("UPDATE unit_runs SET status=?,outputs=?,error=?,updated_at=?,production_receipt=?,accepted_output_contract=? WHERE id=?")
        .run(status, json([...committedOutputs]), errorCode ?? null, at, receipt ? json(receipt) : null, receipt?.outputContract ?? null, id);
      if (row.status === "running") await this.appendUnitActivityByDefinition(transaction, row.unit_id);
      const unitStatus = status === "completed" ? "ready" : status === "cancelled" ? "pending" : "blocked";
      await transaction.query("UPDATE business_units SET status=?,updated_at=? WHERE id=? AND status<>'archived'").run(unitStatus, at, row.unit_id);
      const unitRows = await transaction.query<{ status: string }>("SELECT status FROM unit_runs WHERE run_id=?").all(row.run_id);
      const inProgress = unitRows.some(({ status }) => status === "queued" || status === "running" || status === "waiting_resources");
      const runStatus = inProgress ? "running" : unitRows.some(({ status }) => status === "failed" || status === "blocked")
        ? "failed" : unitRows.some(({ status }) => status === "cancelled") ? "cancelled" : "completed";
      await transaction.query("UPDATE business_runs SET status=?,updated_at=? WHERE id=?").run(runStatus, at, row.run_id);
      const value = this.unitRunFromRow({ ...row, status, outputs: json([...committedOutputs]), error: errorCode, updated_at: at });
      const event = {
        runId: row.run_id, businessSystemId: run.businessSystemId, unitRunId: value.id, unitId: value.unitId,
        status: value.status, outputs: value.outputs, error: value.error,
        ...(typeof error === "object" && error.reason === "operator-harness-mismatch" ? { requiredRuntime: error.requiredRuntime, configuredRuntimes: error.configuredRuntimes } : {}),
      };
      if (run.status !== runStatus && runStatus !== "running") {
        await this.updateLinkedImprovements(transaction, run, runStatus === "completed" ? "completed" : "failed", at);
        // A retry can clear the failed attempt before the delivery worker reads this event.
        const unitOutputs = await this.runOutputGroups(transaction, run.businessSystemId, run.id);
        const outputs = [...new Set(unitOutputs.flatMap(group => group.refs))];
        const terminalEvent = await this.appendEventWith(transaction, `run.${runStatus}`, { ...event, outputs, unitOutputs, status: runStatus });
        await this.recordForemanRunResult(transaction, run.id, runStatus, terminalEvent.seq);
      } else await this.appendEventWith(transaction, `run.unit.${status}`, event);
      if (errorCode && (status === "waiting_resources" || status === "failed" || status === "blocked")) {
        const execution = await this.getUnitExecution(id, transaction);
        const unit = execution?.unit ?? await this.getExecutionUnit(transaction, value.unitId);
        const details = unit && unitFaultDetails(unit, value);
        if (unit && details) await this.queueOperatorFault(transaction, value, unit, typeof error === "object" ? { ...details, ...error } : details);
      }
      if (receipt?.outputContract) await transaction.query(markOperatorFaultVerification).run(run.id, row.unit_id, receipt.outputContract);
      if (runStatus === "completed") await this.verifyOperatorFaults(transaction, run.id, at);
      return value;
    });
  }

  private async faultEvidence(db: AsyncStateDatabase, unit: BusinessUnit, lastCardChange: string | null, legacy = false) {
    const grant = unit.profileId ? (await this.getPlatformRecord(operatorCredentialKey(unit.profileId), db))?.value : undefined;
    const system = await db.query<{ metadata: string }>("SELECT metadata FROM business_systems WHERE id=?").get(unit.businessSystemId);
    const primary = system && readBusinessArchitecture({ id: unit.businessSystemId, metadata: parseJson(system.metadata) })
      ?.units.find(item => item.primaryOperatorId === unit.id)?.primaryMachineId;
    return followupEvidence(unit, await this.listHarnessProfiles(db), grant, lastCardChange, legacy ? undefined : primary ?? null);
  }

  private async queueOperatorFault(db: AsyncStateDatabase, run: UnitRun, unit: BusinessUnit, details: OperatorFaultDetails) {
    const fault = await db.query<{ details: string; signal_id: string }>(
      "SELECT details,signal_id FROM operator_faults WHERE unit_run_id=? AND attempt=?",
    ).get(run.id, run.attempt);
    const contract = frozenProduction(await db.query<FrozenRow>(selectFrozen).get(run.id));
    if (contract) details = { ...details, outputContract: contract.digest };
    if (!fault) details = { ...details, evidence: await this.faultEvidence(db, await this.getExecutionUnit(db, unit.id) ?? unit, null) };
    const input = operatorFaultSignal(unit, run, fault ? JSON.parse(fault.details) as OperatorFaultDetails : details);
    const queued = await this.recordOperatorSignalAndWakeIn(db, input, undefined, undefined, fault?.signal_id);
    const at = this.timestamp();
    if (!fault) await db.query(
      "INSERT INTO operator_faults(unit_run_id,attempt,reason,details,status,signal_id,created_at,updated_at) VALUES (?,?,?,?,'open',?,?,?)",
    ).run(run.id, run.attempt, details.reason, json(details), String(queued.signal.id), at, at);
    if (!fault && details.reason === "operator-codex-credential-required" && queued.envelope) {
      const profile = (await this.listHarnessProfiles(db)).find(p => p.id === unit.profileId);
      const current = await this.getExecutionUnit(db, unit.id);
      const wait = current && operatorCredentialWait(current, profile, profile?.base_url, queued.envelope.id, String(queued.signal.id), at);
      if (wait) {
        const card = await this.insertHumanActionCard(db, wait.card);
        for (const [sql, ...params] of wait.changes) await db.query(sql).run(...params);
        await this.appendEventWith(db, "human-action.created", { id: card.id, kind: card.kind, status: card.status });
      }
    }
  }

  async operatorFaultInbox(unitRunId: string, attempt: number): Promise<string | undefined> {
    const row = await this.db.query<{ foreman_inbox_id: string }>(`
      SELECT fault_signal.foreman_inbox_id FROM operator_faults AS fault
      JOIN unit_runs AS unit ON unit.id=fault.unit_run_id AND unit.attempt=fault.attempt
      JOIN business_runs AS run ON run.id=unit.run_id
      JOIN operator_foreman_signals AS fault_signal ON fault_signal.id=fault.signal_id
      WHERE fault.unit_run_id=? AND fault.attempt=? AND fault.status='open'
        AND unit.status IN ('waiting_resources','failed','blocked','queued') AND run.status<>'cancelled'
    `).get(unitRunId, attempt);
    return row?.foreman_inbox_id;
  }

  async recoverOperatorFaults(): Promise<void> {
    const candidates = await this.db.query<{ id: string; run_id: string }>(recoverableOperatorFaults).all(...recoverableOperatorFaultParams);
    for (const candidate of candidates) await this.atomic(async (db) => {
      if (!await this.lockBusinessRunSystem(db, candidate.run_id)) return;
      await this.lockBusinessRun(db, candidate.run_id);
      const row = await db.query(`${recoverableOperatorFaults} AND unit.id=?`).get(...recoverableOperatorFaultParams, candidate.id);
      if (!row) return;
      const run = this.unitRunFromRow(row);
      const binding = await this.getUnitExecution(run.id, db);
      const unit = binding?.unit ?? await this.getExecutionUnit(db, run.unitId);
      const details = unit && unitFaultDetails(unit, run);
      if (!unit || !details) return;
      if (!binding) delete details.outputContract;
      await this.queueOperatorFault(db, run, unit, binding?.bindingFailure && binding.bindingFailure.reason === run.error ? { ...details, ...binding.bindingFailure } : details);
    });
    const cutoff = new Date(this.clock.now().getTime() - 60_000).toISOString();
    const unattended = await this.db.query<UnattendedFault>(unattendedFaults).all(cutoff);
    for (const candidate of unattended) await this.atomic(async (db) => {
      if (!await this.lockBusinessRunSystem(db, candidate.run_id)) return;
      await this.lockBusinessRun(db, candidate.run_id);
      const fault = await db.query<UnattendedFault>(`${unattendedFaults} AND fault.signal_id=?`).get(cutoff, candidate.signal_id);
      if (!fault) return;
      const payload = parseJson(fault.action_payload);
      const wait = payload.externalWait as FaultExternalWait | undefined;
      if (wait?.cancelledAt) return;
      const unit = await this.getExecutionUnit(db, fault.unit_id);
      if (!unit) return;
      const details = JSON.parse(fault.details) as OperatorFaultDetails;
      const evidence = await this.faultEvidence(db, unit, fault.last_card_change);
      if (!details.evidence) {
        // Older installations have no dispatch baseline. Learn it without paging the Foreman.
        details.evidence = evidence;
        await db.query("UPDATE operator_faults SET details=? WHERE signal_id=?").run(json(details), fault.signal_id);
      }
      const at = this.timestamp();
      const pendingWait = wait && !wait.wokenAt && wait.inboxId === fault.inbox_id;
      const compared = pendingWait && !wait.evidenceVersion ? await this.faultEvidence(db, unit, fault.last_card_change, true) : evidence;
      const wakeReason = pendingWait ? faultExternalWake(wait, at, compared) : undefined;
      if (pendingWait ? !wakeReason : details.evidence === evidence) return;
      if (checkFollowupEffects(fault, wakeReason)) {
        const attempts = (await asyncTableColumns(db, "machine_attempts")).size > 0;
        if (await db.query(recordedUnitEffects(this.dbDialect, attempts)).get(fault.unit_run_id)) return;
      }
      const digest = wait && wakeReason ? wakeDigest(evidence, { ...wait, wakeReason }) : evidence;
      if (await db.query("SELECT 1 FROM operator_fault_followups WHERE signal_id=? AND evidence_digest=?").get(fault.signal_id, digest)) return;
      await db.query("INSERT INTO operator_fault_followups(signal_id,evidence_digest,created_at) VALUES (?,?,?)").run(fault.signal_id, digest, at);
      const row = await db.query("SELECT * FROM unit_runs WHERE id=?").get(fault.unit_run_id);
      const input = operatorFaultSignal(unit, this.unitRunFromRow(row), details);
      const queued = await this.recordOperatorSignalAndWakeIn(db, input, undefined, undefined, fault.signal_id, fault.inbox_id);
      if (input.execution && queued.envelope) await db.query("UPDATE unit_runs SET waiting_foreman_id=? WHERE id=? AND waiting_foreman_id=?")
        .run(queued.envelope.id, fault.unit_run_id, fault.inbox_id);
      if (wait && wakeReason) {
        await db.query("UPDATE action_requests SET payload=? WHERE id=?")
          .run(json({ ...payload, externalWait: { ...wait, wakeReason, wokenAt: at } }), `action:${fault.signal_id}`);
        if (!await db.query("SELECT 1 FROM operator_fault_followups WHERE signal_id=? AND evidence_digest=?").get(fault.signal_id, evidence)) {
          await db.query("INSERT INTO operator_fault_followups(signal_id,evidence_digest,created_at) VALUES (?,?,?)").run(fault.signal_id, evidence, at);
        }
        await this.appendEventWith(db, "operator.fault.external_woke", { runId: fault.run_id, unitRunId: fault.unit_run_id, wakeReason, attempt: fault.attempt });
      }
      await db.query("UPDATE operator_faults SET status='open',updated_at=? WHERE signal_id=?").run(at, fault.signal_id);
      await db.query("UPDATE action_requests SET status='open',updated_at=? WHERE id=?").run(at, `action:${fault.signal_id}`);
    });
  }

  async waitForExternalFault(systemId: string, source: OperatorFaultVerification, input: Record<string, unknown>) {
    return this.atomic(async db => {
      await this.lockBusinessRun(db, source.runId);
      const now = this.timestamp();
      const wait = parseFaultExternalWait(input, now);
      if (!wait) return;
      const fault = await db.query<{ signal_id: string; unit_id: string }>(operatorFaultVerificationSource)
        .get(systemId, source.runId, source.unitRunId, source.attempt, source.inboxId);
      const unit = fault && await this.getExecutionUnit(db, fault.unit_id);
      const action = fault && await db.query<FaultExternalAction>(faultExternalAction).get(fault.signal_id);
      if (!unit || !action) return;
      const payload = parseJson(action.payload);
      const prior = payload.externalWait as FaultExternalWait | undefined;
      if (isSameFaultExternalWait(prior, source.inboxId, wait)) return prior;
      const externalWait = { ...wait, waitId: this.uuid(), responsible: faultFollowUpOwner, inboxId: source.inboxId,
        evidence: await this.faultEvidence(db, unit, action.last_card_change), evidenceVersion: 2, registeredAt: now };
      await db.query("UPDATE action_requests SET payload=?,updated_at=? WHERE id=?").run(json({ ...payload, externalWait }), now, action.id);
      await this.appendEventWith(db, "operator.fault.external_wait", { runId: source.runId, unitRunId: source.unitRunId, attempt: source.attempt, ...wait, responsible: faultFollowUpOwner });
      return externalWait;
    });
  }

  async cancelFaultExternalWait(systemId: string, target: FaultExternalWaitCancellation) {
    return this.atomic(async db => {
      const { runId, unitRunId, attempt, waitId, projectId } = target;
      if (!await this.lockBusinessRun(db, runId)) return;
      const projectFilter = projectId === undefined ? "" : " AND definition.project_id=?";
      const action = await db.query<CancellableFaultExternalWait>(cancellableFaultExternalWait + projectFilter)
        .get(systemId, runId, unitRunId, attempt, ...(projectId === undefined ? [] : [projectId]));
      if (!action) return;
      const payload = parseJson(action.payload);
      const prior = payload.externalWait as FaultExternalWait | undefined;
      const now = this.timestamp();
      const wait = cancelFaultExternalWaitRecord(prior, action.inbox_id, waitId, now);
      if (!wait || wait === prior) return wait;
      const changed = await db.query("UPDATE action_requests SET payload=?,updated_at=? WHERE id=? AND payload=?")
        .run(json({ ...payload, externalWait: wait }), now, action.id, action.payload);
      if (!changed.changes) return;
      await this.appendEventWith(db, "operator.fault.external_wait_cancelled", { systemId, runId, unitRunId, attempt, waitId, cancelledAt: now });
      return wait;
    });
  }

  private async verifyOperatorFaults(db: AsyncStateDatabase, runId: string, at: string): Promise<void> {
    type Fault = { unit_run_id: string; attempt: number; signal_id: string };
    const faults = [
      ...(await db.query<Fault & { details: string; accepted_output_contract: string }>(verifiedOperatorFaults).all(runId)).filter(hasMatchingOperatorFaultContract),
      ...await db.query<Fault>(linkedVerifiedOperatorFaults).all(runId),
    ];
    // A replacement is not a successful repair until its own frozen output was accepted.
    let target = runId;
    while (true) {
      const link = await db.query<RebuildLink>(verifiedRebuild).get(target);
      if (!link) break;
      const changed = await db.query("UPDATE operator_run_rebuilds SET verified_at=? WHERE run_id=? AND verified_at IS NULL").run(at, target);
      if (!changed.changes) break;
      if (Number(link.source_attempt) > 1) faults.push(...verifiedRetryAncestors(Number(link.source_attempt),
        await db.query<RetryAncestor>(retryAncestors).all(link.source_signal_id)));
      await db.query("UPDATE operator_faults SET status='resolved',updated_at=? WHERE signal_id=? AND status IN ('open','waiting_human')")
        .run(at, link.source_signal_id);
      await db.query(verifiedFaultEnvelope).run(link.source_signal_id);
      await db.query("UPDATE operator_foreman_signals SET status='resolved',updated_at=? WHERE id=?").run(at, link.source_signal_id);
      await this.recordActionReceiptIn(db, `action:${link.source_signal_id}`, "returned", {
        runId, sourceRunId: link.source_run_id, unitRunId: link.source_unit_run_id, attempt: Number(link.source_attempt),
      }, "operator-fault-verified", at);
      target = link.source_run_id;
    }
    for (const fault of faults) {
      const closed = await db.query("UPDATE operator_faults SET status='resolved',updated_at=? WHERE unit_run_id=? AND attempt=? AND status IN ('open','waiting_human')")
        .run(at, fault.unit_run_id, fault.attempt);
      if (!closed.changes) continue;
      await db.query(verifiedFaultEnvelope).run(fault.signal_id);
      await db.query("UPDATE operator_foreman_signals SET status='resolved',updated_at=? WHERE id=?").run(at, fault.signal_id);
      await this.recordActionReceiptIn(db, `action:${fault.signal_id}`, "returned", { runId, unitRunId: fault.unit_run_id }, "operator-fault-verified", at);
    }
  }

  async failForemanMessage(id: string, reason: string, claimToken?: string, recoverable = false): Promise<ForemanEnvelope | undefined> {
    return this.atomic(async (transaction) => {
      const safeReason = redactHumanActionText(reason) ?? "official-harness-failed";
      const at = this.timestamp();
      const current = await transaction.query<{ message_id: string; status: string; started_at: string | null; queued_at: string | null; created_at: string }>(
        "SELECT message_id,status,started_at,queued_at,created_at FROM foreman_outbox WHERE id=?" + (this.dbDialect === "sqlite" ? "" : " FOR UPDATE"),
      ).get(id);
      if (!current || current.status !== "claimed" || !await this.validHarnessHost("foreman",id,transaction)) return undefined;
      const elapsedMs = elapsedMilliseconds(current.started_at ?? current.queued_at ?? current.created_at, at);
      const predicate = claimToken ? "id=? AND status='claimed' AND claim_token=?" : "id=? AND status='claimed'";
      const params = claimToken ? [at, at, elapsedMs, safeReason, id, claimToken] : [at, at, elapsedMs, safeReason, id];
      const changed = await transaction.query(`UPDATE foreman_outbox SET status='failed',completed_at=?,last_event_at=?,elapsed_ms=?,business_status='failed',business_reason=? WHERE ${predicate}`)
        .run(...params);
      if (!changed.changes) return undefined;
      await this.releaseForemanExecution(transaction, id);
      const failed = this.envelopeFromRow(await transaction.query("SELECT * FROM foreman_outbox WHERE id=?").get(id));
      const original = await transaction.query<{ metadata: string }>("SELECT metadata FROM business_talk_messages WHERE id=?").get(current.message_id);
      const metadata = parseJson(original?.metadata);
      if (metadata.source === "production-stage-review") await this.returnSetupReview(transaction, id, "failed");
      if (!(metadata.execution_fault === true || recoverable || /stream disconnected|servers are currently overloaded/i.test(safeReason))) await this.insertHumanActionCard(transaction, {
        kind: "foreman_failed", title: "Foreman 本轮处理失败", summary: "Foreman 未能完成本轮处理", detail: safeReason,
        businessSystemId: typeof metadata.business_system_id === "string" ? metadata.business_system_id : undefined,
        projectId: typeof metadata.project_id === "string" ? metadata.project_id : undefined,
        sourceRef: id, payload: { inbox_id: id, reason: safeReason, recoverable },
        answerSchema: { type: "object", required: ["action"], properties: { action: { enum: recoverable ? ["recover_session", "retry", "acknowledge"] : ["retry", "acknowledge"] } } },
        idempotencyKey: `foreman-failed:${id}:${claimToken ?? this.uuid()}`,
      });
      const failedSignals = await transaction.query<{ id: string }>("SELECT id FROM operator_foreman_signals WHERE foreman_inbox_id=? AND requires_action=1 AND status IN ('queued','acknowledged')").all(id);
      for (const signal of failedSignals) await this.recordActionReceiptIn(transaction, `action:${signal.id}`, "failed", {}, safeReason, at);
      await this.appendEventWith(transaction, "foreman.message.failed", {
        ...failed, inboxId: id, reason: safeReason, error: safeReason,
        businessSystemId: metadata.business_system_id, projectId: metadata.project_id,
      });
      return failed;
    });
  }

  async recordOperatorSignal(input: Record<string, unknown>): Promise<Record<string, unknown>> {
    const result = await this.recordOperatorSignalAndWake(input);
    return result.signal;
  }

  async recordOperatorSignalAndWake(input: Record<string, unknown>, expectedSessionId?: string, pauseReason?: string, outputs?: string[]): Promise<{ signal: Record<string, unknown>; envelope?: ForemanEnvelope; duplicate: boolean }> {
    return this.atomic(async (transaction) => this.recordOperatorSignalAndWakeIn(transaction, input, expectedSessionId, pauseReason, undefined, undefined, outputs));
  }

  private async recordOperatorSignalAndWakeIn(transaction: AsyncStateDatabase, input: Record<string, unknown>, expectedSessionId?: string, pauseReason?: string, faultSignalId?: string, previousInboxId?: string, outputs?: string[]): Promise<{ signal: Record<string, unknown>; envelope?: ForemanEnvelope; duplicate: boolean }> {
      const runId = String(input.runId ?? input.run_id ?? "");
      const unitRunId = String(input.unitRunId ?? input.unit_run_id ?? "");
      const kind = String(input.kind ?? "question");
      const execution = input.source === operatorFaultSource ? input.execution as ExecutionFault | undefined : undefined;
      const permissionRequest = input.permissionRequest ?? input.permission_request;
      const normalizedPermissionRequest = permissionRequest === undefined ? undefined : validateOperatorSandboxGrant(permissionRequest);
      if (normalizedPermissionRequest && kind !== "permission_request") throw new Error("PERMISSION_REQUEST_INVALID:kind");
      const defaultIdentity = json([runId, unitRunId, kind, input.summary, input.detail, input.requiredResource ?? input.required_resource, input.requestedAction ?? input.requested_action, input.refs, input.requiresAction !== false && input.requires_action !== false]);
      const permissionDetails = kind === "permission_request" ? json([normalizedPermissionRequest, input.detail, input.requestedAction ?? input.requested_action]) : "";
      const identity = String(input.dedupeKey ?? input.dedupe_key ?? defaultIdentity + permissionDetails);
      const dedupeKey = createHash("sha256").update(identity).digest("hex");
      let pause: ((inboxId: string) => Promise<void>) | undefined;
      if (expectedSessionId) {
        const run = await this.lockBusinessRun(transaction, runId);
        const claim = run && await transaction.query<{ unit_id: string; attempt: number }>("SELECT unit_id,attempt FROM unit_runs WHERE id=? AND run_id=? AND status='running' AND session_id=? AND (error IS NULL OR error<>'project-secret-updated')").get(unitRunId, runId, expectedSessionId);
        if (!claim) return { signal: {}, duplicate: true };
        if (execution) pauseReason = executionFaultReason;
        if (pauseReason) pause = async (inboxId) => {
          if (!await transaction.query("SELECT 1 FROM action_requests WHERE run_id=? AND unit_run_id=? AND foreman_inbox_id=? AND status IN ('open','waiting_human')").get(runId, unitRunId, inboxId)) {
            throw new Error("operator-signal-missing-action");
          }
          const at = this.timestamp();
          const updated = await transaction.query("UPDATE unit_runs SET status='waiting_resources',error=?,waiting_foreman_id=?,outputs=coalesce(?,outputs),updated_at=? WHERE id=? AND status='running' AND session_id=?")
            .run(pauseReason, inboxId, outputs ? json(outputs) : null, at, unitRunId, expectedSessionId);
          if (!updated.changes) throw new Error("operator-signal-claim-lost");
          if (execution) {
            const unit = (await this.getUnitExecution(unitRunId, transaction))?.unit ?? await this.getExecutionUnit(transaction, claim.unit_id);
            const proof = frozenProduction(await transaction.query<FrozenRow>(selectFrozen).get(unitRunId))?.digest ?? (unit && operatorFaultContract(unit));
            const signal = await transaction.query<{ id: string }>("SELECT id FROM operator_foreman_signals WHERE foreman_inbox_id=? AND unit_run_id=?")
              .get(inboxId, unitRunId);
            if (!signal) throw new Error("operator-signal-missing-inbox");
            const current = await this.getExecutionUnit(transaction, claim.unit_id) ?? unit;
            const write = recordExecutionFault(this.dbDialect, unitRunId, Number(claim.attempt), signal.id, at, execution, proof,
              current && await this.faultEvidence(transaction, current, null));
            await transaction.query(write.sql).run(...write.params);
          }
          await this.appendUnitActivityByDefinition(transaction, claim.unit_id);
          await transaction.query("UPDATE business_units SET status='blocked',updated_at=? WHERE id=? AND status<>'archived'").run(at, claim.unit_id);
          await this.appendEventWith(transaction, "run.unit.waiting_resources", { runId, unitRunId, businessSystemId: run.businessSystemId, error: pauseReason });
        };
      }
      const existing = await transaction.query("SELECT * FROM operator_foreman_signals WHERE dedupe_key IN (?,?) ORDER BY updated_at DESC,id DESC LIMIT 1").get(dedupeKey, identity) as any;
      let repairSignal = false;
      if (existing) {
        if (faultSignalId === existing.id) {
          const row = await transaction.query("SELECT envelope.* FROM foreman_outbox AS envelope JOIN business_talk_messages AS message ON message.id=envelope.message_id WHERE envelope.id=?")
            .get(existing.foreman_inbox_id);
          const signal = this.operatorSignalRow(existing);
          if (row && existing.foreman_inbox_id !== previousInboxId) {
            const envelope = this.envelopeFromRow(row);
            await this.ensureActionForSignal(transaction, signal, envelope.id, this.timestamp());
            return { signal, envelope, duplicate: true };
          }
          if (existing.foreman_inbox_id) await transaction.query("UPDATE foreman_outbox SET status='failed' WHERE id=? AND status='queued'").run(existing.foreman_inbox_id);
          repairSignal = true;
        } else if (existing.status === "resolved" && kind !== "permission_request" && !input.question) {
          const at = this.timestamp();
          await transaction.query("UPDATE operator_foreman_signals SET dedupe_key=?,updated_at=? WHERE id=?").run(this.uuid(), at, existing.id);
        } else {
          const signal = this.operatorSignalRow(existing);
          const envelope = existing.foreman_inbox_id ? await transaction.query("SELECT * FROM foreman_outbox WHERE id=?").get(existing.foreman_inbox_id).then((row) => row ? this.envelopeFromRow(row) : undefined) : undefined;
          if (pause && (!envelope || !signal.requiresAction || signal.runId !== runId || signal.unitRunId !== unitRunId)) throw new Error("operator-signal-missing-inbox");
          if (envelope && envelope.status !== "cancelled" && !["denied", "resolved", "cancelled"].includes(String(signal.status))) await pause?.(envelope.id);
          return { signal, envelope, duplicate: true };
        }
      }
      const value = {
        id: faultSignalId ?? (typeof input.id === "string" ? input.id : this.uuid()), runId, unitRunId,
        unitId: String(input.unitId ?? input.unit_id ?? ""), businessSystemId: String(input.businessSystemId ?? input.business_system_id ?? ""),
        projectId: typeof (input.projectId ?? input.project_id) === "string" ? String(input.projectId ?? input.project_id) : undefined,
        kind, severity: String(input.severity ?? "blocking"), summary: String(input.summary ?? ""),
        detail: typeof input.detail === "string" ? input.detail : undefined, requiredResource: typeof (input.requiredResource ?? input.required_resource) === "string" ? String(input.requiredResource ?? input.required_resource) : undefined,
        requestedAction: typeof (input.requestedAction ?? input.requested_action) === "string" ? String(input.requestedAction ?? input.requested_action) : undefined,
        permissionRequest: normalizedPermissionRequest, question: input.question as import("./operator-signal").OperatorQuestion | undefined,
        refs: Array.isArray(input.refs) ? input.refs.filter((item): item is string => typeof item === "string") : [], source: String(input.source ?? "harness"), requiresAction: input.requiresAction !== false && input.requires_action !== false,
        dedupeKey, status: "queued", createdAt: this.timestamp(), updatedAt: this.timestamp(),
      };
      if (!repairSignal) await transaction.query("INSERT INTO operator_foreman_signals(id,run_id,unit_run_id,unit_id,business_system_id,project_id,kind,severity,summary,detail,required_resource,requested_action,permission_request,refs,source,requires_action,dedupe_key,status,foreman_inbox_id,created_at,updated_at,attempt) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,(SELECT attempt FROM unit_runs WHERE id=? AND run_id=?))")
        .run(value.id, value.runId, value.unitRunId, value.unitId, value.businessSystemId, value.projectId ?? null, value.kind, value.severity, value.summary, value.detail ?? null, value.requiredResource ?? null, value.requestedAction ?? null, normalizedPermissionRequest ? json(normalizedPermissionRequest) : null, json(value.refs), value.source, value.requiresAction ? 1 : 0, value.dedupeKey, value.status, null, value.createdAt, value.updatedAt, value.unitRunId, value.runId);
      if (!value.requiresAction) {
        await this.appendEventWith(transaction, "operator.signal.created", value);
        return { signal: value, duplicate: false };
      }
      const message: TalkMessage = { id: this.uuid(), role: "operator", body: value.summary, metadata: { source: "operator", signal_id: value.id, signal_kind: value.kind, run_id: value.runId, unit_run_id: value.unitRunId, business_system_id: value.businessSystemId, project_id: value.projectId, refs: value.refs, detail: value.detail, required_resource: value.requiredResource, requested_action: value.requestedAction, permission_request: value.permissionRequest, requires_action: value.requiresAction,
        unit_id: value.unitId, ...(previousInboxId && { previous_inbox_id: previousInboxId }),
        ...(execution && { execution_fault: true }),
        ...(value.question && { question: value.question, options: value.question.options, allow_custom: value.question.allowCustomInput }) }, createdAt: value.createdAt };
      await transaction.query("INSERT INTO business_talk_messages(id,role,body,metadata,created_at) VALUES (?,?,?,?,?)").run(message.id, message.role, message.body, json(message.metadata), message.createdAt);
      const queueSeq = await this.nextSequence(transaction, "foreman_outbox");
      const login = input.browserAuthorization as OperatorLogin | undefined;
      if (login && (!pause || value.source !== businessResourceSource || value.kind !== "resource_request")) throw new Error("operator-signal-claim-lost");
      const direct = login && !login.machineId;
      const envelope: ForemanEnvelope = { id: this.uuid(), messageId: message.id, text: message.body, status: direct ? "done" : "queued",
        createdAt: message.createdAt, queuedAt: message.createdAt, businessStatus: direct ? "blocked_input" : "not_started",
        ...(direct && { businessReason: "browser-authorization", completedAt: message.createdAt, lastEventAt: message.createdAt, elapsedMs: 0 }) };
      await transaction.query("INSERT INTO foreman_outbox(id,message_id,text,status,created_at,queued_at,business_status,queue_seq,business_reason,completed_at,last_event_at,elapsed_ms) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
        .run(envelope.id, envelope.messageId, envelope.text, envelope.status, envelope.createdAt, envelope.queuedAt, envelope.businessStatus, queueSeq,
          envelope.businessReason ?? null, envelope.completedAt ?? null, envelope.lastEventAt ?? null, envelope.elapsedMs ?? null);
      message.metadata = { ...message.metadata, inbox_id: envelope.id };
      await transaction.query("UPDATE business_talk_messages SET metadata=? WHERE id=?").run(json(message.metadata), message.id);
      await transaction.query("UPDATE operator_foreman_signals SET foreman_inbox_id=?,updated_at=? WHERE id=?").run(envelope.id, value.updatedAt, value.id);
      await this.ensureActionForSignal(transaction, value, envelope.id, value.updatedAt);
      if (faultSignalId) await transaction.query("UPDATE action_requests SET foreman_inbox_id=? WHERE id=?").run(envelope.id, `action:${faultSignalId}`);
      await pause?.(envelope.id);
      if (login) {
        const ticket = operatorLoginTicket(value, login);
        await transaction.query(ticket.sql).run(...ticket.params);
        const card = await this.insertHumanActionCard(transaction, ticket.card);
        if (direct) await transaction.query("UPDATE action_requests SET status='waiting_human' WHERE source_id=?").run(value.id);
        await this.appendEventWith(transaction, "human-action.created", { id: card.id, kind: card.kind, status: card.status, projectId: card.projectId });
      }
      await this.appendEventWith(transaction, faultSignalId ? "operator.signal.recovered" : "operator.signal.created", { ...value, foremanInboxId: envelope.id });
      await this.appendEventWith(transaction, "talk.message.created", message);
      if (!direct) await this.appendEventWith(transaction, "foreman.message.queued", envelope);
      return { signal: { ...value, foremanInboxId: envelope.id }, envelope, duplicate: false };
  }

  private operatorSignalRow(row: any): Record<string, unknown> {
    return { id: row.id, runId: row.run_id, unitRunId: row.unit_run_id, unitId: row.unit_id, businessSystemId: row.business_system_id, projectId: row.project_id ?? undefined, kind: row.kind, severity: row.severity, summary: row.summary, detail: row.detail ?? undefined, requiredResource: row.required_resource ?? undefined, requestedAction: row.requested_action ?? undefined, permissionRequest: row.permission_request ? validateOperatorSandboxGrant(parseJson(row.permission_request)) : undefined, refs: JSON.parse(row.refs || "[]"), source: row.source, requiresAction: booleanValue(row.requires_action), dedupeKey: row.dedupe_key, foremanInboxId: row.foreman_inbox_id ?? undefined, status: row.status, createdAt: row.created_at, updatedAt: row.updated_at };
  }

  async listOperatorSignals(businessSystemId?: string): Promise<Array<Record<string, unknown>>> {
    const rows = businessSystemId === undefined
      ? await this.db.query("SELECT * FROM operator_foreman_signals ORDER BY created_at,id").all()
      : await this.db.query("SELECT * FROM operator_foreman_signals WHERE business_system_id=? ORDER BY created_at,id").all(businessSystemId);
    return rows.map((row: any) => this.operatorSignalRow(row));
  }

  private actionRequestFromRow(row: any): ActionRequest {
    return {
      id: row.id, correlationId: row.correlation_id ?? `corr:${row.id}`, source: row.source, sourceId: row.source_id,
      runId: row.run_id ?? undefined, unitRunId: row.unit_run_id ?? undefined,
      foremanInboxId: row.foreman_inbox_id ?? undefined, kind: row.kind, summary: row.summary,
      payload: parseJson(row.payload), status: row.status, createdAt: row.created_at, updatedAt: row.updated_at,
    };
  }

  private actionReceiptFromRow(row: any): ActionReceipt {
    return { id: row.id, actionId: row.action_id, correlationId: row.correlation_id ?? `corr:${row.action_id}`, outcome: row.outcome, result: parseJson(row.result), reason: row.reason ?? undefined, createdAt: row.created_at };
  }

  async getActionRequest(id: string): Promise<ActionRequest | undefined> {
    const row = await this.db.query("SELECT * FROM action_requests WHERE id=?").get(id);
    return row ? this.actionRequestFromRow(row) : undefined;
  }

  async getActionReceipt(actionId: string): Promise<ActionReceipt | undefined> {
    const row = await this.db.query("SELECT * FROM action_receipts WHERE action_id=?").get(actionId);
    return row ? this.actionReceiptFromRow(row) : undefined;
  }

  async listActionRequests(status?: ActionRequestStatus): Promise<ActionRequest[]> {
    const rows = status
      ? await this.db.query("SELECT * FROM action_requests WHERE status=? ORDER BY created_at,id").all(status)
      : await this.db.query("SELECT * FROM action_requests ORDER BY created_at,id").all();
    return rows.map((row: any) => this.actionRequestFromRow(row));
  }

  private async ensureActionForSignal(transaction: AsyncStateDatabase, signal: Record<string, unknown>, foremanInboxId: string, at: string): Promise<void> {
    const signalId = String(signal.id);
    const actionId = `action:${signalId}`;
    const existing = await transaction.query("SELECT id FROM action_requests WHERE id=?").get(actionId);
    if (!existing) {
      await transaction.query(`INSERT INTO action_requests
        (id,correlation_id,source,source_id,run_id,unit_run_id,foreman_inbox_id,kind,summary,payload,status,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(actionId, `corr:${signalId}`, "operator_signal", signalId, String(signal.runId), String(signal.unitRunId), foremanInboxId,
        String(signal.kind), String(signal.summary), json({ businessSystemId: signal.businessSystemId, projectId: signal.projectId, severity: signal.severity, detail: signal.detail, requiredResource: signal.requiredResource, requestedAction: signal.requestedAction, refs: signal.refs, permissionRequest: signal.permissionRequest, question: signal.question }), "open", at, at);
    } else {
      await transaction.query("UPDATE action_requests SET foreman_inbox_id=?,updated_at=? WHERE id=? AND foreman_inbox_id IS NULL").run(foremanInboxId, at, actionId);
    }
  }

  private async recordActionReceiptIn(transaction: AsyncStateDatabase, actionId: string, outcome: ActionReceiptOutcome, result: Record<string, unknown> = {}, reason?: string, at = this.timestamp()): Promise<ActionReceipt | undefined> {
    const action = await transaction.query<{ id: string; correlation_id?: string; source_id: string; fault_status: string | null }>(
      "SELECT action.id,action.correlation_id,action.source_id,fault.status AS fault_status FROM action_requests AS action LEFT JOIN operator_faults AS fault ON fault.signal_id=action.source_id WHERE action.id=?",
    ).get(actionId);
    if (!action) return undefined;
    if (action.fault_status && reason !== "operator-fault-verified") {
      if (action.fault_status === "resolved" || action.fault_status === "cancelled") {
        const existing = await transaction.query("SELECT * FROM action_receipts WHERE action_id=?").get(actionId);
        return existing ? this.actionReceiptFromRow(existing) : undefined;
      }
      // A finished mailbox call is evidence of an action. Only a live human request transfers ownership.
      const pendingHuman = await transaction.query("SELECT card.id FROM human_action_cards card JOIN operator_foreman_signals fault_signal ON fault_signal.id=? WHERE card.status IN ('open','claimed') AND card.source_ref IN (fault_signal.id,fault_signal.foreman_inbox_id) LIMIT 1").get(action.source_id);
      action.fault_status = pendingHuman ? "waiting_human" : "open";
      await transaction.query("UPDATE operator_faults SET status=?,updated_at=? WHERE signal_id=?").run(action.fault_status, at, action.source_id);
    }
    const receiptId = `receipt:${actionId}`;
    const existing = await transaction.query("SELECT id FROM action_receipts WHERE action_id=?").get(actionId);
    if (existing) {
      await transaction.query("UPDATE action_receipts SET correlation_id=?,outcome=?,result=?,reason=?,created_at=? WHERE action_id=?").run(action.correlation_id ?? `corr:${actionId}`, outcome, json(result), reason ?? null, at, actionId);
    } else {
      await transaction.query("INSERT INTO action_receipts(id,correlation_id,action_id,outcome,result,reason,created_at) VALUES (?,?,?,?,?,?,?)").run(receiptId, action.correlation_id ?? `corr:${actionId}`, actionId, outcome, json(result), reason ?? null, at);
    }
    const status: ActionRequestStatus = action.fault_status && reason !== "operator-fault-verified"
      ? action.fault_status === "waiting_human" ? "waiting_human" : "open"
      : outcome === "applied" ? "applied" : outcome === "returned" ? "resolved" : outcome === "no_change" ? "waiting_human" : "failed";
    await transaction.query("UPDATE action_requests SET status=?,updated_at=? WHERE id=?").run(status, at, actionId);
    return this.actionReceiptFromRow(await transaction.query("SELECT * FROM action_receipts WHERE action_id=?").get(actionId));
  }

  async recordActionReceipt(actionId: string, outcome: ActionReceiptOutcome, result: Record<string, unknown> = {}, reason?: string): Promise<ActionReceipt | undefined> {
    return this.atomic(async (transaction) => this.recordActionReceiptIn(transaction, actionId, outcome, result, reason));
  }

  async getOperatorPermissionFeedback(unitRunId: string) {
    const rows = await this.db.query<OperatorPermissionFeedbackRow>(operatorPermissionFeedbackQuery(this.permissionGrantColumn)).all(unitRunId);
    return readOperatorPermissionFeedback(rows, parseJson);
  }

  async respondToOperatorPermission(input: OperatorPermissionResponse): Promise<OperatorPermissionResponseResult | undefined> {
    return this.atomic(async (transaction) => {
      const { businessSystemId, runId, unitRunId, signalId, inboxId, decision, reason, nextStep } = input;
      if ((decision !== "revise" && decision !== "denied") || !reason.trim() || !nextStep.trim()) return undefined;
      await this.lockRuntimeSystem(transaction, businessSystemId);
      await this.lockBusinessRun(transaction, runId);
      const signal = await transaction.query<PermissionSignalRow>(pendingPermissionResponse())
        .get(businessSystemId, runId, unitRunId, signalId, inboxId);
      if (!signal) return undefined;
      const at = this.timestamp();
      const feedback = await this.recordPermissionFeedback(transaction, signal, decision, reason, nextStep, at);
      const resumed = feedback.decision !== "platform" && Boolean(await this.resumeForemanActionIn(transaction, runId, unitRunId, inboxId));
      const events = [await this.appendEventWith(transaction, "operator.permission.responded", { ...feedback, businessSystemId, projectId: signal.project_id ?? undefined, runId, unitRunId, resumed })];
      return { runId, unitRunId, resumed, events };
    });
  }

  private async recordPermissionFeedback(transaction: AsyncStateDatabase, signal: PermissionSignalRow, decision: "revise" | "denied", reason: string | undefined, nextStep: string | undefined, at: string) {
    const platform = isPlatformNetworkRequest(signal);
    const feedback = permissionFeedback(signal.id, platform ? "platform" : decision, reason, platform ? undefined : nextStep);
    await this.recordActionReceiptIn(transaction, `action:${signal.id}`, platform ? "no_change" : "returned", feedback,
      platform ? "sandbox-network-authorization-required" : feedback.reason, at);
    if (!platform) await transaction.query("UPDATE operator_foreman_signals SET status='denied',updated_at=? WHERE id=? AND status IN ('queued','acknowledged')").run(at, signal.id);
    return feedback;
  }

  async createImprovement(input: Record<string, unknown>): Promise<ImprovementRequest> {
    const refs = (value: unknown) => Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && !!item.trim()) : [];
    return this.atomic((db) => this.insertImprovement(db, {
      businessSystemId: String(input.businessSystemId ?? input.business_system_id),
      projectId: runtimeField(input, "projectId", "project_id"), sourceRunId: runtimeField(input, "sourceRunId", "source_run_id"),
      artifactRefs: refs(input.artifactRefs ?? input.artifact_refs), materialRefs: refs(input.materialRefs ?? input.material_refs),
      feedback: typeof input.feedback === "string" ? input.feedback : "", createdBy: runtimeField(input, "createdBy", "created_by"),
    }));
  }

  private async insertImprovement(db: AsyncStateDatabase, input: ImprovementDraft): Promise<ImprovementRequest> {
    const now = this.timestamp();
    if (!input.feedback.trim()) throw new Error("IMPROVEMENT_FEEDBACK_REQUIRED");
    const { businessSystemId, projectId, sourceRunId } = input;
    if (!await db.query("SELECT id FROM business_systems WHERE id=?").get(businessSystemId)) throw new Error("IMPROVEMENT_SYSTEM_INVALID");
    if (projectId && !await db.query("SELECT id FROM projects WHERE id=? AND business_system_id=?").get(projectId, businessSystemId)) throw new Error("IMPROVEMENT_PROJECT_INVALID");
    if (sourceRunId && !await db.query("SELECT id FROM business_runs WHERE id=? AND business_system_id=?").get(sourceRunId, businessSystemId)) throw new Error("IMPROVEMENT_SOURCE_RUN_INVALID");
    const artifactRefs = [...new Set(input.artifactRefs ?? [])];
    const materialRefs = [...new Set(input.materialRefs ?? [])];
    const references = await this.resolveBusinessMaterialRefs(businessSystemId, [...artifactRefs, ...materialRefs], db);
    if (references.some(({ record }) => !record)) throw new Error("IMPROVEMENT_MATERIAL_INVALID");
    const value: ImprovementRequest = { id: this.uuid(), businessSystemId, projectId, sourceRunId, artifactRefs, materialRefs,
      feedback: input.feedback.trim(), status: "requested", createdBy: input.createdBy ?? "user", createdAt: now, updatedAt: now };
    await db.query("INSERT INTO improvement_requests(id,business_system_id,project_id,source_run_id,artifact_refs,material_refs,feedback,status,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
      .run(value.id, value.businessSystemId, value.projectId ?? null, value.sourceRunId ?? null, json(value.artifactRefs), json(value.materialRefs), value.feedback, value.status, value.createdBy, now, now);
    await this.appendEventWith(db, "business.improvement.created", value);
    return value;
  }

  private improvementRow(row: any): ImprovementRequest {
    return { id: row.id, businessSystemId: row.business_system_id, projectId: row.project_id ?? undefined, sourceRunId: row.source_run_id ?? undefined, artifactRefs: JSON.parse(row.artifact_refs || "[]"), materialRefs: JSON.parse(row.material_refs || "[]"), feedback: row.feedback, decision: row.decision ?? undefined, targetRunId: row.target_run_id ?? undefined, status: row.status, createdBy: row.created_by, createdAt: row.created_at, updatedAt: row.updated_at };
  }

  async listImprovements(businessSystemId: string): Promise<ImprovementRequest[]> {
    const rows = await this.db.query("SELECT * FROM improvement_requests WHERE business_system_id=? ORDER BY created_at,id").all(businessSystemId);
    return rows.map((row) => this.improvementRow(row));
  }

  async planImprovement(businessSystemId: string, id: string, input: Record<string, unknown>, kernel?: Record<string, unknown>): Promise<(ImprovementRequest & RuntimeControlEffects) | undefined> {
    const decision = input.decision as ImprovementRequest["decision"];
    if (!decision || !["retry", "new_run", "patch_machine", "patch_operator", "combined"].includes(decision)) throw new Error("IMPROVEMENT_DECISION_INVALID");
    return this.atomic(async (db) => {
      await this.lockRuntimeSystem(db, businessSystemId);
      const row = await db.query("SELECT * FROM improvement_requests WHERE business_system_id=? AND id=?").get(businessSystemId, id);
      if (!row) return undefined;
      const current = this.improvementRow(row);
      const effects: RuntimeControlEffects = { dispatchRunIds: [], interrupted: [] };
      if (current.status !== "requested") {
        if (current.decision !== decision) throw new Error("IMPROVEMENT_ALREADY_PLANNED");
        return { ...current, ...effects };
      }
      const requestedRunId = runtimeField(input, "targetRunId", "target_run_id");
      const runId = requestedRunId ?? current.sourceRunId;
      const source = runId ? await this.lockBusinessRun(db, runId) : undefined;
      if (runId && source?.businessSystemId !== businessSystemId) throw new Error("IMPROVEMENT_TARGET_RUN_INVALID");
      const patch = decision === "patch_machine" || decision === "patch_operator" || decision === "combined";
      if (patch) {
        const targetKind = runtimeField(input, "targetKind", "target_kind");
        if ((decision === "patch_machine" && targetKind !== "machine") || (decision === "patch_operator" && targetKind !== "operator")) throw new Error("RUNTIME_TARGET_INVALID");
        const revision = await this.insertRevision(db, { ...input, businessSystemId, targetKind, activate: false });
        const control = await this.insertControl(db, { ...input, businessSystemId, targetKind, targetId: revision.targetId, revisionId: revision.id,
          kind: "patch", reason: runtimeField(input, "reason", "reason") ?? "Artifact feedback" });
        const applied = await this.applyControlIn(db, control);
        effects.dispatchRunIds.push(...applied.dispatchRunIds);
        effects.interrupted.push(...applied.interrupted);
      }
      let targetRunId: string | undefined;
      let status: ImprovementRequest["status"] = "completed";
      if ((decision === "retry" || decision === "combined") && source && await this.retryBusinessRunIn(db, source)) {
        targetRunId = source.id;
        status = "planned";
        effects.dispatchRunIds.push(source.id);
      } else if (decision === "retry") {
        throw new Error("IMPROVEMENT_TARGET_RUN_NOT_RETRYABLE");
      } else if (decision === "new_run" || decision === "combined") {
        const refs = await this.resolveBusinessMaterialRefs(businessSystemId, current.materialRefs, db);
        if (refs.some(({ record }) => !record)) throw new Error("IMPROVEMENT_MATERIAL_INVALID");
        const run = await this.insertBusinessRun(db, { businessSystemId, trigger: "improvement", inputs: current.materialRefs,
          metadata: { improvement_id: id, feedback: current.feedback, ...(kernel ? { kernel } : {}) } });
        targetRunId = run.id;
        status = run.status === "queued" ? "planned" : "failed";
        if (run.status === "queued") effects.dispatchRunIds.push(run.id);
      }
      const updatedAt = this.timestamp();
      await db.query("UPDATE improvement_requests SET decision=?,target_run_id=?,status=?,updated_at=? WHERE id=?").run(decision, targetRunId ?? null, status, updatedAt, id);
      const result: ImprovementRequest = { ...current, decision, targetRunId, status, updatedAt };
      await this.appendEventWith(db, "improvement.planned", result);
      return { ...result, ...effects, dispatchRunIds: [...new Set(effects.dispatchRunIds)] };
    });
  }

  private async updateLinkedImprovements(db: AsyncStateDatabase, run: BusinessRun, status: ImprovementRequest["status"], at: string): Promise<void> {
    const changed = await db.query("UPDATE improvement_requests SET status=?,updated_at=? WHERE target_run_id=? AND business_system_id=? AND status<>?")
      .run(status, at, run.id, run.businessSystemId, status);
    if (changed.changes) await this.appendEventWith(db, "improvement.status.changed", { runId: run.id, businessSystemId: run.businessSystemId, status });
  }

  private async lockRuntimeSystem(db: AsyncStateDatabase, systemId: string): Promise<void> {
    await db.query("UPDATE business_systems SET updated_at=updated_at WHERE id=?").run(systemId);
  }

  private async assertRuntimeTarget(db: AsyncStateDatabase, systemId: string, kind: string, id: string): Promise<void> {
    if ((kind !== "machine" && kind !== "operator") || !await db.query("SELECT id FROM business_units WHERE business_system_id=? AND kind=? AND id=? AND status<>'archived'").get(systemId, kind, id)) {
      throw new Error("RUNTIME_TARGET_INVALID");
    }
  }

  async createRevision(input: Record<string, unknown>): Promise<RuntimeRevision> {
    return this.atomic(async (db) => {
      await this.lockRuntimeSystem(db, String(input.businessSystemId ?? input.business_system_id));
      return this.insertRevision(db, input);
    });
  }

  private async insertRevision(db: AsyncStateDatabase, input: Record<string, unknown>): Promise<RuntimeRevision> {
    const now = this.timestamp();
    const businessSystemId = String(input.businessSystemId ?? input.business_system_id);
    const targetKind = String(input.targetKind ?? input.target_kind) as RuntimeRevision["targetKind"];
    const targetId = String(input.targetId ?? input.target_id);
    await this.assertRuntimeTarget(db, businessSystemId, targetKind, targetId);
    const patchSummary = runtimeField(input, "patchSummary", "patch_summary");
    if (!patchSummary) throw new Error("RUNTIME_PATCH_SUMMARY_REQUIRED");
    const parentRevisionId = runtimeField(input, "parentRevisionId", "parent_revision_id") ?? (await db.query<{ id: string }>("SELECT id FROM runtime_revisions WHERE business_system_id=? AND target_kind=? AND target_id=? AND status='active' ORDER BY created_at DESC,id DESC LIMIT 1").get(businessSystemId, targetKind, targetId))?.id;
    if (parentRevisionId) await this.assertRuntimeRevision(db, businessSystemId, targetKind, targetId, parentRevisionId);
    if (targetKind === "operator") {
      const configuration = input.configuration && typeof input.configuration === "object" && !Array.isArray(input.configuration) ? input.configuration as Record<string, unknown> : {};
      const capabilities = input.capabilities && typeof input.capabilities === "object" && !Array.isArray(input.capabilities) ? input.capabilities as Record<string, unknown> : {};
      const candidate = configuration.sandboxGrant ?? capabilities.sandboxGrant;
      if (candidate !== undefined) validateOperatorSandboxGrant(candidate);
    }
    const value: RuntimeRevision = { id: this.uuid(), businessSystemId, targetKind, targetId, parentRevisionId, capabilities: parseJson(json(input.capabilities)), configuration: parseJson(json(input.configuration)), patchSummary,
      patchDigest: runtimeField(input, "patchDigest", "patch_digest"), createdBy: runtimeField(input, "createdBy", "created_by") ?? "foreman",
      status: input.activate === false ? "draft" : "active", createdAt: now, activatedAt: input.activate === false ? undefined : now };
    if (value.status === "active") await this.supersedeRuntimeRevisions(db, value);
    await db.query("INSERT INTO runtime_revisions(id,business_system_id,target_kind,target_id,parent_revision_id,capabilities,configuration,patch_summary,patch_digest,created_by,status,created_at,activated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .run(value.id, value.businessSystemId, value.targetKind, value.targetId, value.parentRevisionId ?? null, json(value.capabilities), json(value.configuration), value.patchSummary, value.patchDigest ?? null, value.createdBy, value.status, value.createdAt, value.activatedAt ?? null);
    await this.appendEventWith(db, "runtime.revision.created", value);
    return value;
  }

  private async supersedeRuntimeRevisions(db: AsyncStateDatabase, value: Pick<RuntimeRevision, "businessSystemId" | "targetKind" | "targetId">): Promise<void> {
    await db.query("UPDATE runtime_revisions SET status='superseded' WHERE business_system_id=? AND target_kind=? AND target_id=? AND status='active'").run(value.businessSystemId, value.targetKind, value.targetId);
  }

  private async assertRuntimeRevision(db: AsyncStateDatabase, systemId: string, kind: string, targetId: string, revisionId: string): Promise<void> {
    if (!await db.query("SELECT id FROM runtime_revisions WHERE business_system_id=? AND target_kind=? AND target_id=? AND id=?").get(systemId, kind, targetId, revisionId)) {
      throw new Error("RUNTIME_REVISION_INVALID");
    }
  }

  async listRevisions(businessSystemId: string): Promise<Array<Record<string, unknown>>> {
    const rows = await this.db.query("SELECT * FROM runtime_revisions WHERE business_system_id=? ORDER BY created_at,id").all(businessSystemId);
    return rows.map((row: any) => ({ id: row.id, businessSystemId: row.business_system_id, targetKind: row.target_kind, targetId: row.target_id, parentRevisionId: row.parent_revision_id ?? undefined, capabilities: parseJson(row.capabilities), configuration: parseJson(row.configuration), patchSummary: row.patch_summary, patchDigest: row.patch_digest ?? undefined, createdBy: row.created_by, status: row.status, createdAt: row.created_at, activatedAt: row.activated_at ?? undefined }));
  }

  async createControl(input: Record<string, unknown>): Promise<RuntimeControlRequest> {
    return this.atomic(async (db) => {
      await this.lockRuntimeSystem(db, String(input.businessSystemId ?? input.business_system_id));
      return this.insertControl(db, input);
    });
  }

  async grantOperatorPermission(input: Record<string, unknown>): Promise<RuntimeControlRequest & RuntimeControlEffects & { revision: RuntimeRevision; permissionGrant: RuntimePermissionGrant }> {
    const target = await this.getBusinessUnit(String(input.targetId ?? input.target_id));
    const binding = target && resolveOperatorBinding(target, await this.listHarnessProfiles());
    const profile = binding && !("reason" in binding) ? binding.profile : undefined;
    return this.atomic(async (db) => {
      const businessSystemId = String(input.businessSystemId ?? input.business_system_id);
      const targetId = String(input.targetId ?? input.target_id);
      await this.lockRuntimeSystem(db, businessSystemId);
      if (!target || target.kind !== "operator" || target.businessSystemId !== businessSystemId) throw new Error("PERMISSION_GRANT_TARGET_INVALID");
      let signalId = runtimeField(input, "signalId", "signal_id");
      if (!signalId) {
        const pending = await db.query<{ id: string }>(currentPermission + " LIMIT 2").all(businessSystemId, targetId);
        if (pending.length !== 1) throw new Error("PERMISSION_GRANT_SIGNAL_REQUIRED");
        signalId = pending[0]!.id;
      }
      const signal = await db.query<{ id: string; run_id: string; unit_run_id: string; unit_id: string; kind: string; requires_action: number; source: string; required_resource: string | null; foreman_inbox_id: string | null }>(
        "SELECT * FROM operator_foreman_signals WHERE id=? AND business_system_id=?",
      ).get(signalId, businessSystemId);
      if (!signal || signal.kind !== "permission_request" || !Number(signal.requires_action) || signal.unit_id !== targetId) throw new Error("PERMISSION_GRANT_SIGNAL_INVALID");
      const unitRunId = typeof (input.unitRunId ?? input.unit_run_id) === "string" ? String(input.unitRunId ?? input.unit_run_id) : signal.unit_run_id;
      if (unitRunId !== signal.unit_run_id) throw new Error("PERMISSION_GRANT_UNIT_RUN_INVALID");
      await this.lockBusinessRun(db, signal.run_id);
      const existing = await db.query<any>("SELECT * FROM runtime_permission_grants WHERE signal_id=?").get(signalId);
      if (existing) {
        const revisionRow = await db.query<any>("SELECT * FROM runtime_revisions WHERE id=?").get(existing.revision_id);
        const controlRow = await db.query<any>("SELECT * FROM runtime_control_requests WHERE id=?").get(existing.control_id);
        if (!revisionRow || !controlRow) throw new Error("PERMISSION_GRANT_STATE_INVALID");
        const revision: RuntimeRevision = { id: revisionRow.id, businessSystemId: revisionRow.business_system_id, targetKind: revisionRow.target_kind, targetId: revisionRow.target_id, parentRevisionId: revisionRow.parent_revision_id ?? undefined, capabilities: parseJson(revisionRow.capabilities), configuration: parseJson(revisionRow.configuration), patchSummary: revisionRow.patch_summary, patchDigest: revisionRow.patch_digest ?? undefined, createdBy: revisionRow.created_by, status: revisionRow.status, createdAt: revisionRow.created_at, activatedAt: revisionRow.activated_at ?? undefined };
        const permissionGrant: RuntimePermissionGrant = { id: existing.id, signalId: existing.signal_id, revisionId: existing.revision_id, controlId: existing.control_id, businessSystemId: existing.business_system_id, targetId: existing.target_id, unitRunId: existing.unit_run_id, grant: validateOperatorSandboxGrant(parseJson(existing[this.permissionGrantColumn])), grantDigest: existing.grant_digest, reason: existing.reason, createdBy: existing.created_by, createdAt: existing.created_at };
        return { ...this.controlRow(controlRow), dispatchRunIds: [], interrupted: [], revision, permissionGrant };
      }
      const paused = await db.query<{ waiting_foreman_id: string | null; error: string | null; unit_status: string }>(
        input.scope === "future" ? currentPermission + " AND signal.id=? AND unit.id=? AND unit.status IN ('queued','running')" : currentPermissionWait,
      ).get(businessSystemId, targetId, signalId, unitRunId);
      if (!paused) throw new Error("PERMISSION_GRANT_SIGNAL_INVALID");
      const grant = validateOperatorSandboxGrant(input.grant ?? input.permissionRequest ?? input.permission_request);
      if (profile && !profile.image && Object.keys(grant).length) {
        const card = await this.prepareCapabilityResolution({ businessSystemId, targetId, unitRunId, signalId, profileId: profile.id, projectId: target.projectId, grant }, db);
        if (!card) throw new Error("PERMISSION_GRANT_SIGNAL_INVALID");
        return { needsHuman: true, state: "needs_human", card, cardId: card.id, actionRequestId: card.payload.source_action_id } as any;
      }
      const networkRequest = signal.source === "platform" && signal.required_resource === "sandbox-network";
      let networkRevision: UnitExecution["revision"];
      if (networkRequest) {
        if (grant.network !== "bridge" || Object.keys(grant).length !== 1 || (input.scope !== undefined && input.scope !== "queued")) {
          throw new Error("PERMISSION_REQUEST_INVALID:network");
        }
        const run = await this.lockBusinessRun(db, signal.run_id);
        const waiting = run && ["running", "queued", "paused"].includes(run.status) && await db.query(
          "SELECT id FROM unit_runs WHERE id=? AND run_id=? AND status='waiting_resources' AND error='waiting-foreman-action' AND waiting_foreman_id=?",
        ).get(signal.unit_run_id, run.id, signal.foreman_inbox_id);
        if (!waiting) throw new Error("PERMISSION_GRANT_SIGNAL_INVALID");
        const binding = await this.getUnitExecution(signal.unit_run_id, db);
        if (!binding?.profile?.image) throw new Error("PERMISSION_GRANT_SIGNAL_INVALID");
        networkRevision = binding.revision;
      }
      const reason = runtimeField(input, "reason", "reason") ?? "Foreman approved Operator permission request";
      const createdBy = runtimeField(input, "createdBy", "created_by") ?? "foreman";
      const previousNetworkGrant = networkRevision?.configuration.sandboxGrant ?? networkRevision?.configuration.sandbox_grant ?? {};
      const revision = await this.insertRevision(db, {
        businessSystemId, targetKind: "operator", targetId, parentRevisionId: runtimeField(input, "parentRevisionId", "parent_revision_id"),
        capabilities: networkRequest ? (networkRevision?.capabilities ?? {})
          : input.capabilities && typeof input.capabilities === "object" ? input.capabilities : grant,
        configuration: networkRequest ? { ...networkRevision?.configuration, sandboxGrant: { ...validateOperatorSandboxGrant(previousNetworkGrant), ...grant } }
          : input.configuration && typeof input.configuration === "object" ? input.configuration : { sandboxGrant: grant },
        patchSummary: runtimeField(input, "patchSummary", "patch_summary") ?? reason,
        patchDigest: runtimeField(input, "patchDigest", "patch_digest"), createdBy, activate: false,
      });
      const control = await this.insertControl(db, {
        businessSystemId, targetKind: "operator", targetId, revisionId: revision.id, kind: "patch",
        scope: input.scope === "future" || input.scope === "queued" || input.scope === "running" ? input.scope : "queued", reason, createdBy,
      });
      const permissionGrant: RuntimePermissionGrant = {
        id: this.uuid(), signalId, revisionId: revision.id, controlId: control.id, businessSystemId, targetId,
        unitRunId: signal.unit_run_id, grant, grantDigest: "sha256:" + createHash("sha256").update(JSON.stringify(grant)).digest("hex"), reason, createdBy, createdAt: this.timestamp(),
      };
      const insertGrant = this.permissionGrantColumn === "grant"
        ? "INSERT INTO runtime_permission_grants(id,signal_id,revision_id,control_id,business_system_id,target_id,unit_run_id,grant,grant_digest,reason,created_by,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)"
        : "INSERT INTO runtime_permission_grants(id,signal_id,revision_id,control_id,business_system_id,target_id,unit_run_id,grant_json,grant_digest,reason,created_by,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)";
      await db.query(insertGrant)
        .run(permissionGrant.id, permissionGrant.signalId, permissionGrant.revisionId, permissionGrant.controlId, permissionGrant.businessSystemId, permissionGrant.targetId, permissionGrant.unitRunId, json(permissionGrant.grant), permissionGrant.grantDigest, permissionGrant.reason, permissionGrant.createdBy, permissionGrant.createdAt);
      const applied = await this.applyControlIn(db, control, signal.unit_run_id);
      if (control.scope !== "future" && applied.dispatchRunIds.length !== 1 && !await db.query(`
        SELECT 1 FROM unit_runs u JOIN business_runs r ON r.id=u.run_id
        JOIN operator_foreman_signals s ON s.unit_run_id=u.id AND s.run_id=r.id
        WHERE u.id=? AND s.id=? AND s.status='resolved' AND r.status='paused' AND u.status='paused'
          AND u.waiting_foreman_id IS NULL`).get(unitRunId, signalId)) throw new Error("PERMISSION_GRANT_SIGNAL_INVALID");
      await this.recordActionReceiptIn(db, `action:${signalId}`, "applied", {
        permissionGrantId: permissionGrant.id, revisionId: revision.id, unitRunId: signal.unit_run_id,
      }, reason);
      await this.appendEventWith(db, "operator.permission.granted", { ...permissionGrant, grant: permissionGrant.grant });
      const activeRevision: RuntimeRevision = { ...revision, status: "active", activatedAt: applied.appliedAt ?? this.timestamp() };
      return { ...applied, revision: activeRevision, permissionGrant };
    });
  }

  private async insertControl(db: AsyncStateDatabase, input: Record<string, unknown>): Promise<RuntimeControlRequest> {
    const now = this.timestamp();
    const businessSystemId = String(input.businessSystemId ?? input.business_system_id);
    const targetKind = String(input.targetKind ?? input.target_kind) as RuntimeControlRequest["targetKind"];
    const targetId = String(input.targetId ?? input.target_id);
    const kind = input.kind;
    const scope = input.scope ?? "queued";
    const revisionId = runtimeField(input, "revisionId", "revision_id");
    await this.assertRuntimeTarget(db, businessSystemId, targetKind, targetId);
    if (kind !== "patch" && kind !== "restart") throw new Error("RUNTIME_CONTROL_INVALID");
    if (scope !== "future" && scope !== "queued" && scope !== "running") throw new Error("RUNTIME_CONTROL_SCOPE_INVALID");
    if (kind === "patch" && !revisionId) throw new Error("RUNTIME_REVISION_REQUIRED");
    if (revisionId) await this.assertRuntimeRevision(db, businessSystemId, targetKind, targetId, revisionId);
    const value: RuntimeControlRequest = { id: this.uuid(), businessSystemId, targetKind, targetId, revisionId, kind, scope, reason: runtimeField(input, "reason", "reason") ?? "Foreman runtime control",
      status: "requested", createdBy: runtimeField(input, "createdBy", "created_by") ?? "foreman", createdAt: now };
    await db.query("INSERT INTO runtime_control_requests(id,business_system_id,target_kind,target_id,revision_id,kind,scope,reason,status,created_by,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
      .run(value.id, value.businessSystemId, value.targetKind, value.targetId, value.revisionId ?? null, value.kind, value.scope, value.reason, value.status, value.createdBy, now);
    await this.appendEventWith(db, "runtime.control.created", value);
    return value;
  }

  private controlRow(row: any): RuntimeControlRequest {
    return { id: row.id, businessSystemId: row.business_system_id, targetKind: row.target_kind, targetId: row.target_id, revisionId: row.revision_id ?? undefined, kind: row.kind, scope: row.scope, reason: row.reason, status: row.status, createdBy: row.created_by, createdAt: row.created_at, appliedAt: row.applied_at ?? undefined };
  }

  async listControls(businessSystemId: string): Promise<RuntimeControlRequest[]> {
    const rows = await this.db.query("SELECT * FROM runtime_control_requests WHERE business_system_id=? ORDER BY created_at,id").all(businessSystemId);
    return rows.map((row) => this.controlRow(row));
  }

  async applyControl(businessSystemId: string, id: string): Promise<(RuntimeControlRequest & RuntimeControlEffects) | undefined> {
    return this.atomic(async (db) => {
      await this.lockRuntimeSystem(db, businessSystemId);
      const row = await db.query("SELECT * FROM runtime_control_requests WHERE business_system_id=? AND id=?").get(businessSystemId, id);
      return row ? this.applyControlIn(db, this.controlRow(row)) : undefined;
    });
  }

  private async applyControlIn(db: AsyncStateDatabase, control: RuntimeControlRequest, affectedUnitRunId?: string): Promise<RuntimeControlRequest & RuntimeControlEffects> {
    const effects: RuntimeControlEffects = { dispatchRunIds: [], interrupted: [] };
    if (control.status !== "requested") return { ...control, ...effects };
    await this.assertRuntimeTarget(db, control.businessSystemId, control.targetKind, control.targetId);
    if (control.kind === "patch" && !control.revisionId) throw new Error("RUNTIME_REVISION_REQUIRED");
    const now = this.timestamp();
    if (control.revisionId) {
      await this.assertRuntimeRevision(db, control.businessSystemId, control.targetKind, control.targetId, control.revisionId);
      await this.supersedeRuntimeRevisions(db, control);
      await db.query("UPDATE runtime_revisions SET status='active',activated_at=? WHERE id=?").run(now, control.revisionId);
    }
    const permissionGrant = await db.query<{ unit_run_id: string; signal_id: string; control_id: string }>("SELECT unit_run_id,signal_id,control_id FROM runtime_permission_grants WHERE control_id=?").get(control.id);
    if (control.scope !== "future") {
      const candidates = await db.query<{ run_id: string }>(`SELECT unit.run_id FROM unit_runs AS unit JOIN business_runs AS run ON run.id=unit.run_id
        WHERE run.business_system_id=? AND unit.unit_id=? AND (run.status IN ('queued','running','failed')
          OR (run.status='paused' AND unit.id=? AND unit.status='waiting_resources')) ORDER BY unit.run_id`).all(control.businessSystemId, control.targetId, permissionGrant?.unit_run_id ?? "");
      for (const { run_id: runId } of candidates) {
        const run = await this.lockBusinessRun(db, runId);
        if (!run || run.status === "completed" || run.status === "cancelled") continue;
        const row = await db.query("SELECT * FROM unit_runs WHERE run_id=? AND unit_id=?").get(runId, control.targetId);
        if (!row) continue;
        const unit = this.unitRunFromRow(row);
        if (affectedUnitRunId && unit.id !== affectedUnitRunId) continue;
        if (unit.status === "completed" || unit.status === "cancelled" || (unit.status === "running" && control.scope !== "running")) continue;
        const waitingPermission = Boolean(permissionGrant && permissionGrant.unit_run_id === unit.id && unit.status === "waiting_resources" && (unit.error === "waiting-foreman-action" || unit.error === "SANDBOX_GRANT_UNSUPPORTED"));
        const restart = unit.status === "running" || (control.kind === "restart" && unit.status === "failed");
        if (run.status === "paused" && !waitingPermission) continue;
        if (control.revisionId || restart) await this.refreshUnitRuntimeBinding(db, unit.id, control.revisionId);
        if (permissionGrant && waitingPermission && (control.scope === "queued" || control.scope === "running")) {
          if (!(await db.query(resumePermissionWait).run(readyAfterWait(run), now, unit.id, permissionGrant.signal_id)).changes) throw new Error("PERMISSION_GRANT_SIGNAL_INVALID");
          await db.query("UPDATE operator_foreman_signals SET status='resolved',updated_at=? WHERE id=? AND status IN ('queued','acknowledged')").run(now, permissionGrant.signal_id);
          if (run.status === "paused") continue;
          await db.query("UPDATE business_runs SET status='queued',updated_at=? WHERE id=? AND status<>'queued'").run(now, runId);
          await this.appendEventWith(db, "run.unit.resumed", { runId, unitRunId: unit.id, businessSystemId: run.businessSystemId, permissionGrantId: permissionGrant.control_id });
          effects.dispatchRunIds.push(runId);
          continue;
        }
        if (restart) {
          await db.query("UPDATE unit_runs SET status='queued',session_id=NULL,outputs='[]',error=NULL,updated_at=? WHERE id=?").run(now, unit.id);
          if (unit.status === "running") await this.appendUnitActivityByDefinition(db, unit.unitId);
          const { edges } = await this.businessRunPlan(db, runId);
          const downstream = new Set<string>([unit.unitId]);
          const frontier = [unit.unitId];
          for (const source of frontier) {
            for (const edge of edges.filter((item) => item.source === source && !downstream.has(item.target))) {
              downstream.add(edge.target);
              frontier.push(edge.target);
            }
          }
          downstream.delete(unit.unitId);
          if (downstream.size) {
            const ids = buildInClause([...downstream]);
            await db.query(`UPDATE unit_runs SET status='queued',error=NULL,updated_at=? WHERE run_id=? AND status='blocked' AND error='predecessor-failed' AND unit_id IN (${ids.sql})`)
              .run(now, runId, ...ids.params);
          }
          if (run.status === "failed") {
            await db.query("UPDATE business_runs SET status='queued',updated_at=? WHERE id=?").run(now, runId);
            await this.updateLinkedImprovements(db, run, "planned", now);
          }
          if (unit.sessionId) effects.interrupted.push({ runId, unitRunId: unit.id, sessionId: unit.sessionId });
          await this.appendEventWith(db, "run.unit.restarted", { runId, unitRunId: unit.id, unitId: unit.unitId, businessSystemId: run.businessSystemId, controlId: control.id });
        }
        if ((restart || unit.status === "queued") && (await this.businessRunPlan(db, runId)).dispatchAllowed) effects.dispatchRunIds.push(runId);
      }
    }
    await db.query("UPDATE runtime_control_requests SET status='applied',applied_at=? WHERE id=?").run(now, control.id);
    const result: RuntimeControlRequest = { ...control, status: "applied", appliedAt: now };
    await this.appendEventWith(db, "runtime.control.applied", { ...result, dispatchRunIds: effects.dispatchRunIds });
    return { ...result, ...effects };
  }

  async listHarnessProfiles(db = this.db, applyLocalOverride = true): Promise<AsyncHarnessProfile[]> {
    if (this.harnessDirectory) return this.harnessDirectory.profiles();
    const local = applyLocalOverride && localProfileOverride((await this.getPlatformRecord("platform_settings", db))?.value);
    const active = (await this.getPlatformRecord(activeForemanProfileKey, db))?.value.id;
    const rows = await db.query("SELECT * FROM async_harness_profiles ORDER BY role,CASE WHEN id=? THEN 0 ELSE 1 END,runtime,id").all(active ?? null);
    return rows.map((row: any) => {
      const settings = parseJson(row.settings);
      settings.thinking_effort = savedThinkingEffort(row, settings.thinking_effort) ?? null;
      delete settings.session_budget_usd; delete settings.daily_budget_usd;
      delete settings.sessionBudgetUsd; delete settings.dailyBudgetUsd;
      delete settings.session_timeout_s; delete settings.sessionTimeoutSeconds;
      delete settings.max_attempts; delete settings.maxAttempts;
      delete settings.backoff_s; delete settings.backoffSeconds;
      return { id: row.id, runtime: row.runtime, role: row.role, interface_type: row.interface_type === "anthropic" || row.interface_type === "gemini" ? row.interface_type : "openai", base_url: row.base_url, model: row.model, mode: row.mode, execution_mode: row.execution_mode ?? undefined, image: row.image ?? undefined, network: row.network ?? undefined, harness_access: row.harness_access === "full_container" ? "full_container" : "standard", api_key_configured: Boolean(row.secret_ref), ...settings, image_origin: row.image_origin === "managed" || row.image_origin === "pinned" ? row.image_origin : undefined, updated_at: row.updated_at,
        ...(local && { execution_mode: "native_host", image: undefined, image_origin: undefined, network: undefined, harness_access: "standard" as const }) };
    });
  }

  async getHarnessProfileSecretRef(id: string, db = this.db): Promise<string | undefined> {
    if (this.harnessDirectory) return this.harnessDirectory.secretRef(id);
    const row = await db.query("SELECT secret_ref FROM async_harness_profiles WHERE id=?").get(id) as { secret_ref?: string } | undefined;
    return row?.secret_ref || undefined;
  }

  async getHarnessProfileCredentialBinding(id: string) {
    return this.db.query<{ id: string; role: string; runtime: string; model: string; interface_type: string; base_url: string; secret_ref: string | null }>(
      "SELECT id,role,runtime,model,interface_type,base_url,secret_ref FROM async_harness_profiles WHERE id=? AND role='foreman'",
    ).get(id);
  }

  // Read each endpoint and its Vault reference from the same stored revision.
  async harnessCredentialBindings(runtime: string) {
    return this.db.query<{ id: string; role: string; runtime: string; model: string; interface_type: string; base_url: string; secret_ref: string | null }>(
      "SELECT id,role,runtime,model,interface_type,base_url,secret_ref FROM async_harness_profiles WHERE runtime=?",
    ).all(runtime);
  }

  async saveHarnessProfile(input: Record<string, unknown>, db = this.db): Promise<Record<string, unknown>> {
    const runtime = String(input.runtime);
    const role = String(input.role);
    const id = typeof input.id === "string" ? input.id : `${role}:${runtime}`;
    const updatedAt = this.timestamp();
    const existing = await db.query<{ settings?: string; secret_ref?: string; interface_type?: string; image_origin?: string; image?: string | null }>("SELECT settings,secret_ref,interface_type,image_origin,image FROM async_harness_profiles WHERE id=?").get(id);
    const secretRef = input.secret_ref === null ? null : typeof input.secret_ref === "string" ? input.secret_ref : existing?.secret_ref ?? null;
    const prior = existing?.settings ? parseJson(existing.settings) : {};
    const settings = { ...input, thinking_effort: savedThinkingEffort(input, input.thinking_effort === undefined ? prior.thinking_effort : input.thinking_effort) ?? null } as Record<string, unknown>;
    delete settings.runtime; delete settings.role; delete settings.interface_type; delete settings.base_url; delete settings.model; delete settings.mode; delete settings.execution_mode; delete settings.image; delete settings.network; delete settings.harness_access; delete settings.secret_ref; delete settings.api_key; delete settings.api_key_profile_id;
    delete settings.image_origin;
    delete settings.session_budget_usd; delete settings.daily_budget_usd;
    delete settings.sessionBudgetUsd; delete settings.dailyBudgetUsd;
    delete settings.session_timeout_s; delete settings.sessionTimeoutSeconds;
    delete settings.max_attempts; delete settings.maxAttempts;
    delete settings.backoff_s; delete settings.backoffSeconds;
    const interfaceType = input.interface_type === "anthropic" || input.interface_type === "gemini"
      ? input.interface_type
      : existing?.interface_type === "anthropic" || existing?.interface_type === "gemini" ? existing.interface_type : "openai";
    const image = typeof input.image === "string" && input.image ? input.image : null;
    const imageOrigin = input.execution_mode === "native_host" ? null
      : input.image_origin === "managed" || input.image_origin === "pinned" ? input.image_origin
      : image === existing?.image ? existing?.image_origin ?? null : null;
    const columns = ["id", "runtime", "role", "interface_type", "base_url", "model", "mode", "execution_mode", "image", "image_origin", "network", "harness_access", "secret_ref", "settings", "updated_at"];
    await db.query(upsert(this.dbDialect, "async_harness_profiles", columns, ["id"], columns.slice(1)))
      .run(id, runtime, role, interfaceType, String(input.base_url ?? ""), String(input.model ?? ""), String(input.mode ?? "session"), typeof input.execution_mode === "string" ? input.execution_mode : null, image, imageOrigin, typeof input.network === "string" ? input.network : null, input.harness_access === "full_container" ? "full_container" : "standard", secretRef, json(settings), updatedAt);
    return (await this.listHarnessProfiles(db)).find((profile) => profile.id === id) ?? { id, runtime, role, updated_at: updatedAt };
  }

  async replaceManagedHarnessImage(profile: AsyncHarnessProfile, image: string): Promise<boolean> {
    if (profile.image_origin === "pinned") return false;
    const result = await this.db.query(`UPDATE async_harness_profiles SET image=?,image_origin='managed',updated_at=?
      WHERE id=? AND runtime=? AND role=? AND execution_mode='trusted_container' AND updated_at=?
        AND ${profile.image === undefined ? "image IS NULL" : "image=?"}
        AND ${profile.image_origin === undefined ? "image_origin IS NULL" : "image_origin=?"}`)
      .run(image, this.timestamp(), profile.id, profile.runtime, profile.role, profile.updated_at,
        ...(profile.image === undefined ? [] : [profile.image]),
        ...(profile.image_origin === undefined ? [] : [profile.image_origin]));
    return Boolean(result.changes);
  }

  /** Persists the official Harness session cursor without exposing it in the web profile. */
  async saveHarnessProfileSession(id: string, sessionId: string): Promise<void> {
    if (!sessionId.trim()) return;
    const row = await this.db.query<{ settings?: string }>("SELECT settings FROM async_harness_profiles WHERE id=?").get(id);
    if (!row) return;
    const settings = { ...parseJson(row.settings), foreman_session_id: sessionId };
    await this.db.query("UPDATE async_harness_profiles SET settings=?,updated_at=? WHERE id=?")
      .run(json(settings), this.timestamp(), id);
  }

  async markHarnessVerification(id: string, state: string, reason?: string,
    details?: { reasonCode?: string; responseKind?: string; responseText?: string },
    guard?: { profile: AsyncHarnessProfile } | { requestedAt: string }): Promise<AsyncHarnessProfile | undefined> {
    return this.db.transaction(async db => {
      // A probe may finish while an upgrade or reconfiguration publishes a new
      // digest. Check ownership under the same row lock as the settings write.
      const lock = this.dbDialect === "sqlite" ? "" : " FOR UPDATE";
      const row = await db.query<{ settings?: string; updated_at: string; image: string | null }>(
        "SELECT settings,updated_at,image FROM async_harness_profiles WHERE id=?" + lock).get(id);
      if (!row) return undefined;
      const settings = parseJson(row.settings);
      if (guard && "profile" in guard && (guard.profile.updated_at !== row.updated_at
        || (guard.profile.execution_mode === "trusted_container" && guard.profile.image !== (row.image ?? undefined)))) return undefined;
      if (guard && "requestedAt" in guard) {
        const pending = settings.verification as { state?: string; checkedAt?: string } | undefined;
        if (pending?.state !== "requested" || pending.checkedAt !== guard.requestedAt) return undefined;
      }
      const checkedAt = this.timestamp();
      settings.verification = { state, reason, ...details, checkedAt };
      await db.query("UPDATE async_harness_profiles SET settings=?,updated_at=? WHERE id=?")
        .run(json(settings), checkedAt, id);
      return (await this.listHarnessProfiles(db)).find(profile => profile.id === id);
    });
  }

  async ensureDeliverySchema(): Promise<void> {
    const claimColumnType = this.dbDialect === "mysql" ? "VARCHAR(128)" : "TEXT";
    for (const statement of [
      "ALTER TABLE delivery_webhooks ADD COLUMN after_event_seq BIGINT",
      `ALTER TABLE deliveries ADD COLUMN claim_token ${claimColumnType}`,
      `ALTER TABLE deliveries ADD COLUMN claim_until ${claimColumnType}`,
    ]) {
      try { await this.db.exec(statement); }
      catch (error) { if (!isAlreadyApplied(error, "column")) throw error; }
    }
    await this.db.query(insertIgnore(this.dbDialect, "business_sequences", ["name", "value"], ["name"])).run("delivery_event_cursor", 0);
  }

  async createDeliveryWebhook(input: Record<string, unknown>): Promise<void> {
    await this.atomic(async (db) => {
      // Serialize with business event commits to define the first event this subscription can see.
      await db.query("UPDATE business_sequences SET value=value WHERE name='business_events'").run();
      const sequence = await db.query<{ value: number }>("SELECT value FROM business_sequences WHERE name='business_events'").get();
      await db.query("INSERT INTO delivery_webhooks(id,business_system_id,project_id,target_url,event_types,secret_ref,auth_kind,enabled,max_attempts,backoff_seconds,timeout_seconds,created_at,updated_at,after_event_seq) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
        .run(String(input.id), String(input.businessSystemId), input.projectId ?? null, String(input.targetUrl), String(input.eventTypes), String(input.secretRef), String(input.authKind), input.enabled ? 1 : 0, Number(input.maxAttempts), Number(input.backoffSeconds), Number(input.timeoutSeconds), String(input.createdAt), String(input.updatedAt), Number(sequence?.value ?? 0));
    });
  }

  async listDeliveryWebhooks(businessSystemId: string): Promise<Array<Record<string, unknown>>> {
    return this.db.query(`SELECT * FROM delivery_webhooks WHERE business_system_id=? AND NOT EXISTS (
      SELECT 1 FROM business_recycle_bin AS recycle WHERE recycle.business_system_id=delivery_webhooks.business_system_id)
      ORDER BY created_at,id`).all(businessSystemId);
  }

  async listEventDeliveryWebhooks(businessSystemId: string, event: Event): Promise<Array<Record<string, unknown>>> {
    const data = event.data as { runId?: unknown; run_id?: unknown } | null;
    const runId = data?.runId ?? data?.run_id;
    if (typeof runId === "string" && (await this.getBusinessRun(runId))?.trigger === packageAcceptanceTrigger) return [];
    return this.db.query(`SELECT * FROM delivery_webhooks WHERE business_system_id=? AND enabled=1
      AND (after_event_seq<? OR (after_event_seq IS NULL AND created_at<=?))
      AND NOT EXISTS (SELECT 1 FROM business_recycle_bin AS recycle WHERE recycle.business_system_id=delivery_webhooks.business_system_id)
      ORDER BY created_at,id`)
      .all(businessSystemId, event.seq, event.createdAt);
  }

  async getDeliveryWebhook(id: string): Promise<Record<string, unknown> | undefined> {
    return await this.db.query(`SELECT * FROM delivery_webhooks WHERE id=? AND NOT EXISTS (
      SELECT 1 FROM business_recycle_bin AS recycle WHERE recycle.business_system_id=delivery_webhooks.business_system_id)`).get(id) as Record<string, unknown> | undefined;
  }

  async updateDeliveryWebhook(id: string, input: Record<string, unknown>): Promise<void> {
    await this.db.query("UPDATE delivery_webhooks SET target_url=?,event_types=?,secret_ref=?,auth_kind=?,enabled=?,max_attempts=?,backoff_seconds=?,timeout_seconds=?,updated_at=? WHERE id=?")
      .run(String(input.targetUrl), String(input.eventTypes), String(input.secretRef), String(input.authKind), input.enabled ? 1 : 0, Number(input.maxAttempts), Number(input.backoffSeconds), Number(input.timeoutSeconds), String(input.updatedAt), id);
  }

  async deleteDeliveryWebhook(id: string): Promise<boolean> {
    return Boolean((await this.db.query("DELETE FROM delivery_webhooks WHERE id=?").run(id)).changes);
  }

  async listDeliveries(subscriptionId?: string): Promise<Array<Record<string, unknown>>> {
    const scope = subscriptionId === undefined ? "" : " AND subscription_id=?";
    return this.db.query(`SELECT * FROM deliveries WHERE ${visibleDelivery}${scope} ORDER BY created_at,id`)
      .all(...(subscriptionId === undefined ? [] : [subscriptionId]));
  }

  async recentDeliveries(systemId: string, limit: number, projects?: ReadonlySet<string>): Promise<Array<Record<string, unknown>>> {
    const { sql, params } = deliveryWindowQuery(systemId, limit, this.dbDialect, projects);
    return this.db.query(sql).all(...params);
  }

  async listRecoverableDeliveries(): Promise<Array<Record<string, unknown>>> {
    const now = this.timestamp();
    return this.db.query(`SELECT * FROM deliveries WHERE ${dueDelivery}
      AND EXISTS (SELECT 1 FROM delivery_webhooks WHERE id=deliveries.subscription_id AND enabled=1) AND ${visibleDelivery}
      ORDER BY created_at,id LIMIT 100`).all(now, now);
  }

  async getDelivery(id: string): Promise<Record<string, unknown> | undefined> {
    return await this.db.query(`SELECT * FROM deliveries WHERE id=? AND ${visibleDelivery}`).get(id) as Record<string, unknown> | undefined;
  }

  async createDelivery(input: Record<string, unknown>): Promise<boolean> {
    try {
      await this.db.query("INSERT INTO deliveries(id,subscription_id,event_id,event_type,payload,status,attempts,created_at,updated_at) VALUES (?,?,?,?,?,'queued',0,?,?)")
        .run(String(input.id), String(input.subscriptionId), String(input.eventId), String(input.eventType), String(input.payload), String(input.createdAt), String(input.updatedAt));
      return true;
    } catch (error) {
      const message = error instanceof Error
        ? `${error.message} ${"detail" in error && error.detail && typeof error.detail === "object" && "reason" in error.detail ? String(error.detail.reason) : ""}`
        : String(error);
      if (/duplicate|unique|already exists/i.test(message)) return false;
      throw error;
    }
  }

  async deliveryRestoreBoundary(): Promise<number> {
    const row=await this.db.query<{value:number}>("SELECT value FROM business_sequences WHERE name='restore_delivery_through'").get();
    const through=Number(row?.value??0);
    if(!Number.isSafeInteger(through)||through<0)throw new FactoryError("MANAGEMENT_RECOVERY_REQUIRED","投递事件恢复范围无效");
    return through;
  }

  async deliveryEventCursor(): Promise<number> {
    const row = await this.db.query<{ value: number }>("SELECT value FROM business_sequences WHERE name='delivery_event_cursor'").get();
    return Number(row?.value ?? 0);
  }

  async advanceDeliveryEventCursor(seq: number): Promise<void> {
    await this.db.query("UPDATE business_sequences SET value=? WHERE name='delivery_event_cursor' AND value<?").run(seq, seq);
  }

  async claimDelivery(id: string, token: string, claimUntil: string): Promise<Record<string, unknown> | undefined> {
    const now = this.timestamp();
    return this.atomic(async (db) => {
      const owner = await db.query<{ business_system_id: string }>(`SELECT webhook.business_system_id
        FROM deliveries AS delivery JOIN delivery_webhooks AS webhook ON webhook.id=delivery.subscription_id
        WHERE delivery.id=?`).get(id);
      if (!owner || !await this.lockAvailableBusinessSystem(db, owner.business_system_id)) return undefined;
      await db.query(`UPDATE deliveries SET status='delivering',attempts=attempts+1,next_attempt_at=NULL,claim_token=?,claim_until=?,updated_at=?
        WHERE id=? AND ${dueDelivery} AND EXISTS (
          SELECT 1 FROM delivery_webhooks WHERE id=deliveries.subscription_id AND enabled=1 AND max_attempts>deliveries.attempts)`)
        .run(token, claimUntil, now, id, now, now);
      return (await db.query("SELECT * FROM deliveries WHERE id=? AND claim_token=?").get(id, token)) ?? undefined;
    });
  }

  async settleDelivery(id: string, token: string, outcome: { status: "queued" | "failed" | "delivered"; nextAttemptAt?: string; error?: string; responseStatus?: number; summary?: string }, eventData: Record<string, unknown>): Promise<void> {
    await this.atomic(async (db) => {
      const updated = await db.query(`UPDATE deliveries SET status=?,next_attempt_at=?,last_error=?,response_status=?,response_summary=?,claim_token=NULL,claim_until=NULL,updated_at=?
        WHERE id=? AND status='delivering' AND claim_token=?`)
        .run(outcome.status, outcome.nextAttemptAt ?? null, outcome.error ?? null, outcome.responseStatus ?? null, outcome.summary ?? null, this.timestamp(), id, token);
      if (updated.changes && outcome.status !== "queued") {
        await this.appendEventWith(db, outcome.status === "delivered" ? "delivery.completed" : "delivery.failed", { ...eventData, status: outcome.status });
      }
    });
  }

  async failExhaustedDelivery(id: string, eventData: Record<string, unknown>): Promise<void> {
    const now = this.timestamp();
    await this.atomic(async (db) => {
      if (this.dbDialect === "sqlite") await db.query("UPDATE deliveries SET updated_at=updated_at WHERE id=?").run(id);
      const expired = await db.query(`SELECT id FROM deliveries WHERE id=? AND ${dueDelivery} AND EXISTS (
        SELECT 1 FROM delivery_webhooks WHERE id=deliveries.subscription_id AND enabled=1 AND max_attempts<=deliveries.attempts)${this.dbDialect === "sqlite" ? "" : " FOR UPDATE"}`)
        .get(id, now, now);
      if (!expired) return;
      await db.query("UPDATE deliveries SET status='failed',last_error=COALESCE(last_error,?),next_attempt_at=NULL,claim_token=NULL,claim_until=NULL,updated_at=? WHERE id=?")
        .run("delivery attempt budget exhausted", now, id);
      await this.appendEventWith(db, "delivery.failed", { ...eventData, status: "failed" });
    });
  }

  async retryDelivery(id: string): Promise<boolean> {
    const updated = await this.db.query(`UPDATE deliveries SET attempts=CASE WHEN status='failed' THEN 0 ELSE attempts END,status='queued',
      next_attempt_at=NULL,last_error=NULL,response_status=NULL,response_summary=NULL,updated_at=?
      WHERE id=? AND status IN ('queued','failed') AND COALESCE(last_error,'')<>'restore-review'`).run(this.timestamp(), id);
    return Boolean(updated.changes);
  }

  async cancelDelivery(id: string): Promise<boolean> {
    const updated = await this.db.query(`UPDATE deliveries SET status='cancelled',next_attempt_at=NULL,claim_token=NULL,claim_until=NULL,updated_at=?
      WHERE id=? AND status IN ('queued','delivering')`).run(this.timestamp(), id);
    return Boolean(updated.changes);
  }

  async latestEventSequence(): Promise<number> {
    const row = await this.db.query<{ value: number }>("SELECT value FROM business_sequences WHERE name='business_events'").get();
    return Number(row?.value ?? 0);
  }

  async recentEvents(limit: number, before?: number): Promise<Event[]> {
    const rows = before === undefined
      ? await this.db.query("SELECT * FROM business_events ORDER BY seq DESC LIMIT ?").all(limit)
      : await this.db.query("SELECT * FROM business_events WHERE seq<? ORDER BY seq DESC LIMIT ?").all(before, limit);
    return rows.reverse().map((row: any) => ({ id: row.id, seq: Number(row.seq), type: row.type, data: JSON.parse(row.data), createdAt: row.created_at }));
  }

  async eventsAfter(seq = 0, limit = -1): Promise<Event[]> {
    const rows = limit < 0
      ? await this.db.query("SELECT * FROM business_events WHERE seq>? ORDER BY seq").all(seq)
      : await this.db.query("SELECT * FROM business_events WHERE seq>? ORDER BY seq LIMIT ?").all(seq, limit);
    return rows.map((row: any) => ({ id: row.id, seq: Number(row.seq), type: row.type, data: JSON.parse(row.data), createdAt: row.created_at }));
  }

  async clearOperatorCredentialDelegation(profileId: string) {
    const kCol = this.dbDialect === "mysql" ? "`key`" : "key";
    await this.db.query(`DELETE FROM platform_kv WHERE ${kCol}=?`).run(operatorCredentialKey(profileId));
  }

  async getPlatformRecord(key: string, db = this.db, lock = false): Promise<{ value: Record<string, unknown>; updatedAt: string } | undefined> {
    const kCol = this.dbDialect === "mysql" ? "`key`" : "key";
    const lockClause = lock && this.dbDialect !== "sqlite" ? " FOR UPDATE" : "";
    const row = await db.query<{ value: string; updated_at: string }>(`SELECT value, updated_at FROM platform_kv WHERE ${kCol}=?${lockClause}`).get(key);
    if (!row) return undefined;
    return { value: parseJson(row.value), updatedAt: row.updated_at };
  }

  async setPlatformRecord(key: string, data: Record<string, unknown>, db = this.db): Promise<{ value: Record<string, unknown>; updatedAt: string }> {
    const updatedAt = this.timestamp();
    await db.query(upsert(this.dbDialect, "platform_kv", ["key", "value", "updated_at"], ["key"], ["value", "updated_at"]))
      .run(key, json(data), updatedAt);
    return { value: data, updatedAt };
  }

  async getForemanPlanMode(db = this.db) {
    const column = this.dbDialect === "mysql" ? "`key`" : "key";
    const row = await db.query<{value: string}>(`SELECT value FROM platform_kv WHERE ${column}=?`).get(foremanPlanModeKey);
    return parseJson(row?.value).enabled === true;
  }

  async setForemanPlanMode(enabled: boolean) {
    const event = await this.atomic(async (db) => {
      await this.setPlatformRecord(foremanPlanModeKey, { enabled: enabled }, db);
      return await this.appendEventWith(db, "foreman.plan-mode.updated", { enabled });
    });
    return event;
  }

  async getForemanPlan(inboxId: string) {
    const row = await this.db.query<ForemanPlanRow>("SELECT * FROM foreman_plans WHERE id=?").get(inboxId);
    return row ? projectForemanPlan(row) : undefined;
  }

  async listForemanPlans(inboxIds: string[]) {
    if (!inboxIds.length) return [];
    const params = inboxIds.map(() => "?").join(",");
    const rows = await this.db.query<ForemanPlanRow>(`SELECT * FROM foreman_plans WHERE id IN (${params})`).all(...inboxIds);
    return rows.map(projectForemanPlan);
  }

  async saveForemanPlan(inboxId: string, claimToken: string, patch: ForemanPlanPatch) {
    const result = await this.atomic(async (db) => {
      const owner = await db.query(planOwnerQuery + (this.dbDialect === "sqlite" ? "" : " FOR UPDATE")).get(inboxId);
      if (owner?.status !== "claimed" || owner.claim_token !== claimToken || !await this.validHarnessHost("foreman",inboxId,db)) return;
      const row = await db.query<ForemanPlanRow>("SELECT * FROM foreman_plans WHERE id=?" + (this.dbDialect === "sqlite" ? "" : " FOR UPDATE")).get(inboxId);
      const previous = row ? projectForemanPlan(row) : undefined;
      const plan = nextForemanPlan(inboxId, previous, patch);
      if (plan.status === "executing") return { plan };
      const metadata = parseJson(owner.metadata);
      const scope = reviewScope(metadata, foremanPlanScope(metadata));
      if (plan.nativeReview) {
        // A revision may have been queued while this proposal was still streaming.
        const newer = await db.query("SELECT m.metadata FROM foreman_outbox t JOIN business_talk_messages m ON t.message_id=m.id WHERE t.queue_seq>? AND m.role='user'").all(owner.queue_seq);
        if (newer.some((item) => { const next = parseJson(item.metadata); return next.foreman_mode && reviewScope(next, foremanPlanScope(next)) === scope; })) plan.nativeReview = false;
      }
      if (previous && JSON.stringify(previous) === JSON.stringify(plan) && row?.review_token === (plan.nativeReview ? claimToken : null)) return { plan };
      const columns = ["id", "scope_key", "version", "body", "entries", "status", "review_token"];
      await db.query(upsert(this.dbDialect, "foreman_plans", columns, ["id"], columns.slice(1)))
        .run(inboxId, scope, plan.version, plan.body, json(plan.entries), plan.status, plan.nativeReview ? claimToken : null);
      const event = await this.appendEventWith(db, "foreman.plan.updated", { inboxId, plan, businessSystemId: metadata.business_system_id, projectId: metadata.project_id });
      return { plan, event };
    });
    return result?.plan;
  }

  async setForemanPlanExecutionEntries(executionInboxId: string, claimToken: string, entries: ForemanPlanEntry[]) {
    const updated = await this.atomic(async (db) => {
      const owner = await db.query(planOwnerQuery + (this.dbDialect === "sqlite" ? "" : " FOR UPDATE")).get(executionInboxId);
      if (owner?.status !== "claimed" || owner.claim_token !== claimToken || !await this.validHarnessHost("foreman",executionInboxId,db)) return;
      const row = await db.query<ForemanPlanRow>("SELECT * FROM foreman_plans WHERE execution_id=? AND status='executing'" + (this.dbDialect === "sqlite" ? "" : " FOR UPDATE")).get(executionInboxId);
      if (!row || row.entries === json(entries)) return;
      await db.query("UPDATE foreman_plans SET entries=? WHERE id=?").run(json(entries), row.id);
      const plan = { ...projectForemanPlan(row), entries };
      const metadata = parseJson(owner.metadata);
      return await this.appendEventWith(db, "foreman.plan.updated", { inboxId: row.id, plan, businessSystemId: metadata.business_system_id, projectId: metadata.project_id });
    });
    return updated;
  }

  async acceptForemanPlanReview(inboxId: string, claimToken: string, version: number) {
    const result = await this.db.query(`UPDATE foreman_plans SET review_token=NULL
      WHERE id=? AND version=? AND status='executing' AND execution_id=? AND review_token=?
      AND EXISTS (SELECT 1 FROM foreman_outbox WHERE id=? AND status='claimed' AND claim_token=?)`)
      .run(inboxId, version, inboxId, claimToken, inboxId, claimToken);
    return Boolean(result.changes);
  }

  async recoverForemanPlanApprovals() {
    // An approval persisted before the ACP process acknowledged it can still be delivered.
    const orphaned = await this.db.query<{id: string; version: number}>(`SELECT p.id,p.version FROM foreman_plans p
      JOIN foreman_outbox t ON t.id=p.id WHERE p.status='executing' AND p.review_token IS NOT NULL
      AND t.status NOT IN ('cancelled','paused','claimed','processing') AND p.execution_id=p.id`).all();
    for (const row of orphaned) {
      await this.executeForemanPlan(row.id, Number(row.version));
    }
  }

  async executeForemanPlan(inboxId: string, version: number) {
    return this.atomic(async (db) => {
      const owner = await db.query(planOwnerQuery + (this.dbDialect === "sqlite" ? "" : " FOR UPDATE")).get(inboxId);
      const row = await db.query<ForemanPlanRow>("SELECT * FROM foreman_plans WHERE id=?" + (this.dbDialect === "sqlite" ? "" : " FOR UPDATE")).get(inboxId);
      if (!owner || !row) return { code: 404 as const };
      const plan = projectForemanPlan(row);
      if (version !== plan.version || (plan.status !== "ready" && plan.status !== "executing")) return { code: 409 as const };
      const replay = plan.status === "executing";
      const live = Boolean(row.review_token && row.review_token === owner.claim_token && owner.status === "claimed");
      if (!replay && (owner.status === "paused" || owner.status === "cancelled")) return { code: 409 as const };
      const metadata = parseJson(owner.metadata);
      const conversation = conversationId(metadata);
      const session = conversation ? await db.query<Conversation>("SELECT * FROM foreman_conversations WHERE id=?" + (this.dbDialect === "sqlite" ? "" : " FOR UPDATE")).get(conversation) : null;
      const enabled = replay && (session ? Boolean(Number(session.plan_mode)) : await this.getForemanPlanMode(db));
      if (replay && (!row.review_token || row.execution_id !== inboxId || ["cancelled", "paused", "claimed", "processing"].includes(owner.status))) {
        return { code: 200 as const, plan, events: [] as Event[], enabled };
      }
      if (conversation && session?.status !== "active") return { code: 409 as const };
      const queued = live ? undefined : await this.insertForemanTalk(db, planExecutionInput(plan, metadata));
      if (queued) await this.inheritTalkAttachments(db, inboxId, queued.envelope.id);
      const retired: Event[] = [];
      if (queued && owner.status === "queued") {
        // The replacement owns execution. A disconnected source must leave the dispatch queue atomically.
        const at = this.timestamp();
        await db.query("UPDATE foreman_outbox SET status='done',completed_at=?,last_event_at=?,business_status='no_change',business_reason='plan_transferred',claim_token=NULL,claimed_at=NULL WHERE id=? AND status='queued'")
          .run(at, at, inboxId);
        await this.releaseForemanExecution(db, inboxId);
        const { text: _text, ...source } = this.envelopeFromRow(await db.query("SELECT * FROM foreman_outbox WHERE id=?").get(inboxId));
        retired.push(await this.appendEventWith(db, "foreman.message.completed", { ...source, inboxId, businessSystemId: metadata.business_system_id, projectId: metadata.project_id }));
      }
      plan.status = "executing";
      plan.nativeReview = false;
      plan.executionInboxId = queued?.envelope.id ?? inboxId;
      await db.query("UPDATE foreman_plans SET status='executing',review_token=?,execution_id=? WHERE id=?")
        .run(live ? row.review_token : null, queued?.envelope.id ?? inboxId, inboxId);
      if (!replay && conversation) await db.query("UPDATE foreman_conversations SET plan_mode=0 WHERE id=?").run(conversation);
      else if (!replay) await this.setPlatformRecord(foremanPlanModeKey, { enabled: false }, db);
      const events = [...(queued?.events ?? []), ...retired, ...(conversation ? [] : [await this.appendEventWith(db, "foreman.plan-mode.updated", { enabled })]),
        await this.appendEventWith(db, "foreman.plan.updated", { inboxId, plan, businessSystemId: metadata.business_system_id, projectId: metadata.project_id })];
      return { code: 200 as const, plan, enabled, queued, events };
    });
  }

  async clearForemanSessions(): Promise<number> {
    return this.atomic(async db => {
      await db.query("UPDATE business_sequences SET value=value WHERE name='foreman_outbox'").run();
      const boundary = await db.query<{ value: number }>("SELECT value FROM business_sequences WHERE name='foreman_outbox'").get();
      const cleared = await db.query(`UPDATE async_foreman_sessions SET source_inbox_id=NULL,profile_key=NULL,official_session_id=NULL
        WHERE (source_inbox_id IS NOT NULL OR official_session_id IS NOT NULL)
        AND NOT EXISTS (SELECT 1 FROM foreman_conversations c WHERE c.scope_key=async_foreman_sessions.scope_key)`).run();
      await this.setPlatformRecord("foreman_session_reset", { queueSeq: Number(boundary!.value) }, db);
      return Number(cleared.changes);
    });
  }

  async close(): Promise<void> { await this.db.close(); }

  private get dbDialect(): "sqlite" | "postgres" | "mysql" {
    const dialect = this.db.dialect;
    return dialect === "postgres" || dialect === "mysql" ? dialect : "sqlite";
  }
  private get triggerColumn(): string { return this.dbDialect === "mysql" ? "`trigger`" : "trigger"; }
}

/** Opens the Promise-only business repository from the asynchronous provider registry. */
export async function openAsyncBusinessStore(storage: AsyncStorageProviders, options: BusinessStoreOptions = {}): Promise<AsyncBusinessStore> {
  const { AsyncProviderStateDatabase } = await import("./state-database");
  return AsyncBusinessStore.open(AsyncProviderStateDatabase.from(storage.state), options);
}
