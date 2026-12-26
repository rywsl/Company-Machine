import { resourceTurnReply } from "./foreman-resource-reply";
import type { PlatformLocale } from "./platform-settings";
import { sqliteEventIndexes } from "./sqlite-event-log";
import { countRecentIngress } from "./ingress-policy";
import { addAttachment, attachmentKey } from "./foreman-attachments";
import { localProfileOverride } from "./platform-settings";
import { buildInClause } from "./sql";
import { assetTypeCondition, assetWindowQueries, deliveryWindowQuery, runUnitQuery, runWindowQueries, runWindowResult, type AssetFilter, type RunWindow } from "./web-windows";
import { callRegistration, verifyRegistration, originalReceipt, confirmExisting, sharedFileGrant, permittedInputFile, type RegistrationRow } from "./machine-call-receipt";
import { claimedCapability, policyChangeCard, pauseActiveUnits, readyAfterWait, resumePausedRun, resumePausedUnits, currentPermissionWait, retireOperatorWaits } from "./permission-wait";
import { answersForAttempt, pendingQuestion, questionAnswer, questionByInbox, questionCardInput, questionHistory, questionPayload,
  recoverMissingQuestionCards, resumeQuestion, returnedQuestions, type QuestionRow } from "./operator-question";
import type { ForemanQuestion } from "./foreman-mailbox";
import { insertSetupReview, planSetup, requireProjectRunScope, reservationKey, setupReviewOrigin, setupReviewQueued, setupReviewReceipt, setupReviewTask, type Reservation, type SetupRequest } from "./production-setup";
import { savedThinkingEffort } from "./thinking-capabilities";
import { excludeCancelledForemanSource, excludeCancelledForemanTalk } from "./foreman-talk-source";
import { inboxExpression } from "./foreman-history";
import { activeActionSql } from "./pending-actions";
import { availableForemanTurn, businessRecycleSchema } from "./business-recycle";
import { FactoryError } from "./legacy/errors";
import { registryRelease } from "./registry-run-route";
import { projectSecretConnectorUpdate } from "./project-secret-update";
import { cancelInboxCards, clearCancelledDisposition, cancelledForemanMessage, cancelledRetryContext, cancelledRetryFailure, cancelledRetryKey, cancelledRetrySignal, cancelledSource, foremanResultRun, retryCancelledAction, retryCancelledFault, retryCancelledInput, retryCancelledSignal, retryCancelledWait, retryResultContext, type CancelledRetrySource, type CancelledSourceRow, type RetryResultContext } from "./foreman-cancelled";
import { constants } from "bun:sqlite";
import { canResumeNetworkWait, fillHistoricalNetworkFeedback, historicalNetworkFeedback, historicalNetworkReplies, networkResumedEvent, resolveNetworkAction, resolveNetworkSignal, resumeNetworkWait, selectNetworkWaits, type NetworkWait } from "./operator-network-recovery";
import { cancelForemanActions, cancelForemanFaults, cancelForemanSignals, waitingActionInbox, requeueForemanSql, type WaitingActionInbox } from "./foreman-action-retry";
import { isPlatformNetworkRequest, operatorPermissionFeedbackQuery, pendingPermissionResponse, permissionFeedback, permissionTurnDisposition, permissionTurnSignals, readOperatorPermissionFeedback, returnedPermissionForResume, type OperatorPermissionFeedbackRow, type OperatorPermissionResponse, type OperatorPermissionResponseResult, type PermissionSignalRow } from "./operator-permission-feedback";
import { operatorBindingFaultReasons, operatorFaultEnvelopes, operatorFaultSchema, operatorFaultSignal, operatorFaultSignals, operatorFaultSource, recoverableOperatorFaults, verifiedOperatorFaults, type OperatorFaultDetails } from "./operator-faults";
import { checkFaultRetryBinding, checkRebuiltUnits, rebuildLink, rebuildOwner, rebuildPlan, rebuildReceipt, rebuildUnits, rebuildWrites, replayRisk, retryRisk,
  recordedUnitEffects, RunRebuildError, verifiedRebuild, type RebuildLink, type RebuildOwner, type RebuildSource, type RebuildUnit } from "./operator-run-rebuild";
import { hasMatchingOperatorFaultContract, insertOperatorFaultVerification, linkedVerifiedOperatorFaults, markOperatorFaultVerification, operatorFaultContract, operatorFaultVerificationSource, operatorFaultVerificationUnavailable, type OperatorFaultVerification } from "./operator-faults";
import { operatorSkillSchema } from "./operator-skills";
import { activeForemanPatrol, cancellablePatrolId, consumeExperienceChanges, duePatrol, experienceReviewStateKey,
  foremanPatrolCancelledEvent, foremanPatrolMessage, foremanPatrolScheduledEvent, foremanPatrolSchema, foremanPatrolSkippedEvent, foremanPatrolWork,
  futurePatrolStart, initialPatrolSchedule, insertPatrolCancellation, lastSkippedExperienceReview, legacyExperienceReviewOccurrence,
  parsePatrolOccurrenceId, patrolCancellation, patrolCancellationReceipt, patrolInterval, patrolOccurrence, pendingExperienceReview,
  foremanPatrolEnabled, isForemanPatrolKind, patrolTurnPaused, queuedSystemTurns, readPatrolSchedule, scheduledPatrols, upcomingPatrolCancellations, type PatrolCancellationRow } from "./operator-experience-review";
import { recoverableOperatorFaultParams, retryFaultedUnit, unitFaultDetails } from "./operator-faults";
import { executionFaultInbox, executionFaultReason, recordExecutionFault, type ExecutionFault } from "./operator-faults";
import { checkFollowupEffects, faultTurnOutcome, faultVerificationStarted, followupEvidence, unattendedFaults, verifiedFaultEnvelope, type UnattendedFault } from "./operator-faults";
import { retryAncestors, verifiedRetryAncestors, type RetryAncestor } from "./operator-faults";
import { cancelFaultExternalWaitRecord, cancellableFaultExternalWait, faultExternalAction, faultExternalWake, faultFollowUpOwner,
  isSameFaultExternalWait, parseFaultExternalWait, wakeDigest, type CancellableFaultExternalWait,
  type FaultExternalAction, type FaultExternalWait, type FaultExternalWaitCancellation } from "./operator-faults";
import { operatorCredentialKey } from "./operator-credential-delegation";
import { operatorCredentialWait, wakeCredentialDiagnosis } from "./harness-credential-card";
import { cancelOperatorCredentialCards } from "./operator-faults";
import { browserAuthorizationSchema } from "./browser-authorization";
import { operatorLoginTicket, type OperatorLogin } from "./operator-browser-login";
import { cancelledLoginWait } from "./operator-login-cancel";
import { businessResourceGrantSchema, businessResourceSource, resourceWaitReady, type BusinessResourceBinding, type BusinessResourceWait } from "./business-resource-grants";
import { browserTicketForWait, completedBrowserTurn, ordinaryBrowserWait, ordinaryLoginState, resumedBrowserOutcome,
  waitingForBrowser, type BrowserTicketForWait, operatorResourceProof, operatorResourceRequest, operatorResourceWait, rebuiltResourceOutcome, rebuiltTurn, resourceWaitFence, finishNonResourceSignals,
  resourceTurnOutcome, resumeResourceWait, type RebuiltTurn, type ResourceProof, type ResourceWait } from "./operator-resource-proof";
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { ManagedDatabase } from "./sqlite";
import { fenceLocalWrites, type StateDatabase } from "./state-database";
import { artifactHistory, freezeRunHistory, machineProductHistory, productionHistorySchema, type CapturedUnit } from "./production-lineage";
import { assertPublicationResources, checkPublicationAuthority, localCatalog, previousPublication, publicationAuthority, localPublication, localRunPublication, publishedUnit, publicationWrites, type PublicationRequest } from "./production-releases";
import { readReleaseInputs, recordReleaseInputs, releaseInputDigest } from "./production-releases";
import { graphOwnerParams, graphOwnerQuery, pendingProduction, priorScriptKey, scriptRevision, scriptTarget, type ScriptGuard, type GraphGuard } from "./production-coordination";
import { acceptsConversation, activeConversation, conversationId, conversationKey, excludeConversationCards, foremanSessionsSchema, foremanSessionIndex, pendingConversationScope, retiredQuestion, reviewScope, syncConversationAvailable, type Conversation } from "./foreman-sessions";
import { clearNativeReview, foremanPlanModeKey, foremanPlanScope, foremanQuestionScope, parseForemanDecision, foremanPlansSchema, nextForemanPlan, planExecutionInput, planOwnerQuery, projectForemanPlan, type ForemanPlanRow, type ForemanPlanPatch, type ForemanPlanEntry, type ForemanDecision, type ForemanDecisionStatus } from "./foreman-plans";
import { authoredMachineStateSchema } from "./authored-machine-state";
import { boundBrowser, insertReview, pendingExecution, pendingReview, pendingUnitCalls, recoveryHolds, recoveryReview, unitRecoveryHold, type RecoveryCall } from "./unit-recovery";
import { machineDevelopmentSchema } from "./machine-development-types";
import { factoryLinkFromRow, factoryLinkProblem, factoryLinksQuery, factoryLinksSchema, lockedFactoryLinksQueries, type FactoryLink, type FactoryLinkMutation, type FactoryLinkRow } from "./factory-links";
import { runningUnitActivityProjects, unitActivityChangedEvent } from "./factory-workarea-counts";
import { businessRunInputs, preserveBusinessRunParameters } from "./business-run-parameters";
import { restoreDeliveryHistory } from "./production-history";
import { deliveryAvailable, evaluateDelivery, externalInputs, freezeProduction, frozenProduction, productionDeliverySchema, productionInputs, productPortId, productReceiptInsert, productReceiptValues, requireProductionMachines, selectArtifactGate, selectFrozen, selectProducts, selectSources, type FrozenRow, type ProductRow, type SourceRow, type ProductionReceipt } from "./production-delivery";
import { architectureGraph, architectureInputGraph, containsProductionArchitecture, readBusinessArchitecture, validateBusinessArchitecture, type BusinessArchitecture } from "./production-architecture";
import { factoryInputAssetsQuery, factoryInputCandidates, factoryRunInputSchema, insertRunUpstreamInput, rawFactoryInputs, rawInputUnavailable, runInputFileFromRow, selectFactoryInputOutputs, selectLocalInputAssets, selectLocalInputOutputs, selectRunUpstreamInput, selectRunUpstreamInputFiles, upstreamInputUnavailable, type FactoryInputAccess, type FactoryInputAssetRow, type FactoryInputOutputRow, type FactoryInputSelection, type RunInputFileRow, type RunMaterialReference } from "./factory-run-inputs";
import { foremanExperienceSchema } from "./foreman-experience";
import { factoryHistory, factoryJoinDecision, insertJoinClaim, releaseJoinWaits, selectFactoryPlan, selectJoinClaim,
  selectJoinSources, selectTargetContinuations, type FactoryAdmission, type FactoryJoin, type FactoryJoinClaim, type FactoryStateRow } from "./factory-run";
import { factoryRunContinuation, factoryRunDispatchEvent, factoryRunPlan, factoryRunSchema, factoryTargetUnavailable, insertFactoryRunContinuation, runAcceptanceFailure, selectFactoryRunContinuation, selectFactoryRunEdges, selectPendingFactoryRunContinuations, updateFactoryRunContinuation, type FactoryRunContinuationRow, type FactoryRunEdge, type FactoryRunRequest } from "./factory-run";
import { assertIdentifier, insertIgnore, upsert } from "./sql";
import { randomUuid, SystemClock, type Clock } from "./legacy/foundation";
import { hasTable, tableColumns } from "./legacy/schema";
import type { OperatorBinding, OperatorBindingFailure, OperatorConfigurationTask } from "./operator-binding";
import { dispatchBindingEvidence } from "./operator-dispatch-evidence";
import { activeForemanProfileKey } from "./harness-verification";
import type { UnitRunOwner } from "./unit-run-owner";
import { businessGraphMaterialIdentity, businessGraphSampleLimit, businessGraphSampleRefs, businessGraphSampleRows, mergeBusinessGraphInputs, runBusinessGraphShadow, type BusinessGraphInputChange, type BusinessGraphShadowReport } from "./business-graph-shadow";
import { activeGraphReleaseId, architectureRelease, graphBaseline, graphEditorSnapshot, graphPublicationChecks, graphRevision, insertArchitectureRelease, matchesArchitecture, type PublishedGraph } from "./business-graph-authority";
import { claimOfflineGraphPlan, graphShadowDeclarations, prepareOfflineGraphPlan, type OfflineGraphEvidence, type OfflineGraphPlan, type ShadowOperatorCase } from "./business-graph-harness-shadow";
import { resolveOperatorBinding } from "./operator-binding";
import { repositoryReference, repositorySourcesToRemove } from "./project-sources";
import { authoredProjectPublication, authoredProjectSourceReceipt, type AuthoredProjectPublication, type AuthoredProjectSnapshot } from "./authored-project-source";
import type {
  Artifact,
  ActionReceipt,
  ActionReceiptOutcome,
  ActionRequest,
  ActionRequestStatus,
  BusinessSystem,
  BusinessConversion,
  BusinessRun,
  BusinessUnit,
  Event,
  ForemanEnvelope,
  HarnessProfile,
  MachineAttempt,
  Project,
  ProjectSource,
  ProjectUpdate,
  SecretRequest,
  TalkMessage,
  UnitRun,
  OperatorSignal,
  OperatorSignalKind,
  OperatorSignalSeverity,
} from "./models";
import { isMachineProducerProof, sameMachineProducerProof, type MachineProducerProof } from "./machine-provenance";
import { businessSystemDisabled, businessSystemHidden, callableMachineUnit } from "./models";
import { validateOperatorSandboxGrant } from "./runtime-revisions";
import { humanActionClaimTimeoutSeconds, humanActionCardTtlSeconds, redactHumanActionText, type HumanActionCard, type HumanActionCardKind } from "./human-action-cards";
import { businessConversionIdentity as conversionIdentity, conversionRowsById, planConversionUpgrade, sqliteConversionsNeedUpgrade, uniqueConversionIndex, type ConversionIdentityRow } from "./business-conversions";
import { ensureRegistryRunIndexes, latestForemanReply, sqliteBusinessIndexes, sqliteForemanHistoryIndexes } from "./sqlite-business-indexes";

export const BUSINESS_RECORD_SCHEMA = "mao.business-record/1";

const defaultFactoryDatabase = () => process.env.FACTORY_DB_PATH ?? join(process.env.FACTORY_ROOT ?? ".factory", "factory.db");
const defaultContextTokens = (role: string): number => role === "foreman" ? 500_000 : 256_000;
const json = (value: unknown) => JSON.stringify(value ?? {});
const secretField = /(secret|token|password|api[_-]?key|authorization|cookie|local[_-]?folder|host[_-]?path)/i;
const secretText = /(api[_-]?key|secret|token|password|authorization|cookie)\s*[:=]\s*\S+/gi;
function redactStoredValue(value: unknown, key = ""): unknown {
  if (secretField.test(key)) return "[REDACTED]";
  if (typeof value === "string") return value.replace(secretText, (match) => `${match.split(/[:=]/, 1)[0]}=[REDACTED]`);
  if (Array.isArray(value)) return value.map((item) => redactStoredValue(item));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, redactStoredValue(item, name)]));
  return value;
}
const parseJson = (value: unknown): Record<string, unknown> => {
  if (typeof value !== "string" || value.length === 0) return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
};
const parseList = (value: unknown): string[] => {
  if (typeof value !== "string") return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
};

type GraphReleaseRow = { id: string; graph: string; base_graph: string; base_release_id: string | null; created_at: string; published_at: string | null; shadow_report?: string | null; offline_shadow?: string | null };
type GraphReleaseAction =
  | { kind: "draft"; expectedRevision?: unknown; graph: Record<string, unknown>; offlineSamples?: ShadowOperatorCase[] }
  | { kind: "apply"; guard?:GraphGuard; expectedRevision?: unknown; graph: Record<string, unknown>; updatedBy: unknown; publicGraph: unknown }
  | { kind: "publish"; id: string; expectedRevision?: unknown; expectedInputChanges?: BusinessGraphInputChange[]; request?: PublicationRequest }
  | { kind: "rollback"; guard?:GraphGuard; expectedRevision?: unknown; id: string; request?: PublicationRequest };

const graphRelease = (row: GraphReleaseRow) => ({
  id: row.id, graph: parseJson(row.graph), baseReleaseId: row.base_release_id,
  baseRevision: graphRevision(row.base_release_id, row.base_graph),
  status: row.published_at ? "published" as const : "draft" as const, createdAt: row.created_at, publishedAt: row.published_at,
  ...(row.shadow_report ? { shadow: JSON.parse(row.shadow_report) as BusinessGraphShadowReport } : {}),
  ...(row.offline_shadow ? { offlineShadow: JSON.parse(row.offline_shadow) as OfflineGraphEvidence } : {}),
});

function elapsedMilliseconds(start: string, end: string): number {
  const startMs = Date.parse(start);
  const endMs = Date.parse(end);
  return Number.isFinite(startMs) && Number.isFinite(endMs) ? Math.max(0, endMs - startMs) : 0;
}

function mergedConversionStatus(current: BusinessConversion["status"], incoming: BusinessConversion["status"]): BusinessConversion["status"] {
  const rank: Record<BusinessConversion["status"], number> = { planned: 0, running: 1, failed: 2, completed: 3 };
  return rank[incoming] > rank[current] ? incoming : current;
}

export interface IntakeInput {
  name?: string;
  project_name?: string;
  requirements?: string;
  business_system_id?: string;
  repo_url?: string;
  uploaded_file_refs?: string[];
  files?: Array<{ name?: string; ref?: string; digest?: string }>;
  local_folder?: string;
  portable_sources?: Array<{ kind: ProjectSource["kind"]; ref?: string; metadata?: Record<string, unknown> }>;
  skip_default_units?: boolean;
  metadata?: Record<string, unknown>;
  secret_requests?: Array<{ name: string; metadata?: Record<string, unknown> }>;
}

export type OperatorSignalInput = Omit<OperatorSignal, "id" | "status" | "createdAt"> & { browserAuthorization?: OperatorLogin; execution?: ExecutionFault };

type BusinessRunEdge = { source: string; target: string };
export type ArtifactFileGrant = { artifactId: string; position: number; digest: string; size: number };
export type IngressAuthKind = "bearer" | "hmac-sha256";
export type IngressRequestStatus = "received" | "authenticated" | "materializing" | "queued" | "running" | "completed" | "failed" | "duplicate" | "rejected" | "cancelled";
export interface IngressRoute {
  id: string; businessSystemId: string; projectId: string; route: string; sourceKind: string;
  targetLine?: string; inputPort?: string; authKind: IngressAuthKind; secretRef: string; authHeader?: string;
  bodyLimit: number; rateLimit: number; replayWindowSeconds: number; enabled: boolean;
  createdAt: string; updatedAt: string;
}
export type IngressTargetBinding = { route: string; line?: string; inputPort?: string; kernel?: Record<string, unknown> };
export interface IngressRequest {
  id: string; routeId: string; businessSystemId: string; projectId: string; externalId?: string;
  idempotencyKey?: string; status: IngressRequestStatus; materialRef?: string; runId?: string;
  contentType?: string; bodyDigest?: string; bodySize: number; error?: string; targetBinding?: IngressTargetBinding;
  receivedAt: string; updatedAt: string;
}
type BusinessAssetCursor = { source: "business"; createdAt: string; id: string };
type LegacyAssetCursor = { source: "legacy"; createdAt: string; rowId: string };
export type AssetCursor = BusinessAssetCursor | LegacyAssetCursor;
type LegacyAssetRow = { id: string; document: string; created_at: string; by_actor: string; row_id: string };
type LegacyBridgeRow = { seq: number; id: string; kind: string; at: string; data: string; job_id?: string | null; run_id?: string | null };

const visibleActionCard = `NOT EXISTS (
  SELECT 1 FROM business_recycle_bin AS recycle WHERE recycle.business_system_id=human_action_cards.business_system_id
) AND NOT EXISTS (
  SELECT 1 FROM projects AS project JOIN business_recycle_bin AS recycle ON recycle.business_system_id=project.business_system_id
  WHERE project.id=human_action_cards.project_id
)`;

const visibleDelivery = `NOT EXISTS (
  SELECT 1 FROM delivery_webhooks AS webhook JOIN business_recycle_bin AS recycle ON recycle.business_system_id=webhook.business_system_id
  WHERE webhook.id=deliveries.subscription_id
)`;
const dueDelivery = `((status='queued' AND (next_attempt_at IS NULL OR next_attempt_at<=?))
  OR (status='delivering' AND (claim_until IS NULL OR claim_until<=?)))`;

export class SqliteStore {
  private connection:StateDatabase;
  get db(){return this.connection;}
  private writable?:()=>boolean;
  fenceWrites(writable:()=>boolean){
    if(this.writable)throw new Error("Writer authority is already bound");
    this.writable=writable;
    this.connection=fenceLocalWrites(this.connection,writable);
  }
  readonly legacy?: StateDatabase;
  private readonly bridgeLegacy: boolean;
  private readonly deliveryWriters = new Set<(event: Event) => void>();

  readonly clock: Clock;
  readonly uuid: () => string;

  constructor(
    readonly dbPath = process.env.BUSINESS_DB_PATH ?? defaultFactoryDatabase(),
    readonly legacyPath = defaultFactoryDatabase(),
    options: { clock?: Clock; uuid?: () => string; database?: StateDatabase } = {},
  ) {
    this.clock = options.clock ?? new SystemClock();
    this.uuid = options.uuid ?? randomUuid;
    if (options.database) this.connection = options.database;
    else {
      if (dbPath !== ":memory:") mkdirSync(dirname(dbPath), { recursive: true });
      this.connection = new ManagedDatabase(dbPath, { create: true });
      this.db.exec("PRAGMA busy_timeout = 5000");
      this.db.exec("PRAGMA journal_mode = WAL");
    }
    // Commit local schema creation and backfills as one WAL write. Retain provider-owned boundaries.
    if (!options.database && dbPath!==":memory:") {
      try { this.db.transaction(()=>this.init()).immediate(); }
      catch (error) { this.db.close(); throw error; }
    } else this.init();
    this.bridgeLegacy = dbPath === legacyPath && /factory\.db$/i.test(dbPath.replaceAll("\\", "/"));
    if (dbPath === legacyPath) return;
    try {
      const uri = pathToFileURL(legacyPath);
      uri.searchParams.set("immutable", "1");
      this.legacy = new ManagedDatabase(uri.href, constants.SQLITE_OPEN_READONLY | constants.SQLITE_OPEN_URI);
    } catch {
      // A missing legacy database is normal for a new installation.
    }
  }

  timestamp(): string { return this.clock.now().toISOString(); }

  init() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS business_systems (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT, status TEXT NOT NULL,
        metadata TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      ${factoryLinksSchema}
      ${businessRecycleSchema}
      ${foremanPlansSchema}
      ${foremanSessionsSchema}
      ${productionHistorySchema}
      ${browserAuthorizationSchema}
      ${businessResourceGrantSchema}
      CREATE TABLE IF NOT EXISTS business_graph_releases (
        id TEXT PRIMARY KEY, business_system_id TEXT NOT NULL, graph TEXT NOT NULL,
        base_graph TEXT NOT NULL, base_release_id TEXT, created_at TEXT NOT NULL, published_at TEXT
      );
      CREATE INDEX IF NOT EXISTS async_graph_release_system ON business_graph_releases(business_system_id,created_at,id);
      ${graphShadowDeclarations};
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY, business_system_id TEXT, name TEXT NOT NULL,
        metadata TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS project_sources (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL, kind TEXT NOT NULL,
        repo_url TEXT, file_ref TEXT, local_folder TEXT, metadata TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS intake_uploads (digest TEXT PRIMARY KEY, size INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS artifacts (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL, source_id TEXT, kind TEXT NOT NULL,
        ref TEXT NOT NULL, metadata TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS artifact_file_grants (
        artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
        position INTEGER NOT NULL, digest TEXT NOT NULL, size INTEGER NOT NULL,
        PRIMARY KEY (artifact_id, position)
      );
      CREATE TABLE IF NOT EXISTS secret_requests (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL, name TEXT NOT NULL, vault_ref TEXT NOT NULL,
        status TEXT NOT NULL, metadata TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS secret_audit (
        id TEXT PRIMARY KEY, request_id TEXT NOT NULL, action TEXT NOT NULL,
        unit_run_id TEXT, actor TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS secret_audit_request ON secret_audit(request_id, created_at, id);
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
      CREATE TABLE IF NOT EXISTS harness_profiles (
        id TEXT PRIMARY KEY, runtime TEXT NOT NULL, role TEXT NOT NULL, interface_type TEXT NOT NULL DEFAULT 'openai', base_url TEXT NOT NULL,
        model TEXT NOT NULL, mode TEXT NOT NULL, execution_mode TEXT, image TEXT, image_origin TEXT, network TEXT, harness_access TEXT NOT NULL DEFAULT 'standard', secret_ref TEXT,
        verification TEXT NOT NULL DEFAULT '{}', updated_at TEXT NOT NULL,
        thinking_effort TEXT NOT NULL DEFAULT '', context_tokens INTEGER NOT NULL DEFAULT 256000,
        session_budget_usd REAL NOT NULL DEFAULT 1, daily_budget_usd REAL NOT NULL DEFAULT 10,
        max_turns INTEGER NOT NULL DEFAULT 20
      );
      CREATE TABLE IF NOT EXISTS business_events (
        seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, type TEXT NOT NULL,
        data TEXT NOT NULL, created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS business_sequences (
        name TEXT PRIMARY KEY, value INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS platform_kv (
        key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS legacy_event_bridge (
        source_key TEXT NOT NULL, legacy_seq INTEGER NOT NULL, legacy_id TEXT NOT NULL,
        business_seq INTEGER NOT NULL, bridged_at TEXT NOT NULL,
        PRIMARY KEY (source_key, legacy_seq), UNIQUE (source_key, legacy_id)
      );
      CREATE TABLE IF NOT EXISTS business_talk_messages (
        id TEXT PRIMARY KEY, role TEXT NOT NULL, body TEXT NOT NULL, metadata TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS foreman_outbox (
        id TEXT PRIMARY KEY, message_id TEXT NOT NULL, text TEXT NOT NULL,
        status TEXT NOT NULL, created_at TEXT NOT NULL, queued_at TEXT, claimed_at TEXT,
        started_at TEXT, last_event_at TEXT, completed_at TEXT, elapsed_ms INTEGER,
        business_status TEXT NOT NULL DEFAULT 'not_started', business_reason TEXT, queue_seq INTEGER, runtime_block TEXT
      );
      CREATE TABLE IF NOT EXISTS operator_foreman_signals (
        attempt INTEGER,
        id TEXT PRIMARY KEY, run_id TEXT NOT NULL, unit_run_id TEXT NOT NULL, unit_id TEXT NOT NULL,
        business_system_id TEXT NOT NULL, project_id TEXT, kind TEXT NOT NULL, severity TEXT NOT NULL,
        summary TEXT NOT NULL, detail TEXT, required_resource TEXT, requested_action TEXT,
        permission_request TEXT, refs TEXT NOT NULL DEFAULT '[]', source TEXT NOT NULL, requires_action INTEGER NOT NULL DEFAULT 0,
        dedupe_key TEXT NOT NULL UNIQUE, status TEXT NOT NULL DEFAULT 'queued', foreman_inbox_id TEXT,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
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
      -- The legacy factory database already owns foreman_sessions with a
      -- different schema. Keep that table available to the legacy status and
      -- retention readers and store Bun Foreman resume cursors separately.
      CREATE TABLE IF NOT EXISTS business_foreman_sessions (
        profile_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, source_inbox_id TEXT
      );
      CREATE TABLE IF NOT EXISTS unit_secret_requests (
        unit_run_id TEXT NOT NULL, request_id TEXT NOT NULL, PRIMARY KEY (unit_run_id, request_id)
      );
      CREATE INDEX IF NOT EXISTS unit_secret_by_request ON unit_secret_requests(request_id);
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
      CREATE TABLE IF NOT EXISTS business_runs (
        id TEXT PRIMARY KEY, business_system_id TEXT NOT NULL, status TEXT NOT NULL,
        trigger TEXT NOT NULL, metadata TEXT NOT NULL DEFAULT '{}', external_id TEXT,
        idempotency_key TEXT,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      -- Business run identity indexes are created after additive migrations below.
      CREATE TABLE IF NOT EXISTS business_run_dispatch (run_id TEXT PRIMARY KEY);
      ${factoryRunSchema}
      CREATE TABLE IF NOT EXISTS business_run_graphs (run_id TEXT PRIMARY KEY, edges TEXT NOT NULL, nodes TEXT, edges_indexed INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS business_run_edges (
        run_id TEXT NOT NULL, source_id TEXT NOT NULL, target_id TEXT NOT NULL, position INTEGER NOT NULL,
        PRIMARY KEY (run_id, source_id, target_id)
      );
      CREATE INDEX IF NOT EXISTS business_run_edge_predecessors ON business_run_edges(run_id, target_id, position);
      CREATE TABLE IF NOT EXISTS unit_runs (
        id TEXT PRIMARY KEY, run_id TEXT NOT NULL, unit_id TEXT NOT NULL,
        status TEXT NOT NULL, attempt INTEGER NOT NULL DEFAULT 1, session_id TEXT, inputs TEXT NOT NULL DEFAULT '[]',
        outputs TEXT NOT NULL DEFAULT '[]', error TEXT, production_contract TEXT, production_receipt TEXT, created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL, UNIQUE(run_id, unit_id)
      );
      CREATE TABLE IF NOT EXISTS machine_attempts (
        unit_run_id TEXT PRIMARY KEY REFERENCES unit_runs(id), attempt INTEGER NOT NULL,
        session_id TEXT NOT NULL, owner_token TEXT, status TEXT NOT NULL, error TEXT,
        started_at TEXT NOT NULL, finished_at TEXT
      );
      ${operatorFaultSchema}
      ${productionDeliverySchema}
      ${operatorSkillSchema}
      ${foremanPatrolSchema}
      CREATE TABLE IF NOT EXISTS operator_binding_snapshots (
        unit_run_id VARCHAR(191) NOT NULL, attempt INTEGER NOT NULL, binding TEXT NOT NULL,
        PRIMARY KEY (unit_run_id,attempt)
      );
      CREATE TABLE IF NOT EXISTS unit_run_owners (
        unit_run_id TEXT PRIMARY KEY REFERENCES unit_runs(id), token TEXT NOT NULL, scope TEXT, pid INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS unit_run_owners_scope ON unit_run_owners(scope);
      CREATE TABLE IF NOT EXISTS business_conversions (
        id TEXT PRIMARY KEY, business_system_id TEXT NOT NULL, kind TEXT NOT NULL,
        summary TEXT NOT NULL, status TEXT NOT NULL, inputs TEXT NOT NULL DEFAULT '[]',
        outputs TEXT NOT NULL DEFAULT '[]', producer TEXT, metadata TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL, identity_digest VARCHAR(64)
      );
      CREATE TABLE IF NOT EXISTS ingress_routes (
        id TEXT PRIMARY KEY, business_system_id TEXT NOT NULL, project_id TEXT NOT NULL,
        route TEXT NOT NULL, source_kind TEXT NOT NULL, target_line TEXT,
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
        body_digest TEXT, body_size INTEGER NOT NULL DEFAULT 0, error TEXT,
        received_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        UNIQUE(route_id, idempotency_key), UNIQUE(route_id, external_id)
      );
      CREATE TABLE IF NOT EXISTS ingress_replays (
        route_id TEXT NOT NULL, nonce TEXT NOT NULL, observed_at TEXT NOT NULL,
        PRIMARY KEY(route_id, nonce)
      );
      CREATE INDEX IF NOT EXISTS ingress_requests_system ON ingress_requests(business_system_id, received_at, id);
      CREATE INDEX IF NOT EXISTS ingress_route_window ON ingress_requests(route_id, received_at);
      CREATE INDEX IF NOT EXISTS ingress_requests_status ON ingress_requests(status, updated_at);
      CREATE INDEX IF NOT EXISTS business_talk_messages_created ON business_talk_messages(created_at, id);
      CREATE INDEX IF NOT EXISTS business_talk_foreman_reply ON business_talk_messages (role, created_at, id);
      CREATE INDEX IF NOT EXISTS projects_system_created ON projects(business_system_id, created_at, id);
      CREATE INDEX IF NOT EXISTS project_sources_project_created ON project_sources(project_id, created_at, id);
      CREATE INDEX IF NOT EXISTS secret_requests_project_created ON secret_requests(project_id, created_at, id);
      CREATE INDEX IF NOT EXISTS artifacts_project_created ON artifacts(project_id, created_at, id);
      CREATE INDEX IF NOT EXISTS artifacts_created ON artifacts(created_at, id);
      CREATE INDEX IF NOT EXISTS artifacts_ref_created ON artifacts(ref, created_at DESC, id DESC);
      CREATE INDEX IF NOT EXISTS secret_requests_project ON secret_requests(project_id, created_at);
      CREATE INDEX IF NOT EXISTS foreman_outbox_status ON foreman_outbox(status, created_at, id);
      CREATE INDEX IF NOT EXISTS foreman_outbox_message ON foreman_outbox(message_id);
      CREATE INDEX IF NOT EXISTS operator_foreman_signals_unit ON operator_foreman_signals(unit_run_id, created_at, id);
      CREATE INDEX IF NOT EXISTS action_requests_status ON action_requests(status, created_at, id);
      CREATE INDEX IF NOT EXISTS action_requests_unit ON action_requests(unit_run_id, updated_at, id);
      CREATE INDEX IF NOT EXISTS business_units_system ON business_units(business_system_id, kind, created_at, id);
      CREATE INDEX IF NOT EXISTS business_runs_system ON business_runs(business_system_id, created_at, id);
      CREATE INDEX IF NOT EXISTS unit_runs_run ON unit_runs(run_id, status, created_at, id);
      CREATE INDEX IF NOT EXISTS unit_runs_history ON unit_runs(run_id, created_at, id);
      CREATE INDEX IF NOT EXISTS unit_runs_activity ON unit_runs(status, run_id, unit_id);
      CREATE INDEX IF NOT EXISTS business_conversions_system ON business_conversions(business_system_id, created_at, id);
      CREATE INDEX IF NOT EXISTS ingress_routes_system ON ingress_routes(business_system_id, route, id);
    `);
    this.db.exec(factoryRunInputSchema);
    if ((this.db.dialect ?? "sqlite") === "sqlite") {
      for (const statement of sqliteEventIndexes) this.db.exec(statement);
    }
    this.db.exec(foremanExperienceSchema);
    this.db.query(this.ignoreInsert("INSERT OR IGNORE INTO business_sequences(name,value) VALUES (?,?)"))
      .run("foreman_outbox", 0);
    this.db.query(this.ignoreInsert("INSERT OR IGNORE INTO business_sequences(name,value) VALUES (?,?)"))
      .run("factory_links", 0);
    const eventMax = Number(this.db.query<{ value: number }>("SELECT COALESCE(MAX(seq),0) AS value FROM business_events").get()?.value ?? 0);
    this.db.query(this.ignoreInsert("INSERT OR IGNORE INTO business_sequences(name,value) VALUES (?,?)"))
      .run("business_events", eventMax);
    this.db.query("UPDATE business_sequences SET value=? WHERE name=? AND value<?")
      .run(eventMax, "business_events", eventMax);
    this.addColumnIfMissing("business_conversions", "identity_digest", "VARCHAR(64)");
    const sqlite = (this.db.dialect ?? "sqlite") === "sqlite";
    if (!sqlite || this.db.query(sqliteConversionsNeedUpgrade).get()) {
      this.db.transaction(() => {
        const { duplicates, updates } = planConversionUpgrade(this.db.query<ConversionIdentityRow>(conversionRowsById).all());
        for (const id of duplicates) this.db.query("DELETE FROM business_conversions WHERE id=?").run(id);
        for (const { id, digest } of updates) this.db.query("UPDATE business_conversions SET identity_digest=? WHERE id=?").run(digest, id);
        this.db.exec(uniqueConversionIndex);
      }).immediate();
    }
    this.addColumnIfMissing("harness_profiles", "thinking_effort", "TEXT NOT NULL DEFAULT ''");
    this.addColumnIfMissing("business_units", "profile_id", "TEXT");
    const hadContextTokens = tableColumns(this.db, "harness_profiles").has("context_tokens");
    this.addColumnIfMissing("harness_profiles", "context_tokens", "INTEGER NOT NULL DEFAULT 256000");
    if (!hadContextTokens) this.db.query("UPDATE harness_profiles SET context_tokens=500000 WHERE role='foreman'").run();
    this.addColumnIfMissing("harness_profiles", "session_budget_usd", "REAL NOT NULL DEFAULT 1");
    this.addColumnIfMissing("harness_profiles", "daily_budget_usd", "REAL NOT NULL DEFAULT 10");
    this.addColumnIfMissing("harness_profiles", "max_turns", "INTEGER NOT NULL DEFAULT 20");
    this.addColumnIfMissing("harness_profiles", "execution_mode", "TEXT");
    this.addColumnIfMissing("harness_profiles", "image_origin", "TEXT");
    this.addColumnIfMissing("harness_profiles", "interface_type", "TEXT NOT NULL DEFAULT 'openai'");
    this.addColumnIfMissing("harness_profiles", "harness_access", "TEXT NOT NULL DEFAULT 'standard'");
    const harnessColumns = tableColumns(this.db, "harness_profiles");
    if (["session_timeout_s", "max_attempts", "backoff_s"].some((column) => harnessColumns.has(column))) {
      this.db.transaction(() => {
        this.db.exec("ALTER TABLE harness_profiles RENAME TO harness_profiles_legacy");
        this.db.exec(`CREATE TABLE harness_profiles (
          id TEXT PRIMARY KEY, runtime TEXT NOT NULL, role TEXT NOT NULL, interface_type TEXT NOT NULL DEFAULT 'openai', base_url TEXT NOT NULL,
          model TEXT NOT NULL, mode TEXT NOT NULL, execution_mode TEXT, image TEXT, image_origin TEXT, network TEXT, harness_access TEXT NOT NULL DEFAULT 'standard', secret_ref TEXT,
          verification TEXT NOT NULL DEFAULT '{}', updated_at TEXT NOT NULL,
          thinking_effort TEXT NOT NULL DEFAULT '', context_tokens INTEGER NOT NULL DEFAULT 256000,
          session_budget_usd REAL NOT NULL DEFAULT 1, daily_budget_usd REAL NOT NULL DEFAULT 10,
          max_turns INTEGER NOT NULL DEFAULT 20
        )`);
        this.db.exec(`INSERT INTO harness_profiles (id,runtime,role,interface_type,base_url,model,mode,execution_mode,image,image_origin,network,harness_access,secret_ref,verification,updated_at,thinking_effort,context_tokens,session_budget_usd,daily_budget_usd,max_turns)
          SELECT id,runtime,role,interface_type,base_url,model,mode,execution_mode,image,image_origin,network,'standard',secret_ref,verification,updated_at,thinking_effort,context_tokens,session_budget_usd,daily_budget_usd,max_turns
          FROM harness_profiles_legacy`);
        this.db.exec("DROP TABLE harness_profiles_legacy");
      }).immediate();
    }
    this.db.query("UPDATE harness_profiles SET interface_type='anthropic' WHERE (runtime='claude-code' OR runtime LIKE '%claude%') AND (interface_type IS NULL OR interface_type='openai')").run();
    this.db.query("UPDATE harness_profiles SET interface_type='gemini' WHERE (runtime='antigravity-cli' OR runtime LIKE '%gemini%') AND (interface_type IS NULL OR interface_type='openai')").run();
    this.db.query("UPDATE harness_profiles SET execution_mode=CASE WHEN role='foreman' THEN 'trusted_container' ELSE 'native_host' END WHERE execution_mode IS NULL").run();
    this.addColumnIfMissing("business_run_graphs", "edges_indexed", "INTEGER NOT NULL DEFAULT 0");
    this.addColumnIfMissing("business_run_graphs", "nodes", "TEXT");
    this.addColumnIfMissing("business_graph_releases", "shadow_report", "TEXT");
    this.addColumnIfMissing("business_graph_releases", "offline_shadow", "TEXT");
    this.addColumnIfMissing("business_runs", "external_id", "TEXT");
    this.addColumnIfMissing("business_runs", "idempotency_key", "TEXT");
    this.db.exec("CREATE UNIQUE INDEX IF NOT EXISTS business_runs_external_id ON business_runs(business_system_id, external_id)");
    this.db.exec("CREATE UNIQUE INDEX IF NOT EXISTS business_runs_idempotency_key ON business_runs(business_system_id, idempotency_key)");
    this.addColumnIfMissing("machine_attempts", "owner_token", "TEXT");
    this.addColumnIfMissing("unit_runs", "waiting_foreman_id", "TEXT");
    this.addColumnIfMissing("unit_runs", "attempt", "INTEGER NOT NULL DEFAULT 1");
    this.addColumnIfMissing("unit_runs", "accepted_output_contract", "TEXT");
    const upgradingDelivery = !tableColumns(this.db, "unit_runs").has("production_contract");
    this.addColumnIfMissing("unit_runs", "production_contract", "TEXT");
    this.addColumnIfMissing("unit_runs", "production_receipt", "TEXT");
    this.addColumnIfMissing("business_foreman_sessions", "source_inbox_id", "TEXT");
    if (upgradingDelivery) restoreDeliveryHistory(this.db);
    this.addColumnIfMissing("foreman_outbox", "started_at", "TEXT");
    this.addColumnIfMissing("foreman_outbox", "queued_at", "TEXT");
    this.addColumnIfMissing("foreman_outbox", "last_event_at", "TEXT");
    this.addColumnIfMissing("foreman_outbox", "completed_at", "TEXT");
    this.addColumnIfMissing("foreman_outbox", "elapsed_ms", "INTEGER");
    this.addColumnIfMissing("foreman_outbox", "business_status", "TEXT NOT NULL DEFAULT 'not_started'");
    this.addColumnIfMissing("foreman_outbox", "business_reason", "TEXT");
    this.addColumnIfMissing("foreman_outbox", "queue_seq", "INTEGER");
    this.addColumnIfMissing("foreman_outbox", "claim_token", "TEXT");
    this.addColumnIfMissing("foreman_outbox", "conversation_id", "VARCHAR(128)");
    if (sqlite) this.db.exec(foremanSessionIndex);
    this.addColumnIfMissing("foreman_outbox", "runtime_block", "TEXT");
    this.addColumnIfMissing("human_action_cards", "correlation_id", "TEXT");
    this.addColumnIfMissing("human_action_cards", "expires_at", "TEXT");
    this.addColumnIfMissing("human_action_cards", "claim_expires_at", "TEXT");
    this.addColumnIfMissing("action_requests", "correlation_id", "TEXT");
    this.addColumnIfMissing("action_receipts", "correlation_id", "TEXT");
    this.addColumnIfMissing("operator_foreman_signals", "attempt", "INTEGER");
    this.addColumnIfMissing("operator_foreman_signals", "permission_request", "TEXT");
    if (sqlite) {
      this.addColumnIfMissing("operator_foreman_signals", "foreman_inbox_id", "TEXT");
      for (const statement of sqliteBusinessIndexes) this.db.exec(statement);
      for (const statement of sqliteForemanHistoryIndexes) this.db.exec(statement);
      ensureRegistryRunIndexes(this.db);
    }
    this.backfillForemanQueueSequence();
    const queueMax = Number(this.db.query<{ value: number }>("SELECT COALESCE(MAX(queue_seq),0) AS value FROM foreman_outbox").get()?.value ?? 0);
    this.db.query("UPDATE business_sequences SET value=? WHERE name=? AND value<?").run(queueMax, "foreman_outbox", queueMax);
    this.db.query("UPDATE foreman_outbox SET queued_at=created_at WHERE queued_at IS NULL").run();
    this.settleInformationalForemanTurns();
    const orphanCandidates = this.db.query<{ id: string; metadata: string }>(
      "SELECT id,metadata FROM business_talk_messages WHERE role IN ('user','human')",
    ).all();
    for (const candidate of orphanCandidates) {
      const metadata = parseJson(candidate.metadata);
      if (metadata.source !== "project-intake" || metadata.historical_orphan === 1) continue;
      const linked = this.db.query<{ id: string }>("SELECT id FROM foreman_outbox WHERE message_id=? LIMIT 1").get(candidate.id);
      if (linked) continue;
      this.db.query("UPDATE business_talk_messages SET metadata=? WHERE id=?")
        .run(json({ ...metadata, historical_orphan: 1, historical_reason: "missing_foreman_outbox" }), candidate.id);
    }
  }

  private addColumnIfMissing(table: string, column: string, definition: string): void {
    const safeTable = assertIdentifier(table, "table");
    const safeColumn = assertIdentifier(column, "column");
    const hasColumn = () => tableColumns(this.db, safeTable).has(safeColumn);
    if (hasColumn()) return;
    this.db.transaction(() => {
      if (!hasColumn()) this.db.exec(`ALTER TABLE ${safeTable} ADD COLUMN ${safeColumn} ${definition}`);
    }).immediate();
  }

  /** Keep legacy idempotent inserts inside the StateDatabase dialect boundary. */
  private ignoreInsert(sql: string): string {
    const dialect = this.db.dialect;
    if (dialect === "mysql") return sql.replace(/^INSERT OR IGNORE\b/i, "INSERT IGNORE");
    if (dialect === "postgres") return sql.replace(/^INSERT OR IGNORE\b/i, "INSERT") + " ON CONFLICT DO NOTHING";
    return sql;
  }

  private backfillForemanQueueSequence(): void {
    const rows = this.db.query<{ id: string; queue_seq: number | null }>(
      "SELECT id, queue_seq FROM foreman_outbox ORDER BY created_at, id",
    ).all();
    let next = 0;
    for (const row of rows) {
      if (row.queue_seq !== null && row.queue_seq !== undefined) {
        next = Math.max(next, Number(row.queue_seq));
        continue;
      }
      next += 1;
      this.db.query("UPDATE foreman_outbox SET queue_seq=? WHERE id=? AND queue_seq IS NULL").run(next, row.id);
    }
  }

  private nextSequence(name: "foreman_outbox"): number {
    this.db.query("UPDATE business_sequences SET value=value+1 WHERE name=?").run(name);
    const row = this.db.query<{ value: number }>("SELECT value FROM business_sequences WHERE name=?").get(name);
    if (!row) throw new Error(`business sequence is not initialized: ${name}`);
    return Number(row.value);
  }

  listBusinessSystems(includeRecycled = false): BusinessSystem[] {
    const systems = this.db.query(`SELECT * FROM business_systems WHERE (?=1 OR NOT EXISTS (
      SELECT 1 FROM business_recycle_bin AS recycle WHERE recycle.business_system_id=business_systems.id))
      ORDER BY created_at`).all(Number(includeRecycled)).map((row) => this.businessSystemFromRow(row));
    return this.verifyGraphPublications(systems);
  }

  private verifyGraphPublications(systems: BusinessSystem[]) {
    for (const check of graphPublicationChecks(systems)) {
      check.verify(this.db.query<PublishedGraph>(check.sql).all(...check.params));
    }
    return systems;
  }

  listFactoryLinks(sourceSystemId?: string): FactoryLink[] {
    const { sql, params } = factoryLinksQuery(sourceSystemId);
    return this.db.query<FactoryLinkRow>(sql).all(...params).map(factoryLinkFromRow);
  }

  mutateFactoryLink(link: FactoryLink, connect: boolean): FactoryLinkMutation {
    return this.db.transaction((): FactoryLinkMutation => {
      this.db.query("UPDATE business_sequences SET value=value WHERE name='factory_links'").run();
      const { sourceSystemId, targetSystemId } = link;
      if (!this.getBusinessSystem(sourceSystemId) || !this.getBusinessSystem(targetSystemId)) {
        return { code: "FACTORY_LINK_SYSTEM_NOT_FOUND" };
      }
      const queries = lockedFactoryLinksQueries(this.db.dialect);
      const exists = this.db.query(queries.find).get(sourceSystemId, targetSystemId);
      if (Boolean(exists) === connect) return { changed: false };
      if (connect) {
        const rows = this.db.query<FactoryLinkRow>(queries.list).all();
        const problem = factoryLinkProblem(link, rows.map(factoryLinkFromRow));
        if (problem) return { code: problem };
        this.db.query("INSERT INTO factory_links(source_system_id,target_system_id) VALUES (?,?)").run(sourceSystemId, targetSystemId);
      } else {
        this.db.query("DELETE FROM factory_links WHERE source_system_id=? AND target_system_id=?").run(sourceSystemId, targetSystemId);
      }
      return { changed: true, event: this.appendEvent(connect ? "factory.link.connected" : "factory.link.disconnected", link) };
    }).immediate();
  }

  recordIntakeUpload(digest: string, size: number): void {
    const dialect = this.db.dialect === "postgres" || this.db.dialect === "mysql" ? this.db.dialect : "sqlite";
    this.db.query(insertIgnore(dialect, "intake_uploads", ["digest", "size"], ["digest"], ["?", "?"])).run(digest, size);
  }

  getUnitRunOwnerToken(unitRunId: string): string | undefined {
    return this.db.query<{ token: string }>("SELECT token FROM unit_run_owners WHERE unit_run_id=?").get(unitRunId)?.token;
  }

  ensureDeliverySchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS delivery_webhooks (
        id TEXT PRIMARY KEY, business_system_id TEXT NOT NULL, project_id TEXT,
        target_url TEXT NOT NULL, event_types TEXT NOT NULL, secret_ref TEXT NOT NULL,
        auth_kind TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
        max_attempts INTEGER NOT NULL DEFAULT 5, backoff_seconds INTEGER NOT NULL DEFAULT 30,
        timeout_seconds INTEGER NOT NULL DEFAULT 15, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS delivery_webhooks_system ON delivery_webhooks(business_system_id, enabled);
      CREATE TABLE IF NOT EXISTS deliveries (
        id TEXT PRIMARY KEY, subscription_id TEXT NOT NULL, event_id TEXT NOT NULL,
        event_type TEXT NOT NULL, payload TEXT NOT NULL, status TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0, next_attempt_at TEXT, last_error TEXT,
        response_status INTEGER, response_summary TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        UNIQUE(subscription_id, event_id)
      );
      CREATE INDEX IF NOT EXISTS deliveries_subscription ON deliveries(subscription_id, created_at);
    `);
    this.addColumnIfMissing("deliveries", "claim_token", "TEXT");
    this.addColumnIfMissing("deliveries", "claim_until", "TEXT");
  }

  createDeliveryWebhook(input: Record<string, unknown>): void {
    this.db.query("INSERT INTO delivery_webhooks(id,business_system_id,project_id,target_url,event_types,secret_ref,auth_kind,enabled,max_attempts,backoff_seconds,timeout_seconds,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .run(String(input.id), String(input.businessSystemId), input.projectId ?? null, String(input.targetUrl), String(input.eventTypes), String(input.secretRef), String(input.authKind), input.enabled ? 1 : 0, Number(input.maxAttempts), Number(input.backoffSeconds), Number(input.timeoutSeconds), String(input.createdAt), String(input.updatedAt));
  }

  listDeliveryWebhooks(businessSystemId: string): Array<Record<string, unknown>> {
    return this.db.query(`SELECT * FROM delivery_webhooks WHERE business_system_id=? AND NOT EXISTS (
      SELECT 1 FROM business_recycle_bin AS recycle WHERE recycle.business_system_id=delivery_webhooks.business_system_id)
      ORDER BY created_at,id`).all(businessSystemId);
  }

  getDeliveryWebhook(id: string): Record<string, unknown> | undefined {
    return this.db.query(`SELECT * FROM delivery_webhooks WHERE id=? AND NOT EXISTS (
      SELECT 1 FROM business_recycle_bin AS recycle WHERE recycle.business_system_id=delivery_webhooks.business_system_id)`).get(id) as Record<string, unknown> | undefined;
  }

  updateDeliveryWebhook(id: string, input: Record<string, unknown>): void {
    this.db.query("UPDATE delivery_webhooks SET target_url=?,event_types=?,secret_ref=?,auth_kind=?,enabled=?,max_attempts=?,backoff_seconds=?,timeout_seconds=?,updated_at=? WHERE id=?")
      .run(String(input.targetUrl), String(input.eventTypes), String(input.secretRef), String(input.authKind), input.enabled ? 1 : 0, Number(input.maxAttempts), Number(input.backoffSeconds), Number(input.timeoutSeconds), String(input.updatedAt), id);
  }

  deleteDeliveryWebhook(id: string): boolean {
    return Boolean(this.db.query("DELETE FROM delivery_webhooks WHERE id=?").run(id).changes);
  }

  matchesDeliveryUnit(systemId: string, runId: string, projectId?: string, unitRunId?: string): boolean {
    return Boolean(this.db.query(`
      SELECT 1 FROM unit_runs u JOIN business_units definition ON definition.id=u.unit_id
      WHERE u.run_id=? AND definition.business_system_id=?
        ${projectId ? "AND definition.project_id=?" : ""} ${unitRunId ? "AND u.id=?" : ""} LIMIT 1`)
      .get(runId, systemId, ...(projectId ? [projectId] : []), ...(unitRunId ? [unitRunId] : [])));
  }

  listDeliveries(subscriptionId?: string): Array<Record<string, unknown>> {
    const scope = subscriptionId === undefined ? "" : " AND subscription_id=?";
    return this.db.query(`SELECT * FROM deliveries WHERE ${visibleDelivery}${scope} ORDER BY created_at,id`)
      .all(...(subscriptionId === undefined ? [] : [subscriptionId]));
  }

  recentDeliveries(systemId: string, limit: number, projects?: ReadonlySet<string>): Array<Record<string, unknown>> {
    const { sql, params } = deliveryWindowQuery(systemId, limit, this.db.dialect, projects);
    return this.db.query(sql).all(...params);
  }

  listRecoverableDeliveries(): Array<Record<string, unknown>> {
    return this.db.query(`SELECT * FROM deliveries WHERE status IN ('queued','delivering') AND ${visibleDelivery} ORDER BY created_at,id`).all();
  }

  getDelivery(id: string): Record<string, unknown> | undefined {
    return this.db.query(`SELECT * FROM deliveries WHERE id=? AND ${visibleDelivery}`).get(id) as Record<string, unknown> | undefined;
  }

  createDelivery(input: Record<string, unknown>): boolean {
    try {
      const inserted = this.db.query("INSERT INTO deliveries(id,subscription_id,event_id,event_type,payload,status,attempts,created_at,updated_at) VALUES (?,?,?,?,?,'queued',0,?,?)")
        .run(String(input.id), String(input.subscriptionId), String(input.eventId), String(input.eventType), String(input.payload), String(input.createdAt), String(input.updatedAt));
      return inserted.changes !== 0;
    } catch (error) {
      if (/UNIQUE|constraint/i.test(error instanceof Error ? error.message : String(error))) return false;
      throw error;
    }
  }

  hasDeliveryForEvent(subscriptionId: string, eventId: string) {
    return Boolean(this.db.query("SELECT 1 FROM deliveries WHERE subscription_id=? AND event_id=?").get(subscriptionId, eventId));
  }

  retryDelivery(id: string): boolean {
    return Boolean(this.db.query(`UPDATE deliveries SET attempts=CASE WHEN status='failed' THEN 0 ELSE attempts END,
      status='queued',next_attempt_at=NULL,last_error=NULL,response_status=NULL,response_summary=NULL,updated_at=?
      WHERE id=? AND status IN ('queued','failed') AND COALESCE(last_error,'')<>'restore-review' AND ${visibleDelivery}`).run(this.timestamp(), id).changes);
  }

  cancelDelivery(id: string): boolean {
    return Boolean(this.db.query(`UPDATE deliveries SET status='cancelled',next_attempt_at=NULL,claim_token=NULL,claim_until=NULL,updated_at=?
      WHERE id=? AND status IN ('queued','delivering') AND ${visibleDelivery}`).run(this.timestamp(), id).changes);
  }

  claimDelivery(id: string, token: string, now: string, until: string): number | undefined {
    return this.db.transaction(() => {
      const changed = this.db.query(`UPDATE deliveries SET status='delivering',attempts=attempts+1,next_attempt_at=NULL,
        claim_token=?,claim_until=?,updated_at=? WHERE id=? AND ${dueDelivery} AND ${visibleDelivery}
        AND EXISTS (SELECT 1 FROM delivery_webhooks WHERE id=deliveries.subscription_id AND enabled=1 AND max_attempts>deliveries.attempts)`)
        .run(token, until, now, id, now, now);
      if (!changed.changes) return;
      return this.db.query<{ attempts: number }>("SELECT attempts FROM deliveries WHERE id=? AND claim_token=?").get(id, token)?.attempts;
    }).immediate();
  }

  settleDelivery(id: string, token: string | undefined, now: string,
    outcome: { status: "delivered" | "failed" | "queued"; nextAttemptAt?: string; error?: string; responseStatus?: number; summary?: string },
    eventData: Record<string, unknown>): Event | undefined {
    return this.db.transaction(() => {
      // A crashed worker's last attempt can expire without a surviving token holder.
      const condition = token ? "status='delivering' AND claim_token=?"
        : `${dueDelivery} AND EXISTS (SELECT 1 FROM delivery_webhooks WHERE id=deliveries.subscription_id AND enabled=1 AND max_attempts<=deliveries.attempts)`;
      if (!token && outcome.status !== "failed") throw new Error("A delivery claim is required");
      const changed = this.db.query(`UPDATE deliveries SET status=?,next_attempt_at=?,last_error=?,response_status=?,response_summary=?,
        claim_token=NULL,claim_until=NULL,updated_at=? WHERE id=? AND ${visibleDelivery} AND ${condition}`)
        .run(outcome.status, outcome.nextAttemptAt ?? null, outcome.error ?? null, outcome.responseStatus ?? null, outcome.summary ?? null,
          now, id, ...(token ? [token] : [now, now]));
      if (changed.changes && outcome.status !== "queued") {
        return this.appendEvent(outcome.status === "delivered" ? "delivery.completed" : "delivery.failed", { ...eventData, status: outcome.status });
      }
    }).immediate();
  }

  listBusinessSystemSummaries(includeControls = false): Array<Pick<BusinessSystem, "id" | "name" | "status"> & { description?: string; hidden?: boolean }> {
    type Summary = Pick<BusinessSystem, "id" | "name" | "status">;
    if (!includeControls) {
      const rows = this.db.query<Summary & { description: string | null }>(
        `SELECT id, name, description, status FROM business_systems WHERE NOT EXISTS (
          SELECT 1 FROM business_recycle_bin AS recycle WHERE recycle.business_system_id=business_systems.id) ORDER BY created_at`,
      ).all();
      return rows.map(({ description, ...summary }) => ({ ...summary, description: description ?? undefined }));
    }
    const rows = this.db.query<Summary & { description: string | null; metadata: string }>(
      `SELECT id, name, description, status, metadata FROM business_systems WHERE NOT EXISTS (
        SELECT 1 FROM business_recycle_bin AS recycle WHERE recycle.business_system_id=business_systems.id) ORDER BY created_at`,
    ).all();
    return rows.map(({ description, metadata, ...summary }) => ({ ...summary, description: description ?? undefined, hidden: businessSystemHidden({ status: summary.status, metadata: parseJson(metadata) }) }));
  }

  getBusinessSystem(id: string): BusinessSystem | undefined {
    const row = this.db.query(`SELECT * FROM business_systems WHERE id=? AND NOT EXISTS (
      SELECT 1 FROM business_recycle_bin AS recycle WHERE recycle.business_system_id=business_systems.id)`).get(id);
    return row ? this.verifyGraphPublications([this.businessSystemFromRow(row)])[0] : undefined;
  }

  countProjectsByBusinessSystem(): Map<string, number> {
    const rows = this.db.query<{ id: string; count: number }>(`
      SELECT business_system_id AS id, COUNT(*) AS count FROM projects
      WHERE business_system_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM business_recycle_bin AS recycle WHERE recycle.business_system_id=projects.business_system_id
      ) GROUP BY business_system_id
    `).all();
    return new Map(rows.map(({ id, count }) => [id, count]));
  }

  appendUnitActivityChanged(businessSystemId: string, projectId?: string | null): void {
    this.appendEvent(unitActivityChangedEvent, { businessSystemId, ...(projectId ? { projectId } : {}) });
  }

  private businessSystemFromRow(row: any): BusinessSystem {
    const metadata = parseJson(row.metadata);
    const value = {
      id: row.id, name: row.name, description: row.description ?? undefined, status: row.status,
      metadata, createdAt: row.created_at, updatedAt: row.updated_at,
    } as BusinessSystem;
    const architecture = readBusinessArchitecture(value);
    if (architecture && !activeGraphReleaseId(metadata, architecture)) delete metadata.graphReleaseId;
    return architecture ? { ...value, productionArchitecture: architecture } : value;
  }

  listProjects(businessSystemId?: string): Project[] {
    const db = this.db;
    const scope = businessSystemId === undefined ? "" : " AND business_system_id=?";
    const rows = db.query(`SELECT * FROM projects
      WHERE NOT EXISTS (SELECT 1 FROM business_recycle_bin AS recycle WHERE recycle.business_system_id=projects.business_system_id)
      ${scope} ORDER BY created_at,id`).all(...(businessSystemId === undefined ? [] : [businessSystemId]));
    const sourceRows = businessSystemId === undefined
      ? db.query("SELECT * FROM project_sources ORDER BY created_at, id").all()
      : db.query(`SELECT source.* FROM projects AS project JOIN project_sources AS source ON source.project_id = project.id
          WHERE project.business_system_id = ? ORDER BY source.created_at, source.id`).all(businessSystemId);
    const requestRows = businessSystemId === undefined
      ? db.query("SELECT * FROM secret_requests ORDER BY created_at, id").all()
      : db.query(`SELECT request.* FROM projects AS project JOIN secret_requests AS request ON request.project_id = project.id
          WHERE project.business_system_id = ? ORDER BY request.created_at, request.id`).all(businessSystemId);
    const sources = new Map<string, any[]>();
    for (const row of sourceRows as any[]) {
      const values = sources.get(row.project_id) ?? [];
      values.push(row);
      sources.set(row.project_id, values);
    }
    const secretRequests = new Map<string, any[]>();
    for (const row of requestRows as any[]) {
      const values = secretRequests.get(row.project_id) ?? [];
      values.push(row);
      secretRequests.set(row.project_id, values);
    }
    return (rows as any[]).map((row) => this.projectFromRow(row, sources.get(row.id) ?? [], secretRequests.get(row.id) ?? []));
  }

  getProject(id: string): Project | undefined {
    const row = this.db.query(`SELECT * FROM projects WHERE id=? AND NOT EXISTS (
      SELECT 1 FROM business_recycle_bin AS recycle WHERE recycle.business_system_id=projects.business_system_id)`).get(id) as any;
    return row ? this.projectFromRow(row) : undefined;
  }

  publishAuthoredProjectSource(input: AuthoredProjectPublication, snapshot: AuthoredProjectSnapshot) {
    return this.db.transaction(() => {
      const project = this.getProject(input.projectId);
      if (!project?.businessSystemId) return undefined;
      const { source, changed, metadata } = authoredProjectPublication(project, input, snapshot);
      if (!changed) return { projectId: project.id, systemId: project.businessSystemId, ...authoredProjectSourceReceipt(source), event: undefined };
      const sourceId = source?.id ?? this.uuid();
      const timestamp = this.timestamp();
      this.recordIntakeUpload(snapshot.metadata.digest, snapshot.size);
      if (source) {
        this.db.query("UPDATE project_sources SET kind=?,repo_url=NULL,file_ref=?,local_folder=NULL,metadata=? WHERE id=? AND project_id=?")
          .run(snapshot.kind, snapshot.ref, json(metadata), sourceId, project.id);
      } else {
        this.db.query("INSERT INTO project_sources (id,project_id,kind,file_ref,metadata,created_at) VALUES (?,?,?,?,?,?)")
          .run(sourceId, project.id, snapshot.kind, snapshot.ref, json(metadata), timestamp);
      }
      this.db.query("UPDATE projects SET updated_at=? WHERE id=?").run(timestamp, project.id);
      const sources = this.getProject(project.id)!.sources;
      const primary = sources[0];
      const machine = this.getBusinessUnit(`${project.id}:machine`);
      if (machine?.projectId === project.id) {
        this.db.query("UPDATE business_units SET machine_ref=?,metadata=?,updated_at=? WHERE id=? AND project_id=? AND kind='machine'")
          .run(primary.repoUrl ?? primary.fileRef ?? primary.kind,
            json({ ...machine.metadata, source_count: sources.length, source_kind: primary.kind }), timestamp, machine.id, project.id);
      }
      const result = { projectId: project.id, systemId: project.businessSystemId, sourceId, sourceDigest: snapshot.metadata.digest };
      const event = this.appendEvent("project.source.published", result);
      return { ...result, event };
    }).immediate();
  }

  updateProject(id: string, input: ProjectUpdate): Project | undefined {
    return this.db.transaction(() => {
      const current = this.getProject(id);
      if (!current) return undefined;
      const timestamp = this.timestamp();
      const name = input.name === undefined ? current.name : input.name;
      const metadata = { ...current.metadata };
      if (input.requirements !== undefined) {
        if (input.requirements === null || input.requirements.trim() === "") delete metadata.requirements;
        else metadata.requirements = input.requirements.trim();
      }
      const removed = repositorySourcesToRemove(current.sources, input.sources ?? [], metadata.requirements);
      const safeMetadata = redactStoredValue(metadata) as Record<string, unknown>;
      this.db.query("UPDATE projects SET name=?, metadata=?, updated_at=? WHERE id=?")
        .run(name, json(safeMetadata), timestamp, id);
      if (name !== current.name) {
        this.db.query("UPDATE business_units SET name=? WHERE project_id=? AND kind='operator' AND name=?")
          .run(`${name} Operator`, id, `${current.name} Operator`);
        this.db.query("UPDATE business_units SET name=? WHERE project_id=? AND kind='machine' AND name=?")
          .run(name, id, current.name);
      }
      for (const patch of input.sources ?? []) {
        const source = current.sources.find((item) => item.id === patch.id);
        if (!source) throw new Error("project source was not found");
        if (patch.remove) {
          this.db.query("DELETE FROM project_sources WHERE id=? AND project_id=?").run(source.id, id);
          this.appendEvent("project.source.detached", {
            projectId: id, businessSystemId: current.businessSystemId, sourceId: source.id, repository: repositoryReference(source.repoUrl),
          });
          continue;
        }
        const repoUrl = patch.repoUrl === undefined ? source.repoUrl : patch.repoUrl ?? undefined;
        const fileRef = patch.fileRef === undefined ? source.fileRef : patch.fileRef ?? undefined;
        const sourceMetadata = patch.metadata === undefined ? source.metadata : Object.fromEntries(Object.entries(patch.metadata).map(([key, value]) => [key, value === "[REDACTED]" && source.metadata[key] !== undefined ? source.metadata[key] : value]));
        this.db.query("UPDATE project_sources SET repo_url=?, file_ref=?, metadata=? WHERE id=? AND project_id=?")
          .run(repoUrl ?? null, fileRef ?? null, json(redactStoredValue(sourceMetadata)), source.id, id);
      }
      if (removed.length) {
        const remaining = this.getProject(id)!.sources;
        const primary = remaining[0];
        const machine = this.getBusinessUnit(`${id}:machine`);
        if (machine?.projectId === id && removed.some(({ repoUrl }) => repoUrl === machine.machineRef)) {
          const { source_kind: _previous, ...machineMetadata } = machine.metadata;
          this.db.query("UPDATE business_units SET machine_ref=?,metadata=?,updated_at=? WHERE id=? AND project_id=? AND kind='machine'")
            .run(primary?.repoUrl ?? primary?.fileRef ?? primary?.kind ?? null, json({ ...machineMetadata, source_count: remaining.length, source_kind: primary?.kind }), timestamp, machine.id, id);
        }
      }
      return this.getProject(id);
    }).immediate();
  }

  createBusinessSystem(input: Partial<BusinessSystem> & { name: string }): BusinessSystem {
    const timestamp = this.timestamp();
    const { graphReleaseId: _unpublished, ...fields } = input.metadata ?? {};
    const metadata = redactStoredValue(fields) as Record<string, unknown>;
    const value: BusinessSystem = { id: input.id ?? this.uuid(), name: input.name, description: input.description,
      status: input.status ?? "active", metadata, createdAt: timestamp, updatedAt: timestamp };
    this.db.query("INSERT INTO business_systems (id,name,description,status,metadata,created_at,updated_at) VALUES (?,?,?,?,?,?,?)")
      .run(value.id, value.name, value.description ?? null, value.status, json(value.metadata), timestamp, timestamp);
    return value;
  }

  applyProductionSetup(request: SetupRequest) {
    return this.db.transaction(() => {
      const db = this.db;
      const { systemId } = request;
      const system = this.getBusinessSystem(systemId);
      const rows = db.query("SELECT * FROM business_units WHERE business_system_id=? ORDER BY kind,created_at,id").all(systemId);
      const units = rows.map((row: any) => this.businessUnitFromRow(row));
      const reservations = db.query("SELECT * FROM production_operator_reservations WHERE business_system_id=?").all(systemId) as Reservation[];
      const safeInput = redactStoredValue(request.input) as Record<string, unknown>;
      const plan = planSetup({ ...request, input: safeInput }, system, units, reservations);
      if(plan.architecture&&!request.guard&&hasTable(db,"management_conflicts")&&db.query(pendingProduction).get("production:"+systemId))
        return {status:409,body:{code:"BUSINESS_GRAPH_COMPETITION"} as Record<string,unknown>,event:undefined};
      if (request.guard && system && plan.architecture) {
        const {owner,read}=request.guard;
        if (!db.query(graphOwnerQuery).get(...graphOwnerParams(owner,systemId)))
          throw new FactoryError("FOREMAN_CLAIM_INACTIVE","当前工单已失效");
        if ((system.metadata.graphReleaseId??null)!==read.releaseId || localCatalog(db,systemId).resourcesDigest!==read.resources
          || hasTable(db,"management_conflicts")&&db.query(pendingProduction).get("production:"+systemId))
          return {status:409,body:{code:"BUSINESS_ARCHITECTURE_REVISION_CONFLICT"} as Record<string,unknown>,event:undefined};
      }
      if (plan.review) {
        const { id, stageKey, projectId, origin } = plan.review;
        const source = db.query<{ metadata: string }>(setupReviewOrigin).get(origin);
        const metadata = parseJson(source?.metadata);
        if (metadata.project_id !== projectId || metadata.business_system_id !== systemId) return { ...plan, event: undefined };
        const prior = db.query<{ review_id: string; returned_at?: string }>("SELECT review_id,returned_at FROM production_operator_reviews WHERE id=?").get(id);
        if (prior) return setupReviewQueued(prior.review_id, true, !!prior.returned_at);
        const task = this.enqueueForemanTalk(setupReviewTask(systemId, stageKey, projectId));
        db.query(insertSetupReview).run(id, systemId, projectId, stageKey, origin, task.envelope.id);
        return setupReviewQueued(task.envelope.id, false);
      }
      const r = plan.reservation;
      if (r) {
        db.query("INSERT INTO production_operator_reservations(id,business_system_id,stage_key,unit_id,project_id,name) VALUES(?,?,?,?,?,?)")
          .run(reservationKey(systemId, r.stage_key), systemId, r.stage_key, r.unit_id, r.project_id, r.name);
      }
      const architecture = plan.architecture;
      if (!system || !architecture) return { ...plan, event: undefined };
      for (const item of plan.newUnits ?? []) units.push(this.createBusinessUnit(item));
      const now = this.timestamp();
      for (const patch of plan.mappings ?? []) {
        const unit = units.find(item => item.id === patch.id)!;
        const metadata = redactStoredValue({ ...unit.metadata, ...patch.metadata });
        db.query("UPDATE business_units SET metadata=?,updated_at=? WHERE id=? AND business_system_id=?")
          .run(json(metadata), now, patch.id, systemId);
      }
      for (const contract of architecture.units) {
        db.query("DELETE FROM production_operator_reservations WHERE id=? AND unit_id=?")
          .run(reservationKey(systemId, contract.stageKey), contract.primaryOperatorId);
      }
      const graphReleaseId = this.uuid();
      const { metadata, params } = architectureRelease(system, architecture, plan.version, graphReleaseId, now);
      db.query(insertArchitectureRelease).run(...params);
      for (const write of publicationWrites("sqlite", {businessId:systemId,graphId:graphReleaseId,graph:params[2],
        baseId:params[4],at:now,action:"setup"},localCatalog(db,systemId))) db.query(write.sql).run(...write.args);
      db.query("UPDATE business_systems SET metadata=?,updated_at=? WHERE id=?").run(json(metadata), now, systemId);
      const event = this.appendEvent("business.architecture.updated", { businessSystemId: systemId, revisionId: architecture.revisionId, graphReleaseId, source: request.action });
      return { ...plan, event };
    }).immediate();
  }

  updateBusinessSystemMetadata(id: string, metadata: Record<string, unknown>): BusinessSystem | undefined {
    const current = this.getBusinessSystem(id);
    if (!current) return undefined;
    const { portability: _portability, bundleInstallationId: _bundle, packageInstallationId: _package, ...changes } = metadata;
    const merged = redactStoredValue({ ...current.metadata, ...changes }) as Record<string, unknown>;
    const updatedAt = this.timestamp();
    this.db.query("UPDATE business_systems SET metadata = ?, updated_at = ? WHERE id = ?").run(json(merged), updatedAt, id);
    return { ...current, metadata: merged, updatedAt };
  }

  updateBusinessSystemControl(id: string, input: { status?: BusinessSystem["status"]; hidden?: boolean; factoryJoin?: FactoryJoin }): BusinessSystem | undefined {
    return this.db.transaction(() => {
      const current = this.getBusinessSystem(id);
      if (!current) return undefined;
      const status = input.status ?? current.status;
      const metadata = { ...current.metadata };
      if (input.hidden !== undefined) metadata.hidden = input.hidden;
      if (input.factoryJoin !== undefined) metadata.factory_join = input.factoryJoin;
      const updatedAt = this.timestamp();
      this.db.query("UPDATE business_systems SET status=?,metadata=?,updated_at=? WHERE id=?")
        .run(status, json(redactStoredValue(metadata)), updatedAt, id);
      return { ...current, status, metadata, updatedAt };
    }).immediate();
  }

  updateBusinessUnitMetadata(businessSystemId: string, id: string, metadata: Record<string, unknown>): BusinessUnit | undefined {
    return this.db.transaction(() => {
      if (!this.getBusinessSystem(businessSystemId)) return undefined;
      const current = this.db.query("SELECT * FROM business_units WHERE id=? AND business_system_id=?").get(id, businessSystemId) as any;
      if (!current) return undefined;
      const merged = redactStoredValue({ ...parseJson(current.metadata), ...metadata }) as Record<string, unknown>;
      const updatedAt = this.timestamp();
      this.db.query("UPDATE business_units SET metadata=?,updated_at=? WHERE id=? AND business_system_id=?")
        .run(json(merged), updatedAt, id, businessSystemId);
      return this.businessUnitFromRow(this.db.query("SELECT * FROM business_units WHERE id=? AND business_system_id=?").get(id, businessSystemId));
    }).immediate();
  }

  saveForemanDecision(scopeKey: string, decisionKey: string, value: unknown, sourceTurnId: string | undefined, status: ForemanDecisionStatus = "confirmed"): ForemanDecision {
    const at = this.timestamp();
    const serialized = value === undefined ? null : JSON.stringify(redactStoredValue(value));
    this.db.query(`INSERT INTO foreman_decisions(scope_key,decision_key,value,source_turn_id,confirmed_at,status) VALUES (?,?,?,?,?,?)
      ON CONFLICT(scope_key,decision_key) DO UPDATE SET value=excluded.value,source_turn_id=excluded.source_turn_id,confirmed_at=excluded.confirmed_at,status=excluded.status`)
      .run(scopeKey, decisionKey, serialized, sourceTurnId ?? null, status === "confirmed" ? at : null, status);
    return { scopeKey, decisionKey, ...(value === undefined ? {} : { value }), ...(sourceTurnId ? { sourceTurnId } : {}), ...(status === "confirmed" ? { confirmedAt: at } : {}), status };
  }

  listForemanDecisions(scopeKey: string, conversation?: string): ForemanDecision[] {
    const pendingScope = conversation ? conversationKey(conversation) : scopeKey;
    return this.db.query(`SELECT * FROM foreman_decisions WHERE (scope_key=? AND status<>'pending')
      OR (scope_key=? AND status='pending') ORDER BY decision_key`).all(scopeKey, pendingScope).map((row: any) => ({
      scopeKey: row.scope_key, decisionKey: row.decision_key, ...(row.value === null ? {} : { value: parseForemanDecision(row.value) }),
      ...(row.source_turn_id ? { sourceTurnId: row.source_turn_id } : {}), ...(row.confirmed_at ? { confirmedAt: row.confirmed_at } : {}), status: row.status,
    }));
  }

  listGraphReleases(systemId: string,includeHistory=true) {
    const system = this.getBusinessSystem(systemId);
    if (!system) return undefined;
    const rows = includeHistory ? this.db.query<GraphReleaseRow>("SELECT * FROM business_graph_releases WHERE business_system_id=? ORDER BY created_at DESC,id DESC").all(systemId) : [];
    const units = this.listBusinessUnits(systemId).filter(({ status }) => status !== "archived");
    const graph = graphBaseline(system.metadata.graph, units, () => this.businessGraph(systemId).edges);
    const activeReleaseId = system.metadata.graphReleaseId ?? null;
    return { items: rows.map(graphRelease), activeReleaseId, architectureManaged: Boolean(system.productionArchitecture),
      ...(!activeReleaseId && !system.productionArchitecture && { baseGraph: graphEditorSnapshot(graph) }),
      baseRevision: graphRevision(activeReleaseId, json(graph)) };
  }

  changeGraphRelease(systemId: string, action: GraphReleaseAction) {
    return this.db.transaction(() => {
      const request = "request" in action ? action.request : undefined;
      if (request) checkPublicationAuthority(request,this.db.query(publicationAuthority).get());
      const system = this.getBusinessSystem(systemId);
      if (!system) return { error: "system" as const };
      const metadata = system.metadata;
      const units = this.listBusinessUnits(systemId).filter(({ status }) => status !== "archived");
      const currentGraph = json(graphBaseline(metadata.graph, units, () => this.businessGraph(systemId).edges));
      let activeId = typeof metadata.graphReleaseId === "string" ? metadata.graphReleaseId : null;
      const architecture = readBusinessArchitecture({ id: systemId, metadata });
      // A legacy store may register its exact frozen snapshot once. Ordinary graph
      // changes must go through production setup, including releases saved earlier.
      if (architecture && (activeId || action.kind !== "apply" || !matchesArchitecture(action.graph, architecture)
        || validateBusinessArchitecture(architecture, units).errors.length)) {
        return { error: "architecture" as const };
      }
      if ("expectedRevision" in action && action.expectedRevision !== undefined
        && action.expectedRevision !== graphRevision(activeId, currentGraph)) return { error: "stale" as const };
      const prior = "id" in action ? this.db.query<GraphReleaseRow>(
        "SELECT * FROM business_graph_releases WHERE business_system_id=? AND id=?",
      ).get(systemId, action.id) : undefined;
      if (action.kind === "publish") {
        if (!prior) return { error: "release" as const };
        if (prior.id === activeId) return { release: graphRelease(prior), system };
        if (prior.published_at || prior.base_release_id !== activeId || prior.base_graph !== currentGraph) return { error: "stale" as const };
      }
      if (action.kind === "rollback" && !prior?.published_at) return { error: "release" as const };
      const resources = localCatalog(this.db, systemId);
      if((action.kind==="publish"||action.kind==="apply"&&!action.guard)&&hasTable(this.db,"management_conflicts")
        &&this.db.query(pendingProduction).get("production:"+systemId))return {error:"stale" as const};
      if ((action.kind==="apply"||action.kind==="rollback")&&action.guard) {
        if (!this.db.query(graphOwnerQuery).get(...graphOwnerParams(action.guard.owner,systemId)))
          throw new FactoryError("FOREMAN_CLAIM_INACTIVE","当前工单已失效");
        if(resources.resourcesDigest!==action.guard.read.resources||hasTable(this.db,"management_conflicts")&&this.db.query(pendingProduction).get("production:"+systemId))
          return {error:"stale" as const};
      }
      if (request) assertPublicationResources(resources,request,
        action.kind === "rollback" ? this.db.query(previousPublication).get(systemId,action.id) : undefined);
      const graph = "graph" in action
        ? redactStoredValue(preserveBusinessRunParameters(metadata.graph, action.graph)) as Record<string, unknown>
        : parseJson(prior?.graph);
      if (!architecture && containsProductionArchitecture(graph)) return { error: "architecture" as const };
      if (action.kind === "draft" || action.kind === "publish" || action.kind === "rollback" && request) {
        const allowed = new Map(units.map(({ id, kind }) => [id, kind]));
        if (!Array.isArray(graph.nodes) || graph.nodes.some((node) => !node || !allowed.has(node.id) || node.type !== undefined && node.type !== allowed.get(node.id))) {
          return { error: "units" as const };
        }
      }
      const now = this.timestamp();
      if (action.kind === "draft" && action.offlineSamples?.length) {
        const operators = new Set(units.filter(({ kind }) => kind === "operator").map(({ id }) => id));
        const graphUnits = new Set((graph.nodes as Array<{ id: string }>).map(({ id }) => id));
        if (action.offlineSamples.some(({ unitId }) => !operators.has(unitId) || !graphUnits.has(unitId))) return { error: "offline-samples" as const };
        const declaration = this.db.query(upsert(this.db.dialect ?? "sqlite", "business_graph_shadow_cases",
          ["business_system_id", "unit_id", "sample"], ["business_system_id", "unit_id"], ["sample"]));
        for (const sample of action.offlineSamples) declaration.run(systemId, sample.unitId, json(sample));
      }
      const offlinePlan = this.offlineGraphPlan(systemId, graph);
      const priorOffline = prior?.offline_shadow ? JSON.parse(prior.offline_shadow) as OfflineGraphEvidence : undefined;
      if (action.kind !== "draft" && offlinePlan.cases.length && (priorOffline?.digest !== offlinePlan.digest || priorOffline.state !== "passed")) {
        return { error: "offline-required" as const };
      }
      if (prior && this.db.query(readReleaseInputs).get(prior.id, systemId)?.input_hash !== releaseInputDigest(prior.graph, resources))
        return { error: "stale" as const };
      const offlineEvidence = priorOffline ?? (offlinePlan.cases.length ? {
        digest: offlinePlan.digest, state: "not_performed", cases: offlinePlan.cases.map(({ sample }) => ({ unitId: sample.unitId, state: "not_performed" })),
      } satisfies OfflineGraphEvidence : undefined);
      const offlineShadow = offlineEvidence ? json(offlineEvidence) : null;
      const insert = this.db.query("INSERT INTO business_graph_releases(id,business_system_id,graph,base_graph,base_release_id,created_at,published_at,shadow_report) VALUES (?,?,?,?,?,?,?,?)");
      const aliases = new Map<string, string>();
      for (const unit of units) if (!aliases.has(unit.kind)) aliases.set(unit.kind, unit.id);
      const normalize = (id: string) => aliases.get(id) ?? id;
      const shadow = this.shadowBusinessGraph(systemId, {
        nodes: (graph.nodes as Array<{ id: string }>).map(({ id }) => ({ id: normalize(id) })),
        edges: (graph.edges as BusinessRunEdge[]).map(({ source, target }) => ({ source: normalize(source), target: normalize(target) })),
      }, action.kind === "publish" ? action.expectedInputChanges : undefined);
      const shadowReport = shadow ? json(shadow) : null;
      if (action.kind === "rollback" && shadow.state === "failed") {
        const event=this.appendEvent("business.graph.shadow.failed",{businessSystemId:systemId,releaseId:action.id,shadow});
        return {error:"shadow" as const,shadow,event};
      }
      if (shadow?.state === "failed" && (action.kind === "apply" || action.kind === "publish")) {
        const releaseId = prior?.id ?? this.uuid();
        if (prior) this.db.query("UPDATE business_graph_releases SET shadow_report=? WHERE id=?").run(shadowReport, releaseId);
        else insert.run(releaseId, systemId, json(graph), currentGraph, activeId, now, null, shadowReport);
        const event = this.appendEvent("business.graph.shadow.failed", { businessSystemId: systemId, releaseId, shadow });
        return { error: "shadow" as const, event, shadow };
      }
      if (action.kind !== "draft" && !activeId) {
        activeId = this.uuid();
        insert.run(activeId, systemId, currentGraph, currentGraph, null, now, now, null);
        this.db.query(recordReleaseInputs).run(activeId,systemId,releaseInputDigest(currentGraph,resources));
      }
      const release = action.kind === "publish" && prior ? { ...prior, base_release_id: activeId, published_at: now, shadow_report: shadowReport } : {
        id: this.uuid(), graph: json(graph), base_graph: currentGraph, base_release_id: activeId, created_at: now, published_at: action.kind === "draft" ? null : now, shadow_report: shadowReport,
      };
      if (action.kind === "publish") {
        this.db.query("UPDATE business_graph_releases SET published_at=?,base_release_id=?,shadow_report=? WHERE id=?").run(now, activeId, shadowReport, release.id);
      } else {
        insert.run(release.id, systemId, release.graph, release.base_graph, release.base_release_id, release.created_at, release.published_at, shadowReport);
        this.db.query(recordReleaseInputs).run(release.id,systemId,releaseInputDigest(release.graph,resources));
      }
      if (offlineShadow) this.db.query("UPDATE business_graph_releases SET offline_shadow=? WHERE id=?").run(offlineShadow, release.id);
      if (action.kind !== "draft") {
        for (const write of publicationWrites("sqlite", {businessId:systemId,graphId:release.id,graph:release.graph,
          baseId:release.base_release_id,at:now,action:action.kind,request,rollbackOf:action.kind==="rollback"?action.id:undefined,
          shadow:shadowReport,offline:offlineShadow},resources)) this.db.query(write.sql).run(...write.args);
      }
      const updated = release.published_at ? this.updateBusinessSystemMetadata(systemId, {
        graph, graphReleaseId: release.id, ...(action.kind === "apply" ? { graph_updated_by: action.updatedBy } : {}),
      })! : system;
      const event = action.kind === "apply"
        ? this.appendEvent("business-system.graph.updated", { id: systemId, businessSystemId: systemId, graph: action.publicGraph, releaseId: release.id, ...(shadow ? { shadow } : {}) })
        : this.appendEvent(release.published_at ? "business.graph.published" : "business.graph.drafted", {
          businessSystemId: systemId, releaseId: release.id, baseReleaseId: release.base_release_id,
          ...(shadow ? { shadow } : {}),
          ...(action.kind === "rollback" ? { rollbackReleaseId: action.id } : {}),
        });
      return { release: graphRelease({ ...release, offline_shadow: offlineShadow }), system: updated, event };
    }).immediate();
  }

  private offlineGraphPlan(systemId: string, graph: Record<string, unknown>): OfflineGraphPlan {
    const units = this.listBusinessUnits(systemId).filter(({ status }) => status !== "archived");
    const aliases = new Map<string, string>();
    for (const unit of units) if (!aliases.has(unit.kind)) aliases.set(unit.kind, unit.id);
    const nodes = new Set((Array.isArray(graph.nodes) ? graph.nodes : []).map(({ id }) => aliases.get(id) ?? id));
    const declarations = this.db.query<{ unit_id: string; sample: string }>(
      "SELECT unit_id,sample FROM business_graph_shadow_cases WHERE business_system_id=? ORDER BY unit_id",
    ).all(systemId).filter(({ unit_id }) => nodes.has(unit_id));
    if (!declarations.length) return prepareOfflineGraphPlan(graph, []);
    const profiles = this.listHarnessProfiles();
    const revision = hasTable(this.db, "runtime_revisions") ? this.db.query<{ id: string }>(`SELECT id FROM runtime_revisions
      WHERE business_system_id=? AND target_kind='operator' AND target_id=? AND status='active' ORDER BY activated_at DESC,id DESC LIMIT 1`) : undefined;
    const cases = declarations.map(({ unit_id, sample }) => {
      const unit = units.find(({ id, kind }) => id === unit_id && kind === "operator");
      const resolution = unit && resolveOperatorBinding(unit, profiles);
      const binding = resolution && !("reason" in resolution) ? {
        unitId: unit_id, profileId: resolution.profile.id, runtime: resolution.definition.id, model: resolution.model,
        image: resolution.profile.image, network: resolution.profile.network ?? "none", baseUrl: resolution.profile.baseUrl,
        profileVersion: resolution.profile.updatedAt, revisionId: revision?.get(systemId, unit_id)?.id,
      } : undefined;
      return { sample: JSON.parse(sample) as ShadowOperatorCase, binding };
    });
    return prepareOfflineGraphPlan(graph, cases);
  }

  claimGraphOfflineShadow(systemId: string, releaseId: string) {
    return this.db.transaction(() => {
      const system = this.getBusinessSystem(systemId);
      if (system?.productionArchitecture) return { error: "architecture" as const };
      const row = this.db.query<GraphReleaseRow>("SELECT * FROM business_graph_releases WHERE business_system_id=? AND id=?").get(systemId, releaseId);
      if (!system || !row) return { error: "release" as const };
      const plan = this.offlineGraphPlan(systemId, parseJson(row.graph));
      if (!plan.cases.length) return { error: "samples" as const };
      const prior = graphRelease(row).offlineShadow;
      const claim = claimOfflineGraphPlan(plan, prior, this.uuid(), this.timestamp());
      if (!claim) return { error: "running" as const };
      this.db.query("UPDATE business_graph_releases SET offline_shadow=? WHERE business_system_id=? AND id=?").run(json(claim), systemId, releaseId);
      return { plan, attemptId: claim.attemptId };
    }).immediate();
  }

  saveGraphOfflineShadow(systemId: string, releaseId: string, attemptId: string, evidence: OfflineGraphEvidence) {
    return this.db.transaction(() => {
      const system = this.getBusinessSystem(systemId);
      const row = this.db.query<GraphReleaseRow>("SELECT * FROM business_graph_releases WHERE business_system_id=? AND id=?").get(systemId, releaseId);
      if (!row || graphRelease(row).offlineShadow?.attemptId !== attemptId) return undefined;
      if (!system || system.productionArchitecture || this.offlineGraphPlan(systemId, parseJson(row.graph)).digest !== evidence.digest) {
        this.db.query("UPDATE business_graph_releases SET offline_shadow=? WHERE business_system_id=? AND id=?")
          .run(json({ ...evidence, state: "not_performed" }), systemId, releaseId);
        return undefined;
      }
      this.db.query("UPDATE business_graph_releases SET offline_shadow=? WHERE business_system_id=? AND id=?").run(json(evidence), systemId, releaseId);
      return this.appendEvent("business.graph.offline_shadow.completed", { businessSystemId: systemId, releaseId, evidence });
    }).immediate();
  }

  private shadowBusinessGraph(systemId: string, graph: Record<string, unknown>, expectedInputChanges?: BusinessGraphInputChange[]): BusinessGraphShadowReport {
    const runs = this.db.query<{ id: string }>(businessGraphSampleRows).all(systemId, businessGraphSampleLimit);
    const plan = this.db.query<{ edges: string }>("SELECT edges FROM business_run_graphs WHERE run_id=?");
    const samples = runs.map(({ id }) => {
      const row = plan.get(id);
      return { id, edges: row ? JSON.parse(row.edges) as BusinessRunEdge[] : undefined, units: this.listUnitRuns(id) };
    });
    const records = this.resolveBusinessMaterialRefs(systemId, businessGraphSampleRefs(samples));
    const materials = new Map<string, string>();
    for (const { ref, record } of records) {
      if (!record) continue;
      const identity = businessGraphMaterialIdentity(record, this.artifactFileGrants(systemId, [record.id]));
      if (identity) materials.set(ref, identity);
    }
    return runBusinessGraphShadow(graph, samples, materials, expectedInputChanges);
  }

  listHarnessProfiles(applyLocalOverride = true): HarnessProfile[] {
    const local = applyLocalOverride && localProfileOverride(this.getPlatformRecord("platform_settings")?.value);
    const active = this.getPlatformRecord(activeForemanProfileKey)?.value.id;
    return this.db.query("SELECT * FROM harness_profiles ORDER BY role, CASE WHEN id=? THEN 0 ELSE 1 END, runtime").all(active ?? null).map((row: any) => ({
      id: row.id,
      runtime: row.runtime,
      role: row.role,
      interfaceType: row.interface_type === "anthropic" || row.interface_type === "gemini" ? row.interface_type : "openai",
      baseUrl: row.base_url,
      model: row.model,
      mode: row.mode,
      executionMode: row.execution_mode === "trusted_container" || row.image ? "trusted_container" : "native_host",
      thinkingEffort: savedThinkingEffort(row, row.thinking_effort),
      contextTokens: row.context_tokens ?? defaultContextTokens(row.role),
      maxTurns: row.max_turns ?? 20,
      image: row.image ?? undefined,
      imageOrigin: row.image_origin === "managed" || row.image_origin === "pinned" ? row.image_origin : undefined,
      network: row.network ?? undefined,
      harnessAccess: row.harness_access === "full_container" ? "full_container" : "standard",
      secretRef: row.secret_ref ?? undefined,
      verification: parseJson(row.verification) as HarnessProfile["verification"],
      updatedAt: row.updated_at,
      ...(local && { executionMode: "native_host" as const, network: undefined, image: undefined, imageOrigin: undefined, harnessAccess: "standard" as const }),
    }));
  }

  saveHarnessProfile(input: Omit<HarnessProfile, "updatedAt" | "id"> & { id?: string }): HarnessProfile {
    const updatedAt = this.timestamp();
    const value = { ...input, id: input.id ?? `${input.role}:${input.runtime}`, updatedAt };
    const existing = this.db.query<any>("SELECT * FROM harness_profiles WHERE id=?").get(value.id);
    const effective = {
      thinkingEffort: savedThinkingEffort({ runtime: value.runtime, model: value.model, base_url: value.baseUrl, execution_mode: value.executionMode, image: value.image }, value.thinkingEffort === undefined ? existing?.thinking_effort : value.thinkingEffort),
      contextTokens: value.contextTokens ?? existing?.context_tokens ?? defaultContextTokens(value.role),
      maxTurns: value.maxTurns ?? existing?.max_turns ?? 20,
    };
    const interfaceType = value.interfaceType === "anthropic" || value.interfaceType === "gemini"
      ? value.interfaceType
      : existing?.interface_type === "anthropic" || existing?.interface_type === "gemini" ? existing.interface_type : "openai";
    const harnessAccess = value.harnessAccess === "full_container" ? "full_container" : "standard";
    const params = [value.runtime, value.role, interfaceType, value.baseUrl, value.model, value.mode, value.executionMode ?? "native_host", value.image ?? null, value.imageOrigin ?? null,
      value.network ?? null, harnessAccess, value.secretRef ?? null, json(value.verification ?? {}), updatedAt,
      effective.thinkingEffort ?? "", effective.contextTokens, effective.maxTurns, value.id];
    if (existing) {
      this.db.query(`UPDATE harness_profiles SET runtime=?,role=?,interface_type=?,base_url=?,model=?,mode=?,execution_mode=?,image=?,image_origin=?,network=?,harness_access=?,secret_ref=?,verification=?,updated_at=?,thinking_effort=?,context_tokens=?,max_turns=? WHERE id=?`).run(...params);
    } else {
      this.db.query(`INSERT INTO harness_profiles (runtime,role,interface_type,base_url,model,mode,execution_mode,image,image_origin,network,harness_access,secret_ref,verification,updated_at,thinking_effort,context_tokens,max_turns,id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(...params);
    }
    return { ...value, harnessAccess, ...effective };
  }

  replaceManagedHarnessImage(profile: HarnessProfile, image: string): HarnessProfile | undefined {
    return this.db.transaction(() => {
      const updated = this.db.query(`UPDATE harness_profiles SET image=?,image_origin='managed'
        WHERE id=? AND runtime=? AND role=? AND (execution_mode='trusted_container' OR image IS NOT NULL)
          AND COALESCE(image,'')=? AND COALESCE(image_origin,'')=? AND updated_at=?`)
        .run(image, profile.id, profile.runtime, profile.role, profile.image ?? "", profile.imageOrigin ?? "", profile.updatedAt);
      return updated.changes ? this.listHarnessProfiles().find(({ id }) => id === profile.id) : undefined;
    }).immediate();
  }

  markHarnessVerification(id: string, state: string, reason?: string, details?: { reasonCode?: string; responseKind?: string; responseText?: string }, imageOrigin?: HarnessProfile["imageOrigin"]): HarnessProfile | undefined {
    const current = this.listHarnessProfiles().find((profile) => profile.id === id);
    if (!current) return undefined;
    // A temporary local projection omits container fields. A connectivity
    // check must never overwrite the stored image or its access policy.
    const checkedAt = this.timestamp();
    this.db.query("UPDATE harness_profiles SET verification=?,updated_at=?,image_origin=COALESCE(image_origin,?) WHERE id=?")
      .run(json({ state, reason, ...details, checkedAt }), checkedAt, imageOrigin ?? null, id);
    return this.listHarnessProfiles().find(item => item.id === id);
  }

  createIntake(input: IntakeInput, identity?: { projectId: string; sourceIds: readonly string[] }): Project {
    return this.db.transaction(() => {
      const system = input.business_system_id && this.getBusinessSystem(input.business_system_id);
      if (input.business_system_id && !system) {
        throw new FactoryError("BUSINESS_SYSTEM_NOT_FOUND", "business system was not found");
      }
      if (system && !input.skip_default_units && !system.productionArchitecture && !system.metadata.graph
        && this.db.query("SELECT 1 FROM business_graph_shadow_cases WHERE business_system_id=? LIMIT 1").get(system.id)) {
        const nodes = this.listBusinessUnits(system.id).filter(({ status }) => status !== "archived").map(({ id, kind }) => ({ id, type: kind }));
        this.updateBusinessSystemMetadata(system.id, { graph: { nodes, edges: this.businessGraph(system.id).edges } });
      }
      return this.insertIntake(input, identity);
    }).immediate();
  }

  private insertIntake(input: IntakeInput, identity?: { projectId: string; sourceIds: readonly string[] }): Project {
    const timestamp = this.timestamp();
    const projectMetadata = redactStoredValue({
      ...(input.metadata ?? {}),
      ...(typeof input.requirements === "string" && input.requirements.trim() ? { requirements: input.requirements.trim() } : {}),
    }) as Record<string, unknown>;
    const project: Project = { id: identity?.projectId ?? this.uuid(), businessSystemId: input.business_system_id,
      name: input.name ?? input.project_name ?? "Untitled project", metadata: projectMetadata,
      createdAt: timestamp, updatedAt: timestamp, sources: [], secretRequests: [] };
    this.db.query("INSERT INTO projects (id,business_system_id,name,metadata,created_at,updated_at) VALUES (?,?,?,?,?,?)")
      .run(project.id, project.businessSystemId ?? null, project.name, json(project.metadata), timestamp, timestamp);
    const addSource = (kind: ProjectSource["kind"], fields: { repoUrl?: string; fileRef?: string; localFolder?: string }, metadata: Record<string, unknown> = {}) => {
      const source: ProjectSource = { id: identity?.sourceIds[project.sources.length] ?? this.uuid(), projectId: project.id, kind, ...fields, metadata, createdAt: timestamp };
      const safeMetadata = redactStoredValue(metadata) as Record<string, unknown>;
      this.db.query("INSERT INTO project_sources (id,project_id,kind,repo_url,file_ref,local_folder,metadata,created_at) VALUES (?,?,?,?,?,?,?,?)")
        .run(source.id, source.projectId, source.kind, source.repoUrl ?? null, source.fileRef ?? null, source.localFolder ?? null, json(safeMetadata), timestamp);
      project.sources.push(source);
    };
    if (input.repo_url) addSource("repo_url", { repoUrl: input.repo_url });
    for (const fileRef of input.uploaded_file_refs ?? []) addSource("uploaded_file", { fileRef });
    for (const file of input.files ?? []) {
      const fileRef = file.ref ?? file.name;
      if (fileRef) addSource("uploaded_file", { fileRef }, {
        ...(file.name ? { name: file.name } : {}), ...(file.digest ? { digest: file.digest } : {}),
      });
    }
    if (input.local_folder) addSource("local_folder", { localFolder: input.local_folder });
    for (const source of input.portable_sources ?? []) {
      if (source.kind === "repo_url" && source.ref) addSource("repo_url", { repoUrl: source.ref }, source.metadata);
      else if (source.kind === "uploaded_file" && source.ref) addSource("uploaded_file", { fileRef: source.ref }, source.metadata);
      else if (source.kind === "local_folder") addSource("local_folder", {}, source.metadata);
    }
    for (const request of input.secret_requests ?? []) {
      const secret = this.createSecretRequest({ projectId: project.id, name: request.name, vaultRef: `vault://secret/${this.uuid()}`, metadata: redactStoredValue(request.metadata ?? {}) as Record<string, unknown> });
      if (!project.secretRequests.some(({ id }) => id === secret.id)) project.secretRequests.push(secret);
    }
    if (project.businessSystemId && !input.skip_default_units) {
      const operatorRuntime = typeof project.metadata.operator_runtime === "string" ? project.metadata.operator_runtime : null;
      const operatorModel = typeof project.metadata.operator_model === "string" ? project.metadata.operator_model : null;
      this.db.query(this.ignoreInsert("INSERT OR IGNORE INTO business_units (id,business_system_id,project_id,kind,name,harness_runtime,model,machine_ref,status,metadata,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)"))
        .run(`${project.id}:operator`, project.businessSystemId, project.id, "operator", `${project.name} Operator`, operatorRuntime, operatorModel, null, "pending", json({ source: "intake" }), timestamp, timestamp);
      const source = project.sources[0];
      const machineRef = source?.repoUrl ?? source?.fileRef ?? source?.kind ?? null;
      this.db.query(this.ignoreInsert("INSERT OR IGNORE INTO business_units (id,business_system_id,project_id,kind,name,harness_runtime,model,machine_ref,status,metadata,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)"))
        .run(`${project.id}:machine`, project.businessSystemId, project.id, "machine", project.name, null, null, machineRef, "ready", json({ source_count: project.sources.length, source_kind: source?.kind }), timestamp, timestamp);
    }
    return project;
  }

  listBusinessUnits(businessSystemId: string): BusinessUnit[] {
    return this.db.query(`SELECT * FROM business_units WHERE business_system_id=? AND NOT EXISTS (
      SELECT 1 FROM business_recycle_bin AS recycle WHERE recycle.business_system_id=business_units.business_system_id)
      ORDER BY kind,created_at,id`).all(businessSystemId).map((row) => this.businessUnitFromRow(row));
  }

  createBusinessUnit(input: Omit<BusinessUnit, "createdAt" | "updatedAt">): BusinessUnit {
    return this.db.transaction(() => {
      if (!this.getBusinessSystem(input.businessSystemId)) {
        throw new FactoryError("BUSINESS_SYSTEM_NOT_FOUND", "business system was not found");
      }
      const timestamp = this.timestamp();
      const metadata = redactStoredValue(input.metadata ?? {}) as Record<string, unknown>;
      this.db.query("INSERT INTO business_units (id,business_system_id,project_id,kind,name,harness_runtime,profile_id,model,machine_ref,status,metadata,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)")
        .run(input.id, input.businessSystemId, input.projectId ?? null, input.kind, input.name, input.harnessRuntime ?? null,
          input.profileId ?? null, input.model ?? null, input.machineRef ?? null, input.status, json(metadata), timestamp, timestamp);
      return { ...input, metadata, createdAt: timestamp, updatedAt: timestamp };
    }).immediate();
  }

  getBusinessUnit(id: string): BusinessUnit | undefined {
    const row = this.db.query(`SELECT * FROM business_units WHERE id=? AND NOT EXISTS (
      SELECT 1 FROM business_recycle_bin AS recycle WHERE recycle.business_system_id=business_units.business_system_id)`).get(id);
    return row ? this.businessUnitFromRow(row) : undefined;
  }

  updateOperatorBinding(businessSystemId: string, id: string, binding: OperatorBinding): BusinessUnit | undefined {
    return this.db.transaction(() => {
      if (!this.getBusinessSystem(businessSystemId)) return undefined;
      const timestamp = this.timestamp();
      const current = this.db.query("SELECT metadata,profile_id FROM business_units WHERE id=? AND business_system_id=? AND kind='operator'").get(id, businessSystemId) as { metadata?: string; profile_id: string | null } | undefined;
      if (!current) return undefined;
      const metadata = { ...parseJson(current.metadata), operator_mode: "harness" };
      this.db.query("UPDATE business_units SET harness_runtime=?, profile_id=?, model=?, metadata=?, updated_at=? WHERE id=? AND business_system_id=? AND kind='operator'")
        .run(binding.harnessRuntime, binding.profileId === undefined ? current.profile_id : binding.profileId, binding.model ?? null, json(metadata), timestamp, id, businessSystemId);
      return this.getBusinessUnit(id);
    }).immediate();
  }

  updateBusinessUnitScript(businessSystemId: string, id: string, source: string, updatedBy = "foreman",guard?:ScriptGuard): BusinessUnit | undefined {
    return this.db.transaction(() => {
      if (!this.getBusinessSystem(businessSystemId)) return undefined;
      const current = this.db.query("SELECT * FROM business_units WHERE id=? AND business_system_id=? AND kind='operator'").get(id, businessSystemId) as any;
      if (!current) return undefined;
      if(guard) {
        if(guard.owner&&!this.db.query(graphOwnerQuery).get(...graphOwnerParams(guard.owner,businessSystemId)))
          throw new FactoryError("FOREMAN_CLAIM_INACTIVE","当前工单已失效");
        const unit=this.businessUnitFromRow(current);
        if(guard.projectId&&guard.projectId!==unit.projectId)throw new FactoryError("FORBIDDEN_SCOPE","工位归属已变化");
        const prior=unit.metadata.script as {source?:string}|undefined;
        if(unit.metadata.operator_mode==="script"&&prior?.source===source)return unit;
        if(scriptRevision(unit)!==guard.expected||hasTable(this.db,"management_conflicts")&&this.db.query(pendingProduction).get(scriptTarget(businessSystemId,id)))
          throw new FactoryError("BUSINESS_SCRIPT_REVISION_CONFLICT","脚本已变化");
        this.setPlatformRecord(priorScriptKey(unit),{baseRevision:guard.expected});
      }
      const timestamp = this.timestamp();
      const metadata = redactStoredValue({
        ...parseJson(current.metadata),
        operator_mode: "script",
        script: { language: "javascript", source, updated_at: timestamp, updated_by: updatedBy },
      }) as Record<string, unknown>;
      this.db.query("UPDATE business_units SET metadata=?, updated_at=? WHERE id=? AND business_system_id=? AND kind='operator'")
        .run(json(metadata), timestamp, id, businessSystemId);
      return this.businessUnitFromRow(this.db.query("SELECT * FROM business_units WHERE id=? AND business_system_id=? AND kind='operator'").get(id, businessSystemId));
    }).immediate();
  }

  findBusinessRun(input: { businessSystemId: string; externalId?: string; idempotencyKey?: string }): BusinessRun | undefined {
    const row = input.idempotencyKey
      ? this.db.query(`SELECT * FROM business_runs WHERE business_system_id=? AND idempotency_key=? AND NOT EXISTS (
          SELECT 1 FROM business_recycle_bin AS recycle WHERE recycle.business_system_id=business_runs.business_system_id)`).get(input.businessSystemId, input.idempotencyKey)
      : input.externalId
      ? this.db.query(`SELECT * FROM business_runs WHERE business_system_id=? AND external_id=? AND NOT EXISTS (
          SELECT 1 FROM business_recycle_bin AS recycle WHERE recycle.business_system_id=business_runs.business_system_id)`).get(input.businessSystemId, input.externalId)
      : undefined;
    return row ? this.businessRunFromRow(row) : undefined;
  }

  /** Writers stage durable outbox records in the same transaction as the transition. */
  onDeliveryTransition(write: (event: Event) => void) {
    this.deliveryWriters.add(write);
    return () => this.deliveryWriters.delete(write);
  }

  hasCommittedEvent(event: Event): boolean {
    return Boolean(this.db.query("SELECT 1 FROM business_events WHERE seq=? AND id=?").get(event.seq, event.id));
  }

  private stageRunEvent(type: string, data: Record<string, unknown>) {
    return this.stageDelivery(this.appendEvent(type, { ...data, deliveryStaged: this.deliveryWriters.size > 0 }));
  }

  private stageDelivery(event: Event) {
    for (const write of this.deliveryWriters) write(event);
    return event;
  }

  private recordRunTransition(runId: string, status: "running" | "completed" | "failed") {
    const run = this.getBusinessRun(runId);
    if (!run) return;
    const outputs = status === "running" ? undefined : [...new Set(this.listUnitRuns(runId).flatMap(unit => unit.outputs))];
    this.stageRunEvent(status === "running" ? "run.started" : "run." + status,
      { runId, businessSystemId: run.businessSystemId, status, outputs });
  }

  private startBusinessRun(runId: string, at: string) {
    const changed = this.db.query("UPDATE business_runs SET status='running', updated_at=? WHERE id=? AND status='queued'").run(at, runId);
    if (changed.changes) this.recordRunTransition(runId, "running");
  }

  private updateRunProgress(runId: string, status: "queued" | "running" | "completed" | "failed", at: string) {
    const changed = this.db.query("UPDATE business_runs SET status=?,updated_at=? WHERE id=? AND status<>? AND status NOT IN ('completed','cancelled','paused')")
      .run(status, at, runId, status);
    if (changed.changes && status !== "queued") this.recordRunTransition(runId, status);
    else if (!changed.changes) this.db.query("UPDATE business_runs SET updated_at=? WHERE id=? AND status=?").run(at, runId, status);
  }

  rebuildBusinessRun(systemId: string, source: RebuildSource) {
    return this.db.transaction(() => {
      const system = this.getBusinessSystem(systemId);
      const original = this.getBusinessRun(source.runId);
      const owner = this.db.query<RebuildOwner>(rebuildOwner)
        .get(systemId, source.runId, source.unitRunId, source.attempt, source.inboxId);
      if (!system || !original || original.businessSystemId !== systemId || !owner) throw new RunRebuildError("UNAVAILABLE");
      const prior = this.db.query<RebuildLink>(rebuildLink).get(source.runId);
      if (prior) {
        const existing = this.getBusinessRun(prior.run_id);
        const receipt = rebuildReceipt(source, existing, prior, source.projectId, owner);
        return { receipt, events: [] as Event[] };
      }
      const before = this.db.query<RebuildUnit>(rebuildUnits).all(original.id);
      const risk = this.db.query(replayRisk()).get(original.id);
      const plan = rebuildPlan(system, original, source, owner, before, Boolean(risk));
      const events: Event[] = [];
      const run = this.createBusinessRun(systemId, plan.trigger, plan.metadata, plan.inputs, plan.dispatch, {}, plan.factory,
        { mailboxProjectId: plan.mailboxProjectId, createdEvents: events });
      if (!run) throw new RunRebuildError("UNAVAILABLE");
      const after = this.db.query<RebuildUnit>(rebuildUnits).all(run.id);
      const contract = checkRebuiltUnits(source, before, after);
      const receipt = rebuildReceipt(source, run);
      const at = this.timestamp();
      for (const [sql, ...values] of rebuildWrites(source, owner, run, contract.digest, at)) this.db.query(sql).run(...values);
      this.recordActionReceiptInTransaction(`action:${owner.signal_id}`, "applied", receipt, "operator-resource-rebuilt", at);
      events.push(this.appendEvent("run.rebuilt", { ...receipt, runId: run.id, businessSystemId: systemId }));
      return { receipt, events };
    }).immediate();
  }

  createBusinessRun(businessSystemId: string, trigger = "manual", metadata: Record<string, unknown> = {}, inputs: string[] = [], dispatch = false, identity: { externalId?: string; idempotencyKey?: string } = {}, factory?: FactoryRunRequest, options?: { factoryRootRunId?: string; parameters?: unknown; upstream?: FactoryInputSelection; rawInputs?: string[]; mailboxProjectId?: string; verificationFor?: OperatorFaultVerification; createdEvents?: Event[]; creationDetails?: Record<string, unknown> }): BusinessRun | undefined {
    const externalId = identity.externalId?.trim() || undefined;
    const idempotencyKey = identity.idempotencyKey?.trim() || undefined;
    const existing = this.findBusinessRun({ businessSystemId, externalId, idempotencyKey });
    if (existing) return existing;
    try {
      return this.db.transaction(() => {
      const system = this.getBusinessSystem(businessSystemId);
      if (!system) return undefined;
      if (businessSystemDisabled(system)) throw new Error("BUSINESS_SYSTEM_DISABLED");
      const denied = this.businessRunAcceptanceFailure(system);
      if (denied) throw new Error(denied.code);
      const selected = options?.upstream;
      const upstream = selected?.refs.length ? this.factoryRunInputCandidates(businessSystemId, selected.canRead, selected.refs) : [];
      const upstreamByRef = new Map(upstream.map((candidate) => [candidate.ref, candidate]));
      if (selected?.refs.some((ref) => !upstreamByRef.has(ref))) throw new Error(upstreamInputUnavailable.code);
      if (options?.rawInputs?.length) {
        const raw = new Set(this.rawRunInputs(businessSystemId).map(({ id }) => `material://${id}`));
        if (options.rawInputs.some((ref) => !raw.has(ref))) throw new Error(rawInputUnavailable.code);
      }
      const architecture = readBusinessArchitecture(system);
      const inputGraph = architecture ? architectureInputGraph(architecture) : system.metadata.graph;
      const missingExternalInputs = architecture ? architectureInputGraph(architecture).missingExternalInputs : [];
      if (missingExternalInputs.length) throw new Error("BUSINESS_INPUT_CONTRACT_MISSING");
      const runInputs = businessRunInputs(inputGraph, [...inputs, ...(options?.rawInputs ?? []), ...(selected?.refs ?? [])], options?.parameters);
      const releaseId = system.metadata.graphReleaseId;
      const publication=typeof releaseId==="string" ? localPublication(this.db,businessSystemId,releaseId) : undefined;
      const availableUnits = this.listBusinessUnits(businessSystemId).map(unit=>
        unit.status==="archived"?unit:publishedUnit(publication,unit));
      const units = availableUnits.filter((unit) => unit.status !== "archived" && !callableMachineUnit(unit));
      const graph = this.businessGraph(businessSystemId);
      const executionUnits = graph.nodes ? units.filter((unit) => graph.nodes!.has(unit.id)) : units;
      if (options?.mailboxProjectId) {
        const visible = this.listBusinessUnits(businessSystemId).filter(u => u.projectId === options.mailboxProjectId && u.status !== "archived");
        requireProjectRunScope(options.mailboxProjectId, visible, executionUnits, architecture, this.resolveBusinessMaterialRefs(businessSystemId, inputs));
      }
      const timestamp = this.timestamp();
      const { graphReleaseId: _requestedRelease, publishedReleaseId: _suppliedPublication, factoryMode: _suppliedMode, ...runMetadata } = metadata;
      const binding=runMetadata.kernel as {registry_root?:unknown;registry_snapshot?:{tree_digest:string;payload_digest:string}}|undefined;
      const registry=binding?.registry_root==="registry://configured"&&binding.registry_snapshot
        ?registryRelease(binding,binding.registry_snapshot):undefined;
      const safeMetadata = redactStoredValue({ ...runMetadata, ...(factory ? { factoryMode: factory.mode } : {}),
        ...(publication?.strict && {publishedReleaseId:publication.publicationId}),
        ...(typeof releaseId === "string" ? { graphReleaseId: releaseId } : {}) }) as Record<string, unknown>;
      const run: BusinessRun = { id: this.uuid(), businessSystemId, externalId, idempotencyKey, status: executionUnits.length ? "queued" : "failed", trigger, metadata: safeMetadata, createdAt: timestamp, updatedAt: timestamp };
      this.db.query("INSERT INTO business_runs (id,business_system_id,status,trigger,metadata,external_id,idempotency_key,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)")
        .run(run.id, businessSystemId, run.status, trigger, json(safeMetadata), externalId ?? null, idempotencyKey ?? null, timestamp, timestamp);
      for (const { id, ref } of upstream) this.db.query(insertRunUpstreamInput).run(run.id, id, ref);
      if (dispatch && run.status === "queued") this.authorizeBusinessRunDispatch(run.id);
      const edges = graph.edges;
      this.db.query("INSERT INTO business_run_graphs (run_id, edges, nodes) VALUES (?,?,?)")
        .run(run.id, json(edges), graph.nodes ? json([...graph.nodes]) : null);
      this.indexRunEdges(run.id, edges);
      const definitions = new Map(availableUnits.map(unit => [unit.id, unit]));
      const selectedRecords=this.resolveBusinessRunMaterialRefs(businessSystemId,run.id,architecture?runInputs:
        runInputs.filter(ref=>/^(?:material|artifact|record):\/\//.test(ref)));
      const contracts = freezeProduction(architecture, selectedRecords, definitions);
      if (dispatch) requireProductionMachines(businessSystemId, contracts.values(), definitions);
      const captured:CapturedUnit[]=[];
      const activeRevision=hasTable(this.db,"runtime_revisions") ? this.db.query<{id:string}>(
        "SELECT id FROM runtime_revisions WHERE business_system_id=? AND target_kind=? AND target_id=? AND status='active' ORDER BY activated_at DESC,id DESC LIMIT 1") : undefined;
      const insert = this.db.query("INSERT INTO unit_runs (id,run_id,unit_id,status,session_id,inputs,outputs,error,created_at,updated_at,production_contract) VALUES (?,?,?,'queued',NULL,?,'[]',NULL,?,?,?)");
      for (const unit of executionUnits) {
        const contract = contracts.get(unit.id);
        const unitRunId=this.uuid();
        captured.push({unit,unitRunId,revisionId:activeRevision?.get(businessSystemId,unit.kind,unit.id)?.id,contractDigest:contract?.digest});
        insert.run(unitRunId, run.id, unit.id, json(contract ? externalInputs(contract) : runInputs), timestamp, timestamp, contract ? json(contract) : null);
      }
      for(const write of freezeRunHistory("sqlite",run,edges,captured,availableUnits.filter(m=>
        publication?.strict && m.kind==="machine" && m.status!=="archived" || [...contracts.values()].some(c=>c.primaryMachineId===m.id)),selectedRecords,architecture,publication,registry))
        this.db.query(write.sql).run(...write.args);
      if (options?.verificationFor) {
        const source = options.verificationFor;
        const fault = this.db.query<{ details: string; unit_id: string }>(operatorFaultVerificationSource)
          .get(businessSystemId, source.runId, source.unitRunId, source.attempt, source.inboxId);
        const unit = executionUnits.find(({ id }) => id === fault?.unit_id);
        const contract = fault && (JSON.parse(fault.details) as OperatorFaultDetails).outputContract;
        if (factory?.mode !== "debug" || !unit || contract === undefined || (contracts.get(unit.id)?.digest ?? operatorFaultContract(unit)) !== contract) {
          throw new Error(operatorFaultVerificationUnavailable);
        }
        if (this.db.query(replayRisk()).get(source.runId)) throw new RunRebuildError("UNSAFE");
        this.db.query(insertOperatorFaultVerification).run(run.id, source.unitRunId, source.attempt, unit.id, contract);
      }
      if (factory?.mode === "start" && run.status === "queued") this.planFactoryRunContinuations(run, options?.factoryRootRunId, factory.canStartTarget, factory.join);
      if (options?.createdEvents) {
        const details = trigger === "ingress" ? { ...options.creationDetails, run_id: run.id }
          : { ...run, ...options.creationDetails, units: this.listUnitRuns(run.id) };
        options.createdEvents.push(this.stageRunEvent("business-run.created",
          { ...details, runId: run.id, businessSystemId, trigger, status: run.status }));
      }
      if (run.status === "failed") this.recordRunTransition(run.id, "failed");
      return run;
      }).immediate();
    } catch (error) {
      if (externalId || idempotencyKey) {
        const duplicate = this.findBusinessRun({ businessSystemId, externalId, idempotencyKey });
        if (duplicate) return duplicate;
      }
      throw error;
    }
  }

  businessRunAcceptanceFailure(system: BusinessSystem) {
    return runAcceptanceFailure(system, typeof system.metadata.bundleInstallationId === "string" ? this.listBusinessSystems(true) : []);
  }

  private planFactoryRunContinuations(run: BusinessRun, rootRunId = run.id, canStartTarget?: FactoryRunRequest["canStartTarget"], join?: FactoryJoin): void {
    let edges: FactoryRunEdge[];
    if (rootRunId === run.id) {
      edges = factoryRunPlan(this.db.query<FactoryRunEdge>(selectFactoryRunEdges).all(), run.businessSystemId, canStartTarget, join);
      if (!edges.length) return;
      this.db.query("INSERT INTO factory_run_plans(root_run_id,edges) VALUES (?,?)").run(rootRunId, json(edges));
    } else {
      const plan = this.db.query<{ edges: string }>("SELECT edges FROM factory_run_plans WHERE root_run_id=?").get(rootRunId);
      edges = plan ? JSON.parse(plan.edges) as FactoryRunEdge[] : [];
    }
    const insert = this.db.query(insertFactoryRunContinuation);
    for (const edge of edges) {
      if (edge.source_system_id === run.businessSystemId) insert.run(run.id, edge.target_system_id, rootRunId);
    }
  }

  listPendingFactoryRunContinuations(sourceRunId?: string) {
    const sql = selectPendingFactoryRunContinuations + (sourceRunId ? " AND continuation.source_run_id=?" : "")
      + " ORDER BY continuation.source_run_id,continuation.target_system_id";
    return this.db.query<FactoryRunContinuationRow>(sql).all(...(sourceRunId ? [sourceRunId] : [])).map(factoryRunContinuation);
  }

  factoryContinuations(targetSystemId: string, canRead: (systemId: string) => boolean) {
    const history = factoryHistory(canRead);
    const query = this.db.query<FactoryStateRow>(selectTargetContinuations);
    for (let offset = 0; ; ) {
      const rows = query.all(targetSystemId, offset);
      for (const check of history.append(rows)) check.accept(this.db.query<{ id: string }>(check.sql).all(...check.params));
      if (history.complete(rows)) return history.items;
      offset += rows.length;
    }
  }

  resolveFactoryRunContinuation(sourceRunId: string, targetSystemId: string, result: FactoryAdmission) {
    return this.db.transaction(() => {
      const lock = !this.db.dialect || this.db.dialect === "sqlite" ? "" : " FOR UPDATE";
      const resume = "resume" in result ? result.resume : undefined;
      const expected = resume ? "waiting_inputs" : "pending";
      const row = this.db.query<FactoryRunContinuationRow>(selectFactoryRunContinuation + lock).get(sourceRunId, targetSystemId, expected);
      if (!row) return undefined;
      const system = this.getBusinessSystem(targetSystemId);
      const unavailable = factoryTargetUnavailable(system) ?? (system && this.businessRunAcceptanceFailure(system)?.code);
      const events: Event[] = [];
      const plan = this.db.query<{ edges: string }>(selectFactoryPlan).get(row.root_run_id);
      if (!plan) return undefined;
      const edges = JSON.parse(plan.edges) as FactoryRunEdge[];
      const policy = edges.find(edge => edge.target_system_id === targetSystemId)?.policy ?? "per_source";
      const claim = policy !== "per_source" ? this.db.query<FactoryJoinClaim>(selectJoinClaim + lock).get(row.root_run_id, targetSystemId) : undefined;
      const sources = policy === "all_success" ? this.db.query<FactoryRunContinuationRow>(selectJoinSources + lock).all(row.root_run_id, targetSystemId) : [];
      const decision = factoryJoinDecision(row, edges, claim, sources, result, system, unavailable);
      if (!decision) return undefined;
      if (decision.acquire) {
        this.db.query(insertJoinClaim).run(row.root_run_id, targetSystemId, sourceRunId, json(decision.sourceRunIds));
        this.db.query(releaseJoinWaits).run(row.root_run_id, targetSystemId);
      }
      const run = "metadata" in result && decision.status === "started"
        ? this.createBusinessRun(targetSystemId, "factory-line", result.metadata, resume?.inputs ?? [], resume?.dispatch ?? true,
          {}, { mode: "start" }, { factoryRootRunId: row.root_run_id, createdEvents: events,
            parameters: resume?.parameters, rawInputs: resume?.rawInputs, upstream: resume?.upstream })
        : undefined;
      const reason = decision.reason ?? (run?.status === "failed" ? "NO_EXECUTABLE_WORKSTATIONS" : undefined);
      const status = run?.status === "failed" ? "failed" : decision.status;
      this.db.query(updateFactoryRunContinuation).run(status, run?.id ?? null, reason ?? null, sourceRunId, targetSystemId, expected);
      if (run) {
        if (run.metadata.kernel && typeof run.metadata.kernel === "object") {
          events.push(this.appendEvent("business-run.kernel.bound", { runId: run.id, ...run.metadata.kernel }));
        }
      }
      events.push(this.appendEvent(factoryRunDispatchEvent, { ...factoryRunContinuation(row), policy, status, childRunId: run?.id, reason }));
      return { run, events };
    }).immediate();
  }

  /**
   * Validate references that claim to address a business record. External
   * ingress references such as cas:// URLs are allowed until a Source binds
   * them to a record. Explicit business references must resolve in this
   * business system so a run cannot silently consume another system's data.
   */
  invalidBusinessInputRefs(businessSystemId: string, refs: readonly string[], requireComplete = false): string[] {
    const invalid: string[] = [];
    for (const ref of new Set(refs)) {
      if (!/^(?:artifact|material|record):\/\//.test(ref)) continue;
      const record = this.resolveBusinessMaterialRefs(businessSystemId, [ref], requireComplete)[0]?.record;
      if (!record || (requireComplete && record.status === "partial")) invalid.push(ref);
    }
    return invalid;
  }

  factoryRunInputCandidates(targetSystemId: string, canRead: FactoryInputAccess, refs?: string[]) {
    const { sql, params } = factoryInputAssetsQuery(targetSystemId, refs);
    const assets = this.db.query<FactoryInputAssetRow>(sql).all(...params);
    const outputs = assets.length ? this.db.query<FactoryInputOutputRow>(selectFactoryInputOutputs).all(targetSystemId) : [];
    return factoryInputCandidates(assets, outputs, canRead, (row) => this.artifactFromRow(row));
  }

  rawRunInputs(systemId: string) {
    const assets = this.db.query<FactoryInputAssetRow>(selectLocalInputAssets).all(systemId);
    const outputs = assets.length ? this.db.query<FactoryInputOutputRow>(selectLocalInputOutputs).all(systemId) : [];
    return rawFactoryInputs(assets, outputs, (row) => this.artifactFromRow(row));
  }

  resolveBusinessRunMaterialRefs(businessSystemId: string, runId: string, refs: readonly string[]): RunMaterialReference[] {
    const upstream = this.db.query(selectRunUpstreamInput);
    const files = this.db.query<RunInputFileRow>(selectRunUpstreamInputFiles);
    return this.resolveBusinessMaterialRefs(businessSystemId, refs, true).map(({ ref, record }) => {
      const granted = upstream.get(runId, businessSystemId, ref);
      if (!granted) return { ref, record };
      if (!deliveryAvailable(granted)) return { ref };
      const artifact = this.artifactFromRow(granted);
      const upstreamFiles = artifact.files?.length ? files.all(runId, businessSystemId, ref).map(runInputFileFromRow) : [];
      return { ref, record: artifact, upstream: true, upstreamFiles };
    });
  }

  invalidBusinessRunInputRefs(businessSystemId: string, runId: string, refs: readonly string[]): string[] {
    return this.resolveBusinessRunMaterialRefs(businessSystemId, runId, refs.filter((ref) => /^(?:artifact|material|record):\/\//.test(ref)))
      .flatMap(({ ref, record }) => record ? [] : [ref]);
  }

  authorizeBusinessRunDispatch(runId: string): void {
    this.db.query(this.ignoreInsert(`INSERT OR IGNORE INTO business_run_dispatch (run_id)
      SELECT id FROM business_runs WHERE id=? AND status IN ('queued','running','failed') AND NOT EXISTS (
        SELECT 1 FROM business_recycle_bin AS recycle WHERE recycle.business_system_id=business_runs.business_system_id)`)).run(runId);
  }

  cancelBusinessRun(runId: string): BusinessRun | undefined {
    return this.db.transaction(() => {
      const run = this.getBusinessRun(runId);
      if (!run || ["completed", "cancelled"].includes(run.status)) return run;
      if (run.status === "failed" && !this.db.query("SELECT 1 FROM unit_runs WHERE run_id=? AND status IN ('queued','running','paused','waiting_resources') LIMIT 1").get(runId)
        && !this.db.query(operatorFaultSignals).get(runId)
        && !this.db.query(`${recoverableOperatorFaults} AND unit.run_id=?`).get(...recoverableOperatorFaultParams, runId)) return run;
      const timestamp = this.timestamp();
      const activeProjects = this.db.query<{project_id: string | null}>(runningUnitActivityProjects).all(runId);
      this.db.query("UPDATE business_runs SET status='cancelled', updated_at=? WHERE id=?").run(timestamp, runId);
      this.db.query("UPDATE unit_runs SET status='cancelled', error='run-cancelled', updated_at=? WHERE run_id=? AND status IN ('queued','running','paused','waiting_resources')").run(timestamp, runId);
      for (const [sql, ...params] of retireOperatorWaits(true, false, timestamp, runId)) this.db.query(sql).run(...params);
      this.db.query("UPDATE machine_attempts SET status='failed', error='run-cancelled', finished_at=? WHERE unit_run_id IN (SELECT id FROM unit_runs WHERE run_id=?) AND status='running'").run(timestamp, runId);
      this.db.query("DELETE FROM unit_run_owners WHERE unit_run_id IN (SELECT id FROM unit_runs WHERE run_id=?)").run(runId);
      this.db.query("DELETE FROM business_run_dispatch WHERE run_id=?").run(runId);
      this.db.query(cancelOperatorCredentialCards).run(timestamp, runId);
      this.db.query(`UPDATE foreman_outbox SET status='cancelled',business_status='no_change',business_reason='run-cancelled',completed_at=?
        WHERE status IN ('queued','claimed') AND id IN (${operatorFaultEnvelopes})`).run(timestamp, runId);
      this.db.query(`UPDATE operator_foreman_signals SET status='cancelled',updated_at=? WHERE id IN (${operatorFaultSignals})`).run(timestamp, runId);
      this.db.query(`UPDATE action_requests SET status='cancelled',updated_at=? WHERE source='operator_signal' AND source_id IN (${operatorFaultSignals})`).run(timestamp, runId);
      this.db.query("UPDATE operator_faults SET status='cancelled',updated_at=? WHERE status IN ('open','waiting_human') AND unit_run_id IN (SELECT id FROM unit_runs WHERE run_id=?)").run(timestamp, runId);
      for (const { project_id } of activeProjects) this.appendUnitActivityChanged(run.businessSystemId, project_id);
      return this.getBusinessRun(runId);
    }).immediate();
  }

  /** Pause an active run while retaining the Harness session/checkpoint for continuation. */
  pauseBusinessRun(runId: string): BusinessRun | undefined {
    return this.db.transaction(() => {
      const run = this.getBusinessRun(runId);
      if (!run || !["queued", "running"].includes(run.status)) return run;
      const timestamp = this.timestamp();
      const activeProjects = this.db.query<{ project_id: string | null }>(runningUnitActivityProjects).all(runId);
      this.db.query("UPDATE business_runs SET status='paused', updated_at=? WHERE id=? AND status IN ('queued','running')").run(timestamp, runId);
      this.db.query(pauseActiveUnits).run(timestamp, runId);
      this.db.query("UPDATE machine_attempts SET status='failed', error='run-paused', finished_at=? WHERE unit_run_id IN (SELECT id FROM unit_runs WHERE run_id=? AND status='paused') AND status='running'").run(timestamp, runId);
      this.db.query("DELETE FROM unit_run_owners WHERE unit_run_id IN (SELECT id FROM unit_runs WHERE run_id=? AND status='paused')").run(runId);
      this.db.query("DELETE FROM business_run_dispatch WHERE run_id=?").run(runId);
      for (const { project_id } of activeProjects) this.appendUnitActivityChanged(run.businessSystemId, project_id);
      this.appendEvent("business.run.paused", { runId, businessSystemId: run.businessSystemId });
      return this.getBusinessRun(runId);
    }).immediate();
  }

  /** Continue a paused run with its persisted Harness session/checkpoint. */
  resumeBusinessRun(runId: string): BusinessRun | undefined {
    return this.db.transaction(() => {
      const run = this.getBusinessRun(runId);
      if (!run || run.status !== "paused") return run;
      const timestamp = this.timestamp();
      this.db.query(resumePausedUnits).run(timestamp, runId);
      this.db.query(resumePausedRun).run(timestamp, runId);
      this.authorizeBusinessRunDispatch(runId);
      this.appendEvent("business.run.resumed", { runId, businessSystemId: run.businessSystemId });
      return this.getBusinessRun(runId);
    }).immediate();
  }

  retryBusinessRun(runId: string): BusinessRun | undefined {
    return this.db.transaction(() => {
      const run = this.getBusinessRun(runId);
      if (!run || !["failed", "cancelled"].includes(run.status) || this.db.query(rebuildLink).get(runId)) return run;
      if (this.db.query(pendingReview).get(runId)) return;
      const timestamp = this.timestamp();
      const activeProjects = this.db.query<{project_id: string | null}>(runningUnitActivityProjects).all(runId);
      this.db.query("DELETE FROM unit_run_owners WHERE unit_run_id IN (SELECT id FROM unit_runs WHERE run_id=?)").run(runId);
      this.db.query("UPDATE machine_attempts SET status='failed', error=coalesce(error,'run-retried'), finished_at=? WHERE unit_run_id IN (SELECT id FROM unit_runs WHERE run_id=?) AND status='running'").run(timestamp, runId);
      this.db.query(`
        UPDATE unit_runs SET status='queued', session_id=NULL, outputs='[]', error=NULL, waiting_foreman_id=NULL, accepted_output_contract=NULL,production_receipt=NULL, updated_at=?,
          attempt=attempt+1
        WHERE run_id=? AND status!='completed' AND NOT (
          status='waiting_resources' AND EXISTS (
            SELECT 1 FROM operator_foreman_signals
            WHERE unit_run_id=unit_runs.id AND foreman_inbox_id=unit_runs.waiting_foreman_id
              AND kind='permission_request' AND source='platform' AND required_resource='sandbox-network'
          )
        )
      `).run(timestamp, runId);
      for (const [sql, ...params] of retireOperatorWaits(false, false, timestamp, runId)) this.db.query(sql).run(...params);
      this.db.query(`UPDATE foreman_outbox SET status='cancelled',business_status='no_change',business_reason='operator-attempt-retried',completed_at=?
        WHERE status='queued' AND id IN (${operatorFaultEnvelopes} AND fault.attempt<unit.attempt)`).run(timestamp, runId);
      this.db.query("UPDATE business_runs SET status='queued', updated_at=? WHERE id=?").run(timestamp, runId);
      this.authorizeBusinessRunDispatch(runId);
      for (const { project_id } of activeProjects) this.appendUnitActivityChanged(run.businessSystemId, project_id);
      return this.getBusinessRun(runId);
    }).immediate();
  }

  retryUnitFault(systemId: string, source: OperatorFaultVerification): BusinessRun | undefined {
    return this.db.transaction(() => {
      const system = this.getBusinessSystem(systemId);
      if (!system || businessSystemDisabled(system)) return;
      const fault = this.db.query<{ details: string; signal_id: string }>(operatorFaultVerificationSource)
        .get(systemId, source.runId, source.unitRunId, source.attempt, source.inboxId);
      if (!fault) return;
      checkFaultRetryBinding(system, this.db.query<FrozenRow>(selectFrozen).get(source.unitRunId));
      if (this.db.query(retryRisk()).get(source.unitRunId)) throw new RunRebuildError("UNSAFE");
      const at = this.timestamp();
      this.db.query("DELETE FROM unit_run_owners WHERE unit_run_id=?").run(source.unitRunId);
      this.db.query("UPDATE machine_attempts SET status='failed',error='run-retried',finished_at=? WHERE unit_run_id=? AND status='running'")
        .run(at, source.unitRunId);
      this.db.query(retryFaultedUnit).run(at, source.runId, source.unitRunId);
      this.db.query("UPDATE operator_faults SET details=? WHERE signal_id=?").run(
        json({ ...parseJson(fault.details), foremanRetryTo: source.attempt + 1 }), fault.signal_id);
      for (const [sql, ...params] of retireOperatorWaits(false, false, at, source.runId)) this.db.query(sql).run(...params);
      this.db.query("UPDATE business_runs SET status='queued',updated_at=? WHERE id=? AND status='failed'").run(at, source.runId);
      this.authorizeBusinessRunDispatch(source.runId);
      return this.getBusinessRun(source.runId);
    }).immediate();
  }

  /** Resumes an Operator that paused while waiting for a Foreman capability action. */
  resumeForemanAction(runId: string, unitRunId: string, foremanInboxId?: string): BusinessRun | undefined {
    return this.db.transaction(() => {
      const run = this.getBusinessRun(runId);
      const unitRun = this.getUnitRun(runId, unitRunId);
      if (!run || run.status === "cancelled" || run.status === "completed" || !unitRun || unitRun.status !== "waiting_resources" || unitRun.error !== "waiting-foreman-action") return undefined;
      const wait = this.db.query<{ waiting_foreman_id: string | null }>("SELECT waiting_foreman_id FROM unit_runs WHERE id=?").get(unitRunId);
      if (wait?.waiting_foreman_id && wait.waiting_foreman_id !== foremanInboxId) return undefined;
      if (this.db.query(resourceWaitFence)
        .get(unitRunId, foremanInboxId ?? null, unitRun.attempt)) return;
      if (foremanInboxId && this.db.query(`
        SELECT 1 FROM operator_foreman_signals
        WHERE foreman_inbox_id=? AND unit_run_id=? AND source='platform'
          AND kind='permission_request' AND required_resource='sandbox-network'
      `).get(foremanInboxId, unitRunId)) return undefined;
      if (foremanInboxId) {
        const question = this.db.query<{ payload: string }>(questionPayload).get(runId, unitRunId, foremanInboxId);
        if (question && parseJson(question.payload).question) return;
        if (this.db.query("SELECT 1 FROM operator_foreman_signals WHERE foreman_inbox_id=? AND unit_run_id=? AND source=?")
          .get(foremanInboxId, unitRunId, businessResourceSource)) return undefined;
        const pendingPermission = this.db.query(`SELECT 1 FROM operator_foreman_signals
          WHERE foreman_inbox_id=? AND unit_run_id=? AND kind='permission_request' AND requires_action=1`).get(foremanInboxId, unitRunId);
        const returned = this.db.query(returnedPermissionForResume).get(runId, unitRunId, foremanInboxId, wait?.waiting_foreman_id ?? null);
        if (pendingPermission && !returned && (!hasTable(this.db, "runtime_permission_grants") || !this.db.query(`SELECT 1 FROM runtime_permission_grants AS grant_row
          JOIN operator_foreman_signals AS signal ON signal.id=grant_row.signal_id
          WHERE signal.run_id=? AND signal.unit_run_id=? AND signal.foreman_inbox_id=?`).get(runId, unitRunId, foremanInboxId))) return undefined;
      }
      if (unitRun.sessionId?.startsWith("machine:")) {
        const receipt = this.db.query<{ result: string }>(`
          SELECT receipt.result FROM action_receipts AS receipt
          JOIN action_requests AS action ON action.id=receipt.action_id
          JOIN operator_foreman_signals AS signal ON signal.id=action.source_id
          WHERE action.run_id=? AND action.unit_run_id=? AND action.foreman_inbox_id=?
            AND signal.required_resource='project-source' AND receipt.outcome='applied'
            AND (signal.foreman_inbox_id=? OR NOT EXISTS (
              SELECT 1 FROM operator_foreman_signals AS newer
              WHERE newer.unit_run_id=signal.unit_run_id AND newer.id<>signal.id
                AND newer.requires_action=1 AND newer.created_at>=signal.created_at
            ))
        `).get(runId, unitRunId, foremanInboxId ?? null, wait?.waiting_foreman_id ?? null);
        if (parseJson(receipt?.result).projectSourceReady !== true) return undefined;
      }
      const timestamp = this.timestamp();
      this.db.query(`UPDATE unit_runs SET status=?,session_id=NULL,error=NULL,waiting_foreman_id=NULL,updated_at=?
        WHERE id=? AND run_id=? AND status='waiting_resources'`).run(readyAfterWait(run), timestamp, unitRunId, runId);
      if (foremanInboxId) {
        this.db.query("UPDATE operator_foreman_signals SET status='resolved',updated_at=? WHERE run_id=? AND unit_run_id=? AND foreman_inbox_id=? AND status IN ('queued','acknowledged')")
          .run(timestamp, runId, unitRunId, foremanInboxId);
      }
      if (run.status === "paused") return;
      this.db.query("UPDATE business_runs SET status='queued', updated_at=? WHERE id=?").run(timestamp, runId);
      this.authorizeBusinessRunDispatch(runId);
      return this.getBusinessRun(runId);
    }).immediate();
  }

  recoverAppliedForemanActions(): void {
    const rows = this.db.query<{ run_id: string; unit_run_id: string; foreman_inbox_id: string; action_id: string }>(`
      SELECT action.run_id, action.unit_run_id, action.foreman_inbox_id, action.id AS action_id
      FROM action_requests AS action
      JOIN action_receipts AS receipt ON receipt.action_id=action.id
      JOIN unit_runs AS unit ON unit.id=action.unit_run_id AND unit.run_id=action.run_id
      WHERE ((action.status='applied' AND receipt.outcome='applied') OR (action.status='resolved' AND receipt.outcome='returned'))
        AND unit.status='waiting_resources' AND unit.error='waiting-foreman-action'
        AND action.foreman_inbox_id IS NOT NULL
    `).all();
    for (const row of rows) this.resumeForemanAction(row.run_id, row.unit_run_id, row.foreman_inbox_id);
  }

  listRecoverableBusinessRunIds(): string[] {
    return this.db.query<{ id: string }>(`
      SELECT run.id FROM (SELECT DISTINCT run_id FROM unit_runs WHERE status='queued') AS pending
      JOIN business_runs AS run ON run.id=pending.run_id
      JOIN business_systems AS system ON system.id=run.business_system_id AND system.status='active'
      WHERE run.status IN ('queued','running','failed')
        AND run.trigger<>'package-acceptance'
        AND NOT EXISTS (SELECT 1 FROM unit_runs WHERE run_id=run.id AND status='running')
        AND (
          EXISTS (SELECT 1 FROM business_run_dispatch WHERE run_id=run.id)
          OR EXISTS (SELECT 1 FROM unit_runs WHERE run_id=run.id AND status='completed')
        )
      ORDER BY run.created_at, run.id
    `).all().map(({ id }) => id);
  }

  recoverOperatorNetworkWaits(): void {
    const candidates = this.db.query<NetworkWait>(selectNetworkWaits).all();
    for (const candidate of candidates) this.db.transaction(() => {
      const wait = this.db.query<NetworkWait>(selectNetworkWaits + " AND a.id=?").get(candidate.action_id);
      if (!wait) return;
      const unit = this.getBusinessUnit(wait.unit_id);
      if (!unit || unit.kind !== "operator" || unit.status === "archived") return;
      const binding = resolveOperatorBinding(unit, this.listHarnessProfiles());
      if ("reason" in binding) return;
      const revision = this.db.query<{ configuration: string }>(
        "SELECT configuration FROM runtime_revisions WHERE business_system_id=? AND target_kind='operator' AND target_id=? AND status='active' ORDER BY created_at DESC,id DESC LIMIT 1",
      ).get(wait.business_system_id, wait.unit_id);
      if (!canResumeNetworkWait(binding.profile, parseJson(revision?.configuration))) return;
      const at = this.timestamp();
      if (!this.db.query(resumeNetworkWait).run(at, wait.unit_run_id, wait.run_id, wait.foreman_inbox_id).changes) return;
      const replies = this.db.query<{ metadata: string; body: string }>(historicalNetworkReplies).all(`%${wait.foreman_inbox_id}%`);
      this.db.query(fillHistoricalNetworkFeedback).run(historicalNetworkFeedback(wait, replies), wait.action_id);
      this.db.query(resolveNetworkSignal).run(at, wait.signal_id);
      this.db.query(resolveNetworkAction).run(at, wait.action_id);
      this.authorizeBusinessRunDispatch(wait.run_id);
      this.appendEvent("run.unit.resumed", networkResumedEvent(wait));
    }).immediate();
  }

  listBusinessRuns(businessSystemId: string): BusinessRun[] {
    return this.db.query(`SELECT * FROM business_runs WHERE business_system_id=? AND NOT EXISTS (
      SELECT 1 FROM business_recycle_bin AS recycle WHERE recycle.business_system_id=business_runs.business_system_id)
      ORDER BY created_at,id`).all(businessSystemId).map((row) => this.businessRunFromRow(row));
  }

  createIngressRoute(input: Omit<IngressRoute, "id" | "createdAt" | "updatedAt">): IngressRoute {
    const now = this.timestamp();
    const value: IngressRoute = { ...input, id: this.uuid(), createdAt: now, updatedAt: now };
    this.db.query(`INSERT INTO ingress_routes(id,business_system_id,project_id,route,source_kind,target_line,auth_kind,secret_ref,auth_header,body_limit,rate_limit,replay_window_s,enabled,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(value.id, value.businessSystemId, value.projectId, value.route, value.sourceKind, value.targetLine ?? null, value.authKind, value.secretRef, value.authHeader ?? null, value.bodyLimit, value.rateLimit, value.replayWindowSeconds, value.enabled ? 1 : 0, now, now);
    return value;
  }

  listIngressRoutes(businessSystemId?: string): IngressRoute[] {
    const scope = businessSystemId === undefined ? "" : " AND business_system_id=?";
    const rows = this.db.query(`SELECT * FROM ingress_routes WHERE NOT EXISTS (
      SELECT 1 FROM business_recycle_bin AS recycle WHERE recycle.business_system_id=ingress_routes.business_system_id)
      ${scope} ORDER BY business_system_id,route,id`).all(...(businessSystemId === undefined ? [] : [businessSystemId]));
    return rows.map((row: any) => this.ingressRouteFromRow(row));
  }

  getIngressRoute(id: string): IngressRoute | undefined {
    const row = this.db.query(`SELECT * FROM ingress_routes WHERE id=? AND NOT EXISTS (
      SELECT 1 FROM business_recycle_bin AS recycle WHERE recycle.business_system_id=ingress_routes.business_system_id)`).get(id);
    return row ? this.ingressRouteFromRow(row) : undefined;
  }

  getIngressRouteByPath(route: string): IngressRoute | undefined {
    const row = this.db.query(`SELECT * FROM ingress_routes WHERE route=? AND NOT EXISTS (
      SELECT 1 FROM business_recycle_bin AS recycle WHERE recycle.business_system_id=ingress_routes.business_system_id)
      ORDER BY id LIMIT 1`).get(route);
    return row ? this.ingressRouteFromRow(row) : undefined;
  }

  updateIngressRoute(id: string, patch: Partial<Pick<IngressRoute, "enabled" | "secretRef" | "authHeader" | "bodyLimit" | "rateLimit" | "replayWindowSeconds">>): IngressRoute | undefined {
    const current = this.getIngressRoute(id);
    if (!current) return undefined;
    const value = { ...current, ...patch, updatedAt: this.timestamp() };
    this.db.query("UPDATE ingress_routes SET secret_ref=?,auth_header=?,body_limit=?,rate_limit=?,replay_window_s=?,enabled=?,updated_at=? WHERE id=?")
      .run(value.secretRef, value.authHeader ?? null, value.bodyLimit, value.rateLimit, value.replayWindowSeconds, value.enabled ? 1 : 0, value.updatedAt, id);
    return this.getIngressRoute(id);
  }

  countRecentIngress(routeId: string, cutoff: string): number {
    return Number(this.db.query<{ count: number }>(countRecentIngress).get(routeId, cutoff)?.count ?? 0);
  }

  recordIngressReplay(routeId: string, nonce: string, observedAt = this.timestamp()): boolean {
    const result = this.db.query(this.ignoreInsert("INSERT OR IGNORE INTO ingress_replays(route_id,nonce,observed_at) VALUES (?,?,?)")).run(routeId, nonce, observedAt);
    return Number(result.changes ?? 0) === 1;
  }

  findIngressRequest(routeId: string, idempotencyKey?: string, externalId?: string): IngressRequest | undefined {
    if (!idempotencyKey && !externalId) return undefined;
    const row = idempotencyKey
      ? this.db.query("SELECT * FROM ingress_requests WHERE route_id=? AND idempotency_key=?").get(routeId, idempotencyKey)
      : this.db.query("SELECT * FROM ingress_requests WHERE route_id=? AND external_id=?").get(routeId, externalId);
    return row ? this.ingressRequestFromRow(row) : undefined;
  }

  createIngressRequest(input: Omit<IngressRequest, "id" | "receivedAt" | "updatedAt">): IngressRequest {
    const now = this.timestamp();
    const value: IngressRequest = { ...input, id: this.uuid(), receivedAt: now, updatedAt: now };
    this.db.query(`INSERT INTO ingress_requests(id,route_id,business_system_id,project_id,external_id,idempotency_key,status,material_ref,run_id,content_type,body_digest,body_size,error,received_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(value.id, value.routeId, value.businessSystemId, value.projectId, value.externalId ?? null, value.idempotencyKey ?? null, value.status, value.materialRef ?? null, value.runId ?? null, value.contentType ?? null, value.bodyDigest ?? null, value.bodySize, value.error ?? null, now, now);
    return value;
  }

  updateIngressRequest(id: string, patch: Partial<IngressRequest>): IngressRequest | undefined {
    const current = this.getIngressRequest(id);
    if (!current) return undefined;
    const value = { ...current, ...patch, updatedAt: this.timestamp() };
    this.db.query("UPDATE ingress_requests SET status=?,material_ref=?,run_id=?,body_digest=?,body_size=?,error=?,updated_at=? WHERE id=?")
      .run(value.status, value.materialRef ?? null, value.runId ?? null, value.bodyDigest ?? null, value.bodySize, value.error ?? null, value.updatedAt, id);
    return this.getIngressRequest(id);
  }

  getIngressRequest(id: string): IngressRequest | undefined {
    const row = this.db.query(`SELECT * FROM ingress_requests WHERE id=? AND NOT EXISTS (
      SELECT 1 FROM business_recycle_bin AS recycle WHERE recycle.business_system_id=ingress_requests.business_system_id)`).get(id);
    return row ? this.ingressRequestFromRow(row) : undefined;
  }

  listIngressRequests(businessSystemId?: string, limit = 100): IngressRequest[] {
    const scope = businessSystemId === undefined ? "" : " AND business_system_id=?";
    const rows = this.db.query(`SELECT * FROM ingress_requests WHERE NOT EXISTS (
      SELECT 1 FROM business_recycle_bin AS recycle WHERE recycle.business_system_id=ingress_requests.business_system_id)
      ${scope} ORDER BY received_at DESC,id DESC LIMIT ?`).all(...(businessSystemId === undefined ? [] : [businessSystemId]), limit);
    return rows.map((row: any) => this.ingressRequestFromRow(row));
  }

  private ingressRouteFromRow(row: any): IngressRoute {
    return { id: row.id, businessSystemId: row.business_system_id, projectId: row.project_id, route: row.route, sourceKind: row.source_kind, targetLine: row.target_line ?? undefined, authKind: row.auth_kind, secretRef: row.secret_ref, authHeader: row.auth_header ?? undefined, bodyLimit: Number(row.body_limit), rateLimit: Number(row.rate_limit), replayWindowSeconds: Number(row.replay_window_s), enabled: Boolean(row.enabled), createdAt: row.created_at, updatedAt: row.updated_at };
  }

  private ingressRequestFromRow(row: any): IngressRequest {
    return { id: row.id, routeId: row.route_id, businessSystemId: row.business_system_id, projectId: row.project_id, externalId: row.external_id ?? undefined, idempotencyKey: row.idempotency_key ?? undefined, status: row.status, materialRef: row.material_ref ?? undefined, runId: row.run_id ?? undefined, contentType: row.content_type ?? undefined, bodyDigest: row.body_digest ?? undefined, bodySize: Number(row.body_size ?? 0), error: row.error ?? undefined, receivedAt: row.received_at, updatedAt: row.updated_at };
  }

  listBusinessRunsWithUnits(businessSystemId: string): Array<BusinessRun & { units: UnitRun[] }> {
    return this.businessRunWindow(businessSystemId).items;
  }

  businessRunWindow(systemId: string, projectIds?: string[], window?: RunWindow) {
    return this.db.transaction(() => {
      const query = runWindowQueries(systemId, projectIds, window);
      const runs = this.db.query(query.page).all(...query.params)
        .map(row => ({ ...this.businessRunFromRow(row), units: [] as UnitRun[] }));
      const total = window ? Number(this.db.query(query.count).get(...query.countParams)!.total) : runs.length;
      if (runs.length) {
        const byId = new Map(runs.map(run => [run.id, run]));
        const units = runUnitQuery(systemId, projectIds, window && [...byId.keys()], true);
        for (const row of this.db.query(units.sql).all(...units.params)) byId.get(row.run_id)?.units.push(this.unitRunFromRow(row));
      }
      return runWindowResult(runs, total, window);
    })();
  }

  getBusinessRun(id: string): BusinessRun | undefined {
    const row = this.db.query(`SELECT * FROM business_runs WHERE id=? AND NOT EXISTS (
      SELECT 1 FROM business_recycle_bin AS recycle WHERE recycle.business_system_id=business_runs.business_system_id)`).get(id);
    return row ? this.businessRunFromRow(row) : undefined;
  }

  updateBusinessRunMetadata(id: string, patch: Record<string, unknown>): BusinessRun | undefined {
    return this.db.transaction(() => {
      const current = this.getBusinessRun(id);
      if (!current) return undefined;
      const metadata = redactStoredValue({ ...current.metadata, ...patch }) as Record<string, unknown>;
      this.db.query("UPDATE business_runs SET metadata=?, updated_at=? WHERE id=?").run(json(metadata), this.timestamp(), id);
      return this.getBusinessRun(id);
    }).immediate();
  }

  listUnitRuns(runId: string): UnitRun[] {
    return this.db.query(`
      SELECT unit_run.* FROM unit_runs AS unit_run
      JOIN business_units AS unit ON unit.id=unit_run.unit_id
      WHERE unit_run.run_id = ?
      ORDER BY CASE unit.kind WHEN 'operator' THEN 0 ELSE 1 END, unit_run.created_at, unit_run.id
    `).all(runId).map((row: any) => this.unitRunFromRow(row));
  }

  getUnitRun(runId: string, id: string): UnitRun | undefined {
    const row = this.db.query("SELECT * FROM unit_runs WHERE id = ? AND run_id = ?").get(id, runId);
    return row ? this.unitRunFromRow(row) : undefined;
  }

  nextQueuedUnitRun(runId: string): UnitRun | undefined {
    const row = this.db.query(`
      SELECT unit_run.* FROM unit_runs AS unit_run
      JOIN business_units AS unit ON unit.id=unit_run.unit_id
      WHERE unit_run.run_id = ? AND unit_run.status = 'queued' AND unit.kind='operator'
      ORDER BY unit_run.created_at, unit_run.id LIMIT 1
    `).get(runId);
    return row ? this.unitRunFromRow(row) : undefined;
  }

  listReadyUnitRuns(runId: string, completedUnitRunId?: string): UnitRun[] {
    return this.db.transaction(() => {
      const run = this.getBusinessRun(runId);
      if (!run || run.status === "cancelled" || run.status === "paused") return [];
      if (completedUnitRunId && run.status === "completed") return [];
      if (completedUnitRunId && run.status === "running") {
        const completed = this.getUnitRun(runId, completedUnitRunId);
        const indexed = this.db.query("SELECT 1 FROM business_run_graphs WHERE run_id=? AND edges_indexed=1").get(runId);
        if (completed?.status === "completed" && indexed) {
          const successors = this.listReadySuccessorUnitRuns(completed);
          const machineSuccessors = successors.filter((item) => this.getBusinessUnit(item.unitId)?.kind === "machine");
          if (machineSuccessors.length) {
            const unitRuns = this.listUnitRuns(runId);
            const byUnit = new Map(unitRuns.map((item) => [item.unitId, item]));
            const predecessors = new Map<string, UnitRun[]>();
            for (const { source, target } of this.runEdges(run)) {
              const before = byUnit.get(source);
              const after = byUnit.get(target);
              if (!before || !after) continue;
              if (!predecessors.has(target)) predecessors.set(target, []);
              predecessors.get(target)!.push(before);
            }
            this.activateReadyMachineRuns(run, unitRuns, predecessors, new Set(machineSuccessors.map((item) => item.unitId)));
          }
          return this.listReadySuccessorUnitRuns(completed).filter((item) => this.getBusinessUnit(item.unitId)?.kind === "operator");
        }
      }
      const unitRuns = this.listUnitRuns(runId);
      const byUnit = new Map(unitRuns.map((item) => [item.unitId, item]));
      const predecessors = new Map<string, UnitRun[]>();
      const successors = new Map<string, UnitRun[]>();
      for (const { source, target } of this.runEdges(run)) {
        const before = byUnit.get(source);
        const after = byUnit.get(target);
        if (!before || !after) continue;
        if (!predecessors.has(target)) predecessors.set(target, []);
        if (!successors.has(source)) successors.set(source, []);
        predecessors.get(target)!.push(before);
        successors.get(source)!.push(after);
      }
      this.activateReadyMachineRuns(run, unitRuns, predecessors);
      this.reconcileBlockedUnitRuns(run, unitRuns, successors);
      const ready: UnitRun[] = [];
      for (const item of unitRuns) {
        if (item.status !== "queued") continue;
        const unit = this.getBusinessUnit(item.unitId);
        if (!unit || unit.kind !== "operator") continue;
        const required = predecessors.get(item.unitId) ?? [];
        if (required.some((predecessor) => predecessor.status !== "completed")) continue;
        this.mergeUnitRunInputs(item, required.flatMap((predecessor) => predecessor.outputs));
        ready.push(item);
      }
      return ready;
    }).immediate();
  }

  /** Returns legacy MAO machine executions that were activated for a run. */
  listReadyKernelMachineRuns(runId: string): UnitRun[] {
    const run = this.getBusinessRun(runId);
    const kernel = run?.metadata.kernel;
    if (!run || run.status === "cancelled" || !kernel || typeof kernel !== "object" || Array.isArray(kernel) || (kernel as Record<string, unknown>).execution !== "legacy") return [];
    return this.db.query(`
      SELECT unit_run.* FROM unit_runs AS unit_run
      JOIN business_units AS unit ON unit.id=unit_run.unit_id
      WHERE unit_run.run_id=? AND unit_run.status='running' AND unit.kind='machine'
        AND unit_run.session_id LIKE 'legacy:%'
      ORDER BY unit_run.created_at, unit_run.id
    `).all(runId).map((row: any) => this.unitRunFromRow(row));
  }

  listReadySourceMachineRuns(runId: string): UnitRun[] {
    return this.db.query(`
      SELECT unit_run.* FROM unit_runs AS unit_run
      JOIN business_units AS unit ON unit.id=unit_run.unit_id
      WHERE unit_run.run_id=? AND unit_run.status='running' AND unit.kind='machine'
        AND unit_run.session_id LIKE 'machine:%'
      ORDER BY unit_run.created_at, unit_run.id
    `).all(runId).map((row: any) => this.unitRunFromRow(row));
  }

  listRunningKernelMachineRuns(): Array<{ runId: string; unitRunId: string }> {
    return this.db.query<{ runId: string; unitRunId: string }>(`
      SELECT unit_run.run_id AS runId, unit_run.id AS unitRunId
      FROM unit_runs AS unit_run
      JOIN business_runs AS run ON run.id=unit_run.run_id
      JOIN business_units AS unit ON unit.id=unit_run.unit_id
      WHERE run.status IN ('queued','running') AND unit_run.status='running'
        AND unit_run.session_id LIKE 'legacy:%' AND unit.kind='machine'
      ORDER BY unit_run.created_at, unit_run.id
    `).all();
  }

  listRunningSourceMachineRuns(): Array<{ runId: string; unitRunId: string }> {
    return this.db.query<{ runId: string; unitRunId: string }>(`
      SELECT unit_run.run_id AS runId, unit_run.id AS unitRunId
      FROM unit_runs AS unit_run
      JOIN business_runs AS run ON run.id=unit_run.run_id
      JOIN business_units AS unit ON unit.id=unit_run.unit_id
      WHERE run.status IN ('queued','running') AND unit_run.status='running'
        AND unit_run.session_id LIKE 'machine:%' AND unit.kind='machine'
      ORDER BY unit_run.created_at, unit_run.id
    `).all();
  }

  startMachineAttempt(unitRunId: string, sessionId: string, _recovering = false): MachineAttempt | undefined {
    return this.db.transaction(() => {
      const unit = this.db.query<{ status: string; session_id: string | null }>("SELECT status, session_id FROM unit_runs WHERE id=? AND status='running'").get(unitRunId);
      if (!unit) return undefined;
      const existing = this.db.query("SELECT * FROM machine_attempts WHERE unit_run_id=?").get(unitRunId) as any;
      const timestamp = this.timestamp();
      if (existing?.status === "running") {
        const ownerToken = existing.owner_token ?? `machine:${unitRunId}:${existing.attempt}`;
        const currentOwner = this.db.query<{ token: string }>("SELECT token FROM unit_run_owners WHERE unit_run_id=?").get(unitRunId);
        if (currentOwner && currentOwner.token !== ownerToken) return undefined;
        if (existing.session_id !== sessionId || !existing.owner_token) this.db.query("UPDATE machine_attempts SET session_id=?, owner_token=? WHERE unit_run_id=?").run(sessionId, ownerToken, unitRunId);
        this.db.query(this.ignoreInsert("INSERT OR IGNORE INTO unit_run_owners (unit_run_id, token, scope, pid) VALUES (?,?,?,?)"))
          .run(unitRunId, ownerToken, "machine", typeof process.pid === "number" ? process.pid : 0);
        return this.machineAttemptFromRow({ ...existing, session_id: sessionId, owner_token: ownerToken });
      }
      const attempt = Number(existing?.attempt ?? 0) + 1;
      const ownerToken = `machine:${unitRunId}:${attempt}`;
      const currentOwner = this.db.query<{ token: string }>("SELECT token FROM unit_run_owners WHERE unit_run_id=?").get(unitRunId);
      if (currentOwner && currentOwner.token !== ownerToken) return undefined;
      if (existing) {
        this.db.query("UPDATE machine_attempts SET attempt=?,session_id=?,owner_token=?,status='running',error=NULL,started_at=?,finished_at=NULL WHERE unit_run_id=?")
          .run(attempt, sessionId, ownerToken, timestamp, unitRunId);
      } else {
        this.db.query("INSERT INTO machine_attempts (unit_run_id,attempt,session_id,owner_token,status,error,started_at,finished_at) VALUES (?,?,?,?,'running',NULL,?,NULL)")
          .run(unitRunId, attempt, sessionId, ownerToken, timestamp);
      }
      this.db.query(this.ignoreInsert("INSERT OR IGNORE INTO unit_run_owners (unit_run_id, token, scope, pid) VALUES (?,?,?,?)"))
        .run(unitRunId, ownerToken, "machine", typeof process.pid === "number" ? process.pid : 0);
      return this.machineAttemptFromRow({ unit_run_id: unitRunId, attempt, session_id: sessionId, owner_token: ownerToken, status: "running", error: null, started_at: timestamp, finished_at: null });
    }).immediate();
  }

  finishMachineAttempt(unitRunId: string, attempt: number, status: "completed" | "failed", error?: string): MachineAttempt | undefined {
    const finishedAt = this.timestamp();
    const current = this.db.query("SELECT * FROM machine_attempts WHERE unit_run_id=? AND attempt=? AND status='running'").get(unitRunId, attempt) as any;
    if (!current) return undefined;
    this.db.query("UPDATE machine_attempts SET status=?,error=?,finished_at=? WHERE unit_run_id=? AND attempt=? AND status='running'")
      .run(status, error ?? null, finishedAt, unitRunId, attempt);
    const row = this.db.query("SELECT * FROM machine_attempts WHERE unit_run_id=? AND attempt=?").get(unitRunId, attempt) as any;
    return row ? this.machineAttemptFromRow(row) : undefined;
  }

  getMachineAttempt(unitRunId: string): MachineAttempt | undefined {
    const row = this.db.query("SELECT * FROM machine_attempts WHERE unit_run_id=?").get(unitRunId) as any;
    return row ? this.machineAttemptFromRow(row) : undefined;
  }

  /**
   * Machines are business units with a durable lifecycle. Kernel-bound
   * machines are claimed as running and dispatched to the legacy LineRunner.
   * Unbound machines retain the deterministic source activation used by the
   * portable business path.
   */
  private activateReadyMachineRuns(run: BusinessRun, unitRuns: UnitRun[], predecessors: Map<string, UnitRun[]>, onlyUnitIds?: ReadonlySet<string>): void {
    const timestamp = this.timestamp();
    const activate = this.db.query("UPDATE unit_runs SET status=?, session_id=?, error=?, updated_at=? WHERE id=? AND status='queued'");
    const claimLegacy = this.db.query("UPDATE unit_runs SET status='running', session_id=?, error=NULL, updated_at=? WHERE id=? AND status='queued'");
    const updateUnit = this.db.query("UPDATE business_units SET status=?, updated_at=? WHERE id=?");
    const kernel = run.metadata.kernel;
    const legacy = Boolean(kernel && typeof kernel === "object" && !Array.isArray(kernel) && (kernel as Record<string, unknown>).execution === "legacy");
    const graph = this.runGraph(run);
    const graphUnits = graph.nodes ?? new Set(graph.edges.flatMap(({ source, target }) => [source, target]));
    for (const item of unitRuns) {
      if (item.status !== "queued") continue;
      if (onlyUnitIds && !onlyUnitIds.has(item.unitId)) continue;
      const unit = this.getBusinessUnit(item.unitId);
      if (!unit || unit.kind !== "machine") continue;
      const required = predecessors.get(item.unitId) ?? [];
      if (required.some((predecessor) => predecessor.status !== "completed")) continue;
      const error = unit.projectId ? undefined : "machine-project-unavailable";
      if (!legacy && !graphUnits.has(unit.id)) {
        activate.run("completed", null, null, timestamp, item.id);
        updateUnit.run("ready", timestamp, unit.id);
        item.status = "completed";
        item.sessionId = undefined;
        item.error = undefined;
        item.updatedAt = timestamp;
        continue;
      }
      if (legacy && !error) {
        claimLegacy.run(`legacy:${item.id}`, timestamp, item.id);
        updateUnit.run("running", timestamp, unit.id);
        item.status = "running";
        item.sessionId = `legacy:${item.id}`;
        item.error = undefined;
      } else if (!error) {
        const status: UnitRun["status"] = "running";
        activate.run(status, `machine:${item.id}`, null, timestamp, item.id);
        updateUnit.run("running", timestamp, unit.id);
        item.status = status;
        item.sessionId = `machine:${item.id}`;
        item.error = undefined;
      } else {
        activate.run("blocked", null, error, timestamp, item.id);
        updateUnit.run("blocked", timestamp, unit.id);
        item.status = "blocked";
        item.sessionId = undefined;
        item.error = error;
      }
      if (item.status === "running") this.appendUnitActivityChanged(run.businessSystemId, unit.projectId);
      item.updatedAt = timestamp;
    }
    if (unitRuns.some((item) => item.status === "running" || item.status === "completed" || item.status === "blocked")) {
      this.startBusinessRun(run.id, timestamp);
    }
    if (unitRuns.some((item) => item.status === "completed" || item.status === "blocked")) {
      this.db.query("UPDATE business_runs SET updated_at=? WHERE id=?").run(timestamp, run.id);
    }
  }

  private listReadySuccessorUnitRuns(completed: UnitRun): UnitRun[] {
    // Keep the indexed outgoing edges as the outer loop, even when many units are queued.
    const rows = this.db.query(`
      SELECT successor.* FROM business_run_edges AS outbound
      CROSS JOIN unit_runs AS successor ON successor.run_id=outbound.run_id AND successor.unit_id=outbound.target_id
      WHERE outbound.run_id=? AND outbound.source_id=? AND successor.status='queued'
        AND NOT EXISTS (
          SELECT 1 FROM business_run_edges AS inbound
          JOIN unit_runs AS predecessor ON predecessor.run_id=inbound.run_id AND predecessor.unit_id=inbound.source_id
          WHERE inbound.run_id=outbound.run_id AND inbound.target_id=outbound.target_id AND predecessor.status!='completed'
        )
      ORDER BY successor.created_at, successor.id
    `).all(completed.runId, completed.unitId);
    const predecessors = this.db.query<{ outputs: string }>(`
      SELECT predecessor.outputs FROM business_run_edges AS edge
      JOIN unit_runs AS predecessor ON predecessor.run_id=edge.run_id AND predecessor.unit_id=edge.source_id
      WHERE edge.run_id=? AND edge.target_id=? ORDER BY edge.position
    `);
    return rows.map((row) => {
      const successor = this.unitRunFromRow(row);
      const outputs = predecessors.all(successor.runId, successor.unitId).flatMap(({ outputs }) => parseList(outputs));
      this.mergeUnitRunInputs(successor, outputs);
      return successor;
    });
  }

  private mergeUnitRunInputs(unit: UnitRun, outputs: string[]): void {
    const contract = frozenProduction(this.db.query<FrozenRow>(selectFrozen).get(unit.id));
    const inputs = contract ? productionInputs(contract, this.db.query<SourceRow>(selectSources).all(unit.runId))?.inputs
      : mergeBusinessGraphInputs(unit.inputs, outputs);
    if (!inputs) return;
    if (inputs.length === unit.inputs.length && inputs.every((value, index) => value === unit.inputs[index])) return;
    this.db.query("UPDATE unit_runs SET inputs=?, updated_at=? WHERE id=? AND status='queued'").run(json(inputs), this.timestamp(), unit.id);
    unit.inputs = inputs;
  }

  /** Propagate terminal failures through the production line so a run cannot stay running forever. */
  private reconcileBlockedUnitRuns(run: BusinessRun, unitRuns: UnitRun[], successors: Map<string, UnitRun[]>): void {
    const blocked = unitRuns.filter((item) => item.status === "failed" || item.status === "blocked");
    const timestamp = this.timestamp();
    const update = this.db.query("UPDATE unit_runs SET status='blocked', error=?, updated_at=? WHERE id=? AND status='queued'");
    for (let index = 0; index < blocked.length; index += 1) {
      for (const item of successors.get(blocked[index].unitId) ?? []) {
        if (item.status !== "queued") continue;
        update.run("predecessor-failed", timestamp, item.id);
        item.status = "blocked";
        item.error = "predecessor-failed";
        item.updatedAt = timestamp;
        blocked.push(item);
      }
    }
    const finalStatuses = unitRuns.map(({ status }) => status);
    const unfinishedProduction = blocked.length > 0 && finalStatuses.some(status => status === "running" || status === "queued" || status === "waiting_resources")
      && this.db.query("SELECT 1 FROM unit_runs WHERE run_id=? AND production_contract IS NOT NULL LIMIT 1").get(run.id);
    const nextStatus: BusinessRun["status"] = unfinishedProduction ? "running"
      : finalStatuses.some((status) => status === "failed" || status === "blocked")
      ? "failed"
      : finalStatuses.length > 0 && finalStatuses.every((status) => status === "completed")
        ? "completed"
        : finalStatuses.some((status) => status === "running" || status === "completed" || status === "waiting_resources")
          ? "running"
          : finalStatuses.length ? "queued" : "failed";
    if (nextStatus !== run.status) this.updateRunProgress(run.id, nextStatus, timestamp);
  }

  private runEdges(run: BusinessRun): BusinessRunEdge[] {
    return this.runGraph(run).edges;
  }

  private indexRunEdges(runId: string, edges: BusinessRunEdge[]): void {
    const insert = this.db.query(this.ignoreInsert("INSERT OR IGNORE INTO business_run_edges (run_id,source_id,target_id,position) VALUES (?,?,?,?)"));
    for (const [position, { source, target }] of edges.entries()) insert.run(runId, source, target, position);
    this.db.query("UPDATE business_run_graphs SET edges_indexed=1 WHERE run_id=?").run(runId);
  }

  publishedExecutionUnit(runId:string,unit:BusinessUnit) {
    return publishedUnit(localRunPublication(this.db,unit.businessSystemId,runId),unit);
  }

  claimUnitRun(runId: string, unitId: string, sessionId: string, owner?: UnitRunOwner, expectedAttempt?: number): UnitRun | undefined {
    const timestamp = this.timestamp();
    return this.db.transaction(() => {
      const run = this.getBusinessRun(runId);
      if (!run || run.status === "paused") return undefined;
      const current = this.db.query<FrozenRow & { id: string; attempt: number }>("SELECT id,attempt,production_contract FROM unit_runs WHERE run_id=? AND unit_id=? AND status='queued'").get(runId, unitId);
      if (run.trigger === "package-acceptance" && this.getBusinessSystem(run.businessSystemId)?.status !== "active") return undefined;
      if (!current || (expectedAttempt !== undefined && Number(current.attempt) !== expectedAttempt)) return undefined;
      localRunPublication(this.db,run.businessSystemId,runId);
      const contract = frozenProduction(current);
      if (contract) {
        const mapped = productionInputs(contract, this.db.query<SourceRow>(selectSources).all(runId));
        if (!mapped) return;
        this.db.query("UPDATE unit_runs SET inputs=? WHERE id=?").run(json(mapped.inputs), current.id);
      }
      this.db.query("UPDATE unit_runs SET status='running',session_id=?,updated_at=? WHERE id=? AND status='queued'").run(sessionId, timestamp, current.id);
      const row = this.db.query("SELECT * FROM unit_runs WHERE id=?").get(current.id) as any;
      if (!row) return undefined;
      if (owner) {
        this.db.query("INSERT INTO unit_run_owners (unit_run_id, token, scope, pid) VALUES (?,?,?,?)")
          .run(row.id, owner.token, owner.scope, owner.pid);
      }
      this.db.query("UPDATE business_units SET status='running', updated_at=? WHERE id=?").run(timestamp, unitId);
      this.startBusinessRun(runId, timestamp);
      const unit = this.getBusinessUnit(unitId);
      if (unit) this.appendUnitActivityChanged(unit.businessSystemId, unit.projectId);
      return this.unitRunFromRow(row);
    }).immediate();
  }

  noteUnitSession(id: string, sessionId: string, ownerToken: string): void {
    this.db.query(`UPDATE unit_runs SET session_id=? WHERE id=? AND status='running'
      AND EXISTS (SELECT 1 FROM unit_run_owners WHERE unit_run_id=unit_runs.id AND token=?)`)
      .run(sessionId, id, ownerToken);
  }

  runningUnitRunOwners(scope?: string): Array<UnitRunOwner & { unitRunId: string }> {
    const query = scope === undefined ? `
      SELECT owner.unit_run_id AS unitRunId, owner.token, owner.scope, owner.pid
      FROM unit_run_owners AS owner JOIN unit_runs AS unit ON unit.id=owner.unit_run_id
      WHERE unit.status='running'
      ORDER BY owner.unit_run_id
    ` : `
      SELECT owner.unit_run_id AS unitRunId, owner.token, owner.scope, owner.pid
      FROM unit_run_owners AS owner JOIN unit_runs AS unit ON unit.id=owner.unit_run_id
      WHERE owner.scope=? AND unit.status='running'
      ORDER BY owner.unit_run_id
    `;
    return (scope === undefined ? this.db.query<UnitRunOwner & { unitRunId: string }>(query).all() : this.db.query<UnitRunOwner & { unitRunId: string }>(query).all(scope));
  }

  ownsRunningUnitRun(id: string, token: string): boolean {
    if(this.writable&&!this.writable())return false;
    return Boolean(this.db.query(`
      SELECT 1 FROM unit_runs AS unit JOIN unit_run_owners AS owner ON owner.unit_run_id=unit.id
      WHERE unit.id=? AND unit.status='running' AND owner.token=? AND (unit.error IS NULL OR unit.error<>'project-secret-updated')
    `).get(id, token));
  }

  unitSecretRestartPending(id: string, ownerToken: string): boolean {
    return Boolean(this.db.query(`
      SELECT 1 FROM unit_runs AS unit JOIN unit_run_owners AS owner ON owner.unit_run_id=unit.id
      WHERE unit.id=? AND unit.status='running' AND owner.token=? AND unit.error='project-secret-updated'
    `).get(id, ownerToken));
  }

  completeUnitRun(id: string, status: UnitRun["status"], outputs?: string[], error?: string, ownerToken?: string): UnitRun | undefined {
    return this.db.transaction(() => this.writeUnitRunOutcome(id, status, outputs ?? [], error, ownerToken)).immediate();
  }

  prepareOperatorBinding(run: UnitRun, unit: BusinessUnit) {
    return this.db.transaction(() => {
      const current = this.getUnitRun(run.runId, run.id);
      if (current?.status !== "queued" || current.attempt !== run.attempt) return;
      const stored = this.db.query<{ binding: string }>("SELECT binding FROM operator_binding_snapshots WHERE unit_run_id=? AND attempt=?")
        .get(run.id, run.attempt);
      if (stored) {
        const snapshot = JSON.parse(stored.binding) as { failure: OperatorBindingFailure } | { unit: BusinessUnit; profile: HarnessProfile };
        return { binding: "failure" in snapshot ? snapshot.failure : resolveOperatorBinding(snapshot.unit, [snapshot.profile]) };
      }
      const profiles = this.listHarnessProfiles();
      const binding = resolveOperatorBinding(unit, profiles);
      const snapshot = "reason" in binding ? { failure: binding } : {
        unit: { harnessRuntime: unit.harnessRuntime, profileId: unit.profileId, model: unit.model }, profile: binding.profile,
        outputContract: operatorFaultContract(unit),
      };
      this.db.query("INSERT INTO operator_binding_snapshots(unit_run_id,attempt,binding) VALUES (?,?,?)").run(run.id, run.attempt, json(snapshot));
      const event = this.appendEvent("operator.binding.evaluated", { runId: run.runId, unitRunId: run.id, attempt: run.attempt,
        ...dispatchBindingEvidence(unit, profiles) });
      return { binding, event };
    }).immediate();
  }

  blockOperatorBinding(run: UnitRun, unit: BusinessUnit, details: OperatorFaultDetails) {
    return this.db.transaction(() => {
      const current = this.getUnitRun(run.runId, run.id);
      if (current?.status !== "queued" || current.attempt !== run.attempt) return;
      if (!this.writeUnitRunOutcome(run.id, "blocked", [], details.reason)) return;
      const event = this.appendEvent("operator.run.blocked", { runId: run.runId, unitRunId: run.id, attempt: run.attempt, ...details });
      const queued = this.queueOperatorFault(run, unit, { ...details, outputContract: operatorFaultContract(unit) });
      return { ...queued, events: [event, ...queued.events] };
    }).immediate();
  }

  private faultEvidence(unit: BusinessUnit, lastCardChange: string | null, legacy = false) {
    const grant = unit.profileId ? this.getPlatformRecord(operatorCredentialKey(unit.profileId))?.value : undefined;
    const system = this.db.query<{ metadata: string }>("SELECT metadata FROM business_systems WHERE id=?").get(unit.businessSystemId);
    const primary = system && readBusinessArchitecture({ id: unit.businessSystemId, metadata: parseJson(system.metadata) })
      ?.units.find(item => item.primaryOperatorId === unit.id)?.primaryMachineId;
    return followupEvidence(unit, this.listHarnessProfiles(), grant, lastCardChange, legacy ? undefined : primary ?? null);
  }

  private queueOperatorFault(run: UnitRun, unit: BusinessUnit, details: OperatorFaultDetails) {
    const fault = this.db.query<{ details: string; signal_id: string }>(
      "SELECT details,signal_id FROM operator_faults WHERE unit_run_id=? AND attempt=?",
    ).get(run.id, run.attempt);
    const contract = frozenProduction(this.db.query<FrozenRow>(selectFrozen).get(run.id));
    if (contract) details = { ...details, outputContract: contract.digest };
    if (!fault) details = { ...details, evidence: this.faultEvidence(unit, null) };
    const input = operatorFaultSignal(unit, run, fault ? JSON.parse(fault.details) as OperatorFaultDetails : details);
    const queued = this.enqueueOperatorSignal(input, fault?.signal_id);
    const at = this.timestamp();
    if (!fault) this.db.query(
      "INSERT INTO operator_faults(unit_run_id,attempt,reason,details,status,signal_id,created_at,updated_at) VALUES (?,?,?,?,'open',?,?,?)",
    ).run(run.id, run.attempt, details.reason, json(details), queued.signal.id, at, at);
    if (!fault && details.reason === "operator-codex-credential-required") {
      const profile = this.listHarnessProfiles().find(p => p.id === unit.profileId);
      const wait = operatorCredentialWait(unit, profile, profile?.baseUrl, queued.envelope.id, queued.signal.id, at);
      if (wait) {
        const card = this.createHumanActionCard(wait.card);
        for (const [sql, ...params] of wait.changes) this.db.query(sql).run(...params);
        this.appendEvent("human-action.created", { id: card.id, kind: card.kind, status: card.status });
      }
    }
    return queued;
  }

  pendingUnitFaultInbox(unitRunId: string, attempt: number): string | undefined {
    return this.db.query<{ foreman_inbox_id: string }>(`
      SELECT signal.foreman_inbox_id FROM operator_faults AS fault
      JOIN operator_foreman_signals AS signal ON signal.id=fault.signal_id
      WHERE fault.unit_run_id=? AND fault.attempt=? AND fault.status='open'
    `).get(unitRunId, attempt)?.foreman_inbox_id;
  }

  recordOperatorImageWait(run: UnitRun, unit: BusinessUnit): string | undefined {
    return this.db.transaction(() => {
      const updated = this.db.query("UPDATE unit_runs SET error='operator-image-unavailable' WHERE id=? AND attempt=? AND status='queued'")
        .run(run.id, run.attempt);
      if (!updated.changes) return undefined;
      const queued = this.queueOperatorFault(run, unit, { reason: "operator-image-unavailable", outputContract: operatorFaultContract(unit) });
      return queued.duplicate ? undefined : queued.envelope.id;
    }).immediate();
  }

  recoverOperatorFaults(): Event[] {
    return this.db.transaction(() => {
      const events: Event[] = [];
      for (const row of this.db.query(recoverableOperatorFaults).all(...recoverableOperatorFaultParams)) {
        const run = this.unitRunFromRow(row);
        const unit = this.getBusinessUnit(run.unitId);
        const details = unit && unitFaultDetails(unit, run);
        if (unit && details) {
          delete details.outputContract;
          events.push(...this.queueOperatorFault(run, unit, details).events);
        }
      }
      const cutoff = new Date(this.clock.now().getTime() - 60_000).toISOString();
      const unattended = this.db.query<UnattendedFault>(unattendedFaults).all(cutoff);
      for (const fault of unattended) {
        const payload = parseJson(fault.action_payload);
        const wait = payload.externalWait as FaultExternalWait | undefined;
        if (wait?.cancelledAt) continue;
        const unit = this.getBusinessUnit(fault.unit_id);
        if (!unit) continue;
        const details = JSON.parse(fault.details) as OperatorFaultDetails;
        const evidence = this.faultEvidence(unit, fault.last_card_change);
        if (!details.evidence) {
          // Older installations have no dispatch baseline. Learn it without paging the Foreman.
          details.evidence = evidence;
          this.db.query("UPDATE operator_faults SET details=? WHERE signal_id=?").run(json(details), fault.signal_id);
        }
        const at = this.timestamp();
        const pendingWait = wait && !wait.wokenAt && wait.inboxId === fault.inbox_id;
        const compared = pendingWait && !wait.evidenceVersion ? this.faultEvidence(unit, fault.last_card_change, true) : evidence;
        const wakeReason = pendingWait ? faultExternalWake(wait, at, compared) : undefined;
        if (pendingWait ? !wakeReason : details.evidence === evidence) continue;
        if (checkFollowupEffects(fault, wakeReason) && this.db.query(recordedUnitEffects()).get(fault.unit_run_id)) continue;
        const digest = wait && wakeReason ? wakeDigest(evidence, { ...wait, wakeReason }) : evidence;
        const claimed = this.db.query("INSERT OR IGNORE INTO operator_fault_followups(signal_id,evidence_digest,created_at) VALUES (?,?,?)")
          .run(fault.signal_id, digest, this.timestamp());
        if (!claimed.changes) continue;
        const run = this.getUnitRun(fault.run_id, fault.unit_run_id)!;
        const input = operatorFaultSignal(unit, run, details);
        const queued = this.enqueueOperatorSignal(input, fault.signal_id, fault.inbox_id);
        if (input.execution) this.db.query("UPDATE unit_runs SET waiting_foreman_id=? WHERE id=? AND waiting_foreman_id=?")
          .run(queued.envelope.id, run.id, fault.inbox_id);
        if (wait && wakeReason) {
          this.db.query("UPDATE action_requests SET payload=? WHERE id=?")
            .run(json({ ...payload, externalWait: { ...wait, wakeReason, wokenAt: at } }), `action:${fault.signal_id}`);
          this.db.query("INSERT OR IGNORE INTO operator_fault_followups(signal_id,evidence_digest,created_at) VALUES (?,?,?)")
            .run(fault.signal_id, evidence, at);
          queued.events.push(this.appendEvent("operator.fault.external_woke", { runId: fault.run_id, unitRunId: fault.unit_run_id, wakeReason, attempt: fault.attempt }));
        }
        this.db.query("UPDATE operator_faults SET status='open',updated_at=? WHERE signal_id=?").run(this.timestamp(), fault.signal_id);
        this.db.query("UPDATE action_requests SET status='open',updated_at=? WHERE id=?").run(this.timestamp(), `action:${fault.signal_id}`);
        events.push(...queued.events);
      }
      return events;
    }).immediate();
  }

  waitForExternalFault(systemId: string, source: OperatorFaultVerification, input: Record<string, unknown>) {
    return this.db.transaction(() => {
      const now = this.timestamp();
      const wait = parseFaultExternalWait(input, now);
      if (!wait) return;
      const fault = this.db.query<{ signal_id: string; unit_id: string }>(operatorFaultVerificationSource)
        .get(systemId, source.runId, source.unitRunId, source.attempt, source.inboxId);
      const unit = fault && this.getBusinessUnit(fault.unit_id);
      const action = fault && this.db.query<FaultExternalAction>(faultExternalAction).get(fault.signal_id);
      if (!unit || !action) return;
      const payload = parseJson(action.payload);
      const prior = payload.externalWait as FaultExternalWait | undefined;
      if (isSameFaultExternalWait(prior, source.inboxId, wait)) return { wait: prior, events: [] };
      const externalWait = { ...wait, waitId: this.uuid(), responsible: faultFollowUpOwner, inboxId: source.inboxId,
        evidence: this.faultEvidence(unit, action.last_card_change), evidenceVersion: 2, registeredAt: now };
      this.db.query("UPDATE action_requests SET payload=?,updated_at=? WHERE id=?").run(json({ ...payload, externalWait }), now, action.id);
      return { wait: externalWait, events: [this.appendEvent("operator.fault.external_wait", { runId: source.runId, unitRunId: source.unitRunId, attempt: source.attempt, ...wait, responsible: faultFollowUpOwner })] };
    }).immediate();
  }

  cancelFaultExternalWait(systemId: string, target: FaultExternalWaitCancellation) {
    return this.db.transaction(() => {
      const { runId, unitRunId, attempt, waitId, projectId } = target;
      const projectFilter = projectId === undefined ? "" : " AND definition.project_id=?";
      const action = this.db.query<CancellableFaultExternalWait>(cancellableFaultExternalWait + projectFilter)
        .get(systemId, runId, unitRunId, attempt, ...(projectId === undefined ? [] : [projectId]));
      if (!action) return;
      const payload = parseJson(action.payload);
      const prior = payload.externalWait as FaultExternalWait | undefined;
      const now = this.timestamp();
      const wait = cancelFaultExternalWaitRecord(prior, action.inbox_id, waitId, now);
      if (!wait) return;
      if (wait === prior) return { wait, events: [] };
      const changed = this.db.query("UPDATE action_requests SET payload=?,updated_at=? WHERE id=? AND payload=?")
        .run(json({ ...payload, externalWait: wait }), now, action.id, action.payload);
      if (!changed.changes) return;
      return { wait, events: [this.appendEvent("operator.fault.external_wait_cancelled", { systemId, runId, unitRunId, attempt, waitId, cancelledAt: now })] };
    }).immediate();
  }

  waitForOperatorPermission(input: OperatorSignalInput, outputs: string[], ownerToken: string) {
    return this.db.transaction(() => {
      const current = this.db.query(`
        SELECT 1 FROM unit_runs AS unit JOIN unit_run_owners AS owner ON owner.unit_run_id=unit.id
        WHERE unit.id=? AND unit.status='running' AND (unit.error IS NULL OR unit.error<>'project-secret-updated') AND owner.token=?
      `).get(input.unitRunId, ownerToken);
      if (!current) return undefined;
      const queued = this.enqueueOperatorSignal(input);
      if (queued.duplicate && (queued.envelope.status === "cancelled" || ["denied", "resolved", "cancelled"].includes(queued.signal.status))) return queued;
      if (!queued.signal.requiresAction || queued.signal.runId !== input.runId || queued.signal.unitRunId !== input.unitRunId
        || !this.db.query("SELECT 1 FROM action_requests WHERE source_id=? AND foreman_inbox_id=? AND status IN ('open','waiting_human')").get(queued.signal.id, queued.envelope.id)) {
        throw new Error("operator-signal-missing-action");
      }
      const waiting = this.writeUnitRunOutcome(input.unitRunId, "waiting_resources", outputs,
        input.execution ? executionFaultReason : "waiting-foreman-action", ownerToken, false, input.execution !== undefined)!;
      if (input.execution) {
        const unit = this.getBusinessUnit(waiting.unitId)!;
        const proof = frozenProduction(this.db.query<FrozenRow>(selectFrozen).get(waiting.id))?.digest ?? operatorFaultContract(unit);
        const write = recordExecutionFault(this.db.dialect ?? "sqlite", waiting.id, waiting.attempt, queued.signal.id, this.timestamp(), input.execution, proof,
          this.faultEvidence(unit, null));
        this.db.query(write.sql).run(...write.params);
      }
      this.db.query("UPDATE unit_runs SET waiting_foreman_id=? WHERE id=?").run(queued.envelope.id, waiting.id);
      if (input.browserAuthorization && !queued.duplicate) {
        const ticket = operatorLoginTicket(queued.signal, input.browserAuthorization);
        this.db.query(ticket.sql).run(...ticket.params);
        const card = this.createHumanActionCard(ticket.card);
        if (!input.browserAuthorization.machineId) {
          this.db.query("UPDATE action_requests SET status='waiting_human' WHERE source_id=?").run(queued.signal.id);
        }
        queued.events.push(this.appendEvent("human-action.created", { id: card.id, kind: card.kind, status: card.status, projectId: card.projectId }));
      }
      queued.events.push(this.appendEvent("operator.run.waiting_foreman", waiting));
      return queued;
    }).immediate();
  }

  cancelOperatorLogin(wait: BusinessResourceWait) {
    this.db.transaction(() => {
      const run = this.getBusinessRun(wait.run_id);
      if (!run || run.status === "cancelled" || run.status === "completed") return;
      const at = this.timestamp();
      const plan = cancelledLoginWait(wait, at);
      if (!this.db.query(plan.transition).run(...plan.params).changes) return;
      for (const [sql, ...values] of plan.writes) this.db.query(sql).run(...values);
      this.db.query("DELETE FROM business_foreman_sessions WHERE source_inbox_id=?").run(wait.foreman_inbox_id);
      this.appendEvent("foreman.message.cancelled", { id: wait.foreman_inbox_id, status: "cancelled", cancellable: false });
      this.appendEvent("run.unit.blocked", plan.event);
      if (run.status !== "paused" && !this.db.query(plan.remaining).get(run.id)) this.updateRunProgress(run.id, "failed", at);
    }).immediate();
  }

  completeBusinessResourceWait(wait: BusinessResourceWait, bindings: BusinessResourceBinding[]): boolean {
    return this.db.transaction(() => {
      const run = this.getBusinessRun(wait.run_id);
      if (!run || !["queued", "running", "failed", "paused"].includes(run.status)) return false;
      const at = this.timestamp();
      if (wait.ordinary) {
        const current = this.db.query<ResourceWait>(ordinaryBrowserWait + " AND signal.id=? AND inbox.id=? AND run.id=?")
          .get(wait.id, wait.foreman_inbox_id, wait.run_id);
        if (!current) return false;
        const result = this.applyOrdinaryWait(wait.foreman_inbox_id, current, at, true);
        if (current.foreman_status === "done") {
          const updated = this.db.query(completedBrowserTurn).run(result.businessStatus, result.reason, wait.foreman_inbox_id, result.reason);
          if (updated.changes && result.businessStatus === "blocked_input") {
            this.recordActionReceiptInTransaction(`action:${current.id}`, "no_change", {}, result.reason, at);
          }
        }
        return result.reason === "operator-browser-queued";
      }
      const ready = this.db.query<{ count: number }>(resourceWaitReady(bindings.length)).get(wait.id, wait.unit_id, ...bindings.map(({ name }) => name));
      if (Number(ready?.count) !== bindings.length) return false;
      const changed = this.db.query(`UPDATE unit_runs SET status=?,session_id=NULL,error=NULL,waiting_foreman_id=NULL,updated_at=?
        WHERE id=? AND status='waiting_resources' AND waiting_foreman_id=?`).run(readyAfterWait(run), at, wait.unit_run_id, wait.foreman_inbox_id);
      if (!changed.changes) return false;
      this.db.query("UPDATE operator_foreman_signals SET status='resolved',updated_at=? WHERE id=?").run(at, wait.id);
      this.db.query("UPDATE foreman_outbox SET business_status='applied',business_reason=NULL WHERE id=? AND status='done' AND business_reason='browser-authorization'")
        .run(wait.foreman_inbox_id);
      this.recordActionReceiptInTransaction(`action:${wait.id}`, "applied", { bindings }, undefined, at);
      if (run.status === "paused") return false;
      this.db.query("UPDATE business_runs SET status='queued',updated_at=? WHERE id=?").run(at, wait.run_id);
      this.authorizeBusinessRunDispatch(wait.run_id);
      this.appendEvent("run.unit.resumed", { runId: wait.run_id, unitRunId: wait.unit_run_id, businessSystemId: wait.business_system_id, reason: "resource-granted" });
      return true;
    }).immediate();
  }

  waitForMachineSource(input: OperatorSignalInput, attempt: MachineAttempt) {
    return this.db.transaction(() => {
      const waiting = this.writeUnitRunOutcome(input.unitRunId, "waiting_resources", [], "waiting-foreman-action", attempt.ownerToken);
      if (!waiting) return undefined;
      const queued = this.enqueueOperatorSignal(input);
      this.db.query("UPDATE unit_runs SET waiting_foreman_id=? WHERE id=?").run(queued.envelope.id, waiting.id);
      this.finishMachineAttempt(waiting.id, attempt.attempt, "failed", input.detail);
      return queued;
    }).immediate();
  }

  holdInterruptedUnit(id: string, ownerToken: string): Event | undefined {
    return this.db.transaction(() => {
      if (this.getUnitRunOwnerToken(id) !== ownerToken) return;
      const row = this.db.query<{ attempt: number; unit_id: string; run_id: string }>(
        "SELECT attempt,unit_id,run_id FROM unit_runs WHERE id=? AND status='running'").get(id);
      if (!row) return;
      const calls = this.db.query<RecoveryCall>(pendingUnitCalls).all(id, row.attempt);
      const tasks = new Map<string, string>();
      if (calls.some(call => call.kind === "execution") && hasTable(this.db, "execution_tasks")) {
        for (const call of calls) if (call.kind === "execution") {
          const task = this.db.query<{ state: string }>(pendingExecution).get("machine:" + call.call_id);
          if (task) tasks.set(call.call_id, task.state);
        }
      }
      const unit = this.getBusinessUnit(row.unit_id);
      const hold = unitRecoveryHold(unit, calls, tasks, Boolean(this.db.query(boundBrowser).get(row.unit_id)));
      if (!hold) return;
      const at = this.timestamp();
      const review = recoveryReview(id, row.run_id, row.attempt, hold, at);
      this.db.query(insertReview).run(...review.args);
      this.db.query("UPDATE unit_runs SET status='waiting_resources',session_id=NULL,error=?,updated_at=? WHERE id=?").run(hold, at, id);
      this.db.query("DELETE FROM unit_run_owners WHERE unit_run_id=? AND token=?").run(id, ownerToken);
      if (unit) this.appendUnitActivityChanged(unit.businessSystemId, unit.projectId);
      return this.appendEvent("run.unit.waiting_resources", { ...review.event, businessSystemId: unit?.businessSystemId });
    }).immediate();
  }

  /** Returns a running unit to the durable queue after a Foreman restart control. */
  requeueUnitRun(id: string, secretOwnerToken?: string): UnitRun | undefined {
    return this.db.transaction(() => {
      const timestamp = this.timestamp();
      const current = this.db.query<{ error: string | null }>("SELECT error FROM unit_runs WHERE id=? AND status='running'").get(id);
      if (!current || (secretOwnerToken ? !this.unitSecretRestartPending(id, secretOwnerToken) : current.error === "project-secret-updated")) return undefined;
      this.db.query("UPDATE unit_runs SET status='queued',session_id=NULL,error=NULL,updated_at=? WHERE id=? AND status='running'").run(timestamp, id);
      const row = this.db.query("SELECT * FROM unit_runs WHERE id=?").get(id) as any;
      if (!row) return undefined;
      this.db.query("DELETE FROM unit_run_owners WHERE unit_run_id=?").run(id);
      const unit = this.unitRunFromRow(row);
      this.db.query("UPDATE business_units SET status='ready', updated_at=? WHERE id=?").run(timestamp, unit.unitId);
      this.startBusinessRun(unit.runId, timestamp);
      const definition = this.getBusinessUnit(unit.unitId);
      if (definition) this.appendUnitActivityChanged(definition.businessSystemId, definition.projectId);
      if (secretOwnerToken) this.appendEvent("run.unit.restarted", { runId: unit.runId, businessSystemId: definition?.businessSystemId, unitRunId: id, reason: "project-secret-updated" });
      return unit;
    }).immediate();
  }

  interruptUnitRun(id: string, ownerToken: string): Event | undefined {
    return this.db.transaction(() => {
      const interrupted = this.writeUnitRunOutcome(id, "failed", undefined, "CONTROL_PLANE_RESTART", ownerToken, true);
      if (interrupted) return this.appendEvent("operator.run.failed", interrupted);
    }).immediate();
  }

  private writeUnitRunOutcome(id: string, status: UnitRun["status"], outputs: string[] | undefined, error?: string, token?: string, interrupted = false, faultReported = false): UnitRun | undefined {
    const timestamp = this.timestamp();
    const current = this.db.query(`
      SELECT * FROM unit_runs WHERE id=? AND (
        (? IS NULL AND status IN ('queued','running') AND NOT EXISTS (SELECT 1 FROM unit_run_owners WHERE unit_run_id=unit_runs.id))
        OR (status='running' AND EXISTS (SELECT 1 FROM unit_run_owners WHERE unit_run_id=unit_runs.id AND token=?))
      )
    `).get(id, token ?? null, token ?? null) as any;
    if (!current || (!interrupted && current.error === "project-secret-updated")) return undefined;
    const definition = this.getBusinessUnit(current.unit_id);
    let receipt: ProductionReceipt | undefined;
    if (status === "completed" && definition) {
      const attempt = this.unitRunFromRow(current);
      const contract = frozenProduction(current);
      const products = this.db.query<ProductRow>(selectProducts).all(id, attempt.attempt);
      receipt = evaluateDelivery({ ...attempt, outputs: outputs ?? attempt.outputs }, definition, contract, products);
      if (receipt.error) { status = "failed"; error = receipt.error; }
      else if (contract) outputs = receipt.accepted.map(item => item.ref);
      if (!contract && definition.kind === "operator" && receipt.outputContract) {
        const snapshot = this.db.query<{ binding: string }>("SELECT binding FROM operator_binding_snapshots WHERE unit_run_id=? AND attempt=?")
          .get(id, attempt.attempt);
        if (!snapshot || parseJson(snapshot.binding).outputContract !== receipt.outputContract) delete receipt.outputContract;
      }
    }
    this.db.query("UPDATE unit_runs SET status=?,outputs=coalesce(?,outputs),error=?,waiting_foreman_id=NULL,updated_at=?,production_receipt=?,accepted_output_contract=? WHERE id=?")
      .run(status, outputs === undefined ? null : json(outputs), error ?? null, timestamp, receipt ? json(receipt) : null, receipt?.outputContract ?? null, id);
    const row = this.db.query("SELECT * FROM unit_runs WHERE id=?").get(id) as any;
    this.db.query("DELETE FROM unit_run_owners WHERE unit_run_id=?").run(id);
    const unit = this.unitRunFromRow(row);
    if (definition && current.status === "running" && status !== "running") this.appendUnitActivityChanged(definition.businessSystemId, definition.projectId);
    // Parallel Machine attempts own their outcomes, even when the Operator finishes first.
    const result = this.db.query<{ status: "running" | "completed" | "failed" }>(`
      SELECT CASE
        WHEN EXISTS (SELECT 1 FROM unit_runs WHERE run_id = ? AND production_contract IS NOT NULL AND status IN ('queued','running','waiting_resources')) THEN 'running'
        WHEN EXISTS (SELECT 1 FROM unit_runs WHERE run_id = ? AND status IN ('failed', 'blocked')) THEN 'failed'
        WHEN EXISTS (SELECT 1 FROM unit_runs WHERE run_id = ? AND status != 'completed') THEN 'running'
        ELSE 'completed'
      END AS status
    `).get(unit.runId, unit.runId, unit.runId)!;
    this.updateRunProgress(unit.runId, result.status, timestamp);
    this.db.query("UPDATE business_units SET status=?, updated_at=? WHERE id=?")
      .run(status === "completed" ? "ready" : status, timestamp, unit.unitId);
    if (status === "completed") {
      if (receipt?.outputContract) this.db.query(markOperatorFaultVerification).run(unit.runId, unit.unitId, receipt.outputContract);
      this.verifyOperatorFaults(unit.runId, timestamp);
    } else if (definition && !faultReported && !operatorBindingFaultReasons.some((reason) => reason === unit.error)) {
      const details = unitFaultDetails(definition, unit);
      if (details) this.queueOperatorFault(unit, definition, details);
    }
    return unit;
  }

  private verifyOperatorFaults(runId: string, at: string): void {
    type Fault = { unit_run_id: string; attempt: number; signal_id: string };
    const faults = [
      ...this.db.query<Fault & { details: string; accepted_output_contract: string }>(verifiedOperatorFaults).all(runId).filter(hasMatchingOperatorFaultContract),
      ...this.db.query<Fault>(linkedVerifiedOperatorFaults).all(runId),
    ];
    // A replacement is not a successful repair until its own frozen output was accepted.
    let target = runId;
    while (true) {
      const link = this.db.query<RebuildLink>(verifiedRebuild).get(target);
      if (!link) break;
      const changed = this.db.query("UPDATE operator_run_rebuilds SET verified_at=? WHERE run_id=? AND verified_at IS NULL").run(at, target);
      if (!changed.changes) break;
      if (Number(link.source_attempt) > 1) faults.push(...verifiedRetryAncestors(Number(link.source_attempt),
        this.db.query<RetryAncestor>(retryAncestors).all(link.source_signal_id)));
      this.db.query("UPDATE operator_faults SET status='resolved',updated_at=? WHERE signal_id=? AND status IN ('open','waiting_human')")
        .run(at, link.source_signal_id);
      this.db.query(verifiedFaultEnvelope).run(link.source_signal_id);
      this.db.query("UPDATE operator_foreman_signals SET status='resolved',updated_at=? WHERE id=?").run(at, link.source_signal_id);
      this.recordActionReceiptInTransaction(`action:${link.source_signal_id}`, "returned", {
        runId, sourceRunId: link.source_run_id, unitRunId: link.source_unit_run_id, attempt: Number(link.source_attempt),
      }, "operator-fault-verified", at);
      target = link.source_run_id;
    }
    for (const fault of faults) {
      this.db.query("UPDATE operator_faults SET status='resolved',updated_at=? WHERE unit_run_id=? AND attempt=?")
        .run(at, fault.unit_run_id, fault.attempt);
      this.db.query(verifiedFaultEnvelope).run(fault.signal_id);
      this.db.query("UPDATE operator_foreman_signals SET status='resolved',updated_at=? WHERE id=?").run(at, fault.signal_id);
      this.recordActionReceiptInTransaction(`action:${fault.signal_id}`, "returned", { runId, unitRunId: fault.unit_run_id }, "operator-fault-verified", at);
    }
  }

  private businessGraph(businessSystemId: string): { edges: BusinessRunEdge[]; nodes?: Set<string> } {
    const system = this.getBusinessSystem(businessSystemId);
    const architecture = system ? readBusinessArchitecture(system) : undefined;
    if (architecture) {
      const graph = architectureGraph(architecture);
      return { nodes: new Set(graph.nodes.map((node) => String(node.id))), edges: graph.edges.flatMap((edge) => typeof edge.source === "string" && typeof edge.target === "string" ? [{ source: edge.source, target: edge.target }] : []) };
    }
    const graph = system?.metadata.graph && typeof system.metadata.graph === "object" ? system.metadata.graph as { nodes?: unknown; edges?: unknown } : {};
    const units = this.listBusinessUnits(businessSystemId).filter((unit) => unit.status !== "archived" && !callableMachineUnit(unit));
    const unitIds = new Set(units.map((unit) => unit.id));
    const aliases = new Map<string, string>();
    for (const unit of units) if ((unit.kind === "operator" || unit.kind === "machine") && !aliases.has(unit.kind)) aliases.set(unit.kind, unit.id);
    const authored = Array.isArray(graph.edges) ? graph.edges.flatMap((edge): BusinessRunEdge[] => {
      if (!edge || typeof edge !== "object" || typeof (edge as any).source !== "string" || typeof (edge as any).target !== "string") return [];
      const source = aliases.get((edge as any).source) ?? (edge as any).source;
      const target = aliases.get((edge as any).target) ?? (edge as any).target;
      return unitIds.has(source) && unitIds.has(target) ? [{ source, target }] : [];
    }) : [];
    const authoredNodes = Array.isArray(graph.nodes)
      ? new Set(graph.nodes.flatMap((node): string[] => {
        if (!node || typeof node !== "object" || typeof (node as any).id !== "string") return [];
        const id = aliases.get((node as any).id) ?? (node as any).id;
        return unitIds.has(id) ? [id] : [];
      }))
      : undefined;
    if (Array.isArray(graph.edges)) return { edges: authored, ...(authoredNodes ? { nodes: authoredNodes } : {}) };
    const fallback = units.filter((unit) => unit.kind === "operator").flatMap((operator) => {
      const machine = units.find((candidate) => candidate.kind === "machine" && candidate.projectId === operator.projectId);
      return machine ? [{ source: machine.id, target: operator.id }] : [];
    });
    return { edges: fallback };
  }

  private runGraph(run: BusinessRun): { edges: BusinessRunEdge[]; nodes?: Set<string> } {
    const stored = this.db.query<{ edges: string; nodes: string | null; edges_indexed: number }>("SELECT edges, nodes, edges_indexed FROM business_run_graphs WHERE run_id=?").get(run.id);
    const graph = stored
      ? { edges: JSON.parse(stored.edges) as BusinessRunEdge[], ...(stored.nodes ? { nodes: new Set(parseList(stored.nodes)) } : {}) }
      : this.businessGraph(run.businessSystemId);
    if (!stored) this.db.query("INSERT INTO business_run_graphs (run_id,edges,nodes) VALUES (?,?,?)").run(run.id, json(graph.edges), graph.nodes ? json([...graph.nodes]) : null);
    if (!stored?.edges_indexed) this.indexRunEdges(run.id, graph.edges);
    return graph;
  }

  private businessUnitFromRow(row: any): BusinessUnit {
    const metadata = parseJson(row.metadata);
    const productionUnit = metadata.productionUnit && typeof metadata.productionUnit === "object" ? metadata.productionUnit as BusinessUnit["productionUnit"] : undefined;
    return { id: row.id, businessSystemId: row.business_system_id, projectId: row.project_id ?? undefined, kind: row.kind, name: row.name, harnessRuntime: row.harness_runtime ?? undefined, profileId: row.profile_id ?? undefined, model: row.model ?? undefined, machineRef: row.machine_ref ?? undefined, status: row.status, metadata, createdAt: row.created_at, updatedAt: row.updated_at, ...(productionUnit ? { productionUnit } : {}) };
  }

  private businessRunFromRow(row: any): BusinessRun {
    return { id: row.id, businessSystemId: row.business_system_id, externalId: row.external_id ?? undefined, idempotencyKey: row.idempotency_key ?? undefined, status: row.status, trigger: row.trigger, metadata: parseJson(row.metadata), createdAt: row.created_at, updatedAt: row.updated_at };
  }

  private unitRunFromRow(row: any): UnitRun {
    return { id: row.id, runId: row.run_id, unitId: row.unit_id, attempt: Number(row.attempt), status: row.status, sessionId: row.session_id ?? undefined, inputs: parseList(row.inputs), outputs: parseList(row.outputs), error: row.error ?? undefined, createdAt: row.created_at, updatedAt: row.updated_at };
  }

  private machineAttemptFromRow(row: any): MachineAttempt {
    return {
      unitRunId: row.unit_run_id,
      attempt: Number(row.attempt),
      sessionId: row.session_id,
      ownerToken: row.owner_token ?? undefined,
      status: row.status,
      error: row.error ?? undefined,
      startedAt: row.started_at,
      finishedAt: row.finished_at ?? undefined,
    };
  }

  private projectFromRow(row: any, sourceRows?: any[], secretRows?: any[]): Project {
    const sources = (sourceRows ?? this.db.query("SELECT * FROM project_sources WHERE project_id = ? ORDER BY created_at, id").all(row.id)).map((item: any) => ({
      id: item.id,
      projectId: item.project_id,
      kind: item.kind,
      repoUrl: item.repo_url ?? undefined,
      fileRef: item.file_ref ?? undefined,
      localFolder: item.local_folder ?? undefined,
      metadata: redactStoredValue(parseJson(item.metadata)) as Record<string, unknown>,
      createdAt: item.created_at,
    }));
    const secretRequests = (secretRows ?? this.db.query("SELECT * FROM secret_requests WHERE project_id = ? ORDER BY created_at, id").all(row.id)).map((item: any) => ({
      id: item.id,
      projectId: item.project_id,
      name: item.name,
      vaultRef: item.vault_ref,
      status: item.status,
      metadata: redactStoredValue(parseJson(item.metadata)) as Record<string, unknown>,
      createdAt: item.created_at,
      updatedAt: item.updated_at,
    }));
    return {
      id: row.id,
      businessSystemId: row.business_system_id ?? undefined,
      name: row.name,
      metadata: redactStoredValue(parseJson(row.metadata)) as Record<string, unknown>,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      sources,
      secretRequests,
    };
  }

  /** Private execution path for independently scheduled Machine workers. Externally supplied records use addArtifact. */
  addWorkerArtifact(input: Omit<Artifact, "id" | "createdAt">): Artifact {
    return this.db.transaction(() => {
      const proof = input.producer;
      if (!isMachineProducerProof(proof) || proof.operator) throw new Error("MACHINE_PRODUCER_REQUIRED");
      const attempt = this.getUnitRun(proof.runId, proof.unitRunId);
      if (!attempt || attempt.unitId !== proof.machine || attempt.status !== "running" || attempt.attempt !== proof.attempt) {
        throw new Error("MACHINE_OUTPUT_CONTEXT_INVALID");
      }
      const artifact = this.addArtifact(input);
      this.db.query(productReceiptInsert(this.db.dialect)).run(...productReceiptValues(attempt.id, attempt.attempt, artifact.id, proof));
      return artifact;
    }).immediate();
  }

  addArtifact(input: Omit<Artifact, "id" | "createdAt">, id = this.uuid()): Artifact {
    const metadata = redactStoredValue({
      ...(input.metadata ?? {}),
      schema: typeof input.metadata?.schema === "string" ? input.metadata.schema : BUSINESS_RECORD_SCHEMA,
      record_type: input.recordType ?? (input.metadata?.record_type === "material" ? "material" : "artifact"),
      title: input.title ?? input.metadata?.title,
      description: input.description ?? input.metadata?.description,
      status: input.status ?? input.metadata?.status,
      producer: input.producer ?? input.metadata?.producer,
      summary: input.summary ?? input.metadata?.summary,
      purpose: input.purpose ?? input.metadata?.purpose,
      files: input.files ?? input.metadata?.files,
      inputs: input.inputs ?? input.metadata?.inputs,
      outputs: input.outputs ?? input.metadata?.outputs,
      lineage: input.lineage ?? input.metadata?.lineage,
      phase_key: input.phaseKey ?? input.metadata?.phase_key ?? input.metadata?.phaseKey,
      version: input.version ?? input.metadata?.version,
      supersedes: input.supersedes ?? input.metadata?.supersedes,
    }) as Record<string, unknown>;
    const value: Artifact = {
      ...input,
      id,
      kind: typeof input.kind === "string" ? input.kind.replace(secretText, (match) => `${match.split(/[:=]/, 1)[0]}=[REDACTED]`) : input.kind,
      ref: typeof input.ref === "string" ? input.ref.replace(secretText, (match) => `${match.split(/[:=]/, 1)[0]}=[REDACTED]`) : input.ref,
      metadata,
      createdAt: this.timestamp(),
      recordType: metadata.record_type === "material" ? "material" : "artifact",
      title: typeof metadata.title === "string" ? metadata.title : undefined,
      description: typeof metadata.description === "string" ? metadata.description : undefined,
      summary: typeof metadata.summary === "string" ? metadata.summary : undefined,
      purpose: typeof metadata.purpose === "string" ? metadata.purpose : undefined,
      status: typeof metadata.status === "string" ? metadata.status : undefined,
      producer: metadata.producer && typeof metadata.producer === "object" ? metadata.producer as Artifact["producer"] : undefined,
      files: Array.isArray(metadata.files) ? metadata.files as Artifact["files"] : undefined,
      inputs: Array.isArray(metadata.inputs) ? metadata.inputs as string[] : undefined,
      outputs: Array.isArray(metadata.outputs) ? metadata.outputs as string[] : undefined,
      lineage: Array.isArray(metadata.lineage) ? metadata.lineage as string[] : undefined,
      phaseKey: typeof metadata.phase_key === "string" ? metadata.phase_key : typeof metadata.phaseKey === "string" ? metadata.phaseKey : undefined,
      version: typeof metadata.version === "string" ? metadata.version : undefined,
      supersedes: typeof metadata.supersedes === "string" ? metadata.supersedes : undefined,
    };
    this.db.query("INSERT INTO artifacts (id,project_id,source_id,kind,ref,metadata,created_at) VALUES (?,?,?,?,?,?,?)")
      .run(value.id, value.projectId, value.sourceId ?? null, value.kind, value.ref, json(value.metadata), value.createdAt);
    for (const write of artifactHistory("sqlite",value)) this.db.query(write.sql).run(...write.args);
    return value;
  }

  /** Record a business value idempotently by its project-scoped reference. */
  recordBusinessArtifact(input: Omit<Artifact, "id" | "createdAt">): Artifact {
    return this.db.transaction(() => {
      const existing = this.db.query("SELECT * FROM artifacts WHERE project_id=? AND ref=? ORDER BY created_at,id LIMIT 1")
        .get(input.projectId, input.ref) as any;
      if (existing) {
        const prior = this.artifactFromRow(existing);
        if (prior.kind !== input.kind || prior.recordType !== (input.recordType ?? "artifact")) throw new Error("BUSINESS_ARTIFACT_IDENTITY_CONFLICT");
        return prior;
      }
      const value = this.addArtifact(input);
      if (input.supersedes) {
        const previous = this.db.query("SELECT * FROM artifacts WHERE id=? AND project_id=?").get(input.supersedes, input.projectId) as any;
        if (!previous) throw new Error("BUSINESS_ARTIFACT_SUPERSEDES_NOT_FOUND");
        const metadata = { ...parseJson(previous.metadata), status: "superseded", superseded_by: value.id };
        this.db.query("UPDATE artifacts SET metadata=? WHERE id=?").run(json(metadata), input.supersedes);
      }
      return value;
    }).immediate();
  }

  recordMachineOutputs(input: {
    machineId: string; operatorId?: string; runId: string; unitRunId: string; attempt: number; callId: string;
    revisionId?: string; ownershipDigest?: string; configurationTaskRef?: string; products: readonly Record<string, unknown>[];
  }): string[] {
    return this.db.transaction(() => {
      const machine = this.getBusinessUnit(input.machineId);
      const unitRun = this.getUnitRun(input.runId, input.unitRunId);
      const run = this.getBusinessRun(input.runId);
      if (!machine || machine.kind !== "machine" || !run || !unitRun || unitRun.runId !== run.id || unitRun.status !== "running"
        || unitRun.attempt !== input.attempt || !machine.projectId
        || machine.status === "archived" || input.operatorId !== undefined
        && (unitRun.unitId !== input.operatorId || this.getBusinessUnit(input.operatorId)?.kind !== "operator")) throw new Error("MACHINE_OUTPUT_CONTEXT_INVALID");
      const submitted: MachineProducerProof = {
        machine: machine.id, ...(input.operatorId && { operator: input.operatorId }), runId: input.runId,
        unitRunId: input.unitRunId, attempt: input.attempt, callId: input.callId,
        ...(input.revisionId && { revisionId: input.revisionId }), ...(input.ownershipDigest && { ownershipDigest: input.ownershipDigest }),
        ...(input.configurationTaskRef && { configurationTaskRef: input.configurationTaskRef }),
      };
      const registration = this.db.query<RegistrationRow>(callRegistration).get(machine.id, input.callId, unitRun.id, unitRun.attempt);
      const { proof, projectId, saved, shared } = verifyRegistration(registration, machine, unitRun, run.businessSystemId, submitted, input.products);
      if (!isMachineProducerProof(proof)) throw new Error("MACHINE_PRODUCER_REQUIRED");
      if (shared && !this.db.query("SELECT id FROM business_systems WHERE id=? AND status='active'").get(machine.businessSystemId))
        throw new Error("MACHINE_SHARED_OUTPUT_UNAUTHORIZED");
      const outputs: string[] = [];
      for (const [index, product] of input.products.entries()) {
        const rawRecordType = product.record_type ?? product.recordType;
        if (rawRecordType !== undefined && rawRecordType !== "artifact" && rawRecordType !== "material") throw new Error("MACHINE_PRODUCT_INVALID");
        const recordType: "artifact" | "material" = rawRecordType === "artifact" ? "artifact" : "material";
        const kind = typeof product.kind === "string" && product.kind.trim() ? product.kind : undefined;
        const summary = typeof product.summary === "string" && product.summary.trim() ? product.summary : undefined;
        if (!kind || !summary) throw new Error("MACHINE_PRODUCT_INVALID");
        const ref = typeof product.ref === "string" && product.ref.trim() ? product.ref : `machine://${machine.id}/${input.callId}/${index}`;
        const productInputs = Array.isArray(product.inputs) ? product.inputs.filter((value): value is string => typeof value === "string") : unitRun.inputs;
        const productLineage = Array.isArray(product.lineage) ? product.lineage.filter((value): value is string => typeof value === "string") : unitRun.inputs;
        const records=this.resolveBusinessRunMaterialRefs(run.businessSystemId,input.runId,
          [...new Set([...productInputs,...productLineage])].filter(ref=>/^(?:material|artifact|record):\/\//.test(ref)));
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
            const matches = this.db.query<{ id: string; ref: string }>(sharedFileGrant).all(projectId, file.digest, file.size);
            if (file.ref !== "cas://" + file.digest || !permittedInputFile(matches, unitRun.inputs)) throw new Error("MACHINE_PRODUCT_FILE_UNAUTHORIZED");
          }
        }
        const existing = this.db.query("SELECT * FROM artifacts WHERE project_id=? AND ref=? ORDER BY created_at,id LIMIT 1").get(projectId, ref) as any;
        if (existing) {
          const previous = this.artifactFromRow(existing);
          if (!sameMachineProducerProof(previous.producer, proof) || previous.kind !== kind || (previous.recordType ?? recordType) !== recordType)
            throw new Error("MACHINE_OUTPUT_IDENTITY_CONFLICT");
          const key = `${recordType}://${previous.id}`;
          const original = this.db.query<{ producer: string }>(originalReceipt).get(unitRun.id, proof.attempt, previous.id);
          confirmExisting(original, proof, key, saved?.registered?.[index]);
          if (proof.attempt < unitRun.attempt) this.db.query(productReceiptInsert(this.db.dialect))
            .run(...productReceiptValues(unitRun.id, unitRun.attempt, previous.id, proof, productPortId(product), true));
          outputs.push(key);
          continue;
        }
        if (saved?.registered) throw new Error("MACHINE_OUTPUT_ORIGINAL_MISSING");
        const artifact = this.addArtifact({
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
        });
        if (!isMachineProducerProof(artifact.producer)) throw new Error("MACHINE_PRODUCER_REQUIRED");
        const fileGrants = (artifact.files ?? []).flatMap((file, position) => typeof file.digest === "string" && typeof file.size === "number"
          ? [{ position, digest: file.digest, size: file.size }] : []);
        if (fileGrants.length) this.registerArtifactFiles(artifact.id, fileGrants);
        for(const write of machineProductHistory("sqlite",artifact,records))this.db.query(write.sql).run(...write.args);
        const conversionInputs = [...new Set([...productInputs, ...productLineage])];
        if (conversionInputs.length) {
          const conversionKind = typeof product.conversionKind === "string" && product.conversionKind.trim() ? product.conversionKind : "record-production";
          const conversionSummary = typeof product.conversionSummary === "string" && product.conversionSummary.trim() ? product.conversionSummary : summary;
          const inputsJson = json(conversionInputs);
          const outputsJson = json([artifact.ref]);
          const identity = conversionIdentity(run.businessSystemId, conversionKind, conversionSummary, inputsJson, outputsJson);
          const prior = this.db.query<any>("SELECT * FROM business_conversions WHERE identity_digest=?").get(identity);
          if (prior) {
            const status = mergedConversionStatus(prior.status, "completed");
            this.db.query("UPDATE business_conversions SET status=?,producer=?,metadata=?,updated_at=? WHERE id=?")
              .run(status, json(proof), json({ ...parseJson(prior.metadata), artifact_id: artifact.id, machine_output: true, schema: "mao.business-record/1" }), this.timestamp(), prior.id);
            if (prior.status !== "completed" && status === "completed") this.appendEvent("conversion.completed", {
              conversionId: prior.id, businessSystemId: run.businessSystemId, kind: conversionKind, summary: conversionSummary,
              inputs: conversionInputs, outputs: [artifact.ref], runId: run.id,
            });
          } else {
            const at = this.timestamp();
            const id = this.uuid();
            this.db.query("INSERT INTO business_conversions (id,business_system_id,kind,summary,status,inputs,outputs,identity_digest,producer,metadata,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
              .run(id, run.businessSystemId, conversionKind, conversionSummary, "completed", inputsJson, outputsJson, identity, json(proof), json({ artifact_id: artifact.id, machine_output: true, schema: "mao.business-record/1" }), at, at);
            this.appendEvent("conversion.completed", {
              conversionId: id, businessSystemId: run.businessSystemId, kind: conversionKind, summary: conversionSummary,
              inputs: conversionInputs, outputs: [artifact.ref], runId: run.id,
            });
          }
        }
        this.db.query(productReceiptInsert(this.db.dialect))
          .run(...productReceiptValues(unitRun.id, proof.attempt, artifact.id, proof, productPortId(product)));
        if (proof.attempt < unitRun.attempt) this.db.query(productReceiptInsert(this.db.dialect))
          .run(...productReceiptValues(unitRun.id, unitRun.attempt, artifact.id, proof, productPortId(product), true));
        outputs.push(`${artifact.recordType ?? recordType}://${artifact.id}`);
      }
      if (saved && !saved.registered) this.db.query("UPDATE authored_machine_calls SET output=? WHERE id=?")
        .run(json({ ...saved, registered: outputs }), input.callId);
      return outputs;
    }).immediate();
  }

  listArtifacts(projectId: string): Artifact[] {
    return this.db.query(`SELECT * FROM artifacts WHERE project_id=? AND NOT EXISTS (
      SELECT 1 FROM projects AS project JOIN business_recycle_bin AS recycle ON recycle.business_system_id=project.business_system_id
      WHERE project.id=artifacts.project_id) ORDER BY created_at,id`).all(projectId).map((row) => this.artifactFromRow(row));
  }

  getArtifact(id: string): Artifact | undefined {
    const row = this.db.query(`SELECT * FROM artifacts WHERE id=? AND NOT EXISTS (
      SELECT 1 FROM projects AS project JOIN business_recycle_bin AS recycle ON recycle.business_system_id=project.business_system_id
      WHERE project.id=artifacts.project_id)`).get(id);
    return row ? this.artifactFromRow(row) : undefined;
  }

  updateArtifactMetadata(id: string, patch: Record<string, unknown>): Artifact | undefined {
    return this.db.transaction(() => {
      const row = this.db.query<{ metadata: string }>(`SELECT * FROM artifacts WHERE id=? AND NOT EXISTS (
        SELECT 1 FROM projects AS project JOIN business_recycle_bin AS recycle ON recycle.business_system_id=project.business_system_id
        WHERE project.id=artifacts.project_id)`).get(id);
      if (!row) return undefined;
      const metadata = redactStoredValue({ ...parseJson(row.metadata), ...patch }) as Record<string, unknown>;
      this.db.query("UPDATE artifacts SET metadata=? WHERE id=?").run(json(metadata), id);
      return this.artifactFromRow(this.db.query("SELECT * FROM artifacts WHERE id=?").get(id));
    }).immediate();
  }

  registerArtifactFiles(artifactId: string, files: ReadonlyArray<Omit<ArtifactFileGrant, "artifactId">>): void {
    const insert = this.db.query("INSERT INTO artifact_file_grants (artifact_id,position,digest,size) VALUES (?,?,?,?)");
    for (const { position, digest, size } of files) insert.run(artifactId, position, digest, size);
  }

  artifactFileGrants(businessSystemId: string | null, artifactIds: readonly string[]): ArtifactFileGrant[] {
    if (!artifactIds.length) return [];
    const placeholders = artifactIds.map(() => "?").join(",");
    return this.db.query<ArtifactFileGrant>(`
      SELECT grant.artifact_id AS artifactId, grant.position, grant.digest, grant.size
      FROM artifact_file_grants AS grant
      JOIN artifacts AS artifact ON artifact.id=grant.artifact_id
      JOIN projects AS project ON project.id=artifact.project_id
      WHERE grant.artifact_id IN (${placeholders})
      ${businessSystemId === null ? "" : "AND project.business_system_id=?"}
      AND NOT EXISTS (SELECT 1 FROM business_recycle_bin AS recycle WHERE recycle.business_system_id=project.business_system_id)
      ORDER BY grant.artifact_id, grant.position
    `).all(...artifactIds, ...(businessSystemId === null ? [] : [businessSystemId]));
  }

  projectArtifactFile(projectId: string, artifactId: string, digest: string): { size: number; path?: string; mediaType?: string } | undefined {
    const row = this.db.query<{ size: number; position: number; metadata: string }>(`
      SELECT grant.size, grant.position, artifact.metadata
      FROM artifact_file_grants AS grant
      JOIN artifacts AS artifact ON artifact.id=grant.artifact_id
      WHERE artifact.project_id=? AND grant.artifact_id=? AND grant.digest=?
      AND NOT EXISTS (SELECT 1 FROM projects AS project JOIN business_recycle_bin AS recycle ON recycle.business_system_id=project.business_system_id
        WHERE project.id=artifact.project_id)
      ORDER BY grant.position LIMIT 1
    `).get(projectId, artifactId, digest);
    if (!row) return undefined;
    const files = parseJson(row.metadata).files;
    const file = Array.isArray(files) ? files[row.position] : undefined;
    return {
      size: row.size,
      ...(file && typeof (file as { path?: unknown }).path === "string" ? { path: (file as { path: string }).path } : {}),
      ...(file && typeof (file as { mediaType?: unknown }).mediaType === "string" ? { mediaType: (file as { mediaType: string }).mediaType } : {}),
    };
  }

  private visibleAssetCondition(filter: AssetFilter) {
    return `NOT EXISTS (SELECT 1 FROM projects AS project JOIN business_recycle_bin AS recycle ON recycle.business_system_id=project.business_system_id
      WHERE project.id=artifacts.project_id)${assetTypeCondition(this.db.dialect, "artifacts.metadata", filter)}`;
  }

  listAllArtifacts(limit?: number, older?: AssetCursor, filter: AssetFilter = "all"): Artifact[] {
    const visible = this.visibleAssetCondition(filter);
    const rows = older
      ? this.db.query(`
        SELECT * FROM artifacts WHERE ${visible} AND ${older.source === "business" ? "(created_at, id) < (?, ?)" : "created_at < ?"}
        ORDER BY created_at DESC, id DESC LIMIT ?
      `).all(older.createdAt, ...(older.source === "business" ? [older.id] : []), limit ?? -1).reverse()
      : limit === undefined
      ? this.db.query(`SELECT * FROM artifacts WHERE ${visible} ORDER BY created_at,id`).all()
      : this.db.query(`SELECT * FROM artifacts WHERE ${visible} ORDER BY created_at DESC,id DESC LIMIT ?`).all(limit).reverse();
    return rows.map((row) => this.artifactFromRow(row));
  }

  projectAssetWindow(projectIds: string[], limit: number, older?: AssetCursor, filter: AssetFilter = "all") {
    if (!projectIds.length) return { records: [], total: 0, older: null };
    return this.db.transaction(() => {
      const query = assetWindowQueries(projectIds, limit, older?.source === "business" ? older : undefined, this.db.dialect, filter);
      const total = Number(this.db.query(query.count).get(...projectIds)!.total);
      const rows = this.db.query(query.page).all(...query.params);
      const records = rows.slice(0, limit).map(row => this.artifactFromRow(row));
      const last = records.at(-1);
      return { records, total, older: last && rows.length > limit
        ? { source: "business" as const, createdAt: last.createdAt, id: last.id } : null };
    })();
  }

  assetProjects(records: Artifact[]) {
    const projects = new Map<string, Project>();
    if (!records.length) return projects;
    const ids = buildInClause([...new Set(records.map(record => record.projectId))]);
    const sources = new Map<string, any[]>();
    const sourceIds = buildInClause([...new Set(records.filter(record => record.kind === "project.source").map(record => record.projectId))]);
    if (sourceIds.params.length) {
      for (const row of this.db.query(`SELECT * FROM project_sources WHERE project_id IN (${sourceIds.sql}) ORDER BY created_at,id`).all(...sourceIds.params)) {
        const group = sources.get(row.project_id) ?? [];
        group.push(row);
        sources.set(row.project_id, group);
      }
    }
    for (const row of this.db.query(`SELECT * FROM projects WHERE id IN (${ids.sql}) AND NOT EXISTS (
      SELECT 1 FROM business_recycle_bin recycle WHERE recycle.business_system_id=projects.business_system_id)`).all(...ids.params)) {
      projects.set(row.id, this.projectFromRow(row, sources.get(row.id) ?? [], []));
    }
    return projects;
  }

  assetPage(limit: number, older?: AssetCursor, filter: AssetFilter = "all"): { business: Artifact[]; legacy: Artifact[]; total: number; older: AssetCursor | null } {
    const source = this.legacyAssetSource();
    const business = this.listAllArtifacts(limit + 1, older, filter);
    const legacy = source ? this.legacyAssetRows(source, limit + 1, older, filter) : [];
    const activeTotal = this.db.query(`SELECT COUNT(*) AS count FROM artifacts WHERE ${this.visibleAssetCondition(filter)}`).get()!.count;
    const archivedTotal = source?.query(`SELECT COUNT(*) AS count FROM asset_records WHERE 1=1${assetTypeCondition(source.dialect, "document", filter)}`).get()?.count;
    const total = Number(activeTotal) + Number(archivedTotal ?? 0);
    // Sources are oldest-first. A stable merge puts business records first on equal
    // timestamps after reversing, while preserving each source's cursor order.
    const ordered = [
      ...legacy.map((row) => ({ record: this.legacyAssetFromRow(row), cursor: { source: "legacy", createdAt: row.created_at, rowId: row.row_id } as const })),
      ...business.map((record) => ({ record, cursor: { source: "business", createdAt: record.createdAt, id: record.id } as const })),
    ].sort((left, right) => left.cursor.createdAt.localeCompare(right.cursor.createdAt));
    const page = ordered.slice(-limit);
    return {
      business: page.filter(({ cursor }) => cursor.source === "business").map(({ record }) => record),
      legacy: page.filter(({ cursor }) => cursor.source === "legacy").map(({ record }) => record),
      total,
      older: ordered.length > page.length ? page[0].cursor : null,
    };
  }

  listBusinessSystemArtifacts(businessSystemId: string): Artifact[] {
    const rows = this.db.query(`SELECT artifacts.* FROM artifacts JOIN projects ON projects.id=artifacts.project_id
      WHERE projects.business_system_id=? AND NOT EXISTS (
        SELECT 1 FROM business_recycle_bin AS recycle WHERE recycle.business_system_id=projects.business_system_id)
      ORDER BY artifacts.created_at,artifacts.id`).all(businessSystemId);
    return rows.map((row: any) => this.artifactFromRow(row));
  }

  resolveRunDeliveryOutputs(businessSystemId: string, runId: string) {
    const units = this.db.query<{ id: string; project_id: string | null; outputs: string }>(`
      SELECT u.id, b.project_id, u.outputs FROM unit_runs u JOIN business_units b ON b.id=u.unit_id
      JOIN business_runs r ON r.id=u.run_id WHERE r.business_system_id=? AND r.id=? ORDER BY u.created_at,u.id
    `).all(businessSystemId, runId);
    const candidates = this.db.query(`
      SELECT a.* FROM artifacts a JOIN projects p ON p.id=a.project_id
      WHERE p.business_system_id=? AND (a.id=? OR a.ref=?) ORDER BY a.created_at DESC,a.id DESC
    `);
    const records = new Map<string, { ref: string; record: Artifact }>();
    for (const unit of units) {
      for (const ref of parseList(unit.outputs)) {
        const id = ref.replace(/^(?:artifact|record|material):\/\//, "");
        const matches = candidates.all(businessSystemId, id, ref).map(row => this.artifactFromRow(row));
        // A callable Machine can belong to another project. Its producer proof
        // identifies the output even when two projects used the same text ref.
        const record = matches.find(item => item.producer?.runId === runId && item.producer.unitRunId === unit.id)
          ?? matches.find(item => item.id === id)
          ?? matches.find(item => item.projectId === unit.project_id);
        if (record) records.set(record.id, { ref, record });
      }
    }
    return [...records.values()];
  }

  projectDeliveryLineage(projectId: string, refs: string[]) {
    const local = this.db.query("SELECT 1 FROM artifacts WHERE project_id=? AND (id=? OR ref=?)");
    return refs.filter(ref => Boolean(local.get(projectId, ref.replace(/^(?:artifact|record|material):\/\//, ""), ref)));
  }

  resolveBusinessMaterialRefs(businessSystemId: string, refs: readonly string[], requireDelivery = false): Array<{ ref: string; record?: Artifact }> {
    const gate = requireDelivery ? ", " + selectArtifactGate : "";
    const byId = this.db.query(`
      SELECT artifact.*${gate} FROM artifacts AS artifact JOIN projects AS project ON project.id = artifact.project_id
      WHERE artifact.id=? AND project.business_system_id=? AND NOT EXISTS (
        SELECT 1 FROM business_recycle_bin AS recycle WHERE recycle.business_system_id=project.business_system_id)
    `);
    const byRef = this.db.query(`
      SELECT artifact.*${gate} FROM artifacts AS artifact JOIN projects AS project ON project.id = artifact.project_id
      WHERE artifact.ref=? AND project.business_system_id=? AND NOT EXISTS (
        SELECT 1 FROM business_recycle_bin AS recycle WHERE recycle.business_system_id=project.business_system_id)
      ORDER BY artifact.created_at DESC,artifact.id DESC LIMIT 1
    `);
    return [...new Set(refs)].map((ref) => {
      const row = byId.get(ref.replace(/^(?:artifact|record|material):\/\//, ""), businessSystemId) ?? byRef.get(ref, businessSystemId);
      return { ref, record: row && deliveryAvailable(row) ? this.artifactFromRow(row) : undefined };
    });
  }

  createBusinessConversion(input: Omit<BusinessConversion, "id" | "createdAt" | "updatedAt">, runId?: string): BusinessConversion {
    const safe = redactStoredValue(input) as Omit<BusinessConversion, "id" | "createdAt" | "updatedAt">;
    const invalid = runId ? [
      ...this.invalidBusinessRunInputRefs(safe.businessSystemId, runId, safe.inputs),
      ...this.invalidBusinessInputRefs(safe.businessSystemId, safe.outputs),
    ] : this.invalidBusinessInputRefs(safe.businessSystemId, [...safe.inputs, ...safe.outputs]);
    if (invalid.length) throw new Error("conversion input references are outside the business system");
    return this.db.transaction(() => {
      const inputJson = json(safe.inputs);
      const outputJson = json(safe.outputs);
      const identityDigest = conversionIdentity(safe.businessSystemId, safe.kind, safe.summary, inputJson, outputJson);
      const existing = this.db.query<any>("SELECT * FROM business_conversions WHERE identity_digest=?").get(identityDigest);
      if (existing) {
        const status = mergedConversionStatus(existing.status, safe.status);
        const producer = safe.producer ?? (existing.producer ? parseJson(existing.producer) as BusinessConversion["producer"] : undefined);
        const metadata = { ...parseJson(existing.metadata), ...(safe.metadata ?? {}) };
        const updatedAt = this.timestamp();
        this.db.query("UPDATE business_conversions SET status=?, producer=?, metadata=?, updated_at=? WHERE id=?")
          .run(status, producer ? json(producer) : null, json(metadata), updatedAt, existing.id);
        return {
          id: existing.id, businessSystemId: existing.business_system_id, kind: existing.kind,
          summary: existing.summary, status, inputs: parseList(existing.inputs), outputs: parseList(existing.outputs),
          producer, metadata, createdAt: existing.created_at, updatedAt,
        };
      }
      const timestamp = this.timestamp();
      const value: BusinessConversion = { ...safe, id: this.uuid(), createdAt: timestamp, updatedAt: timestamp };
      this.db.query("INSERT INTO business_conversions (id,business_system_id,kind,summary,status,inputs,outputs,identity_digest,producer,metadata,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
        .run(value.id, value.businessSystemId, value.kind, value.summary, value.status, inputJson, outputJson, identityDigest, value.producer ? json(value.producer) : null, json(value.metadata), timestamp, timestamp);
      return value;
    }).immediate();
  }

  listBusinessConversions(businessSystemId: string): BusinessConversion[] {
    return this.db.query("SELECT * FROM business_conversions WHERE business_system_id=? ORDER BY created_at,id").all(businessSystemId).map((row: any) => ({
      id: row.id,
      businessSystemId: row.business_system_id,
      kind: row.kind,
      summary: row.summary,
      status: row.status,
      inputs: parseList(row.inputs),
      outputs: parseList(row.outputs),
      producer: row.producer ? parseJson(row.producer) as BusinessConversion["producer"] : undefined,
      metadata: parseJson(row.metadata),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
  }

  hasBusinessConversion(businessSystemId: string, kind: string, input: string, output: string): boolean {
    const rows = this.db.query<{ inputs: string; outputs: string }>(
      "SELECT inputs,outputs FROM business_conversions WHERE business_system_id=? AND kind=?",
    ).all(businessSystemId, kind);
    return rows.some((row) => parseList(row.inputs)[0] === input && parseList(row.outputs)[0] === output);
  }

  private artifactFromRow(row: any): Artifact {
    const metadata = parseJson(row.metadata);
    return {
      id: row.id,
      projectId: row.project_id,
      sourceId: row.source_id ?? undefined,
      recordType: metadata.record_type === "material" || metadata.recordType === "material" ? "material" : "artifact",
      kind: row.kind,
      ref: row.ref,
      metadata,
      title: typeof metadata.title === "string" ? metadata.title : undefined,
      description: typeof metadata.description === "string" ? metadata.description : undefined,
      summary: typeof metadata.summary === "string" ? metadata.summary : undefined,
      purpose: typeof metadata.purpose === "string" ? metadata.purpose : undefined,
      status: typeof metadata.status === "string" ? metadata.status : undefined,
      producer: metadata.producer && typeof metadata.producer === "object" ? metadata.producer as Artifact["producer"] : undefined,
      files: Array.isArray(metadata.files) ? metadata.files : undefined,
      inputs: Array.isArray(metadata.inputs) ? metadata.inputs : undefined,
      outputs: Array.isArray(metadata.outputs) ? metadata.outputs : undefined,
      lineage: Array.isArray(metadata.lineage) ? metadata.lineage : undefined,
      phaseKey: typeof metadata.phase_key === "string" ? metadata.phase_key : typeof metadata.phaseKey === "string" ? metadata.phaseKey : undefined,
      version: typeof metadata.version === "string" ? metadata.version : undefined,
      supersedes: typeof metadata.supersedes === "string" ? metadata.supersedes : undefined,
      createdAt: row.created_at,
    };
  }

  createSecretRequest(input: { projectId: string; name: string; vaultRef: string; status?: SecretRequest["status"]; metadata?: Record<string, unknown> },
    { reuseExisting = true }: { reuseExisting?: boolean } = {}): SecretRequest {
    return this.db.transaction(() => {
      const existing = reuseExisting && this.db.query<{ id: string }>("SELECT id FROM secret_requests WHERE project_id=? AND name=? AND status IN ('requested','available') ORDER BY status='available' DESC, created_at DESC, id DESC LIMIT 1")
        .get(input.projectId, input.name);
      if (existing) return this.getSecretRequest(existing.id)!;
      const timestamp = this.timestamp();
      const metadata = redactStoredValue(input.metadata ?? {}) as Record<string, unknown>;
      const value: SecretRequest = { id: this.uuid(), projectId: input.projectId, name: input.name, vaultRef: input.vaultRef,
        status: input.status ?? "requested", metadata, createdAt: timestamp, updatedAt: timestamp };
      this.db.query("INSERT INTO secret_requests (id,project_id,name,vault_ref,status,metadata,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)")
        .run(value.id, value.projectId, value.name, value.vaultRef, value.status, json(value.metadata), timestamp, timestamp);
      this.recordSecretAudit(value.id, "requested", "control", undefined, { name: value.name });
      if (value.status === "requested") {
        const cardAt = this.timestamp();
        const cardPayload = { request_id: value.id, name: value.name, scope: value.metadata.scope };
        const cardSchema = { type: "object", required: ["value"], properties: { value: { type: "secret" } } };
        this.db.query("INSERT OR IGNORE INTO human_action_cards(id,kind,status,project_id,source_ref,title,summary,detail,payload,answer_schema,idempotency_key,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)")
          .run(this.uuid(), "secret_request", "open", value.projectId, value.id, "项目资源待配置", `项目需要配置 ${value.name}`,
            typeof value.metadata.purpose === "string" ? value.metadata.purpose : null, json(cardPayload), json(cardSchema), `secret-request:${value.id}`, cardAt, cardAt);
      }
      return value;
    }).immediate();
  }

  createSourceToolRequest(input: { unitRunId: string; projectId: string; tool: string; source: string }): SecretRequest {
    const normalizedTool = input.tool.trim().toLowerCase().replace(/[^a-z0-9_.-]+/g, "-");
    if (!normalizedTool) throw new Error("source-tool-invalid");
    const request = this.createSecretRequest({
      projectId: input.projectId,
      name: `MAO_SOURCE_TOOL_${normalizedTool.replace(/[^A-Z0-9]+/gi, "_").toUpperCase()}`,
      vaultRef: `vault://resource/source-tool/${this.uuid()}`,
      metadata: { kind: "source-tool", tool: normalizedTool, source: input.source, purpose: `项目需要 ${normalizedTool} 准备来源` },
    });
    this.linkUnitSecret(input.unitRunId, request.id);
    return request;
  }

  linkUnitSecret(unitRunId: string, requestId: string): void {
    this.db.query(this.ignoreInsert("INSERT OR IGNORE INTO unit_secret_requests (unit_run_id,request_id) VALUES (?,?)")).run(unitRunId, requestId);
  }

  unitSecretRequests(unitRunId: string): SecretRequest[] {
    const ids = this.db.query<{ request_id: string }>("SELECT request_id FROM unit_secret_requests WHERE unit_run_id=? ORDER BY request_id").all(unitRunId);
    return ids.flatMap(({ request_id }) => {
      const request = this.getSecretRequest(request_id);
      if (request?.status === "available") this.recordSecretAudit(request.id, "used", "operator", unitRunId);
      return request ? [request] : [];
    });
  }

  resumeResourceRuns(requestId?: string): string[] {
    const candidates = requestId !== undefined
      ? "id IN (SELECT unit_run_id FROM unit_secret_requests WHERE request_id=?)"
      : `EXISTS (SELECT 1 FROM unit_secret_requests WHERE unit_run_id=unit_runs.id)
         AND EXISTS (
           SELECT 1 FROM business_runs AS run WHERE run.id=unit_runs.run_id
             AND run.status IN ('queued','running','failed','paused')
             AND (
               EXISTS (SELECT 1 FROM business_run_dispatch WHERE run_id=run.id)
               OR EXISTS (SELECT 1 FROM unit_runs AS prior WHERE prior.run_id=run.id AND prior.status='completed')
             )
         )`;
    const otherWaits = new Set(["waiting-script-repair", "waiting-foreman-action", "SANDBOX_GRANT_UNSUPPORTED", ...recoverableOperatorFaultParams, ...recoveryHolds]);
    return this.db.transaction(() => {
      const rows = this.db.query<{ id: string; run_id: string; error: string | null }>(`
        SELECT id,run_id,error FROM unit_runs
        WHERE status='waiting_resources'
          AND waiting_foreman_id IS NULL
          AND ${candidates}
          AND NOT EXISTS (
            SELECT 1 FROM unit_secret_requests AS link
            LEFT JOIN secret_requests AS request
              ON request.id=link.request_id
              AND request.project_id=(SELECT project_id FROM business_units WHERE id=unit_runs.unit_id AND kind='operator')
            WHERE link.unit_run_id=unit_runs.id AND (request.status IS NULL OR request.status!='available')
          )
      `).all(...(requestId === undefined ? [] : [requestId]));
      const timestamp = this.timestamp();
      const resumed = new Set<string>();
      for (const row of rows) {
        // Older project resource waits may retain the previous error. A separate live wait still takes priority.
        if (row.error && otherWaits.has(row.error)) continue;
        const run = this.getBusinessRun(row.run_id);
        if (!run || run.status === "completed" || run.status === "cancelled") continue;
        const result = this.db.query(`UPDATE unit_runs SET status=?,session_id=NULL,error=NULL,updated_at=?
          WHERE id=? AND status='waiting_resources' AND waiting_foreman_id IS NULL`)
          .run(readyAfterWait(run), timestamp, row.id);
        if (result.changes && run.status !== "paused") resumed.add(row.run_id);
      }
      return [...resumed];
    }).immediate();
  }

  answerCapabilityCard(id: string, token: string, answer: Record<string, unknown>, by: string) {
    return this.db.transaction(() => {
      const at = this.timestamp();
      const row = this.db.query(claimedCapability).get(id, token, at, at);
      if (!row) return;
      const card = this.humanActionCardFromRow(row);
      const unitRunId = card.sourceRef;
      if (!unitRunId || unitRunId !== card.payload.unit_run_id
        || card.payload.attempt !== undefined && Number(card.payload.attempt) !== Number(row.current_attempt)
        || card.payload.foreman_inbox_id && card.payload.foreman_inbox_id !== row.current_inbox) return;
      const actionId = typeof card.payload.source_action_id === "string" ? card.payload.source_action_id : undefined;
      const signalId = card.payload.signal_id;
      if (typeof signalId === "string" && !this.db.query(currentPermissionWait)
        .get(card.businessSystemId, card.payload.unit_id, signalId, unitRunId)) return;
      const action = String(answer.action);
      const answered = this.answerHumanActionCard(id, token, answer, by);
      if (!answered) return;
      let runIds: string[];
      if (action === "provision_trusted_image") {
        const profile = (this.listHarnessProfiles()).find(item => item.id === card.payload.profile_id && item.role === "operator");
        if (!profile) throw new Error("OPERATOR_HARNESS_PROFILE_UNAVAILABLE");
        this.saveHarnessProfile({ ...profile, image: String(answer.image), imageOrigin: "pinned",
          verification: { state: "unverified", reason: "image supplied by capability resolution", checkedAt: at } });
        runIds = this.resumeCapabilityRun(unitRunId, actionId);
      } else {
        runIds = this.resolveCapabilityRun(unitRunId, action, answer.grant, actionId);
        if (action === "human_policy_change") this.createHumanActionCard(policyChangeCard(card, unitRunId));
      }
      // Settling the capability also resolves the signal when dispatch is deferred by a pause.
      if ((action === "narrow_grant" || action === "provision_trusted_image") && typeof signalId === "string") {
        this.db.query("UPDATE operator_foreman_signals SET status='resolved',updated_at=? WHERE id=? AND foreman_inbox_id=?").run(at, signalId, row.current_inbox);
      }
      return { card: answered, runIds };
    }).immediate();
  }

  resumeCapabilityRun(unitRunId: string, actionId?: string): string[] {
    return this.db.transaction(() => {
      const row = this.db.query<{ run_id: string }>("SELECT run_id FROM unit_runs WHERE id=? AND status='waiting_resources' AND error='SANDBOX_GRANT_UNSUPPORTED'").get(unitRunId);
      if (!row) return [];
      const run = this.getBusinessRun(row.run_id);
      if (!run || run.status === "cancelled" || run.status === "completed") return [];
      const at = this.timestamp();
      this.db.query(`UPDATE unit_runs SET status=?,session_id=NULL,error=NULL,waiting_foreman_id=NULL,updated_at=? WHERE id=? AND status='waiting_resources' AND error='SANDBOX_GRANT_UNSUPPORTED'`).run(readyAfterWait(run), at, unitRunId);
      const dispatchRunIds = run.status === "paused" ? [] : [row.run_id];
      if (dispatchRunIds.length) {
        this.db.query("UPDATE business_runs SET status='queued',updated_at=? WHERE id=? AND status IN ('running','failed')").run(at, row.run_id);
        this.appendEvent("run.unit.resumed", { runId: row.run_id, unitRunId, reason: "human-capability-resolution" });
      }
      if (actionId) this.recordActionReceiptInTransaction(actionId, "applied", { action: "provision_trusted_image", unitRunId, dispatchRunIds }, undefined, at);
      return dispatchRunIds;
    }).immediate();
  }

  /** Applies a structured answer to a missing sandbox capability without entering the Foreman prompt. */
  resolveCapabilityRun(unitRunId: string, action: string, grant?: unknown, actionId?: string): string[] {
    return this.db.transaction(() => {
      const row = this.db.query<{ run_id: string; business_system_id: string; unit_id: string }>(
        "SELECT unit.run_id,run.business_system_id,unit.unit_id FROM unit_runs AS unit JOIN business_runs AS run ON run.id=unit.run_id WHERE unit.id=? AND unit.status='waiting_resources' AND unit.error='SANDBOX_GRANT_UNSUPPORTED'",
      ).get(unitRunId);
      if (!row) return [];
      const run = this.getBusinessRun(row.run_id);
      if (!run || run.status === "cancelled" || run.status === "completed") return [];
      const at = this.timestamp();
      if (action === "deny_and_adapt_operator") {
        this.db.query("UPDATE unit_runs SET status='blocked',error='CAPABILITY_DENIED_ADAPT_OPERATOR',updated_at=? WHERE id=? AND status='waiting_resources' AND error='SANDBOX_GRANT_UNSUPPORTED'").run(at, unitRunId);
        this.db.query("UPDATE business_units SET status='blocked',updated_at=? WHERE id=?").run(at, row.unit_id);
        this.updateRunProgress(row.run_id, "failed", at);
        this.appendEvent("run.unit.blocked", { runId: row.run_id, unitRunId, businessSystemId: row.business_system_id, error: "CAPABILITY_DENIED_ADAPT_OPERATOR" });
        if (actionId) this.recordActionReceiptInTransaction(actionId, "applied", { action, unitRunId, result: "blocked" }, undefined, at);
        return [];
      }
      if (action === "human_policy_change") {
        this.appendEvent("capability.policy.change.requested", { runId: row.run_id, unitRunId, businessSystemId: row.business_system_id, unitId: row.unit_id, reason: "SANDBOX_GRANT_UNSUPPORTED" });
        if (actionId) this.recordActionReceiptInTransaction(actionId, "applied", { action, unitRunId, result: "policy_change_requested" }, undefined, at);
        return [];
      }
      if (action !== "narrow_grant") return [];
      const narrowed = validateOperatorSandboxGrant(grant ?? {});
      if (Object.keys(narrowed).length) throw new Error("CAPABILITY_NARROW_REQUIRES_NO_CONTAINER_GRANT");
      const current = this.db.query<any>("SELECT * FROM runtime_revisions WHERE business_system_id=? AND target_kind='operator' AND target_id=? AND status='active' ORDER BY created_at DESC,id DESC LIMIT 1").get(row.business_system_id, row.unit_id);
      const revisionId = this.uuid();
      const controlId = this.uuid();
      const summary = "Remove unsupported sandbox grant and continue with native Operator";
      this.db.query("INSERT INTO runtime_revisions(id,business_system_id,target_kind,target_id,parent_revision_id,capabilities,configuration,patch_summary,patch_digest,created_by,status,created_at,activated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)")
        .run(revisionId, row.business_system_id, "operator", row.unit_id, current?.id ?? null, "{}", "{}", summary, null, "human:capability-card", "active", at, at);
      this.db.query("UPDATE runtime_revisions SET status='superseded' WHERE business_system_id=? AND target_kind='operator' AND target_id=? AND status='active' AND id<>?").run(row.business_system_id, row.unit_id, revisionId);
      this.db.query("INSERT INTO runtime_control_requests(id,business_system_id,target_kind,target_id,revision_id,kind,scope,reason,status,created_by,created_at,applied_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
        .run(controlId, row.business_system_id, "operator", row.unit_id, revisionId, "patch", "queued", summary, "applied", "human:capability-card", at, at);
      this.db.query(`UPDATE unit_runs SET status=?,session_id=NULL,error=NULL,waiting_foreman_id=NULL,updated_at=? WHERE id=? AND status='waiting_resources' AND error='SANDBOX_GRANT_UNSUPPORTED'`).run(readyAfterWait(run), at, unitRunId);
      const dispatchRunIds = run.status === "paused" ? [] : [row.run_id];
      if (run.status !== "paused") {
        this.db.query("UPDATE business_runs SET status='queued',updated_at=? WHERE id=? AND status IN ('running','failed')").run(at, row.run_id);
        this.authorizeBusinessRunDispatch(row.run_id);
        this.appendEvent("run.unit.resumed", { runId: row.run_id, unitRunId, businessSystemId: row.business_system_id, reason: "human-capability-narrow-grant", revisionId });
      }
      this.appendEvent("runtime.control.applied", { id: controlId, businessSystemId: row.business_system_id, targetId: row.unit_id, revisionId, reason: summary, createdBy: "human:capability-card", dispatchRunIds });
      if (actionId) this.recordActionReceiptInTransaction(actionId, "applied", { action, unitRunId, revisionId, dispatchRunIds }, undefined, at);
      return dispatchRunIds;
    }).immediate();
  }

  private foremanEnvelopeFromRow(row: any): ForemanEnvelope {
    return {
      id: row.id,
      messageId: row.message_id ?? row.messageId,
      text: row.text,
      status: row.status,
      createdAt: row.created_at ?? row.createdAt,
      queuedAt: row.queued_at ?? row.queuedAt ?? row.created_at ?? row.createdAt ?? undefined,
      claimedAt: row.claimed_at ?? row.claimedAt ?? undefined,
      startedAt: row.started_at ?? row.startedAt ?? undefined,
      lastEventAt: row.last_event_at ?? row.lastEventAt ?? undefined,
      completedAt: row.completed_at ?? row.completedAt ?? undefined,
      elapsedMs: row.elapsed_ms ?? row.elapsedMs ?? undefined,
      businessStatus: row.business_status ?? row.businessStatus ?? "not_started",
      businessReason: row.business_reason ?? row.businessReason ?? undefined,
      ...(row.runtime_block && { runtimeBlock: JSON.parse(row.runtime_block) }),
    };
  }

  addTalkMessage(input: { role?: string; body: string; metadata?: Record<string, unknown> }): TalkMessage {
    const observed = this.timestamp();
    const previous = this.db.query<{ created_at: string }>("SELECT created_at FROM business_talk_messages ORDER BY created_at DESC LIMIT 1").get()?.created_at;
    const previousMs = previous ? Date.parse(previous) : Number.NaN;
    const observedMs = Date.parse(observed);
    const createdAt = Number.isFinite(previousMs) && Number.isFinite(observedMs) && previousMs >= observedMs
      ? new Date(previousMs + 1).toISOString() : observed;
    const value: TalkMessage = { id: this.uuid(), role: input.role ?? "user", body: input.body, metadata: input.metadata ?? {}, createdAt };
    this.db.query("INSERT INTO business_talk_messages (id,role,body,metadata,created_at) VALUES (?,?,?,?,?)").run(value.id, value.role, value.body, json(value.metadata), value.createdAt);
    return value;
  }

  private operatorSignalFromRow(row: any): OperatorSignal {
    return {
      id: row.id, runId: row.run_id, unitRunId: row.unit_run_id, unitId: row.unit_id,
      businessSystemId: row.business_system_id, projectId: row.project_id ?? undefined,
      kind: row.kind as OperatorSignalKind, severity: row.severity as OperatorSignalSeverity,
      summary: row.summary, detail: row.detail ?? undefined, requiredResource: row.required_resource ?? undefined,
      requestedAction: row.requested_action ?? undefined,
      permissionRequest: row.permission_request ? validateOperatorSandboxGrant(parseJson(row.permission_request)) : undefined,
      refs: parseList(row.refs), source: row.source,
      requiresAction: Boolean(row.requires_action), dedupeKey: row.dedupe_key, status: row.status,
      createdAt: row.created_at,
    };
  }

  getOperatorSignalByDedupeKey(dedupeKey: string): OperatorSignal | undefined {
    const row = this.db.query("SELECT * FROM operator_foreman_signals WHERE dedupe_key=?").get(dedupeKey);
    return row ? this.operatorSignalFromRow(row) : undefined;
  }

  listOperatorSignals(businessSystemId?: string, limit = 100): OperatorSignal[] {
    const bounded = Math.max(1, Math.min(500, Math.trunc(limit)));
    const rows = businessSystemId
      ? this.db.query("SELECT * FROM operator_foreman_signals WHERE business_system_id=? ORDER BY created_at DESC,id DESC LIMIT ?").all(businessSystemId, bounded)
      : this.db.query("SELECT * FROM operator_foreman_signals ORDER BY created_at DESC,id DESC LIMIT ?").all(bounded);
    return rows.reverse().map((row: any) => this.operatorSignalFromRow(row));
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

  getActionRequest(id: string): ActionRequest | undefined {
    const row = this.db.query("SELECT * FROM action_requests WHERE id=?").get(id);
    return row ? this.actionRequestFromRow(row) : undefined;
  }

  getActionReceipt(actionId: string): ActionReceipt | undefined {
    const row = this.db.query("SELECT * FROM action_receipts WHERE action_id=?").get(actionId);
    return row ? this.actionReceiptFromRow(row) : undefined;
  }

  listActionRequests(status?: ActionRequestStatus): ActionRequest[] {
    const rows = status
      ? this.db.query("SELECT * FROM action_requests WHERE status=? ORDER BY created_at,id").all(status)
      : this.db.query("SELECT * FROM action_requests ORDER BY created_at,id").all();
    return rows.map((row: any) => this.actionRequestFromRow(row));
  }

  private ensureActionForSignal(signal: OperatorSignal, foremanInboxId: string, at: string): void {
    const actionId = `action:${signal.id}`;
    this.db.query(`INSERT OR IGNORE INTO action_requests
      (id,correlation_id,source,source_id,run_id,unit_run_id,foreman_inbox_id,kind,summary,payload,status,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(actionId, `corr:${signal.id}`, "operator_signal", signal.id, signal.runId, signal.unitRunId, foremanInboxId, signal.kind, signal.summary,
        json({ businessSystemId: signal.businessSystemId, projectId: signal.projectId, severity: signal.severity, detail: signal.detail, requiredResource: signal.requiredResource, requestedAction: signal.requestedAction, refs: signal.refs, permissionRequest: signal.permissionRequest, question: signal.question }),
        "open", at, at);
    this.db.query("UPDATE action_requests SET foreman_inbox_id=?,updated_at=? WHERE id=? AND foreman_inbox_id IS NULL")
      .run(foremanInboxId, at, actionId);
  }

  private recordActionReceiptInTransaction(actionId: string, outcome: ActionReceiptOutcome, result: Record<string, unknown> = {}, reason?: string, at = this.timestamp()): ActionReceipt | undefined {
    const action = this.db.query<{ id: string; correlation_id?: string; source_id: string; fault_status: string | null }>(
      "SELECT action.id,action.correlation_id,action.source_id,fault.status AS fault_status FROM action_requests AS action LEFT JOIN operator_faults AS fault ON fault.signal_id=action.source_id WHERE action.id=?",
    ).get(actionId);
    if (!action) return undefined;
    if (action.fault_status && reason !== "operator-fault-verified") {
      if (action.fault_status === "resolved" || action.fault_status === "cancelled") return this.getActionReceipt(actionId);
      // A finished mailbox call is evidence of an action. Only a live human request transfers ownership.
      const pendingHuman = this.db.query("SELECT card.id FROM human_action_cards card JOIN operator_foreman_signals signal ON signal.id=? WHERE card.status IN ('open','claimed') AND card.source_ref IN (signal.id,signal.foreman_inbox_id) LIMIT 1").get(action.source_id);
      action.fault_status = pendingHuman ? "waiting_human" : "open";
      this.db.query("UPDATE operator_faults SET status=?,updated_at=? WHERE signal_id=?").run(action.fault_status, at, action.source_id);
    }
    const receiptId = `receipt:${actionId}`;
    this.db.query(`INSERT OR REPLACE INTO action_receipts(id,correlation_id,action_id,outcome,result,reason,created_at)
      VALUES (?,?,?,?,?,?,?)`).run(receiptId, action.correlation_id ?? `corr:${actionId}`, actionId, outcome, json(result), reason ?? null, at);
    const status: ActionRequestStatus = action.fault_status && reason !== "operator-fault-verified"
      ? action.fault_status === "waiting_human" ? "waiting_human" : "open"
      : outcome === "applied" ? "applied" : outcome === "returned" ? "resolved" : outcome === "no_change" ? "waiting_human" : "failed";
    this.db.query("UPDATE action_requests SET status=?,updated_at=? WHERE id=?").run(status, at, actionId);
    return this.actionReceiptFromRow(this.db.query("SELECT * FROM action_receipts WHERE action_id=?").get(actionId));
  }

  recordActionReceipt(actionId: string, outcome: ActionReceiptOutcome, result: Record<string, unknown> = {}, reason?: string): ActionReceipt | undefined {
    return this.db.transaction(() => this.recordActionReceiptInTransaction(actionId, outcome, result, reason)).immediate();
  }

  getOperatorPermissionFeedback(unitRunId: string) {
    const sql = operatorPermissionFeedbackQuery("grant", hasTable(this.db, "runtime_permission_grants"));
    return readOperatorPermissionFeedback(this.db.query<OperatorPermissionFeedbackRow>(sql).all(unitRunId), parseJson);
  }

  respondToOperatorPermission(input: OperatorPermissionResponse): OperatorPermissionResponseResult | undefined {
    return this.db.transaction(() => {
      const { businessSystemId, runId, unitRunId, signalId, inboxId, decision, reason, nextStep } = input;
      const signal = this.db.query<PermissionSignalRow>(pendingPermissionResponse(hasTable(this.db, "runtime_permission_grants"))).get(businessSystemId, runId, unitRunId, signalId, inboxId);
      if (!signal || (decision !== "revise" && decision !== "denied") || !reason.trim() || !nextStep.trim()) return undefined;
      const at = this.timestamp();
      const feedback = this.recordPermissionFeedback(signal, decision, reason, nextStep, at);
      const resumed = feedback.decision !== "platform" && Boolean(this.resumeForemanAction(runId, unitRunId, inboxId));
      const events = [this.appendEvent("operator.permission.responded", { businessSystemId, projectId: signal.project_id ?? undefined, runId, unitRunId, ...feedback, resumed })];
      return { runId, unitRunId, resumed, events };
    }).immediate();
  }

  private recordPermissionFeedback(signal: PermissionSignalRow, decision: "revise" | "denied", reason: string | undefined, nextStep: string | undefined, at: string) {
    const platform = isPlatformNetworkRequest(signal);
    const feedback = permissionFeedback(signal.id, platform ? "platform" : decision, reason, platform ? undefined : nextStep);
    this.recordActionReceiptInTransaction(`action:${signal.id}`, platform ? "no_change" : "returned", feedback,
      platform ? "sandbox-network-authorization-required" : feedback.reason, at);
    if (!platform) this.db.query("UPDATE operator_foreman_signals SET status='denied',updated_at=? WHERE id=? AND status IN ('queued','acknowledged')").run(at, signal.id);
    return feedback;
  }

  enqueueOperatorSignal(input: OperatorSignalInput, faultSignalId?: string, previousInboxId?: string): { signal: OperatorSignal; message: TalkMessage; envelope: ForemanEnvelope; events: Event[]; duplicate: boolean } {
    return this.db.transaction(() => {
      const existing = this.db.query("SELECT * FROM operator_foreman_signals WHERE dedupe_key=?").get(input.dedupeKey) as any;
      if (existing) {
        const signal = this.operatorSignalFromRow(existing);
        const envelope = existing.foreman_inbox_id ? this.getForemanMessage(existing.foreman_inbox_id) : undefined;
        const message = envelope ? this.db.query("SELECT * FROM business_talk_messages WHERE id=?").get(envelope.messageId) as any : undefined;
        if (envelope && message && envelope.id !== previousInboxId) {
          if (faultSignalId) this.ensureActionForSignal(signal, envelope.id, this.timestamp());
          return { signal, message: { id: message.id, role: message.role, body: message.body, metadata: parseJson(message.metadata), createdAt: message.created_at }, envelope, events: [], duplicate: true };
        }
        if (faultSignalId !== signal.id) throw new Error("operator signal is missing its Foreman message");
        if (envelope) this.db.query("UPDATE foreman_outbox SET status='failed' WHERE id=? AND status='queued'").run(envelope.id);
      }
      const createdAt = this.timestamp();
      const permissionRequest = input.permissionRequest ? validateOperatorSandboxGrant(input.permissionRequest) : undefined;
      if (permissionRequest && input.kind !== "permission_request") throw new Error("PERMISSION_REQUEST_INVALID:kind");
      const signal: OperatorSignal = existing ? this.operatorSignalFromRow(existing)
        : { ...input, ...(permissionRequest ? { permissionRequest } : {}), id: faultSignalId ?? this.uuid(), status: "queued", createdAt };
      if (!existing) this.db.query(`INSERT INTO operator_foreman_signals
        (id,run_id,unit_run_id,unit_id,business_system_id,project_id,kind,severity,summary,detail,required_resource,requested_action,permission_request,refs,source,requires_action,dedupe_key,status,created_at,updated_at,attempt)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,(SELECT attempt FROM unit_runs WHERE id=? AND run_id=?))`)
        .run(signal.id, signal.runId, signal.unitRunId, signal.unitId, signal.businessSystemId, signal.projectId ?? null,
          signal.kind, signal.severity, signal.summary, signal.detail ?? null, signal.requiredResource ?? null,
          signal.requestedAction ?? null, permissionRequest ? json(permissionRequest) : null, json(signal.refs), signal.source, signal.requiresAction ? 1 : 0,
          signal.dedupeKey, signal.status, createdAt, createdAt, signal.unitRunId, signal.runId);
      const message = this.addTalkMessage({ role: "operator", body: signal.summary, metadata: {
        source: "operator", signal_id: signal.id, signal_kind: signal.kind, severity: signal.severity,
        ...(input.execution && { execution_fault: true }),
        run_id: signal.runId, unit_run_id: signal.unitRunId, unit_id: signal.unitId,
        business_system_id: signal.businessSystemId, project_id: signal.projectId, refs: signal.refs,
        detail: signal.detail, required_resource: signal.requiredResource, requested_action: signal.requestedAction,
        permission_request: signal.permissionRequest,
        requires_action: signal.requiresAction, ...(previousInboxId && { previous_inbox_id: previousInboxId }),
        ...(signal.question && { question: signal.question, options: signal.question.options, allow_custom: signal.question.allowCustomInput }),
      } });
      this.bridgeHumanTalk(message.id, message.body, "operator");
      const direct = input.browserAuthorization && !input.browserAuthorization.machineId;
      const envelope = this.queueForemanMessage(message.id, message.body, signal.requiresAction && !direct ? "queued" : "done");
      if (direct) {
        envelope.businessStatus = "blocked_input";
        envelope.businessReason = "browser-authorization";
        this.db.query("UPDATE foreman_outbox SET business_status=?,business_reason=? WHERE id=?")
          .run(envelope.businessStatus, envelope.businessReason, envelope.id);
      }
      message.metadata = { ...message.metadata, inbox_id: envelope.id };
      this.db.query("UPDATE business_talk_messages SET metadata=? WHERE id=?").run(json(message.metadata), message.id);
      this.db.query("UPDATE operator_foreman_signals SET foreman_inbox_id=?,updated_at=? WHERE id=?").run(envelope.id, createdAt, signal.id);
      if (signal.requiresAction) this.ensureActionForSignal(signal, envelope.id, createdAt);
      if (faultSignalId) this.db.query("UPDATE action_requests SET foreman_inbox_id=? WHERE id=?").run(envelope.id, `action:${signal.id}`);
      const events = [
        this.appendEvent(existing || faultSignalId ? "operator.signal.recovered" : "operator.signal.created", signal),
        this.appendEvent("talk.message.created", message),
      ];
      if (envelope.status === "queued") events.push(this.appendEvent("foreman.message.queued", envelope));
      return { signal, message, envelope, events, duplicate: false };
    }).immediate();
  }

  enqueueForemanTalk(input: Parameters<SqliteStore["addTalkMessage"]>[0], humanChat = false, attachmentDigest?: string): { message: TalkMessage; envelope: ForemanEnvelope; events: Event[] } {
    return this.db.transaction(() => {
      const reviewEvents: Event[] = [];
      const id = conversationId(input.metadata);
      const session = id ? this.db.query<Conversation>("SELECT * FROM foreman_conversations WHERE id=?").get(id) : null;
      if (id && (!acceptsConversation(session, input.metadata?.business_system_id, input.metadata?.project_id)
        || humanChat && session?.kind !== "chat")) throw new Error("FOREMAN_SESSION_NOT_AVAILABLE");
      if (humanChat) {
        const planMode = session ? Boolean(session.plan_mode) : this.getForemanPlanMode();
        const metadata = { ...input.metadata, foreman_mode: planMode ? "plan" : "default" };
        input = { ...input, metadata };
        const reviews = this.db.query<ForemanPlanRow>("SELECT * FROM foreman_plans WHERE scope_key=? AND status='ready' AND review_token IS NOT NULL").all(reviewScope(metadata, foremanPlanScope(metadata)));
        for (const review of reviews) {
          this.db.query("UPDATE foreman_plans SET review_token=NULL WHERE id=?").run(review.id);
          reviewEvents.push(this.appendEvent("foreman.plan.updated", { inboxId: review.id, plan: { ...projectForemanPlan(review), nativeReview: false },
            businessSystemId: input.metadata?.business_system_id, projectId: input.metadata?.project_id }));
        }
      }
      const message = this.addTalkMessage(input);
      // The legacy mailbox cannot express a private conversation or its claim fence.
      if (!id) this.bridgeHumanTalk(message.id, message.body, "human");
      const envelope = this.queueForemanMessage(message.id, message.body, "queued", id);
      if (attachmentDigest) this.setPlatformRecord(attachmentKey(envelope.id), addAttachment(attachmentDigest));
      message.metadata = { ...message.metadata, inbox_id: envelope.id };
      this.db.query("UPDATE business_talk_messages SET metadata=? WHERE id=?").run(json(message.metadata), message.id);
      const events = [
        ...reviewEvents,
        this.appendEvent("talk.message.created", message),
        this.appendEvent("foreman.message.queued", envelope),
      ];
      return { message, envelope, events };
    }).immediate();
  }

  /**
   * Adds a user message to an existing Foreman turn. The turn id stays stable
   * so the official Harness session and the UI conversation remain the same.
   * A live claim finishes its current prompt first, then is requeued for the
   * appended input. Queued and paused turns can be dispatched immediately.
   */
  setupReviewOriginId(reviewId: string) {
    return (this.db.query<{ origin_id: string }>("SELECT origin_id FROM production_operator_reviews WHERE review_id=? AND returned_at IS NOT NULL").get(reviewId))?.origin_id;
  }

  private returnSetupReview(reviewId: string, outcome: string) {
    const link = this.db.query<{ stage_key: string; origin_id: string }>(
      "SELECT stage_key,origin_id FROM production_operator_reviews WHERE review_id=? AND returned_at IS NULL").get(reviewId);
    if (!link) return;
    const changed = this.db.query("UPDATE production_operator_reviews SET returned_at=? WHERE review_id=? AND returned_at IS NULL")
      .run(this.timestamp(), reviewId);
    if (!changed.changes) return;
    this.appendForemanConversation(link.origin_id, setupReviewReceipt(link.stage_key, outcome), { setup_review_id: reviewId }, "system");
  }

  private inheritTalkAttachments(from: string, to: string) {
    const grant = this.getPlatformRecord(attachmentKey(from));
    if (grant) this.setPlatformRecord(attachmentKey(to), grant.value);
  }

  appendForemanConversation(id: string, body: string, metadata: Record<string, unknown> = {}, role: "user" | "system" = "user", attachmentDigest?: string): { message: TalkMessage; envelope: ForemanEnvelope; events: Event[] } | undefined {
    return this.db.transaction(() => {
      const current = this.db.query<{ id: string; message_id: string; text: string; status: ForemanEnvelope["status"] }>(
        "SELECT id,message_id,text,status FROM foreman_outbox WHERE id=?",
      ).get(id);
      if (!current || current.status === "cancelled") return undefined;
      const original = this.db.query<{ metadata: string }>("SELECT metadata FROM business_talk_messages WHERE id=?").get(current.message_id);
      const sourceMetadata = parseJson(original?.metadata);
      const conversation = conversationId(sourceMetadata);
      if (metadata.foreman_session_id !== undefined && metadata.foreman_session_id !== conversation) return;
      if (conversation) {
        const session = this.db.query<Conversation>("SELECT * FROM foreman_conversations WHERE id=?").get(conversation);
        if (!session || session.status === "closed" || session.status === "paused" && role === "user" && !metadata.foreman_question_id
          || metadata.business_system_id !== undefined && metadata.business_system_id !== session.business_system_id
          || metadata.project_id !== undefined && metadata.project_id !== session.project_id) return;
      }
      if (attachmentDigest) {
        const key = attachmentKey(id);
        this.setPlatformRecord(key, addAttachment(attachmentDigest, this.getPlatformRecord(key)?.value));
      }
      const message: TalkMessage = {
        id: this.uuid(), role, body,
        metadata: { ...sourceMetadata, ...metadata, inbox_id: id, append_to_inbox_id: id },
        createdAt: this.timestamp(),
      };
      this.db.query("INSERT INTO business_talk_messages (id,role,body,metadata,created_at) VALUES (?,?,?,?,?)")
        .run(message.id, message.role, message.body, json(message.metadata), message.createdAt);
      const text = current.text ? `${current.text}\n\n${body}` : body;
      const events: Event[] = [this.appendEvent("talk.message.created", message)];
      if (current.status === "claimed" || current.status === "processing") {
        this.db.query("UPDATE business_talk_messages SET metadata=? WHERE id=?").run(json({ ...sourceMetadata, append_pending: true }), current.message_id);
      }
      if ((current.status === "paused" && role === "user") || current.status === "done" || current.status === "failed") {
        this.db.query("UPDATE foreman_outbox SET text=?,status='queued',claim_token=NULL,claimed_at=NULL,completed_at=NULL,last_event_at=?,business_status='not_started',business_reason='appended' WHERE id=?")
          .run(text, message.createdAt, id);
      } else {
        this.db.query("UPDATE foreman_outbox SET text=?,last_event_at=? WHERE id=?").run(text, message.createdAt, id);
      }
      const envelope = this.foremanEnvelopeFromRow(this.db.query("SELECT * FROM foreman_outbox WHERE id=?").get(id));
      if (envelope.status === "queued") events.push(this.appendEvent("foreman.message.requeued", { ...envelope, inboxId: id, reason: "appended" }));
      return { message, envelope, events };
    }).immediate();
  }

  enqueueOperatorConfigurationTasks(tasks: readonly OperatorConfigurationTask[]) {
    return this.enqueueSupervisionTasks("operator-configuration",tasks);
  }

  enqueueSupervisionTasks(kind:"operator-configuration"|"machine-runtime",
    tasks:readonly {key:string;body:string;metadata:Record<string,unknown>}[]) {
    return this.db.transaction(() => tasks.flatMap(({ key, body, metadata }) => {
      const recordKey = `${kind}:${createHash("sha256").update(key).digest("hex")}`;
      const inboxId = this.getPlatformRecord(recordKey)?.value.inboxId;
      const prior = typeof inboxId === "string" ? this.getForemanMessage(inboxId) : undefined;
      if (prior?.status === "queued" || prior?.status === "claimed") return [];
      const task = this.enqueueForemanTalk({ role: "system", body, metadata });
      this.setPlatformRecord(recordKey, { inboxId: task.envelope.id });
      return [task];
    })).immediate();
  }

  private patrolState() {
    const state = this.getPlatformRecord(experienceReviewStateKey)?.value ?? {};
    const schedule = readPatrolSchedule(state);
    if (schedule) return { state, schedule };
    const first = this.db.query<{ first_change: string | null }>(pendingExperienceReview).get()?.first_change;
    const initialized = initialPatrolSchedule(state, this.clock.now().getTime(), first);
    this.setPlatformRecord(experienceReviewStateKey, { ...state, ...initialized });
    return { state, schedule: initialized };
  }

  scheduledForemanPatrols(limit: number) {
    const settings = this.getPlatformRecord("platform_settings")?.value;
    if (!foremanPatrolEnabled(settings)) return [];
    const existing = this.getPlatformRecord(experienceReviewStateKey)?.value;
    const schedule = (existing && readPatrolSchedule(existing)) ?? this.db.transaction(() => this.patrolState()).immediate().schedule;
    const interval = patrolInterval(settings);
    const start = futurePatrolStart(schedule, interval, this.clock.now().getTime());
    if (!Number.isFinite(new Date(start).getTime())) return [];
    return scheduledPatrols(start, interval, limit, this.db.query<PatrolCancellationRow>(upcomingPatrolCancellations).all(start));
  }

  cancelScheduledForemanPatrol(id: string) {
    return this.db.transaction(() => {
      const settings = this.getPlatformRecord("platform_settings")?.value;
      if (!foremanPatrolEnabled(settings)) return;
      const { state, schedule } = this.patrolState();
      const parsedId = parsePatrolOccurrenceId(id);
      const old = parsedId === undefined ? lastSkippedExperienceReview(state.lastSkip) : undefined;
      if (old?.id === id) return { patrol: { id, scheduledAt: old.scheduledAt, cancelledAt: old.skippedAt }, events: [] };
      const first = parsedId === undefined ? this.db.query<{ first_change: string | null }>(pendingExperienceReview).get()?.first_change : undefined;
      const legacy = first ? legacyExperienceReviewOccurrence(first, state, settings) : undefined;
      const ms = parsedId ?? (legacy?.id === id ? Date.parse(legacy.scheduledAt) : undefined);
      if (ms === undefined) return;
      const existing = this.db.query<PatrolCancellationRow>(patrolCancellation).get(ms);
      if (existing) return { patrol: { ...patrolCancellationReceipt(existing), id }, events: [] };
      if (cancellablePatrolId(id, schedule, patrolInterval(settings), this.clock.now().getTime(), legacy) === undefined) return;
      const at = this.timestamp();
      this.db.query(insertPatrolCancellation).run(ms, at);
      const patrol = { ...patrolOccurrence(ms), cancelledAt: at };
      return { patrol: { ...patrol, id }, events: [this.appendEvent(foremanPatrolCancelledEvent, patrol)] };
    }).immediate();
  }

  recoverScheduledTasks() {
    const events = this.recoverOperatorFaults();
    const settings = this.getPlatformRecord("platform_settings")?.value;
    if (!foremanPatrolEnabled(settings)) return events;
    const state = this.getPlatformRecord(experienceReviewStateKey)?.value;
    const schedule = state && readPatrolSchedule(state);
    if (schedule && duePatrol(schedule, patrolInterval(settings), this.clock.now().getTime()) === undefined) return events;
    const patrol = this.db.transaction(() => {
      const settings = this.getPlatformRecord("platform_settings")?.value;
      if (!foremanPatrolEnabled(settings)) return [];
      const { state, schedule } = this.patrolState();
      const now = this.timestamp();
      const due = duePatrol(schedule, patrolInterval(settings), Date.parse(now));
      if (due === undefined) return [];
      const checked = { ...state, ...schedule, checkedThrough: due };
      if (this.db.query(patrolCancellation).get(due)) {
        this.setPlatformRecord(experienceReviewStateKey, checked);
        return [];
      }
      if (typeof state.inboxId === "string" && this.db.query(activeForemanPatrol).get(state.inboxId)) {
        this.setPlatformRecord(experienceReviewStateKey, checked);
        return [this.appendEvent(foremanPatrolSkippedEvent, { ...patrolOccurrence(due), reason: "patrol_active" })];
      }
      const seq = Number(this.db.query<{ event_seq: number | null }>(foremanPatrolWork).get(schedule.lastEventSeq)?.event_seq ?? 0);
      const experienceChanges = this.db.query(consumeExperienceChanges).run(now).changes;
      if (!seq && !experienceChanges) {
        this.setPlatformRecord(experienceReviewStateKey, checked);
        return [this.appendEvent(foremanPatrolSkippedEvent, { ...patrolOccurrence(due), reason: "no_changes" })];
      }
      const task = this.enqueueForemanTalk(foremanPatrolMessage(due, state));
      this.setPlatformRecord(experienceReviewStateKey, { ...checked, lastReview: now, lastEventSeq: seq || schedule.lastEventSeq, inboxId: task.envelope.id });
      return [...task.events, this.appendEvent(foremanPatrolScheduledEvent, { ...patrolOccurrence(due), inboxId: task.envelope.id })];
    }).immediate();
    return [...events, ...patrol];
  }

  private cancelQueuedForemanPatrols() {
    const events: Event[] = [];
    for (const { id, metadata } of this.db.query<{ id: string; metadata: string }>(queuedSystemTurns).all()) {
      if (!isForemanPatrolKind(parseJson(metadata).kind)) continue;
      const cancelled = this.cancelForemanTurn(id, "queued");
      if (cancelled) events.push(cancelled.event);
    }
    return events;
  }

  applyForemanPatrolSetting(wasEnabled: boolean, enabled: boolean) {
    if (enabled === wasEnabled) return [];
    const events = this.cancelQueuedForemanPatrols();
    if (!enabled) return events;
    const { state, schedule } = this.patrolState();
    this.setPlatformRecord(experienceReviewStateKey, {
      ...state, ...schedule, checkedThrough: Math.max(schedule.checkedThrough, this.clock.now().getTime()),
    });
    return events;
  }

  listTalkMessages(limit?: number, { excludeCancelled = false } = {}): TalkMessage[] {
    const from = `FROM business_talk_messages message${excludeCancelled ? ` WHERE ${excludeCancelledForemanTalk(this.db.dialect ?? "sqlite")}` : ""}`;
    const rows = limit === undefined
      ? this.db.query(`SELECT message.* ${from} ORDER BY message.created_at, message.id`).all()
      : this.db.query(`SELECT message.* ${from} ORDER BY message.created_at DESC, message.id DESC LIMIT ?`).all(limit).reverse();
    return rows.map((row: any) => ({
      id: row.id, role: row.role, body: row.body, metadata: parseJson(row.metadata), createdAt: row.created_at,
    }));
  }

  talkMessageMetadata(id: string): Record<string, unknown> {
    const row = this.db.query<{ metadata: string }>("SELECT metadata FROM business_talk_messages WHERE id=?").get(id);
    return parseJson(row?.metadata);
  }

  previousForemanTurns(inboxId: string): Array<{ user: string; foreman?: string }> {
    const previous = this.db.query<{ id: string; user: string }>(`
      SELECT prior.id, substr(message.body, 1, 1000) AS user
      FROM foreman_outbox AS prior
      JOIN business_talk_messages AS message ON message.id = prior.message_id
      JOIN foreman_outbox AS current ON current.id = ?
      WHERE prior.queue_seq < current.queue_seq
        AND (prior.conversation_id=current.conversation_id OR
          (prior.conversation_id IS NULL AND current.conversation_id IS NULL AND
          prior.queue_seq > COALESCE((SELECT value FROM business_sequences WHERE name='foreman_session_reset'), -1)))
        AND prior.status = 'done' AND message.role IN ('user','human','operator')
      ORDER BY prior.queue_seq DESC,prior.id DESC LIMIT 4
    `).all(inboxId);
    if ((this.db.dialect ?? "sqlite") === "sqlite") {
      const reply = this.db.query<{ body: string }>(latestForemanReply);
      return previous.reverse().map(({ id, user }) => ({ user, foreman: reply.get(id)?.body.slice(0, 1000) }));
    }
    const replies = this.db.query<{ body: string; metadata: string; created_at: string; id: string }>(
      "SELECT body,metadata,created_at,id FROM business_talk_messages WHERE role='foreman' ORDER BY created_at DESC,id DESC",
    ).all();
    const byInbox = new Map<string, string>();
    for (const reply of replies) {
      const metadata = parseJson(reply.metadata);
      if (typeof metadata.inbox_id === "string" && !byInbox.has(metadata.inbox_id)) byInbox.set(metadata.inbox_id, reply.body.slice(0, 1000));
    }
    return previous.reverse().map(({ id, user }) => ({ user, foreman: byInbox.get(id) }));
  }

  queueForemanMessage(messageId: string, text: string, status: "queued" | "done" = "queued", conversation?: string): ForemanEnvelope {
    const queuedAt = this.timestamp();
    const queueSeq = this.nextSequence("foreman_outbox");
    const recorded = status === "done";
    const value: ForemanEnvelope = {
      id: this.uuid(), messageId, text, status, createdAt: queuedAt, queuedAt,
      businessStatus: recorded ? "no_change" : "not_started",
      ...(recorded && { completedAt: queuedAt, lastEventAt: queuedAt, elapsedMs: 0 }),
    };
    this.db.query("INSERT INTO foreman_outbox (id,message_id,text,status,created_at,queued_at,business_status,queue_seq,completed_at,last_event_at,elapsed_ms,conversation_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
      .run(value.id, value.messageId, value.text, value.status, value.createdAt, value.queuedAt, value.businessStatus, queueSeq,
        value.completedAt ?? null, value.lastEventAt ?? null, value.elapsedMs ?? null, conversation ?? null);
    return value;
  }

  settleInformationalForemanTurns(): void {
    this.db.query(`UPDATE foreman_outbox SET status='done',claim_token=NULL,
      completed_at=COALESCE(queued_at,created_at),last_event_at=COALESCE(queued_at,created_at),
      elapsed_ms=0,business_status='no_change',business_reason=NULL
      WHERE status='queued' AND id IN (
        SELECT foreman_inbox_id FROM operator_foreman_signals WHERE requires_action=0 AND foreman_inbox_id IS NOT NULL
      )`).run();
  }

  bridgeHumanTalk(messageId: string, text: string, role = "human"): void {
    if (!this.bridgeLegacy || this.legacy || !this.hasLegacyTable("talk_messages") || !this.hasLegacyTable("agent_messages")) return;
    const timestamp = this.timestamp();
    const mailboxId = `bun-am-${this.uuid()}`;
    this.db.query(this.ignoreInsert("INSERT OR IGNORE INTO talk_messages (id,role,kind,by_name,body,reply_state,in_reply_to,card_type,ref_kind,ref_id,card,mailbox_id,created_at) VALUES (?,?,?,?,?,'open',NULL,NULL,NULL,NULL,'{}',?,?)"))
      .run(messageId, role, "text", "bun", text, mailboxId, timestamp);
    const messageBody = JSON.stringify({ message: messageId, by: "bun", text });
    const agent = this.db.query<{ name: string }>("SELECT name FROM agents WHERE name='foreman'").get();
    if (agent) this.db.query("UPDATE agents SET state='active',updated_at=? WHERE name='foreman'").run(timestamp);
    else this.db.query("INSERT INTO agents (name,state,updated_at) VALUES ('foreman','active',?)").run(timestamp);
    const hasSequence = tableColumns(this.db, "agent_messages").has("enqueue_seq");
    if (hasSequence) {
      const next = this.db.query("SELECT COALESCE(MAX(enqueue_seq),0) + 1 AS next FROM agent_messages").get() as { next: number };
      this.db.query(this.ignoreInsert("INSERT OR IGNORE INTO agent_messages (id,agent,kind,source,body,state,turn,attempts,not_before,created_at,updated_at,enqueue_seq) VALUES (?,?,?,?,?,'pending',NULL,0,NULL,?,?,?)"))
        .run(mailboxId, "foreman", "talk", `talk:${messageId}`, messageBody, timestamp, timestamp, next.next);
    } else {
      this.db.query(this.ignoreInsert("INSERT OR IGNORE INTO agent_messages (id,agent,kind,source,body,state,turn,attempts,not_before,created_at,updated_at) VALUES (?,?,?,?,?,'pending',NULL,0,NULL,?,?)"))
        .run(mailboxId, "foreman", "talk", `talk:${messageId}`, messageBody, timestamp, timestamp);
    }
  }

  listForemanInbox(limit = 50): ForemanEnvelope[] {
    const bounded = Math.max(1, Math.min(200, Math.trunc(limit)));
    return this.db.query(`SELECT * FROM foreman_outbox WHERE status IN ('queued','claimed','processing')
      AND ${availableForemanTurn(this.db.dialect)} ORDER BY queue_seq, id LIMIT ?`).all(bounded).map((row: any) => this.foremanEnvelopeFromRow(row));
  }

  retryCancelledForemanTurn(id: string) {
    return this.db.transaction(() => {
      const original = this.getForemanMessage(id);
      if (!original || original.status !== "cancelled") {
        return { code: "FOREMAN_TURN_NOT_CANCELLED", error: "该厂长轮次未取消" };
      }
      const message = cancelledSource(this.db.query<CancelledSourceRow>(cancelledForemanMessage).get(original.messageId));
      if (!message) return { code: "FOREMAN_RETRY_SOURCE_INACTIVE", error: "找不到原厂长消息" };
      if (message.role === "system" && isForemanPatrolKind(message.metadata.kind)
        && !foremanPatrolEnabled(this.getPlatformRecord("platform_settings")?.value)) return patrolTurnPaused;
      const retryId = this.getPlatformRecord(cancelledRetryKey(id))?.value.inboxId;
      if (typeof retryId === "string") {
        const envelope = this.getForemanMessage(retryId);
        const message = envelope && cancelledSource(this.db.query<CancelledSourceRow>(cancelledForemanMessage).get(envelope.messageId));
        return envelope && message ? { envelope, message, duplicate: true, events: [] }
          : { code: "FOREMAN_RETRY_SOURCE_REPLACED", error: "该厂长轮次已重新提交" };
      }
      const signal = cancelledRetrySignal(message);
      const run = foremanResultRun(message.metadata);
      const context = signal && this.db.query<CancelledRetrySource>(cancelledRetryContext)
        .get(signal.signalId, signal.runId, signal.unitRunId, signal.systemId);
      const failure = cancelledRetryFailure(id, message, context, run && this.db.query<RetryResultContext>(retryResultContext).get(run.id));
      if (failure) return failure;
      const queued = this.enqueueForemanTalk(retryCancelledInput(message, id));
      this.inheritTalkAttachments(id, queued.envelope.id);
      if (signal) {
        const next = queued.envelope.id;
        const at = this.timestamp();
        this.db.query(retryCancelledSignal).run(next, at, signal.signalId, id);
        this.db.query(retryCancelledAction).run(next, at, signal.signalId, id);
        this.db.query(retryCancelledFault).run(at, signal.signalId);
        this.db.query(retryCancelledWait).run(next, signal.unitRunId, id);
        if (context && context.fault_attempt == null && Number(context.requires_action)) {
          this.db.query(clearCancelledDisposition).run(`action:${signal.signalId}`);
        }
      }
      this.setPlatformRecord(cancelledRetryKey(id), { inboxId: queued.envelope.id });
      return { ...queued, duplicate: false };
    }).immediate();
  }

  listQueuedForemanMessageIds(): string[] {
    const now = this.timestamp();
    this.db.query(recoverMissingQuestionCards).run(now, now, now);
    return this.db.query<{ id: string }>(
      `SELECT id FROM foreman_outbox WHERE status='queued' AND ${activeConversation} AND ${availableForemanTurn(this.db.dialect)} ORDER BY queue_seq, id`,
    ).all().map(({ id }) => id);
  }

  getForemanMessage(id: string): ForemanEnvelope | undefined {
    const row = this.db.query("SELECT * FROM foreman_outbox WHERE id=?").get(id);
    return row ? this.foremanEnvelopeFromRow(row) : undefined;
  }

  listForemanTurns(messageIds: readonly string[]): ForemanEnvelope[] {
    if (!messageIds.length) return [];
    const placeholders = messageIds.map(() => "?").join(",");
    return this.db.query<any>(`
      SELECT id, message_id, text, status, created_at, queued_at, claimed_at, started_at, last_event_at, completed_at, elapsed_ms, business_status, business_reason, runtime_block
      FROM foreman_outbox
      WHERE message_id IN (${placeholders}) ORDER BY queue_seq, id
    `).all(...messageIds).map((row: any) => this.foremanEnvelopeFromRow(row));
  }

  claimForemanMessage(id: string, claimToken = randomUuid()): ForemanEnvelope | undefined {
    return this.db.transaction(() => {
      if (!syncConversationAvailable(this.db, id)) return;
      if (!foremanPatrolEnabled(this.getPlatformRecord("platform_settings")?.value)) {
        const source = this.db.query<{ metadata: string }>(queuedSystemTurns + " AND inbox.id=?").get(id);
        if (source && isForemanPatrolKind(parseJson(source.metadata).kind)) return;
      }
      const claimedAt = this.timestamp();
      const changed = this.db.query(`UPDATE foreman_outbox SET status='claimed',claim_token=?,claimed_at=?,started_at=COALESCE(started_at,?),last_event_at=?,business_status='in_progress',business_reason=NULL
        WHERE id=? AND status='queued' AND ${availableForemanTurn(this.db.dialect)}`)
        .run(claimToken, claimedAt, claimedAt, claimedAt, id);
      if (!changed.changes) return undefined;
      this.db.query(clearNativeReview).run(id, id);
      this.db.query("UPDATE operator_foreman_signals SET status='acknowledged',updated_at=? WHERE foreman_inbox_id=? AND status='queued'").run(claimedAt, id);
      return this.getForemanMessage(id);
    }).immediate();
  }

  ownsForemanClaim(id: string, claimToken: string, executionPlanId?: string): boolean {
    if(this.writable&&!this.writable())return false;
    if (executionPlanId !== undefined) return Boolean(this.db.query(`SELECT t.id FROM foreman_outbox t
      JOIN foreman_plans p ON p.execution_id=t.id WHERE t.id=? AND t.status='claimed' AND t.claim_token=?
      AND p.id=? AND p.status='executing'`).get(id, claimToken, executionPlanId));
    return Boolean(this.db.query("SELECT id FROM foreman_outbox WHERE id=? AND status='claimed' AND claim_token=?").get(id, claimToken));
  }

  touchForemanClaim(id: string, claimToken: string, activity = false): boolean {
    const at = this.timestamp();
    // A heartbeat keeps ownership, but it is not a new conversation event.
    const updated = activity
      ? this.db.query("UPDATE foreman_outbox SET claimed_at=?,last_event_at=? WHERE id=? AND status='claimed' AND claim_token=?")
        .run(at, at, id, claimToken)
      : this.db.query("UPDATE foreman_outbox SET claimed_at=? WHERE id=? AND status='claimed' AND claim_token=?")
        .run(at, id, claimToken);
    return Boolean(updated.changes);
  }

  recordForemanRuntimeBlock(id: string, reason: string, executionMode: NonNullable<HarnessProfile["executionMode"]>): Event | undefined {
    // Serialize the state transition with the event so a concurrent claimant or retry cannot duplicate it.
    return this.db.transaction(() => {
      const current = this.getForemanMessage(id);
      if (current?.status !== "queued") return;
      const prior = current.runtimeBlock;
      const lastAt = this.timestamp();
      const block = { executionMode, count: (prior?.count ?? 0) + 1, firstAt: prior?.firstAt ?? lastAt, lastAt };
      if (current.businessStatus === "blocked_environment" && current.businessReason === reason && prior?.executionMode === executionMode) {
        this.db.query("UPDATE foreman_outbox SET runtime_block=? WHERE id=? AND status='queued'").run(json(block), id);
        return;
      }
      const changed = this.db.query("UPDATE foreman_outbox SET business_status='blocked_environment',business_reason=?,runtime_block=? WHERE id=? AND status='queued'")
        .run(reason, json(block), id);
      if (changed.changes) return this.stageDelivery(this.appendEvent("foreman.runtime.blocked", { inboxId: id, reason, executionMode }));
    }).immediate();
  }

  isPreviousForemanSession(inboxId: string): boolean {
    return Boolean(this.db.query(`SELECT 1 FROM foreman_outbox t JOIN business_sequences b
      ON b.name='foreman_session_reset' AND t.queue_seq<=b.value WHERE t.id=? AND t.conversation_id IS NULL`).get(inboxId));
  }

  previousInboxReplies(inboxId: string) {
    // The outbox already carries the original input and all appended messages.
    return this.db.query<{ body: string }>(`SELECT body FROM business_talk_messages
      WHERE role='foreman' AND ${inboxExpression(this.db.dialect)}=? ORDER BY created_at DESC,id DESC LIMIT 4`)
      .all(inboxId).reverse().map(({ body }) => ({ user: "", foreman: body.slice(0, 1000) }));
  }

  foremanSession(profileId: string, sourceInboxId?: string): string | undefined {
    const saved = this.db.query<{ session_id: string; source_inbox_id: string | null }>(
      "SELECT session_id,source_inbox_id FROM business_foreman_sessions WHERE profile_id=?").get(profileId);
    return sourceInboxId && saved?.source_inbox_id !== sourceInboxId ? undefined : saved?.session_id;
  }

  saveForemanSession(profileId: string, sessionId: string, sourceInboxId?: string): void {
    if (sourceInboxId && this.isPreviousForemanSession(sourceInboxId)) return;
    const updated = this.db.query("UPDATE business_foreman_sessions SET session_id=?,source_inbox_id=? WHERE profile_id=?")
      .run(sessionId, sourceInboxId ?? null, profileId);
    if (!updated.changes) this.db.query("INSERT INTO business_foreman_sessions (profile_id,session_id,source_inbox_id) VALUES (?,?,?)")
      .run(profileId, sessionId, sourceInboxId ?? null);
  }

  clearForemanSession(profileId: string, sessionId?: string): void {
    if (sessionId === undefined) this.db.query("DELETE FROM business_foreman_sessions WHERE profile_id=?").run(profileId);
    else this.db.query("DELETE FROM business_foreman_sessions WHERE profile_id=? AND session_id=?").run(profileId, sessionId);
  }

  private settleResourceTurn(id: string, linked: PermissionSignalRow[], appended: boolean, at: string) {
    const rebuilt = this.db.query<RebuiltTurn>(rebuiltTurn).get(id);
    if (rebuilt) return rebuiltResourceOutcome(rebuilt);
    const signal = linked.find(operatorResourceRequest);
    if (!signal) return;
    const resumed = resumedBrowserOutcome(signal);
    if (resumed) return resumed;
    if (appended) return { businessStatus: "not_started" as const, reason: "appended", reply: { status: "appended" } as const };
    const wait = this.db.query<ResourceWait>(operatorResourceWait + " AND signal.id=?").get(id, signal.id);
    if (!wait) return resourceTurnOutcome(null);
    return this.applyOrdinaryWait(id, wait, at, false);
  }

  private applyOrdinaryWait(id: string, wait: ResourceWait, at: string, browserCallback: boolean) {
    const ticket = this.db.query<BrowserTicketForWait>(browserTicketForWait)
      .get("browser-auth:" + wait.id, wait.business_system_id, wait.project_id, wait.id);
    const proof = this.db.query<ResourceProof>(operatorResourceProof)
      .get(wait.unit_id, wait.id, wait.required_resource, wait.required_resource);
    const primaryId = frozenProduction(wait)?.primaryMachineId;
    const primary = primaryId ? this.getBusinessUnit(primaryId) : undefined;
    const granted = proof?.kind === "machine" ? this.getBusinessUnit(proof.resourceId) : undefined;
    const login = ordinaryLoginState(wait, ticket, proof);
    if (browserCallback && login !== "verified") return resourceTurnOutcome(null);
    const result = resourceTurnOutcome(wait, proof, primary, granted, login, browserCallback);
    const actionId = `action:${wait.id}`;
    if (!result.binding) {
      if (result.reason === "browser-authorization") {
        this.db.query(waitingForBrowser).run(at, actionId);
      } else if (!browserCallback) {
        this.recordActionReceiptInTransaction(actionId, "no_change", {}, result.reason, at);
      }
      return result;
    }
    const changed = this.db.query(resumeResourceWait)
      .run(readyAfterWait({ status: wait.run_status }), at, wait.unit_run_id, wait.run_id, wait.attempt, id);
    if (!changed.changes) return resourceTurnOutcome(null);
    this.db.query("UPDATE operator_foreman_signals SET status='resolved',updated_at=? WHERE id=?").run(at, wait.id);
    this.recordActionReceiptInTransaction(actionId, "applied", { bindings: [result.binding], attempt: wait.attempt }, result.reason, at);
    if (wait.run_status !== "paused") {
      this.db.query("UPDATE business_runs SET status='queued',updated_at=? WHERE id=?").run(at, wait.run_id);
      this.authorizeBusinessRunDispatch(wait.run_id);
      this.appendEvent("run.unit.resumed", { runId: wait.run_id, unitRunId: wait.unit_run_id, businessSystemId: wait.business_system_id, reason: "resource-granted" });
    }
    return result;
  }

  finishForemanTurn(id: string, result: {
    promptLocale?: PlatformLocale;
    reply?: Pick<TalkMessage, "body" | "metadata">;
    session?: { profileId: string; sessionId: string };
    businessStatus?: ForemanEnvelope["businessStatus"];
    businessReason?: string;
    projectSourceReady?: boolean;
    claimToken?: string;
  }): Event[] {
    return this.db.transaction(() => {
      const completedAt = this.timestamp();
      const current = this.db.query<{ message_id: string; started_at: string | null; queued_at: string | null; created_at: string }>("SELECT message_id,started_at,queued_at,created_at FROM foreman_outbox WHERE id=? AND status='claimed' AND (? IS NULL OR claim_token=?)").get(id, result.claimToken ?? null, result.claimToken ?? null);
      if (!current) return [];
      const sourceMetadata = this.talkMessageMetadata(current.message_id);
      const appended = sourceMetadata.append_pending === true;
      const linkedSignals = this.db.query<PermissionSignalRow>(permissionTurnSignals).all(id);
      const { pending, reason } = permissionTurnDisposition(linkedSignals, result.businessStatus);
      const settlement = result.businessStatus !== "failed"
        ? this.settleResourceTurn(id, linkedSignals, appended, completedAt) : undefined;
      const businessStatus = settlement?.businessStatus ?? (reason ? "no_change" : result.businessStatus);
      const fault = linkedSignals.find(signal => signal.fault_status);
      const verifying = Boolean(fault && this.db.query(faultVerificationStarted).get(fault.id));
      const faultOutcome = settlement ? undefined : faultTurnOutcome(fault?.fault_status, verifying);
      const businessReason = settlement?.reason ?? reason ?? result.businessReason;
      if (fault && !appended && !verifying && businessReason?.startsWith("RUN_REBUILD_")) {
        const unit = this.getUnitRun(fault.run_id, fault.unit_run_id);
        const definition = unit && this.getBusinessUnit(unit.unitId);
        const action = this.db.query<FaultExternalAction>(faultExternalAction).get(fault.id);
        if (definition && action) this.db.query("INSERT OR IGNORE INTO operator_fault_followups(signal_id,evidence_digest,created_at) VALUES (?,?,?)")
          .run(fault.id, this.faultEvidence(definition, action.last_card_change), completedAt);
      }
      const elapsedMs = elapsedMilliseconds(current.started_at ?? current.queued_at ?? current.created_at, completedAt);
      const completed = this.db.query(`UPDATE foreman_outbox SET status=?,completed_at=?,claim_token=NULL,claimed_at=NULL,last_event_at=?,elapsed_ms=?,business_status=?,business_reason=? WHERE id=? AND status='claimed' AND (? IS NULL OR claim_token=?)`)
        .run(appended ? "queued" : "done", appended ? null : completedAt, completedAt, elapsedMs,
          appended ? "not_started" : faultOutcome ?? businessStatus ?? "no_change", appended ? "appended" : businessReason ?? null,
          id, result.claimToken ?? null, result.claimToken ?? null);
      if (!completed.changes) return [];
      if (!appended && sourceMetadata.source === "production-stage-review") this.returnSetupReview(id, businessStatus ?? "no_change");
      if (appended) this.db.query("UPDATE business_talk_messages SET metadata=? WHERE id=?").run(json({ ...sourceMetadata, append_pending: false }), current.message_id);
      const events: Event[] = [];
      if (settlement || pending.length || linkedSignals.some(signal => operatorResourceRequest(signal) || signal.source === operatorFaultSource || signal.kind === "question" && parseJson(signal.action_payload).question) || Object.hasOwn(result, "businessStatus")) {
        const outcome: ActionReceiptOutcome = businessStatus === "applied" ? "applied" : businessStatus === "failed" ? "failed" : "no_change";
        for (const signal of linkedSignals) {
          if (!signal.requires_action || signal.source === businessResourceSource || settlement) continue;
          if (signal.receipt_reason === "operator-resource-rebuilt") continue;
          if (signal.kind === "question" && parseJson(signal.action_payload).question) {
            if (signal.receipt_outcome !== "returned") this.recordActionReceiptInTransaction(`action:${signal.id}`, "no_change", {},
              "operator-question-answer-required", completedAt);
            continue;
          }
          if (signal.kind === "permission_request" && (signal.receipt_outcome === "returned" || signal.receipt_outcome === "applied"
            || signal.receipt_reason === "capability-resolution-required")) continue;
          if (pending.includes(signal)) {
            if (parseJson(signal.receipt_result).decision === "platform") continue;
            const feedback = this.recordPermissionFeedback(signal, "revise", result.reply?.body, undefined, completedAt);
            events.push(this.appendEvent("operator.permission.responded", {
              ...feedback, runId: signal.run_id, unitRunId: signal.unit_run_id, businessSystemId: signal.business_system_id, projectId: signal.project_id ?? undefined,
            }));
            continue;
          }
          this.recordActionReceiptInTransaction(`action:${signal.id}`, outcome, result.projectSourceReady ? { projectSourceReady: true } : {}, businessReason, completedAt);
        }
        if (outcome === "failed") {
          this.db.query("UPDATE operator_foreman_signals SET status='acknowledged',updated_at=? WHERE foreman_inbox_id=? AND status='queued'").run(completedAt, id);
        }
      } else {
        this.db.query("UPDATE operator_foreman_signals SET status='resolved',updated_at=? WHERE foreman_inbox_id=? AND source<>? AND status IN ('queued','acknowledged')").run(completedAt, id, businessResourceSource);
      }
      if (result.session) this.saveForemanSession(result.session.profileId, result.session.sessionId, id);
      if (result.reply || settlement) {
        const { business_system_id, project_id } = this.talkMessageMetadata(current.message_id);
        const message = this.addTalkMessage({ role: "foreman", body: settlement ? resourceTurnReply(settlement.reply, result.promptLocale) : result.reply!.body, metadata: {
          ...result.reply?.metadata, business_system_id, project_id, inbox_id: id, foreman_session_id: sourceMetadata.foreman_session_id,
        } });
        if (settlement) events.push(this.appendEvent("foreman.reply.delta", {
          inboxId: id, text: message.body, businessSystemId: business_system_id, projectId: project_id,
        }));
        events.push(this.appendEvent("talk.foreman.replied", { ...message, inboxId: id }));
      }
      const updated = this.getForemanMessage(id)!;
      events.push(this.appendEvent(appended ? "foreman.message.requeued" : "foreman.message.done", {
        ...updated, inboxId: id, ...(appended ? { reason: "appended" } : {}),
      }));
      return events;
    }).immediate();
  }

  cancelForemanTurn(id: string, expected: "queued" | "claimed" | "paused", claimToken?: string, resume?: { profileId: string; sessionId: string }) {
    return this.db.transaction(() => {
      const completedAt = this.timestamp();
      const current = this.db.query<{ started_at: string | null; queued_at: string | null; created_at: string; status: string }>(
        "SELECT started_at,queued_at,created_at,status FROM foreman_outbox WHERE id=?",
      ).get(id);
      if (!current || current.status !== expected || (expected === "claimed" && (!claimToken || !this.ownsForemanClaim(id, claimToken)))) return undefined;
      const elapsedMs = elapsedMilliseconds(current.started_at ?? current.queued_at ?? current.created_at, completedAt);
      this.db.query("UPDATE foreman_outbox SET status='cancelled', claim_token=NULL, claimed_at=NULL, completed_at=?, last_event_at=?, business_status='failed', business_reason='cancelled', elapsed_ms=? WHERE id=? AND status=?")
        .run(completedAt, completedAt, elapsedMs, id, expected);
      this.db.query(cancelInboxCards).run(completedAt, id, id);
      this.db.query(cancelForemanFaults).run(completedAt, id);
      this.db.query(cancelForemanActions).run(completedAt, id);
      this.db.query(cancelForemanSignals).run(completedAt, id);
      this.db.query("DELETE FROM business_foreman_sessions WHERE source_inbox_id=?").run(id);
      if (resume) this.db.query("DELETE FROM business_foreman_sessions WHERE profile_id=? AND session_id=?").run(resume.profileId, resume.sessionId);
      const envelope = this.foremanEnvelopeFromRow(this.db.query("SELECT * FROM foreman_outbox WHERE id=?").get(id));
      const { text: _text, ...state } = envelope;
      const foremanTurn = { ...state, cancellable: false };
      const event = this.appendEvent("foreman.message.cancelled", foremanTurn);
      return { foremanTurn, event };
    }).immediate();
  }

  pauseForemanTurn(id: string, expected: "queued" | "claimed" | "processing", claimToken?: string, resume?: { profileId: string; sessionId: string }, reason = "paused") {
    return this.db.transaction(() => {
      const at = this.timestamp();
      const current = this.db.query<{ started_at: string | null; queued_at: string | null; created_at: string; status: string; claim_token: string | null }>(
        "SELECT started_at,queued_at,created_at,status,claim_token FROM foreman_outbox WHERE id=?",
      ).get(id);
      if (!current || current.status !== expected || (expected === "claimed" && (!claimToken || current.claim_token !== claimToken))) return undefined;
      const elapsedMs = elapsedMilliseconds(current.started_at ?? current.queued_at ?? current.created_at, at);
      const changed = this.db.query("UPDATE foreman_outbox SET status='paused',claim_token=NULL,claimed_at=NULL,last_event_at=?,business_status=?,business_reason=?,elapsed_ms=? WHERE id=? AND status=?").run(at, expected === "queued" ? "not_started" : "in_progress", reason, elapsedMs, id, expected);
      if (!changed.changes) return undefined;
      this.db.query(clearNativeReview).run(id, id);
      if (resume) this.saveForemanSession(resume.profileId, resume.sessionId, id);
      const envelope = this.foremanEnvelopeFromRow(this.db.query("SELECT * FROM foreman_outbox WHERE id=?").get(id));
      const { text: _text, ...state } = envelope;
      const event = this.appendEvent("foreman.message.paused", { ...state, inboxId: id, cancellable: false });
      return { foremanTurn: { ...state, cancellable: false }, event };
    }).immediate();
  }

  resumeForemanTurn(id: string) {
    return this.db.transaction(() => {
      const at = this.timestamp();
      const changed = this.db.query("UPDATE foreman_outbox SET status='queued',claim_token=NULL,claimed_at=NULL,last_event_at=?,business_status='not_started',business_reason='resumed' WHERE id=? AND status='paused' AND COALESCE(business_reason,'')<>'restore-review' AND NOT EXISTS (SELECT 1 FROM foreman_plans WHERE id=? AND status='executing' AND execution_id<>?)").run(at, id, id, id);
      if (changed.changes) this.db.query(clearNativeReview).run(id, id);
      const row = this.db.query("SELECT * FROM foreman_outbox WHERE id=?").get(id) as any;
      if (!row) return undefined;
      const envelope = this.foremanEnvelopeFromRow(row);
      if (!changed.changes) return { foremanTurn: envelope };
      const { text: _text, ...state } = envelope;
      const event = this.appendEvent("foreman.message.resumed", { ...state, inboxId: id, cancellable: true });
      return { foremanTurn: envelope, event };
    }).immediate();
  }

  completeForemanMessage(id: string, claimToken?: string): ForemanEnvelope | undefined {
    const completedAt = this.timestamp();
    const current = this.db.query<{ started_at: string | null; queued_at: string | null; created_at: string }>(
      claimToken ? "SELECT started_at,queued_at,created_at FROM foreman_outbox WHERE id=? AND status='claimed' AND claim_token=?" : "SELECT started_at,queued_at,created_at FROM foreman_outbox WHERE id=? AND status IN ('queued','claimed')",
    ).get(...(claimToken ? [id, claimToken] : [id]));
    if (!current) return undefined;
    const elapsedMs = elapsedMilliseconds(current.started_at ?? current.queued_at ?? current.created_at, completedAt);
    const update = claimToken
      ? this.db.query("UPDATE foreman_outbox SET status='done', completed_at=?, last_event_at=?, elapsed_ms=?, business_status='no_change' WHERE id=? AND status='claimed' AND claim_token=?")
      : this.db.query("UPDATE foreman_outbox SET status='done', completed_at=?, last_event_at=?, elapsed_ms=?, business_status='no_change' WHERE id=? AND status IN ('queued','claimed')");
    update.run(...(claimToken ? [completedAt, completedAt, elapsedMs, id, claimToken] : [completedAt, completedAt, elapsedMs, id]));
    this.db.query(finishNonResourceSignals).run(completedAt, id);
    const row = this.db.query("SELECT * FROM foreman_outbox WHERE id=?").get(id) as any;
    return row ? this.foremanEnvelopeFromRow(row) : undefined;
  }

  retryWaitingForemanAction(runId: string, unitRunId: string, actionId: string): ForemanEnvelope | undefined {
    return this.db.transaction(() => {
      const db = this.db;
      const target = db.query<WaitingActionInbox>(waitingActionInbox).get(actionId, runId, unitRunId);
      if (!target) return undefined;
      if (target.action_status !== "open") {
        const at = this.timestamp();
        const changed = db.query(requeueForemanSql).run(at, at, "retry requested by foreman", target.id, target.status);
        if (!changed.changes) return undefined;
        db.query("UPDATE unit_runs SET waiting_foreman_id=? WHERE id=? AND run_id=?").run(target.id, unitRunId, runId);
        db.query("UPDATE action_requests SET status='open',updated_at=? WHERE id=?").run(at, actionId);
        this.appendEvent("foreman.message.requeued", {
          inboxId: target.id, runId, unitRunId, actionId, reason: "FOREMAN_ACTION_RETRY", previousReason: target.business_reason,
        });
      }
      return this.getForemanMessage(target.id);
    }).immediate();
  }

  retryForemanMessage(id: string, by = "human", prompt?: string): ForemanEnvelope | undefined {
    return this.db.transaction(() => {
      const at = this.timestamp();
      const changed = this.db.query(requeueForemanSql)
        .run(at, at, `retry requested by ${by}`, id, "failed");
      if (!changed.changes) return undefined;
      if (prompt !== undefined) this.db.query("UPDATE foreman_outbox SET text=? WHERE id=?").run(prompt, id);
      const envelope = this.foremanEnvelopeFromRow(this.db.query("SELECT * FROM foreman_outbox WHERE id=?").get(id));
      this.appendEvent("foreman.message.requeued", { ...envelope, inboxId: id, reason: "HUMAN_RETRY", by });
      return envelope;
    }).immediate();
  }

  createHumanActionCard(input: {
    kind: HumanActionCardKind; title: string; summary: string; detail?: string;
    businessSystemId?: string; projectId?: string; sourceRef?: string;
    payload?: Record<string, unknown>; answerSchema?: Record<string, unknown>; idempotencyKey: string; expiresAt?: string | null;
  }): HumanActionCard {
    return this.db.transaction(() => {
      const existing = this.db.query("SELECT * FROM human_action_cards WHERE idempotency_key=?").get(input.idempotencyKey) as any;
      if (existing) return this.humanActionCardFromRow(existing);
      const at = this.timestamp();
      const ttl = humanActionCardTtlSeconds();
      const expiresAt = input.expiresAt === null ? undefined : input.expiresAt ?? (ttl > 0 ? new Date(Date.parse(at) + ttl * 1_000).toISOString() : undefined);
      const value = { id: this.uuid(), kind: input.kind, status: "open" as const, businessSystemId: input.businessSystemId,
        correlationId: input.sourceRef ? `corr:${input.sourceRef}` : `corr:${input.idempotencyKey}`,
        projectId: input.projectId, sourceRef: input.sourceRef, title: input.title, summary: input.summary,
        detail: input.detail, payload: input.payload ?? {}, answerSchema: input.answerSchema ?? {}, idempotencyKey: input.idempotencyKey, expiresAt,
        createdAt: at, updatedAt: at } satisfies HumanActionCard;
      this.db.query("INSERT INTO human_action_cards(id,correlation_id,kind,status,business_system_id,project_id,source_ref,title,summary,detail,payload,answer_schema,idempotency_key,expires_at,claim_expires_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
        .run(value.id, value.correlationId, value.kind, value.status, value.businessSystemId ?? null, value.projectId ?? null, value.sourceRef ?? null, value.title, value.summary, value.detail ?? null, json(value.payload), json(value.answerSchema), value.idempotencyKey, value.expiresAt ?? null, null, at, at);
      if (value.kind === "foreman_question" && typeof value.payload.decisionKey === "string") {
        const owningSession = value.sourceRef ? this.db.query<{ scope_key: string }>(pendingConversationScope).get(value.sourceRef) : null;
        this.saveForemanDecision(owningSession?.scope_key ?? foremanQuestionScope(value), value.payload.decisionKey, undefined, value.sourceRef, "pending");
      }
      return value;
    }).immediate();
  }

  /**
   * Pause a run before a sandbox grant is activated and create the one
   * deterministic capability card that can resume it. The card is written
   * after the pause transaction so a process crash leaves a recoverable
   * SANDBOX_GRANT_UNSUPPORTED wait for startup reconciliation.
   */
  prepareCapabilityResolution(input: {
    businessSystemId: string; targetId: string; unitRunId: string; grant: unknown; sessionId?: string; signalId?: string; profileId?: string; projectId?: string;
  }): HumanActionCard | undefined {
    const validated = validateOperatorSandboxGrant(input.grant);
    return this.db.transaction(() => {
      const signalId = input.signalId;
      const signal = signalId && this.db.query<any>(currentPermissionWait).get(input.businessSystemId, input.targetId, signalId, input.unitRunId);
      if (signalId && !signal) throw new Error("PERMISSION_GRANT_SIGNAL_INVALID");
      const row = this.db.query<any>(`SELECT u.*,b.project_id FROM unit_runs u JOIN business_runs r ON r.id=u.run_id
        JOIN business_units b ON b.id=u.unit_id AND b.business_system_id=r.business_system_id
        WHERE u.id=? AND u.unit_id=? AND r.business_system_id=? AND (r.status IN ('running','queued','failed') OR (r.status='paused' AND u.status='waiting_resources'))`).get(input.unitRunId, input.targetId, input.businessSystemId);
      if (!row || (!signal && !(row.status === "running" && input.sessionId && input.sessionId === row.session_id)
        && !(row.status === "waiting_resources" && row.error === "SANDBOX_GRANT_UNSUPPORTED" && !row.waiting_foreman_id))) return;
      const actionId = signalId ? `action:${signalId}` : undefined;
      if (row.error !== "SANDBOX_GRANT_UNSUPPORTED") {
        const at = this.timestamp();
        const changed = this.db.query("UPDATE unit_runs SET status='waiting_resources',error='SANDBOX_GRANT_UNSUPPORTED',updated_at=? WHERE id=? AND attempt=? AND status=?")
          .run(at, input.unitRunId, row.attempt, row.status);
        if (!changed.changes) throw new Error("PERMISSION_GRANT_SIGNAL_INVALID");
        if (row.status === "running") this.appendUnitActivityChanged(input.businessSystemId, row.project_id);
        if (actionId) this.recordActionReceiptInTransaction(actionId, "no_change", { reason: "SANDBOX_GRANT_UNSUPPORTED" }, "capability-resolution-required", at);
        this.appendEvent("capability.resolution.requested", { businessSystemId: input.businessSystemId, targetId: input.targetId, unitRunId: input.unitRunId, signalId, reason: "SANDBOX_GRANT_UNSUPPORTED" });
      }
      const legacyKey = `capability-resolution:${input.unitRunId}:sandbox-grant:${row.attempt}:${signalId ?? "runtime"}`;
      if (signal?.foreman_inbox_id) {
        const legacy = this.db.query("SELECT * FROM human_action_cards WHERE idempotency_key=? AND status IN ('open','claimed')").get(legacyKey);
        if (legacy) return this.humanActionCardFromRow(legacy);
      }
      return this.createHumanActionCard({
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
    }).immediate();
  }

  reconcileCapabilityResolutionCards(): void {
    let rows: Array<{ business_system_id: string; unit_id: string; unit_run_id: string; project_id: string | null; grant: string; signal_id: string | null }> = [];
    try {
      rows = this.db.query<{ business_system_id: string; unit_id: string; unit_run_id: string; project_id: string | null; grant: string; signal_id: string | null }>(`
        SELECT run.business_system_id,unit.unit_id,unit.id AS unit_run_id,binding.project_id,COALESCE(signal.permission_request,revision.configuration) AS grant,signal.id AS signal_id
        FROM unit_runs unit JOIN business_runs run ON run.id=unit.run_id JOIN business_units binding ON binding.id=unit.unit_id
        LEFT JOIN operator_foreman_signals signal ON signal.unit_run_id=unit.id AND signal.kind='permission_request' AND signal.requires_action=1
          AND signal.status IN ('queued','acknowledged') AND (signal.attempt=unit.attempt OR signal.foreman_inbox_id=unit.waiting_foreman_id)
          AND (unit.waiting_foreman_id IS NULL OR signal.foreman_inbox_id=unit.waiting_foreman_id)
        LEFT JOIN runtime_revisions revision ON revision.business_system_id=run.business_system_id AND revision.target_kind='operator' AND revision.target_id=unit.unit_id AND revision.status='active'
        WHERE unit.status='waiting_resources' AND unit.error='SANDBOX_GRANT_UNSUPPORTED'
        ORDER BY unit.id`).all() as any;
    } catch { return; }
    for (const row of rows) {
      const parsed = parseJson(row.grant);
      const grant = parsed.sandboxGrant ?? parsed.sandbox_grant ?? parsed;
      try { this.prepareCapabilityResolution({ businessSystemId: row.business_system_id, targetId: row.unit_id, unitRunId: row.unit_run_id, projectId: row.project_id ?? undefined, grant, signalId: row.signal_id ?? undefined }); } catch { /* retain the durable wait for a later diagnostic */ }
    }
  }

  listWorkbenchCards(excludeSessions = false) {
    const visible = visibleActionCard + (excludeSessions ? excludeConversationCards : "");
    const rows = this.db.query(`SELECT * FROM human_action_cards
      WHERE ${visible} AND (${activeActionSql} OR id IN (SELECT id FROM
        (SELECT id FROM human_action_cards WHERE ${visible} ORDER BY created_at DESC,id DESC LIMIT 100) AS recent))
      ORDER BY created_at DESC,id DESC`).all();
    return rows.map((row: any) => this.humanActionCardFromRow(row));
  }

  listHumanActionCards(limit = 100, businessSystemId?: string, projectId?: string, excludeSessions = false): HumanActionCard[] {
    const bounded = Math.max(1, Math.min(500, Math.trunc(limit)));
    const bySystem = businessSystemId === undefined ? "" : " AND business_system_id=?";
    const byProject = projectId === undefined ? "" : " AND project_id=?";
    const rows = this.db.query(`SELECT * FROM human_action_cards WHERE ${visibleActionCard}${bySystem}${byProject}${excludeSessions ? excludeConversationCards : ""}
      ORDER BY created_at DESC,id DESC LIMIT ?`).all(...(businessSystemId === undefined ? [] : [businessSystemId]),
        ...(projectId === undefined ? [] : [projectId]), bounded);
    return rows.map((row: any) => this.humanActionCardFromRow(row));
  }

  ensureForemanUnavailableCard(inboxId: string, graceSeconds: number): HumanActionCard | undefined {
    const envelope = this.getForemanMessage(inboxId);
    if (!envelope || envelope.status !== "queued") return undefined;
    const queuedAt = envelope.queuedAt ?? envelope.createdAt;
    if (graceSeconds > 0 && Date.parse(this.timestamp()) < Date.parse(queuedAt) + graceSeconds * 1_000) return undefined;
    const metadata = this.talkMessageMetadata(envelope.messageId);
    if (metadata.execution_fault === true) return;
    return this.createHumanActionCard({ kind: "foreman_unavailable", title: "Foreman 运行环境待处理", summary: "尚未配置 Foreman Harness", detail: graceSeconds > 0 ? `Foreman 在 ${graceSeconds} 秒等待窗口后仍不可用。` : "配置官方 Harness 后可继续处理本轮。",
      businessSystemId: typeof metadata.business_system_id === "string" ? metadata.business_system_id : undefined,
      projectId: typeof metadata.project_id === "string" ? metadata.project_id : undefined, sourceRef: inboxId,
      payload: { state: "waiting_foreman", inbox_id: inboxId, grace_seconds: graceSeconds }, answerSchema: { type: "object", required: ["action"], properties: { action: { enum: ["configure", "acknowledge"] } } }, idempotencyKey: `foreman-unavailable:${inboxId}` });
  }

  reconcileForemanUnavailableCards(): number {
    const profile = this.listHarnessProfiles().find((item) => item.role === "foreman");
    if (!profile || profile.executionMode === "trusted_container" && !profile.image) return 0;
    const at = this.timestamp();
    return Number(this.db.query("UPDATE human_action_cards SET status='cancelled',answer=?,answered_by='platform',updated_at=? WHERE kind IN ('foreman_unavailable','foreman_failed') AND status IN ('open','claimed') AND created_at<?")
      .run(json({ action: "auto_resolved", reason: "Foreman 已自动选择可用运行环境" }), at, profile.updatedAt).changes ?? 0);
  }

  claimHumanActionCard(id: string, by: string): HumanActionCard | undefined {
    const token = this.uuid();
    const at = this.timestamp();
    this.expireHumanActionCards(at);
    const lease = humanActionClaimTimeoutSeconds();
    const claimExpiresAt = lease > 0 ? new Date(Date.parse(at) + lease * 1_000).toISOString() : null;
    const changed = this.db.query(`UPDATE human_action_cards SET status='claimed',claim_token=?,claimed_by=?,claim_expires_at=?,updated_at=? WHERE id=? AND status='open' AND ${visibleActionCard}`).run(token, by, claimExpiresAt, at, id);
    if (!changed.changes) return undefined;
    const row = this.db.query("SELECT * FROM human_action_cards WHERE id=?").get(id) as any;
    return row ? this.humanActionCardFromRow(row) : undefined;
  }

  getOperatorQuestionAnswers(unitRunId: string, attempt: number) {
    return answersForAttempt(this.db.query<{ result: string }>(returnedQuestions).all(unitRunId), attempt);
  }

  getPendingOperatorQuestion(inboxId: string, signalId: string) {
    return pendingQuestion(this.db.query<QuestionRow>(questionByInbox).get(inboxId, signalId));
  }

  private returnQuestionAnswer(inboxId: string, row: QuestionRow, value: string, source: "human" | "foreman") {
    const { answer, replay } = questionAnswer(row, value, source);
    const { run_id: runId, unit_run_id: unitRunId, business_system_id: businessSystemId } = row;
    if (replay) return { answer, runId, unitRunId, events: [] as Event[], resumed: false };
    const at = this.timestamp();
    const run = this.getBusinessRun(runId);
    if (!run) throw new Error("OPERATOR_QUESTION_STALE");
    const updated = this.db.query(resumeQuestion).run(readyAfterWait(run), at, unitRunId, runId, answer.attempt, inboxId);
    if (!updated.changes) throw new Error("OPERATOR_QUESTION_STALE");
    const settled = this.db.query("UPDATE operator_foreman_signals SET status='resolved',updated_at=? WHERE id=? AND foreman_inbox_id=? AND status IN ('queued','acknowledged')")
      .run(at, answer.signalId, inboxId);
    if (!settled.changes) throw new Error("OPERATOR_QUESTION_STALE");
    this.recordActionReceiptInTransaction(`action:${answer.signalId}`, "returned", answer, "operator-question-answered", at);
    if (run.status === "paused") return { answer, runId, unitRunId, events: [] as Event[], resumed: false };
    this.db.query("UPDATE business_runs SET status='queued',updated_at=? WHERE id=?").run(at, runId);
    this.authorizeBusinessRunDispatch(runId);
    const event = this.appendEvent("run.unit.resumed", { runId, unitRunId, businessSystemId, signalId: answer.signalId });
    return { answer, runId, unitRunId, events: [event], resumed: true };
  }

  answerOperatorQuestion(inboxId: string, claimToken: string, signalId: string, value: string) {
    return this.db.transaction(() => {
      const owned = this.db.query("SELECT id FROM foreman_outbox WHERE id=? AND status='claimed' AND claim_token=?").get(inboxId, claimToken);
      if (!owned) throw new Error("OPERATOR_QUESTION_STALE");
      const row = this.db.query<QuestionRow>(questionByInbox).get(inboxId, signalId);
      if (!row) throw new Error("OPERATOR_QUESTION_STALE");
      return this.returnQuestionAnswer(inboxId, row, value.trim(), "foreman");
    }).immediate();
  }

  pauseForForemanQuestion(inboxId: string, claimToken: string, question: ForemanQuestion,
    businessSystemId?: string, projectId?: string, resume?: { profileId: string; sessionId: string }) {
    return this.db.transaction(() => {
      const owned = this.db.query("SELECT id FROM foreman_outbox WHERE id=? AND status='claimed' AND claim_token=?").get(inboxId, claimToken);
      if (!owned) throw new Error("FOREMAN_QUESTION_CLAIM_LOST");
      if (this.db.query(executionFaultInbox).get(inboxId)) throw new Error("FOREMAN_QUESTION_EXECUTION_FAULT");
      const row = question.signalId ? this.db.query<QuestionRow>(questionByInbox).get(inboxId, question.signalId) : undefined;
      const history = (this.db.query(questionHistory).all(inboxId)).map(card => this.humanActionCardFromRow(card));
      const { previous, input } = questionCardInput(inboxId, question, history, this.timestamp(), businessSystemId, projectId, row);
      if (previous) return { paused: false, answer: previous.answer?.value, events: [] as Event[] };
      const card = this.createHumanActionCard(input);
      if (!["open", "claimed"].includes(card.status) || card.expiresAt && card.expiresAt <= this.timestamp()) throw new Error("FOREMAN_QUESTION_NOT_ACTIVE");
      const paused = this.pauseForemanTurn(inboxId, "claimed", claimToken, resume, "waiting-question");
      if (!paused) throw new Error("FOREMAN_QUESTION_CLAIM_LOST");
      const updated = this.appendEvent("human-action.updated", { id: card.id, kind: card.kind, status: card.status,
        businessSystemId: card.businessSystemId, projectId: card.projectId });
      return { paused: true, events: [paused.event, updated] };
    }).immediate();
  }

  answerForemanQuestion(id: string, token: string, answer: Record<string, unknown>, by: string) {
    return this.db.transaction(() => {
      const row = this.db.query(`SELECT * FROM human_action_cards WHERE id=? AND kind='foreman_question' AND claim_token=? AND ${visibleActionCard}`).get(id, token);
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
      const owner = this.db.query(planOwnerQuery).get(card.sourceRef);
      if (!owner || !["paused", "queued", "done", "failed"].includes(owner.status)
        || upload && (owner.status !== "paused" || owner.business_reason !== "waiting-question")) return undefined;
      const metadata = parseJson(owner.metadata);
      if (metadata.business_system_id == null && card.projectId) {
        const project = this.db.query<{ business_system_id: string | null }>("SELECT business_system_id FROM projects WHERE id=?").get(card.projectId);
        metadata.business_system_id = project?.business_system_id;
      }
      const scope = foremanPlanScope(metadata);
      const now = this.timestamp();
      if (scope !== foremanQuestionScope(card) || card.expiresAt && card.expiresAt <= now || card.claimExpiresAt && card.claimExpiresAt <= now) return undefined;

      const signalId = card.payload.operatorSignalId;
      const linked = typeof signalId === "string" ? this.db.query<QuestionRow>(questionByInbox).get(card.sourceRef, signalId) : undefined;
      if (signalId !== undefined && (!linked || owner.status !== "paused" || !Number(linked.waiting)
        || linked.business_system_id !== card.businessSystemId || (linked.project_id ?? undefined) !== card.projectId
        || Number(linked.attempt) !== card.payload.operatorAttempt || !pendingQuestion(linked))) return undefined;
      const answered = this.answerHumanActionCard(id, token, answer, by);
      if (!answered) return undefined;
      const resumed = linked ? this.returnQuestionAnswer(card.sourceRef, linked, answer.value.trim(), "human") : undefined;
      const appended = this.appendForemanConversation(card.sourceRef, answer.value, { foreman_question_id: id });
      if (!appended) throw new Error("FOREMAN_QUESTION_INBOX_CHANGED");
      if (typeof card.payload.decisionKey === "string") {
        const pendingScope = reviewScope(metadata, scope);
        if (pendingScope !== scope) this.db.query(retiredQuestion).run(pendingScope, card.payload.decisionKey, card.sourceRef);
        this.saveForemanDecision(scope, card.payload.decisionKey, answer.value, card.sourceRef);
      }
      const updated = this.appendEvent("human-action.updated", {
        id, kind: card.kind, status: answered.status, businessSystemId: card.businessSystemId, projectId: card.projectId,
      });
      return { card: answered, events: [...(resumed?.events ?? []), ...appended.events, updated], dispatchId: appended.envelope.id,
        operatorRunId: resumed?.resumed ? resumed.runId : undefined };
    }).immediate();
  }

  answerHumanActionCard(id: string, claimToken: string, answer: Record<string, unknown>, by: string, options?: { requireClaim: boolean }): HumanActionCard | undefined {
    const at = this.timestamp();
    const existing = this.db.query(`SELECT * FROM human_action_cards WHERE id=? AND ${visibleActionCard}`).get(id) as any;
    if (existing?.status === "answered" || existing?.status === "validated" || existing?.status === "applied") {
      return !options?.requireClaim && existing.claim_token === claimToken ? this.humanActionCardFromRow(existing) : undefined;
    }
    if (options?.requireClaim && ((existing?.expires_at && existing.expires_at <= at) || (existing?.claim_expires_at && existing.claim_expires_at <= at))) return;
    const changed = this.db.query(`UPDATE human_action_cards SET status='answered',answer=?,answered_by=?,updated_at=? WHERE id=? AND status='claimed' AND claim_token=? AND ${visibleActionCard}`)
      .run(json(answer), by, at, id, claimToken);
    if (!changed.changes) return undefined;
    this.db.query("INSERT OR IGNORE INTO human_action_answers(id,card_id,claim_token,answer,answered_by,created_at) VALUES (?,?,?,?,?,?)")
      .run(this.uuid(), id, claimToken, json(answer), by, at);
    if (existing.kind === "harness_credential" && existing.source_ref && answer.action === "set_credential") {
      for (const [sql, ...params] of wakeCredentialDiagnosis(existing.source_ref, at)) this.db.query(sql).run(...params);
    }
    const row = this.db.query("SELECT * FROM human_action_cards WHERE id=?").get(id) as any;
    return row ? this.humanActionCardFromRow(row) : undefined;
  }

  cancelHumanActionCard(id: string, by: string): HumanActionCard | undefined {
    const at = this.timestamp();
    const changed = this.db.query(`UPDATE human_action_cards SET status='cancelled',claim_token=NULL,claimed_by=NULL,claim_expires_at=NULL,answer=?,answered_by=?,updated_at=? WHERE id=? AND status IN ('open','claimed') AND ${visibleActionCard}`).run(json({ action: "cancel" }), by, at, id);
    if (!changed.changes) return undefined;
    const row = this.db.query("SELECT * FROM human_action_cards WHERE id=?").get(id) as any;
    return row ? this.humanActionCardFromRow(row) : undefined;
  }

  expireHumanActionCards(now = this.timestamp()): { expired: string[]; reclaimed: string[] } {
    const reclaimed = this.db.query<{ id: string }>("SELECT id FROM human_action_cards WHERE status='claimed' AND claim_expires_at IS NOT NULL AND claim_expires_at<=? AND (expires_at IS NULL OR expires_at>?)").all(now, now).map(({ id }) => id);
    if (reclaimed.length) this.db.query("UPDATE human_action_cards SET status='open',claim_token=NULL,claimed_by=NULL,claim_expires_at=NULL,updated_at=? WHERE status='claimed' AND claim_expires_at IS NOT NULL AND claim_expires_at<=? AND (expires_at IS NULL OR expires_at>?)").run(now, now, now);
    const expiredRows = this.db.query<any>("SELECT * FROM human_action_cards WHERE status IN ('open','claimed') AND expires_at IS NOT NULL AND expires_at<=?").all(now);
    const expired = expiredRows.map(({ id }) => id as string);
    if (expired.length) this.db.query("UPDATE human_action_cards SET status='expired',claim_token=NULL,claimed_by=NULL,claim_expires_at=NULL,answer=coalesce(answer,?),answered_by=coalesce(answered_by,'platform'),updated_at=? WHERE status IN ('open','claimed') AND expires_at IS NOT NULL AND expires_at<=?").run(json({ action: "expired" }), now, now);
    const ttl = humanActionCardTtlSeconds();
    if (ttl > 0) for (const row of expiredRows) {
      const reissueKey = `${row.idempotency_key}:expiry:${row.id}`;
      const expiresAt = new Date(Date.parse(now) + ttl * 1_000).toISOString();
      this.db.query("INSERT OR IGNORE INTO human_action_cards(id,correlation_id,kind,status,business_system_id,project_id,source_ref,title,summary,detail,payload,answer_schema,idempotency_key,expires_at,claim_expires_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
        .run(this.uuid(), row.correlation_id, row.kind, "open", row.business_system_id, row.project_id, row.source_ref, row.title, row.summary, row.detail,
          row.payload, row.answer_schema, reissueKey, expiresAt, null, now, now);
    }
    return { expired, reclaimed };
  }

  deferHumanActionCard(id: string, claimToken: string, by: string): HumanActionCard | undefined {
    const at = this.timestamp();
    const changed = this.db.query(`UPDATE human_action_cards SET status='open',claim_token=NULL,claimed_by=NULL,claim_expires_at=NULL,answer=?,answered_by=?,updated_at=? WHERE id=? AND status='claimed' AND claim_token=? AND ${visibleActionCard}`)
      .run(json({ action: "defer" }), by, at, id, claimToken);
    if (!changed.changes) return undefined;
    const row = this.db.query("SELECT * FROM human_action_cards WHERE id=?").get(id) as any;
    return row ? this.humanActionCardFromRow(row) : undefined;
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

  failForemanMessage(id: string, failure?: { sessionId: string; harness: string; reason: string; recoverable?: boolean }, claimToken?: string): Event | undefined {
    return this.db.transaction(() => {
      const completedAt = this.timestamp();
      const current = this.db.query<{ started_at: string | null; queued_at: string | null; created_at: string; message_id: string; status: string }>(
        claimToken ? "SELECT started_at,queued_at,created_at,message_id,status FROM foreman_outbox WHERE id=? AND claim_token=?" : "SELECT started_at,queued_at,created_at,message_id,status FROM foreman_outbox WHERE id=?",
      ).get(...(claimToken ? [id, claimToken] : [id]));
      if (!current || current.status !== "claimed") return undefined;
      const elapsedMs = elapsedMilliseconds(current.started_at ?? current.queued_at ?? current.created_at, completedAt);
      const safeReason = redactHumanActionText(failure?.reason ?? "official-harness-failed") ?? "official-harness-failed";
      const update = claimToken
        ? this.db.query("UPDATE foreman_outbox SET status='failed', completed_at=?, last_event_at=?, elapsed_ms=?, business_status='failed', business_reason=? WHERE id=? AND status='claimed' AND claim_token=?")
        : this.db.query("UPDATE foreman_outbox SET status='failed', completed_at=?, last_event_at=?, elapsed_ms=?, business_status='failed', business_reason=? WHERE id=? AND status='claimed'");
      update.run(...(claimToken ? [completedAt, completedAt, elapsedMs, safeReason, id, claimToken] : [completedAt, completedAt, elapsedMs, safeReason, id]));
      if (this.talkMessageMetadata(current.message_id).source === "production-stage-review") this.returnSetupReview(id, "failed");
      const row = { message_id: current.message_id };
      const safeFailure = {
        sessionId: failure?.sessionId ?? `${id}:unknown`,
        harness: failure?.harness ?? "unknown",
        reason: safeReason,
        recoverable: failure?.recoverable === true,
      };
      const metadata = this.talkMessageMetadata(current.message_id);
      const directContinue = metadata.execution_fault === true || safeFailure.recoverable || /stream disconnected|servers are currently overloaded/i.test(safeFailure.reason);
      if (!directContinue) this.db.query("INSERT OR IGNORE INTO human_action_cards(id,kind,status,business_system_id,project_id,source_ref,title,summary,detail,payload,answer_schema,idempotency_key,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
        .run(this.uuid(), "foreman_failed", "open", typeof metadata.business_system_id === "string" ? metadata.business_system_id : null,
          typeof metadata.project_id === "string" ? metadata.project_id : null, id, "Foreman 本轮处理失败", "Foreman 未能完成本轮处理", safeFailure.reason,
          json({ inbox_id: id, reason: safeFailure.reason, session_id: safeFailure.sessionId, harness: safeFailure.harness, recoverable: safeFailure.recoverable }),
          json({ type: "object", required: ["action"], properties: { action: { enum: safeFailure.recoverable ? ["recover_session", "retry", "acknowledge"] : ["retry", "acknowledge"] } } }),
          `foreman-failed:${id}:${claimToken ?? this.uuid()}`, completedAt, completedAt);
      const linkedSignals = this.db.query<{ id: string }>("SELECT id FROM operator_foreman_signals WHERE foreman_inbox_id=? AND requires_action=1 AND status IN ('queued','acknowledged')").all(id);
      for (const signal of linkedSignals) this.recordActionReceiptInTransaction(`action:${signal.id}`, "failed", {}, safeFailure.reason, completedAt);
      this.db.query("UPDATE operator_foreman_signals SET status='acknowledged',updated_at=? WHERE foreman_inbox_id=? AND status='queued'").run(completedAt, id);
      const envelope = this.foremanEnvelopeFromRow(this.db.query("SELECT * FROM foreman_outbox WHERE id=?").get(id));
      return this.appendEvent("foreman.session.failed", {
        ...safeFailure, ...envelope, inboxId: id, id, messageId: row.message_id, status: "failed", cancellable: false,
      });
    }).immediate();
  }

  listSecretRequests(): Array<SecretRequest & { projectName?: string }> {
    return this.db.query(`SELECT request.*, project.name AS project_name FROM secret_requests AS request
      LEFT JOIN projects AS project ON project.id=request.project_id
      WHERE NOT EXISTS (SELECT 1 FROM business_recycle_bin AS recycle WHERE recycle.business_system_id=project.business_system_id)
      ORDER BY request.created_at,request.id`).all().map((row: any) => ({
      id: row.id, projectId: row.project_id, name: row.name, vaultRef: row.vault_ref, status: row.status,
      projectName: row.project_name ?? undefined, metadata: redactStoredValue(parseJson(row.metadata)) as Record<string, unknown>, createdAt: row.created_at, updatedAt: row.updated_at,
    }));
  }

  getSecretRequest(id: string): SecretRequest | undefined {
    const row = this.db.query(`SELECT request.* FROM secret_requests AS request
      LEFT JOIN projects AS project ON project.id=request.project_id WHERE request.id=? AND NOT EXISTS (
        SELECT 1 FROM business_recycle_bin AS recycle WHERE recycle.business_system_id=project.business_system_id)`).get(id) as any;
    if (!row) return undefined;
    return {
      id: row.id,
      projectId: row.project_id,
      name: row.name,
      vaultRef: row.vault_ref,
      status: row.status,
      metadata: redactStoredValue(parseJson(row.metadata)) as Record<string, unknown>,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  markSecretAvailable(id: string): SecretRequest | undefined {
    const current = this.getSecretRequest(id);
    if (!current || current.status !== "requested") return undefined;
    const timestamp = this.timestamp();
    this.db.query("UPDATE secret_requests SET status = 'available', updated_at = ? WHERE id = ? AND status = 'requested'").run(timestamp, id);
    this.recordSecretAudit(id, "available", "user");
    return this.getSecretRequest(id);
  }

  replaceAvailableSecret(request: SecretRequest, stagedRef: string) {
    return this.db.transaction(() => {
      const now = this.timestamp();
      const updated = this.db.query("UPDATE secret_requests SET vault_ref=?,updated_at=? WHERE id=? AND status='available' AND vault_ref=?")
        .run(stagedRef, now, request.id, request.vaultRef);
      if (!updated.changes) return;
      const connector = projectSecretConnectorUpdate(request, stagedRef, now);
      if (connector && !this.db.query(connector.sql).run(...connector.values).changes) {
        throw new FactoryError("SECRET_CONNECTOR_CHANGED", "project secret connector binding changed");
      }
      const restarted = this.db.query<{ id: string; ownerToken: string }>(`
        SELECT unit.id,owner.token AS ownerToken FROM unit_runs AS unit
        JOIN business_units AS binding ON binding.id=unit.unit_id JOIN business_runs AS run ON run.id=unit.run_id
        JOIN unit_run_owners AS owner ON owner.unit_run_id=unit.id
        WHERE binding.kind='operator' AND (
          (binding.project_id=? AND EXISTS (SELECT 1 FROM unit_secret_requests AS link WHERE link.unit_run_id=unit.id AND link.request_id=?))
          OR EXISTS (SELECT 1 FROM business_resource_uses AS used WHERE used.unit_run_id=unit.id AND used.resource_id=? AND used.claim_key=owner.token)
        )
          AND unit.status='running' AND run.status IN ('queued','running','failed')
      `).all(request.projectId, request.id, request.id);
      for (const { id } of restarted) this.db.query("UPDATE unit_runs SET error='project-secret-updated',updated_at=? WHERE id=?").run(this.timestamp(), id);
      this.recordSecretAudit(request.id, "updated", "user");
      const event = this.appendEvent("secret.updated", {
        id: request.id, projectId: request.projectId, name: request.name, status: "available", restartedUnits: restarted.length,
      });
      return { restarted, event };
    }).immediate();
  }

  hasProjectSecretReference(ref: string, exceptRequestId = ""): boolean {
    return Boolean(this.db.query("SELECT 1 FROM secret_requests WHERE vault_ref=? AND id<>? AND status IN ('requested','available') LIMIT 1").get(ref, exceptRequestId));
  }

  recordSecretValidatorRun(input: { requestId: string; cardId?: string; validatorId: string; status: "passed" | "failed" | "inconclusive"; verificationDigest?: string; reason?: string }): { id: string; requestId: string; cardId?: string; validatorId: string; status: string; verificationDigest?: string; reason?: string; createdAt: string; updatedAt: string } {
    const at = this.timestamp();
    const value = { id: this.uuid(), requestId: input.requestId, cardId: input.cardId, validatorId: input.validatorId, status: input.status, verificationDigest: input.verificationDigest, reason: input.reason, createdAt: at, updatedAt: at };
    this.db.query("INSERT INTO validator_runs(id,validator_id,request_id,card_id,status,verification_digest,reason,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)")
      .run(value.id, value.validatorId, value.requestId, value.cardId ?? null, value.status, value.verificationDigest ?? null, value.reason ?? null, at, at);
    return value;
  }

  setSecretStatus(id: string, status: SecretRequest["status"], actor = "user", detail: Record<string, unknown> = {}): SecretRequest | undefined {
    const current = this.getSecretRequest(id);
    if (!current || current.status === status) return current;
    const timestamp = this.timestamp();
    this.db.query("UPDATE secret_requests SET status=?, updated_at=? WHERE id=?").run(status, timestamp, id);
    this.recordSecretAudit(id, status, actor, undefined, detail);
    return this.getSecretRequest(id);
  }

  revokeProjectSecret(request: SecretRequest, rotate = false): SecretRequest | undefined {
    if (request.status === "revoked") return rotate ? undefined : request;
    return this.db.transaction(() => {
      const at = this.timestamp();
      const revoked = this.db.query("UPDATE secret_requests SET status='revoked',updated_at=? WHERE id=? AND vault_ref=? AND status=?")
        .run(at, request.id, request.vaultRef, request.status);
      if (!revoked.changes) return;
      const replacement = `vault://secret/${this.uuid()}`;
      const connector = projectSecretConnectorUpdate(request, replacement, at);
      if (connector) this.db.query(connector.sql).run(...connector.values);
      this.recordSecretAudit(request.id, "revoked", "user", undefined, rotate ? { reason: "rotation" } : {});
      return rotate ? this.createSecretRequest({ projectId: request.projectId, name: request.name, vaultRef: replacement,
        metadata: { ...request.metadata, rotated_from: request.id } }, { reuseExisting: false })
        : { ...request, status: "revoked" as const, updatedAt: at };
    }).immediate();
  }

  recordSecretAudit(requestId: string, action: string, actor: string, unitRunId?: string, detail: Record<string, unknown> = {}): void {
    const safeDetail = redactStoredValue(detail) as Record<string, unknown>;
    this.db.query("INSERT INTO secret_audit (id,request_id,action,unit_run_id,actor,detail,created_at) VALUES (?,?,?,?,?,?,?)")
      .run(this.uuid(), requestId, action, unitRunId ?? null, actor, json(safeDetail), this.timestamp());
  }

  listSecretAudit(requestId: string): Array<{ id: string; requestId: string; action: string; unitRunId?: string; actor: string; detail: Record<string, unknown>; createdAt: string }> {
    return this.db.query("SELECT * FROM secret_audit WHERE request_id=? ORDER BY created_at,id").all(requestId).map((row: any) => ({
      id: row.id, requestId: row.request_id, action: row.action, unitRunId: row.unit_run_id ?? undefined,
      actor: row.actor, detail: redactStoredValue(parseJson(row.detail)) as Record<string, unknown>, createdAt: row.created_at,
    }));
  }

  appendEvent(type: string, data: unknown): Event {
    const value = { id: this.uuid(), type, data, createdAt: this.timestamp() };
    return this.db.transaction(() => {
      this.db.query("UPDATE business_sequences SET value=value+1 WHERE name=?").run("business_events");
      const row = this.db.query<{ value: number }>("SELECT value FROM business_sequences WHERE name=?").get("business_events");
      if (!row) throw new Error("business event sequence is not initialized");
      const seq = Number(row.value);
      this.db.query("INSERT INTO business_events (seq,id,type,data,created_at) VALUES (?,?,?,?,?)")
        .run(seq, value.id, value.type, json(value.data), value.createdAt);
      return { ...value, seq };
    }).immediate();
  }

  /** Copies append-only legacy events into the business event log exactly once. */
  syncLegacyEvents(limit = 128): Event[] {
    if (!Number.isSafeInteger(limit) || limit < 1) return [];
    const source = this.legacy ?? this.db;
    const columns = [...tableColumns(source, "events")];
    if (!columns.includes("seq") || !columns.includes("id") || !columns.includes("kind") || !columns.includes("at") || !columns.includes("data")) return [];
    const sourceKey = this.legacy ? `legacy:${this.legacyPath}` : "legacy:local";
    const last = this.db.query<{ seq: number }>("SELECT COALESCE(MAX(legacy_seq), 0) AS seq FROM legacy_event_bridge WHERE source_key=?").get(sourceKey)?.seq ?? 0;
    const selected = source.query<LegacyBridgeRow>(`
      SELECT seq,id,kind,at,data${columns.includes("job_id") ? ",job_id" : ""}${columns.includes("run_id") ? ",run_id" : ""}
      FROM events WHERE seq > ? ORDER BY seq LIMIT ?
    `).all(last, limit);
    if (!selected.length) return [];
    return this.db.transaction(() => selected.flatMap((row) => {
      const existing = this.db.query<{ business_seq: number }>("SELECT business_seq FROM legacy_event_bridge WHERE source_key=? AND legacy_seq=?").get(sourceKey, row.seq);
      if (existing) return [];
      this.db.query(this.ignoreInsert(`
        INSERT OR IGNORE INTO legacy_event_bridge (source_key,legacy_seq,legacy_id,business_seq,bridged_at)
        VALUES (?,?,?,?,?)
      `)).run(sourceKey, row.seq, row.id, 0, this.timestamp());
      const payload = parseJson(row.data);
      const data: Record<string, unknown> = {
        ...payload,
        source: "legacy",
        legacy_seq: row.seq,
        legacy_id: row.id,
        ...(row.job_id ? { job_id: row.job_id } : {}),
        ...(row.run_id ? { run_id: row.run_id } : {}),
      };
      const event = this.appendEvent(`legacy.${row.kind}`, data);
      this.db.query("UPDATE legacy_event_bridge SET business_seq=? WHERE source_key=? AND legacy_seq=?")
        .run(event.seq, sourceKey, row.seq);
      return [event];
    })).immediate();
  }

  eventsAfter(seq = 0, limit = -1): Event[] {
    return this.db.query("SELECT * FROM business_events WHERE seq > ? ORDER BY seq LIMIT ?").all(seq, limit).map((row: any) => ({
      id: row.id, seq: Number(row.seq), type: row.type, data: JSON.parse(row.data), createdAt: row.created_at,
    }));
  }

  recentEvents(limit: number, before?: number): Event[] {
    const rows = before === undefined
      ? this.db.query("SELECT * FROM business_events ORDER BY seq DESC LIMIT ?").all(limit)
      : this.db.query("SELECT * FROM business_events WHERE seq < ? ORDER BY seq DESC LIMIT ?").all(before, limit);
    return rows.reverse().map((row: any) => ({
      id: row.id, seq: Number(row.seq), type: row.type, data: JSON.parse(row.data), createdAt: row.created_at,
    }));
  }

  latestEventSequence(): number {
    this.syncLegacyEvents();
    return Number(this.db.query<{ seq: number }>("SELECT COALESCE(MAX(seq), 0) AS seq FROM business_events").get()?.seq ?? 0);
  }

  legacyEvents(limit?: number): Event[] {
    const source = this.legacy ?? this.db;
    if (!this.hasLegacyTable("events")) return [];
    const rows = limit === undefined
      ? source.query("SELECT seq,id,kind,data,at FROM events ORDER BY seq").all()
      : source.query("SELECT seq,id,kind,data,at FROM events ORDER BY seq DESC LIMIT ?").all(limit).reverse();
    return rows.map((row: any) => ({
      seq: Number(row.seq), id: row.id, type: row.kind, data: parseJson(row.data), createdAt: row.at,
    }));
  }

  legacyArtifacts(limit?: number): Artifact[] {
    if (limit === 0) return [];
    const source = this.legacyAssetSource();
    return source ? this.legacyAssetRows(source, limit).map((row) => this.legacyAssetFromRow(row)) : [];
  }

  private legacyAssetSource(): StateDatabase | undefined {
    if (this.hasLegacyTable("asset_records")) return this.legacy ?? this.db;
  }

  private legacyAssetRows(source: StateDatabase, limit?: number, older?: AssetCursor, filter: AssetFilter = "all"): LegacyAssetRow[] {
    if (limit === 0) return [];
    const cursorParams = !older ? [] : older.source === "legacy" ? [older.createdAt, older.rowId] : [older.createdAt];
    const scope = `WHERE 1=1${assetTypeCondition(source.dialect, "document", filter)}`;
    if (source.dialect === "postgres" || source.dialect === "mysql") {
      if (limit === undefined) {
        return source.query<LegacyAssetRow>("SELECT id,document,created_at,by_actor,id AS row_id FROM asset_records ORDER BY created_at,id").all();
      }
      return source.query<LegacyAssetRow>(`
        SELECT id,document,created_at,by_actor,id AS row_id FROM asset_records
        ${scope}${older?.source === "legacy" ? " AND (created_at,id) < (?,?)" : older ? " AND created_at <= ?" : ""}
        ORDER BY created_at DESC,id DESC LIMIT ?
      `).all(...cursorParams, limit).reverse();
    }
    if (limit === undefined) {
      return source.query<LegacyAssetRow>("SELECT id,document,created_at,by_actor,CAST(rowid AS TEXT) AS row_id FROM asset_records ORDER BY created_at").all();
    }
    return source.query<LegacyAssetRow>(`
      SELECT id, document, created_at, by_actor, CAST(rowid AS TEXT) AS row_id FROM asset_records
      WHERE rowid IN (
        SELECT rowid FROM asset_records
        ${scope}${older?.source === "legacy" ? " AND (created_at, rowid) < (?, CAST(? AS INTEGER))" : older ? " AND created_at <= ?" : ""}
        ORDER BY created_at DESC, rowid DESC LIMIT ?
      )
      ORDER BY created_at, rowid
    `).all(...cursorParams, limit);
  }

  private legacyAssetFromRow(row: LegacyAssetRow): Artifact {
    return {
      id: row.id, projectId: "legacy", kind: "asset", ref: row.id, metadata: { document: parseJson(row.document), byActor: row.by_actor }, createdAt: row.created_at,
    };
  }

  legacyTalk(limit?: number, { excludeCancelled = false } = {}): TalkMessage[] {
    const source = this.legacy ?? this.db;
    if (!this.hasLegacyTable("talk_messages")) return [];
    const from = `FROM talk_messages message${excludeCancelled && source === this.db ? ` WHERE ${excludeCancelledForemanSource}` : ""}`;
    const rows = limit === undefined
      ? source.query(`SELECT message.id,role,body,card,created_at ${from} ORDER BY message.created_at, message.id`).all()
      : source.query(`SELECT message.id,role,body,card,created_at ${from} ORDER BY message.created_at DESC, message.id DESC LIMIT ?`).all(limit).reverse();
    return rows.map((row: any) => ({
      id: row.id, role: row.role, body: row.body, metadata: { card: parseJson(row.card) }, createdAt: row.created_at,
    }));
  }

  recentTalk(limit: number): TalkMessage[] {
    const bounded = Math.max(1, Math.min(200, Math.trunc(limit)));
    const merged = new Map<string, TalkMessage>();
    for (const message of this.legacyTalk(bounded, { excludeCancelled: true })) merged.set(message.id, message);
    for (const message of this.listTalkMessages(bounded, { excludeCancelled: true })) merged.set(message.id, message);
    return [...merged.values()]
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id))
      .slice(-bounded);
  }

  private hasLegacyTable(name: string) {
    return hasTable(this.legacy ?? this.db, name);
  }

  clearOperatorCredentialDelegation(profileId: string) {
    this.db.query("DELETE FROM platform_kv WHERE key=?").run(operatorCredentialKey(profileId));
  }

  getPlatformRecord(key: string): { value: Record<string, unknown>; updatedAt: string } | undefined {
    const row = this.db.query<{ value: string; updated_at: string }>("SELECT value, updated_at FROM platform_kv WHERE key=?").get(key);
    if (!row) return undefined;
    return { value: parseJson(row.value), updatedAt: row.updated_at };
  }

  setPlatformRecord(key: string, data: Record<string, unknown>): { value: Record<string, unknown>; updatedAt: string } {
    const updatedAt = this.timestamp();
    this.db.query(upsert(this.db.dialect ?? "sqlite", "platform_kv", ["key", "value", "updated_at"], ["key"], ["value", "updated_at"]))
      .run(key, json(data), updatedAt);
    return { value: data, updatedAt };
  }

  getForemanPlanMode() {
    return this.getPlatformRecord(foremanPlanModeKey)?.value.enabled === true;
  }

  setForemanPlanMode(enabled: boolean, notify?: (event: Event) => void) {
    const event = this.db.transaction(() => {
      this.setPlatformRecord(foremanPlanModeKey, { enabled: enabled });
      return this.appendEvent("foreman.plan-mode.updated", { enabled });
    }).immediate();
    notify?.(event);
  }

  getForemanPlan(inboxId: string) {
    const row = this.db.query<ForemanPlanRow>("SELECT * FROM foreman_plans WHERE id=?").get(inboxId);
    return row ? projectForemanPlan(row) : undefined;
  }

  listForemanPlans(inboxIds: string[]) {
    if (!inboxIds.length) return [];
    const params = inboxIds.map(() => "?").join(",");
    const rows = this.db.query<ForemanPlanRow>(`SELECT * FROM foreman_plans WHERE id IN (${params})`).all(...inboxIds);
    return rows.map(projectForemanPlan);
  }

  saveForemanPlan(inboxId: string, claimToken: string, patch: ForemanPlanPatch, notify?: (event: Event) => void) {
    const result = this.db.transaction(() => {
      const owner = this.db.query(planOwnerQuery).get(inboxId);
      if (owner?.status !== "claimed" || owner.claim_token !== claimToken) return;
      const row = this.db.query<ForemanPlanRow>("SELECT * FROM foreman_plans WHERE id=?").get(inboxId);
      const previous = row ? projectForemanPlan(row) : undefined;
      const plan = nextForemanPlan(inboxId, previous, patch);
      if (plan.status === "executing") return { plan };
      const metadata = parseJson(owner.metadata);
      const scope = reviewScope(metadata, foremanPlanScope(metadata));
      if (plan.nativeReview) {
        // A revision may have been queued while this proposal was still streaming.
        const newer = this.db.query("SELECT m.metadata FROM foreman_outbox t JOIN business_talk_messages m ON t.message_id=m.id WHERE t.queue_seq>? AND m.role='user'").all(owner.queue_seq);
        if (newer.some((item) => { const next = parseJson(item.metadata); return next.foreman_mode && reviewScope(next, foremanPlanScope(next)) === scope; })) plan.nativeReview = false;
      }
      if (previous && JSON.stringify(previous) === JSON.stringify(plan) && row?.review_token === (plan.nativeReview ? claimToken : null)) return { plan };
      const columns = ["id", "scope_key", "version", "body", "entries", "status", "review_token"];
      this.db.query(upsert(this.db.dialect ?? "sqlite", "foreman_plans", columns, ["id"], columns.slice(1)))
        .run(inboxId, scope, plan.version, plan.body, json(plan.entries), plan.status, plan.nativeReview ? claimToken : null);
      const event = this.appendEvent("foreman.plan.updated", { inboxId, plan, businessSystemId: metadata.business_system_id, projectId: metadata.project_id });
      return { plan, event };
    }).immediate();
    if (result?.event) notify?.(result.event);
    return result?.plan;
  }

  setForemanPlanExecutionEntries(executionInboxId: string, claimToken: string, entries: ForemanPlanEntry[], notify?: (event: Event) => void) {
    const updated = this.db.transaction(() => {
      const owner = this.db.query(planOwnerQuery).get(executionInboxId);
      if (owner?.status !== "claimed" || owner.claim_token !== claimToken) return;
      const row = this.db.query<ForemanPlanRow>("SELECT * FROM foreman_plans WHERE execution_id=? AND status='executing'").get(executionInboxId);
      if (!row || row.entries === json(entries)) return;
      this.db.query("UPDATE foreman_plans SET entries=? WHERE id=?").run(json(entries), row.id);
      const plan = { ...projectForemanPlan(row), entries };
      const metadata = parseJson(owner.metadata);
      return this.appendEvent("foreman.plan.updated", { inboxId: row.id, plan, businessSystemId: metadata.business_system_id, projectId: metadata.project_id });
    }).immediate();
    if (updated) notify?.(updated);
  }

  acceptForemanPlanReview(inboxId: string, claimToken: string, version: number) {
    const result = this.db.query(`UPDATE foreman_plans SET review_token=NULL
      WHERE id=? AND version=? AND status='executing' AND execution_id=? AND review_token=?
      AND EXISTS (SELECT 1 FROM foreman_outbox WHERE id=? AND status='claimed' AND claim_token=?)`)
      .run(inboxId, version, inboxId, claimToken, inboxId, claimToken);
    return Boolean(result.changes);
  }

  recoverForemanPlanApprovals(notify: (event: Event) => void) {
    // An approval persisted before the ACP process acknowledged it can still be delivered.
    const orphaned = this.db.query<{id: string; version: number}>(`SELECT p.id,p.version FROM foreman_plans p
      JOIN foreman_outbox t ON t.id=p.id WHERE p.status='executing' AND p.review_token IS NOT NULL
      AND t.status NOT IN ('cancelled','paused','claimed','processing') AND p.execution_id=p.id`).all();
    for (const row of orphaned) {
      const result = this.executeForemanPlan(row.id, Number(row.version));
      if (result.code === 200) for (const event of result.events) notify(event);
    }
  }

  executeForemanPlan(inboxId: string, version: number) {
    return this.db.transaction(() => {
      const owner = this.db.query(planOwnerQuery).get(inboxId);
      const row = this.db.query<ForemanPlanRow>("SELECT * FROM foreman_plans WHERE id=?").get(inboxId);
      if (!owner || !row) return { code: 404 as const };
      const plan = projectForemanPlan(row);
      if (version !== plan.version || (plan.status !== "ready" && plan.status !== "executing")) return { code: 409 as const };
      const replay = plan.status === "executing";
      const live = Boolean(row.review_token && row.review_token === owner.claim_token && owner.status === "claimed");
      if (!replay && (owner.status === "paused" || owner.status === "cancelled")) return { code: 409 as const };
      const metadata = parseJson(owner.metadata);
      const conversation = conversationId(metadata);
      const session = conversation ? this.db.query<Conversation>("SELECT * FROM foreman_conversations WHERE id=?").get(conversation) : null;
      const enabled = replay && (session ? Boolean(Number(session.plan_mode)) : this.getForemanPlanMode());
      if (replay && (!row.review_token || row.execution_id !== inboxId || ["cancelled", "paused", "claimed", "processing"].includes(owner.status))) {
        return { code: 200 as const, plan, events: [] as Event[], enabled };
      }
      if (conversation && session?.status !== "active") return { code: 409 as const };
      const queued = live ? undefined : this.enqueueForemanTalk(planExecutionInput(plan, metadata));
      if (queued) this.inheritTalkAttachments(inboxId, queued.envelope.id);
      const retired: Event[] = [];
      if (queued && owner.status === "queued") {
        // The replacement owns execution. A disconnected source must leave the dispatch queue atomically.
        const at = this.timestamp();
        this.db.query("UPDATE foreman_outbox SET status='done',completed_at=?,last_event_at=?,business_status='no_change',business_reason='plan_transferred',claim_token=NULL,claimed_at=NULL WHERE id=? AND status='queued'")
          .run(at, at, inboxId);
        const { text: _text, ...source } = this.foremanEnvelopeFromRow(this.db.query("SELECT * FROM foreman_outbox WHERE id=?").get(inboxId));
        retired.push(this.appendEvent("foreman.message.done", { ...source, inboxId, businessSystemId: metadata.business_system_id, projectId: metadata.project_id }));
      }
      plan.status = "executing";
      plan.nativeReview = false;
      plan.executionInboxId = queued?.envelope.id ?? inboxId;
      this.db.query("UPDATE foreman_plans SET status='executing',review_token=?,execution_id=? WHERE id=?")
        .run(live ? row.review_token : null, queued?.envelope.id ?? inboxId, inboxId);
      if (!replay && conversation) this.db.query("UPDATE foreman_conversations SET plan_mode=0 WHERE id=?").run(conversation);
      else if (!replay) this.setPlatformRecord(foremanPlanModeKey, { enabled: false });
      const events = [...(queued?.events ?? []), ...retired, ...(conversation ? [] : [this.appendEvent("foreman.plan-mode.updated", { enabled })]),
        this.appendEvent("foreman.plan.updated", { inboxId, plan, businessSystemId: metadata.business_system_id, projectId: metadata.project_id })];
      return { code: 200 as const, plan, enabled, queued, events };
    }).immediate();
  }

  clearForemanSessions(): number {
    return this.db.transaction(() => {
      const boundary = this.db.query<{ value: number }>("SELECT value FROM business_sequences WHERE name='foreman_outbox'").get()!;
      this.db.query(upsert(this.db.dialect ?? "sqlite", "business_sequences", ["name", "value"], ["name"], ["value"]))
        .run("foreman_session_reset", boundary.value);
      return Number(this.db.query(`DELETE FROM business_foreman_sessions WHERE NOT EXISTS (
        SELECT 1 FROM foreman_outbox t WHERE t.id=business_foreman_sessions.source_inbox_id AND t.conversation_id IS NOT NULL)`).run().changes);
    }).immediate();
  }

  close() {
    try {
      this.db.close();
    } finally {
      this.legacy?.close();
    }
  }
}
