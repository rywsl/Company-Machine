import { LocalDesktop } from "./crossdesk-local";
import { DesktopSharingHub, type RemoteDesktopRegistration } from "./desktop-sharing";
import { CrossDeskDeviceRegistry } from "./crossdesk-device-registry";
import { crossDeskDeviceApiPath, handleCrossDeskDeviceApi } from "./crossdesk-device-http";
import { hostRelease } from "./crossdesk-release";
import { CrossDeskDeviceBootstrapLease, CrossDeskDeviceLease, crossDeskDeviceHeartbeat, type CrossDeskDeviceBootstrap, type CrossDeskDeviceRegistration } from "./crossdesk-device-lease";
import { crossDeskProjectionSources, type CrossDeskProjectionPeer } from "./crossdesk-device-source";
import { A2ARegistry } from "./a2a-directory";
import { a2aAdmin, a2aAdminRoute, a2aPublic, a2aPublicRoute } from "./a2a-http";
import { readOperatorPrograms } from "./operator-program";
import { LogOwners, logOwnerQuery, type OwnerRow } from "./log-owners";
import { cacheLogLookup, logCandidates, logEvent, sqliteLogQuery, type LogRow } from "./sqlite-event-log";
import { setupRead, setupReadiness, setupRevision, type SetupRequest } from "./production-setup";
import { graphGuard, graphReadRequired, observeProduction, reviewFrozenDraft, submitGraphCompetition } from "./production-coordination";
import { observeScript, reviewLegacyMove, writeScript } from "./production-coordination";
import { productionArgumentError } from "./production-arguments";
import { renderPrompt } from "./prompt-library";
import { readAssetFilter, readRunWindow, runStatusQuery } from "./web-windows";
import { hasAssetContent, webAssetContent } from "./web-asset-content";
import { operatorAttention, runRecoveryWindow } from "./web-run-recovery";
import { readDispatchEvidence } from "./operator-dispatch-evidence";
import { recoverManagedArchiveInstallations } from "./archive-postgres-install";
import { faultReviewEvent, faultReviewLocation, isExceptionEvent, isWebLogCategory, selectFaultReviewScope, webLogCategoryMatches,
  type FaultReviewScope, type WebLogCategory } from "./web-log-category";
import { thinkingCapabilities } from "./thinking-capabilities";
import { pendingActions as selectPendingActions, secretRequestState } from "./pending-actions";
import { repositoryReference } from "./project-sources";
import { authoredProjectSourceFormat, authoredProjectSourceReceipt, captureAuthoredProjectSource, checkoutAuthoredProjectSource, type AuthoredProjectSnapshot } from "./authored-project-source";
import { ManagedBrowser } from "./managed-browser";
import { BrowserWorkbench, browserCallbackPath, browserStreamPath, signedInBrowserAccounts } from "./browser-workbench";
import { CommandLedger } from "./management-command";
import { delegatedHarness } from "./host-service";
import { ManagementPlane, gitIdleSeconds, gitRequestPath, managementPath, managementTLS, nodePath } from "./management-plane";
import { viewerWebSocket, workbenchSocketPath } from "./browser-socket";
import { browserMailboxInbox } from "./foreman-mailbox";
import { foremanMailboxConfigurationTargets } from "./foreman-mailbox";
import { configurationTaskAllowsProfile } from "./operator-binding";
import { webStaticResponse } from "./web-static";
import { allowsManagementWrite } from "./management-origin";
import { MachineWebPlatform } from "./machine-web-platform";
import { handleMachineWebApi, machineWebApiPath, managementActor } from "./machine-web-http";
import { existsSync, lstatSync } from "node:fs";
import { readGovernedRegistry } from "./legacy/registry-config";
import { join, resolve } from "node:path";
import { sqlWriterIdentity } from "./management-writer";
import { AsyncBusinessStore, packageAcceptanceTrigger, type AsyncHarnessProfile, type RuntimeControlEffects } from "./async-db";
import { factoryLinkEdges, factoryLinkListing, factoryLinkResponse, isFactoryLinkEvent, parseFactoryLink } from "./factory-links";
import { countRunningFactoryWorkstations, factoryWorkareaCounts, factoryWorkareaCountsQuery, type FactoryWorkareaCountRow } from "./factory-workarea-counts";
import { BusinessRunParameterError, businessRunParameterContract, businessRunParameters } from "./business-run-parameters";
import { webProductionView } from "./web-production-view";
import { architectureGraph, architectureInputGraph, emptyBusinessArchitecture, initialArchitectureProblem,
  machinePublicationProblem, productionLifecycleStates, readBusinessArchitecture, resolveProductionUnitReference, validateBusinessArchitecture, visibleBusinessArchitecture, type ProductionUnitContract } from "./production-architecture";
import { eventStreamResponse } from "./event-stream";
import { projectForemanTalkEvent, projectForemanTalkSources, restoreForemanTalkSources } from "./foreman-talk-source";
import { cancelledForemanPage, cancelledRetryInfo, cancelledRetryKey, readCancelledCursor } from "./foreman-cancelled";
import { foremanHistoryPage } from "./foreman-history";
import { checkConversationTarget, conversationUnavailable, handleForemanSessions, sessionPath } from "./foreman-session-routes";
import { foremanPatrolEnabled } from "./operator-experience-review";
import { readBusinessGraphInputChanges } from "./business-graph-shadow";
import { architectureGraphConflict, staleGraphConflict } from "./business-graph-authority";
import { executeOfflineGraphPlan, readGraphShadowCases, readGraphShadowProviderApproval } from "./business-graph-harness-shadow";
import { createAsyncStorageProviders, closeAsyncStorage, type AsyncStorageFactoryOptions } from "./storage-factory";
import type { AsyncStorageProviders } from "./storage-factory";
import { businessSystemDisabled, businessSystemHidden, type Artifact, type BusinessConversion, type Event, type ForemanEnvelope, type HarnessProfile, type TalkMessage } from "./models";
import { isMachineProducerProof } from "./machine-provenance";
import { configurationTaskRef } from "./machine-lifecycle-contract";
import { foremanContainerNetwork, harnessControlPlaneRoot, harnessEndpointEnv, harnessCatalog, officialHarness } from "./harness";
import { harnessConfigurationProfileId, harnessProfileDirectory, operatorBindingRequestFailure, operatorBindingView, operatorConfigurationImpact, operatorConfigurationState, operatorConfigurationTasks, operatorContainerNetwork, operatorProfileImpact, parseDeveloperOperator, parseOperatorBinding } from "./operator-binding";
import { modelCredentialEndpoint, operatorCredentialChange, operatorCredentialKey } from "./operator-credential-delegation";
import { managementCapabilities, managementCapabilityDocument } from "./management-capabilities";
import { handleOperatorSkillManagement, OperatorSkills, readOperatorSkillHistory } from "./operator-skills";
import { installAdapterPath, installLocalHarness, localHarnesses, localHarnessStatusPath } from "./harness-local-routes";
import { missingArchiveBindings, rebindArchiveResources } from "./archive-workflow";
import { archiveReviewOperatorId, type ArchiveReviewContext } from "./archive-review";
import { fileDownloadName, mediaTypeFromBytes, mediaTypeOf } from "./legacy/warehouse";

import { activeForemanProfileKey, verifyHarness } from "./harness-verification";
import { AsyncIngressService } from "./ingress";
import { AsyncDeliveryWebhookManager } from "./delivery-webhooks";
import { createPlatformBackup, restorePlatformBackup, verifyPlatformBackup } from "./platform-backup";
import { acceptBusinessPackageRequest, exportBusinessPackageResponse, importBusinessPackageRequest, installBusinessPackageResponse } from "./business-package-http";
import { exportBusinessBundleResponse, handleBundleInstallation, importBusinessBundleResponse, installBusinessBundleResponse } from "./business-bundle-http";
import { packageProjection, recoverBundleStops } from "./business-bundle-installation";
import { archiveDownloadResponse, handleArchiveCredentials, handleArchiveUpload } from "./archive-transfer";
import { findBusinessArchiveInstallation } from "./archive-import-receipt";
import { createAsyncDispatchers, executeAsyncMachine, offlineObjectiveProfileDigest, runOfflineObjectiveHarness, type AsyncCoordinatorOptions, type AsyncLegacyRuntime } from "./async-coordinators";
import { createForemanResearchGateway } from "./foreman-research";
import { ResearchBrowserRuntime } from "./research-browser";
import { AsyncBusinessKernel } from "./async-kernel";
import { continuationChanged, continuationSource, factoryAdmissionFailure, factoryJoin, invalidContinuation, invalidFactoryJoin, isFactoryJoin } from "./factory-run";
import { runAcceptanceFailure, type FactoryRunContinuation } from "./factory-run";
import { readAssetFactoryConfig, rejectKnownAssetSecrets, withActiveAssetSnapshot } from "./asset-cli";
import { ObjectiveDiscovery, isLocalObjectiveProfile, isOfflineObjectiveProfile } from "./objective-discovery";
import { OfflineObjectiveCloseout } from "./objective-closeout";
import { ObjectiveTaskDispatchStore } from "./objective-dispatch";
import { ObjectiveRuleStore } from "./objective-rules";
import { commitObjectivePlan } from "./objective-plan-store";
import { OfflineObjectiveWorkers, offlineObjectiveWorkerProfile } from "./objective-worker";
import { AsyncProviderStateDatabase, asyncTableColumns } from "./state-database";
import { readBusinessRunEvidence } from "./run-evidence";
import { readOperatorEvidence, readRunWorkLogAsync, workLogBefore } from "./run-work-log";
import { foremanActionContext } from "./foreman-action-context";
import { foremanMailboxOperation, foremanMailboxBindingScope, foremanMailboxPermissionGrantScope, foremanMailboxPermissionResponseInbox, foremanMailboxResourceScope, foremanMailboxRunSystems, foremanPermissionGrantSignalQuery, foremanPermissionGrantUnitRunQuery, permissionGrantTargetMatches } from "./foreman-mailbox";
import { readRunBindings, rebuildRejection, replacedRunConflict, RunRebuildError } from "./operator-run-rebuild";
import { foremanMailboxHarnessConfigurer, foremanMailboxPromptLocale, foremanMailboxRunVerification } from "./foreman-mailbox";
import { faultWaitNotCancellable, operatorFaultSource, operatorFaultVerificationUnavailable, parseFaultWaitCancellation } from "./operator-faults";
import { publicFaultExternalWait } from "./operator-faults";
import { cancelForemanPatrolPath, experienceReviewNotSkippable, invalidExperienceReview, readScheduledTasks,
  scheduledPatrolId, scheduledPatrolLimit, scheduledTaskAccessDenied, scheduledTasksPath, skipExperienceReviewPath } from "./scheduled-tasks";
import { businessResourceRoutes, isBusinessCredentialName, recoverBusinessResourceWaits } from "./business-resource-grants";
import { foremanUnavailableGraceSeconds, redactHumanActionText, validateHumanActionAnswer } from "./human-action-cards";
import { retryFailedTurn } from "./human-action-command";
import { harnessCredentialOptions, harnessCredentialPrompt, prepareHarnessCredential } from "./harness-credential-card";
import { canManageProjectUpload, isProjectUploadCard, readProjectUploadAnswer } from "./foreman-project-upload";
import { readWebTalk, saveTalkFiles } from "./foreman-attachments";
import { sameSecretAnswer, submitProjectSecret, secretSubmissionResponse } from "./project-secret-submission";
import { releaseHealth } from "./factory-releases";
import { parseFactoryInputRefs, parseRawInputRefs, publicFactoryInputCandidates, rawInputInvalid, rawInputUnavailable, upstreamInputInvalid, upstreamInputUnavailable } from "./factory-run-inputs";
import { ownedProjectSecretRef, replaceProjectSecret } from "./project-secret-update";
import { createMaterialFileStage } from "./material-files";
import { prepareProjectSources, type PrepareProjectSources } from "./project-source-mounts";
import type { AcpSpawn } from "./acp";
import type { OfficialSpawn } from "./harness";
import { HarnessTurn } from "./harness-turn";
import { canonicalJson, type Clock } from "./legacy/foundation";
import type { RunPlan } from "./legacy/runplan";
import { FactoryError } from "./legacy/errors";
import { AuthoredMachineRuntime, asyncAuthoredMachineState, parseAuthoredMachinePublication, prepareAuthoredMachinePublication } from "./authored-machine";
import { BrowserMachineRuntime, browserMachineDefinition, parseBrowserMachinePublication } from "./browser-machine";
import { matchVerifiedStructure, type UiExperienceHooks, type UiExperienceMatcher } from "./ui-experience";
import { selectedContainerProvider } from "../runtime/selected";
import type { ContainerProvider, RuntimeHealth } from "../runtime/podman";
import { isDeploymentVaultReference } from "./vault";
import { validateOperatorSandboxGrant } from "./runtime-revisions";
import { harnessScope, defaultPlatformSettings, getActivePlatformSettings, mergePlatformSettings, mergePlatformSettingsPatches, setActivePlatformSettingsOverride, stripRemovedPlatformSettings, validatePlatformSettingsPatch, type PlatformSettingsPatch } from "./platform-settings";
import { evaluateMrlSandbox } from "./mrl-governance-api";
import { buildConstitutionDraft } from "./constitution-draft";
import { authenticatedConstitutionAdministrator, constitutionActiveKey, constitutionDraftKey, constitutionLegacyKey, constitutionLockKey, constitutionChangeRequest, constitutionDraftUpdate, constitutionProposal, constitutionProposalOrigin, constitutionSignoff, constitutionView, describedConstitution, webConstitution } from "./constitution-governance";
import { foremanMailboxConstitutionInbox } from "./foreman-mailbox";
import { defaultTrustedForemanImage, HarnessImagePreparation, HarnessImageWaits, ManagedHarnessImageResolver, isManagedHarnessImageProfile, isManagedHarnessImageReference, trustedForemanImageProjection } from "./trusted-foreman-image";
import { createHarnessUpgrade, harnessUpgradePath, upgradedImage, upgradedImageKey, type HarnessImageBuilder } from "./harness-upgrade";
import { buildWebMentionTree } from "./web-mentions";
import { handleRecycleRequest, isRecycled, purgeExpiredAsyncBusinessSystems, recoverRecycleStops } from "./business-recycle";
import { readForemanTimeline, readForemanTimelineQuery } from "./foreman-timeline";
import { publicForemanEventData } from "./foreman-tool-diagnostics";
import { discoverModelCatalog, harnessInterfaceForRuntime, modelHarnessCandidates, normalizeHarnessInterface, type HarnessInterfaceType } from "./harness-interfaces";
import { apiMessageHeader, apiMessageKey } from "../../shared/api-messages";

const headers = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
const response = (value: unknown, status = 200): Response => {
  const key = apiMessageKey(status, value);
  return new Response(JSON.stringify(value), { status, headers: key ? { ...headers, [apiMessageHeader]: key } : headers });
};
const stringRefs = (value: unknown): string[] => Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
function kernelPortInputs(value: unknown): Record<string, string | string[]> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const validRef = (ref: unknown) => typeof ref === "string" && ref.trim().length > 0;
  const entries = Object.entries(value);
  if (entries.some(([port, refs]) => !port.trim() || !(validRef(refs) || Array.isArray(refs) && refs.every(validRef)))) return undefined;
  return Object.fromEntries(entries);
}
const publicUnit = <T extends { sessionId?: string }>(unit: T) => {
  const { sessionId: _claim, ...visible } = unit;
  return visible;
};
const platformBackupName = (value: unknown): string | undefined => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value) ? value : undefined;

function asyncConstitutionProjection(root: string, projection: ReturnType<typeof webConstitution>) {
  const registry = readGovernedRegistry(root)?.registry;
  if (!registry || process.env.MAO_CONSTITUTION_AUTHORITY_DIR?.trim()) return projection;
  if (!existsSync(registry) || !Bun.which("git")) return { ...projection, available: false, status: "unavailable", version: null };
  const git = Bun.spawnSync(["git", "-C", registry, "rev-parse", "HEAD"], { stdout: "pipe", stderr: "pipe" });
  const version = git.exitCode === 0 ? new TextDecoder().decode(git.stdout).trim() : null;
  return version
    ? { ...projection, epoch: version, version }
    : { ...projection, available: false, status: "uninitialized", version: null };
}
const redactError = (value: string): string => value.replace(/(api[_-]?key|secret|token|password|authorization|cookie)\s*[:=]\s*\S+/gi, "$1=[REDACTED]").replace(/[A-Za-z]:\\[^\s]+/g, "[PATH]");
const bindingProfiles = (profiles: Array<Record<string, unknown>>) => profiles.flatMap(({ id, role, runtime, model }) =>
  typeof id === "string" && typeof role === "string" && typeof runtime === "string"
    ? [{ id, role, runtime, model: typeof model === "string" ? model : "" }] : []);
function validateAsyncGraph(value: unknown): string | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "graph must be an object";
  const graph = value as { nodes?: unknown; edges?: unknown };
  if (!Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) return "graph requires nodes and edges arrays";
  const ids = new Set<string>();
  for (const node of graph.nodes) {
    if (!node || typeof node !== "object" || typeof (node as { id?: unknown }).id !== "string" || !(node as { id: string }).id) return "every graph node requires an id";
    if (ids.has((node as { id: string }).id)) return "graph node ids must be unique";
    ids.add((node as { id: string }).id);
  }
  const incoming = new Map<string, number>([...ids].map((id) => [id, 0]));
  const next = new Map<string, string[]>();
  for (const edge of graph.edges) {
    if (!edge || typeof edge !== "object") return "every graph edge requires source and target";
    const source = (edge as { source?: unknown }).source;
    const target = (edge as { target?: unknown }).target;
    if (typeof source !== "string" || typeof target !== "string" || !incoming.has(source) || !incoming.has(target)) return "graph edges must reference existing nodes";
    incoming.set(target, incoming.get(target)! + 1);
    next.set(source, [...(next.get(source) ?? []), target]);
  }
  const ready = [...incoming].filter(([, count]) => count === 0).map(([id]) => id);
  for (let index = 0; index < ready.length; index += 1) {
    for (const target of next.get(ready[index]) ?? []) {
      const count = incoming.get(target)! - 1;
      incoming.set(target, count);
      if (count === 0) ready.push(target);
    }
  }
  return ready.length === incoming.size ? undefined : "graph must be acyclic";
}

type AuthRole = "admin" | "foreman" | "operator" | "viewer";
type AuthScope = { role?: AuthRole; business_systems?: string[]; projects?: string[] };
type AuthPrincipal = { role: AuthRole; businessSystems?: ReadonlySet<string>; projects?: ReadonlySet<string>; scoped: boolean };

function isLoopbackHost(host: string): boolean {
  const value = host.replace(/^\[|\]$/g, "").split(":")[0].toLowerCase();
  return value === "localhost" || value === "127.0.0.1" || value === "::1";
}

function configuredAuthScopes(): Record<string, AuthScope> | undefined {
  const raw = process.env.MAO_AUTH_SCOPES_JSON?.trim();
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).flatMap(([token, value]) => {
      if (!token || !value || typeof value !== "object" || Array.isArray(value)) return [];
      const scope = value as Record<string, unknown>;
      const role = scope.role === "admin" || scope.role === "foreman" || scope.role === "operator" || scope.role === "viewer" ? scope.role : "viewer";
      const systems = Array.isArray(scope.business_systems) ? scope.business_systems.filter((item): item is string => typeof item === "string" && item.length > 0) : [];
      const projects = Array.isArray(scope.projects) ? scope.projects.filter((item): item is string => typeof item === "string" && item.length > 0) : [];
      return [[token, { role, business_systems: systems, projects }]];
    })) as Record<string, AuthScope>;
  } catch {
    return {};
  }
}

function authenticateRequest(request: Request): AuthPrincipal | undefined {
  const scopes = configuredAuthScopes();
  const configuredToken = process.env.MAO_AUTH_TOKEN?.trim();
  const authorization = request.headers.get("authorization") ?? "";
  const presented = authorization.startsWith("Bearer ") ? authorization.slice("Bearer ".length).trim() : "";
  if (scopes !== undefined) {
    const scope = presented ? scopes[presented] : undefined;
    if (!scope) return undefined;
    return { role: scope.role ?? "viewer", businessSystems: new Set(scope.business_systems ?? []), projects: new Set(scope.projects ?? []), scoped: true };
  }
  if (configuredToken) return presented === configuredToken ? { role: "admin", scoped: false } : undefined;
  if (isLoopbackHost(new URL(request.url).hostname)) return { role: "admin", scoped: false };
  return undefined;
}

function authorizedRequest(request: Request): boolean {
  if (!authenticateRequest(request)) return false;
  if (["GET", "HEAD", "OPTIONS"].includes(request.method.toUpperCase())) return true;
  const csrf = process.env.MAO_CSRF_TOKEN?.trim();
  if ((process.env.MAO_AUTH_TOKEN?.trim() || configuredAuthScopes() !== undefined) && (!csrf || request.headers.get("x-mao-csrf") !== csrf)) return false;
  return allowsManagementWrite(request);
}

function explicitSystemScope(principal: AuthPrincipal, systemId: string): boolean {
  return !principal.scoped || principal.role === "admin" || Boolean(principal.businessSystems?.has("*") || principal.businessSystems?.has(systemId));
}

const textBody = async (request: Request): Promise<Record<string, unknown>> => {
  const value: unknown = await request.json().catch(() => ({}));
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
};
async function intakeBody(request: Request, blob: { put(input: Uint8Array): Promise<string> }, uploaded: Map<string, string>): Promise<Record<string, unknown>> {
  const contentType = request.headers.get("content-type")?.toLowerCase() ?? "";
  if (!contentType.startsWith("multipart/form-data")) return textBody(request);
  const form = await request.formData();
  const result: Record<string, unknown> = {};
  for (const field of ["name", "business_system_id", "repo_url", "local_folder", "file_ref", "requirements"]) {
    const value = form.get(field);
    if (typeof value === "string" && value.trim()) result[field] = value.trim();
  }
  const fileRefs: string[] = [];
  for (const value of form.getAll("files")) {
    if (typeof value === "string" || !value.name) continue;
    const ref = "cas://" + await blob.put(new Uint8Array(await value.arrayBuffer()));
    uploaded.set(ref, value.name.split(/[\\/]/).pop() ?? "file");
    fileRefs.push(ref);
  }
  if (fileRefs.length) result.file_refs = fileRefs;
  return result;
}

function publicAsyncProjectSource(source: any) {
  const { localFolder: _localFolder, fileRef, ...portableSource } = source;
  const publicFileRef = typeof fileRef === "string" && !/^(?:file|data|blob|javascript):/i.test(fileRef)
    && !/^(?:[A-Za-z]:[\\/]|[\\/]{1,2})/.test(fileRef) ? fileRef : fileRef === undefined ? undefined : "[REDACTED]";
  return { ...portableSource, ...(publicFileRef === undefined ? {} : { fileRef: publicFileRef }), repoUrl: repositoryReference(source.repoUrl) };
}

/** Promise-only production business control-plane boundary. */
export interface AsyncBusinessApp {
  readonly management: ManagementPlane;
  readonly machineWeb: Promise<MachineWebPlatform>;
  readonly browserWorkbench: Promise<BrowserWorkbench>;
  readonly desktop: DesktopSharingHub;
  readonly crossdeskDevices: CrossDeskDeviceRegistry;
  readonly storage: AsyncStorageProviders;
  readonly store: Promise<AsyncBusinessStore>;
  readonly legacy: Promise<AsyncLegacyRuntime>;
  fetch(request: Request): Promise<Response>;
  recoverQueuedWork(): Promise<void>;
  recoverArchiveStops(): Promise<void>;
  recoverPackageAcceptances(): Promise<void>;
  shutdown(): Promise<void>;
}

export interface AsyncDispatchers {
  /** External workers own official Harness execution. The async control plane only persists and dispatches durable IDs. */
  foreman?: (inboxId: string, store: AsyncBusinessStore) => Promise<void> | void;
  retryForeman?: (inboxId: string, store: AsyncBusinessStore) => Promise<void> | void;
  appendForeman?: (inboxId: string, body: string, metadata: Record<string, unknown>, store: AsyncBusinessStore, attachmentDigest?: string) => Promise<{ message: TalkMessage; envelope: ForemanEnvelope; events: Event[] } | undefined>;
  operator?: (runId: string, store: AsyncBusinessStore) => Promise<void> | void;
  machine?: AsyncCoordinatorOptions["machine"];
  cancelRun?: (runId: string) => Promise<void> | void;
  cancelUnitRun?: (claim: RuntimeControlEffects["interrupted"][number]) => Promise<void> | void;
  cancelForeman?: (inboxId: string) => Promise<void> | void;
  close?: () => Promise<void> | void;
}

export type AsyncBusinessAppOptions = AsyncStorageFactoryOptions & Pick<ArchiveReviewContext, "archiveHarnessProfiles" | "archiveHarnessSecretRef"> & {
  browser?: { executable?: string; allowLoopback?: boolean };
  uiExperience?: UiExperienceHooks & { matcher?: UiExperienceMatcher };
  browserPerception?: import("./browser-perception").BrowserPerceptionHost;
  desktopPerception?: import("./desktop-perception").DesktopPerceptionHost;
  perceptionRuntime?: import("./perception-runtime").PerceptionRuntime;
  desktopRuntime?: import("./crossdesk-local").DesktopRuntimeFactory;
  desktopApplications?: import("./capabilities/application").ApplicationResolver;
  desktopPeers?: RemoteDesktopRegistration[];
  /** Optional cluster scope for bootstrapping protected CrossDesk desktop projections. */
  desktopProjectionClusterId?: string;
  /** Optional authenticated MAO peer that serves relay credentials internally. */
  desktopProjectionPeer?: CrossDeskProjectionPeer;
  /** Optional authenticated MAO peers. All peers must describe identical receipts for a target. */
  desktopProjectionPeers?: readonly CrossDeskProjectionPeer[];
  /** Optional live source for clustered desktop projections. The source must already be authenticated and scoped. */
  desktopProjectionSource?: () => RemoteDesktopRegistration[] | Promise<RemoteDesktopRegistration[]>;
  /** Refresh interval for the live desktop projection source. */
  desktopProjectionRefreshMs?: number;
  crossdeskDevices?: CrossDeskDeviceRegistry;
  /** Host-side registration receipt returned by CrossDesk device bootstrap. */
  crossdeskDeviceRegistration?: CrossDeskDeviceRegistration;
  crossdeskDeviceBootstrap?: CrossDeskDeviceBootstrap;
  crossdeskRelease?: { publicKey: string; manifest: string; requireChannel?: boolean };
  browserOwner?: { managedBrowser: ManagedBrowser; workbench: BrowserWorkbench; researchBrowser?: ResearchBrowserRuntime };
  stopArchiveRun?: (runId: string) => Promise<void>;
  dispatchers?: AsyncDispatchers;
  cwd?: string;
  spawn?: OfficialSpawn;
  acpSpawn?: AcpSpawn;
  ensureRuntime?: () => Promise<void>;
  runtime?: ContainerProvider;
  readSecret?: (ref: string) => Promise<string | undefined>;
  harnessVerificationTimeoutMs?: number;
  buildHarnessImage?: HarnessImageBuilder;
  machine?: AsyncCoordinatorOptions["machine"];
  legacyPlanResolver?: (id: string) => Promise<RunPlan>;
};

export interface AsyncServer {
  readonly app: AsyncBusinessApp;
  readonly server: ReturnType<typeof Bun.serve>;
  shutdown(): Promise<void>;
}

function apiKeyPreview(value: string | undefined): string | undefined {
  if (!value) return undefined;
  return value.length > 6 ? `${value.slice(0, 3)}***${value.slice(-3)}` : "***";
}

async function projectAsyncHarnessProfile(
  profile: Record<string, unknown>,
  business: AsyncBusinessStore,
  readSecret: (ref: string) => Promise<string | undefined>,
): Promise<Record<string, unknown>> {
  const secretRef = await business.getHarnessProfileSecretRef(String(profile.id));
  const preview = secretRef ? apiKeyPreview(await readSecret(secretRef)) : undefined;
  const localConfigured = profile.execution_mode === "native_host";
  return {
    ...profile,
    ...(preview ? { api_key_preview: preview } : {}),
    local_configured: localConfigured,
    api_key_configured: Boolean(profile.api_key_configured),
  };
}

export function createAsyncApp(options: AsyncBusinessAppOptions = {}): AsyncBusinessApp {
  const storage = createAsyncStorageProviders(options);
  const env = options.env ?? process.env;
  const checkpointKey = env.MAO_DEEPSEEK_CHECKPOINT_KEY_ID?.trim();
  if (checkpointKey && (storage.blob.kind !== "s3" || storage.kms.kind !== "openbao"
    || storage.config.state === "sqlite" || process.platform !== "linux"
    || (env.MAO_CONTAINER_RUNTIME?.toLowerCase() ?? "podman") !== "podman")) {
    throw new Error("DeepSeek checkpoint handoff requires Linux Podman, remote SQL, S3 and OpenBao Transit");
  }
  let runtime = options.runtime ?? selectedContainerProvider(defaultPlatformSettings(env).runtime.provider);
  let imageResolver = new ManagedHarnessImageResolver(runtime);
  const imageWaits = new HarnessImageWaits(defaultPlatformSettings(env).runtime);
  let runtimeClock: Clock | undefined;
  const runtimeNow = () => runtimeClock?.monotonic() ?? 0;
  let runtimeCache: { at: number; health: RuntimeHealth } | undefined;
  let runtimeHealthPromise: Promise<RuntimeHealth> | undefined;
  const refreshRuntimeFromSettings = () => {
    if (options.runtime) return;
    runtime = selectedContainerProvider(getActivePlatformSettings(env).runtime.provider);
    imageResolver = new ManagedHarnessImageResolver(runtime);
    imageWaits.refresh(getActivePlatformSettings(env).runtime);
    runtimeCache = undefined;
    runtimeHealthPromise = undefined;
  };
  const runtimeHealth = async (refresh = false): Promise<RuntimeHealth> => {
    const now = runtimeNow();
    if (!refresh && runtimeCache && now - runtimeCache.at < 5) return runtimeCache.health;
    const previous = runtimeCache;
    const pending = runtimeHealthPromise ?? (runtimeHealthPromise = (async () => {
      const checked = runtime;
      const health = await checked.health();
      if (runtime !== checked) return runtimeHealth();
      // A readiness probe can finish while an earlier passive probe is still running.
      if (runtimeCache && runtimeCache !== previous) return runtimeCache.health;
      runtimeCache = { at: runtimeNow(), health };
      return health;
    })());
    try {
      return await pending;
    } finally {
      if (runtimeHealthPromise === pending) runtimeHealthPromise = undefined;
    }
  };
  const ensureRuntime = options.ensureRuntime ?? (async () => {
    const checked = runtime;
    const health = await checked.ensureReady();
    if (checked !== runtime) throw new Error("runtime changed during readiness check");
    runtimeCache = { at: runtimeNow(), health };
    if (!health.available) throw new Error(health.reason ?? "container runtime unavailable");
  });
  const asyncRoot = resolve(options.root ?? options.env?.FACTORY_ROOT ?? process.env.FACTORY_ROOT ?? ".factory");
  const crossdeskDevices = options.crossdeskDevices ?? new CrossDeskDeviceRegistry(join(asyncRoot,"crossdesk","devices.sqlite"));
  const ownsCrossdeskDevices = !options.crossdeskDevices;
  const platformBackupRoot = resolve(options.env?.MAO_PLATFORM_BACKUP_ROOT ?? process.env.MAO_PLATFORM_BACKUP_ROOT ?? join(options.root ?? options.env?.FACTORY_ROOT ?? process.env.FACTORY_ROOT ?? ".factory", "platform-backups"));
  const desktop = new LocalDesktop(hostRelease(asyncRoot,env,options.crossdeskRelease));
  // Revoke is terminal for this host projection. Tear down the local desktop
  // immediately so the workbench cannot keep a stale watch target alive.
  const onCrossDeskDeviceRevoked = () => {
    const machineId = (options.env ?? process.env).MAO_DESKTOP_MACHINE_ID;
    void (machineId ? onMachineHostFailure(machineId, "crossdesk_device_revoked") : Promise.resolve())
      .finally(() => { void desktop.disable(true); });
  };
  if (options.crossdeskDeviceRegistration) {
    const registration = options.crossdeskDeviceRegistration;
    desktop.setDeviceLease(new CrossDeskDeviceLease({
      deviceId: registration.deviceId,
      authToken: registration.authToken,
      intervalMs: registration.intervalMs,
      heartbeat: crossDeskDeviceHeartbeat(registration.endpoint, registration.deviceId, registration.authToken),
      onRevoked: onCrossDeskDeviceRevoked,
    }));
  }
  else if (options.crossdeskDeviceBootstrap) {
    const machineId = (options.env ?? process.env).MAO_DESKTOP_MACHINE_ID;
    desktop.setDeviceLease(new CrossDeskDeviceBootstrapLease({ ...options.crossdeskDeviceBootstrap, ...(machineId && { expectedMachineId: machineId }) }, globalThis.fetch, onCrossDeskDeviceRevoked));
  }
  const desktopHub = new DesktopSharingHub({ registry: crossdeskDevices });
  desktopHub.add({id:"local",machineId:(options.env ?? process.env).MAO_DESKTOP_MACHINE_ID,surfaceId:"desktop.local",desktop});
  for (const peer of options.desktopPeers ?? []) desktopHub.addRemote(peer);
  const projectionPeers = options.desktopProjectionPeers ?? (options.desktopProjectionPeer ? [options.desktopProjectionPeer] : undefined);
  const desktopProjectionSource = options.desktopProjectionSource ?? (projectionPeers
    ? crossDeskProjectionSources(projectionPeers)
    : options.desktopProjectionClusterId
      ? () => crossdeskDevices.listDesktopRelayRegistrations(options.desktopProjectionClusterId!)
      : undefined);
  const crossdeskSweepTimer = setInterval(() => {
    try { crossdeskDevices.sweepExpired(); } catch { /* shutdown or a fenced store will close the timer below */ }
  }, 5_000);
  (crossdeskSweepTimer as ReturnType<typeof setInterval> & { unref?: () => void }).unref?.();
  let desktopProjectionTimer: ReturnType<typeof setInterval> | undefined;
  let desktopProjectionSyncGeneration = 0;
  if (desktopProjectionSource) {
    const syncDesktopProjections = async () => {
      const generation = ++desktopProjectionSyncGeneration;
      try {
        const registrations = await desktopProjectionSource();
        // A slow source read must not replay an older directory after a newer
        // refresh has already applied a token, epoch, or revocation update.
        if (generation !== desktopProjectionSyncGeneration) return;
        desktopHub.syncRemotes(registrations);
      }
      catch {
        if (generation === desktopProjectionSyncGeneration) desktopHub.clearProjectedRemotes();
        /* Never leave stale clustered targets selectable on the current read. */
      }
    };
    void syncDesktopProjections();
    desktopProjectionTimer = setInterval(() => { void syncDesktopProjections(); },
      Math.max(1000, Math.min(60000, Math.trunc(options.desktopProjectionRefreshMs ?? 5000))));
    (desktopProjectionTimer as ReturnType<typeof setInterval> & { unref?: () => void }).unref?.();
  }
  const applications=options.desktopApplications ? {
    desktop:desktop.applicationBinding(),
    desktopForMachine:(machineId:string)=>{ try { return desktopHub.applicationBindingForMachine(machineId); } catch { return undefined; } },
    resolve:options.desktopApplications,
  } : undefined;
  const perceptionRuntime = options.desktopRuntime ? desktop.bindRuntime(options.desktopRuntime) : options.perceptionRuntime;
  const managedBrowser = options.browserOwner?.managedBrowser ?? new ManagedBrowser({ root: join(asyncRoot, "browser"), ...options.browser });
  const researchBrowser = options.browserOwner?.researchBrowser ?? new ResearchBrowserRuntime({ root: join(asyncRoot, "research-browser"), executable: options.browser?.executable, browser: managedBrowser });
  const graphShadowProvider = readGraphShadowProviderApproval((options.env ?? process.env).MAO_GRAPH_SHADOW_PROVIDER);
  const harnessDirectory = options.archiveHarnessProfiles && options.archiveHarnessSecretRef
    ? { profiles: options.archiveHarnessProfiles, secretRef: options.archiveHarnessSecretRef }
    : undefined;
  const db=AsyncProviderStateDatabase.from(storage.state);
  const ha=env.MAO_DEPLOYMENT_MODE==="ha";
  const authority=new CommandLedger(db,ha?sqlWriterIdentity:undefined);
  const checkAuthority=async()=>{
    if (!(await authority.status()).writer) throw new FactoryError("MANAGEMENT_FENCED","管理写入已冻结，请先核对恢复点");
  };
  const storePromise = (async()=>{
    if(ha || db.dialect!=="sqlite") await checkAuthority();
    const store=await AsyncBusinessStore.open(db,{graphShadowProvider,harnessDirectory,
      harnessHost:ha?{id:env.MAO_EXECUTION_HOST_ID??"",grant:async(...args)=>
        (await management.execution()).ledger.nativeHarnessGrant(...args)}:undefined});
    await checkAuthority();
    store.fenceWrites(tx=>authority.authority(tx));
    const saved = await store.getPlatformRecord("platform_settings");
    setActivePlatformSettingsOverride(stripRemovedPlatformSettings(saved?.value));
    refreshRuntimeFromSettings();
    if (process.env.NODE_ENV !== "test") void runtimeHealth().catch(() => undefined);
    if (process.env.NODE_ENV !== "test") {
      await store.reconcileForemanUnavailableCards();
    }
    runtimeClock = store.clock;
    return store;
  })();
  let machineWeb!:Promise<MachineWebPlatform>;
  const onMachineHostFailure = async (machineId:string, reason:string) => {
    const web = await machineWeb;
    const lifecycle = (await web.development.get(machineId))?.state.runtimeLifecycle;
    if (!lifecycle || !["starting", "ready"].includes(lifecycle.status)) return;
    await web.development.transitionRuntimeLifecycle(machineId, "degrade", { reason });
  };
  const management:ManagementPlane = new ManagementPlane({releaseStore:async()=>storePromise,root:asyncRoot, blob:storage.blob,secret:storage.secret,env,
    database:async()=>{await legacyPromise;return authority.db;}, ledger:()=>authority,
    notify:id=>{void Promise.all([storePromise,dispatchersPromise]).then(([store,d])=>dispatch("foreman",id,store,d)).catch(()=>undefined);},
    onMachineHostFailure,
  });
  machineWeb = storePromise.then(store => new MachineWebPlatform({authority:async()=> (await management.start()).ledger,root:asyncRoot,store,blob:storage.blob,
    env:options.env,provider:() => runtime}));
  desktop.setRuntimeLifecycleHook(async (type, details) => {
    const web = await machineWeb;
    const machineId = (options.env ?? process.env).MAO_DESKTOP_MACHINE_ID;
    // A LocalDesktop must never run outside the durable Machine supervisor.
    // Returning here would make the hook look installed while silently
    // dropping every lifecycle transition, leaving CrossDesk unmanaged.
    if (!machineId) throw new FactoryError("MACHINE_RUNTIME_LIFECYCLE_REQUIRED", "本机桌面缺少 MAO_DESKTOP_MACHINE_ID，无法绑定 Machine 生命周期监管器");
    const lifecycle = await web.development.get(machineId);
    const runtime = lifecycle?.state.runtimeLifecycle;
    if (!runtime || runtime.kind !== "desktop") throw new FactoryError("MACHINE_RUNTIME_LIFECYCLE_REQUIRED", "本机桌面未登记 desktop Machine 运行生命周期");
    const configurationRef = details?.configurationRef ?? runtime.configurationRef
      ?? (lifecycle.state.configurationTask && configurationTaskRef(lifecycle.state.configurationTask));
    if (type === "ready" && !configurationRef) throw new Error("desktop runtime lifecycle has no configuration reference");
    return web.development.transitionRuntimeLifecycle(machineId, type,
      type === "ready" ? { ...details, configurationRef } : details);
  });
  // The legacy repositories share the same provider pool as the business
  // store.  Initialize them after the business schema has completed so that
  // startup never races two independent schema writers on one connection
  // pool.  This also makes a failed business migration fail the whole async
  // application before any legacy repository can be exposed.
  const browserWorkbench = options.browserOwner ? Promise.resolve(options.browserOwner.workbench) : storePromise.then(store => new BrowserWorkbench(managedBrowser, store, storage.secret,
    id => { void dispatchersPromise.then(d => d.operator?.(id, store)).catch(() => undefined); },
    { desktop:desktopHub, publicOrigin: (options.env ?? process.env).MAO_PUBLIC_ORIGIN, localTest: options.browser?.allowLoopback }));
  void browserWorkbench.catch(() => undefined);
  const registryWaiters = new Map<string, Set<() => void>>();
  const resumeAppliedRegistryWaiter = async (store: AsyncBusinessStore, id: string) => {
    if (!registryWaiters.has(id) || (await store.getForemanMessage(id))?.businessStatus !== "applied") return;
    const callbacks = registryWaiters.get(id);
    registryWaiters.delete(id);
    for (const resume of callbacks ?? []) resume();
  };
  const kernelPromise = storePromise.then((store) => AsyncBusinessKernel.open({
    store, blob: storage.blob, root: asyncRoot, provider: runtime, planResolver: options.legacyPlanResolver,
    onOperatorSignal: async (payload, resume, signal) => {
      if (typeof payload.runId !== "string" || typeof payload.unitRunId !== "string" || typeof payload.claimId !== "string") {
        resume();
        return;
      }
      const queued = await store.recordOperatorSignalAndWake({
        ...payload, id: undefined, severity: payload.requires_action === false ? "info" : "blocking",
      }, payload.claimId);
      if (!queued.envelope) {
        resume();
        return;
      }
      const id = queued.envelope.id;
      const callbacks = registryWaiters.get(id) ?? new Set();
      const remove = () => {
        signal?.removeEventListener("abort", remove);
        callbacks.delete(settle);
        if (!callbacks.size && registryWaiters.get(id) === callbacks) registryWaiters.delete(id);
      };
      const settle = () => { remove(); resume(); };
      if (signal?.aborted) return;
      callbacks.add(settle);
      registryWaiters.set(id, callbacks);
      signal?.addEventListener("abort", remove, { once: true });
      await resumeAppliedRegistryWaiter(store, id);
      if (registryWaiters.has(id)) dispatch("foreman", id, store, await dispatchersPromise);
    },
  }));
  const legacyPromise = kernelPromise.then((kernel) => kernel.legacy);
  const prepareSources: PrepareProjectSources = (project, settings) => {
    if (process.platform === "win32" && !settings?.native && settings?.cloneRepositories !== false
      && !project.sources.some((source) => source.metadata.format === authoredProjectSourceFormat)) return Promise.resolve(undefined);
    return prepareProjectSources(project, async (digest) => {
    const info = await storage.blob.head(digest);
    if (!info) return undefined;
    return { path: await (await legacyPromise).warehouse.ensureLocal(digest), size: info.size };
    }, [asyncRoot], { sourceCacheRoot: join(asyncRoot, "source-cache"), ...settings });
  };
  const mailboxRequests = new WeakSet<Request>();
  type MailboxTransaction = { store: AsyncBusinessStore; inboxId: string; afterCommit: Array<() => Promise<void> | void> };
  const registerRepository = async (store: AsyncBusinessStore, { name, repoUrl, requirements, systemId }: Parameters<NonNullable<AsyncCoordinatorOptions["registerRepository"]>>[0],
    snapshot?: AuthoredProjectSnapshot) => {
    const intake = await store.onboardProject({ name, repoUrl, requirements, businessSystemId: systemId, authoredSource: snapshot }, false);
    const project = intake?.project;
    return project?.businessSystemId ? {
      projectId: project.id, systemId: project.businessSystemId, ...authoredProjectSourceReceipt(snapshot ? project.sources[0] : undefined),
    } : undefined;
  };
  const deliveryPromise = storePromise.then((store) => new AsyncDeliveryWebhookManager(store, storage.secret, globalThis.fetch, async () => (await management.start()).ledger));
  const objectiveEnabled = async () => (await readAssetFactoryConfig(asyncRoot))?.continuity?.enabled === true;
  let objectiveDispatches: ObjectiveTaskDispatchStore | undefined;
  let objectiveWorkers: OfflineObjectiveWorkers | undefined;
  let objectiveCloseout: OfflineObjectiveCloseout | undefined;
  let objectiveRules: ObjectiveRuleStore | undefined;
  let closingObjectiveCycle: Promise<void> | undefined;
  const managedDefault = async (business: AsyncBusinessStore, id: string) =>
    upgradedImage(id, (await business.getPlatformRecord(upgradedImageKey(id)))?.value.image);
  const prepareHarnessImage = async (business: AsyncBusinessStore, profile: AsyncHarnessProfile, settings?: { frozen?: boolean; candidate?: boolean; background?: { preferred?: string } }) => {
    if (!profile.image && profile.execution_mode !== "trusted_container") return profile;
    const definition = officialHarness(profile.runtime);
    if (!definition || !getActivePlatformSettings().acp.enabled[definition.id]) return undefined;
    const resolver = imageResolver;
    const input = { runtime: definition.id, image: profile.image, imageOrigin: profile.image_origin, verification: profile.verification };
    if (isManagedHarnessImageProfile(input) || isManagedHarnessImageReference(input.image)) {
      try { await ensureRuntime(); } catch (error) {
        if (settings?.background) throw error;
        return undefined;
      }
    }
    const preferred = settings?.background ? settings.background.preferred
      : !settings?.frozen && !profile.image && isManagedHarnessImageProfile(input) ? await managedDefault(business, profile.runtime) : undefined;
    const image = await resolver.resolve(preferred ? { ...input, image: preferred, imageOrigin: "managed" } : input,
      definition.acpExecutable ?? definition.executable, settings).catch(error => {
        if (settings?.background) throw error;
        return undefined;
      });
    if (!image || stopped || resolver !== imageResolver) return undefined;
    if (settings?.candidate) return { ...profile, image };
    if (settings?.frozen) return image === profile.image ? profile : undefined;
    const ready = (prepared: AsyncHarnessProfile) => {
      imageWaits.ready(prepared.id);
      return prepared;
    };
    if (harnessDirectory) return ready({ ...profile, image });
    if (!isManagedHarnessImageProfile(input)) return image === profile.image ? ready(profile) : undefined;
    if (image === profile.image && profile.image_origin === "managed") return ready(profile);

    const currentProfile = async () => (await business.listHarnessProfiles()).find(({ id, role, runtime, execution_mode }) =>
      id === profile.id && role === profile.role && runtime === profile.runtime && execution_mode === "trusted_container");
    const expected = await currentProfile();
    if (!expected || stopped || resolver !== imageResolver) return undefined;
    if (expected.image === profile.image && isManagedHarnessImageProfile({
      runtime: expected.runtime, image: expected.image, imageOrigin: expected.image_origin, verification: expected.verification,
    }) && await business.replaceManagedHarnessImage(expected, image)) {
      await business.appendEvent("harness.image.ready", { runtime: definition.id, role: profile.role });
    }
    const latest = await currentProfile();
    return latest?.image === image && latest.image_origin === "managed" ? ready(latest) : undefined;
  };
  const foremanResearch = createForemanResearchGateway({ browser: researchBrowser });
  const a2a = new A2ARegistry(async () => (await management.start()).ledger, storage.secret, id => {
    void Promise.all([storePromise, dispatchersPromise]).then(([store, d]) => dispatch("foreman", id, store, d)).catch(() => undefined);
  });
  const dispatchersPromise: Promise<AsyncDispatchers> = Promise.all([storePromise, kernelPromise, machineWeb]).then(([store, kernel, web]) => options.dispatchers ?? createAsyncDispatchers({
    applications,
    a2a: a2a.client,
    skills: new OperatorSkills(store.db, storage.blob, () => store.clock.now().toISOString()),
    machineDevelopment:web.development,
    machineGateway: web,
    authoredMachines: new AuthoredMachineRuntime({ desktopPerception: options.desktopPerception, perceptionRuntime, execution: () => management.execution(), localLifecycle: {
      acquire: (machineId, sourceRef, releaseId) => web.development.acquireLocalRuntime(machineId, sourceRef, releaseId),
    }, provider: () => runtime, prepareSources, reviewBlob: storage.blob, state: asyncAuthoredMachineState(store.db), browser: new BrowserMachineRuntime(store.db, managedBrowser, undefined,
      options.uiExperience ? options.uiExperience.matcher ?? matchVerifiedStructure : undefined, options.uiExperience, options.browserPerception), postgres:web.callablePostgres }),
    store, cwd: options.cwd, spawn: options.spawn, acpSpawn: options.acpSpawn, deepSeekCheckpointRoot: asyncRoot,
    foremanWorkspaceRoot: join(asyncRoot, "foreman", "workspaces"),
    projectUploadBlob: storage.blob,
    factoryRoot: asyncRoot,
    deepSeekHandoff: checkpointKey ? { keyId: checkpointKey, blob: storage.blob, kms: storage.kms } : undefined,
    ensureRuntime, readSecret: options.readSecret ?? ((ref) => storage.secret.get(ref)),
    prepareHarnessImage: options.spawn || options.acpSpawn ? undefined : (profile, settings) => prepareHarnessImage(store, profile, settings),
    prepareSources,
    ...delegatedHarness(()=>management.execution()),
    arbitrationLedger: async () => (await management.start()).resources,
    foremanFetch: (request) => {
      mailboxRequests.add(request);
      return fetch(request);
    },
    research: foremanResearch,
    researchBrowser,
    registerRepository: (input) => registerRepository(store, input),
    captureProjectSource: (workspace, directory, container, repoUrl) => captureAuthoredProjectSource(storage.blob, workspace, directory, container, repoUrl),
    checkoutAuthoredProject: async (workspace, container, id, input) => {
      const project = await store.getProject(id);
      if (project) return checkoutAuthoredProjectSource(storage.blob, { ...project, sources: await store.listProjectSources(id) }, workspace, container, input);
    },
    foremanMutation: async (inboxId, token, request, apply) => {
      // Open management tables before the mailbox takes the SQL writer.
      if(request.operation)await management.start();
      const afterCommit: MailboxTransaction["afterCommit"] = [];
      const reply = await store.applyForemanMailboxWrite(inboxId, token, request, (scoped) => apply({
        fetchBusiness: (request) => serveRequest(request, { store: scoped, inboxId, afterCommit }),
        registerRepository: (input) => registerRepository(scoped, input),
        registerAuthoredProject: (input, snapshot) => registerRepository(scoped, input, snapshot),
        publishAuthoredProject: (input, snapshot) => scoped.publishAuthoredProjectSource(input, snapshot),
      }));
      if (reply.ok) await Promise.allSettled(afterCommit.map(async (effect) => effect()));
      return reply;
    },
    objectivePlanningEnabled: objectiveEnabled,
    objectiveWorkEnabled: () => Boolean(objectiveWorkers && objectiveCloseout),
    commitObjectivePlan: async (claim, input, foremanProfileDigest) => {
      if (!await objectiveEnabled()) throw new FactoryError("CONTINUITY_CONFIG_INVALID", "目标规划未启用");
      await rejectKnownAssetSecrets(store.db, storage.secret, JSON.stringify(input));
      const local = isLocalObjectiveProfile((await store.listHarnessProfiles()).find(item => item.role === "foreman"));
      return withActiveAssetSnapshot(store.db, storage.blob, asyncRoot, (snapshot) => commitObjectivePlan(store, snapshot, claim, input,
        objectiveCloseout ? 0 : null, objectiveCloseout ? (source, worker) => offlineObjectiveWorkerProfile(source, worker, local) : undefined, foremanProfileDigest));
    },
    materialStage: () => createMaterialFileStage(storage.blob),
    scriptProvider: () => runtime,
    chrome: { chromeRoot: join(asyncRoot, "browser", "runtime"), chromeExecutable: options.browser?.executable },
    machine: async (runId, unitRunId, workerStore, claimId, signal) => {
      const run = await workerStore.getBusinessRun(runId);
      const binding = run?.metadata.kernel as { execution?: string } | undefined;
      if (binding?.execution !== "legacy") {
        if (options.machine) await options.machine(runId, unitRunId, workerStore, claimId, signal);
        else {
          const inboxId = await executeAsyncMachine(runId, unitRunId, workerStore, claimId, prepareSources, signal);
          if (inboxId) dispatch("foreman", inboxId, workerStore, await dispatchersPromise);
        }
        return;
      }
      const result = await kernel.execute(runId, unitRunId, signal, claimId);
      await workerStore.completeUnitRun(unitRunId, "completed", result.outputs, undefined, claimId, result.artifacts);
    },
  }));
  const activeDispatches = new Map<string, Promise<void>>();
  const activeFactoryContinuations = new Map<string, Promise<void>>();
  const eventStreams = new AbortController();
  const unsubscribeRegistry = storePromise.then((store) => store.onEvent(async (event) => {
    if (event.type === "operator.signal.created" || event.type === "operator.signal.recovered") {
      const signal = event.data as { source?: string; foremanInboxId?: string };
      if (signal.source === operatorFaultSource && signal.foremanInboxId) dispatch("foreman", signal.foremanInboxId, store, await dispatchersPromise);
      return;
    }
    if (["human-action.created","human-action.updated","business.run.cancelled","business.resource.revoked"].includes(event.type)) {
      (await browserWorkbench).onBusinessEvent(event);
    }
    if (event.type === "run.completed") {
      const { runId } = event.data as { runId?: string };
      if (runId) await drainFactoryContinuations(store, await dispatchersPromise, runId);
      return;
    }
    if (event.type === "foreman.message.completed") {
      const data = event.data as { id?: string };
      if (data.id) await resumeAppliedRegistryWaiter(store, data.id);
    }
    if (["foreman.message.completed", "foreman.message.failed", "foreman.message.cancelled", "foreman.message.paused", "foreman.message.resumed"].includes(event.type)) {
      const dispatchers = await dispatchersPromise;
      for (const inboxId of await store.listQueuedForemanMessageIds()) dispatch("foreman", inboxId, store, dispatchers);
    }
  }));
  let stopped = false;
  let recovery: Promise<void> | undefined;
  let objectiveDiscovery: ObjectiveDiscovery | undefined;
  const dispatch = (kind: "operator" | "foreman", itemId: string, business: AsyncBusinessStore, dispatchers: AsyncDispatchers, retry = false) => {
    const worker = dispatchers[kind];
    const key = kind + ":" + itemId;
    if (stopped || !worker) return;
    const existing = activeDispatches.get(key);
    if (existing) {
      if (retry) void existing.then(() => dispatch(kind, itemId, business, dispatchers)).catch(() => undefined);
      return;
    }
    const pending = Promise.resolve().then(() => worker(itemId, business)).catch(async (error) => {
      if (!stopped) await business.appendEvent(kind + ".dispatch.failed", {
        ...(kind === "operator" ? { runId: itemId } : { inboxId: itemId }),
        reason: redactError(error instanceof Error ? error.message : String(error)),
      });
    }).finally(() => {
      if (activeDispatches.get(key) === pending) activeDispatches.delete(key);
    });
    activeDispatches.set(key, pending);
    void pending.catch(() => { /* The repository may be unavailable while reporting a dispatch failure. */ });
  };
  const runAdmissionDenied = async (business: AsyncBusinessStore, systemId: string) => {
    const system = await business.getBusinessSystem(systemId);
    return runAcceptanceFailure(system, typeof system?.metadata.bundleInstallationId === "string" ? await business.listBusinessSystems(true) : []);
  };
  const startFactoryContinuation = async (business: AsyncBusinessStore, dispatchers: AsyncDispatchers, { sourceRunId, targetSystemId }: FactoryRunContinuation) => {
    const system = await business.getBusinessSystem(targetSystemId);
    let admission: { metadata: Record<string, unknown> } | { reason: string } = { metadata: {} };
    if (system && !businessSystemDisabled(system)) {
      const denied = await runAdmissionDenied(business, targetSystemId);
      if (denied) admission = { reason: denied.code };
      else {
        try {
          const binding = await (await kernelPromise).pin(system, { runInputs: [] });
          if (binding) admission = { metadata: { kernel: binding } };
        } catch {
          admission = { reason: "BUSINESS_KERNEL_INVALID" };
        }
      }
    }
    if (stopped) return;
    let run;
    try {
      run = await business.resolveFactoryRunContinuation(sourceRunId, targetSystemId, admission);
    } catch (error) {
      run = await business.resolveFactoryRunContinuation(sourceRunId, targetSystemId, factoryAdmissionFailure(error));
    }
    if (run?.status === "queued") dispatch("operator", run.id, business, dispatchers);
  };
  async function drainFactoryContinuations(business: AsyncBusinessStore, dispatchers: AsyncDispatchers, sourceRunId?: string) {
    if (stopped) return;
    const pending = await business.listPendingFactoryRunContinuations(sourceRunId);
    await Promise.all(pending.map((continuation) => {
      const key = JSON.stringify([continuation.sourceRunId, continuation.targetSystemId]);
      const existing = activeFactoryContinuations.get(key);
      if (existing) return existing;
      const start = startFactoryContinuation(business, dispatchers, continuation).catch((error) => {
        if (!stopped) console.error("Factory line dispatch failed", redactError(error instanceof Error ? error.message : String(error)));
      }).finally(() => { activeFactoryContinuations.delete(key); });
      activeFactoryContinuations.set(key, start);
      return start;
    }));
  }
  const cancelRun = async (runId: string) => {
    const [kernel, dispatchers] = await Promise.all([kernelPromise, dispatchersPromise]);
    await Promise.all([kernel.cancel(runId), dispatchers.cancelRun?.(runId)]);
  };
  const stopArchiveRun = async (runId: string) => { await Promise.all([cancelRun(runId), options.stopArchiveRun?.(runId)]); };
  const recoverArchiveStops = async () => recoverBundleStops(await storePromise, stopArchiveRun);
  let packageRecovery: Promise<void> | undefined;
  // The synchronous server shares this database but owns all ordinary work.
  const recoverPackageAcceptances = () => packageRecovery ??= (async () => {
    if (stopped) return;
    const [business, dispatchers] = await Promise.all([storePromise, dispatchersPromise]);
    const cutoff = new Date(business.clock.now().getTime() - 15 * 60_000).toISOString();
    await business.recoverStaleUnitRuns(cutoff, packageAcceptanceTrigger);
    for (const id of await business.listRecoverableBusinessRunIds(packageAcceptanceTrigger)) dispatch("operator", id, business, dispatchers);
  })().finally(() => { packageRecovery = undefined; });
  const ingressPromise = Promise.all([storePromise, kernelPromise, dispatchersPromise]).then(([business, kernel, dispatchers]) =>
    new AsyncIngressService(business, storage.secret, storage.blob,
      (runId) => dispatch("operator", runId, business, dispatchers), cancelRun,
      async (route, materialRef) => {
        const system = await business.getBusinessSystem(route.businessSystemId);
        return system && kernel.pin(system, {
          line: route.targetLine, ingressPort: route.inputPort,
          ...((route.targetLine || route.inputPort) ? { ingressRef: materialRef } : {}),
        });
      }));
  const preparations = new HarnessImagePreparation();
  const prepareImages = async (business: AsyncBusinessStore) => {
    if (!runtime.buildImage || options.spawn || options.acpSpawn || options.dispatchers) return;
    for (const profile of await business.listHarnessProfiles()) {
      const definition = officialHarness(profile.runtime);
      if (!definition || profile.execution_mode !== "trusted_container" || profile.image || !getActivePlatformSettings().acp.enabled[definition.id]) continue;
      const background: { preferred?: string } = {};
      preparations.schedule(profile.id, () => business.clock.monotonic(), async () => {
        if (profile.image_origin !== "pinned") background.preferred = await managedDefault(business, profile.runtime);
        if (!await prepareHarnessImage(business, profile, { background }) && !stopped) throw new Error("harness-image-unavailable");
      }, error => {
        if (!stopped && imageWaits.changed(profile, error, background.preferred)) {
          void business.appendEvent("harness.image.waiting", { runtime: definition.id }).catch(() => imageWaits.ready(profile.id));
        }
      });
    }
  };
  const recoverQueuedWork = () => recovery ??= (async () => {
    if (stopped) return;
    const [business, dispatchers] = await Promise.all([storePromise, dispatchersPromise]);
    if(!(await authority.status()).writer)return;
    await recoverRecycleStops(business, cancelRun);
    void recoverArchiveStops().catch(() => {
      if (!stopped) console.error("Pending bundle worker stops will be retried");
    });
    await recoverManagedArchiveInstallations({ store: business, env }).catch(() => {
      console.error("Pending Machine PostgreSQL installation cleanup will be retried");
    });
    await prepareImages(business);
    // In-process listeners do not fire when another control-plane replica commits the reply.
    for (const id of registryWaiters.keys()) await resumeAppliedRegistryWaiter(business, id);
    await (await kernelPromise).recover();
    const cutoff = new Date(business.clock.now().getTime() - 15 * 60_000).toISOString();
    await business.recoverStaleForemanClaims(cutoff);
    await business.recoverForemanPlanApprovals();
    await business.expireHumanActionCards(business.clock.now().toISOString());
    await business.recoverStaleUnitRuns(cutoff);
    await business.recoverAppliedForemanActions();
    await business.recoverOperatorNetworkWaits();
    await business.recoverScriptRepairs();
    await business.recoverScheduledTasks();
    await business.reconcileCapabilityResolutionCards();
    await business.resumeResourceRuns();
    await recoverBusinessResourceWaits(business);
    if (await business.hasRuntimeWaitingRuns()) {
      const available = await ensureRuntime().then(() => true, () => false);
      if (available) await business.resumeRuntimeRuns();
    }
    await business.deliverForemanRunResults();
    try {
      const enabled = (await readAssetFactoryConfig(asyncRoot).catch(() => undefined))?.continuity?.enabled === true;
      if (enabled && (objectiveDiscovery || (await asyncTableColumns(business.db, "objectives")).size)) {
        objectiveDiscovery ??= await ObjectiveDiscovery.open(asyncRoot, business.db, storage.blob, business.clock);
        objectiveRules ??= await ObjectiveRuleStore.open(business.db, business.clock);
        if (!options.dispatchers) {
          objectiveDispatches ??= await ObjectiveTaskDispatchStore.open(business.db, business.clock);
          objectiveWorkers ??= new OfflineObjectiveWorkers({ store: business, dispatches: objectiveDispatches,
            root: asyncRoot, blob: storage.blob, ensureRuntime, enabled: objectiveEnabled,
            cwd: options.cwd, spawn: options.spawn, acpSpawn: options.acpSpawn });
          objectiveCloseout ??= await OfflineObjectiveCloseout.open({ store: business, selectEvidence: async (_snapshot, request, signal,login) => {
            const currentProfile = (await business.listHarnessProfiles()).find((item) => item.role === "foreman");
            if (!currentProfile || !(isOfflineObjectiveProfile(currentProfile) || isLocalObjectiveProfile(currentProfile)) || offlineObjectiveProfileDigest(currentProfile) !== request.foreman_profile_digest
              || !await objectiveEnabled()) throw new FactoryError("ASSET_CONTEXT_STALE", "目标收尾的 Foreman 配置已变化", { id: request.cycle_id });
            const turn = new HarnessTurn();
            const cancel = () => { void turn.close(); };
            signal.addEventListener("abort", cancel, { once: true });
            try {
              signal.throwIfAborted();
              await turn.wait(ensureRuntime());
              if (business.harnessHost && isLocalObjectiveProfile(currentProfile) && !await login?.valid())
                throw new FactoryError("ASSET_NOT_AUTHORIZED","目标收尾缺少本机登录授权");
              return await runOfflineObjectiveHarness(turn, currentProfile, canonicalJson(request),
                renderPrompt("foreman.objective-evidence", getActivePlatformSettings(env).promptLocale), { ...options, factoryRoot: asyncRoot });
            } finally {
              signal.removeEventListener("abort", cancel);
              await turn.close();
            }
          } });
        }
        await objectiveDiscovery.collect();
        if (objectiveDispatches && objectiveWorkers && objectiveCloseout) {
          await objectiveDispatches.settleRuns(20);
          await objectiveWorkers.recover();
          const closeout = objectiveCloseout;
          if (!closingObjectiveCycle && await closeout.hasReady()) {
            closingObjectiveCycle = withActiveAssetSnapshot(business.db, storage.blob, asyncRoot, (snapshot) => closeout.tick(snapshot))
              .catch(async (error) => {
                if (!stopped) await business.appendEvent("objective.closeout.failed", { code: error instanceof FactoryError ? error.code : "OBJECTIVE_CLOSEOUT_FAILED" });
              }).finally(() => { closingObjectiveCycle = undefined; });
            void closingObjectiveCycle.catch(() => { /* The next recovery pass can retry the closeout. */ });
          }
        }
        if (objectiveRules) {
          const requests = await objectiveRules.drainBusinessEvents(100);
          for (const request of requests) {
            const envelope = await business.enqueueObjectiveRuleRequest(request.id,
              `目标规则 ${request.ruleId} 已触发 ${request.action}，请处理预算或运行控制请求。`,
              { kind: "objective_rule", objective_id: request.objectiveId, action: request.action,
                ...(request.cycleId === undefined ? {} : { cycle_id: request.cycleId }),
                ...(request.amountUsd === undefined ? {} : { amount_usd: request.amountUsd }), payload: request.payload });
            if (envelope) await objectiveRules.markNotified(request.id, envelope.id);
          }
        }
        const profile = (await business.listHarnessProfiles()).find((item) => item.role === "foreman");
        if (isOfflineObjectiveProfile(profile) || isLocalObjectiveProfile(profile)) await business.deliverObjectiveCycleInboxes();
      }
    } catch (error) {
      await business.appendEvent("objective.discovery.failed", { code: error instanceof FactoryError ? error.code : "OBJECTIVE_DISCOVERY_FAILED" });
    }
    await (await ingressPromise).recoverStagedRequests();
    await drainFactoryContinuations(business, dispatchers);
    for (const runId of await business.listRecoverableBusinessRunIds()) dispatch("operator", runId, business, dispatchers);
    const foremanConfigured = (await business.listHarnessProfiles()).some((profile) => profile.role === "foreman");
    if (foremanConfigured || options.dispatchers?.foreman) {
      for (const itemId of await business.listQueuedForemanMessageIds()) dispatch("foreman", itemId, business, dispatchers);
    } else {
      const grace = foremanUnavailableGraceSeconds();
      for (const itemId of await business.listQueuedForemanMessageIds()) await business.ensureForemanUnavailableCard(itemId, grace);
    }
  })().finally(() => { recovery = undefined; });
  const verificationJobs = new Map<string, AbortController>();
  const upgradeHarness = createHarnessUpgrade({
    provider: () => stopped ? undefined : runtime,
    ensureRuntime, build: options.buildHarnessImage, env, response, verificationJobs,
  });

  const fetch = (request: Request): Promise<Response> => serveRequest(request);
  const serveRequest = async (request: Request, mailboxTransaction?: MailboxTransaction): Promise<Response> => {
    const url = new URL(request.url);
    if (url.pathname.startsWith(nodePath)) return management.node(request);
    if (url.pathname.startsWith("/git/")) return management.smartGit(request);
    // Keep the async control plane reachable from clients that already use the
    // main API prefix while the legacy synchronous station routes are retired.
    if (url.pathname.startsWith("/api/v1/")) url.pathname = `/api/async/${url.pathname.slice("/api/v1/".length)}`;
    const method = request.method.toUpperCase();
    if (url.pathname === browserCallbackPath.replace("/v1/", "/async/")) return (await browserWorkbench).callback(request);
    const download = /^\/api\/archive-downloads\/([^/]+)$/.exec(url.pathname);
    if (download && (method === "GET" || method === "HEAD")) return archiveDownloadResponse(request, asyncRoot, download[1], (await storePromise).clock);
    if (method === "GET" && url.pathname === "/readyz") {
      try {
        const [store] = await Promise.all([storePromise, legacyPromise, kernelPromise, dispatchersPromise, deliveryPromise, ingressPromise]);
        await store.checkReadiness();
        if(!(await authority.status()).writer)return response({ready:false,code:"MANAGEMENT_FENCED"},503);
        const health = await runtimeHealth();
        return response({ ready: health.available, runtime: runtime.name }, health.available ? 200 : 503);
      } catch {
        return response({ ready: false, runtime: runtime.name }, 503);
      }
    }
    try {
      const baseStore = await storePromise;
      if (!mailboxTransaction && !["GET","HEAD","OPTIONS"].includes(method) && !(await authority.status()).writer)
        return response({code:"MANAGEMENT_FENCED"},503);
      const originalPath = new URL(request.url).pathname;
      if (a2aPublicRoute(originalPath)) return a2aPublic(request, a2a);
      const business = mailboxTransaction?.store ?? baseStore;
      const legacy = await legacyPromise;
      const kernel = await kernelPromise;
      const dispatchers = await dispatchersPromise;
      const deliveries = await deliveryPromise;
      const ingress = await ingressPromise;
        const mailboxRequest = Boolean(mailboxTransaction) || mailboxRequests.delete(request);
        const principal: AuthPrincipal | undefined = mailboxRequest ? { role: "admin", scoped: false } : authenticateRequest(request);
        const publicIngress = method === "POST" && url.pathname.startsWith("/api/async/in/");
        // Device bootstrap and authenticated self-projection calls intentionally
        // bypass the normal MAO Bearer guard. The handler authenticates these
        // requests with the one-time registration token or the device auth token.
        const crossdeskRegistration = method === "POST" && /\/crossdesk\/devices\/(?:register|heartbeat|projection\/self(?:\/revoke)?|lease\/(?:acquire|renew|release))$/.test(url.pathname);
        if (method === "GET" && url.pathname === "/healthz") {
          const health = releaseHealth();
          return response(health, health.ok ? 200 : 503);
        }
        if (url.pathname.startsWith("/api/") && !publicIngress && !crossdeskRegistration && !mailboxRequest && (!principal || !authorizedRequest(request))) {
          return response({ code: "AUTH_REQUIRED", message: "需要本地身份或 Bearer token" }, 401);
        }
        if (a2aAdminRoute(originalPath)) return a2aAdmin(request, a2a, !mailboxRequest && principal?.role === "admin");
        if (managementPath.test(new URL(request.url).pathname)) return management.admin(request, !mailboxRequest && principal?.role === "admin");
        if (principal && !mailboxRequest && machineWebApiPath.test(url.pathname)) {
          return handleMachineWebApi(request,await machineWeb,{role:principal.role,subject:managementActor(request,principal.role),
            system:id => explicitSystemScope(principal,id)});
        }
        if (crossDeskDeviceApiPath.test(url.pathname)) {
          return handleCrossDeskDeviceApi(request,crossdeskDevices,principal?.role === "admin");
        }
        if (/^\/api\/async\/factory\/resources(?:\/(?:resolve|bind|revoke))?$/.test(url.pathname)) {
          if (!mailboxRequest && principal?.role !== "admin") return response({ code: "FORBIDDEN_ROLE" }, 403);
          return businessResourceRoutes(request, {
            grantsChanged:()=>{ if (mailboxTransaction) mailboxTransaction.afterCommit.push(()=>managedBrowser.grantsChanged()); else managedBrowser.grantsChanged(); },
            browserAccounts: () => signedInBrowserAccounts(business,managedBrowser),
            store: business, secretProvider: storage.secret.kind, readSecret: (ref) => storage.secret.get(ref), ...foremanMailboxResourceScope(request),
            dispatch: (runId) => {
              const onDispatch = () => dispatch("operator", runId, baseStore, dispatchers);
              if (mailboxTransaction) mailboxTransaction.afterCommit.push(onDispatch);
              else onDispatch();
            },
          });
        }
        if (url.pathname.startsWith("/api/async/browser/")) {
          const inboxId = browserMailboxInbox(request);
          return (await browserWorkbench).handle(request, { admin: principal?.role === "admin", mailbox: mailboxRequest, inboxId,
            canProject: async projectId => !principal?.scoped || principal.role === "admin" || Boolean(principal.projects?.has(projectId) || explicitSystemScope(principal,(await business.getProject(projectId))?.businessSystemId ?? "")),
            transaction: mailboxTransaction?.store, afterCommit: mailboxTransaction ? wake => { mailboxTransaction.afterCommit.push(wake); } : undefined });
        }
        if (method === "POST" && url.pathname === "/api/async/business-systems/import-package") {
          if (principal?.role !== "admin") return response({ code: "FORBIDDEN_ROLE", message: "只有管理员可以导入业务包" }, 403);
          return importBusinessPackageRequest(request, { store: business, root: asyncRoot, env, blob: storage.blob, secret: storage.secret, validateGraph: validateAsyncGraph });
        }
        if (principal?.scoped && principal.role !== "admin") {
          const systemPath = url.pathname.match(/^\/api\/async\/business-systems\/([^/]+)/);
          const systemId = systemPath ? decodeURIComponent(systemPath[1]) : undefined;
          const projectScopedSystem = systemId ? (await business.listProjects(systemId)).some((project) => principal.projects?.has("*") || principal.projects?.has(project.id)) : false;
          if (systemId && !explicitSystemScope(principal, systemId) && !projectScopedSystem) {
            return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该业务系统权限" }, 403);
          }
          if (url.pathname === "/api/web/graph" && url.searchParams.get("scope") === "workarea") {
            const workarea = url.searchParams.get("workarea");
            if (!workarea || !explicitSystemScope(principal, workarea)) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据只能读取已授权生产单元图" }, 403);
          }
        }
      const body = async () => textBody(request);
      const id = (value: string) => decodeURIComponent(value);
      const asyncProjectView = async (project: any) => ({
        ...project,
        sources: (await business.listProjectSources(project.id)).map(publicAsyncProjectSource),
      });
      const webSystemFilter = url.searchParams.get("business_system_id");
      const webProjectFilter = url.searchParams.get("project_id");
      const matchesWebScope = (systemId: unknown, projectId: unknown) =>
        (!webSystemFilter || webSystemFilter === systemId) && (!webProjectFilter || webProjectFilter === projectId);
      const visibleAsyncSystems = async () => {
        const systems = await business.listBusinessSystems();
        if (!principal?.scoped || principal.role === "admin") return systems;
        const projects = await business.listProjects();
        const projectSystems = new Set(projects.filter((project) => principal.projects?.has("*") || principal.projects?.has(project.id)).map((project) => project.businessSystemId).filter((value): value is string => Boolean(value)));
        return systems.filter((system) => explicitSystemScope(principal, system.id) || projectSystems.has(system.id));
      };
      const visibleAsyncProject = async (projectId: string) => {
        const project = await business.getProject(projectId);
        if (!project) return false;
        if (!principal?.scoped || principal.role === "admin") return true;
        return Boolean(principal.projects?.has("*") || principal.projects?.has(project.id) || (project.businessSystemId && explicitSystemScope(principal, project.businessSystemId)));
      };
      const visibleAsyncSystem = async (systemId: string) => {
        const system = await business.getBusinessSystem(systemId);
        if (!system) return false;
        if (!principal?.scoped || principal.role === "admin" || explicitSystemScope(principal, systemId)) return true;
        const projects = await business.listProjects(systemId);
        return projects.some((project) => principal.projects?.has("*") || principal.projects?.has(project.id));
      };
      const hasWholeSystemScope = (systemId: string) => !principal?.scoped || principal.role === "admin" || explicitSystemScope(principal, systemId);
      const systemScope = async (systemId: string) => {
        const projects = await business.listProjects(systemId);
        const visibleProjects = projects.filter((project) => !principal?.scoped || principal.role === "admin" || principal.projects?.has("*") || principal.projects?.has(project.id) || explicitSystemScope(principal, systemId));
        return { whole: hasWholeSystemScope(systemId), projectIds: new Set(visibleProjects.map((project) => project.id)) };
      };
      const webProjects = async () => (await business.listProjects(webSystemFilter || undefined)).filter(project =>
        matchesWebScope(project.businessSystemId, project.id) && (!principal?.scoped || principal.role === "admin"
          || principal.projects?.has("*") || principal.projects?.has(project.id)
          || Boolean(project.businessSystemId && explicitSystemScope(principal, project.businessSystemId))));
      const dashboardRuns = async (systemIds: string[], projectIds: string[]) => {
        const entire = systemIds.filter(id => !webProjectFilter && hasWholeSystemScope(id));
        const restricted = systemIds.filter(id => webProjectFilter || !hasWholeSystemScope(id));
        const counts = new Map<string, number>();
        for (const ids of [entire, restricted]) {
          if (!ids.length) continue;
          const query = runStatusQuery(ids, ids === entire ? undefined : projectIds);
          const rows = await business.db.query<{ status: string; total: number }>(query.sql).all(...query.params);
          for (const row of rows) counts.set(row.status, (counts.get(row.status) ?? 0) + Number(row.total));
        }
        return Object.fromEntries(counts);
      };
      const visibleConversion = (conversion: BusinessConversion, projectIds: Set<string>, whole: boolean) => {
        if (whole) return true;
        const metadata = conversion.metadata ?? {};
        const projectId = typeof metadata.project_id === "string" ? metadata.project_id : typeof metadata.projectId === "string" ? metadata.projectId : undefined;
        return Boolean(projectId && projectIds.has(projectId));
      };
      const roleAllowed = (...roles: AuthRole[]) => !principal?.scoped || principal.role === "admin" || roles.includes(principal.role);
      const roleDenied = (...roles: AuthRole[]) => !roleAllowed(...roles)
        ? response({ code: "FORBIDDEN_ROLE", message: "当前凭据角色不能执行此操作" }, 403)
        : undefined;
      if (principal && (url.pathname === "/api/async/recycle-bin" || url.pathname.startsWith("/api/async/business-systems/"))) {
        const result = await handleRecycleRequest(request, url.pathname, {
          store: business, response, canManage: !mailboxRequest && roleAllowed("foreman"),
          resumeSource: runId => drainFactoryContinuations(business, dispatchers, runId),
          allowed: hasWholeSystemScope, stopRun: cancelRun, reconcile: async () => (await machineWeb).reconcile(),
          trackClaims: !options.dispatchers?.cancelRun, stopTurn: id => dispatchers.cancelForeman?.(id),
        });
        if (result) return result;
      }
      if (url.pathname === "/api/async/factory/links" && method === "GET") {
        const systems = (await visibleAsyncSystems()).filter((system) => !businessSystemHidden(system));
        return response(factoryLinkListing(systems, await business.listFactoryLinks()));
      }
      if ((url.pathname === "/api/async/factory/links" || url.pathname === "/api/async/factory/links/disconnect") && method === "POST") {
        const denied = roleDenied("foreman");
        if (denied) return denied;
        const link = parseFactoryLink(await body());
        if (!link) return response({ code: "FACTORY_LINK_INVALID", message: "连线需要两个有效的生产单元标识" }, 400);
        if (!hasWholeSystemScope(link.sourceSystemId) || !hasWholeSystemScope(link.targetSystemId)) {
          return response({ code: "FORBIDDEN_SCOPE", message: "需要连线两端的完整生产单元权限" }, 403);
        }
        const result = await business.mutateFactoryLink(link, url.pathname === "/api/async/factory/links");
        const { body: payload, status } = factoryLinkResponse(link, result);
        return response(payload, status);
      }
      const uploadPath = /^\/api\/async\/business-bundles\/uploads(?:\/([^/]+)(?:\/([^/]+))?)?$/.exec(url.pathname);
      const archiveCredentials = request.method === "POST" && /^\/api\/async\/business-bundles\/([^/]+)\/credentials$/.exec(url.pathname);
      if (uploadPath || archiveCredentials) {
        if (principal?.role !== "admin") return response({ code: "FORBIDDEN_ROLE", message: "只有管理员可以上传业务包" }, 403);
        const options = { store: business, root: asyncRoot, env, blob: storage.blob, secret: storage.secret, validateGraph: validateAsyncGraph };
        const installed = async (installationId: string) => Boolean(await findBusinessArchiveInstallation(business.db, installationId));
        const install = (file: string, type: "zip" | "tar", id: string, credentials?: ReadonlyMap<string, { value: string; vaultRef: string }>) =>
          type === "zip" ? installBusinessBundleResponse(file, options, id, credentials) : installBusinessPackageResponse(file, options, id, credentials);
        if (archiveCredentials) return handleArchiveCredentials(request, asyncRoot, archiveCredentials[1], storage.secret, install, installed, business.clock);
        return handleArchiveUpload(request, asyncRoot, uploadPath!.slice(1).filter(Boolean), install, business.clock, { vault: storage.secret, isInstalled: installed });
      }
      if (url.pathname === "/api/async/business-bundles/import" && method === "POST") {
        if (principal?.role !== "admin") return response({ code: "FORBIDDEN_ROLE", message: "只有管理员可以导入业务 bundle" }, 403);
        return importBusinessBundleResponse(request, { store: business, root: asyncRoot, env, blob: storage.blob, secret: storage.secret, validateGraph: validateAsyncGraph });
      }
      if (url.pathname === "/api/async/business-bundles/export" && method === "POST") {
        if (principal?.scoped && principal.role !== "admin" && principal.role !== "foreman") return response({ code: "FORBIDDEN_ROLE", message: "当前凭据没有导出业务 bundle 权限" }, 403);
        let input: unknown;
        try { input = await request.json(); } catch { return response({ code: "BUNDLE_TARGETS_INVALID", message: "导出目标须为有效 JSON" }, 400); }
        const rawTargets = input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>).targets : undefined;
        if (!Array.isArray(rawTargets) || !rawTargets.length) return response({ code: "BUNDLE_TARGETS_INVALID", message: "导出目标不能为空" }, 400);
        const allSystems = await business.listBusinessSystems();
        for (const target of rawTargets) {
          const raw = target && typeof target === "object" && !Array.isArray(target) ? target as Record<string, unknown> : undefined;
          const requestedId = typeof raw?.id === "string" ? raw.id : undefined;
          const kind = raw?.kind === "registry_line" ? "registry_line" : "business_system";
          const targetSystem = kind === "registry_line"
            ? allSystems.find((system) => {
                const kernel = system.metadata.kernel && typeof system.metadata.kernel === "object" && !Array.isArray(system.metadata.kernel)
                  ? system.metadata.kernel as Record<string, unknown> : undefined;
                const line = typeof kernel?.line === "string" ? kernel.line : undefined;
                return line === requestedId || line?.replace(/^Line:/i, "") === requestedId?.replace(/^Line:/i, "");
              })
            : allSystems.find((system) => system.id === requestedId);
          if (!requestedId || !targetSystem || !hasWholeSystemScope(targetSystem.id)) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有完整生产单元导出权限" }, 403);
        }
        return exportBusinessBundleResponse(new Request(request.url, { method: "POST", body: JSON.stringify(input), headers: { "content-type": "application/json", accept: request.headers.get("accept") ?? "" }, signal: request.signal }), {
          store: business, root: asyncRoot, env, blob: storage.blob, secret: storage.secret, validateGraph: validateAsyncGraph,
          spawn: options.spawn, acpSpawn: options.acpSpawn, prepareReviewProfile: prepareHarnessImage,
          archiveHarnessProfiles: options.archiveHarnessProfiles, archiveHarnessSecretRef: options.archiveHarnessSecretRef,
        });
      }
      const deploymentSecretDenied = (ref: string) => (mailboxRequest || !roleAllowed()) && isDeploymentVaultReference(ref, storage.secret.kind)
        ? response({ code: "FORBIDDEN_SECRET_NAMESPACE", message: "只有管理员可以管理部署保留的密钥引用" }, 403)
        : undefined;
      const finishSecret=(result:Awaited<ReturnType<typeof submitProjectSecret>>)=>secretSubmissionResponse(result,response,async ids=>{
        const wake=async()=>{
          const committed=await storePromise;
          for(const id of new Set([...ids,...await recoverBusinessResourceWaits(committed)]))dispatch("operator",id,committed,dispatchers);
        };
        if(mailboxTransaction)mailboxTransaction.afterCommit.push(wake);
        else await wake();
      });
      const admissionDenied = async (systemId: string) => {
        const denied = await runAdmissionDenied(business, systemId);
        return denied ? response(denied, 409) : undefined;
      };
      const dispatchControlEffects = async ({ interrupted, dispatchRunIds }: RuntimeControlEffects) => {
        const apply = async () => {
          for (const claim of interrupted) await dispatchers.cancelUnitRun?.(claim);
          for (const runId of new Set(dispatchRunIds)) dispatch("operator", runId, baseStore, dispatchers);
        };
        if (mailboxTransaction) mailboxTransaction.afterCommit.push(apply);
        else await apply();
      };
      const runtimeProcedureError = (error: unknown) => {
        if (error instanceof FactoryError && error.code === "REGISTRY_ROUTE_CHANGED") return response({ code: error.code, message: error.message }, 409);
        if (!(error instanceof Error) || !/^(?:IMPROVEMENT_[A-Z_]+|RUNTIME_[A-Z_]+|PERMISSION_[A-Z_]+|BUSINESS_ACCEPTANCE_REQUIRED)(?::[A-Za-z]+)?$/.test(error.message)) throw error;
        const conflict = /(?:_PENDING|_CONFLICT|_RETRYABLE|_PLANNED|_REQUIRED|_APPLIED)$/.test(error.message);
        return response({ code: error.message, message: error.message }, conflict ? 409 : 400);
      };
      if (method === "GET" && url.pathname === "/api/async/runtime") {
        const denied = roleDenied();
        if (denied) return denied;
        const health = await runtimeHealth();
        return response({ provider: runtime.name, health, dependency: { provider: runtime.name, state: health.available ? "online" : "offline" } });
      }
      if (method === "POST" && url.pathname === "/api/async/runtime/ensure-ready") {
        const denied = roleDenied();
        if (denied) return denied;
        try {
          await ensureRuntime();
          await business.resumeRuntimeRuns();
          await recoverQueuedWork();
          return response({ dependency: { state: "online", provider: runtime.name } });
        } catch (error) {
          return response({ dependency: { state: "offline", provider: runtime.name, message: redactError(error instanceof Error ? error.message : String(error)) } }, 503);
        }
      }
      const visibleTalk = async (message: { metadata: Record<string, unknown> }, fromLogPage = false) => {
        if (message.metadata.foreman_session_id && principal?.role !== "admin") return false;
        const projectId = typeof message.metadata.project_id === "string" ? message.metadata.project_id : undefined;
        const systemId = typeof message.metadata.business_system_id === "string" ? message.metadata.business_system_id
          : webSystemFilter && projectId ? (await (fromLogPage ? eventProject(projectId) : business.getProject(projectId)))?.businessSystemId : undefined;
        if (!matchesWebScope(systemId, projectId)) return false;
        if (!principal?.scoped || principal.role === "admin") return true;
        return projectId ? (fromLogPage ? allowedProject : visibleAsyncProject)(projectId) : Boolean(systemId && hasWholeSystemScope(systemId));
      };
      const visibleForeman = async (envelope: { messageId: string }) => {
        if (!webSystemFilter && !webProjectFilter && (!principal?.scoped || principal.role === "admin")) return true;
        const message = await business.getTalkMessage(envelope.messageId);
        return Boolean(message && await visibleTalk(message));
      };
      const streamingEvents = url.pathname === "/api/async/events" && request.headers.get("accept")?.includes("text/event-stream");
      const owners = new LogOwners();
      const cachedTurnAccess = cacheLogLookup(async (inboxId) => {
        const envelope = owners.turns.has(inboxId) ? owners.turns.get(inboxId) : await business.getForemanMessage(inboxId);
        if (envelope && owners.metadata.has(envelope.messageId)) {
          return visibleTalk({ metadata: owners.metadata.get(envelope.messageId)! }, true);
        }
        return Boolean(envelope && await visibleForeman(envelope));
      });
      const eventProject = cacheLogLookup(async id => owners.projects.has(id) ? owners.projects.get(id) : business.getProject(id));
      const allowedProject = cacheLogLookup(async id => {
        const project = await eventProject(id);
        return Boolean(project && (!principal?.scoped || principal.role === "admin" || principal.projects?.has("*")
          || principal.projects?.has(id) || project.businessSystemId && explicitSystemScope(principal, project.businessSystemId)));
      });
      const visibleEvent = async (event: { type: string; data: unknown }) => {
        if (event.type === "foreman.plan-mode.updated") return !roleDenied("foreman");
        if (faultReviewEvent(event)) {
          if (!webSystemFilter && !webProjectFilter && (!principal?.scoped || principal.role === "admin")) return true;
          const { runId, unitRunId } = faultReviewLocation(event);
          const target = runId && unitRunId ? owners.reviews.has(unitRunId) ? owners.review(runId, unitRunId)
            : await business.db.query<FaultReviewScope>(selectFaultReviewScope).get(runId, unitRunId) : undefined;
          if (!target || !matchesWebScope(target.system_id, target.project_id)) return false;
          return target.project_id ? (streamingEvents ? visibleAsyncProject : allowedProject)(target.project_id) : hasWholeSystemScope(target.system_id);
        }
        if (isFactoryLinkEvent(event.type)) {
          const link = parseFactoryLink(event.data);
          if (!link || webProjectFilter || webSystemFilter && webSystemFilter !== link.sourceSystemId && webSystemFilter !== link.targetSystemId) return false;
          if (!principal?.scoped || principal.role === "admin") return true;
          return await visibleAsyncSystem(link.sourceSystemId) && await visibleAsyncSystem(link.targetSystemId);
        }
        const data = event.data && typeof event.data === "object" && !Array.isArray(event.data) ? event.data as Record<string, unknown> : {};
        if (event.type.startsWith("foreman.message.") || event.type.startsWith("foreman.session.") || event.type === "foreman.mailbox.op"
          || event.type === "foreman.reply.delta" || event.type === "foreman.plan.updated") {
          const inboxId = data.inboxId ?? data.inbox_id ?? data.id;
          if (!streamingEvents && typeof inboxId === "string") return cachedTurnAccess(inboxId);
          const envelope = typeof inboxId === "string" ? await business.getForemanMessage(inboxId) : undefined;
          return Boolean(envelope && await visibleForeman(envelope));
        }
        const metadata = data.metadata && typeof data.metadata === "object" ? data.metadata as Record<string, unknown> : {};
        if (metadata.foreman_session_id && principal?.role !== "admin") return false;
        const projectRef = data.project_id ?? data.projectId ?? metadata.project_id;
        const projectId = typeof projectRef === "string" ? projectRef : undefined;
        const eventSystem = data.business_system_id ?? data.businessSystemId ?? metadata.business_system_id;
        const systemId = typeof eventSystem === "string" ? eventSystem : projectId
          ? (await (streamingEvents ? business.getProject(projectId) : eventProject(projectId)))?.businessSystemId : undefined;
        if (!matchesWebScope(systemId, projectId)) return false;
        if (!principal?.scoped || principal.role === "admin") return true;
        return projectId ? (streamingEvents ? visibleAsyncProject : allowedProject)(projectId) : Boolean(systemId && hasWholeSystemScope(systemId));
      };
      const logBatch = async (limit: number, cursor: number | undefined, forwards: boolean, category: WebLogCategory, firstBatch: boolean) => {
        const candidates = logCandidates(webSystemFilter, webProjectFilter, principal);
        const restricted = webSystemFilter || webProjectFilter || principal?.scoped && principal.role !== "admin";
        if ((business.db.dialect ?? "sqlite") === "sqlite" && (restricted || category !== "all")) {
          const { sql, params } = sqliteLogQuery(candidates, category, limit, cursor, forwards, firstBatch);
          const events = (await business.db.query<LogRow>(sql).all(...params)).map(logEvent);
          const pending = restricted && owners.pending(events);
          if (pending) owners.fill(await business.db.query<OwnerRow>(logOwnerQuery).all(...pending));
          return events;
        }
        return forwards ? business.eventsAfter(cursor, limit) : (await business.recentEvents(limit, cursor)).reverse();
      };
      const eventPage = async (limit: number, after?: number, types?: Set<string>, category: WebLogCategory = "all") => {
        const forwards = after !== undefined;
        let cursor = after;
        const page: Event[] = [];
        for (;;) {
          const batch = await logBatch(limit, cursor, forwards, category, cursor === after);
          for (const event of batch) {
            if (types?.size && !types.has(event.type) || !webLogCategoryMatches(event, category) || !await visibleEvent(event)) continue;
            page.push({ ...event, data: publicForemanEventData(event.type, event.data) });
            if (page.length === limit) return forwards ? page : page.reverse();
          }
          if (batch.length < limit) return forwards ? page : page.reverse();
          cursor = batch.at(-1)?.seq;
        }
      };
      const legacyRun = url.pathname.match(/^\/api\/async\/legacy\/runs\/([^/]+)\/dispatch$/);
      if (legacyRun && method === "POST") {
        const denied = roleDenied();
        if (denied) return denied;
        const submitted = await kernel.dispatchRun(id(legacyRun[1]));
        return response({ run_id: id(legacyRun[1]), submitted_job_ids: submitted });
      }
      const approvalPath = url.pathname.match(/^\/api\/async\/legacy\/approvals(?:\/([^/]+)(?:\/(approve|deny))?)?$/);
      if (approvalPath) {
        const denied = roleDenied();
        if (denied) return denied;
        const [, approvalId, decision] = approvalPath;
        try {
          if (method === "GET" && !decision) {
            if (approvalId) return response(await kernel.approvals.get(id(approvalId)));
            return response({ items: await kernel.approvals.list({ jobId: url.searchParams.get("job_id") ?? undefined }) });
          }
          if (method === "POST" && approvalId && (decision === "approve" || decision === "deny")) {
            const input = await body();
            return response(await kernel.decideApproval(id(approvalId), decision, {
              by: "human:control-plane", reviewer: typeof input.by === "string" ? input.by : undefined,
              note: typeof input.note === "string" ? redactError(input.note) : undefined,
            }));
          }
        } catch (error) {
          if (!(error instanceof FactoryError)) throw error;
          return response({ code: error.code, message: redactError(error.message) }, error.code === "APPROVAL_NOT_FOUND" ? 404 : 409);
        }
      }
      const platformContext = { env, store: business, blob: storage.blob, readSecret: (ref: string) => storage.secret.get(ref), stateProvider: storage.config.state, blobProvider: storage.config.blob, root: asyncRoot, validateGraph: validateAsyncGraph };
      if (url.pathname === "/api/async/platform-backups" && method === "POST") {
        const denied = roleDenied();
        if (denied) return denied;
        const input = await body();
        const name = platformBackupName(input.name);
        if (!name) return response({ error: "name must be a safe platform backup name" }, 400);
        const report = await createPlatformBackup(join(platformBackupRoot, name), platformContext);
        return response(report, 201);
      }
      const platformBackup = url.pathname.match(/^\/api\/async\/platform-backups\/([^/]+)(?:\/(restore))?$/);
      if (platformBackup && !platformBackupName(platformBackup[1])) return response({ error: "platform backup name is invalid" }, 400);
      if (platformBackup && method === "GET" && !platformBackup[2]) {
        return response(await verifyPlatformBackup(join(platformBackupRoot, platformBackup[1])));
      }
      if (platformBackup && method === "POST" && platformBackup[2] === "restore") {
        const denied = roleDenied();
        if (denied) return denied;
        return response(await restorePlatformBackup(join(platformBackupRoot, platformBackup[1]), platformContext));
      }
      const listLimit = (value: string | null, fallback = 50) => {
        const parsed = Number(value ?? fallback);
        return Number.isFinite(parsed) ? Math.max(1, Math.min(200, Math.trunc(parsed))) : fallback;
      };
      if (publicIngress) {
        const routeName = decodeURIComponent(url.pathname.slice("/api/async/in/".length));
        if (!routeName || routeName.includes("/")) return response({ code: "INGRESS_ROUTE_NOT_FOUND" }, 404);
        return await ingress.handle(request, routeName);
      }
      const ingressSystem = url.pathname.match(/^\/api\/async\/business-systems\/([^/]+)\/ingress$/);
      if (ingressSystem && method === "GET") {
        const systemId = id(ingressSystem[1]);
        if (!(await visibleAsyncSystem(systemId))) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该业务系统权限" }, 403);
        const routes = await ingress.listRoutes(systemId);
        const scope = await systemScope(systemId);
        return response({ items: scope.whole ? routes : routes.filter((route) => scope.projectIds.has(route.project_id)) });
      }
      if (ingressSystem && method === "POST") {
        const denied = roleDenied("operator");
        if (denied) return denied;
        const input = await body();
        const projectId = typeof input.project_id === "string" ? input.project_id : typeof input.projectId === "string" ? input.projectId : undefined;
        const project = projectId ? await business.getProject(projectId) : undefined;
         if (!project || project.businessSystemId !== id(ingressSystem[1])) return response({ error: "project_id must belong to the business system" }, 400);
         if (!(await visibleAsyncProject(project.id))) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该项目权限" }, 403);
        const needsAcceptance = await admissionDenied(id(ingressSystem[1]));
        if (needsAcceptance) return needsAcceptance;
        if (typeof input.route !== "string" || typeof input.secret_ref !== "string") return response({ error: "route and secret_ref are required" }, 400);
        if (input.input_port !== undefined && typeof input.input_port !== "string") return response({ error: "input_port must be a string" }, 400);
        try { const safeInteger = (value: unknown, fallback: number) => typeof value === "number" && Number.isSafeInteger(value) ? value : fallback; return response(await ingress.createRoute({ businessSystemId: id(ingressSystem[1]), projectId: project.id, route: input.route, sourceKind: typeof input.source_kind === "string" ? input.source_kind : "external.material", targetLine: typeof input.target_line === "string" ? input.target_line : undefined, inputPort: typeof input.input_port === "string" ? input.input_port : undefined, authKind: input.auth_kind === "hmac-sha256" ? "hmac-sha256" : "bearer", secretRef: input.secret_ref, authHeader: typeof input.auth_header === "string" ? input.auth_header.toLowerCase() : undefined, bodyLimit: safeInteger(input.body_limit, 5 * 1024 * 1024), rateLimit: safeInteger(input.rate_limit, 60), replayWindowSeconds: safeInteger(input.replay_window_seconds, 300), enabled: input.enabled !== false }), 201); }
        catch (error) { return response({ error: error instanceof Error ? error.message : "ingress route is invalid" }, 400); }
      }
      const ingressRequests = url.pathname.match(/^\/api\/async\/business-systems\/([^/]+)\/ingress\/requests$/);
      if (ingressRequests && method === "GET") {
        const systemId = id(ingressRequests[1]);
        if (!(await visibleAsyncSystem(systemId))) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该业务系统权限" }, 403);
        const items = await ingress.list(systemId, listLimit(url.searchParams.get("limit")));
        const scope = await systemScope(systemId);
        return response({ items: scope.whole ? items : items.filter((item) => scope.projectIds.has(item.projectId)) });
      }
      const ingressRequest = url.pathname.match(/^\/api\/async\/ingress\/([^/]+)(?:\/(retry|cancel))?$/);
      if (ingressRequest && method === "GET" && !ingressRequest[2]) {
        const item = await ingress.get(id(ingressRequest[1]));
        if (item && !(await visibleAsyncProject(item.projectId))) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该项目权限" }, 403);
        return item ? response(item) : response({ error: "ingress request was not found" }, 404);
      }
      if (ingressRequest && method === "POST" && ingressRequest[2]) {
        const denied = roleDenied("operator");
        if (denied) return denied;
        const existing = await ingress.get(id(ingressRequest[1]));
        if (existing && !(await visibleAsyncProject(existing.projectId))) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该项目权限" }, 403);
        if (existing && (existing.runId || ingressRequest[2] === "retry") && !hasWholeSystemScope(existing.businessSystemId)) {
          return response({ code: "FORBIDDEN_SCOPE", message: "只有业务系统范围凭据可以控制入站触发的运行" }, 403);
        }
        const item = ingressRequest[2] === "retry" ? await ingress.retry(id(ingressRequest[1])) : await ingress.cancel(id(ingressRequest[1]));
        return item ? response(item) : response({ error: "ingress request was not found" }, 404);
      }
      const deliveryCollection = url.pathname.match(/^\/api\/async\/business-systems\/([^/]+)\/delivery-webhooks$/);
      const asyncSystemDeliveries = url.pathname.match(/^\/api\/(?:async|v1)\/business-systems\/([^/]+)\/deliveries$/);
      if (asyncSystemDeliveries && method === "GET") {
        const systemId = id(asyncSystemDeliveries[1]);
        if (!await business.getBusinessSystem(systemId)) return response({ error: "business system was not found" }, 404);
        if (!(await visibleAsyncSystem(systemId))) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该业务系统权限" }, 403);
        const scope = await systemScope(systemId);
        const items = await deliveries.listSystemDeliveries(systemId, 100, scope.whole ? undefined : scope.projectIds);
        return response(scope.whole ? items : items.filter((item) => item.projectId && scope.projectIds.has(item.projectId)));
      }
      if (deliveryCollection && method === "GET") {
        const systemId = id(deliveryCollection[1]);
        if (!(await visibleAsyncSystem(systemId))) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该业务系统权限" }, 403);
        const items = await deliveries.list(systemId);
        const scope = await systemScope(systemId);
        return response({ items: scope.whole ? items : items.filter((item) => item.projectId && scope.projectIds.has(item.projectId)) });
      }
      if (deliveryCollection && method === "POST") {
        const denied = roleDenied("operator");
        if (denied) return denied;
        const systemId = id(deliveryCollection[1]);
        const input = await body();
        const projectId = typeof input.project_id === "string" ? input.project_id : undefined;
        if (!hasWholeSystemScope(systemId) && (!projectId || !(await visibleAsyncProject(projectId)))) return response({ code: "FORBIDDEN_SCOPE", message: "project-only 凭据只能操作自己的项目" }, 403);
        if (projectId) {
          const project = await business.getProject(projectId);
          if (!project || project.businessSystemId !== systemId) return response({ error: "project_id must belong to the business system" }, 400);
        }
        const needsAcceptance = await admissionDenied(systemId);
        if (needsAcceptance) return needsAcceptance;
        const numberOrUndefined = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : undefined;
        try {
          return response(await deliveries.create({
            businessSystemId: systemId, projectId, targetUrl: String(input.target_url ?? ""),
            eventTypes: Array.isArray(input.event_types) ? input.event_types.filter((value): value is string => typeof value === "string") : [],
            secretRef: String(input.secret_ref ?? ""), authKind: input.auth_kind === "bearer" ? "bearer" : "hmac-sha256",
            maxAttempts: numberOrUndefined(input.max_attempts), backoffSeconds: numberOrUndefined(input.backoff_seconds), timeoutSeconds: numberOrUndefined(input.timeout_seconds),
          }), 201);
        } catch (error) {
          return response({ code: "DELIVERY_WEBHOOK_INVALID", message: error instanceof Error ? error.message : "invalid delivery webhook" }, 400);
        }
      }
      const deliveryWebhook = url.pathname.match(/^\/api\/async\/delivery-webhooks\/([^/]+)$/);
      if (deliveryWebhook && (method === "PATCH" || method === "DELETE")) {
        const denied = roleDenied("operator");
        if (denied) return denied;
        const subscriptionId = id(deliveryWebhook[1]);
        const subscription = await deliveries.get(subscriptionId);
        if (!subscription) return response({ error: "delivery webhook was not found" }, 404);
        if (!hasWholeSystemScope(subscription.businessSystemId) && (!subscription.projectId || !(await visibleAsyncProject(subscription.projectId)))) return response({ code: "FORBIDDEN_SCOPE", message: "project-only 凭据只能操作自己的项目" }, 403);
        if (method === "DELETE") return response({ deleted: await deliveries.remove(subscriptionId) });
        const input = await body();
        if (input.enabled === true) {
          const needsAcceptance = await admissionDenied(subscription.businessSystemId);
          if (needsAcceptance) return needsAcceptance;
        }
        return response((await deliveries.update(subscriptionId, input)) ?? { error: "delivery webhook was not found" }, 200);
      }
      const deliveryPath = url.pathname.match(/^\/api\/async\/deliveries\/([^/]+)(?:\/(retry|cancel))?$/);
      if (deliveryPath && method === "GET" && !deliveryPath[2]) { const item = await deliveries.getDelivery(id(deliveryPath[1])); const subscription = item ? await deliveries.get(item.subscriptionId) : undefined; if (subscription && !hasWholeSystemScope(subscription.businessSystemId) && (!subscription.projectId || !(await visibleAsyncProject(subscription.projectId)))) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该项目权限" }, 403); return response(item ?? { error: "delivery was not found" }, item ? 200 : 404); }
      if (deliveryPath && method === "POST" && deliveryPath[2]) { const denied = roleDenied("operator"); if (denied) return denied; const existing = await deliveries.getDelivery(id(deliveryPath[1])); const subscription = existing ? await deliveries.get(existing.subscriptionId) : undefined; if (subscription && !hasWholeSystemScope(subscription.businessSystemId) && (!subscription.projectId || !(await visibleAsyncProject(subscription.projectId)))) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该项目权限" }, 403); const item = deliveryPath[2] === "retry" ? await deliveries.retry(id(deliveryPath[1])) : await deliveries.cancel(id(deliveryPath[1])); return item ? response(item, deliveryPath[2] === "retry" ? 202 : 200) : response({ error: "delivery was not found" }, 404); }
      const assetView = (artifact: Artifact, businessSystemId?: string) => ({
        id: artifact.id, business_system_id: businessSystemId, type: artifact.kind, record_type: artifact.recordType,
        project_id: artifact.projectId, has_content: hasAssetContent(artifact),
        ref: artifact.ref, title: artifact.title, description: artifact.description, summary: artifact.summary,
        purpose: artifact.purpose, status: artifact.status, files: (artifact.files ?? []).map((file) => {
          const digest = typeof file.ref === "string" && /sha256:[0-9a-f]{64}$/.exec(file.ref)?.[0];
          return digest ? { ...file, download: `/api/v1/projects/${encodeURIComponent(artifact.projectId)}/artifacts/${encodeURIComponent(artifact.id)}/files/${digest}` } : file;
        }), inputs: artifact.inputs ?? [],
        outputs: artifact.outputs ?? [], lineage: artifact.lineage ?? [], sealed: artifact.status === "sealed", expired: false,
        created_at: artifact.createdAt, producer: artifact.producer, source: artifact.producer || typeof artifact.metadata.run_id === "string" ? {
          node: artifact.producer?.machine ?? artifact.producer?.operator,
          run: typeof artifact.metadata.run_id === "string" ? artifact.metadata.run_id : artifact.producer?.runId,
        } : null,
      });
      const graphFor = async (systemId?: string, factorySystems?: ReadonlySet<string>) => {
        const position = (index: number, authored?: unknown) => {
          const value = authored as { x?: unknown; y?: unknown } | undefined;
          return typeof value?.x === "number" && Number.isFinite(value.x) && typeof value.y === "number" && Number.isFinite(value.y)
            ? { x: value.x, y: value.y } : { x: 60 + (index % 3) * 250, y: 60 + Math.floor(index / 3) * 150 };
        };
        if (!systemId) {
          const [allSystems, rows, links] = await Promise.all([
            business.listBusinessSystems(),
            business.db.query<FactoryWorkareaCountRow>(factoryWorkareaCountsQuery(business.db.dialect)).all(),
            business.listFactoryLinks(),
          ]);
          const counts = factoryWorkareaCounts(rows, (id, projectId) => (!webProjectFilter || projectId === webProjectFilter)
            && (hasWholeSystemScope(id) || Boolean(projectId && (principal?.projects?.has("*") || principal?.projects?.has(projectId)))));
          const systems = allSystems.filter((system) => !businessSystemHidden(system));
          const nodes = systems.map((item, index) => ({ id: item.id, type: "workarea", group: "factory", label: item.name, status: item.status === "active" ? "ready" : item.status,
            metadata: { ...(counts.get(item.id) ?? { active: 0, project_count: 0 }), ...(item.status !== "active" ? { workarea_status: item.status } : {}),
              can_delete: roleAllowed("foreman") && hasWholeSystemScope(item.id) }, position: position(index, item.metadata.position) }))
            .filter((node) => !factorySystems || factorySystems.has(node.id));
          const edges = factoryLinkEdges(links, new Set(nodes.map((node) => node.id)));
          return { scope: "factory", id: "factory", title: "Factory", nodes, edges };
        }
        const system = await business.getBusinessSystem(systemId);
        if (!system) return undefined;
        const units = await business.listBusinessUnits(systemId);
        const architecture = readBusinessArchitecture(system);
        const scope = await systemScope(systemId);
        const visibleUnits = scope.whole ? units : units.filter((unit) => Boolean(unit.projectId && scope.projectIds.has(unit.projectId)));
        const visibleUnitIds = scope.whole ? undefined : new Set(visibleUnits.map((unit) => unit.id));
        if (architecture) {
          const visibleArchitecture = visibleBusinessArchitecture(architecture, scope.whole ? undefined : visibleUnitIds);
          const validation = validateBusinessArchitecture(visibleArchitecture, visibleUnits);
          const profiles = bindingProfiles(await business.listHarnessProfiles());
          const operatorById = new Map(units.filter((unit) => unit.kind === "operator").map((unit) => [unit.id, unit]));
          const canonical = architectureGraph(visibleArchitecture);
          const nodes = canonical.nodes.map((node, index) => {
            const unit = operatorById.get(String(node.id));
            const machine = validation.machineReadiness[index];
            return { ...node, group: system.id, position: position(index),
              status: !unit || unit.status === "ready" && !machine.ready ? "blocked" : unit.status === "pending" ? "waiting" : unit.status,
              metadata: { productionUnitId: node.productionUnitId, stageKey: node.stageKey, primaryMachineId: node.primaryMachineId, visibility: { hidden: businessSystemHidden(system), hiddenReason: system.metadata.hiddenReason ?? (businessSystemHidden(system) ? "system-control" : undefined) } },
              ...(unit ? { operatorBinding: operatorBindingView(unit, profiles) } : {}) };
          });
          return { scope: "workarea", id: system.id, title: system.name, nodes, edges: canonical.edges, metadata: {
            ...packageProjection(system),
            productionArchitecture: visibleArchitecture, productionUnitCount: visibleArchitecture.units.length,
            ...(url.pathname === "/api/web/graph" && { productionView: await webProductionView(business.db, visibleArchitecture, visibleUnits, validation) }),
            canonicalProductionUnitCount: architecture.units.length,
            visibility: { hidden: businessSystemHidden(system), hiddenReason: system.metadata.hiddenReason ?? (businessSystemHidden(system) ? "system-control" : undefined) },
            architectureWarnings: validation.warnings, ...(typeof system.metadata.graphReleaseId === "string" ? { graphReleaseId: system.metadata.graphReleaseId } : {}),
            inputParameters: businessRunParameters(visibleArchitecture),
          } };
        }
        const authored = system.metadata.graph && typeof system.metadata.graph === "object" ? system.metadata.graph as Record<string, unknown> : {};
        const unitById = new Map(units.map((unit) => [unit.id, unit]));
        const profiles = bindingProfiles(await business.listHarnessProfiles());
        const authoredNodes = Array.isArray(authored.nodes) ? authored.nodes : units.map((unit) => ({ id: unit.id }));
        const nodes = authoredNodes.flatMap((node: any, index) => {
          const unit = node && unitById.get(String(node.id));
          if (!unit) return [];
          return [{ id: unit.id, type: unit.kind, group: systemId, label: String(node.label ?? unit.name), status: unit.status,
            position: position(index, node.position ?? unit.metadata.position), metadata: { ...unit.metadata, ...(node.metadata ?? {}) },
            ...(unit.kind === "operator" ? { operatorBinding: operatorBindingView(unit, profiles) } : {}) }];
        });
        const edges = Array.isArray(authored.edges) ? authored.edges.filter((edge) => edge && typeof edge === "object").map((edge: any, index) => ({ id: String(edge.id ?? `${edge.source}-${edge.target}-${index}`), source: String(edge.source), target: String(edge.target), kind: String(edge.kind ?? "material"), status: edge.status, condition: edge.condition, metadata: edge.metadata })) : [];
        const inputParameters = businessRunParameters(authored);
        const metadata = {
          ...packageProjection(system),
          ...(system.status !== "active" ? { workarea_status: system.status } : {}),
          visibility: { hidden: businessSystemHidden(system), hiddenReason: system.metadata.hiddenReason ?? (businessSystemHidden(system) ? "system-control" : undefined) },
          actualProductionUnitCount: 0,
          ...(typeof system.metadata.graphReleaseId === "string" ? { graphReleaseId: system.metadata.graphReleaseId } : {}),
          ...(inputParameters.length ? { inputParameters } : {}),
        };
        return { scope: "workarea", id: system.id, title: system.name, nodes, edges, ...(Object.keys(metadata).length ? { metadata } : {}) };
      };
      const webBootstrap = async (assetLimit = 50) => {
        const eventCursor = await business.latestEventSequence();
        const allSystems = await visibleAsyncSystems();
        const systems = allSystems.filter((system) => !webSystemFilter || system.id === webSystemFilter);
        const selectedProjects = await webProjects();
        const visibleProjectIds = new Set(selectedProjects.map(project => project.id));
        const systemIds = new Set(systems.map(system => system.id));
        const assetProjects = selectedProjects.filter(project => project.businessSystemId && systemIds.has(project.businessSystemId));
        const [assets, recentTalk, events, recentSignals, profiles, secrets, inbox, humanActionCards, runStatus] = await Promise.all([
          business.projectAssetWindow(assetProjects.map(project => project.id), assetLimit),
          business.listTalkMessages(80, { excludeCancelled: true }).then(async (items) => (await Promise.all(items.map(async (item) => await visibleTalk(item) ? item : undefined)))
            .filter((item): item is NonNullable<typeof item> => Boolean(item))),
          eventPage(100),
          business.listOperatorSignals().then((items) => items.filter((item) => matchesWebScope(item.businessSystemId, item.projectId)
            && (hasWholeSystemScope(String(item.businessSystemId)) || typeof item.projectId === "string" && visibleProjectIds.has(item.projectId)))),
          business.listHarnessProfiles(), business.listSecretRequests().then((items) => items.filter((item) => visibleProjectIds.has(item.projectId))),
          business.listForemanInbox(80).then(async (items) => (await Promise.all(items.map(async (item) => await visibleForeman(item) ? item : undefined))).filter((item): item is NonNullable<typeof item> => Boolean(item))),
          business.listWorkbenchCards(principal?.role !== "admin").then((items) => items.filter((item) => !item.businessSystemId || systems.some((system) => system.id === item.businessSystemId) && (!item.projectId || visibleProjectIds.has(item.projectId)))),
          dashboardRuns([...systemIds], [...visibleProjectIds]),
        ]);
        const { signals, exceptions } = await operatorAttention(business.db, recentSignals, Number(runStatus.failed ?? 0));
        const projectedProfiles = await Promise.all(profiles.map((profile) => projectAsyncHarnessProfile(profile, business, (ref) => storage.secret.get(ref))));
        const foremanProfile = projectedProfiles.find((profile) => profile.role === "foreman");
        const completeTalk = await restoreForemanTalkSources(business.db, recentTalk, visibleTalk);
        const [talk, turns] = await Promise.all([
          projectForemanTalkSources(business.db, completeTalk),
          business.listForemanTurns(completeTalk.map(({ id }) => id)),
        ]);
        const projectedInbox = [...new Map([...inbox, ...turns].map(item => [item.id, item])).values()]
          .map(item => ({ ...item, cancellable: item.status === "queued" || item.status === "claimed" }));
        const allowedSystems = new Set(allSystems.map((system) => system.id));
        const factory = (await graphFor(undefined, allowedSystems)) ?? { scope: "factory", id: "factory", title: "Factory", nodes: [], edges: [] };
        const [improvements, revisions, controls, providerHealth] = await Promise.all([
          Promise.all(systems.map(async (system) => (await business.listImprovements(system.id)).filter((item) =>
            matchesWebScope(system.id, item.projectId) && (hasWholeSystemScope(system.id) || Boolean(item.projectId && visibleProjectIds.has(item.projectId)))))).then((groups) => groups.flat()),
          Promise.all(systems.filter((system) => !webProjectFilter && hasWholeSystemScope(system.id)).map((system) => business.listRevisions(system.id))).then((groups) => groups.flat()),
          Promise.all(systems.filter((system) => !webProjectFilter && hasWholeSystemScope(system.id)).map((system) => business.listControls(system.id))).then((groups) => groups.flat()),
          runtimeHealth().then((result) => result.available, () => false),
        ]);
        const storedConstitution = await business.getPlatformRecord(constitutionActiveKey);
        const activeConstitution = await describedConstitution(business.db, constitutionView(asyncRoot, storedConstitution));
        const constitution = asyncConstitutionProjection(asyncRoot, webConstitution(activeConstitution));
        const storedPlatform = await business.getPlatformRecord("platform_settings");
        const platformSettings = mergePlatformSettings(defaultPlatformSettings(env), stripRemovedPlatformSettings(storedPlatform?.value), storedPlatform?.updatedAt);
        const webSecrets = secrets.map(secret => ({
          ...secret, key: secret.name, configured: secretRequestState(secret).configured,
          request: { id: secret.id, project_id: secret.projectId, status: secret.status, purpose: secret.metadata.purpose, scope: secret.metadata.scope },
        }));
        const pendingActions = selectPendingActions(humanActionCards, webSecrets).count;
        const hiddenWorkareas = systems.filter((system) => businessSystemHidden(system))
          .map((system) => ({ id: system.id, name: system.name, description: system.description, status: system.status, hidden: true }));
        const dashboard = {
          observedAt: business.timestamp(),
          running: countRunningFactoryWorkstations(factory.nodes.map((node) => ({
            metadata: { active: typeof (node as { metadata?: { active?: unknown } }).metadata?.active === "number"
              ? (node as { metadata: { active: number } }).metadata.active : 0 },
          }))),
          completed: Number(runStatus.completed ?? 0),
          workareas: systems.length,
          exceptions,
          pendingActions,
          routes: { running: { page: "compose", filter: "running" }, completed: { page: "assets" }, workareas: { page: "compose" }, exceptions: { page: "logs", filter: "exception" } },
        };
        const { total: assetTotal, olderCursor: assetOlderCursor } = assets;
        const assetWindow = assets.records.map(({ artifact, systemId }) => assetView(artifact, systemId));
        return {
          version: "async-bun/1", a2aAdmin: principal?.role === "admin" && !mailboxRequest, eventCursor, pendingForemanReplies: {}, foremanTurns: projectedInbox, foremanPlans: await business.listForemanPlans(projectedInbox.map(({ id }) => id)),
          languagePreferences: { uiLocale: platformSettings.uiLocale, promptLocale: platformSettings.promptLocale, canManage: roleAllowed() },
          businessPackages: {
            import: roleAllowed(),
            export: systems.filter(({ id }) => hasWholeSystemScope(id)).map(({ id }) => id),
            accept: roleAllowed("foreman") ? systems.filter(({ id }) => hasWholeSystemScope(id)).map(({ id }) => id) : [],
          },
          connection: { state: "connected" }, status: { at: business.timestamp(), runs: runStatus }, dashboard, graph: { factory }, assets: assetWindow,
          hidden_workareas: hiddenWorkareas,
          assetTotal, assetOlderCursor, logs: events.slice(-50).map((event) => ({ id: event.id, seq: event.seq, kind: event.type, at: event.createdAt, data: event.data })), talk,
          improvements, runtime_revisions: revisions, runtime_controls: controls, human_action_cards: humanActionCards,
          harnesses: harnessCatalog(profiles, platformSettings),
          harness_profiles: projectedProfiles, dependencies: {
            harnesses: harnessCatalog(profiles, platformSettings),
            podman: { name: "podman", state: runtime.name === "podman" ? providerHealth ? "online" : "offline" : "inactive", message: runtime.name === "podman" ? undefined : runtime.name === "local" ? "当前使用本机" : "当前使用 Kiri" },
            kiri: { name: "kiri", state: runtime.name === "kiri" ? providerHealth ? "online" : "offline" : "inactive", message: runtime.name === "kiri" ? undefined : runtime.name === "local" ? "当前使用本机" : "当前使用 Podman" },
            [runtime.name]: { name: runtime.name, provider: runtime.name, state: providerHealth ? "online" : "offline", ...(runtime.name === "local" && { version: Bun.version, message: providerHealth ? "本机运行时在线" : "本机运行时不可用" }) },
            storage: { mode: storage.config.mode, state: await storage.state.status(), blob: storage.blob.status(), secret: storage.secret.status(), kms: storage.kms.status() },
          },
          foreman: { planMode: await business.getForemanPlanMode(), configured: Boolean(foremanProfile), setup_required: !foremanProfile, runtime: String(foremanProfile?.runtime ?? "") || null, model: String(foremanProfile?.model ?? "") || null, mode: String(foremanProfile?.mode ?? "") || null, runtime_provider: runtime.name, profile: foremanProfile ?? null }, secrets: webSecrets, platform_settings: platformSettings, trusted_foreman_image: trustedForemanImageProjection(), constitution, operator_signals: signals,
        };
      };
      if (url.pathname === "/api/web/bootstrap" && method === "GET") {
        const limit = url.searchParams.get("assetLimit") ?? "50";
        if (!/^(?:[1-9][0-9]?|100)$/.test(limit)) return response({ error: "invalid asset page limit" }, 400);
        return response(await webBootstrap(Number(limit)));
      }
      if (url.pathname === "/api/web/graph" && method === "GET") {
        const scope = url.searchParams.get("scope") ?? "factory";
        const workarea = url.searchParams.get("workarea");
        if (scope !== "factory" && scope !== "workarea") return response({ code: "INVALID_GRAPH_SCOPE", message: "scope 必须是 factory 或 workarea" }, 400);
        if (scope === "factory" && workarea) return response({ code: "INVALID_GRAPH_SCOPE", message: "factory 图不能指定 workarea" }, 400);
        if (scope === "workarea" && !workarea) return response({ code: "WORKAREA_REQUIRED", message: "workarea 图需要业务系统标识" }, 400);
        const factorySystems = scope === "factory" && principal?.scoped && principal.role !== "admin"
          ? new Set((await visibleAsyncSystems()).map((system) => system.id)) : undefined;
        const graph = await graphFor(workarea ?? undefined, factorySystems);
        if (!graph) return response({ error: "workarea was not found" }, 404);
        return response(graph);
      }
      if (url.pathname === "/api/web/mentions" && method === "GET") {
        const scope = url.searchParams.get("scope") ?? "factory";
        if (scope !== "factory" && scope !== "workarea") return response({ code: "INVALID_MENTION_SCOPE", message: "scope 必须是 factory 或 workarea" }, 400);
        const workarea = url.searchParams.get("workarea");
        if (scope === "workarea" && !workarea) return response({ code: "WORKAREA_REQUIRED", message: "workarea 引用需要业务系统标识" }, 400);
        if (workarea && !(await visibleAsyncSystem(workarea))) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该业务系统权限" }, 403);
        const bootstrap = await webBootstrap();
        const graph = scope === "workarea"
          ? await graphFor(workarea ?? undefined)
          : bootstrap.graph.factory;
        if (!graph) return response({ code: "WORKAREA_NOT_FOUND", message: "生产单元不存在" }, 404);
        return response(buildWebMentionTree({ graph, assets: bootstrap.assets, logs: bootstrap.logs, query: url.searchParams.get("q") ?? "" }));
      }
      if (url.pathname === "/api/web/foreman/timeline" && method === "GET") {
        const query = readForemanTimelineQuery(url);
        if (!query) return response({ error: "invalid Foreman timeline query" }, 400);
        return response(await readForemanTimeline(business.db, query, metadata => {
          if (!webSystemFilter && !webProjectFilter && (!principal?.scoped || principal.role === "admin")) return true;
          return metadata ? visibleTalk({ metadata }) : false;
        }));
      }
      if (url.pathname === "/api/web/talk" && method === "GET") {
        const messages = await business.listTalkMessages(listLimit(url.searchParams.get("limit"), 80), { excludeCancelled: true });
        const visibleMessages = (await Promise.all(messages.map(async (item) => await visibleTalk(item) ? item : undefined)))
          .filter((item): item is NonNullable<typeof item> => Boolean(item));
        const completeTalk = await restoreForemanTalkSources(business.db, visibleMessages, visibleTalk, false);
        return response(await projectForemanTalkSources(business.db, completeTalk));
      }
      if (url.pathname === "/api/web/talk" && method === "POST") {
        const denied = roleDenied("foreman", "operator");
        if (denied) return denied;
        const talk = await readWebTalk(request);
        if (talk instanceof Response) return talk;
        const { input, files } = talk;
        if (typeof input.text !== "string" || !input.text.trim() && !files.length) return response({ error: "text is required" }, 400);
        const feedback = typeof input.feedback === "string" && input.feedback.trim() ? input.feedback.trim() : undefined;
        const businessSystemId = typeof input.business_system_id === "string" ? input.business_system_id : undefined;
        const projectId = typeof input.project_id === "string" ? input.project_id : undefined;
        if (projectId) {
          const project = await business.getProject(projectId);
          if (!project || project.businessSystemId !== businessSystemId) return response({ code: "PROJECT_SYSTEM_MISMATCH", message: "project_id must belong to business_system_id" }, 400);
          if (!(await visibleAsyncProject(projectId))) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该项目权限" }, 403);
        }
        const appendToInboxId = typeof input.append_to_inbox_id === "string" && input.append_to_inbox_id.trim() ? input.append_to_inbox_id.trim() : undefined;
        const rejected = await checkConversationTarget(business, principal?.role === "admin" && !mailboxRequest,
          input.foreman_session_id, businessSystemId, projectId, appendToInboxId);
        if (rejected) return rejected;
        if (appendToInboxId) {
          const target = await business.getForemanMessage(appendToInboxId);
          if (!target) return response({ code: "FOREMAN_SESSION_NOT_FOUND", message: "目标厂长会话不存在" }, 404);
          if (target.status === "cancelled") {
            return response({ code: "FOREMAN_SESSION_NOT_AVAILABLE", message: "已取消的厂长会话不能继续附加对话" }, 409);
          }
          const targetMessage = await business.getTalkMessage(target.messageId);
          const targetMetadata = targetMessage?.metadata ?? {};
          const targetSystemId = typeof targetMetadata.business_system_id === "string" ? targetMetadata.business_system_id : undefined;
          const targetProjectId = typeof targetMetadata.project_id === "string" ? targetMetadata.project_id : undefined;
          if ((businessSystemId && targetSystemId !== businessSystemId) || (projectId && targetProjectId !== projectId)) {
            return response({ code: "SCOPE_INVALID", message: "附加会话不属于当前范围" }, 400);
          }
          if (targetProjectId ? !(await visibleAsyncProject(targetProjectId))
            : targetSystemId ? !hasWholeSystemScope(targetSystemId) : principal?.scoped && principal.role !== "admin") {
            return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该会话权限" }, 403);
          }
        }
        if (principal?.scoped && principal.role !== "admin" && !explicitSystemScope(principal, businessSystemId ?? "")) {
          if (!businessSystemId || !projectId) return response({ code: "FORBIDDEN_SCOPE", message: "project-only 凭据必须指定自己的项目" }, 403);
        }
        if (files.length && businessSystemId && !(await visibleAsyncSystem(businessSystemId))) {
          return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该业务系统权限" }, 403);
        }
        const upload = await saveTalkFiles(files, input.text.trim(), storage.blob);
        if (upload instanceof Response) return upload;
        const references = Array.isArray(input.references)
          ? input.references
            .filter((item: unknown): item is Record<string, unknown> => Boolean(item && typeof item === "object" && !Array.isArray(item)))
            .slice(0, 16)
          : undefined;
        const metadata = {
          ...(input.foreman_session_id !== undefined ? { foreman_session_id: input.foreman_session_id } : {}),
          ...(businessSystemId ? { business_system_id: businessSystemId } : {}),
          ...(projectId ? { project_id: projectId } : {}),
          ...(feedback ? { feedback, artifact_refs: Array.isArray(input.artifact_refs) ? input.artifact_refs : [] } : {}),
          ...(appendToInboxId ? { append_to_inbox_id: appendToInboxId } : {}),
          ...(references?.length ? { references } : {}),
        };
        if (appendToInboxId) {
          const append = (await dispatchersPromise).appendForeman;
          if (!append) return response({ code: "FOREMAN_SESSION_NOT_AVAILABLE", message: "目标厂长会话当前不能附加对话" }, 409);
          const appended = await append(appendToInboxId, upload.text, metadata, business, upload.digest);
          if (!appended) return response({ code: "FOREMAN_SESSION_NOT_AVAILABLE", message: "目标厂长会话当前不能附加对话" }, 409);
          const foremanProfile = (await business.listHarnessProfiles()).find((profile) => profile.role === "foreman");
          return response({ state: foremanProfile ? "accepted" : "waiting_foreman", setup_required: !foremanProfile, message: appended.message,
            foremanTurn: { id: appended.envelope.id, messageId: appended.message.id, status: appended.envelope.status, cancellable: appended.envelope.status === "queued", queuedAt: appended.envelope.queuedAt, businessStatus: appended.envelope.businessStatus } }, 202);
        }
        const queued = await business.enqueueForemanTalk({ body: upload.text, role: "user", metadata }, feedback && businessSystemId ? {
          businessSystemId,
          projectId,
          sourceRunId: typeof input.run_id === "string" ? input.run_id : undefined,
          artifactRefs: Array.isArray(input.artifact_refs) ? input.artifact_refs.filter((value): value is string => typeof value === "string") : [],
          materialRefs: Array.isArray(input.material_refs) ? input.material_refs.filter((value): value is string => typeof value === "string") : [],
          feedback,
        } : undefined, true, upload.digest);
        const foremanProfile = (await business.listHarnessProfiles()).find((profile) => profile.role === "foreman");
        if (!foremanProfile && foremanUnavailableGraceSeconds() === 0) await business.ensureForemanUnavailableCard(queued.envelope.id, 0);
        dispatch("foreman", queued.envelope.id, business, dispatchers);
        return response({ state: foremanProfile ? "accepted" : "waiting_foreman", setup_required: !foremanProfile, message: queued.message, foremanTurn: { id: queued.envelope.id, messageId: queued.message.id, status: "queued", cancellable: true, queuedAt: queued.envelope.queuedAt, businessStatus: queued.envelope.businessStatus } }, 202);
      }
      if (url.pathname === "/api/web/logs" && method === "GET") {
        const since = url.searchParams.get("since");
        const limit = listLimit(url.searchParams.get("limit"), 50);
        const cursor = Number(since ?? 0);
        if (!Number.isSafeInteger(cursor) || cursor < 0) return response({ error: "invalid event cursor" }, 400);
        const events = await eventPage(limit, since === null ? undefined : cursor);
        return response(events.map((event) => ({ id: event.id, seq: event.seq, kind: event.type, at: event.createdAt, data: event.data })));
      }
      if (url.pathname === "/api/web/logs/page" && method === "GET") {
        const limit = listLimit(url.searchParams.get("limit"), 50);
        const token = url.searchParams.get("cursor");
        const direction = url.searchParams.get("direction") ?? "older";
        const category = url.searchParams.get("category") ?? "all";
        const cursor = token === null ? undefined : /^\d+$/.test(token) ? Number(token) : undefined;
        if ((token !== null && cursor === undefined) || direction !== "older" || !isWebLogCategory(category)) {
          return response({ code: "INVALID_CURSOR", message: "日志分页参数无效" }, 400);
        }
        const items: Event[] = [];
        const batchSize = Math.max(limit + 1, 100);
        let before = cursor;
        while (items.length <= limit) {
          const batch = (await logBatch(batchSize, before, false, category, before === cursor)).reverse();
          if (!batch.length) break;
          const matching: Event[] = [];
          for (const event of batch) if (webLogCategoryMatches(event, category) && await visibleEvent(event)) matching.push(event);
          items.unshift(...matching);
          if (batch.length < batchSize) break;
          before = batch[0]?.seq;
        }
        const page = items.slice(-limit);
        const first = page[0];
        const olderCursor = first && items.length > limit
          ? String(first.seq)
          : null;
        return response({
          items: page.map((event) => {
            const review = faultReviewEvent(event);
            return { id: event.id, exception: !review && isExceptionEvent(event), seq: event.seq, kind: event.type,
              at: event.createdAt, data: publicForemanEventData(event.type, event.data), ...(review && { review }) };
          }),
          olderCursor,
          newerCursor: null,
        });
      }
      const assetContent = url.pathname.match(/^\/api\/web\/assets\/([^/]+)\/content$/);
      if (assetContent && method === "GET") {
        if (webProjectFilter === "" || webSystemFilter === "") return response({ code: "INVALID_SCOPE", message: "业务范围标识不能为空" }, 400);
        if (webSystemFilter && !(await visibleAsyncSystem(webSystemFilter))) return response({ code: "FORBIDDEN_SCOPE", message: "无法读取该业务系统" }, 403);
        if (webProjectFilter && !(await visibleAsyncProject(webProjectFilter))) return response({ code: "FORBIDDEN_SCOPE", message: "无法读取该项目" }, 403);
        if (webSystemFilter && webProjectFilter && (await business.getProject(webProjectFilter))?.businessSystemId !== webSystemFilter)
          return response({ code: "PROJECT_SYSTEM_MISMATCH", message: "项目不属于该业务系统" }, 400);
        let assetId: string;
        try { assetId = id(assetContent[1]); } catch { return response({ error: "invalid asset id" }, 400); }
        const record = await business.webAssetById(assetId);
        if (!record || !matchesWebScope(record.systemId, record.artifact.projectId) || !(await visibleAsyncProject(record.artifact.projectId)))
          return response({ error: "asset was not found" }, 404);
        return response(webAssetContent(record.artifact));
      }
      if (url.pathname === "/api/web/assets/page" && method === "GET") {
        const recordType = readAssetFilter(url);
        if (!recordType) return response({ error: "invalid asset record type" }, 400);
        const limit = listLimit(url.searchParams.get("limit"), 100);
        let before: { createdAt: string; id: string } | undefined;
        const older = url.searchParams.get("cursor") ?? url.searchParams.get("older");
        if (older) {
          try {
            const cursor = JSON.parse(Buffer.from(older, "base64url").toString("utf8")) as { created_at?: string; id?: string };
            if (typeof cursor.created_at !== "string" || typeof cursor.id !== "string") throw new Error("invalid cursor");
            before = { createdAt: cursor.created_at, id: cursor.id };
          } catch { return response({ error: "invalid asset cursor" }, 400); }
        }
        const systems = new Set((await visibleAsyncSystems()).map(system => system.id));
        const projects = (await webProjects()).filter(project => project.businessSystemId && systems.has(project.businessSystemId));
        const { records, total, olderCursor } = await business.projectAssetWindow(projects.map(project => project.id), limit, before, recordType);
        return response({ items: records.map(({ artifact, systemId }) => assetView(artifact, systemId)), total, olderCursor });
      }
      if (url.pathname === "/api/web/secrets" && method === "GET") {
        const projectId = url.searchParams.get("project_id");
        if (projectId && !(await visibleAsyncProject(projectId))) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该项目权限" }, 403);
        const secrets = await business.listSecretRequests(projectId ?? undefined);
        const visibleSecrets = principal?.scoped && principal.role !== "admin"
          ? (await Promise.all(secrets.map(async (secret) => await visibleAsyncProject(secret.projectId) ? secret : undefined))).filter((secret): secret is NonNullable<typeof secret> => Boolean(secret))
          : secrets;
        return response(visibleSecrets);
      }
      if (url.pathname === "/api/web/management/capabilities" && method === "GET") {
        const denied = roleDenied("foreman");
        if (denied) return denied;
        const op = url.searchParams.get("op") ?? undefined;
        if (op !== undefined && !managementCapabilities.has(op)) return response({ code: "MANAGEMENT_OPERATION_NOT_FOUND" }, 404);
        return response(managementCapabilityDocument({ op, prefix: url.searchParams.get("prefix") ?? undefined }));
      }
      if (url.pathname === "/api/web/harnesses/profiles" && method === "GET") {
        const denied = roleDenied();
        return denied ?? response({ items: harnessProfileDirectory(await business.listHarnessProfiles()) });
      }
      if (url.pathname === "/api/web/harnesses" && method === "GET") return response(harnessCatalog(await business.listHarnessProfiles()));
      if (url.pathname === "/api/web/harnesses/discover-models" && method === "POST") {
        const denied = roleDenied();
        if (denied) return denied;
        const input = await body();
        const interfaceType = normalizeHarnessInterface(input.interface_type);
        const baseUrl = typeof input.base_url === "string" ? input.base_url.trim() : "";
        const profileId = typeof input.api_key_profile_id === "string" ? input.api_key_profile_id.trim() : "";
        const source = profileId ? (await business.listHarnessProfiles()).find(({ id }) => id === profileId) : undefined;
        const enteredKey = typeof input.api_key === "string" ? input.api_key.trim() : "";
        if (!enteredKey && profileId && (!source || !modelCredentialEndpoint(baseUrl) || modelCredentialEndpoint(baseUrl) !== modelCredentialEndpoint(source.base_url))) {
          return response({ error: "saved API key requires its configured endpoint" }, 400);
        }
        const apiKey = enteredKey || (profileId ? await business.getHarnessProfileSecretRef(profileId).then((ref) => ref ? storage.secret.get(ref) : undefined) ?? "" : "");
        if (!interfaceType || !baseUrl || !apiKey) return response({ error: "interface_type, base_url, and api_key are required" }, 400);
        try {
          return response(await discoverModelCatalog({ interfaceType, baseUrl, apiKey, now: () => business.timestamp() }));
        } catch (error) {
          return response({ error: error instanceof Error ? error.message : "模型目录请求失败" }, 502);
        }
      }
      if (url.pathname === "/api/web/harnesses/thinking" && request.method === "GET") {
        return response(thinkingCapabilities(Object.fromEntries(url.searchParams)));
      }
      if (url.pathname === harnessUpgradePath && method === "POST") {
        if (principal?.role !== "admin" || mailboxRequest || harnessDirectory) return response({ code: "FORBIDDEN_ROLE" }, 403);
        return upgradeHarness(await body(), { async: business });
      }
      if (url.pathname === "/api/web/harnesses/configure" && method === "POST") {
        const denied = roleDenied();
        if (denied) return denied;
        const input = await body();
        const interfaceType = normalizeHarnessInterface(input.interface_type)
          ?? (typeof input.runtime === "string" ? harnessInterfaceForRuntime(input.runtime) : undefined);
        const model = typeof input.model === "string" ? input.model.trim() : "";
        const inferredRuntime = typeof input.runtime === "string" ? input.runtime : interfaceType && modelHarnessCandidates(model, interfaceType)[0]?.runtime;
        if (typeof inferredRuntime !== "string" || (input.role !== "operator" && input.role !== "foreman") || !model || !interfaceType) return response({ error: "interface_type, role, and model are required" }, 400);
        const definition = officialHarness(inferredRuntime);
        if (!definition) return response({ error: "unknown official Harness" }, 400);
        const profileId = harnessConfigurationProfileId(input.role, definition.id, input.profile_id);
        if (!profileId) return response({ error: "invalid profile_id for role and runtime" }, 400);
        const requestedImage = typeof input.image === "string" ? input.image.trim() : "";
        const defaultScope = harnessScope(definition.id, requestedImage || (input.role === "foreman" ? defaultTrustedForemanImage(env) : undefined), getActivePlatformSettings(env));
        const executionMode = input.execution_mode === "native_host" || (!input.execution_mode && defaultScope === "local") ? "native_host" : "trusted_container";
        if (input.role === "operator" && executionMode === "trusted_container" && input.network != null
          && input.network !== "none" && input.network !== "egress" && input.network !== "bridge") {
          return response({ error: "Operator network must be none, egress, or bridge" }, 400);
        }
        const previousProfiles = await business.listHarnessProfiles();
        const existing = previousProfiles.find((profile) => profile.id === profileId);
        if (existing && (existing.role !== input.role || existing.runtime !== definition.id)) return response({ error: "profile_id belongs to a different role or runtime" }, 409);
        const platformImage = input.role === "foreman" ? defaultTrustedForemanImage(env) : undefined;
        const binding = requestedImage || (input.image === undefined ? existing?.image : undefined) || platformImage;
        const image = executionMode === "native_host" ? undefined : binding || await managedDefault(business, definition.id);
        const requestedHarnessAccess = input.harness_access === undefined ? undefined : input.harness_access;
        if (requestedHarnessAccess !== undefined && requestedHarnessAccess !== "standard" && requestedHarnessAccess !== "full_container") {
          return response({ error: "harness_access must be standard or full_container" }, 400);
        }
        const harnessAccess = input.role === "operator" && executionMode === "trusted_container"
          ? requestedHarnessAccess ?? (existing?.harness_access ?? (binding ? "full_container" : "standard"))
          : "standard";
        if (harnessAccess === "full_container" && (!image || executionMode !== "trusted_container")) {
          return response({ error: "full_container requires a trusted container image" }, 400);
        }
        const imageOrigin = executionMode === "native_host" ? undefined
          : binding && binding === existing?.image
            ? existing.image_origin ?? (isManagedHarnessImageProfile({ runtime: definition.id, image, verification: existing.verification }) ? "managed" : "pinned")
            : binding ? "pinned" : "managed";
        const baseUrl = typeof input.base_url === "string" ? input.base_url.trim() : "";
        try { harnessEndpointEnv(definition, baseUrl); }
        catch { return response({ error: "invalid Harness base URL" }, 400); }

        const target = { runtime: definition.id, model, base_url: baseUrl, execution_mode: executionMode, image };
        if (input.thinking_effort != null && !thinkingCapabilities(target).options.includes(String(input.thinking_effort))) {
          return response({ error: "当前模型与 Harness 不支持所选效果" }, 400);
        }
        const apiKey = typeof input.api_key === "string" ? input.api_key.trim() : "";
        const sourceProfileId = !apiKey && typeof input.api_key_profile_id === "string" && input.api_key_profile_id ? input.api_key_profile_id : undefined;
        const sourceProfile = sourceProfileId ? (await business.listHarnessProfiles()).find(({ id }) => id === sourceProfileId) : undefined;
        if (sourceProfileId && !sourceProfile) return response({ error: "saved API key configuration was not found" }, 400);
        const endpoint = modelCredentialEndpoint(baseUrl);
        const hostSettings = executionMode === "native_host" && !baseUrl && !apiKey && !sourceProfileId;
        if (sourceProfile && (!endpoint || endpoint !== modelCredentialEndpoint(sourceProfile.base_url) || sourceProfile.role !== input.role)) {
          return response({ error: "saved API key requires the same role and endpoint" }, 400);
        }
        const existingSecret = existing ? await business.getHarnessProfileSecretRef(profileId) : undefined;
        if (!hostSettings && !apiKey && existingSecret && existing?.base_url !== baseUrl && (!endpoint || endpoint !== modelCredentialEndpoint(existing?.base_url))) {
          return response({ error: "changing the Harness endpoint requires a new API key" }, 400);
        }
        let secretRef = hostSettings ? null : (sourceProfileId ? await business.getHarnessProfileSecretRef(sourceProfileId) : undefined) ?? existingSecret;
        const network = executionMode === "trusted_container"
          ? input.role === "foreman" ? "bridge" : operatorContainerNetwork(input.network ?? (existing?.execution_mode === "trusted_container" ? existing.network : undefined))
          : undefined;
        const configuration: Record<string, unknown> = {
          id: profileId,
          role: input.role,
          runtime: definition.id,
          interface_type: interfaceType as HarnessInterfaceType,
          image,
          image_origin: imageOrigin,
          execution_mode: executionMode,
          base_url: baseUrl,
          model,
          thinking_effort: input.thinking_effort,
          context: input.context,
          max_turns: input.max_turns,
          mode: typeof input.mode === "string" ? input.mode : existing?.mode ?? (input.role === "foreman" ? "resident" : "session"),
          network,
          harness_access: harnessAccess,
          secret_ref: secretRef,
          api_key_configured: Boolean(secretRef),
        };
        const enabled = mergePlatformSettings(defaultPlatformSettings(env), stripRemovedPlatformSettings((await business.getPlatformRecord("platform_settings"))?.value)).acp.enabled;
        const taskTargets = foremanMailboxConfigurationTargets(request);
        const systems = await business.listBusinessSystems();
        const groups = await Promise.all(systems.filter((system) => system.status === "active" || taskTargets).map(async ({ id, status }) => ({ status, units: await business.listBusinessUnits(id) })));
        const units = groups.flatMap((group) => group.status === "active" ? group.units : []);
        if (taskTargets && !configurationTaskAllowsProfile(profileId, taskTargets, groups.flatMap((group) => group.units))) {
          return response({ code: "FOREMAN_CONFIGURATION_TASK_SCOPE", message: "配置故障轮只能保存不影响其他工位的具名 Operator 配置" }, 403);
        }
        const proposedProfiles = [...previousProfiles.filter(({ id }) => id !== profileId), { id: profileId, role: input.role, runtime: definition.id, model }];
        if (url.searchParams.get("preview") === "1") {
          return response({ preview: true, profileId,
            affectedUnits: operatorProfileImpact(units, previousProfiles, proposedProfiles, profileId),
            compatibilityChanges: operatorConfigurationImpact(units, previousProfiles, proposedProfiles, enabled) });
        }
        if (apiKey) {
          secretRef = `vault://harness/${input.role}/${definition.id}/${business.uuid()}`;
          await storage.secret.put(secretRef, apiKey);
          configuration.secret_ref = secretRef;
          configuration.api_key_configured = true;
        }
        const configuredBy = foremanMailboxHarnessConfigurer(request);
        if (input.role === "foreman" && configuredBy) {
          const active = previousProfiles.find(({ role }) => role === "foreman");
          if (active?.id !== configuredBy) return response({ code: "FOREMAN_PROFILE_CHANGED", message: "当前厂长配置已变化" }, 409);
          const candidate: HarnessProfile = {
            id: profileId, runtime: definition.id, role: "foreman", interfaceType: interfaceType as HarnessInterfaceType,
            baseUrl, model, mode: String(configuration.mode), executionMode, image, imageOrigin, network,
            thinkingEffort: typeof input.thinking_effort === "string" ? input.thinking_effort : undefined,
            contextTokens: typeof input.context === "number" ? input.context : undefined,
            secretRef: secretRef ?? undefined, updatedAt: business.timestamp(),
          };
          let preparedImage = image;
          const verified = await verifyHarness(candidate, {
            factoryRoot: asyncRoot,
            spawn: options.spawn, acpSpawn: options.acpSpawn, ensureRuntime, signal: request.signal,
            timeoutMs: options.harnessVerificationTimeoutMs, readSecret: options.readSecret ?? ((ref) => storage.secret.get(ref)),
            prepareHarnessImage: !options.spawn && !options.acpSpawn && executionMode === "trusted_container" ? async () => {
              const selected: AsyncHarnessProfile = { id: profileId, runtime: definition.id, role: "foreman", model,
                base_url: baseUrl, mode: candidate.mode, execution_mode: executionMode, image, image_origin: imageOrigin, network,
                updated_at: candidate.updatedAt };
              preparedImage = (await prepareHarnessImage(business, selected, { candidate: true }))?.image;
              return preparedImage;
            } : undefined,
          });
          if (verified.state !== "verified") return response({ code: "FOREMAN_CANDIDATE_FAILED", reasonCode: verified.reasonCode,
            message: "候选厂长配置未通过隔离验证" }, 409);
          const latest = (await business.listHarnessProfiles()).find(({ role }) => role === "foreman");
          if (latest?.id !== active.id || latest.updated_at !== active.updated_at) {
            return response({ code: "FOREMAN_PROFILE_CHANGED", message: "当前厂长配置已变化" }, 409);
          }
          configuration.image = preparedImage;
          configuration.verification = { ...verified, checked_at: business.timestamp() };
        }
        const { profile, before, profiles, compatibilityChanges, tasks } = await business.db.transaction(async db => {
          const before = await business.listHarnessProfiles(db);
          const profile = await business.saveHarnessProfile(configuration, db);
          if (profile.role === "foreman") await business.setPlatformRecord(activeForemanProfileKey, { id: profile.id }, db);
          const profiles = await business.listHarnessProfiles(db);
          const enabledNow = mergePlatformSettings(defaultPlatformSettings(env), stripRemovedPlatformSettings((await business.getPlatformRecord("platform_settings", db))?.value)).acp.enabled;
          const compatibilityChanges = operatorConfigurationImpact(units, before, profiles, enabledNow);
          const tasks = await business.enqueueOperatorConfigurationTasks(operatorConfigurationTasks(compatibilityChanges), db);
          return { profile, before, profiles, compatibilityChanges, tasks };
        });
        const resume = async () => {
          const committed = await storePromise;
          if (!image && executionMode === "trusted_container") await prepareImages(committed);
          const inboxIds = profile.role === "foreman" ? await committed.listQueuedForemanMessageIds() : tasks.map(({ id }) => id);
          for (const inboxId of inboxIds) dispatch("foreman", inboxId, committed, dispatchers);
          if (dispatchers.operator) for (const runId of await committed.resumeHarnessRuns({ profileId: String(profile.id) })) {
            dispatch("operator", runId, committed, dispatchers);
          }
        };
        if (mailboxTransaction) mailboxTransaction.afterCommit.push(resume);
        else await resume();
        const affectedUnits = operatorProfileImpact(units, before, profiles, profileId);
        const foreman = profiles.find(item => item.role === "foreman");
        const project = (item: Record<string, unknown>) => projectAsyncHarnessProfile(item, business, ref => storage.secret.get(ref));
        return response({ profile: await project(profile), affectedUnits, compatibilityChanges, faultInboxIds: tasks.map(({ id }) => id),
          foreman: { planMode: await business.getForemanPlanMode(), configured: Boolean(foreman), setup_required: !foreman,
            runtime: foreman?.runtime, model: foreman?.model, mode: foreman?.mode, runtime_provider: runtime.name,
            profile: foreman && await project(foreman) } });
      }
      if (url.pathname === "/api/web/harnesses/verify" && method === "POST") {
        const input = await body();
        const profileId = typeof input.profile_id === "string" ? input.profile_id : "";
        if (!profileId) return response({ error: "profile_id is required" }, 400);
        if (principal?.scoped && principal.role !== "admin") return response({ code: "FORBIDDEN_ROLE", message: "只有管理员凭据可以验证 Harness" }, 403);
        const existing = (await business.listHarnessProfiles()).find((profile) => profile.id === profileId);
        if (!existing) return response({ error: "profile was not found" }, 404);
        if (verificationJobs.has(profileId)) return response({ profile: existing, state: "requested" }, 202);
        const secretRef = await business.getHarnessProfileSecretRef(profileId);
        const profile: HarnessProfile = {
          id: String(existing.id), runtime: String(existing.runtime), role: String(existing.role), baseUrl: String(existing.base_url ?? ""),
          model: String(existing.model ?? ""), mode: String(existing.mode ?? "session"), executionMode: existing.execution_mode === "trusted_container" ? "trusted_container" : "native_host",
          thinkingEffort: typeof existing.thinking_effort === "string" ? existing.thinking_effort : undefined,
          contextTokens: Number(existing.context_tokens ?? 256000),
          maxTurns: Number(existing.max_turns ?? 20),
          image: typeof existing.image === "string" ? existing.image : undefined, network: typeof existing.network === "string" ? existing.network : undefined,
          imageOrigin: existing.image_origin,
          secretRef, verification: existing.verification && typeof existing.verification === "object" ? existing.verification as HarnessProfile["verification"] : undefined,
          updatedAt: String(existing.updated_at ?? ""),
        };
        const requested = await business.markHarnessVerification(profileId, "requested", "正在验证官方 Harness 连通性", undefined, { profile: existing });
        if (!requested) return response({ code: "HARNESS_PROFILE_CHANGED", message: "Harness 配置已变化，请重新验证" }, 409);
        const guard = { requestedAt: (requested.verification as { checkedAt: string }).checkedAt };
        const controller = new AbortController();
        verificationJobs.set(profileId, controller);
        await business.appendEvent("harness.profile.verification.requested", { id: profileId, runtime: profile.runtime, role: profile.role });
        void verifyHarness(profile, {
          factoryRoot: asyncRoot,
          spawn: options.spawn, acpSpawn: options.acpSpawn, ensureRuntime,
          prepareHarnessImage: !options.spawn && !options.acpSpawn && (existing.image || existing.execution_mode === "trusted_container")
            ? async () => {
              const current = (await business.listHarnessProfiles()).find(({ id }) => id === profileId);
              if (!current || current.image !== existing.image || current.image_origin !== existing.image_origin
                || current.runtime !== existing.runtime || current.execution_mode !== existing.execution_mode) return undefined;
              return (await prepareHarnessImage(business, current))?.image;
            } : undefined,
          readSecret: options.readSecret ?? ((ref) => storage.secret.get(ref)), signal: controller.signal, timeoutMs: options.harnessVerificationTimeoutMs,
        }).then(async ({ state, reason, reasonCode, responseKind, responseText }) => {
          if (verificationJobs.get(profileId) !== controller) return;
          verificationJobs.delete(profileId);
          const completed = await business.markHarnessVerification(profileId, state, reason, { reasonCode, responseKind, responseText }, guard);
          if (completed) await business.appendEvent("harness.profile.verification.completed", { id: profileId, runtime: profile.runtime, role: profile.role, verification: completed.verification });
        }).catch(async (error) => {
          if (verificationJobs.get(profileId) !== controller) return;
          verificationJobs.delete(profileId);
          const completed = await business.markHarnessVerification(profileId, "failed", error instanceof Error ? error.message : "Harness verification failed", undefined, guard);
          if (completed) await business.appendEvent("harness.profile.verification.completed", { id: profileId, runtime: profile.runtime, role: profile.role, verification: completed.verification });
        });
        return response({ profile: requested, state: "requested" }, 202);
      }
      if (url.pathname === "/api/async/business-systems" && method === "GET") return response({ items: await visibleAsyncSystems() });
      const resourceBindings = url.pathname.match(/^\/api\/async\/business-systems\/([^/]+)\/archive-bindings$/);
      if (resourceBindings && (method === "GET" || method === "POST")) {
        const denied = roleDenied("foreman");
        if (denied) return denied;
        const systemId = id(resourceBindings[1]);
        if (!hasWholeSystemScope(systemId)) return response({code: "FORBIDDEN_SCOPE"}, 403);
        if (!await business.getBusinessSystem(systemId)) return response({code: "SYSTEM_NOT_FOUND"},404);
        if (method === "GET") return response({missing: await missingArchiveBindings(business, systemId)});
        const results = await rebindArchiveResources(systemId, { store: business, root: asyncRoot, env, blob: storage.blob, secret: storage.secret });
        return response({results});
      }
      const archiveReviewSettings = url.pathname.match(/^\/api\/async\/business-systems\/([^/]+)\/archive-review$/);
      if (archiveReviewSettings && (method === "GET" || method === "PATCH")) {
        const denied = roleDenied("foreman");
        if (denied) return denied;
        const systemId = id(archiveReviewSettings[1]);
        if (!hasWholeSystemScope(systemId)) return response({ code: "FORBIDDEN_SCOPE", message: "需要完整业务系统权限" }, 403);
        const system = await business.getBusinessSystem(systemId);
        if (!system) return response({ error: "business system was not found" }, 404);
        if (method === "GET") return response({ operatorUnitId: archiveReviewOperatorId(system.metadata.archiveReview) ?? null });
        const input = await body();
        const operatorUnitId = archiveReviewOperatorId(input);
        const unit = operatorUnitId ? await business.getBusinessUnit(operatorUnitId) : undefined;
        if (input.operatorUnitId !== null && (!unit || unit.businessSystemId !== systemId || unit.kind !== "operator" || unit.status === "archived")) {
          return response({ code: "ARCHIVE_REVIEW_OPERATOR_INVALID", message: "请选择该业务中可用的 Operator" }, 400);
        }
        const changed = await business.updateBusinessSystemMetadata(systemId, { archiveReview: unit ? { operatorUnitId: unit.id } : null });
        if (!changed) return response({ error: "business system was not found" }, 404);
        return response({ operatorUnitId: unit?.id ?? null });
      }
      const packageMatch = url.pathname.match(/^\/api\/async\/business-systems\/([^/]+)\/(package|accept)$/);
      if (packageMatch) {
        const systemId = id(packageMatch[1]);
        if (!hasWholeSystemScope(systemId)) return response({ code: "FORBIDDEN_SCOPE", message: "需要完整业务系统权限" }, 403);
        if (method === "GET" && packageMatch[2] === "package") {
          return exportBusinessPackageResponse(systemId, {
            store: business, root: asyncRoot, env, blob: storage.blob, secret: storage.secret,
            spawn: options.spawn, acpSpawn: options.acpSpawn, prepareReviewProfile: prepareHarnessImage,
            archiveHarnessProfiles: options.archiveHarnessProfiles, archiveHarnessSecretRef: options.archiveHarnessSecretRef,
          }, request);
        }
        if (method === "POST" && packageMatch[2] === "accept") {
          const denied = roleDenied("foreman");
          if (denied) return denied;
          return acceptBusinessPackageRequest(systemId, request, {
            store: business, secret: storage.secret, allowRegistryOverride: roleAllowed(),
            validate: (system, admitInputs) => kernel.acceptPortableSystem(system, admitInputs),
            dispatch: (runId) => dispatch("operator", runId, baseStore, dispatchers),
          });
        }
      }
      const bundleMatch = url.pathname.match(/^\/api\/async\/business-bundles\/([^/]+)(?:\/(accept|rollback))?$/);
      if (bundleMatch) {
        const installationId = id(bundleMatch[1]);
        const systems = (await business.listBusinessSystems(true)).filter((system) => system.metadata.bundleInstallationId === installationId);
        if (!systems.length) return response({ code: "BUNDLE_NOT_FOUND", message: "导入安装实例不存在" }, 404);
        if (systems.some((system) => !hasWholeSystemScope(system.id))) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有完整业务 bundle 权限" }, 403);
        for (const system of systems) {
          if (system.status === "archived" && await isRecycled(business.db, system.id)) {
            return response({ code: "BUNDLE_MEMBER_RECYCLED", message: "请先从回收站恢复该业务包的生产单元" }, 409);
          }
        }
        if (method === "GET" && !bundleMatch[2] || method === "POST" && bundleMatch[2]) {
          if (bundleMatch[2] === "rollback" && principal?.role !== "admin") return response({ code: "FORBIDDEN_ROLE", message: "只有管理员可以回退业务 bundle" }, 403);
          if (bundleMatch[2] === "accept") {
            const denied = roleDenied("foreman");
            if (denied) return denied;
          }
          return handleBundleInstallation(request, installationId, bundleMatch[2], systems, {
            store: business, secret: storage.secret, allowRegistryOverride: roleAllowed(),
            validate: (candidate, admitInputs) => kernel.acceptPortableSystem(candidate, admitInputs),
            dispatch: runId => dispatch("operator", runId, baseStore, dispatchers),
            stop: stopArchiveRun,
          });
        }
      }
      if (url.pathname === "/api/async/business-systems" && method === "POST") {
        const denied = roleDenied();
        if (denied) return denied;
        const input = await body();
        if (typeof input.name !== "string" || !input.name.trim()) return response({ error: "name is required" }, 400);
        const problem = initialArchitectureProblem(input.metadata);
        if (problem) return response(problem, 400);
        return response(await business.createBusinessSystem({ name: input.name.trim(), description: typeof input.description === "string" ? input.description : undefined, metadata: input.metadata && typeof input.metadata === "object" ? input.metadata as Record<string, unknown> : {} }), 201);
      }
      const systemMatch = url.pathname.match(/^\/api\/async\/business-systems\/([^/]+)$/);
      if (systemMatch && method === "GET") {
        const systemId = id(systemMatch[1]);
        const item = await business.getBusinessSystem(systemId);
        if (!item) return response({ error: "business system was not found" }, 404);
        const whole = hasWholeSystemScope(systemId);
        const visibleProjects = (await business.listProjects(systemId)).filter(project =>
          whole || principal?.projects?.has("*") || principal?.projects?.has(project.id));
        if (!whole && !visibleProjects.length) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该业务系统权限" }, 403);
        const visibleProjectIds = new Set(visibleProjects.map(project => project.id));
        const [units, artifacts, conversions, visibleRuns] = await Promise.all([
          business.listBusinessUnits(systemId), business.listBusinessSystemArtifacts(systemId),
          business.listBusinessConversions(systemId), business.listBusinessRuns(systemId, whole ? undefined : [...visibleProjectIds]),
        ]);
        const visibleUnits = whole ? units : units.filter((unit) => Boolean(unit.projectId && visibleProjectIds.has(unit.projectId)));
        const visibleConversions = conversions.filter((conversion) => visibleConversion(conversion, visibleProjectIds, whole));
        return response({ ...item, projects: visibleProjects, units: visibleUnits, artifacts: artifacts.filter((artifact) => visibleProjectIds.has(artifact.projectId)), materials: artifacts.filter((artifact) => visibleProjectIds.has(artifact.projectId) && artifact.recordType === "material"), conversions: visibleConversions, runs: visibleRuns });
      }
      if (systemMatch && method === "PATCH") {
        const denied = roleDenied("foreman");
        if (denied) return denied;
         if (!hasWholeSystemScope(id(systemMatch[1]))) return response({ code: "FORBIDDEN_SCOPE", message: "只有业务系统范围凭据可以修改业务系统" }, 403);
        const input = await body();
        const status = input.status === "active" || input.status === "disabled" || input.status === "archived" ? input.status : undefined;
        const hidden = typeof input.hidden === "boolean" ? input.hidden : undefined;
        const join = input.factory_join;
        if (join !== undefined && !isFactoryJoin(join)) return response(invalidFactoryJoin, 400);
        if (input.status !== undefined && status === undefined || input.hidden !== undefined && hidden === undefined || status === undefined && hidden === undefined && join === undefined) {
          return response({ code: "BUSINESS_SYSTEM_CONTROL_INVALID", message: "生产单元状态或隐藏设置无效" }, 400);
        }
        const item = await business.updateBusinessSystemControl(id(systemMatch[1]), { status, hidden, factoryJoin: join });
        if (item) await business.appendEvent("business-system.updated", { id: item.id, status: item.status, hidden: businessSystemHidden(item) });
        return item ? response(item) : response({ error: "business system was not found" }, 404);
      }
      const unitsMatch = url.pathname.match(/^\/api\/async\/business-systems\/([^/]+)\/units$/);
      if (unitsMatch && method === "GET") {
        const systemId = id(unitsMatch[1]);
        if (!(await visibleAsyncSystem(systemId))) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该业务系统权限" }, 403);
        const owner=foremanMailboxBindingScope(request)?.graphOwner;
        if(owner&&!owner.sessionId)await observeProduction(business,owner,systemId);
        const units = await business.listBusinessUnits(systemId);
        const scope = await systemScope(systemId);
        const profiles = bindingProfiles(await business.listHarnessProfiles());
        const selectedId = url.searchParams.get("unit_id");
        const visible = units.filter((unit) => (!selectedId || unit.id === selectedId) && (scope.whole || Boolean(unit.projectId && scope.projectIds.has(unit.projectId))));
        return response({ items: visible.map(unit => ({ ...unit,
          ...(unit.kind === "operator" && { operatorBinding: operatorBindingView(unit, profiles),
            operatorReadiness: operatorConfigurationState(unit, profiles, getActivePlatformSettings(env).acp.enabled) }),
        })) });
      }
      if (unitsMatch && method === "POST") {
        const denied = roleDenied("operator");
        if (denied) return denied;
        const systemId = id(unitsMatch[1]);
        if (!await business.getBusinessSystem(systemId)) return response({ error: "business system was not found" }, 404);
        const input = await body();
        if (typeof input.id !== "string" || typeof input.kind !== "string" || !["operator", "machine"].includes(input.kind) || typeof input.name !== "string") return response({ error: "id, kind and name are required" }, 400);
        if (input.metadata && typeof input.metadata === "object") {
          if (Object.hasOwn(input.metadata, "authoredMachine") || Object.hasOwn(input.metadata, "browserMachine")) return response({ error: "请通过厂长邮箱发布 Machine" }, 400);
          if ((input.metadata as Record<string, unknown>).operator_role === "developer") return response({ error: "请通过厂长邮箱创建独立开发 Operator" }, 400);
        }
        const projectId = typeof input.projectId === "string" ? input.projectId : typeof input.project_id === "string" ? input.project_id : undefined;
        if (projectId) {
          const project = await business.getProject(projectId);
          if (!project || project.businessSystemId !== systemId) return response({ error: "project_id must belong to the business system" }, 400);
           if (!(await visibleAsyncProject(projectId))) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该项目权限" }, 403);
         } else if (!hasWholeSystemScope(systemId)) return response({ code: "FORBIDDEN_SCOPE", message: "project-only 凭据必须指定自己的项目" }, 403);
        return response(await business.createBusinessUnit({ id: input.id, businessSystemId: systemId, projectId, kind: input.kind as "operator" | "machine", name: input.name, harnessRuntime: typeof input.harnessRuntime === "string" ? input.harnessRuntime : typeof input.harness_runtime === "string" ? input.harness_runtime : undefined, model: typeof input.model === "string" ? input.model : undefined, machineRef: typeof input.machineRef === "string" ? input.machineRef : typeof input.machine_ref === "string" ? input.machine_ref : undefined, status: input.status === "ready" || input.status === "running" || input.status === "blocked" || input.status === "archived" ? input.status : "pending", metadata: input.metadata && typeof input.metadata === "object" ? input.metadata as Record<string, unknown> : {} }), 201);
      }
      const bindingMatch = url.pathname.match(/^\/api\/async\/business-systems\/([^/]+)\/units\/([^/]+)\/binding$/);
      const delegationMatch = url.pathname.match(/^\/api\/async\/business-systems\/([^/]+)\/units\/([^/]+)\/credential-delegations\/([^/]+)\/(delegate|revoke)$/);
      if (delegationMatch && method === "POST") {
        const scope = foremanMailboxBindingScope(request);
        if (mailboxRequest ? !scope?.foremanProfileId : principal?.role !== "admin") return response({ code: "FORBIDDEN_ROLE" }, 403);
        const [systemId, unitId, profileId] = delegationMatch.slice(1, 4).map(id);
        const unit = await business.getBusinessUnit(unitId);
        if (!unit || unit.kind !== "operator" || unit.businessSystemId !== systemId) return response({ code: "OPERATOR_NOT_FOUND" }, 404);
        if (scope?.projectId && scope.projectId !== unit.projectId) return response({ code: "FORBIDDEN_SCOPE" }, 403);
        const input = await body();
        const sourceProfileId = scope?.foremanProfileId ?? (typeof input.source_profile_id === "string" ? input.source_profile_id : undefined);
        const key = operatorCredentialKey(profileId);
        const result = await operatorCredentialChange({ unit, profileId, sourceProfileId, action: delegationMatch[4],
          read: async () => (await business.getPlatformRecord(key))?.value, write: (grant) => business.setPlatformRecord(key, grant),
          profiles: () => business.listHarnessProfiles(), sourceConfigured: async (id) => Boolean(await business.getHarnessProfileSecretRef(id)) });
        if ("error" in result) return response({ code: result.error, error: "凭据委派未更改" }, 409);
        await business.appendEvent(`business-unit.credential.${result.grant.status}`, result.grant);
        return response(result.grant);
      }
      if (bindingMatch && method === "PATCH") {
        const denied = roleDenied("foreman");
        if (denied) return denied;
        const systemId = id(bindingMatch[1]);
        const unitId = id(bindingMatch[2]);
        const unit = await business.getBusinessUnit(unitId);
        if (!unit || unit.businessSystemId !== systemId || unit.kind !== "operator") return response({ error: "operator was not found" }, 404);
        const mailboxProject = foremanMailboxBindingScope(request)?.projectId;
        if (mailboxProject && unit.projectId !== mailboxProject) return response({ code: "FORBIDDEN_SCOPE", message: "当前厂长轮次没有该工位的项目权限" }, 403);
        if (!hasWholeSystemScope(systemId) && (!unit.projectId || !await visibleAsyncProject(unit.projectId))) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该项目权限" }, 403);
        const input = parseOperatorBinding(await body());
        if (!input) return response({ error: "invalid operator binding" }, 400);
        const profiles = bindingProfiles(await business.listHarnessProfiles());
        const failure = operatorBindingRequestFailure(unit, input, profiles);
        if (failure) return response({ code: failure, error: "具名 Operator profile 与工位绑定不匹配" }, 409);
        const updated = await business.updateOperatorBinding(systemId, unitId, input);
        if (!updated) return response({ error: "operator was not found" }, 404);
        const binding = operatorBindingView(updated, profiles);
        const before = operatorBindingView(unit, profiles);
        await business.appendEvent("business-unit.binding.changed", { unitId, businessSystemId: systemId, projectId: unit.projectId, before, binding });
        for (const runId of dispatchers.operator ? await business.resumeHarnessRuns({ unitId }) : []) {
          dispatch("operator", runId, business, dispatchers);
        }
        return response({ unit: updated, before, binding });
      }
      const developerOperatorPath = url.pathname.match(/^\/api\/async\/business-systems\/([^/]+)\/operators\/developer$/);
      if (developerOperatorPath && method === "POST") {
        if (!mailboxRequest) return response({ code: "FORBIDDEN_ROLE", message: "请通过厂长邮箱创建独立开发 Operator" }, 403);
        const systemId = id(developerOperatorPath[1]);
        if (!await business.getBusinessSystem(systemId)) return response({ error: "business system was not found" }, 404);
        const input = parseDeveloperOperator(await body());
        if (!input) return response({ error: "独立开发 Operator 参数无效" }, 400);
        const { name, harnessRuntime, model, requirements } = input;
        const unit = await business.createBusinessUnit({ id: business.uuid(), businessSystemId: systemId, kind: "operator",
          name, harnessRuntime, model, status: "pending", metadata: { operator_role: "developer", ...(requirements && { requirements }) } });
        await business.appendEvent("business-unit.operator.created", { unitId: unit.id, businessSystemId: systemId });
        return response(unit, 201);
      }
      const authoredMachinePath = url.pathname.match(/^\/api\/async\/business-systems\/([^/]+)\/machines\/authored$/);
      if (authoredMachinePath && method === "POST") {
        if (!mailboxRequest) return response({ code: "FORBIDDEN_ROLE", message: "请通过厂长邮箱发布 Machine" }, 403);
        const systemId = id(authoredMachinePath[1]);
        const input = parseAuthoredMachinePublication(await body());
        if (!input) return response({ error: "Machine 发布参数无效" }, 400);
        const project = await business.getProject(input.projectId);
        if (!project || project.businessSystemId !== systemId) return response({ error: "找不到 Machine 的来源项目" }, 404);
        project.sources = await business.listProjectSources(project.id);
        const previous = input.unitId ? await business.getBusinessUnit(input.unitId) : undefined;
        const definition = await prepareAuthoredMachinePublication(project, input, previous, prepareSources).catch((error: Error) => error);
        if (definition instanceof Error) return response({ error: definition.message }, 400);
        const unitId = previous?.id ?? business.uuid();
        const metadata = { ...previous?.metadata, authoredMachine: definition };
        if (previous) {
          const problem = machinePublicationProblem(await business.getBusinessSystem(systemId),
            { ...previous, metadata, machineRef: definition.sourceRef, status: "ready" });
          if (problem) return response({ code: "BUSINESS_RUN_CONTRACT_INVALID", message: problem }, 409);
          const sql = "UPDATE business_units SET name=?,machine_ref=?,metadata=?,status='ready',updated_at=? WHERE id=? AND updated_at=?";
          const parameters = [input.name, definition.sourceRef, JSON.stringify(metadata), business.timestamp(), unitId, previous.updatedAt];
          const updated = business.db.dialect === "mysql" ? (await business.db.query(sql).run(...parameters)).changes
            : await business.db.query(sql + " RETURNING id").get(...parameters);
          if (!updated) return response({ error: "Machine 已变更，请重试发布" }, 409);
        } else {
          await business.createBusinessUnit({ id: unitId, businessSystemId: systemId, projectId: project.id, kind: "machine", name: input.name,
            machineRef: definition.sourceRef, status: "ready", metadata });
        }
        await business.appendEvent("business-unit.machine.published", { unitId, businessSystemId: systemId, projectId: project.id });
        return response({ id: unitId, status: "ready", ...definition }, previous ? 200 : 201);
      }
      const browserMachinePath = url.pathname.match(/^\/api\/async\/business-systems\/([^/]+)\/machines\/browser(?:\/([^/]+)\/rollback)?$/);
      if (browserMachinePath && method === "POST") {
        if (!mailboxRequest) return response({ code: "FORBIDDEN_ROLE", message: "请通过厂长邮箱管理网页 Machine" }, 403);
        const systemId = id(browserMachinePath[1]);
        const input = await body();
        const browserMachines = new BrowserMachineRuntime(business.db, managedBrowser);
        if (browserMachinePath[2]) {
          const unit = await business.getBusinessUnit(id(browserMachinePath[2]));
          if (!unit || unit.businessSystemId !== systemId || unit.projectId !== input.projectId || !browserMachineDefinition(unit)) return response({ error: "找不到网页 Machine" }, 404);
          const recipeId = await browserMachines.rollback(unit.id);
          if (!recipeId) return response({ error: "没有可回退的网页流程版本" }, 409);
          await business.appendEvent("business-unit.machine.workflow.rolled-back", { unitId: unit.id, businessSystemId: systemId, recipeId });
          return response({ id: unit.id, status: unit.status, recipeId });
        }
        const publication = parseBrowserMachinePublication(input);
        if (!publication || !browserMachines.hasAccount(publication.accountId)) return response({ error: "网页 Machine 参数或账号无效" }, 400);
        const { projectId, name, recipe, ...definition } = publication;
        if ((await business.getProject(projectId))?.businessSystemId !== systemId) return response({ error: "找不到 Machine 的来源项目" }, 404);
        const unitId = business.uuid();
        const recipeId = await browserMachines.initRecipe(unitId, recipe);
        await business.createBusinessUnit({ id: unitId, businessSystemId: systemId, projectId, kind: "machine", name,
          machineRef: `browser://machine/${unitId}`, status: "ready", metadata: { browserMachine: definition } });
        await business.appendEvent("business-unit.machine.published", { unitId, businessSystemId: systemId, projectId });
        return response({ id: unitId, status: "ready", recipeId }, 201);
      }
      const skillsMatch = url.pathname.match(/^\/api\/async\/business-systems\/([^/]+)\/operator-skills$/);
      if (skillsMatch && (method === "GET" || method === "POST")) {
        const denied = roleDenied("foreman");
        if (denied) return denied;
        const systemId = id(skillsMatch[1]);
        if (!hasWholeSystemScope(systemId)) return response({ code: "FORBIDDEN_SCOPE" }, 403);
        if (!await business.getBusinessSystem(systemId)) return response({ code: "BUSINESS_SYSTEM_NOT_FOUND" }, 404);
        const skills = new OperatorSkills(business.db, storage.blob, () => business.clock.now().toISOString());
        const project = foremanMailboxBindingScope(request)?.projectId;
        if (project && (request.method !== "GET" || !url.searchParams.get("unit_id"))) return response({ code: "FORBIDDEN_SCOPE" }, 403);
        return handleOperatorSkillManagement(request, skills, systemId, async unitId => {
          const unit = await business.getBusinessUnit(unitId);
          return unit?.kind === "operator" && unit.businessSystemId === systemId && (!project || unit.projectId === project);
        }, async targetId => Boolean(hasWholeSystemScope(targetId) && await business.getBusinessSystem(targetId)));
      }
      const scriptMatch = url.pathname.match(/^\/api\/async\/business-systems\/([^/]+)\/units\/([^/]+)\/script$/);
      if (scriptMatch && (method === "GET" || method === "PATCH")) {
        const systemId = id(scriptMatch[1]);
        const unitId = id(scriptMatch[2]);
        const unit = await business.getBusinessUnit(unitId);
        const mailboxProject = foremanMailboxBindingScope(request)?.projectId;
        if (mailboxProject && unit?.projectId !== mailboxProject) {
          return response({ code: "FORBIDDEN_SCOPE", message: "当前厂长轮次没有该工位的项目权限" }, 403);
        }
        if (!unit || unit.businessSystemId !== systemId || unit.kind !== "operator") return response({ error: "operator was not found" }, 404);
        if (!hasWholeSystemScope(systemId) && (!unit.projectId || !await visibleAsyncProject(unit.projectId))) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该项目权限" }, 403);
        const scriptScope=foremanMailboxBindingScope(request);
        if (method === "GET") return response({ unit, script: unit.metadata.script,
          baseRevision:await observeScript(business,unit,scriptScope?.graphOwner) });
        const denied = roleDenied("foreman");
        if (denied) return denied;
        const input = await body();
        if (input.language !== undefined && input.language !== "javascript") return response({ error: "script language must be javascript" }, 400);
        if (typeof input.source !== "string" || !input.source.trim() || input.source.length > 200_000) return response({ error: "script source must be a non-empty JavaScript string up to 200000 characters" }, 400);
        const {updated,review,stale}=await writeScript(business,unit,input.source,input.expectedRevision,
          async()=>(await management.start()).resources,scriptScope,mailboxTransaction);
        if(review)return scriptScope?.graphOwner?response(review,202):response({code:"BUSINESS_SCRIPT_REVISION_CONFLICT",...review},409);
        if(stale)return response({code:"BUSINESS_SCRIPT_REVISION_CONFLICT",message:"请重新读取工位脚本并核对版本。"},409);
        if (!updated) return response({ error: "operator was not found" }, 404);
        await business.appendEvent("business-unit.script.changed", { unitId: updated.id, businessSystemId: updated.businessSystemId, projectId: updated.projectId });
        return response({ unit: updated, script: updated.metadata.script });
      }
      const setupScope = foremanMailboxBindingScope(request);
      const graphOwner=setupScope?.graphOwner;
      const applySetup = async (action: SetupRequest["action"], systemId: string, input: Record<string, unknown>) => {
        const guard=graphOwner&&action==="graph"?await graphGuard(business,graphOwner,systemId,input.expectedRevision,true):undefined;
        if(graphOwner&&action==="graph"&&!guard)return response(graphReadRequired,409);
        const plan = await business.applyProductionSetup({ action, systemId, guard,
          input:guard?{...input,expectedRevision:guard.read.architecture}:input,projectId: setupScope?.projectId, inboxId: setupScope?.inboxId });
        if(guard && plan.body.code==="BUSINESS_ARCHITECTURE_REVISION_CONFLICT")
          return response(await submitGraphCompetition((await management.start()).resources,systemId,guard,"architecture",input.architecture,mailboxTransaction),202);
        if(guard&&plan.event)await observeProduction(business,guard.owner,systemId,plan.body.baseRevision);
        if(graphOwner&&action==="validate"&&plan.body.valid===true)
          await observeProduction(business,graphOwner,systemId,plan.body.baseRevision);
        if (plan.status === 202 && typeof plan.body.reviewId === "string" && !plan.body.idempotent) {
          const reviewId = plan.body.reviewId;
          const start = () => dispatch("foreman", reviewId, baseStore, dispatchers);
          if (mailboxTransaction) mailboxTransaction.afterCommit.push(start);
          else start();
        }
        if (action === "ensure" && typeof plan.body.unitId === "string") {
          const unit = await business.getBusinessUnit(plan.body.unitId);
          if (unit && unit.projectId === setupScope?.projectId) {
            const configuration = operatorConfigurationState(unit, bindingProfiles(await business.listHarnessProfiles()), getActivePlatformSettings(env).acp.enabled);
            return response(setupReadiness(plan.body, configuration), plan.status);
          }
        }
        return response(plan.body, plan.status);
      };
      const ensureOperator = url.pathname.match(/^\/api\/async\/business-systems\/([^/]+)\/operators\/ensure$/);
      if (ensureOperator && method === "POST") {
        if (!setupScope?.projectId || foremanMailboxOperation(request) !== "business.operator.ensure") return response({ code: "FORBIDDEN_SCOPE", message: "需要已授权的项目 Foreman 执行轮" }, 403);
        return applySetup("ensure", id(ensureOperator[1]), await body());
      }
      const architectureMatch = url.pathname.match(/^\/api\/async\/business-systems\/([^/]+)\/architecture$/);
      if (architectureMatch && method === "GET") {
        const systemId = id(architectureMatch[1]);
        if (!(await visibleAsyncSystem(systemId))) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该业务系统权限" }, 403);
        const system = await business.getBusinessSystem(systemId);
        if (!system) return response({ error: "business system was not found" }, 404);
        const architecture = readBusinessArchitecture(system);
        const units = await business.listBusinessUnits(systemId);
        if (setupScope) {
          const view=setupRead(system,units,setupScope.projectId);
          if(!graphOwner)return response(view);
          await management.start();
          const read=await observeProduction(business,graphOwner,systemId,view.baseRevision);
          return read?response({...view,graphBaseRevision:read.graph}):response(graphReadRequired,409);
        }
        const scope = await systemScope(systemId);
        const visibleUnits = scope.whole ? units : units.filter((unit) => Boolean(unit.projectId && scope.projectIds.has(unit.projectId)));
        const visibleUnitIds = scope.whole ? undefined : new Set(visibleUnits.map((unit) => unit.id));
        const projectedArchitecture = architecture ? visibleBusinessArchitecture(architecture, visibleUnitIds) : undefined;
        const validation = projectedArchitecture ? validateBusinessArchitecture(projectedArchitecture, visibleUnits) : { errors: [], warnings: ["PRODUCTION_ARCHITECTURE_UNDECLARED"] };
        const productionUnits = projectedArchitecture?.units.map((item) => ({ ...item, operator: units.find((unit) => unit.id === item.primaryOperatorId), machine: units.find((unit) => unit.id === item.primaryMachineId) })) ?? [];
        const artifacts = await business.listBusinessSystemArtifacts(systemId);
        const visibleArtifacts = scope.whole ? artifacts : (await Promise.all(artifacts.map(async (item) => await visibleAsyncProject(item.projectId) ? item : undefined))).filter((item): item is NonNullable<typeof item> => Boolean(item));
        return response({ baseRevision: setupRevision(system), schemaVersion: "mao.business-architecture/1", systemId, declared: Boolean(architecture), legacyAggregate: !architecture,
          visibility: { hidden: businessSystemHidden(system), hiddenReason: system.metadata.hiddenReason ?? (businessSystemHidden(system) ? "system-control" : undefined) },
          actualProductionUnitCount: productionUnits.length, canonicalProductionUnitCount: architecture?.units.length ?? 0, productionUnits,
          architecture: projectedArchitecture ?? emptyBusinessArchitecture(systemId), validation,
          artifacts: visibleArtifacts.map((item) => assetView(item, systemId)),
          conversions: (await business.listBusinessConversions(systemId)).filter((item) => visibleConversion(item, scope.projectIds, scope.whole)) });
      }
      const architectureValidateMatch = url.pathname.match(/^\/api\/async\/business-systems\/([^/]+)\/architecture\/validate$/);
      if (architectureValidateMatch && method === "POST") {
        const systemId = id(architectureValidateMatch[1]);
        if (!(await visibleAsyncSystem(systemId))) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该业务系统权限" }, 403);
        if (!hasWholeSystemScope(systemId)) return response({ code: "FORBIDDEN_SCOPE", message: "需业务系统范围凭据" }, 403);
        return applySetup("validate", systemId, await body());
      }
      const productionUnitMatch = url.pathname.match(/^\/api\/async\/business-systems\/([^/]+)\/production-units$/);
      if (productionUnitMatch && method === "POST") {
        const denied = roleDenied("foreman");
        if (denied) return denied;
        const systemId = id(productionUnitMatch[1]);
        if (!hasWholeSystemScope(systemId)) return response({ code: "FORBIDDEN_SCOPE", message: "只有业务系统范围凭据可以声明生产单元" }, 403);
        return applySetup("declare", systemId, await body());
      }
      const productionArtifactMatch = url.pathname.match(/^\/api\/async\/business-systems\/([^/]+)\/(artifacts|materials)$/);
      if (productionArtifactMatch && method === "POST") {
        const denied = roleDenied("foreman");
        if (denied) return denied;
        const systemId = id(productionArtifactMatch[1]);
        if (!await business.getBusinessSystem(systemId)) return response({ error: "business system was not found" }, 404);
        const input = await body();
        const projectId = typeof input.projectId === "string" ? input.projectId : typeof input.project_id === "string" ? input.project_id : undefined;
        if (!projectId) return response({ code: "BUSINESS_ARTIFACT_PROJECT_REQUIRED", message: "projectId is required" }, 400);
        const project = await business.getProject(projectId);
        if (!project || project.businessSystemId !== systemId) return response({ code: "BUSINESS_ARTIFACT_PROJECT_INVALID", message: "projectId 必须属于当前业务系统" }, 400);
        if (!hasWholeSystemScope(systemId) && !await visibleAsyncProject(projectId)) return response({ code: "FORBIDDEN_SCOPE", message: "project-only 凭据只能登记自己的项目物料和产物" }, 403);
        const recordType = productionArtifactMatch[2] === "materials" ? "material" : input.recordType === "material" ? "material" : "artifact";
        const argumentError = productionArgumentError(recordType === "material" ? "business.material.register" : "business.artifact.record",
          { ...input, projectId, unitId: input.unitId ?? input.unit_id, runId: input.runId ?? input.run_id, unitRunId: input.unitRunId ?? input.unit_run_id });
        if (argumentError) return response(argumentError, 400);
        const requestedUnitId = typeof input.unitId === "string" ? input.unitId : typeof input.unit_id === "string" ? input.unit_id : undefined;
        const system = await business.getBusinessSystem(systemId);
        const declaredUnit = resolveProductionUnitReference(system ? readBusinessArchitecture(system) : undefined, requestedUnitId);
        const unit = requestedUnitId ? await business.getBusinessUnit(requestedUnitId) : undefined;
        if (requestedUnitId && !declaredUnit && (!unit || unit.businessSystemId !== systemId)) return response({ code: "BUSINESS_ARTIFACT_UNIT_INVALID", message: "unitId 必须是当前业务系统的生产单元 ID" }, 400);
        if (recordType === "artifact" && !declaredUnit) return response({ code: "BUSINESS_ARTIFACT_UNIT_REQUIRED", message: "产物必须绑定明确的生产单元 ID" }, 400);
        const scopeUnits = declaredUnit ? [await business.getBusinessUnit(declaredUnit.primaryOperatorId), await business.getBusinessUnit(declaredUnit.primaryMachineId)] : unit ? [unit] : [];
        if (setupScope?.projectId && (projectId !== setupScope.projectId || scopeUnits.some(u => u?.projectId !== projectId))) return response({ code: "FORBIDDEN_SCOPE", message: "仅可登记本项目工位" }, 403);
        const scopeVisible = await Promise.all(scopeUnits.map(async (item) => Boolean(item?.projectId && await visibleAsyncProject(item.projectId))));
        if (!hasWholeSystemScope(systemId) && scopeVisible.some((visible) => !visible)) return response({ code: "FORBIDDEN_SCOPE", message: "project-only 凭据只能登记自己的生产单元产物" }, 403);
        const canonicalUnitId = declaredUnit?.unitId ?? (unit?.metadata.productionUnitId as string | undefined) ?? requestedUnitId;
        if (typeof input.kind !== "string" || !input.kind.trim() || typeof input.ref !== "string" || !input.ref.trim() || typeof input.summary !== "string" || !input.summary.trim()) return response({ code: "BUSINESS_ARTIFACT_SCHEMA_INVALID", message: "kind、ref 和 summary 是必填项" }, 400);
        const requestedStatus = input.status;
        if (requestedStatus !== undefined && (typeof requestedStatus !== "string" || !productionLifecycleStates.includes(requestedStatus as typeof productionLifecycleStates[number]))) {
          return response({ code: "BUSINESS_ARTIFACT_STATUS_INVALID", message: "status 不属于生产生命周期" }, 400);
        }
        const status = typeof requestedStatus === "string" ? requestedStatus as typeof productionLifecycleStates[number] : undefined;
         const digest = typeof input.digest === "string" && input.digest.startsWith("cas://") ? input.digest.slice(6) : input.digest;
         if (digest !== undefined && (typeof digest !== "string" || !/^sha256:[0-9a-f]{64}$/.test(digest))) return response({ code: "BUSINESS_ARTIFACT_DIGEST_INVALID", message: "digest 必须是 sha256:<64位十六进制>" }, 400);
         if (input.attempt !== undefined && (typeof input.attempt !== "number" || !Number.isSafeInteger(input.attempt) || input.attempt < 1)) return response({ code: "BUSINESS_ARTIFACT_ATTEMPT_INVALID", message: "attempt 必须是正整数" }, 400);
        const runId = typeof input.runId === "string" ? input.runId : typeof input.run_id === "string" ? input.run_id : undefined;
        const unitRunId = typeof input.unitRunId === "string" ? input.unitRunId : typeof input.unit_run_id === "string" ? input.unit_run_id : undefined;
        const run = runId ? await business.getBusinessRun(runId) : undefined;
        if (runId && (!run || run.businessSystemId !== systemId)) return response({ code: "BUSINESS_ARTIFACT_RUN_INVALID", message: "runId 必须属于当前业务系统" }, 400);
        if (unitRunId && (!runId || !await business.getUnitRun(runId, unitRunId))) return response({ code: "BUSINESS_ARTIFACT_UNIT_RUN_INVALID", message: "unitRunId 必须关联当前 runId" }, 400);
        const refs = [...(Array.isArray(input.inputs) ? input.inputs : []), ...(Array.isArray(input.lineage) ? input.lineage : [])].filter((item): item is string => typeof item === "string");
        if ((setupScope?.projectId || !hasWholeSystemScope(systemId))
          && (await business.resolveBusinessMaterialRefs(systemId, [...refs, input.ref, ...(typeof input.supersedes === "string" ? [input.supersedes] : [])]))
            .some(({ record }) => record && record.projectId !== projectId)) return response({ code: "FORBIDDEN_SCOPE", message: "请使用本项目可见的物料引用" }, 403);
        const invalid = await business.invalidBusinessInputRefs(systemId, refs);
        if (invalid.length) return response({ code: "BUSINESS_ARTIFACT_INPUT_INVALID", message: "输入和血缘必须引用当前业务系统可见物料", refs: invalid }, 400);
        const producer = input.producer && typeof input.producer === "object" && !Array.isArray(input.producer) ? input.producer as any : undefined;
        const metadata = input.metadata && typeof input.metadata === "object" && !Array.isArray(input.metadata) ? input.metadata as Record<string, unknown> : {};
        const outputRefs = Array.isArray(input.outputs) ? input.outputs.filter((item): item is string => typeof item === "string") : [];
        const lineageRefs = Array.isArray(input.lineage) ? input.lineage.filter((item): item is string => typeof item === "string") : [];
        const artifact = await business.recordBusinessArtifact({ projectId, recordType, kind: input.kind.trim(), ref: input.ref.trim(), summary: input.summary.trim(),
          title: typeof input.title === "string" ? input.title : undefined, description: typeof input.description === "string" ? input.description : undefined,
          purpose: typeof input.purpose === "string" ? input.purpose : undefined, status: status ?? (recordType === "material" ? "staged" : "produced"),
          phaseKey: typeof input.phaseKey === "string" ? input.phaseKey : typeof input.phase_key === "string" ? input.phase_key : undefined,
          version: typeof input.version === "string" ? input.version : undefined, supersedes: typeof input.supersedes === "string" ? input.supersedes : undefined,
          producer, files: Array.isArray(input.files) ? input.files : undefined, inputs: refs,
          outputs: outputRefs, lineage: lineageRefs,
          metadata: { ...metadata, business_system_id: systemId, ...(canonicalUnitId ? { unit_id: canonicalUnitId, production_unit_id: canonicalUnitId } : {}), ...(runId ? { run_id: runId } : {}), ...(unitRunId ? { unit_run_id: unitRunId } : {}), ...(input.attempt === undefined ? {} : { attempt: input.attempt }), ...(digest !== undefined ? { content_digest: digest } : {}) },
        });
        return response(assetView(artifact, systemId), 201);
      }
      const graphMatch = url.pathname.match(/^\/api\/async\/business-systems\/([^/]+)\/graph$/);
      const graphReleaseMatch = url.pathname.match(/^\/api\/async\/business-systems\/([^/]+)\/graph\/releases(?:\/([^/]+)\/(publish|rollback|shadow))?$/);
      if (graphReleaseMatch && (method === "GET" || method === "POST")) {
        const systemId = id(graphReleaseMatch[1]);
        if (!hasWholeSystemScope(systemId)) return response({ code: "FORBIDDEN_SCOPE", message: "只有业务系统范围凭据可以管理图版本" }, 403);
        if (method === "GET" && !graphReleaseMatch[2]) {
          const releases = await business.listGraphReleases(systemId);
          return releases ? response({ ...releases, canEdit: !releases.architectureManaged && roleAllowed("operator", "foreman") }) : response({ error: "business system was not found" }, 404);
        }
        if (method !== "POST") return response({ error: "route not found" }, 404);
        const denied = roleDenied("operator", "foreman");
        if (denied) return denied;
        if (graphReleaseMatch[2] && graphReleaseMatch[3] === "shadow") {
          const releaseId = id(graphReleaseMatch[2]);
          const claim = await business.claimGraphOfflineShadow(systemId, releaseId);
          if (claim.error === "architecture") return response(architectureGraphConflict, 409);
          if (claim.error === "release") return response({ error: "business graph release was not found" }, 404);
          if (claim.error === "samples") return response({ code: "GRAPH_OFFLINE_SAMPLES_REQUIRED", message: "该版本没有声明离线样本" }, 409);
          if (claim.error === "running") return response({ code: "GRAPH_OFFLINE_SHADOW_RUNNING", message: "离线样本正在执行" }, 409);
          const evidence = await executeOfflineGraphPlan(claim.plan, {
            cwd: options.cwd ?? harnessControlPlaneRoot, spawn: options.spawn, acpSpawn: options.acpSpawn,
            readSecret: (ref) => storage.secret.get(ref),
          });
          if (!await business.saveGraphOfflineShadow(systemId, releaseId, claim.attemptId, evidence)) {
            return response({ code: "GRAPH_OFFLINE_SHADOW_STALE", message: "影子执行期间图、样本或工位绑定发生变化" }, 409);
          }
          return response(evidence);
        }
        let result: Awaited<ReturnType<AsyncBusinessStore["changeGraphRelease"]>>;
        if (graphReleaseMatch[2]) {
          const releaseId = id(graphReleaseMatch[2]);
          if (graphReleaseMatch[3] === "publish") {
            const expectedInputChanges = readBusinessGraphInputChanges((await body()).expectedInputChanges);
            if (!expectedInputChanges) return response({ code: "GRAPH_SHADOW_EXPECTATION_INVALID", message: "预期物料变化格式无效" }, 400);
            result = await business.changeGraphRelease(systemId, { kind: "publish", id: releaseId, expectedInputChanges });
            if(result.error==="stale"){
              const owner=foremanMailboxBindingScope(request)?.graphOwner;
              if(owner||(!mailboxRequest&&principal?.role==="admin")){
                const review=await reviewFrozenDraft(business,(await management.start()).resources,systemId,releaseId,owner,mailboxTransaction);
                if(review)return owner?response(review,202):response({...staleGraphConflict,...review},409);
              }
            }
          } else {
            const owner=foremanMailboxBindingScope(request)?.graphOwner;
            const start=owner?undefined:(await business.listGraphReleases(systemId,false))?.baseRevision;
            const expected=(await body()).expectedRevision;
            const guard=owner?await graphGuard(business,owner,systemId,expected,false):undefined;
            if(owner&&!guard)return response(graphReadRequired,409);
            const expectedRevision=guard?.read.graph??expected??start;
            result = await business.changeGraphRelease(systemId, { kind: "rollback", id: releaseId, expectedRevision,guard });
            if(result.error==="stale"&&(owner||(!mailboxRequest&&principal?.role==="admin"))){
              const review=await reviewLegacyMove(business,(await management.start()).resources,systemId,"rollback",expectedRevision,start,releaseId,guard,mailboxTransaction);
              if(review)return owner?response(review,202):response({...staleGraphConflict,...review},409);
            }
          }
        } else {
          const input = await body();
          const error = validateAsyncGraph(input.graph);
          if (error) return response({ error }, 400);
          const offlineSamples = readGraphShadowCases(input.offlineSamples, true);
          if (!offlineSamples) return response({ code: "GRAPH_OFFLINE_SAMPLES_INVALID", message: "离线样本格式无效" }, 400);
          result = await business.changeGraphRelease(systemId, { kind: "draft", graph: input.graph as Record<string, unknown>, offlineSamples, expectedRevision: input.expectedRevision });
        }
        if (result.release) {
          if(graphOwner&&graphReleaseMatch[2])await observeProduction(business,graphOwner,systemId,undefined,result.release.id);
          return response(result.release, graphReleaseMatch[2] ? 200 : 201);
        }
        if (result.error === "architecture") return response(architectureGraphConflict, 409);
        if (result.error === "stale") return response(staleGraphConflict, 409);
        if (result.error === "offline-required") return response({ code: "GRAPH_OFFLINE_SHADOW_REQUIRED", message: "已声明的离线样本须通过影子执行" }, 409);
        if (result.error === "offline-samples") return response({ code: "GRAPH_OFFLINE_SAMPLES_INVALID", message: "离线样本必须关联本图的 Operator" }, 400);
        if (result.error === "shadow") return response({ code: "GRAPH_SHADOW_FAILED", message: "样本回放发现物料输入变化", shadow: result.shadow }, 409);
        if (result.error === "units") return response({ code: "GRAPH_RELEASE_UNITS_INVALID", message: "图中的工位必须属于当前业务系统且类型匹配" }, 400);
        return response({ error: "business system or graph release was not found" }, 404);
      }
      if (graphMatch && method === "GET") {
        const systemId = id(graphMatch[1]);
        const system = await business.getBusinessSystem(systemId);
        if (!system) return response({ error: "business system was not found" }, 404);
        if (!(await visibleAsyncSystem(systemId))) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该业务系统权限" }, 403);
        const units = await business.listBusinessUnits(systemId);
        const scope = await systemScope(systemId);
        const visibleUnits = scope.whole ? units : units.filter((unit) => Boolean(unit.projectId && scope.projectIds.has(unit.projectId)));
        const visibleUnitIds = new Set(visibleUnits.map((unit) => unit.id));
        const graph = system.metadata.graph && typeof system.metadata.graph === "object" ? system.metadata.graph as Record<string, unknown> : undefined;
        const architecture = readBusinessArchitecture(system);
        if (setupScope?.projectId && architecture) {
          const view = setupRead(system, units, setupScope.projectId);
          return response({ ...architectureGraph(view.architecture), productionArchitecture: view.architecture });
        }
        if (architecture) {
          const visibleArchitecture = visibleBusinessArchitecture(architecture, scope.whole ? undefined : visibleUnitIds);
          return response({ ...architectureGraph(visibleArchitecture), productionArchitecture: visibleArchitecture, canonicalProductionUnitCount: architecture.units.length });
        }
        if (graph && !scope.whole) {
          const nodes = Array.isArray(graph.nodes) ? graph.nodes.filter((node) => node && typeof node === "object" && visibleUnitIds.has(String((node as Record<string, unknown>).id))) : [];
          const edges = Array.isArray(graph.edges) ? graph.edges.filter((edge) => edge && typeof edge === "object" && visibleUnitIds.has(String((edge as Record<string, unknown>).source)) && visibleUnitIds.has(String((edge as Record<string, unknown>).target))) : [];
          return response({ ...graph, nodes, edges });
        }
        return response(graph ?? { nodes: visibleUnits.map((unit) => ({ id: unit.id, type: unit.kind, label: unit.name, status: unit.status })), edges: [] });
      }
      if (graphMatch && (method === "POST" || method === "PATCH")) {
        const denied = roleDenied("operator", "foreman");
        if (denied) return denied;
        const systemId = id(graphMatch[1]);
         if (!hasWholeSystemScope(systemId)) return response({ code: "FORBIDDEN_SCOPE", message: "只有业务系统范围凭据可以修改业务图" }, 403);
        const start=graphOwner?undefined:(await business.listGraphReleases(systemId,false))?.baseRevision;
        const input = await body();
        if (input.architecture !== undefined) return applySetup("graph", systemId, input);
        if (setupScope?.projectId && (await business.listBusinessUnits(systemId)).some(u => u.projectId !== setupScope.projectId)) {
          return response({ code: "FORBIDDEN_SCOPE", message: "跨项目的旧图需由系统级 Foreman 编辑，请改用 architecture" }, 403);
        }
        const graph = input.graph && typeof input.graph === "object" ? input.graph as Record<string, unknown> : input;
        const graphError = validateAsyncGraph(graph);
        if (graphError) return response({ error: graphError }, 400);
        const guard=graphOwner?await graphGuard(business,graphOwner,systemId,input.expectedRevision,false):undefined;
        if(graphOwner&&!guard)return response(graphReadRequired,409);
        const expectedRevision=guard?.read.graph??input.expectedRevision??start;
        const result = await business.changeGraphRelease(systemId, { kind: "apply",guard,expectedRevision,
          graph });
        if(result.release&&graphOwner)await observeProduction(business,graphOwner,systemId,undefined,result.release.id);
        if(result.error==="stale"&&(guard||(!mailboxRequest&&principal?.role==="admin"))){
          const review=await reviewLegacyMove(business,(await management.start()).resources,systemId,"graph",expectedRevision,start,graph,guard,mailboxTransaction);
          if(review)return graphOwner?response(review,202):response({...staleGraphConflict,...review},409);
        }
        if (result.error === "architecture") return response(architectureGraphConflict, 409);
        if (result.error === "stale") return response(staleGraphConflict, 409);
        if (result.error === "offline-required") return response({ code: "GRAPH_OFFLINE_SHADOW_REQUIRED", message: "已声明的离线样本须通过影子执行，请使用图版本发布入口" }, 409);
        if (result.error === "shadow") return response({ code: "GRAPH_SHADOW_FAILED", message: "样本回放发现物料输入变化", shadow: result.shadow }, 409);
        if (result.error === "units") return response({ error: "graph nodes must reference matching units in the business system" }, 400);
        const item = result.release ? await business.getBusinessSystem(systemId) : undefined;
        return item ? response(item) : response({ error: "business system was not found" }, 404);
      }
      if (url.pathname === "/api/async/projects" && method === "GET") {
        const systemId = url.searchParams.get("business_system_id");
        if (systemId && principal?.scoped && !explicitSystemScope(principal, systemId)) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该业务系统权限" }, 403);
        const projects = await business.listProjects(systemId ?? undefined);
        const visible = principal?.scoped && principal.role !== "admin" ? (await Promise.all(projects.map(async (project) => await visibleAsyncProject(project.id) ? project : undefined))).filter((project): project is NonNullable<typeof project> => Boolean(project)) : projects;
        return response({ items: await Promise.all(visible.map(asyncProjectView)) });
      }
      if (url.pathname === "/api/async/projects" && method === "POST") {
        const denied = roleDenied("operator");
        if (denied) return denied;
        const input = await body();
        const businessSystemId = typeof input.businessSystemId === "string" ? input.businessSystemId : typeof input.business_system_id === "string" ? input.business_system_id : undefined;
        if (businessSystemId && !await business.getBusinessSystem(businessSystemId)) return response({ error: "business system was not found" }, 404);
         if (businessSystemId && principal?.scoped && !explicitSystemScope(principal, businessSystemId)) return response({ code: "FORBIDDEN_SCOPE", message: "只有业务系统范围凭据可以创建项目" }, 403);
        return response(await business.createProject({ businessSystemId, name: String(input.name ?? "Project"), metadata: input.metadata && typeof input.metadata === "object" ? input.metadata as Record<string, unknown> : {} }), 201);
      }
      if (url.pathname === "/api/async/projects/intake" && method === "POST") {
        const denied = roleDenied("operator");
        if (denied) return denied;
        const uploaded = new Map<string, string>();
        const input = await intakeBody(request, storage.blob, uploaded);
        const text = (value: unknown) => typeof value === "string" && value.trim() ? value.trim() : undefined;
        const businessSystemId = text(input.businessSystemId ?? input.business_system_id);
        if (principal?.scoped && principal.role !== "admin" && (!businessSystemId || !hasWholeSystemScope(businessSystemId))) {
          return response({ code: "FORBIDDEN_SCOPE", message: "只有业务系统范围凭据可以接入项目" }, 403);
        }
        const rawRepo = text(input.repoUrl ?? input.repo_url);
        const repoUrl = repositoryReference(rawRepo, "intake");
        if (rawRepo && !repoUrl) return response({ error: "invalid project repository reference" }, 400);
        const localFolder = text(input.localFolder ?? input.local_folder);
        const fileRef = text(input.fileRef ?? input.file_ref);
        const fileRefs = [...stringRefs(input.file_refs), ...stringRefs(input.uploaded_file_refs)].filter((ref) => ref.trim());
        const requirements = text(input.requirements);
        if (!repoUrl && !localFolder && !fileRef && !fileRefs.length && !requirements) return response({ error: "one project source or requirements is required" }, 400);
        const name = text(input.name ?? input.project_name) ?? repoUrl?.split("/").at(-1)?.replace(/\.git$/i, "") ?? "新项目";
        const intake = await business.onboardProject({ name, businessSystemId, requirements, repoUrl, localFolder, fileRef, fileRefs, uploaded });
        if (!intake) return response({ error: "business system was not found" }, 404);
        const configured = (await business.listHarnessProfiles()).some((profile) => profile.role === "foreman");
        dispatch("foreman", intake.envelope.id, business, dispatchers);
        return response({
          ...intake.project, project_id: intake.project.id, foreman_inbox_id: intake.envelope.id,
          state: configured ? "accepted" : "waiting_foreman", setup_required: !configured, foreman_setup_required: !configured,
        }, 201);
      }
      const projectMatch = url.pathname.match(/^\/api\/async\/projects\/([^/]+)$/);
      if (projectMatch && (method === "GET" || method === "PATCH")) {
        const project = await business.getProject(id(projectMatch[1]));
        if (project && !(await visibleAsyncProject(project.id))) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该项目权限" }, 403);
        if (!project) return response({ error: "project was not found" }, 404);
        if (method === "GET") return response(await asyncProjectView(project));
        const denied = roleDenied("foreman");
        if (denied) return denied;
        const input = await body();
        const update: import("./models").ProjectUpdate = {};
        if (input.name !== undefined) {
          if (typeof input.name !== "string" || !input.name.trim() || input.name.trim().length > 200) return response({ error: "name must be a non-empty string up to 200 characters" }, 400);
          update.name = redactError(input.name.trim());
        }
        if (input.requirements !== undefined) {
          if (input.requirements !== null && (typeof input.requirements !== "string" || input.requirements.length > 20000)) return response({ error: "requirements must be a string up to 20000 characters" }, 400);
          update.requirements = input.requirements === null ? null : redactError(input.requirements.trim());
        }
        if (input.sources !== undefined) {
          if (!Array.isArray(input.sources)) return response({ error: "sources must be an array" }, 400);
          const sourceIds = new Set((await business.listProjectSources(project.id)).map((source) => source.id));
          const patches = [];
          for (const item of input.sources) {
            if (!item || typeof item !== "object" || typeof item.id !== "string" || !sourceIds.has(item.id)) return response({ error: "each source patch requires a source id from this project" }, 400);
            if (item.remove !== undefined) {
              if (item.remove !== true || Object.keys(item).some((key) => key !== "id" && key !== "remove")) return response({ error: "a source removal requires only the source id and remove: true" }, 400);
              patches.push({ id: item.id, remove: true } as const);
              continue;
            }
            const patch: { id: string; repoUrl?: string | null; fileRef?: string | null; metadata?: Record<string, unknown> } = { id: item.id };
            if (item.repo_url !== undefined) {
              if (item.repo_url !== null && (!repositoryReference(item.repo_url, "intake") || typeof item.repo_url !== "string")) return response({ error: "source repository reference is invalid" }, 400);
              patch.repoUrl = item.repo_url === null ? null : repositoryReference(item.repo_url, "intake");
            }
            if (item.file_ref !== undefined) {
              if (item.file_ref !== null && (typeof item.file_ref !== "string" || !item.file_ref.trim() || /[\u0000-\u001f\u007f]/.test(item.file_ref) || /^(?:file|data|blob|javascript):/i.test(item.file_ref) || /^(?:[A-Za-z]:[\\/]|[\\/]{1,2})/.test(item.file_ref))) return response({ error: "source file reference is invalid" }, 400);
              patch.fileRef = item.file_ref === null ? null : item.file_ref.trim();
            }
            if (item.metadata !== undefined) {
              if (!item.metadata || typeof item.metadata !== "object" || Array.isArray(item.metadata)) return response({ error: "source metadata must be an object" }, 400);
              patch.metadata = item.metadata as Record<string, unknown>;
            }
            patches.push(patch);
          }
          update.sources = patches;
        }
        try {
          const updated = await business.updateProject(project.id, update);
          return updated ? response(await asyncProjectView(updated)) : response({ error: "project was not found" }, 404);
        } catch (error) {
          return response({ error: redactError(error instanceof Error ? error.message : "project update failed") }, 400);
        }
      }
      const projectArtifacts = url.pathname.match(/^\/api\/async\/projects\/([^/]+)\/artifacts$/);
      const artifactFile = url.pathname.match(/^\/api\/async\/projects\/([^/]+)\/artifacts\/([^/]+)\/files\/(sha256:[0-9a-f]{64})$/);
      if (artifactFile && method === "GET") {
        const projectId = id(artifactFile[1]);
        if (!(await visibleAsyncProject(projectId))) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该项目权限" }, 403);
        const digest = artifactFile[3];
        const grant = await business.projectArtifactFile(projectId, id(artifactFile[2]), digest);
        if (!grant) return response({ error: "artifact file was not found" }, 404);
        const path = await legacy.warehouse.ensureLocal(digest);
        const file = lstatSync(path, { throwIfNoEntry: false });
        if (!file?.isFile() || file.size !== grant.size) return response({ error: "artifact file was not found" }, 404);
        const declaredMediaType = grant.mediaType && grant.mediaType !== "application/octet-stream" ? grant.mediaType : undefined;
        const namedMediaType = mediaTypeOf(grant.path ?? digest);
        const mediaType = declaredMediaType ?? (namedMediaType !== "application/octet-stream"
          ? namedMediaType
          : mediaTypeFromBytes(new Uint8Array(await Bun.file(path).slice(0, 1024).arrayBuffer())) ?? namedMediaType);
        const filename = fileDownloadName(grant.path, mediaType, `artifact-${artifactFile[2]}`);
        return new Response(Bun.file(path), { headers: {
          "content-type": mediaType,
          "x-content-type-options": "nosniff",
          "cache-control": "no-store",
          "content-disposition": "attachment; filename*=UTF-8''" + encodeURIComponent(filename),
        } });
      }
      if (projectArtifacts && method === "GET") { if (!(await visibleAsyncProject(id(projectArtifacts[1])))) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该项目权限" }, 403); return response({ items: await business.listArtifacts(id(projectArtifacts[1])) }); }
      if (projectArtifacts && method === "POST") {
        const denied = roleDenied("foreman");
        if (denied) return denied;
        const projectId = id(projectArtifacts[1]);
        const project = await business.getProject(projectId);
        if (!project) return response({ error: "project was not found" }, 404);
        if (!(await visibleAsyncProject(projectId))) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该项目权限" }, 403);
        const input = await body();
        if (typeof input.kind !== "string" || typeof input.ref !== "string") return response({ error: "kind and ref are required" }, 400);
        const producer = input.producer && typeof input.producer === "object" ? input.producer as Artifact["producer"] : undefined;
        if (!isMachineProducerProof(producer)) return response({ code: "MACHINE_PRODUCER_REQUIRED", message: "新业务产物必须带有 Machine 生产证明" }, 400);
        return response({ code: "MACHINE_OUTPUT_MACHINE_ONLY", message: "业务产物只能由 Machine 工具收货" }, 403);
      }
      if (url.pathname === "/api/async/talk" && method === "POST") {
        const denied = roleDenied("foreman", "operator");
        if (denied) return denied;
        const input = await body();
        if (typeof input.body !== "string" || !input.body.trim()) return response({ error: "body is required" }, 400);
        const metadata = input.metadata && typeof input.metadata === "object" ? input.metadata as Record<string, unknown> : {};
        const metadataSystemId = typeof metadata.business_system_id === "string" ? metadata.business_system_id : undefined;
        const metadataProjectId = typeof metadata.project_id === "string" ? metadata.project_id : undefined;
        if (input.foreman_session_id !== undefined && metadata.foreman_session_id !== undefined
          && metadata.foreman_session_id !== input.foreman_session_id) return conversationUnavailable();
        if (input.foreman_session_id !== undefined) metadata.foreman_session_id = input.foreman_session_id;
        // This route always creates a new root. Only the append route can bind to an existing inbox.
        if (metadata.append_to_inbox_id !== undefined) return conversationUnavailable();
        const rejected = await checkConversationTarget(business, principal?.role === "admin" && !mailboxRequest,
          metadata.foreman_session_id, metadataSystemId, metadataProjectId);
        if (rejected) return rejected;
        if (metadataSystemId && !(await visibleAsyncSystem(metadataSystemId))) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该业务系统权限" }, 403);
        if (metadataProjectId) {
          const project = await business.getProject(metadataProjectId);
          if (!project || (metadataSystemId && project.businessSystemId !== metadataSystemId)) return response({ code: "PROJECT_SYSTEM_MISMATCH", message: "project_id must belong to business_system_id" }, 400);
          if (!(await visibleAsyncProject(metadataProjectId))) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该项目权限" }, 403);
        }
        if (principal?.scoped && principal.role !== "admin" && (!metadataSystemId || (!explicitSystemScope(principal, metadataSystemId) && !metadataProjectId))) {
          return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据必须绑定业务系统或项目范围" }, 403);
        }
        const role = typeof input.role === "string" ? input.role : "user";
        const queued = await business.enqueueForemanTalk({ body: input.body.trim(), role, metadata }, undefined, role === "user");
        if (!(await business.listHarnessProfiles()).some((profile) => profile.role === "foreman") && foremanUnavailableGraceSeconds() === 0) await business.ensureForemanUnavailableCard(queued.envelope.id, 0);
        dispatch("foreman", queued.envelope.id, business, dispatchers);
        return response(queued, 202);
      }
      if (url.pathname === "/api/async/talk" && method === "GET") {
        const messages = await business.listTalkMessages(listLimit(url.searchParams.get("limit")));
        return response({ items: (await Promise.all(messages.map(async (message) => await visibleTalk(message) ? message : undefined))).filter((message): message is NonNullable<typeof message> => Boolean(message)) });
      }
      if (url.pathname === "/api/async/foreman/inbox" && method === "GET") {
        const denied = roleDenied("foreman");
        if (denied) return denied;
        const inbox = await business.listForemanInbox(listLimit(url.searchParams.get("limit")));
        return response({ items: (await Promise.all(inbox.map(async (item) => await visibleForeman(item) ? item : undefined))).filter((item): item is NonNullable<typeof item> => Boolean(item)) });
      }
      const foremanAction = url.pathname.match(/^\/api\/async\/foreman\/inbox\/([^/]+)\/(claim|complete)$/);
      if (foremanAction && method === "POST") {
        const denied = roleDenied("foreman");
        if (denied) return denied;
        const existing = await business.getForemanMessage(id(foremanAction[1]));
        if (existing && (await business.getTalkMessage(existing.messageId))?.metadata.foreman_session_id) return conversationUnavailable();
        if (existing && !(await visibleForeman(existing))) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该业务范围权限" }, 403);
        const item = foremanAction[2] === "claim"
          ? await business.claimForemanMessage(foremanAction[1])
          : await business.completeForemanMessage(foremanAction[1]);
        return item ? response(item) : response({ error: "Foreman message was not found or is no longer actionable" }, 404);
      }
      const foremanReply = url.pathname.match(/^\/api\/async\/foreman\/inbox\/([^/]+)\/reply$/);
      if (foremanReply && method === "POST") {
        const denied = roleDenied("foreman");
        if (denied) return denied;
        const existing = await business.getForemanMessage(id(foremanReply[1]));
        if (existing && (await business.getTalkMessage(existing.messageId))?.metadata.foreman_session_id) return conversationUnavailable();
        if (existing && !(await visibleForeman(existing))) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该业务范围权限" }, 403);
        const input = await body();
        if (typeof input.body !== "string" || !input.body.trim()) return response({ error: "body is required" }, 400);
        const inboxId = id(foremanReply[1]);
        const replied = await business.replyForemanMessage(inboxId, input.body.trim(), input.metadata && typeof input.metadata === "object" ? input.metadata as Record<string, unknown> : {});
        if (!replied) return response({ error: "Foreman message was not found or is no longer actionable" }, 404);
        const origin = (await business.getTalkMessage(replied.envelope.messageId))?.metadata;
        if (origin?.signal_kind === "permission_request" && typeof origin.run_id === "string" && typeof origin.unit_run_id === "string"
          && await business.resumeForemanAction(origin.run_id, origin.unit_run_id, inboxId)) {
          await dispatchControlEffects({ interrupted: [], dispatchRunIds: [origin.run_id] });
        }
        return response(replied);
      }
      if (url.pathname === "/api/async/foreman/plan-mode" && method === "PATCH") {
        const denied = roleDenied("foreman");
        if (denied) return denied;
        const input = await body();
        if (typeof input.enabled !== "boolean") return response({ error: "enabled must be a boolean" }, 400);
        await business.setForemanPlanMode(input.enabled);
        return response({ enabled: input.enabled });
      }
      const foremanContinue = url.pathname.match(/^\/api\/web\/foreman\/inbox\/([^/]+)\/continue$/);
      const cancelledRetry = url.pathname.match(/^\/api\/web\/foreman\/cancelled\/([^/]+)\/retry$/);
      if ((foremanContinue && method === "POST")
        || ((url.pathname === "/api/web/foreman/cancelled" || url.pathname === "/api/web/foreman/history") && method === "GET")
        || (cancelledRetry && method === "POST")) {
        const denied = roleDenied("foreman");
        if ((foremanContinue || cancelledRetry) && denied) return denied;
        if (webSystemFilter === "" || webProjectFilter === "") return response({ code: "INVALID_SCOPE", error: "业务范围标识不能为空" }, 400);
        if (webSystemFilter && !await visibleAsyncSystem(webSystemFilter)) return response({ code: "FORBIDDEN_SCOPE", error: "无法读取该业务系统" }, 403);
        if (webProjectFilter && !await visibleAsyncProject(webProjectFilter)) return response({ code: "FORBIDDEN_SCOPE", error: "无法读取该项目" }, 403);
        if (webSystemFilter && webProjectFilter && (await business.getProject(webProjectFilter))?.businessSystemId !== webSystemFilter) {
          return response({ code: "PROJECT_SYSTEM_MISMATCH", error: "项目不属于该业务系统" }, 400);
        }
        if (foremanContinue) {
          let inboxId: string;
          try { inboxId = id(foremanContinue[1]); } catch { return response({ code: "FOREMAN_TURN_NOT_FOUND", error: "厂长轮次不存在" }, 404); }
          const original = await business.getForemanMessage(inboxId);
          const source = original && await business.getTalkMessage(original.messageId);
          if (!original || !source) return response({ code: "FOREMAN_TURN_NOT_FOUND", error: "厂长轮次不存在" }, 404);
          if (!await visibleForeman(original)) return response({ code: "FORBIDDEN_SCOPE", error: "当前凭据没有该轮次权限" }, 403);
          if (original.status !== "failed") return response({ code: "FOREMAN_SESSION_NOT_FAILED", error: "只有失败的厂长会话可以继续" }, 409);
          const continued = await business.retryForemanMessage(inboxId, "human", "continue");
          if (!continued) return response({ code: "FOREMAN_SESSION_NOT_FAILED", error: "该厂长会话当前无法继续，请刷新后查看最新状态" }, 409);
          const retryForeman = dispatchers.retryForeman;
          if (retryForeman) void Promise.resolve(retryForeman(continued.id, business)).catch(() => undefined);
          else dispatch("foreman", continued.id, business, dispatchers, true);
          const [message] = await projectForemanTalkSources(business.db, [source]);
          const { text: _text, ...state } = continued;
          return response({ foremanTurn: { ...state, cancellable: true }, message }, 202);
        }
        if (cancelledRetry) {
          let inboxId: string;
          try { inboxId = id(cancelledRetry[1]); } catch { return response({ code: "FOREMAN_TURN_NOT_FOUND", error: "厂长轮次不存在" }, 404); }
          const original = await business.getForemanMessage(inboxId);
          if (!original) return response({ code: "FOREMAN_TURN_NOT_FOUND", error: "厂长轮次不存在" }, 404);
          if (!await visibleForeman(original)) return response({ code: "FORBIDDEN_SCOPE", error: "当前凭据没有该轮次权限" }, 403);
          const result = await business.retryCancelledForemanTurn(inboxId);
          if (!("envelope" in result)) return response({ code: result.code, error: result.error }, 409);
          if (result.envelope.status === "queued") dispatch("foreman", result.envelope.id, business, dispatchers);
          const [message] = await projectForemanTalkSources(business.db, [result.message]);
          const { text: _text, ...state } = result.envelope;
          return response({ foremanTurn: { ...state, cancellable: state.status === "queued" }, message, duplicate: result.duplicate }, result.duplicate ? 200 : 202);
        }
        const cursor = readCancelledCursor(url.searchParams.get("cursor"));
        if (cursor === null) return response({ code: "INVALID_CURSOR", error: "分页游标无效" }, 400);
        if (url.pathname === "/api/web/foreman/history") {
          return response(await foremanHistoryPage(business, Number(url.searchParams.get("limit") ?? 30), cursor, visibleTalk, !denied,
            foremanPatrolEnabled((await business.getPlatformRecord("platform_settings"))?.value),
            turn => ({ ...turn, cancellable: turn.status === "queued" || turn.status === "claimed" })));
        }
        return response(await cancelledForemanPage(business.db, business.clock.now(), Number(url.searchParams.get("limit") ?? 30), cursor,
          visibleTalk, (inboxId) => business.getForemanMessage(inboxId), async (inboxId) => Boolean((await business.getPlatformRecord(cancelledRetryKey(inboxId)))?.value.inboxId),
          !denied, foremanPatrolEnabled((await business.getPlatformRecord("platform_settings"))?.value)));
      }
      const planRoute = url.pathname.match(/^\/api\/async\/foreman\/inbox\/([^/]+)\/plan(\/execute)?$/);
      if (planRoute && ((!planRoute[2] && method === "GET") || (planRoute[2] && method === "POST"))) {
        const denied = roleDenied("foreman");
        if (denied) return denied;
        const inboxId = id(planRoute[1]);
        const envelope = await business.getForemanMessage(inboxId);
        if (!envelope) return response({ error: "厂长轮次不存在" }, 404);
        if (!await visibleForeman(envelope)) return response({ error: "当前凭据没有该轮次权限" }, 403);
        if (!planRoute[2]) return response({ plan: await business.getForemanPlan(inboxId) ?? null });
        const input = await body();
        if (typeof input.version !== "number" || !Number.isSafeInteger(input.version) || input.version < 1) return response({ error: "计划版本无效" }, 400);
        const result = await business.executeForemanPlan(inboxId, input.version);
        if (result.code !== 200) return response({ error: result.code === 404 ? "计划不存在" : "计划尚未定稿或版本已更新" }, result.code);
        if (result.queued) dispatch("foreman", result.queued.envelope.id, business, dispatchers);
        const executionEnvelope = result.queued?.envelope
          ?? await business.getForemanMessage(result.plan.executionInboxId ?? inboxId);
        return response({ plan: result.plan, enabled: result.enabled, message: result.queued?.message,
          ...(executionEnvelope ? { foremanTurn: { id: executionEnvelope.id, messageId: executionEnvelope.messageId,
            status: executionEnvelope.status, createdAt: executionEnvelope.createdAt, queuedAt: executionEnvelope.queuedAt,
            claimedAt: executionEnvelope.claimedAt, startedAt: executionEnvelope.startedAt, lastEventAt: executionEnvelope.lastEventAt,
            completedAt: executionEnvelope.completedAt, elapsedMs: executionEnvelope.elapsedMs,
            businessStatus: executionEnvelope.businessStatus, businessReason: executionEnvelope.businessReason,
            cancellable: executionEnvelope.status === "queued" || executionEnvelope.status === "claimed" } } : {}) });
      }
      const foremanCancel = url.pathname.match(/^\/api\/async\/foreman\/inbox\/([^/]+)\/cancel$/);
      if (foremanCancel && method === "POST") {
        const denied = roleDenied("foreman");
        if (denied) return denied;
        const inboxId = id(foremanCancel[1]);
        const existing = await business.getForemanMessage(inboxId);
        if (!existing) return response({ error: "Foreman message was not found" }, 404);
        if (!(await visibleForeman(existing))) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该业务范围权限" }, 403);
        const current = await business.cancelForemanMessage(inboxId);
        if (current?.status !== "cancelled") return response({ code: "FOREMAN_TURN_NOT_CANCELLABLE", error: "该厂长轮次已结束，无法取消" }, 409);
        await dispatchers.cancelForeman?.(inboxId);
        const { text: _text, ...state } = current;
        const source = await business.getTalkMessage(current.messageId);
        const retry = source ? await cancelledRetryInfo(business.db, inboxId, source,
          async id => Boolean((await business.getPlatformRecord(cancelledRetryKey(id)))?.value.inboxId), true,
          foremanPatrolEnabled((await business.getPlatformRecord("platform_settings"))?.value))
          : { retryAvailable: false, retryReason: "找不到原厂长消息" };
        return response({ foremanTurn: { ...state, cancellable: false }, ...retry });
      }
      const foremanPause = url.pathname.match(/^\/api\/async\/foreman\/inbox\/([^/]+)\/(pause|resume)$/);
      if (foremanPause && method === "POST") {
        const denied = roleDenied("operator");
        if (denied) return denied;
        const inboxId = id(foremanPause[1]);
        const current = await business.getForemanMessage(inboxId);
        if (!current) return response({ error: "厂长轮次不存在" }, 404);
        const message = await business.getTalkMessage(current.messageId);
        const systemId = typeof message?.metadata?.business_system_id === "string" ? message.metadata.business_system_id : undefined;
        if (!message || !await visibleTalk(message) || systemId && !hasWholeSystemScope(systemId)) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该厂长轮次权限" }, 403);
        const next = foremanPause[2] === "pause" ? await business.pauseForemanMessage(inboxId) : await business.resumeForemanMessage(inboxId);
        if (!next) return response({ error: "厂长轮次不存在" }, 404);
        if (foremanPause[2] === "pause") void Promise.resolve().then(() => dispatchers.cancelForeman?.(inboxId)).catch(() => undefined);
        else if (next.status === "queued") dispatch("foreman", inboxId, business, dispatchers, true);
        return response({ foremanTurn: { ...next, cancellable: next.status === "queued" } });
      }
      const improvementMatch = url.pathname.match(/^\/api\/async\/business-systems\/([^/]+)\/improvements(?:\/([^/]+))?$/);
      if (improvementMatch && method === "GET") {
        const systemId = id(improvementMatch[1]);
        if (!(await visibleAsyncSystem(systemId))) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该业务系统权限" }, 403);
        const items = await business.listImprovements(systemId);
        const scope = await systemScope(systemId);
        return response({ items: scope.whole ? items : items.filter((item) => typeof item.projectId === "string" && scope.projectIds.has(item.projectId)) });
      }
      if (improvementMatch && method === "POST") {
        const denied = roleDenied("operator", "foreman");
        if (denied) return denied;
        const input = await body();
        if (typeof input.feedback !== "string" || !input.feedback.trim()) return response({ error: "feedback is required" }, 400);
         const systemId = id(improvementMatch[1]);
         if (typeof input.project_id === "string") {
           const project = await business.getProject(input.project_id);
           if (!project || project.businessSystemId !== systemId) return response({ code: "PROJECT_SYSTEM_MISMATCH", message: "project_id must belong to the business system" }, 400);
         }
         if (!hasWholeSystemScope(systemId) && (typeof input.project_id !== "string" || !(await visibleAsyncProject(input.project_id)))) return response({ code: "FORBIDDEN_SCOPE", message: "project-only 凭据只能操作自己的项目" }, 403);
        try {
          const projectId = typeof input.project_id === "string" ? input.project_id : undefined;
          const queued = await business.enqueueForemanTalk({
            body: input.feedback.trim(), metadata: { source: "business-improvement", business_system_id: systemId, project_id: projectId },
          }, {
            businessSystemId: systemId, projectId,
            sourceRunId: typeof input.source_run_id === "string" ? input.source_run_id : undefined,
            artifactRefs: stringRefs(input.artifact_refs), materialRefs: stringRefs(input.material_refs),
            feedback: input.feedback.trim(),
          });
          dispatch("foreman", queued.envelope.id, business, dispatchers);
          return response(queued.improvement, 201);
        } catch (error) { return runtimeProcedureError(error); }
      }
      if (improvementMatch && method === "PATCH" && improvementMatch[2]) {
        const denied = roleDenied("foreman");
        if (denied) return denied;
        const systemId = id(improvementMatch[1]);
        if (!hasWholeSystemScope(systemId)) return response({ code: "FORBIDDEN_SCOPE", message: "只有业务系统范围凭据可以执行改进方案" }, 403);
        const improvementId = id(improvementMatch[2]);
        const current = (await business.listImprovements(systemId)).find((item) => item.id === improvementId);
        if (!current) return response({ error: "improvement was not found" }, 404);
        const input = await body();
        let pin: Awaited<ReturnType<AsyncBusinessKernel["pin"]>>;
        if (current.status === "requested" && (input.decision === "new_run" || input.decision === "combined")) {
          const system = await business.getBusinessSystem(systemId);
          if (!system) return response({ error: "business system was not found" }, 404);
          const needsAcceptance = await admissionDenied(systemId);
          if (needsAcceptance) return needsAcceptance;
          try { pin = await kernel.pin(system, { runInputs: current.materialRefs, database: mailboxTransaction?.store.db }); }
          catch (error) { return response({ code: "BUSINESS_KERNEL_INVALID", message: redactError(error instanceof Error ? error.message : String(error)) }, 400); }
        }
        try {
          const updated = await business.planImprovement(systemId, improvementId, input, pin ? { ...pin } : undefined);
          if (!updated) return response({ error: "improvement was not found" }, 404);
          const { interrupted, dispatchRunIds, ...view } = updated;
          await dispatchControlEffects({ interrupted, dispatchRunIds });
          return response(view);
        } catch (error) { return runtimeProcedureError(error); }
      }
      const permissionResponseMatch = url.pathname.match(/^\/api\/async\/business-systems\/([^/]+)\/runs\/([^/]+)\/unit-runs\/([^/]+)\/permission-responses$/);
      if (permissionResponseMatch && method === "POST") {
        const inboxId = foremanMailboxPermissionResponseInbox(request);
        if (!mailboxRequest || !inboxId) return response({ code: "FORBIDDEN_ROLE" }, 403);
        const businessSystemId = id(permissionResponseMatch[1]);
        const runId = id(permissionResponseMatch[2]);
        const unitRunId = id(permissionResponseMatch[3]);
        const { signal_id: signalId, decision, reason, next_step: nextStep } = await body();
        if (typeof signalId !== "string" || (decision !== "revise" && decision !== "denied")
          || typeof reason !== "string" || !reason.trim() || typeof nextStep !== "string" || !nextStep.trim()) {
          return response({ code: "PERMISSION_RESPONSE_INVALID" }, 400);
        }
        const result = await business.respondToOperatorPermission({
          businessSystemId, runId, unitRunId, signalId, inboxId, decision, reason: redactError(reason), nextStep: redactError(nextStep),
        });
        if (!result) return response({ code: "PERMISSION_RESPONSE_NOT_PENDING" }, 409);
        if (result.resumed) await dispatchControlEffects({ interrupted: [], dispatchRunIds: [runId] });
        return response({ runId, unitRunId, resumed: result.resumed }, 201);
      }
      const permissionGrantMatch = url.pathname.match(/^\/api\/async\/business-systems\/([^/]+)\/runtime\/permission-grants$/);
      if (permissionGrantMatch && method === "POST") {
        const denied = roleDenied("foreman");
        if (denied) return denied;
        const systemId = id(permissionGrantMatch[1]);
        if (!hasWholeSystemScope(systemId)) return response({ code: "FORBIDDEN_SCOPE", message: "只有业务系统范围凭据可以授予 Operator 权限" }, 403);
        const input = await body();
        if (typeof input.target_id !== "string" || !input.target_id.trim() || !input.grant || typeof input.grant !== "object" || Array.isArray(input.grant)) return response({ error: "target_id and grant are required" }, 400);
        if (input.scope !== undefined && input.scope !== "future" && input.scope !== "queued" && input.scope !== "running") return response({ error: "scope must be future, queued, or running" }, 400);
        const target = await business.getBusinessUnit(input.target_id);
        if (!target || target.businessSystemId !== systemId || target.kind !== "operator") return response({ error: "permission grant target was not found in this business system" }, 404);
        const mailboxProject = foremanMailboxPermissionGrantScope(request)?.projectId;
        if (mailboxProject) {
          const requestedSignal = typeof input.signal_id === "string" ? await business.db.query<{ unit_run_id: string }>(foremanPermissionGrantSignalQuery).get(input.signal_id, target.id, mailboxProject) : undefined;
          if (target.projectId !== mailboxProject || !permissionGrantTargetMatches(input, requestedSignal)
            || (typeof input.unit_run_id === "string" && !await business.db.query(foremanPermissionGrantUnitRunQuery).get(input.unit_run_id, target.id))) {
            return response({ code: "FORBIDDEN_SCOPE", message: "权限授权目标不在当前项目范围内" }, 403);
          }
        }
        let requestedGrant;
        try { requestedGrant = validateOperatorSandboxGrant(input.grant); }
        catch (error) { return response({ error: redactError(error instanceof Error ? error.message : "invalid permission grant") }, 400); }
        const service = business as unknown as { grantOperatorPermission?: (input: Record<string, unknown>) => Promise<unknown>; grantRuntimePermissions?: (input: Record<string, unknown>) => Promise<unknown> };
        const grantRuntimePermissions = service.grantOperatorPermission ?? service.grantRuntimePermissions;
        if (!grantRuntimePermissions) return response({ error: "runtime permission grants are unavailable" }, 501);
        try {
          const result = await grantRuntimePermissions.call(business, {
            businessSystemId: systemId, targetId: input.target_id, targetKind: "operator", grant: requestedGrant,
            scope: input.scope, signalId: input.signal_id, unitRunId: input.unit_run_id,
            reason: typeof input.reason === "string" && input.reason.trim() ? input.reason.trim() : "Foreman permission grant",
            patchSummary: typeof input.patch_summary === "string" && input.patch_summary.trim() ? input.patch_summary.trim() : "Operator permission grant",
            createdBy: principal?.role ?? "foreman",
          });
          if (result && typeof result === "object" && "card" in result && "actionRequestId" in result) return response({ state: "needs_human", card: result.card, action_request_id: result.actionRequestId }, 202);
          if (result && typeof result === "object") {
            const effects = result as { interrupted?: RuntimeControlEffects["interrupted"]; dispatchRunIds?: string[] };
            await dispatchControlEffects({ interrupted: effects.interrupted ?? [], dispatchRunIds: effects.dispatchRunIds ?? [] });
          }
          return response(result, 201);
        } catch (error) { return runtimeProcedureError(error); }
      }
      const revisionsMatch = url.pathname.match(/^\/api\/async\/business-systems\/([^/]+)\/runtime\/(revisions|controls)(?:\/([^/]+))?$/);
      if (revisionsMatch && method === "GET") {
        const systemId = id(revisionsMatch[1]);
        if (!hasWholeSystemScope(systemId)) return response({ code: "FORBIDDEN_SCOPE", message: "只有业务系统范围凭据可以读取运行时控制" }, 403);
        return response({ items: revisionsMatch[2] === "revisions" ? await business.listRevisions(systemId) : await business.listControls(systemId) });
      }
      if (revisionsMatch && method === "POST") {
        const denied = roleDenied("foreman");
        if (denied) return denied;
        const systemId = id(revisionsMatch[1]);
        if (!hasWholeSystemScope(systemId)) return response({ code: "FORBIDDEN_SCOPE", message: "只有业务系统范围凭据可以修改运行时控制" }, 403);
        const input = await body();
        try {
          if (revisionsMatch[2] === "revisions") return response(await business.createRevision({ ...input, businessSystemId: systemId }), 201);
          return response(await business.createControl({ ...input, businessSystemId: systemId }), 201);
        } catch (error) { return runtimeProcedureError(error); }
      }
      const controlApply = url.pathname.match(/^\/api\/async\/business-systems\/([^/]+)\/runtime\/controls\/([^/]+)\/apply$/);
      if (controlApply && method === "POST") {
        const denied = roleDenied("foreman");
        if (denied) return denied;
        const systemId = id(controlApply[1]);
        if (!hasWholeSystemScope(systemId)) return response({ code: "FORBIDDEN_SCOPE", message: "只有业务系统范围凭据可以应用运行时控制" }, 403);
        try {
          const applied = await business.applyControl(systemId, id(controlApply[2]));
          if (!applied) return response({ error: "control was not found" }, 404);
          const { interrupted, dispatchRunIds, ...view } = applied;
          await dispatchControlEffects({ interrupted, dispatchRunIds });
          return response(view);
        } catch (error) { return runtimeProcedureError(error); }
      }
      const signalPath = url.pathname.match(/^\/api\/async\/operator\/signals$/);
       if (signalPath && method === "GET") { const systemId = url.searchParams.get("business_system_id"); if (systemId && !(await visibleAsyncSystem(systemId))) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该业务系统权限" }, 403); const items = await business.listOperatorSignals(systemId ?? undefined); return response({ items: principal?.scoped && principal.role !== "admin" ? (await Promise.all(items.map(async (item) => { if (!await visibleAsyncSystem(String(item.businessSystemId))) return undefined; if (hasWholeSystemScope(String(item.businessSystemId))) return item; return typeof item.projectId === "string" && await visibleAsyncProject(item.projectId) ? item : undefined; }))).filter((item): item is NonNullable<typeof item> => Boolean(item)) : items }); }
      if (signalPath && method === "POST") {
        const denied = roleDenied("operator");
        if (denied) return denied;
        const input = await body();
        const runId = input.runId ?? input.run_id;
        const unitRunId = input.unitRunId ?? input.unit_run_id;
        if (typeof runId !== "string" || typeof unitRunId !== "string") return response({ error: "run_id and unit_run_id are required" }, 400);
        const [run, unitRun] = await Promise.all([business.getBusinessRun(runId), business.getUnitRun(runId, unitRunId)]);
        const unit = unitRun && await business.getBusinessUnit(unitRun.unitId);
        if (!run || !unit || unit.businessSystemId !== run.businessSystemId) return response({ error: "unit run was not found" }, 404);
        if (!hasWholeSystemScope(run.businessSystemId) && (!unit.projectId || !(await visibleAsyncProject(unit.projectId)))) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该项目权限" }, 403);
        const signal = await business.recordOperatorSignalAndWake({
          ...input, runId, unitRunId, unitId: unit.id, businessSystemId: run.businessSystemId,
          projectId: unit.projectId, project_id: unit.projectId, dedupeKey: undefined, dedupe_key: undefined,
          source: input.source === "script" ? "script" : "harness",
        });
        if (!signal.duplicate && signal.envelope) dispatch("foreman", signal.envelope.id, business, dispatchers);
        return response(signal.signal, signal.duplicate ? 200 : 201);
      }
       if ((url.pathname === "/api/async/action-requests" || url.pathname === "/api/v1/action-requests") && method === "GET") {
         const items = await business.listActionRequests();
         return response({ items: (await Promise.all(items.map(async (item) => {
           const systemId = typeof item.payload.businessSystemId === "string" ? item.payload.businessSystemId : undefined;
           if (systemId && !(await visibleAsyncSystem(systemId))) return undefined;
           return item;
         }))).filter((item): item is NonNullable<typeof item> => Boolean(item)) });
       }
       const optionsPath = url.pathname.match(/^\/api\/async\/human-actions\/([^/]+)\/credential-options$/);
       if (optionsPath && method === "GET") {
         if (principal?.role !== "admin" || mailboxRequest || harnessDirectory) return response({ code: "FORBIDDEN_ROLE" }, 403);
         const card = (await business.listHumanActionCards(500)).find(item => item.id === id(optionsPath[1]));
         if (!card || card.kind !== "harness_credential") return response({ error: "凭据卡不存在" }, 404);
         return response(await harnessCredentialOptions(card, business, storage.secret));
       }
       const humanActionEvidencePath = url.pathname.match(/^\/api\/(?:async|v1)\/human-actions\/([^/]+)\/evidence$/);
       if (humanActionEvidencePath && method === "GET") {
         const card = (await business.listHumanActionCards(500, undefined, undefined, principal?.role !== "admin")).find((item) => item.id === id(humanActionEvidencePath[1]));
         if (!card) return response({ error: "human action card was not found" }, 404);
         if (card.businessSystemId && !(await visibleAsyncSystem(card.businessSystemId))) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该人工事项权限" }, 403);
         const unitRunId = typeof card.payload.unit_run_id === "string" ? card.payload.unit_run_id : undefined;
         const actionRequests = (await business.listActionRequests()).filter((item) => item.correlationId === card.correlationId || item.foremanInboxId === card.sourceRef || item.unitRunId === unitRunId);
         const receipts = (await Promise.all(actionRequests.map((item) => business.getActionReceipt(item.id)))).filter((item): item is NonNullable<typeof item> => Boolean(item));
         const validatorRuns = (await business.db.query("SELECT id,validator_id,request_id,card_id,status,verification_digest,reason,created_at,updated_at FROM validator_runs WHERE card_id=? ORDER BY created_at,id").all(card.id)).map((row: any) => ({ id: row.id, validatorId: row.validator_id, requestId: row.request_id, cardId: row.card_id, status: row.status, verificationDigest: row.verification_digest ?? undefined, reason: row.reason ?? undefined, createdAt: row.created_at, updatedAt: row.updated_at }));
         const events = (await business.recentEvents(500)).filter((event) => {
           if (!event.data || typeof event.data !== "object" || Array.isArray(event.data)) return false;
           const data = event.data as Record<string, unknown>;
           const refs = [card.correlationId, card.id, card.sourceRef].filter((value): value is string => Boolean(value));
           return [data.correlationId, data.correlation_id, data.id, data.cardId, data.card_id, data.unitRunId, data.unit_run_id, data.inboxId, data.inbox_id]
             .some((value) => typeof value === "string" && refs.includes(value));
         }).map((event) => {
           const data = event.data && typeof event.data === "object" && !Array.isArray(event.data) ? event.data as Record<string, unknown> : {};
           return { id: event.id, seq: event.seq, type: event.type, createdAt: event.createdAt, correlationId: typeof data.correlationId === "string" ? data.correlationId : undefined, cardId: data.id === card.id || data.cardId === card.id ? card.id : undefined, status: typeof data.status === "string" ? data.status : undefined };
         });
         return response({ card, actionRequests, receipts, validatorRuns, events });
       }
       const humanActionPath = url.pathname.match(/^\/api\/(?:async|v1)\/human-actions(?:\/([^/]+)\/(claim|answer|cancel))?$/);
       if (humanActionPath && method === "GET" && !humanActionPath[1]) {
         const items = await business.listHumanActionCards(listLimit(url.searchParams.get("limit")), undefined, undefined, principal?.role !== "admin");
         return response({ items: (await Promise.all(items.map(async (item) => {
           if (item.businessSystemId && !(await visibleAsyncSystem(item.businessSystemId))) return undefined;
           if (item.projectId && !(await visibleAsyncProject(item.projectId))) return undefined;
           return item;
         }))).filter((item): item is NonNullable<typeof item> => Boolean(item)) });
       }
       if (humanActionPath && method === "POST" && humanActionPath[1]) {
         const items = await business.listHumanActionCards(500, undefined, undefined, principal?.role !== "admin");
         const card = items.find((item) => item.id === id(humanActionPath[1]));
         if (!card) return response({ error: "human action card was not found" }, 404);
         const uploadCard = isProjectUploadCard(card);
         if (uploadCard && !canManageProjectUpload(card, mailboxRequest, principal)
           || card.businessSystemId && !(await visibleAsyncSystem(card.businessSystemId))) {
           return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该人工事项权限" }, 403);
         }
         if (card.kind === "harness_credential" && (principal?.role !== "admin" || mailboxRequest || harnessDirectory)) {
           return response({ code: "FORBIDDEN_ROLE", message: "只有管理员可以处理 Harness 凭据" }, 403);
         }
         const upload = uploadCard && humanActionPath[2] === "answer"
           ? await readProjectUploadAnswer(request, card, business.timestamp(), storage.blob, response) : undefined;
         if (upload instanceof Response) return upload;
         const input = upload ?? await body();
         const constitutionCard = card.kind === "constitution_proposal";
         if (constitutionCard && (principal?.role !== "admin" || !authenticatedConstitutionAdministrator(request) || mailboxRequest)) {
           return response({ code: "CONSTITUTION_HUMAN_REQUIRED" }, 403);
         }
         const by = constitutionCard ? managementActor(request, "admin") : typeof input.by === "string" && input.by.trim() ? input.by.trim() : "human";
         if (humanActionPath[2] === "claim") {
           const claimed = await business.claimHumanActionCard(card.id, by);
           if (claimed) await business.appendEvent("human-action.updated", { id: claimed.id, kind: claimed.kind, status: claimed.status, businessSystemId: claimed.businessSystemId, projectId: claimed.projectId });
           return claimed?.status === "claimed" ? response(claimed) : response({ error: "human action card is no longer open" }, 409);
         }
         if (humanActionPath[2] === "cancel") {
           if (card.kind === "browser_authorization") {
             if (principal?.role !== "admin" || mailboxRequest || !card.projectId || !card.sourceRef || !await visibleAsyncProject(card.projectId)) {
               return response({code:"FORBIDDEN_SCOPE",message:"当前凭据没有取消此浏览器授权的权限"},403);
             }
             const result = await (await browserWorkbench).auth.cancel(card.sourceRef,card.projectId,by,card.id);
             return result === "cancelled" ? response((await business.listHumanActionCards(500)).find(item => item.id === card.id))
               : response({error:"human action card could not be cancelled"},result === "denied" ? 403 : 409);
           }
           const cancelled = await business.cancelHumanActionCard(card.id, by);
           if (cancelled) await business.appendEvent("human-action.updated", { id: cancelled.id, kind: cancelled.kind, status: cancelled.status, businessSystemId: cancelled.businessSystemId, projectId: cancelled.projectId });
           return cancelled ? response(cancelled) : response({ error: "human action card could not be cancelled" }, 409);
         }
         const token = typeof input.claim_token === "string" ? input.claim_token : "";
         if (constitutionCard) {
           try {
             const result = await business.transaction(async db => {
               await business.setPlatformRecord(constitutionLockKey, {}, db);
               const scoped = new AsyncBusinessStore(db, { clock: business.clock, uuid: business.uuid });
               const currentCard = (await scoped.listHumanActionCards(500)).find(item => item.id === card.id);
               if (!currentCard) throw new FactoryError("CONSTITUTION_SIGNOFF_INVALID", "签批卡已失效");
               const decision = constitutionSignoff(currentCard, token, input.answer, by, scoped.timestamp());
               if (decision.replay) return { card: currentCard };
               const answered = decision.answer.action === "defer" ? await scoped.deferHumanActionCard(card.id, token, by)
                 : await scoped.answerHumanActionCard(card.id, token, decision.answer, by);
               if (!answered) throw new FactoryError("CONSTITUTION_SIGNOFF_INVALID", "签批卡已失效");
               await business.appendEventInTransaction(db, "human-action.updated", { id: card.id, kind: card.kind, status: answered.status });
               if (decision.revision) {
                 const legacy = await scoped.getPlatformRecord(constitutionActiveKey);
                 if (legacy && !await scoped.getPlatformRecord(constitutionLegacyKey)) await scoped.setPlatformRecord(constitutionLegacyKey, legacy);
                 await business.appendEventInTransaction(db, "constitution.updated", { id: card.id, by, digest: decision.revision.digest, version: decision.revision.version, rules: decision.check!.rules, limits: decision.check!.limits });
               } else if (decision.answer.action === "reject") {
                 await business.appendEventInTransaction(db, "constitution.proposal.rejected", { id: card.id, by });
               }
               return { card: answered };
             });
             return response(result.card);
           } catch (error) {
             if (!(error instanceof FactoryError)) throw error;
             return response({ code: error.code, message: error.message }, error.code === "HUMAN_ACTION_ANSWER_INVALID" ? 400 : 409);
           }
         }
         if (!token) return response({ error: "claim_token is required" }, 400);
         if ((card.status === "answered" || card.status === "validated" || card.status === "applied") && card.claimToken === token) {
           if (card.kind==="foreman_failed" && card.answer?.action!==(input.answer as {action?:string})?.action)
             return response({error:"该轮次已有不同的处理决定"},409);
           if (card.kind === "foreman_question" && card.payload.round !== undefined) {
             const value = (input.answer as { value?: unknown } | undefined)?.value;
             if (typeof value !== "string" || card.answer?.value !== value.trim()) {
               return response({ code: "FOREMAN_QUESTION_ANSWER_CONFLICT", message: "此问题已有其他答案，请刷新后核对" }, 409);
             }
           }
           if (card.kind === "secret_request" && !await sameSecretAnswer(business,card,input.answer))
             return response({error:"该申请已有不同的提交"},409);
           return response(card);
         }
         if ((card.kind === "capability_resolution" || card.kind === "harness_credential") && (card.status !== "claimed" || card.claimToken !== token
           || card.expiresAt && card.expiresAt <= business.timestamp() || card.claimExpiresAt && card.claimExpiresAt <= business.timestamp())) {
           return response({ error: "human action card claim is invalid or expired" }, 409);
         }
         let safeAnswer: Record<string, unknown>;
         try { safeAnswer = upload?.answer ?? validateHumanActionAnswer(card, input.answer); }
         catch (error) { return response({ code: error instanceof Error ? error.message : "HUMAN_ACTION_ANSWER_INVALID", message: "人工事项回答格式无效" }, 400); }
         if (safeAnswer.action === "defer" || card.kind === "foreman_unavailable" && safeAnswer.action === "acknowledge") {
           const deferred = await business.deferHumanActionCard(card.id, token, by);
           if (!deferred) return response({ error: "human action card claim is invalid or expired" }, 409);
           await business.appendEvent("human-action.updated", { id: deferred.id, kind: deferred.kind, status: deferred.status, businessSystemId: deferred.businessSystemId, projectId: deferred.projectId });
           return response(deferred);
         }
         if (card.kind === "foreman_question") {
           const result = await business.answerForemanQuestion(card.id, token, safeAnswer, by);
           if (!result) return response({ error: "问题领取已失效或原厂长会话当前无法继续" }, 409);
           if (result.operatorRunId) dispatch("operator", result.operatorRunId, business, dispatchers, true);
           if (result.dispatchId) {
             const inboxId = result.dispatchId;
             const retry = dispatchers.retryForeman;
             if (retry) void Promise.resolve().then(() => retry(inboxId, business)).catch(() => undefined);
             else dispatch("foreman", inboxId, business, dispatchers, true);
           }
           return response(result.card);
         }
        if (card.kind === "foreman_failed" && (safeAnswer.action === "retry" || safeAnswer.action === "recover_session")) {
           if (!card.sourceRef) return response({ error: "Foreman 轮次缺少可重试引用" }, 409);
           const retry=await retryFailedTurn(business,authority,{card,token,answer:safeAnswer,by});
           if(!retry)return response({error:"Foreman 轮次当前无法重试，请刷新后查看最新状态"},409);
           if(!retry.replay) {
             const inboxId=card.sourceRef;
             const wake=async()=>{
               const store=await storePromise;
               if(dispatchers.retryForeman)void Promise.resolve(dispatchers.retryForeman(inboxId,store)).catch(()=>undefined);
               else dispatch("foreman",inboxId,store,dispatchers,true);
             };
             if(mailboxTransaction)mailboxTransaction.afterCommit.push(wake);
             else await wake();
           }
           return response(retry.card);
         }
         if (card.kind === "secret_request") {
           const requestId = typeof card.payload.request_id === "string" ? card.payload.request_id : "";
           const value = input.answer && typeof input.answer === "object" && typeof (input.answer as any).value === "string" ? (input.answer as any).value : "";
           const requestRecord = await business.getSecretRequest(requestId);
           if (!requestRecord || (requestRecord.status !== "requested" && requestRecord.status !== "available") || (requestRecord.status === "requested" && !value)) return response({ error: "secret request is no longer available" }, 409);
           if(!await visibleAsyncProject(requestRecord.projectId))return response({code:"FORBIDDEN_SCOPE"},403);
           const denied=deploymentSecretDenied(requestRecord.vaultRef);
           if(denied)return denied;
           return finishSecret(await submitProjectSecret(business,authority,storage.secret,
             requestRecord,value,{card,token,by,answer:safeAnswer}));
         }
         if (card.kind === "capability_resolution") {
           try {
             const result = await business.answerCapabilityCard(card.id, token, safeAnswer, by);
             if (!result) return response({ error: "capability card claim is invalid or expired" }, 409);
             for (const runId of result.runIds) dispatch("operator", runId, business, dispatchers);
             const answered = result.card;
             await business.appendEvent("human-action.updated", { id: answered.id, kind: answered.kind, status: answered.status, businessSystemId: answered.businessSystemId, projectId: answered.projectId });
             return response(answered);
           } catch (error) {
             return response({ code: error instanceof Error ? error.message : "CAPABILITY_RESOLUTION_FAILED", message: "能力处理未应用" }, 409);
           }
         }
         const credential = card.kind === "harness_credential"
           ? await prepareHarnessCredential(card, safeAnswer, input.answer, business, storage.secret) : undefined;
         if (credential && "error" in credential) return response({ error: credential.error }, credential.unavailable ? 503 : 400);
         const answered = !credential ? await business.answerHumanActionCard(card.id, token, safeAnswer, by) : await business.transaction(async db => {
           const scoped = new AsyncBusinessStore(db, { clock: business.clock, uuid: business.uuid });
           const result = await scoped.answerHumanActionCard(card.id, token, safeAnswer, by, { requireClaim: true });
           if (!result) return;
           const { id, role, runtime, grant } = credential;
           if (grant) {
             await scoped.setPlatformRecord(operatorCredentialKey(grant.profileId), grant);
             await business.appendEventInTransaction(db, "business-unit.credential.active", grant);
           } else {
             const existing = (await scoped.listHarnessProfiles(db, false)).find(item => item.id === id);
             await scoped.saveHarnessProfile({
               execution_mode: harnessScope(runtime, undefined, getActivePlatformSettings(env)) === "local" ? "native_host" : "trusted_container",
               interface_type: harnessInterfaceForRuntime(runtime), ...existing, id, runtime, role,
               model: credential.model || existing?.model || "default", base_url: credential.baseUrl ?? existing?.base_url ?? "",
               secret_ref: credential.ref, api_key_configured: true, verification: undefined,
             });
             if (role === "operator") await scoped.clearOperatorCredentialDelegation(id);
             await business.appendEventInTransaction(db, "harness.profile.saved", { id, runtime, role });
           }
           return result;
         });
         if (!answered) return response({ error: "human action card claim is invalid or expired" }, 409);
         if (credential && card.sourceRef) dispatch("foreman", card.sourceRef, business, dispatchers);
         if (card.kind === "foreman_unavailable" && safeAnswer.action === "configure" && card.sourceRef) dispatch("foreman", card.sourceRef, business, dispatchers);
         if (card.kind === "constitution_request" && safeAnswer.action === "submit") await business.appendEvent("constitution.request.submitted", { id: card.id, correlationId: card.correlationId, option: safeAnswer.option, comment: safeAnswer.comment, status: answered.status });
         await business.appendEvent("human-action.updated", { id: answered.id, kind: answered.kind, status: answered.status, businessSystemId: answered.businessSystemId, projectId: answered.projectId });
         return response(answered);
       }
      const systemArtifacts = url.pathname.match(/^\/api\/async\/business-systems\/([^/]+)\/(artifacts|materials|conversions|runs)$/);
      if (systemArtifacts && method === "GET") {
        const systemId = id(systemArtifacts[1]);
        if (!(await visibleAsyncSystem(systemId))) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该业务系统权限" }, 403);
        if (systemArtifacts[2] === "artifacts" || systemArtifacts[2] === "materials") {
          const artifacts = await business.listBusinessSystemArtifacts(systemId);
          const visible = (await Promise.all(artifacts.map(async (item) => await visibleAsyncProject(item.projectId) ? item : undefined))).filter((item): item is NonNullable<typeof item> => Boolean(item));
          return response({ items: systemArtifacts[2] === "materials" ? visible.filter((item) => item.recordType === "material") : visible });
        }
         const scope = await systemScope(systemId);
         if (systemArtifacts[2] === "conversions") return response({ items: (await business.listBusinessConversions(systemId)).filter((item) => visibleConversion(item, scope.projectIds, scope.whole)) });
        const projectId = url.searchParams.get("project_id");
        if (projectId !== null && !scope.projectIds.has(projectId)) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该运行项目权限" }, 403);
        const scoped = !scope.whole || projectId !== null;
        const window = readRunWindow(url);
        if (window === null) return response({ error: "invalid run limit" }, 400);
        const projects = !scoped ? undefined : projectId === null ? [...scope.projectIds] : [projectId];
        const withUnits = scoped || Boolean(mailboxRequest);
        const page = await business.businessRunWindow(systemId, projects, window, withUnits);
        const recovery = window ? await runRecoveryWindow(business.db, page, projects) : undefined;
        const projectRun = ({ units, ...run }: typeof page.items[number]) => ({
          ...(withUnits ? { id: run.id, status: run.status, trigger: run.trigger, units } : run),
          recovery: recovery?.get(run.id),
        });
        return response({ items: page.items.map(projectRun), ...(window && { total: page.total, pinned: page.pinned && projectRun(page.pinned) }) });
      }
      const systemConversions = url.pathname.match(/^\/api\/async\/business-systems\/([^/]+)\/conversions$/);
      if (systemConversions && method === "POST") {
        const denied = roleDenied("foreman");
        if (denied) return denied;
        const systemId = id(systemConversions[1]);
        if (!hasWholeSystemScope(systemId)) return response({ code: "FORBIDDEN_SCOPE", message: "只有业务系统范围凭据可以创建业务转换" }, 403);
        const input = await body();
        const system = await business.getBusinessSystem(systemId);
        if (!system) return response({ error: "business system was not found" }, 404);
        if (input.architecture !== undefined || input.sourceUnitId !== undefined || input.targetUnitId !== undefined) return applySetup("conversion", systemId, input);
        if (typeof input.kind !== "string" || typeof input.summary !== "string") return response({ error: "kind and summary are required" }, 400);
        const producer = input.producer && typeof input.producer === "object" ? input.producer as BusinessConversion["producer"] : undefined;
        if (!isMachineProducerProof(producer)) return response({ code: "MACHINE_PRODUCER_REQUIRED", message: "新业务转换必须带有 Machine 生产证明" }, 400);
        return response({ code: "MACHINE_OUTPUT_MACHINE_ONLY", message: "业务转换只能由 Machine 工具收货" }, 403);
      }
      const canReadUpstream = (sourceSystemId: string, projectId: string) => hasWholeSystemScope(sourceSystemId)
        || Boolean(principal?.projects?.has("*") || principal?.projects?.has(projectId));
      const runCandidates = url.pathname.match(/^\/api\/async\/business-systems\/([^/]+)\/run-input-candidates$/);
      if (runCandidates && method === "GET") {
        const systemId = id(runCandidates[1]);
        if (!hasWholeSystemScope(systemId)) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该业务系统权限" }, 403);
        if (!await business.getBusinessSystem(systemId)) return response({ error: "business system was not found" }, 404);
        const [candidates, rawInputs] = await Promise.all([business.factoryRunInputCandidates(systemId, canReadUpstream), business.rawRunInputs(systemId)]);
        return response(publicFactoryInputCandidates(candidates,
          candidates.map(({ record, source_system_id }) => ({ ...assetView(record, source_system_id), project_id: record.projectId })),
          rawInputs.map((record) => ({ ...assetView(record, systemId), project_id: record.projectId }))));
      }
      const continuationsMatch = url.pathname.match(/^\/api\/async\/business-systems\/([^/]+)\/continuations$/);
      if (continuationsMatch && method === "GET") {
        const target = id(continuationsMatch[1]);
        const canRead = hasWholeSystemScope;
        if (!canRead(target)) return response({ code: "FORBIDDEN_SCOPE" }, 403);
        const system = await business.getBusinessSystem(target);
        if (!system) return response({ error: "business system was not found" }, 404);
        return response({ factory_join: factoryJoin(system.metadata), items: await business.factoryContinuations(target, canRead) });
      }
      const systemRuns = url.pathname.match(/^\/api\/async\/business-systems\/([^/]+)\/runs$/);
      if (systemRuns && method === "POST") {
        const denied = roleDenied("operator");
        if (denied) return denied;
         if (!hasWholeSystemScope(id(systemRuns[1]))) return response({ code: "FORBIDDEN_SCOPE", message: "只有业务系统范围凭据可以创建业务运行" }, 403);
        const input = await body();
        const upstreamRefs = parseFactoryInputRefs(input.upstream_inputs);
        if (!upstreamRefs) return response(upstreamInputInvalid, 400);
        const rawRefs = parseRawInputRefs(input.raw_inputs);
        if (!rawRefs) return response(rawInputInvalid, 400);
        const mode = input.mode;
        const join = input.factory_join;
        if (join !== undefined && (mode !== "start" || !isFactoryJoin(join))) return response(invalidFactoryJoin, 400);
        const sourceRunId = continuationSource(input);
        if (sourceRunId === null || (sourceRunId && mailboxRequest)) return response(invalidContinuation, 400);
        if (mode !== undefined && mode !== "debug" && mode !== "start") return response({ code: "FACTORY_RUN_MODE_INVALID", message: "运行模式须为 debug 或 start" }, 400);
        const mailboxSystems = foremanMailboxRunSystems(request);
        const canStartTarget = (targetId: string) => hasWholeSystemScope(targetId) && (!mailboxSystems || mailboxSystems.has(targetId));
        if (mode === "start" && !canStartTarget(id(systemRuns[1]))) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据需要完整生产单元权限才能启动产线" }, 403);
         const system = await business.getBusinessSystem(id(systemRuns[1]));
         if (!system) return response({ error: "business system was not found" }, 404);
         if (businessSystemDisabled(system)) return response({ code: "BUSINESS_SYSTEM_DISABLED", message: "生产单元已禁用，不能启动新的业务运行" }, 409);
         const materialInputs = stringRefs(input.inputs);
        const externalId = typeof (input.externalId ?? input.external_id) === "string" ? String(input.externalId ?? input.external_id).trim() : undefined;
        const idempotencyKey = typeof (input.idempotencyKey ?? input.idempotency_key) === "string" ? String(input.idempotencyKey ?? input.idempotency_key).trim() : undefined;
        if (externalId === "" || idempotencyKey === "") return response({ error: "external_id and idempotency_key must not be empty" }, 400);
        if (!mailboxTransaction && idempotencyKey?.toLowerCase().startsWith("foreman:")) {
          return response({ code: "BUSINESS_IDEMPOTENCY_RESERVED", message: "该幂等键前缀由厂长邮箱保留" }, 400);
        }
        let result: Awaited<ReturnType<AsyncBusinessStore["createBusinessRunResult"]>>;
         const metadata = input.metadata && typeof input.metadata === "object" ? { ...input.metadata } as Record<string, unknown> : {};
         delete metadata.kernel;
         delete metadata.registry_route;
         delete metadata.legacy_run_id;
        try {
           const existing = mailboxTransaction
             ? await business.findLegacyForemanBusinessRun(system.id, mailboxTransaction.inboxId, idempotencyKey)
             : await business.findBusinessRun({ businessSystemId: system.id, externalId, idempotencyKey });
           if (!existing) {
             const needsAcceptance = await admissionDenied(system.id);
             if (needsAcceptance) return needsAcceptance;
             const portInputs = kernelPortInputs(input.kernel_inputs);
             if (input.kernel_inputs !== undefined && (!portInputs || !system.metadata.kernel)) {
               return response({ code: "BUSINESS_KERNEL_INVALID", message: "kernel_inputs 需要 Registry 绑定和有效的端口物料引用" }, 400);
             }
             const explicitPortRefs = Object.values(portInputs ?? {}).flat();
             const invalid = await business.invalidBusinessInputRefs(system.id, [...materialInputs, ...explicitPortRefs.filter((ref) => !upstreamRefs.includes(ref))], true);
             if (invalid.length) return response({ code: "BUSINESS_REFERENCE_INVALID", message: "运行需要当前业务系统中可用的完整物料", refs: invalid }, 400);
             try {
               const binding = await kernel.pin(system, {
                 inputs: portInputs, runInputs: portInputs ? undefined : materialInputs, database: mailboxTransaction?.store.db,
               });
               if (binding?.execution === "legacy" && upstreamRefs.some((ref) => !explicitPortRefs.includes(ref))) {
                 return response({ code: "BUSINESS_KERNEL_INVALID", message: "请通过 kernel_inputs 将每个所选上游产物绑定到 Registry 输入端口" }, 400);
               }
               if (binding) metadata.kernel = binding;
             } catch (error) {
               return response({ code: "BUSINESS_KERNEL_INVALID", message: redactError(error instanceof Error ? error.message : String(error)) }, 400);
             }
           }
           if (sourceRunId) {
             const run = await business.resolveFactoryRunContinuation(sourceRunId, system.id, { metadata, resume: {
               canStartTarget, parameters: input.parameters, dispatch: input.dispatch !== false,
               inputs: materialInputs, rawInputs: rawRefs, upstream: { refs: upstreamRefs, canRead: canReadUpstream },
             } });
             if (!run) return response(continuationChanged, 409);
             result = { run, duplicate: false };
           } else {
             result = await business.createBusinessRunResult({ businessSystemId: system.id, trigger: typeof input.trigger === "string" ? input.trigger : "manual", metadata, externalId, idempotencyKey, inputs: materialInputs, parameters: input.parameters, dispatch: input.dispatch !== false,
               factory: mode ? { mode, canStartTarget, join } : undefined, rawInputs: rawRefs,
               mailboxProjectId: setupScope?.projectId, verificationFor: foremanMailboxRunVerification(request), upstream: { refs: upstreamRefs,
                 canRead: (sourceId, projectId) => canReadUpstream(sourceId, projectId) && (!mailboxSystems || mailboxSystems.has(sourceId)),
               } }, mailboxTransaction?.inboxId);
           }
        } catch (error) {
          if (error instanceof BusinessRunParameterError) return response(error.toJSON(), 400);
          if (error instanceof RunRebuildError) {
            const { code, message } = rebuildRejection(error, foremanMailboxPromptLocale(request));
            return response({ code, message }, 409);
          }
          if (error instanceof Error && error.message === operatorFaultVerificationUnavailable) {
            return response({ code: operatorFaultVerificationUnavailable, message: "当前厂长轮次无法验证这个 Operator 故障" }, 409);
          }
          if (error instanceof Error && error.message === upstreamInputUnavailable.code) return response(upstreamInputUnavailable, 409);
          if (error instanceof Error && error.message === rawInputUnavailable.code) return response(rawInputUnavailable, 409);
          if (error instanceof FactoryError && error.code.startsWith("PRODUCTION_RELEASE_")) return response({code:error.code,message:"已发布资源无法重建或授权已变更，请核对后重新发布"},409);
          if (error instanceof Error && error.message === "FACTORY_LINE_SCOPE_REQUIRED") return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据需要产线上各生产单元的完整权限" }, 403);
          if (error instanceof FactoryError && error.code === "REGISTRY_ROUTE_CHANGED") return response({ code: error.code, message: error.message }, 409);
          if (error instanceof Error && error.message === "BUSINESS_ACCEPTANCE_REQUIRED") return response({ code: "BUSINESS_ACCEPTANCE_REQUIRED", message: "业务系统需要在当前环境通过买方验收" }, 409);
          if (error instanceof Error && error.message.includes("address different business runs")) return response({ error: error.message }, 409);
          throw error;
        }
         if (!result.duplicate && result.run.status === "queued" && input.dispatch !== false) {
           const start = () => dispatch("operator", result.run.id, baseStore, dispatchers);
           if (mailboxTransaction) mailboxTransaction.afterCommit.push(start);
           else start();
         }
        return response({ ...result.run, idempotent_replay: result.duplicate }, result.duplicate ? 200 : 202);
      }
      const runDiagnosis = url.pathname.match(/^\/api\/async\/business-systems\/([^/]+)\/runs\/([^/]+)\/(diagnosis|work-log)$/);
      if (runDiagnosis && method === "GET") {
        const systemId = id(runDiagnosis[1]);
        const run = await business.getBusinessRun(id(runDiagnosis[2]));
        if (!run || run.businessSystemId !== systemId) return response({ error: "run was not found" }, 404);
        const scope = await systemScope(systemId);
        const projectId = url.searchParams.get("project_id");
        if (projectId !== null && !scope.projectIds.has(projectId)) {
          return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该运行项目权限" }, 403);
        }
        const unitRunId = url.searchParams.get("unit_run_id");
        const selected = unitRunId === null ? undefined : await business.getUnitRun(run.id, unitRunId);
        if (unitRunId !== null && !selected) return response({ error: "unit run was not found" }, 404);
        const unitRuns = selected ? [selected] : await business.listUnitRuns(run.id);
        const scoped = !scope.whole || projectId !== null;
        const visibleUnitIds = !scoped ? undefined : new Set((await business.listBusinessUnits(systemId)).filter((unit) =>
          unit.projectId && scope.projectIds.has(unit.projectId) && (projectId === null || unit.projectId === projectId)).map((unit) => unit.id));
        const units = visibleUnitIds ? unitRuns.filter((unit) => visibleUnitIds.has(unit.unitId)) : unitRuns;
        if (scoped && !units.length) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该运行工位权限" }, 403);
        if (runDiagnosis[3] === "work-log") {
          const before = workLogBefore(url.searchParams.get("before"));
          const after = workLogBefore(url.searchParams.get("after"));
          if (Number.isNaN(before) || Number.isNaN(after) || (before !== undefined && after !== undefined)) return response({ error: "invalid work-log cursor" }, 400);
          return response(await readRunWorkLogAsync(business.db, run.id, units.map(({ id }) => id), before, after));
        }
        const waits = await foremanActionContext(business.db, { systemId, runId: run.id, projectId: projectId ?? undefined,
          unitRunIds: scoped || selected ? units.map(({ id }) => id) : undefined, limit: 32,
          canCancelExternalWait: !mailboxRequest && roleAllowed("foreman") });
        const byUnit = new Map(waits.map((wait) => [wait.unitRunId, wait]));
        const unitIds = units.map(unit => unit.id);
        const system = await business.getBusinessSystem(systemId);
        const architecture = system && readBusinessArchitecture(system);
        const current = new Map(architecture && visibleBusinessArchitecture(architecture, visibleUnitIds).units
          .filter(unit => !visibleUnitIds || visibleUnitIds.has(unit.primaryMachineId)).map(unit => [unit.primaryOperatorId, unit.primaryMachineId]));
        const [activity, evidence, skillHistory, bindings, programs] = await Promise.all([
          readOperatorEvidence(business.db, run.id, units),
          readDispatchEvidence(business.db, run.id, unitIds),
          readOperatorSkillHistory(business.db, unitIds),
          readRunBindings(business.db, run.id, unitIds),
          readOperatorPrograms(business.db, unitIds),
        ]);
        return response({ id: run.id, status: run.status, trigger: run.trigger, units: units.map(({ id, unitId, status, error, attempt }) => ({
          id, unitId, status, error: activity.get(id)?.error ?? error, attempt, ...bindings.get(id),
          currentPrimaryMachineId: current.get(unitId), evidence: activity.get(id), wait: byUnit.get(id), dispatchHistory: evidence.get(id) ?? [],
           ...(skillHistory.has(id) && { skillHistory: skillHistory.get(id) }),
           ...(programs.has(id) && { programHistory: programs.get(id) }),
        })) });
      }
      const cancelFaultWaitPath = /^\/api\/async\/business-systems\/([^/]+)\/runs\/([^/]+)\/fault-wait\/cancel$/.exec(url.pathname);
      if (cancelFaultWaitPath && method === "POST") {
        if (mailboxRequest || !roleAllowed("foreman")) return response({ code: "FORBIDDEN_ROLE", message: "当前凭据没有取消定时复查权限" }, 403);
        const [systemId, runId] = cancelFaultWaitPath.slice(1).map(id);
        const target = parseFaultWaitCancellation(await body(), runId);
        if (!target) return response({ code: "OPERATOR_FAULT_WAIT_TARGET_INVALID", message: "请提供有效的 unitRunId、attempt 和 waitId" }, 400);
        const run = await business.getBusinessRun(runId);
        const unitRun = run?.businessSystemId === systemId ? await business.getUnitRun(runId, target.unitRunId) : undefined;
        if (!unitRun) return response({ error: "business run or unit run was not found" }, 404);
        const projectScoped = target.projectId !== undefined || !hasWholeSystemScope(systemId);
        const projectId = projectScoped ? (await business.getBusinessUnit(unitRun.unitId))?.projectId : undefined;
        if (projectScoped && (!projectId || (target.projectId !== undefined && target.projectId !== projectId)
          || !(await systemScope(systemId)).projectIds.has(projectId))) {
          return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该运行工位权限" }, 403);
        }
        const wait = await business.cancelFaultExternalWait(systemId, { ...target, projectId });
        return wait ? response({ status: "cancelled", wait: publicFaultExternalWait(wait) }) : response(faultWaitNotCancellable, 409);
      }
      const rebuildPath = url.pathname.match(/^\/api\/async\/business-systems\/([^/]+)\/runs\/([^/]+)\/rebuild$/);
      if (rebuildPath && method === "POST") {
        const [systemId, runId] = rebuildPath.slice(1).map(id);
        const source = foremanMailboxRunVerification(request);
        const scope = foremanMailboxBindingScope(request);
        if (!source || !scope || scope.inboxId !== source.inboxId || source.runId !== runId ||
            mailboxTransaction?.inboxId !== source.inboxId || foremanMailboxOperation(request) !== "business.run.rebuild" ||
            (!scope.projectId && !foremanMailboxRunSystems(request)?.has(systemId))) {
          return response({ code: "FORBIDDEN_SCOPE", message: renderPrompt("foreman.feedback-run-rebuild-scope", foremanMailboxPromptLocale(request)) }, 403);
        }
        try {
          const result = await business.rebuildBusinessRun(systemId, { ...source, projectId: scope.projectId });
          if (!result.idempotent) mailboxTransaction.afterCommit.push(() => dispatch("operator", result.id, baseStore, dispatchers));
          return response(result, 202);
        } catch (error) {
          const { code, message } = rebuildRejection(error, foremanMailboxPromptLocale(request));
          return response({ code, message }, 409);
        }
      }
      const faultExternalWait = url.pathname.match(/^\/api\/async\/business-systems\/([^/]+)\/runs\/([^/]+)\/fault-wait$/);
      if (faultExternalWait && method === "POST") {
        const source = foremanMailboxRunVerification(request);
        const [systemId, runId] = faultExternalWait.slice(1).map(id);
        const wait = source?.runId === runId && mailboxTransaction?.inboxId === source.inboxId
          ? await business.waitForExternalFault(systemId, source, await body()) : undefined;
        if (!wait) return response({ code: operatorFaultVerificationUnavailable, message: renderPrompt("foreman.feedback-run-wait-unavailable", foremanMailboxPromptLocale(request)) }, 409);
        return response({ status: "waiting_external", wait: publicFaultExternalWait(wait) }, 202);
      }
      const faultRetry = url.pathname.match(/^\/api\/async\/business-systems\/([^/]+)\/runs\/([^/]+)\/fault-retry$/);
      if (faultRetry && method === "POST") {
        const source = foremanMailboxRunVerification(request);
        const [systemId, runId] = faultRetry.slice(1).map(id);
        let run;
        try {
          run = source?.runId === runId ? await business.retryUnitFault(systemId, source) : undefined;
        } catch (error) {
          const { code, message } = rebuildRejection(error, foremanMailboxPromptLocale(request));
          return response({ code, message }, 409);
        }
        if (!run) return response({ code: operatorFaultVerificationUnavailable, message: renderPrompt("foreman.feedback-run-retry-unavailable", foremanMailboxPromptLocale(request)) }, 409);
        const start = () => dispatch("operator", runId, baseStore, dispatchers, true);
        if (mailboxTransaction) mailboxTransaction.afterCommit.push(start);
        else start();
        return response({ id: run.id, status: run.status }, 202);
      }
      const actionRetry = url.pathname.match(/^\/api\/async\/business-systems\/([^/]+)\/runs\/([^/]+)\/unit-runs\/([^/]+)\/actions\/([^/]+)\/retry$/);
      if (actionRetry && method === "POST") {
        const denied = roleDenied("foreman");
        if (denied) return denied;
        const [systemId, runId, unitRunId, actionId] = actionRetry.slice(1).map(id);
        const run = await business.getBusinessRun(runId);
        const unitRun = await business.getUnitRun(runId, unitRunId);
        if (!run || run.businessSystemId !== systemId || !unitRun) return response({ error: "business run or unit run was not found" }, 404);
        const projectId = url.searchParams.get("project_id");
        if (projectId !== null || !hasWholeSystemScope(systemId)) {
          const unit = await business.getBusinessUnit(unitRun.unitId);
          if (!unit?.projectId || (projectId !== null && unit.projectId !== projectId) || !await visibleAsyncProject(unit.projectId)) {
            return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该运行工位权限" }, 403);
          }
        }
        const envelope = await business.retryWaitingForemanAction(runId, unitRunId, actionId);
        if (!envelope) return response({ code: "FOREMAN_ACTION_NOT_RETRYABLE", message: "该工位当前没有可重试的厂长处理轮次" }, 409);
        if (envelope.status === "queued") {
          const start = () => {
            if (dispatchers.retryForeman) void Promise.resolve(dispatchers.retryForeman(envelope.id, baseStore)).catch(() => undefined);
            else dispatch("foreman", envelope.id, baseStore, dispatchers, true);
          };
          if (mailboxTransaction) mailboxTransaction.afterCommit.push(start);
          else start();
        }
        return response({ inboxId: envelope.id, status: envelope.status }, 202);
      }
      const runMatch = url.pathname.match(/^\/api\/async\/runs\/([^/]+)(\/evidence)?$/);
      if (runMatch && method === "GET") {
        const run = await business.getBusinessRun(id(runMatch[1]));
        if (run && !(await visibleAsyncSystem(run.businessSystemId))) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该业务系统权限" }, 403);
        if (!run) return response({ error: "run was not found" }, 404);
        const scope = await systemScope(run.businessSystemId);
        const units = await business.listBusinessUnits(run.businessSystemId);
        const evidenceProject = runMatch[2] ? url.searchParams.get("project_id") : null;
        const visibleUnitIds = new Set(units.filter((unit) =>
          (scope.whole || Boolean(unit.projectId && scope.projectIds.has(unit.projectId)))
          && (evidenceProject === null || unit.projectId === evidenceProject)).map((unit) => unit.id));
        const unitRuns = await business.listUnitRuns(run.id);
        const scoped = !scope.whole || evidenceProject !== null;
        const visibleRuns = scoped ? unitRuns.filter((unitRun) => visibleUnitIds.has(unitRun.unitId)) : unitRuns;
        if (scoped && !visibleRuns.length) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该运行权限" }, 403);
        if (runMatch[2]) return response(await readBusinessRunEvidence(business.db, run, visibleRuns));
        const recovery = (await runRecoveryWindow(business.db, { items: [run] }, scope.whole ? undefined : [...scope.projectIds])).get(run.id);
        return response({ ...run, recovery, units: visibleRuns.map(publicUnit) });
      }
      const runAction = url.pathname.match(/^\/api\/async\/runs\/([^/]+)\/(dispatch|pause|resume|cancel|retry)$/);
      if (runAction && method === "POST") {
        const denied = roleDenied("operator");
        if (denied) return denied;
        const runId = id(runAction[1]);
        const existing = await business.getBusinessRun(runId);
         if (!existing) return response({ error: "run was not found" }, 404);
         if (!hasWholeSystemScope(existing.businessSystemId)) return response({ code: "FORBIDDEN_SCOPE", message: "只有业务系统范围凭据可以控制整单运行" }, 403);
        const system = await business.getBusinessSystem(existing.businessSystemId);
        if (system && businessSystemDisabled(system) && runAction[2] !== "cancel") return response({ code: "BUSINESS_SYSTEM_DISABLED", message: "生产单元已禁用，不能派发、暂停或继续业务运行" }, 409);
        if (existing.trigger === packageAcceptanceTrigger && runAction[2] === "retry") {
          return response({ code: "PACKAGE_ACCEPTANCE_RETRY_REQUIRED", message: "请在业务包验收入口发起新的验收运行" }, 409);
        }
        if (runAction[2] === "dispatch" && existing && !["queued", "running"].includes(existing.status)) {
          return response({ code: "RUN_NOT_DISPATCHABLE", message: `运行当前状态不可派发: ${existing.status}` }, 409);
        }
        const run = runAction[2] === "dispatch" ? await business.authorizeBusinessRun(runId)
          : runAction[2] === "pause" ? await business.pauseBusinessRun(runId)
          : runAction[2] === "resume" ? await business.resumeBusinessRun(runId)
          : runAction[2] === "cancel" ? await business.cancelBusinessRun(runId)
          : await business.retryBusinessRun(runId);
        if (!run) return response({ error: "run was not found" }, 404);
        if (runAction[2] === "retry" && run.status === "cancelled") {
          const conflict = await replacedRunConflict(business.db, run.id);
          if (conflict) return response(conflict, 409);
        }
         if (runAction[2] === "cancel" && run.status === "cancelled") await cancelRun(runId);
         if (runAction[2] === "pause" && run.status === "paused") await cancelRun(runId);
         if (runAction[2] === "dispatch" && ["running", "queued"].includes(run.status)) dispatch("operator", runId, business, dispatchers);
         if (runAction[2] === "resume" && ["running", "queued"].includes(run.status)) dispatch("operator", runId, business, dispatchers);
         if (runAction[2] === "retry" && ["queued", "running"].includes(run.status)) dispatch("operator", runId, business, dispatchers, true);
        return response(run);
      }
      const unitAction = url.pathname.match(/^\/api\/async\/runs\/([^/]+)\/units\/([^/]+)\/complete$/);
      if (unitAction && method === "POST") {
        if (principal?.scoped && principal.role !== "admin" && principal.role !== "operator") return response({ code: "FORBIDDEN_ROLE", message: "只有 Operator 或管理员可以完成 UnitRun" }, 403);
        const input = await body();
        const runId = id(unitAction[1]);
        const unitRunId = id(unitAction[2]);
        const run = await business.getBusinessRun(runId);
        const current = await business.getUnitRun(runId, unitRunId);
         if (!run || !current) return response({ error: "unit run was not found for this business run" }, 404);
         const target = await business.getBusinessUnit(current.unitId);
         if (!target || target.businessSystemId !== run.businessSystemId) return response({ error: "business unit was not found" }, 404);
         if (!hasWholeSystemScope(run.businessSystemId) && (!target.projectId || !(await visibleAsyncProject(target.projectId)))) {
           return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该项目权限" }, 403);
         }
        if (run.trigger === packageAcceptanceTrigger) {
          return response({ code: "PACKAGE_ACCEPTANCE_WORKER_REQUIRED", message: "验收工位须由买方运行器完成" }, 409);
        }
        const sessionId = typeof input.session_id === "string" ? input.session_id : typeof input.sessionId === "string" ? input.sessionId : undefined;
         if (current.status !== "running" || !sessionId || sessionId !== current.sessionId) return response({ code: "UNIT_RUN_FENCE", message: "UnitRun session does not own the active claim" }, 409);
         const status = input.status ?? "completed";
         if (status !== "completed" && status !== "failed" && status !== "blocked" && status !== "waiting_resources" && status !== "cancelled") return response({ error: "invalid UnitRun status" }, 400);
         const outputs = stringRefs(input.outputs);
         const invalid = await business.invalidBusinessInputRefs(run.businessSystemId, outputs);
         if (invalid.length) return response({ code: "BUSINESS_REFERENCE_INVALID", message: "产物引用不属于当前业务系统", refs: invalid }, 400);
         if (status === "completed" && target.kind === "operator") {
           const records = await business.resolveBusinessMaterialRefs(run.businessSystemId, outputs);
           const unproven = records.filter(({ record }) => record && !isMachineProducerProof(record.producer)).map(({ ref }) => ref);
           if (unproven.length) return response({ code: "MACHINE_PRODUCER_REQUIRED", message: "Operator 只能提交 Machine 已生成的产物", refs: unproven }, 400);
         }
         if (status === "completed" && target.kind === "operator" && !outputs.length) return response({ code: "OPERATOR_OUTPUT_REQUIRED", message: "Operator 完成时需要提交产物" }, 400);
         const unit = await business.completeUnitRun(unitRunId, status, outputs, typeof input.error === "string" ? redactError(input.error) : undefined, sessionId);
         if (!unit) return response({ code: "UNIT_RUN_FENCE", message: "UnitRun session does not own the active claim" }, 409);
         dispatch("operator", runId, business, dispatchers);
         return response(publicUnit(unit));
      }
      if (url.pathname === "/api/async/events" && method === "GET" && request.headers.get("accept")?.includes("text/event-stream")) {
        const cursor = Number(request.headers.get("last-event-id") ?? url.searchParams.get("after") ?? url.searchParams.get("cursor") ?? 0);
        if (!Number.isSafeInteger(cursor) || cursor < 0) return response({ error: "invalid event cursor" }, 400);
        const category = url.searchParams.get("category") ?? "all";
        if (!isWebLogCategory(category)) return response({ code: "INVALID_CURSOR", message: "日志分类无效" }, 400);
        const typeFilter = new Set((url.searchParams.get("event_type") ?? url.searchParams.get("event_types") ?? "").split(",").map((value) => value.trim()).filter(Boolean));
        return eventStreamResponse({
          cursor,
          clock: business.clock,
          signal: AbortSignal.any([request.signal, eventStreams.signal]),
          after: (sequence, limit) => business.eventsAfter(sequence, limit),
          subscribe: (wake) => business.onEvent(wake),
          visible: (event) => (!typeFilter.size || typeFilter.has(event.type)) && webLogCategoryMatches(event, category) && visibleEvent(event),
          project: (data) => projectForemanTalkEvent(business.db, {
            ...publicForemanEventData(String(data.type), data) as Record<string, unknown>, type: data.type,
          }),
        });
      }
      if (url.pathname === "/api/async/events" && method === "GET") {
        const cursor = Number(request.headers.get("last-event-id") ?? url.searchParams.get("after") ?? url.searchParams.get("cursor") ?? 0);
        if (!Number.isSafeInteger(cursor) || cursor < 0) return response({ error: "invalid event cursor" }, 400);
        const category = url.searchParams.get("category") ?? "all";
        if (!isWebLogCategory(category)) return response({ code: "INVALID_CURSOR", message: "日志分类无效" }, 400);
        const typeFilter = new Set((url.searchParams.get("event_type") ?? url.searchParams.get("event_types") ?? "").split(",").map((value) => value.trim()).filter(Boolean));
        return response({ items: await eventPage(listLimit(url.searchParams.get("limit"), 100), cursor, typeFilter, category) });
      }
      if (url.pathname === "/api/async/artifacts" && method === "GET") {
        const projectId = url.searchParams.get("project_id");
        if (projectId && !(await visibleAsyncProject(projectId))) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该项目权限" }, 403);
        return projectId ? response({ items: await business.listArtifacts(projectId) }) : response({ error: "project_id is required" }, 400);
      }
      if (url.pathname === "/api/async/runs" && method === "GET") {
        const systemId = url.searchParams.get("business_system_id");
        if (systemId && principal?.scoped && !explicitSystemScope(principal, systemId)) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该业务系统权限" }, 403);
        return systemId ? response({ items: await business.listBusinessRuns(systemId) }) : response({ error: "business_system_id is required" }, 400);
      }
      if (url.pathname === "/api/async/secrets" && method === "GET") {
        const projectId = url.searchParams.get("project_id");
        if (projectId && !(await visibleAsyncProject(projectId))) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该项目权限" }, 403);
        const items = await business.listSecretRequests(projectId ?? undefined);
        const visible = projectId || !principal?.scoped || principal.role === "admin"
          ? items
          : (await Promise.all(items.map(async (item) => await visibleAsyncProject(item.projectId) ? item : undefined))).filter((item): item is NonNullable<typeof item> => Boolean(item));
        return response({ items: visible });
      }
      if (url.pathname === "/api/async/secrets/requests" && method === "POST") {
        const denied = roleDenied("foreman");
        if (denied) return denied;
        const input = await body();
        if ((typeof input.projectId !== "string" && typeof input.project_id !== "string") || !isBusinessCredentialName(input.name)) return response({ error: "project_id and a valid credential name are required" }, 400);
        const projectId = typeof input.projectId === "string" ? input.projectId : input.project_id as string;
        if (!await business.getProject(projectId)) return response({ error: "project was not found" }, 404);
        if (!(await visibleAsyncProject(projectId))) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该项目权限" }, 403);
        const vaultRef = typeof input.vaultRef === "string" ? input.vaultRef : `vault://secret/${business.uuid()}`;
        const namespaceDenied = deploymentSecretDenied(vaultRef);
        if (namespaceDenied) return namespaceDenied;
        return response(await business.createSecretRequest({ projectId, name: input.name, vaultRef, metadata: input.metadata && typeof input.metadata === "object" ? input.metadata as Record<string, unknown> : { purpose: input.purpose, scope: input.scope } }), 201);
      }
      if (url.pathname === scheduledTasksPath && method === "GET") {
        if (!principal || mailboxRequest) return response(scheduledTaskAccessDenied, 403);
        const patrols = principal.role === "admin" ? await business.scheduledForemanPatrols(scheduledPatrolLimit(url.searchParams.get("patrolLimit"))) : undefined;
        return response(await readScheduledTasks(business.db, principal, patrols));
      }
      if ((url.pathname === cancelForemanPatrolPath || url.pathname === skipExperienceReviewPath) && method === "POST") {
        if (principal?.role !== "admin" || mailboxRequest) return response(scheduledTaskAccessDenied, 403);
        const occurrenceId = scheduledPatrolId(await body());
        if (!occurrenceId) return response(invalidExperienceReview, 400);
        const patrol = await business.cancelScheduledForemanPatrol(occurrenceId);
        if (!patrol) return response(experienceReviewNotSkippable, 409);
        if (url.pathname === skipExperienceReviewPath) {
          const { id, scheduledAt, cancelledAt } = patrol;
          return response({ status: "skipped", review: { id, scheduledAt, skippedAt: cancelledAt } });
        }
        return response({ status: "cancelled", patrol });
      }
      if ((url.pathname === "/api/async/platform/settings" || url.pathname === "/api/v1/platform/settings") && method === "GET") {
        const denied = roleDenied("foreman");
        if (denied) return denied;
        const stored = await business.getPlatformRecord("platform_settings");
        const patch = stripRemovedPlatformSettings(stored?.value);
        setActivePlatformSettingsOverride(patch);
        return response(mergePlatformSettings(defaultPlatformSettings(env), patch, stored?.updatedAt));
      }
      if ((url.pathname === "/api/async/platform/settings" || url.pathname === "/api/v1/platform/settings") && method === "PATCH") {
        if (!mailboxRequest) {
          const denied = roleDenied();
          if (denied) return denied;
        }
        let validatedPatch: PlatformSettingsPatch;
        try {
          validatedPatch = validatePlatformSettingsPatch(await body());
        } catch (error) {
          return response({ code: "PLATFORM_SETTINGS_INVALID", message: error instanceof Error ? error.message : "平台配置格式无效" }, 400);
        }
        const profiles = await business.listHarnessProfiles();
        const units = (await Promise.all((await business.listBusinessSystems()).filter(({ status }) => status === "active").map(({ id }) => business.listBusinessUnits(id)))).flat();
        const impact = (existing: PlatformSettingsPatch) => {
          const mergedPatch = mergePlatformSettingsPatches(existing, validatedPatch);
          const adaptersBefore = mergePlatformSettings(defaultPlatformSettings(env), existing).acp.enabled;
          const adaptersAfter = mergePlatformSettings(defaultPlatformSettings(env), mergedPatch).acp.enabled;
          return { mergedPatch, affectedUnits: operatorConfigurationImpact(units, profiles, profiles, adaptersBefore, adaptersAfter) };
        };
        if (url.searchParams.get("preview") === "1") {
          const { affectedUnits } = impact(stripRemovedPlatformSettings((await business.getPlatformRecord("platform_settings"))?.value));
          return response({ preview: true, affectedUnits });
        }
        const { saved, tasks, affectedUnits, mergedPatch } = await business.updateSettingsWithPatrol(async (db, existing) => {
          const { affectedUnits, mergedPatch } = impact(stripRemovedPlatformSettings(existing));
          for (const [id, scope] of Object.entries(validatedPatch.acp?.scope ?? {})) {
            const mode = scope === "local" ? "native_host" : "trusted_container";
            await db.query("UPDATE async_harness_profiles SET harness_access=CASE WHEN ?='native_host' THEN 'standard' ELSE harness_access END, network=CASE WHEN ?='native_host' THEN NULL WHEN role='foreman' OR execution_mode='native_host' THEN 'bridge' ELSE COALESCE(network,'bridge') END, execution_mode=?, image=NULL, image_origin=?, updated_at=? WHERE runtime=? AND (execution_mode IS NULL OR execution_mode<>? OR (?='native_host' AND image IS NOT NULL))")
              .run(mode, mode, mode, mode === "native_host" ? null : "managed", business.timestamp(), id, mode, mode);
          }
          const saved = await business.setPlatformRecord("platform_settings", mergedPatch as unknown as Record<string, unknown>, db);
          const tasks = await business.enqueueOperatorConfigurationTasks(operatorConfigurationTasks(affectedUnits), db);
          return { saved, tasks, affectedUnits, mergedPatch };
        });
        await business.appendEvent("platform.settings.updated", { updatedAt: saved.updatedAt });
        const applySettings = async () => {
          setActivePlatformSettingsOverride(mergedPatch);
          refreshRuntimeFromSettings();
          (await kernelPromise).setProvider(runtime);
          const committed = await storePromise;
          for (const task of tasks) dispatch("foreman", task.id, committed, dispatchers);
        };
        if (mailboxTransaction) mailboxTransaction.afterCommit.push(applySettings);
        else await applySettings();
        return response({ ...mergePlatformSettings(defaultPlatformSettings(env), mergedPatch, saved.updatedAt), affectedUnits, faultInboxIds: tasks.map(({ id }) => id) });
      }
      const constitutionInbox = mailboxTransaction?.inboxId === foremanMailboxConstitutionInbox(request) ? mailboxTransaction?.inboxId : undefined;
      const constitutionHuman = principal?.role === "admin" && authenticatedConstitutionAdministrator(request) && !mailboxRequest ? managementActor(request, "admin") : undefined;
      if ((url.pathname === "/api/async/constitution" || url.pathname === "/api/v1/constitution") && method === "GET") {
        return response(await describedConstitution(business.db, constitutionView(asyncRoot, await business.getPlatformRecord(constitutionActiveKey), await business.getPlatformRecord(constitutionDraftKey))));
      }
      if ((url.pathname === "/api/async/constitution/drafts" || url.pathname === "/api/v1/constitution/drafts") && method === "PUT") {
        if (!constitutionHuman && !constitutionInbox) return response({ code: "CONSTITUTION_HUMAN_REQUIRED" }, 403);
        const input = await body();
        try {
          const change = constitutionHuman ? await constitutionChangeRequest(asyncRoot, business.db, input) : undefined;
          const result = await business.transaction(async db => {
            await business.setPlatformRecord(constitutionLockKey, {}, db);
            const scoped = new AsyncBusinessStore(db, { clock: business.clock, uuid: business.uuid });
            const legacy = await scoped.getPlatformRecord(constitutionActiveKey);
            const previous = await scoped.getPlatformRecord(constitutionDraftKey);
            const current = constitutionView(asyncRoot, legacy, previous);
            const draftInput = constitutionDraftUpdate(previous?.value, constitutionInbox, input, current, change);
            const built = buildConstitutionDraft(draftInput, current.source, scoped.timestamp());
            if (!built.draft) return { check: built.check, error: built.error };
            if (legacy && !await scoped.getPlatformRecord(constitutionLegacyKey)) await scoped.setPlatformRecord(constitutionLegacyKey, legacy);
            const queued = constitutionHuman && built.draft.status === "pending_review" ? await scoped.enqueueForemanTalk({
              body: change?.text ?? built.draft.naturalText,
              metadata: { constitution_draft: true, ...(change && { constitution_change: true }) },
            }) : undefined;
            const saved = await scoped.setPlatformRecord(constitutionDraftKey, { draft: built.draft, baseDigest: current.digest, baseVersion: current.version,
              changeRequest: constitutionInbox ? previous?.value.changeRequest : change?.text,
              initiator: constitutionHuman ?? previous?.value.initiator, inboxId: constitutionInbox ?? queued?.envelope.id });
            await business.appendEventInTransaction(db, "constitution.draft.updated", { digest: built.draft.compiledDigest, status: built.draft.status,
              by: constitutionHuman ?? "foreman", ...(constitutionInbox && { inboxId: constitutionInbox }) });
            return { saved, queued, draft: built.draft, check: built.check };
          });
          if (!result.saved) return response({ code: "CONSTITUTION_DRAFT_INVALID", message: result.error, diagnostics: result.check.diagnostics }, 422);
          if (result.queued) dispatch("foreman", result.queued.envelope.id, business, dispatchers);
          const queued = result.queued;
          return response({ draft: result.draft, validation: result.check, updatedAt: result.saved.updatedAt,
            ...(queued && { message: queued.message, foremanTurn: { id: queued.envelope.id, messageId: queued.message.id,
              status: queued.envelope.status, cancellable: true, queuedAt: queued.envelope.queuedAt, businessStatus: queued.envelope.businessStatus } }) });
        } catch (error) {
          if (!(error instanceof FactoryError)) throw error;
          return response({ code: error.code, message: error.message }, error.code === "CONSTITUTION_CHANGE_INVALID" ? 422 : 409);
        }
      }
      if (((url.pathname === "/api/async/constitution" || url.pathname === "/api/v1/constitution") && method === "PUT")
          || ((url.pathname === "/api/async/constitution/proposals" || url.pathname === "/api/v1/constitution/proposals") && method === "POST")) {
        if (!constitutionHuman && !(constitutionInbox && method === "POST")) return response({ code: "CONSTITUTION_HUMAN_REQUIRED" }, 403);
        const input = await body();
        const source = typeof input.source === "string" ? input.source : "";
        const summary = typeof input.summary === "string" ? redactHumanActionText(input.summary.trim().slice(0, 300)) ?? "" : undefined;
        try {
          const current = constitutionView(asyncRoot, await business.getPlatformRecord(constitutionActiveKey));
          const origin = constitutionInbox ? constitutionProposalOrigin((await business.getPlatformRecord(constitutionDraftKey))?.value, constitutionInbox, source, current) : { initiator: constitutionHuman! };
          const proposed = constitutionProposal(source, summary, current, origin, constitutionInbox, business.uuid());
          if (!proposed.card) return response({ code: "CONSTITUTION_MRL_INVALID", diagnostics: proposed.check.diagnostics }, 422);
          const card = await business.createHumanActionCard(proposed.card);
          await business.appendEvent("human-action.created", { id: card.id, kind: card.kind, status: card.status });
          return response({ id: card.id, status: card.status, card, validation: proposed.check }, 201);
        } catch (error) {
          if (!(error instanceof FactoryError)) throw error;
          return response({ code: error.code, message: error.message }, 409);
        }
      }
      if ((url.pathname === "/api/async/mrl/evaluate" || url.pathname === "/api/v1/mrl/evaluate") && method === "POST") {
        if (principal?.scoped && principal.role === "viewer") return response({ code: "FORBIDDEN_ROLE", message: "当前凭据没有 MRL 求值权限" }, 403);
        const input = await body();
        const result = evaluateMrlSandbox({
          mode: input.mode === "template" || input.mode === "rules" ? input.mode : "eval",
          source: typeof input.source === "string" ? input.source : "",
          env: input.env && typeof input.env === "object" && !Array.isArray(input.env) ? input.env as Record<string, unknown> : undefined,
          types: input.types && typeof input.types === "object" && !Array.isArray(input.types) ? input.types as Record<string, string> : undefined,
          budget: typeof input.budget === "number" ? input.budget : undefined,
        });
        return response(result, result.ok ? 200 : 422);
      }
      if ((url.pathname === "/api/async/harnesses/credentials" || url.pathname === "/api/v1/harnesses/credentials") && method === "POST") {
        const denied = roleDenied();
        if (denied) return denied;
        const input = await body();
        const role = input.role === "foreman" ? "foreman" : input.role === "operator" ? "operator" : undefined;
        const definition = typeof input.runtime === "string" ? officialHarness(input.runtime) : undefined;
        const value = typeof input.value === "string" ? input.value.trim() : "";
        if (!role || !definition || !value) return response({ error: "role, runtime, and value are required" }, 400);
        const vaultRef = `vault://harness/${role}/${definition.id}/${business.uuid()}`;
        await storage.secret.put(vaultRef, value);
        const existing = (await business.listHarnessProfiles()).find(item => item.id === `${role}:${definition.id}`);
        const model = typeof input.model === "string" && input.model.trim() ? input.model.trim() : existing?.model || "default";
        const baseUrl = typeof input.base_url === "string" ? input.base_url.trim() : existing?.base_url ?? "";
        const profile = await business.saveHarnessProfile({
          execution_mode: harnessScope(definition.id, undefined, getActivePlatformSettings(env)) === "local" ? "native_host" : "trusted_container",
          ...existing,
          runtime: definition.id, role, interface_type: harnessInterfaceForRuntime(definition.id), base_url: baseUrl, model, secret_ref: vaultRef, api_key_configured: true,
          verification: undefined,
        });
        await business.appendEvent("harness.profile.saved", { id: profile.id, runtime: profile.runtime, role: profile.role });
        return response({ ok: true, profile });
      }
      if ((url.pathname === "/api/async/harnesses/credential-prompts" || url.pathname === "/api/v1/harnesses/credential-prompts") && method === "POST") {
        const denied = roleDenied("foreman");
        if (denied) return denied;
        const input = await body();
        const purpose = typeof input.purpose === "string" ? redactHumanActionText(input.purpose.trim().slice(0, 240)) : undefined;
        const prompt = harnessCredentialPrompt(input, purpose, typeof input.inbox_id === "string" ? input.inbox_id : mailboxTransaction?.inboxId);
        if (!prompt) return response({ error: "invalid role, Harness runtime or profile_id" }, 400);
        const card = await business.createHumanActionCard(prompt);
        await business.appendEvent("human-action.created", { id: card.id, kind: card.kind, status: card.status });
        return response({ id: card.id, status: card.status, card }, 201);
      }
      if (sessionPath(new URL(request.url).pathname)) return handleForemanSessions(request, business,
        principal?.role === "admin" && !mailboxRequest, id => dispatch("foreman", id, business, dispatchers));
      if ((url.pathname === "/api/async/foreman/sessions/reset" || url.pathname === "/api/v1/foreman/sessions/reset") && method === "POST") {
        const denied = roleDenied();
        if (denied) return denied;
        const cleared = await business.clearForemanSessions();
        const resetAt = business.timestamp();
        await business.appendEvent("foreman.sessions.reset", { cleared });
        return response({ ok: true, cleared, resetAt });
      }
      if (url.pathname === localHarnessStatusPath && method === "GET") {
        if (principal?.role !== "admin" || mailboxRequest || harnessDirectory) return response({ code: "FORBIDDEN_ROLE" }, 403);
        return response(localHarnesses(asyncRoot));
      }
      const asyncInstallAdapter = url.pathname.match(installAdapterPath);
      if (asyncInstallAdapter && method === "POST") {
        if (principal?.role !== "admin" || mailboxRequest || harnessDirectory) return response({ code: "FORBIDDEN_ROLE", message: "只有管理员可以安装 ACP 适配器" }, 403);
        return installLocalHarness(id(asyncInstallAdapter[1]), asyncRoot, response,
          async runtime => { await business.appendEvent("harness.adapter.installed", { runtime }); });
      }
      if ((url.pathname === "/api/async/constitution/requests" || url.pathname === "/api/v1/constitution/requests") && method === "POST") {
        const input = await body();
        const option = typeof input.option === "string" ? input.option : "";
        if (!["tighten_boundary", "expand_capability", "change_policy", "other"].includes(option)) return response({ error: "option is invalid" }, 400);
        const comment = typeof input.comment === "string" ? redactHumanActionText(input.comment.slice(0, 2000)) : undefined;
        const requestedBy = typeof input.by === "string" ? redactHumanActionText(input.by) || "human" : "human";
        const card = await business.createHumanActionCard({
          kind: "constitution_request", title: "宪法修改申请", summary: `申请类型 ${option}`, detail: comment,
          payload: { option, comment, requested_by: requestedBy },
          answerSchema: { type: "object", required: ["action", "option"], properties: { action: { enum: ["submit"] }, option: { enum: ["tighten_boundary", "expand_capability", "change_policy", "other"] }, comment: { type: "string", maxLength: 2000 } } },
          idempotencyKey: typeof input.idempotency_key === "string" && input.idempotency_key.trim() ? `constitution-request:${input.idempotency_key.trim()}` : `constitution-request:${business.uuid()}`,
        });
        await business.appendEvent("constitution.requested", { id: card.id, correlationId: card.correlationId, option, status: card.status });
        return response(card, 201);
      }
      const secretValue = url.pathname.match(/^\/api\/async\/secrets\/requests\/([^/]+)\/value$/);
      if (secretValue && method === "PUT") {
        const denied = roleDenied("foreman");
        if (denied) return denied;
        const record = await business.getSecretRequest(id(secretValue[1]));
        if (!record) return response({ error: "secret request was not found" }, 404);
        if (!(await visibleAsyncProject(record.projectId))) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该项目权限" }, 403);
        const namespaceDenied = deploymentSecretDenied(record.vaultRef);
        if (namespaceDenied) return namespaceDenied;
        if (record.metadata.kind === "source-tool") return response({ error: "source-tool resources do not accept values" }, 400);
        if (record.status !== "available") return response({ error: `secret request is ${record.status}` }, 409);
        const { value } = await body();
        if (typeof value !== "string" || !value) return response({ error: "value is required" }, 400);
        const stagedRef = `vault://secret/${business.uuid()}`;
        const replacement = await replaceProjectSecret({
          vault: storage.secret, name: record.name, value, stagedRef,
          recordValidation: ({ validatorId, ok, verificationDigest, code }) => business.recordSecretValidatorRun({ requestId: record.id, validatorId, status: ok ? "passed" : "failed", verificationDigest, reason: code }),
          commit: () => business.replaceAvailableSecret(record, stagedRef),
        });
        if (replacement.status === "invalid") return response({ code: "SECRET_VALIDATION_FAILED", validator: replacement.validation.validatorId, reason: replacement.validation.code }, 422);
        if (replacement.status === "conflict") return response({ error: "secret request changed while writing" }, 409);
        if (replacement.status !== "saved") return response({ error: "secret update failed" }, 503);
        await dispatchControlEffects(replacement.result);
        if (ownedProjectSecretRef(record.vaultRef) && !await business.hasProjectSecretReference(record.vaultRef)) await storage.secret.delete(record.vaultRef).catch(() => undefined);
        return response({ request_id: record.id, state: "available", restarted_units: replacement.result.interrupted.length });
      }
      if (secretValue && method === "POST") {
        const denied = roleDenied("operator");
        if (denied) return denied;
        const record = await business.getSecretRequest(id(secretValue[1]));
        if (!record) return response({ error: "secret request was not found" }, 404);
        if (!(await visibleAsyncProject(record.projectId))) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该项目权限" }, 403);
        const namespaceDenied = deploymentSecretDenied(record.vaultRef);
        if (namespaceDenied) return namespaceDenied;
        if (record.status !== "requested") return response({ error: `secret request is ${record.status}` }, 409);
        const input = await body();
        if (typeof input.value !== "string" || !input.value) return response({ error: "value is required" }, 400);
        return finishSecret(await submitProjectSecret(business,authority,storage.secret,record,input.value));
      }
      const secretAction = url.pathname.match(/^\/api\/async\/secrets\/requests\/([^/]+)\/(deny|revoke|rotate)$/);
      if (secretAction && method === "POST") {
        const denied = roleDenied("operator");
        if (denied) return denied;
        const record = await business.getSecretRequest(id(secretAction[1]));
        if (!record) return response({ error: "secret request was not found" }, 404);
        if (!(await visibleAsyncProject(record.projectId))) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该项目权限" }, 403);
        const namespaceDenied = deploymentSecretDenied(record.vaultRef);
        if (namespaceDenied) return namespaceDenied;
        if (secretAction[2] === "rotate") {
          if (record.status === "revoked") return response({ error: "secret request is already revoked" }, 409);
          const rotated = await business.revokeProjectSecret(record, true);
          if (!rotated) return response({ error: "secret request changed while rotating" }, 409);
          if (!await business.hasProjectSecretReference(record.vaultRef, record.id)) await storage.secret.delete(record.vaultRef);
          return response(rotated, 201);
        }
        const status = secretAction[2] === "deny" ? "denied" : "revoked";
        const updated = status === "revoked" ? await business.revokeProjectSecret(record) : await business.setSecretStatus(record.id, status);
        if (!updated) return response({ error: "secret request changed while updating its status" }, 409);
        if (status === "revoked" && !await business.hasProjectSecretReference(record.vaultRef, record.id)) await storage.secret.delete(record.vaultRef);
        return response(updated);
      }
      const secretReady = url.pathname.match(/^\/api\/async\/secrets\/requests\/([^/]+)\/ready$/);
      if (secretReady && method === "POST") {
        const denied = roleDenied("operator");
        if (denied) return denied;
        const record = await business.getSecretRequest(id(secretReady[1]));
        if (!record) return response({ error: "secret request was not found" }, 404);
        if (mailboxRequest && (await body()).project_id !== record.projectId) return response({ error: "secret request was not found" }, 404);
        if (!(await visibleAsyncProject(record.projectId))) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该项目权限" }, 403);
        const namespaceDenied = deploymentSecretDenied(record.vaultRef);
        if (namespaceDenied) return namespaceDenied;
        if (record.status !== "requested") return response({ error: "secret request is no longer requested" }, 409);
        if (!await storage.secret.has(record.vaultRef)) return response({ error: "secret value is not available in SecretProvider" }, 409);
        const ready = await business.markSecretAvailable(record.id);
        if (ready) for (const runId of await business.resumeResourceRuns(record.id)) {
          const start = () => dispatch("operator", runId, baseStore, dispatchers);
          if (mailboxTransaction) mailboxTransaction.afterCommit.push(start);
          else start();
        }
        return ready ? response(ready) : response({ error: "secret request changed while becoming ready" }, 409);
      }
      if (method === "GET" && !url.pathname.startsWith("/api/")) return webStaticResponse(url.pathname, options.env?.MAO_WEB_DIST);
      return response({ error: "route not found" }, 404);
    } catch (error) {
      if (error instanceof Error && error.message === "FOREMAN_SESSION_NOT_AVAILABLE") return conversationUnavailable();
      if (error instanceof FactoryError && error.code === "BUSINESS_SYSTEM_NOT_FOUND") return response({ code: error.code }, 404);
      const message = redactError(error instanceof Error ? error.message : String(error));
      return response({ code: "INTERNAL_ERROR", message: "异步控制面处理失败", detail: { diagnostic: message.slice(0, 240) } }, 500);
    }
  };

  let closing: Promise<void> | undefined;
  return { management, machineWeb, browserWorkbench, desktop:desktopHub, storage, store: storePromise, legacy: legacyPromise, fetch, recoverQueuedWork, recoverArchiveStops, recoverPackageAcceptances, shutdown: () => closing ??= (async () => {
    stopped = true;
    // Invalidate an in-flight projection read before closing the hub. Without
    // this fence, a slow peer can resolve after shutdown and re-register a
    // remote desktop that has already been disabled and removed.
    desktopProjectionSyncGeneration++;
    if (desktopProjectionTimer) clearInterval(desktopProjectionTimer);
    clearInterval(crossdeskSweepTimer);
    perceptionRuntime?.close();
    eventStreams.abort();
    for (const controller of verificationJobs.values()) controller.abort();
    verificationJobs.clear();
    await Promise.allSettled([recovery, packageRecovery]);
    await unsubscribeRegistry.then((unsubscribe) => unsubscribe());
    registryWaiters.clear();
    await Promise.allSettled([objectiveWorkers?.close(), objectiveCloseout?.close(), closingObjectiveCycle]);
    await Promise.all([dispatchersPromise.then((value) => value.close?.()), kernelPromise.then((value) => value.close())]);
    await Promise.allSettled([...activeDispatches.values(), ...activeFactoryContinuations.values()]);
    if (!options.browserOwner?.researchBrowser) await researchBrowser.closeAll();
    if (!options.browserOwner) await browserWorkbench.then(value => value.close());
    await deliveryPromise.then((value) => value.close());
    await machineWeb.then(value => value.close());
    await management.close();
    await storePromise.then((value) => value.close());
    await closeAsyncStorage(storage);
    if (ownsCrossdeskDevices) crossdeskDevices.close();
  })(), crossdeskDevices };
}

/** Starts the Promise-only control plane without constructing the sync server. */
export async function startAsyncServer(options: AsyncBusinessAppOptions & { port?: number; hostname?: string } = {}): Promise<AsyncServer> {
  const app = createAsyncApp(options);
  let draining = false;
  const [store] = await Promise.all([app.store, app.legacy]);
  await app.management.start();
  try { await purgeExpiredAsyncBusinessSystems(store, app.storage.secret); }
  catch (error) { console.error("Recycle bin cleanup failed", redactError(String(error))); }
  await app.recoverQueuedWork();
  const web = await app.machineWeb;
  let gatewayReady: Promise<void> = Promise.resolve();
  const server = Bun.serve({
    port: options.port ?? Number(process.env.PORT ?? 8787),
    hostname: options.hostname ?? process.env.HOST ?? "127.0.0.1",
    tls: managementTLS(options.env ?? process.env),
    websocket: viewerWebSocket,
    async fetch(request, server) {
      if (draining) return new Response(null, {status:503, headers:{connection:"close"}});
      await gatewayReady;
      const proxied = await web.gateway.handleManagement(request,server);
      if (proxied.matched) return proxied.response;
      const path = new URL(request.url).pathname;
      if (path === nodePath+"socket") return app.management.upgrade(request,server);
      if (path.startsWith(nodePath)) return app.management.node(request,()=>server.timeout(request,0));
      if (a2aPublicRoute(path) || a2aAdminRoute(path)) server.timeout(request,45);
      if (gitRequestPath.test(path)) server.timeout(request,gitIdleSeconds);
      if (workbenchSocketPath.test(path)) return (await app.browserWorkbench).sockets.upgrade(request,server);
      if ((request.method === "GET" && (path === "/api/v1/events" || path === "/api/async/events" || browserStreamPath.test(path)))
        || (request.method === "POST" && (path === harnessUpgradePath || installAdapterPath.test(path)))
        || path.startsWith("/api/archive-downloads/") || /^\/api\/(?:v1|async)\/business-(?:bundles\/|systems\/(?:import-package$|[^/]+\/package$))/.test(path)) server.timeout(request, 0);
      return app.fetch(request);
    },
  });
  gatewayReady = web.attach(server.port);
  try { await gatewayReady; } catch (error) { await server.stop(true); await app.shutdown(); throw error; }
  let cleanup: Promise<void> | undefined;
  const recycleTimer = setInterval(() => {
    if (!cleanup) cleanup = purgeExpiredAsyncBusinessSystems(store, app.storage.secret)
      .catch(error => console.error("Recycle bin cleanup failed", redactError(String(error))))
      .finally(() => { cleanup = undefined; });
  }, 60_000);
  const polling = setInterval(() => {
    void web.reconcile().catch(() => {});
    void app.recoverQueuedWork().catch((error) => {
      console.error("Async work recovery failed", redactError(error instanceof Error ? error.message : String(error)));
    });
  }, 5_000);
  return { app, server, shutdown: async () => {
    clearInterval(polling);
    clearInterval(recycleTimer);
    draining = true;
    await cleanup;
    try { await app.shutdown(); } finally {
      await new Promise(resolve => setTimeout(resolve, 0));
      await server.stop(true);
    }
  } };
}
