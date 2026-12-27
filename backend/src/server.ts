import { LocalDesktop } from "./crossdesk-local";
import { DesktopSharingHub, type RemoteDesktopRegistration } from "./desktop-sharing";
import { CrossDeskDeviceRegistry } from "./crossdesk-device-registry";
import { crossDeskDeviceApiPath, handleCrossDeskDeviceApi } from "./crossdesk-device-http";
import { hostRelease } from "./crossdesk-release";
import { CrossDeskDeviceBootstrapLease, CrossDeskDeviceLease, crossDeskDeviceHeartbeat, type CrossDeskDeviceBootstrap, type CrossDeskDeviceRegistration } from "./crossdesk-device-lease";
import { crossDeskProjectionSources, type CrossDeskProjectionPeer } from "./crossdesk-device-source";
import { A2ARegistry } from "./a2a-directory";
import { a2aAdmin, a2aAdminRoute, a2aPublic, a2aPublicRoute } from "./a2a-http";
import { recoverLocalRepairs } from "./machine-supervision";
import { readOperatorPrograms } from "./operator-program";
import { LogOwners, logOwnerQuery, type OwnerRow } from "./log-owners";
import { cacheLogLookup, logCandidates, logEvent, sqliteLogQuery, type LogRow } from "./sqlite-event-log";
import { setupRead, setupReadiness, setupRevision, type SetupRequest } from "./production-setup";
import { graphGuard, graphReadRequired, observeProduction, reviewFrozenDraft, submitGraphCompetition } from "./production-coordination";
import { observeScript, reviewLegacyMove, writeScript } from "./production-coordination";
import { productionArgumentError } from "./production-arguments";
import { readAssetFilter, readRunWindow, runStatusQuery, type AssetFilter } from "./web-windows";
import { hasAssetContent, webAssetContent } from "./web-asset-content";
import { operatorAttention, runRecoveryWindow } from "./web-run-recovery";
import { registryLineActivity } from "./registry-line-activity";
import { readDispatchEvidence } from "./operator-dispatch-evidence";
import { foremanMailboxOperation } from "./foreman-mailbox";
import { foremanMailboxConfigurationTargets } from "./foreman-mailbox";
import { configurationTaskAllowsProfile } from "./operator-binding";
import { faultReviewEvent, faultReviewLocation, isExceptionEvent, isWebLogCategory, selectFaultReviewScope, webLogCategoryMatches,
  type FaultReviewScope, type WebLogCategory } from "./web-log-category";
import { thinkingCapabilities } from "./thinking-capabilities";
import { pendingActions as selectPendingActions, secretRequestState } from "./pending-actions";
import { ManagedBrowser } from "./managed-browser";
import { BrowserWorkbench, browserCallbackPath, browserStreamPath, signedInBrowserAccounts } from "./browser-workbench";
import { delegatedHarness } from "./host-service";
import { ManagementPlane, gitIdleSeconds, gitRequestPath, localAuthorityGuard, managementDatabase, managementPath, managementTLS, nodePath } from "./management-plane";
import { viewerWebSocket, workbenchSocketPath } from "./browser-socket";
import { browserMailboxInbox } from "./foreman-mailbox";
import { webStaticResponse } from "./web-static";
import { allowsManagementWrite } from "./management-origin";
import { MachineWebPlatform } from "./machine-web-platform";
import { handleMachineWebApi, machineWebApiPath, managementActor } from "./machine-web-http";
import { readOperatorEvidence, readRunWorkLog, workLogBefore } from "./run-work-log";
import { EventBus } from "./event-bus";
import { eventStreamResponse } from "./event-stream";
import { projectForemanTalkEvent, projectForemanTalkSources, restoreForemanTalkSources } from "./foreman-talk-source";
import { cancelledForemanMessage, cancelledForemanPage, cancelledRetryInfo, cancelledRetryKey, cancelledSource, readCancelledCursor, type CancelledSourceRow } from "./foreman-cancelled";
import { foremanHistoryPage } from "./foreman-history";
import { checkConversationTarget, conversationUnavailable, handleForemanSessions, sessionPath } from "./foreman-session-routes";
import { BUSINESS_RECORD_SCHEMA, SqliteStore, type AssetCursor } from "./db";
import { factoryLinkEdges, factoryLinkListing, factoryLinkResponse, isFactoryLinkEvent, parseFactoryLink } from "./factory-links";
import { countRunningFactoryWorkstations, factoryWorkareaCounts, factoryWorkareaCountsQuery, unitActivityChangedEvent, type FactoryWorkareaCountRow } from "./factory-workarea-counts";
import { BusinessRunParameterError, businessRunParameters } from "./business-run-parameters";
import { webProductionView } from "./web-production-view";
import { packageProjection } from "./business-bundle-installation";
import { architectureGraph, architectureInputGraph, emptyBusinessArchitecture, initialArchitectureProblem,
  machinePublicationProblem, productionLifecycleStates, readBusinessArchitecture, resolveProductionUnitReference, validateBusinessArchitecture, visibleBusinessArchitecture, type ProductionUnitContract } from "./production-architecture";
import { isDeploymentVaultReference, UnavailableVaultStore, VaultStore, type VaultAccess } from "./vault";
import { exportBusinessSystem, exportBusinessSystemAsync, importBusinessSystem } from "./business-portability";
import { readBusinessGraphInputChanges } from "./business-graph-shadow";
import { architectureGraphConflict, staleGraphConflict } from "./business-graph-authority";
import { executeOfflineGraphPlan, readGraphShadowCases } from "./business-graph-harness-shadow";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { RandomIds, canonicalBytes, digestBytes, type Clock } from "./legacy/foundation";
import { AuthoredMachineRuntime, syncAuthoredMachineState, parseAuthoredMachinePublication, prepareAuthoredMachinePublication } from "./authored-machine";
import { BrowserMachineRuntime, browserMachineDefinition, parseBrowserMachinePublication } from "./browser-machine";
import { matchVerifiedStructure, type UiExperienceHooks, type UiExperienceMatcher } from "./ui-experience";
import { fileDownloadName, mediaTypeFromBytes, mediaTypeOf, Warehouse } from "./legacy/warehouse";
import { businessSystemDisabled, businessSystemHidden, type Artifact, type BusinessConversion, type BusinessSystem, type Event, type HarnessProfile, type OperatorSignalKind, type OperatorSignalSeverity, type ProjectUpdate, type TalkMessage } from "./models";
import { isMachineProducerProof } from "./machine-provenance";
import { configurationTaskRef } from "./machine-lifecycle-contract";
import type { RuntimeHealth } from "../runtime/podman";
import { selectedContainerProvider } from "../runtime/selected";
import { LocalSecretProvider, ProviderError, SqliteStateProvider, type StorageProviders } from "./storage";
import { createStorageProviders, probeStorageStatus, storageStatus } from "./storage-factory";
import { resolveStorageProviderConfig } from "./providers";
import { ForemanCoordinator } from "./foreman";
import { foremanActionContext } from "./foreman-action-context";
import { foremanMailboxBindingScope, foremanMailboxPermissionGrantScope, foremanMailboxPermissionResponseInbox, foremanMailboxResourceScope, foremanMailboxRunSystems, foremanPermissionGrantSignalQuery, foremanPermissionGrantUnitRunQuery, permissionGrantTargetMatches } from "./foreman-mailbox";
import { createForemanResearchGateway } from "./foreman-research";
import { ResearchBrowserRuntime } from "./research-browser";
import { readRunBindings, rebuildRejection, replacedRunConflict, RunRebuildError } from "./operator-run-rebuild";
import { foremanMailboxHarnessConfigurer, foremanMailboxPromptLocale, foremanMailboxRunVerification } from "./foreman-mailbox";
import { renderPrompt } from "./prompt-library";
import { faultWaitNotCancellable, operatorFaultVerificationUnavailable, parseFaultWaitCancellation } from "./operator-faults";
import { publicFaultExternalWait } from "./operator-faults";
import { cancelForemanPatrolPath, experienceReviewNotSkippable, invalidExperienceReview, readScheduledTasks,
  scheduledPatrolId, scheduledPatrolLimit, scheduledTaskAccessDenied, scheduledTasksPath, skipExperienceReviewPath } from "./scheduled-tasks";
import { businessResourceRoutes, recoverBusinessResourceWaits } from "./business-resource-grants";
import { continuationChanged, continuationSource, factoryAdmissionFailure, factoryJoin, invalidContinuation, invalidFactoryJoin, isFactoryJoin } from "./factory-run";
import { factoryTargetUnavailable, type FactoryRunContinuation } from "./factory-run";
import { prepareProjectSources, type PrepareProjectSources } from "./project-source-mounts";
import { repositoryReference } from "./project-sources";
import { createMaterialFileStage } from "./material-files";
import type { RegisterRepository } from "./project-registration";
import { authoredProjectSourceFormat, authoredProjectSourceReceipt, captureAuthoredProjectSource, checkoutAuthoredProjectSource, type AuthoredProjectSnapshot } from "./authored-project-source";
import { foremanCredentialAsync } from "./foreman-credentials";
import { activeForemanProfileKey, verifyHarness } from "./harness-verification";
import { OperatorCoordinator, projectCredentialName, type OperatorCoordinatorOptions } from "./operator";
import { harnessConfigurationProfileId, harnessProfileDirectory, operatorBindingRequestFailure, operatorBindingView, operatorConfigurationImpact, operatorConfigurationState, operatorConfigurationTasks, operatorContainerNetwork, operatorProfileImpact, parseDeveloperOperator, parseOperatorBinding } from "./operator-binding";
import { modelCredentialEndpoint, operatorCredentialChange, operatorCredentialKey } from "./operator-credential-delegation";
import { managementCapabilities, managementCapabilityDocument } from "./management-capabilities";
import { handleOperatorSkillManagement, OperatorSkills, readOperatorSkillHistory } from "./operator-skills";
import { foremanContainerNetwork, harnessControlPlaneRoot, harnessEndpointEnv, harnessCatalog, officialHarness, resolveOfficialHarness, supportsContainerMounts, type OfficialSpawn } from "./harness";
import type { AcpSpawn } from "./acp";
import { installAdapterPath, installLocalHarness, localHarnesses, localHarnessStatusPath } from "./harness-local-routes";
import { archiveReviewOperatorId } from "./archive-review";
import { captureBusinessKernel, kernelRunMetadata, loadBusinessKernel, materializeBusinessKernel } from "./business-kernel-bridge";
import { createBusinessKernelExecution } from "./business-kernel-bridge";
import { MachineExecutor } from "./machine-executor";
import { Context } from "./legacy/context";
import { hasTable } from "./legacy/schema";
import type { ContainerProvider } from "../runtime/podman";
import { FactoryError } from "./legacy/errors";
import { EpochStore } from "./legacy/registry-epochs";
import { readGovernedRegistry } from "./legacy/registry-config";
import { loadSnapshot, type Snapshot } from "./legacy/snapshot";
import { RuntimeRevisionStore, validateOperatorSandboxGrant } from "./runtime-revisions";
import { IngressService } from "./ingress";
import { DeliveryWebhookManager, DELIVERY_EVENT_TYPES, type DeliveryEventType } from "./delivery-webhooks";
import { foremanUnavailableGraceSeconds, validateHumanActionAnswer } from "./human-action-cards";
import { retryFailedTurn } from "./human-action-command";
import { harnessCredentialOptions, harnessCredentialPrompt, prepareHarnessCredential } from "./harness-credential-card";
import { canManageProjectUpload, isProjectUploadCard, readProjectUploadAnswer } from "./foreman-project-upload";
import { readWebTalk, saveTalkFiles } from "./foreman-attachments";
import { sameSecretAnswer, submitProjectSecret, secretSubmissionResponse } from "./project-secret-submission";
import { releaseHealth } from "./factory-releases";
import { parseFactoryInputRefs, parseRawInputRefs, publicFactoryInputCandidates, rawInputInvalid, rawInputUnavailable, upstreamInputInvalid, upstreamInputUnavailable } from "./factory-run-inputs";
import { ownedProjectSecretRef, replaceProjectSecret } from "./project-secret-update";
import { harnessScope, defaultPlatformSettings, getActivePlatformSettings, mergePlatformSettings, mergePlatformSettingsPatches, setActivePlatformSettingsOverride, stripRemovedPlatformSettings, validatePlatformSettingsPatch, type PlatformSettingsPatch } from "./platform-settings";
import { evaluateMrlSandbox } from "./mrl-governance-api";
import { buildConstitutionDraft } from "./constitution-draft";
import { authenticatedConstitutionAdministrator, constitutionActiveKey, constitutionDraftKey, constitutionLegacyKey, constitutionChangeRequest, constitutionDraftUpdate, constitutionProposal, constitutionProposalOrigin, constitutionSignoff, constitutionView, describedConstitution, webConstitution } from "./constitution-governance";
import { foremanMailboxConstitutionInbox } from "./foreman-mailbox";
import { buildWebMentionTree } from "./web-mentions";
import { handleRecycleRequest, isRecycled, purgeExpiredBusinessSystems } from "./business-recycle";
import { readForemanTimeline, readForemanTimelineQuery } from "./foreman-timeline";
import { publicForemanEventData } from "./foreman-tool-diagnostics";
import { defaultTrustedForemanImage, HarnessImageWaits, isManagedHarnessImageProfile, isManagedHarnessImageReference, ManagedHarnessImageResolver, needsManagedImageUpgrade, trustedForemanImageProjection } from "./trusted-foreman-image";
import { createHarnessUpgrade, harnessUpgradePath, upgradedImage, upgradedImageKey, type HarnessImageBuilder } from "./harness-upgrade";
import { discoverModelCatalog, harnessInterfaceForRuntime, modelHarnessCandidates, normalizeHarnessInterface, type HarnessInterfaceType } from "./harness-interfaces";
import { apiMessageHeader, apiMessageKey } from "../../shared/api-messages";

function defaultHeaders(): Record<string, string> {
  return { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
}
const response = (body: unknown, status = 200) => {
  const headers = defaultHeaders();
  const key = apiMessageKey(status, body);
  if (key) headers[apiMessageHeader] = key;
  return new Response(JSON.stringify(body), { status, headers });
};
const SECRET_TEXT = /(api[_-]?key|secret|token|password|authorization|cookie)\s*[:=]\s*\S+/gi;
const redactText = (value: string) => value.replace(SECRET_TEXT, (match) => `${match.split(/[:=]/, 1)[0]}=[REDACTED]`);

function isLoopbackHost(host: string): boolean {
  const value = host.replace(/^\[|\]$/g, "").split(":")[0].toLowerCase();
  return value === "localhost" || value === "127.0.0.1" || value === "::1";
}

type AuthScope = {
  role?: "admin" | "foreman" | "operator" | "viewer";
  business_systems?: string[];
  projects?: string[];
};

type AuthPrincipal = {
  role: "admin" | "foreman" | "operator" | "viewer";
  businessSystems?: ReadonlySet<string>;
  projects?: ReadonlySet<string>;
  scoped: boolean;
};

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
    return {
      role: scope.role ?? "viewer",
      businessSystems: new Set(scope.business_systems ?? []),
      projects: new Set(scope.projects ?? []),
      scoped: true,
    };
  }
  if (configuredToken) {
    if (presented !== configuredToken) return undefined;
    return { role: "admin", scoped: false };
  }
  if (isLoopbackHost(new URL(request.url).hostname)) return { role: "admin", scoped: false };
  return undefined;
}

function canAccessSystem(principal: AuthPrincipal, businessSystemId: string): boolean {
  return !principal.scoped || principal.role === "admin" || Boolean(principal.businessSystems?.has("*") || principal.businessSystems?.has(businessSystemId));
}

type ProjectLookup = { getProject(id: string): { businessSystemId?: string } | undefined };

function canAccessProject(principal: AuthPrincipal, store: ProjectLookup, projectId: string): boolean {
  if (!principal.scoped || principal.role === "admin") return true;
  if (principal.projects?.has("*") || principal.projects?.has(projectId)) return true;
  const project = store.getProject(projectId);
  return Boolean(project?.businessSystemId && (principal.businessSystems?.has("*") || principal.businessSystems?.has(project.businessSystemId)));
}

function canAccessBusinessSystem(principal: AuthPrincipal, store: ProjectLookup, businessSystemId: string): boolean {
  // A business-system endpoint exposes the whole system graph and all of its
  // projects. A project grant therefore cannot be widened into a system
  // grant by discovering the project's parent system.
  return canAccessSystem(principal, businessSystemId);
}

function projectAssignments(store: Pick<SqliteStore, "db">, systemId?: string) {
  const scope = systemId === undefined ? "" : " AND business_system_id=?";
  return store.db.query<{ id: string; business_system_id: string | null }>(`
    SELECT id,business_system_id FROM projects WHERE NOT EXISTS (
      SELECT 1 FROM business_recycle_bin recycle WHERE recycle.business_system_id=projects.business_system_id)
      ${scope} ORDER BY created_at,id`).all(...(systemId === undefined ? [] : [systemId]));
}

function canViewBusinessSystemProjection(principal: AuthPrincipal, store: ProjectLookup & Pick<SqliteStore, "db">, businessSystemId: string): boolean {
  return canAccessBusinessSystem(principal, store, businessSystemId)
    || projectAssignments(store, businessSystemId).some(project => principal.projects?.has("*") || principal.projects?.has(project.id));
}

function canMutate(principal: AuthPrincipal, role: "foreman" | "operator" = "operator"): boolean {
  return !principal.scoped || principal.role === "admin" || principal.role === role || principal.role === "foreman";
}

function visibleBusinessSystemIds(principal: AuthPrincipal | undefined, store: SqliteStore): Set<string> | undefined {
  if (!principal?.scoped || principal.role === "admin") return undefined;
  const granted = new Set(projectAssignments(store).flatMap(({ id, business_system_id }) =>
    business_system_id && (principal.projects?.has("*") || principal.projects?.has(id) || canAccessSystem(principal, business_system_id))
      ? [business_system_id] : []));
  const systems = new Set(store.listBusinessSystemSummaries()
    .filter(system => granted.has(system.id) || canAccessSystem(principal, system.id)).map(system => system.id));
  for (const id of granted) systems.add(id);
  return systems;
}

function scopedFactoryGraph<T extends { nodes?: Array<{ id: string }>; edges?: Array<{ source: string; target: string }> }>(graph: T, systems: Set<string> | undefined): T {
  if (!systems) return graph;
  const nodes = (graph.nodes ?? []).filter((node) => systems.has(node.id));
  const allowed = new Set(nodes.map((node) => node.id));
  const edges = (graph.edges ?? []).filter((edge) => allowed.has(edge.source) && allowed.has(edge.target));
  return { ...graph, nodes, edges };
}

type WebReadScope = { systemId?: string; projectId?: string };

function webReadScope(url: URL, principal: AuthPrincipal | undefined, store: SqliteStore): WebReadScope | Response {
  const systemId = url.searchParams.get("business_system_id") ?? undefined;
  const projectId = url.searchParams.get("project_id") ?? undefined;
  if (systemId === "" || projectId === "") return response({ code: "INVALID_SCOPE", message: "业务范围标识不能为空" }, 400);
  if (systemId && (!store.getBusinessSystem(systemId) || (principal && !canViewBusinessSystemProjection(principal, store, systemId)))) {
    return response({ code: "FORBIDDEN_SCOPE", message: "无法读取该业务系统" }, 403);
  }
  const project = projectId ? store.getProject(projectId) : undefined;
  if (projectId && (!project || (principal && !canAccessProject(principal, store, projectId)))) {
    return response({ code: "FORBIDDEN_SCOPE", message: "无法读取该项目" }, 403);
  }
  if (systemId && project && project.businessSystemId !== systemId) return response({ code: "PROJECT_SYSTEM_MISMATCH", message: "项目不属于该业务系统" }, 400);
  return { systemId: systemId ?? project?.businessSystemId, projectId };
}

function talkMetadataVisible(store: SqliteStore, metadata: Record<string, unknown>, principal: AuthPrincipal | undefined,
  systems: Set<string> | undefined, filter: WebReadScope) {
  if (metadata.foreman_session_id && principal?.role !== "admin") return false;
  const projectId = typeof metadata.project_id === "string" ? metadata.project_id : undefined;
  const systemId = typeof metadata.business_system_id === "string" ? metadata.business_system_id : projectId ? store.getProject(projectId)?.businessSystemId : undefined;
  if ((filter.projectId && projectId !== filter.projectId) || (filter.systemId && systemId !== filter.systemId)) return false;
  if (!systems) return true;
  if (projectId && principal) return canAccessProject(principal, store, projectId);
  return Boolean(systemId && systems.has(systemId) && principal && canAccessSystem(principal, systemId));
}

function scopedTalkMessages(store: SqliteStore, limit: number, principal: AuthPrincipal | undefined, systems: Set<string> | undefined, filter: WebReadScope = {}) {
  // A scoped bootstrap only needs the latest conversation window. Reading the
  // complete talk table here made opening a busy workarea scale with the full
  // factory history instead of the requested page size.
  const messages = filter.systemId || filter.projectId
    ? store.listTalkMessages(Math.max(limit * 4, limit), { excludeCancelled: true })
    : store.recentTalk(Math.max(limit * 4, limit));
  if (!systems && !filter.systemId && !filter.projectId) return messages.slice(-limit);
  return messages.filter((message) => {
    const own = message.metadata ?? {};
    const inboxId = message.role === "foreman" ? own.inbox_id ?? own.turn_id : undefined;
    const envelope = typeof inboxId === "string" ? store.getForemanMessage(inboxId) : undefined;
    const metadata = envelope ? { ...store.talkMessageMetadata(envelope.messageId), ...own } : own;
    return talkMetadataVisible(store, metadata, principal, systems, filter);
  }).slice(-limit);
}

function webProjectIds(store: SqliteStore, principal: AuthPrincipal | undefined, systems: Set<string> | undefined, filter: WebReadScope = {}) {
  if (!systems && !filter.systemId && !filter.projectId) return undefined;
  return new Set(projectAssignments(store, filter.systemId)
    .filter(({ id, business_system_id }) => (!filter.projectId || filter.projectId === id)
      && (!systems || business_system_id && systems.has(business_system_id)
        && (!principal?.scoped || principal.projects?.has("*") || principal.projects?.has(id) || canAccessSystem(principal, business_system_id))))
    .map(({ id }) => id));
}

function scopedAssets(store: SqliteStore, limit: number, projectIds: Set<string> | undefined) {
  if (!projectIds) return webAssets(store, limit);
  const { records } = store.projectAssetWindow([...projectIds], limit);
  return projectWebAssets(store, records.reverse(), []);
}

function scopedAssetPage(store: SqliteStore, limit: number, older: AssetCursor | undefined, projectIds: Set<string> | undefined, filter: AssetFilter = "all") {
  if (!projectIds) return undefined;
  const page = store.projectAssetWindow([...projectIds], limit, older, filter);
  return { items: projectWebAssets(store, page.records, []), total: page.total, older: page.older };
}

function talkScopeMetadata(body: Record<string, unknown>, principal: AuthPrincipal | undefined, store: SqliteStore): {
  metadata?: Record<string, unknown>;
  error?: Record<string, unknown>;
  status?: number;
} {
  const requestedSystem = typeof body.business_system_id === "string" && body.business_system_id.length > 0 ? body.business_system_id : undefined;
  const requestedProject = typeof body.project_id === "string" && body.project_id.length > 0 ? body.project_id : undefined;
  const project = requestedProject ? store.getProject(requestedProject) : undefined;
  if (requestedProject && !project) return { error: { error: "project was not found" }, status: 404 };
  if (requestedSystem && !store.getBusinessSystem(requestedSystem)) return { error: { error: "business system was not found" }, status: 404 };
  if (requestedSystem && project?.businessSystemId && project.businessSystemId !== requestedSystem) {
    return { error: { code: "SCOPE_INVALID", message: "项目不属于指定业务系统" }, status: 400 };
  }
  const systemId = requestedSystem ?? project?.businessSystemId;
  const runId = typeof body.run_id === "string" && body.run_id.length > 0 ? body.run_id : undefined;
  const appendToInboxId = typeof body.append_to_inbox_id === "string" && body.append_to_inbox_id.length > 0 ? body.append_to_inbox_id : undefined;
  const feedback = typeof body.feedback === "string" && body.feedback.trim().length > 0 ? redactText(body.feedback.trim()) : undefined;
  const artifactRefs = Array.isArray(body.artifact_refs) ? body.artifact_refs.filter((item): item is string => typeof item === "string" && item.length > 0) : undefined;
  const materialRefs = Array.isArray(body.material_refs) ? body.material_refs.filter((item): item is string => typeof item === "string" && item.length > 0) : undefined;
  if (body.artifact_refs !== undefined && !artifactRefs) return { error: { error: "artifact_refs must be an array of references" }, status: 400 };
  if (body.material_refs !== undefined && !materialRefs) return { error: { error: "material_refs must be an array of references" }, status: 400 };
  if (runId) {
    const run = store.getBusinessRun(runId);
    if (!run) return { error: { error: "run was not found" }, status: 404 };
    if (systemId && run.businessSystemId !== systemId) return { error: { code: "SCOPE_INVALID", message: "运行不属于指定业务系统" }, status: 400 };
  }
  if (appendToInboxId) {
    const target = store.getForemanMessage(appendToInboxId);
    if (!target) return { error: { error: "target Foreman session was not found" }, status: 404 };
    if (target.status === "cancelled") {
      return { error: { code: "FOREMAN_SESSION_NOT_AVAILABLE", message: "已取消的厂长会话不能继续附加对话" }, status: 409 };
    }
    if (principal && !talkEnvelopeVisible(principal, store, target)) return { error: { code: "FORBIDDEN_SCOPE", message: "当前凭据没有该会话权限" }, status: 403 };
    const targetMetadata = store.talkMessageMetadata(target.messageId);
    if ((systemId && targetMetadata.business_system_id !== systemId) || (requestedProject && targetMetadata.project_id !== requestedProject)) {
      return { error: { code: "SCOPE_INVALID", message: "附加会话不属于当前范围" }, status: 400 };
    }
  }
  if (systemId && [...(artifactRefs ?? []), ...(materialRefs ?? [])].length) {
    const invalid = store.invalidBusinessInputRefs(systemId, [...(artifactRefs ?? []), ...(materialRefs ?? [])]);
    if (invalid.length) return { error: { error: "referenced records must belong to the current business system", detail: { refs: invalid } }, status: 400 };
  }
  if (principal?.scoped) {
    if (systemId && !canAccessBusinessSystem(principal, store, systemId)
      && !(requestedProject && project?.businessSystemId === systemId && canAccessProject(principal, store, requestedProject))) {
      return { error: { code: "FORBIDDEN_SCOPE", message: "当前凭据没有该业务系统权限" }, status: 403 };
    }
    if (requestedProject && !canAccessProject(principal, store, requestedProject)) return { error: { code: "FORBIDDEN_SCOPE", message: "当前凭据没有该项目权限" }, status: 403 };
    if (principal.role !== "admin" && !systemId && !requestedProject) {
      return { error: { code: "SCOPE_REQUIRED", message: "范围凭据的厂长消息需要业务系统或项目上下文" }, status: 400 };
    }
  }
  const references = Array.isArray(body.references)
    ? body.references
      .filter((item: unknown): item is Record<string, unknown> => Boolean(item && typeof item === "object" && !Array.isArray(item)))
      .slice(0, 16)
      .map((item) => portableValue(item))
    : undefined;
  return { metadata: {
    ...(body.foreman_session_id !== undefined ? { foreman_session_id: body.foreman_session_id } : {}),
    ...(systemId ? { business_system_id: systemId } : {}), ...(requestedProject ? { project_id: requestedProject } : {}),
    ...(runId ? { run_id: runId } : {}), ...(artifactRefs?.length ? { artifact_refs: artifactRefs } : {}),
    ...(materialRefs?.length ? { material_refs: materialRefs } : {}), ...(feedback ? { feedback } : {}),
    ...(references?.length ? { references } : {}), ...(appendToInboxId ? { append_to_inbox_id: appendToInboxId } : {}),
  } };
}

function talkEnvelopeVisible(principal: AuthPrincipal, store: ProjectLookup & Pick<SqliteStore, "talkMessageMetadata">, envelope: { messageId: string }): boolean {
  if (!principal.scoped || principal.role === "admin") return true;
  return envelopeMetadataVisible(principal, store, store.talkMessageMetadata(envelope.messageId));
}

function envelopeMetadataVisible(principal: AuthPrincipal, store: ProjectLookup, metadata: Record<string, unknown>): boolean {
  if (metadata.foreman_session_id && principal.role !== "admin") return false;
  const projectId = typeof metadata.project_id === "string" ? metadata.project_id : undefined;
  if (projectId) return canAccessProject(principal, store, projectId);
  const systemId = typeof metadata.business_system_id === "string" ? metadata.business_system_id : undefined;
  return Boolean(systemId && canAccessBusinessSystem(principal, store, systemId));
}

function corsHeaders(request: Request): Record<string, string> {
  const configured = process.env.MAO_CORS_ORIGIN?.trim();
  const origin = request.headers.get("origin");
  return configured && origin === configured ? { "access-control-allow-origin": configured, "vary": "Origin" } : {};
}

function authorizedRequest(request: Request): boolean {
  const principal = authenticateRequest(request);
  if (!principal) return false;
  if (["GET", "HEAD", "OPTIONS"].includes(request.method)) return true;
  const csrf = process.env.MAO_CSRF_TOKEN?.trim();
  if ((process.env.MAO_AUTH_TOKEN?.trim() || configuredAuthScopes() !== undefined) && (!csrf || request.headers.get("x-mao-csrf") !== csrf)) return false;
  return allowsManagementWrite(request);
}

export interface BackendApp {
  readonly management: ManagementPlane;
  readonly machineWeb: MachineWebPlatform;
  readonly browserWorkbench: BrowserWorkbench;
  readonly desktop: DesktopSharingHub;
  readonly crossdeskDevices: CrossDeskDeviceRegistry;
  store: SqliteStore;
  events: EventBus;
  vault: VaultAccess;
  storage: StorageProviders;
  foreman: ForemanCoordinator;
  operator: OperatorCoordinator;
  runtimeRevisions: RuntimeRevisionStore;
  deliveries: DeliveryWebhookManager;
  ingress: IngressService;
  registerRepository: RegisterRepository;
  recoverQueuedWork(): void;
  fetch(request: Request): Response | Promise<Response>;
  stop(): void;
  shutdown: () => Promise<void>;
}

export interface RuntimeProbe {
  readonly name?: string;
  health(): Promise<RuntimeHealth>;
  ensureReady?(): Promise<RuntimeHealth>;
}

function runtimeProvider(runtime: RuntimeProbe): string {
  return typeof runtime.name === "string" && runtime.name.length > 0 ? runtime.name : "podman";
}

function runtimeDependency(health: RuntimeHealth, provider = "podman", checking = false) {
  const label = provider === "local" ? "本机" : provider === "kiri" ? "Kiri" : "Podman";
  return {
    state: checking ? "unknown" : health.available ? "online" : "offline",
    version: !checking && health.available ? provider === "local" ? Bun.version : "available" : null,
    message: checking ? `正在探测 ${label} 运行时` : health.available ? provider === "local" ? "本机运行时在线" : `${label} 运行时在线` : `${label} 运行时不可用：${health.reason ?? "unknown"}`,
    provider,
    machine: health.machine,
    rootless: health.rootless,
  };
}

interface BackendAppOptions {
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
  dbPath?: string;
  legacyPath?: string;
  runtime?: RuntimeProbe | ContainerProvider;
  vault?: VaultAccess;
  storageRoot?: string;
  foreman?: { cwd?: string; spawn?: OfficialSpawn; acpSpawn?: AcpSpawn; prepareSources?: PrepareProjectSources };
  operator?: Pick<OperatorCoordinatorOptions, "cwd" | "spawn" | "acpSpawn" | "materialStage" | "prepareSources" | "platformContractRoot" | "operatorMailbox">;
  harnessVerificationTimeoutMs?: number;
  buildHarnessImage?: HarnessImageBuilder;
  dispatchWork?: boolean;
  clock?: Clock;
  uuid?: () => string;
  storage?: StorageProviders;
}

export function createApp(options: BackendAppOptions = {}): BackendApp {
  const storageRoot = resolve(options.storageRoot ?? process.env.FACTORY_ROOT ?? dirname(process.env.FACTORY_DB_PATH ?? ".factory/factory.db"));
  const storageConfig = options.storage?.config ?? resolveStorageProviderConfig();
  if (!options.storage && storageConfig.mode === "production" && storageConfig.state !== "sqlite") {
    throw new ProviderError("PROVIDER_CONFIG_INVALID", "production remote provider state requires createAsyncApp and MAO_ASYNC_SQL=1", { state: storageConfig.state, required: "MAO_ASYNC_SQL=1" });
  }
  const crossdeskDevices = options.crossdeskDevices ?? new CrossDeskDeviceRegistry(join(storageRoot,"crossdesk","devices.sqlite"));
  const ownsCrossdeskDevices = !options.crossdeskDevices;
  const externalStorage = storageConfig.state !== "sqlite" || storageConfig.blob !== "local" || storageConfig.secret !== "local";
  let storage: StorageProviders;
  let store: SqliteStore;
  let vault: VaultAccess;
  if (options.storage || externalStorage) {
    storage = options.storage ?? createStorageProviders({ root: storageRoot });
    if (!storage.state.database) {
      throw new ProviderError("PROVIDER_UNAVAILABLE", "active state provider does not expose the synchronous business repository boundary", {
        state: storage.config.state,
      });
    }
    store = new SqliteStore(options.dbPath, options.legacyPath, {
      clock: options.clock,
      uuid: options.uuid,
      database: storage.state.database,
    });
    vault = options.vault ?? new UnavailableVaultStore();
  } else {
    store = new SqliteStore(options.dbPath, options.legacyPath, {
      clock: options.clock,
      uuid: options.uuid,
    });
    vault = options.vault ?? new VaultStore(undefined, undefined, store.clock);
    storage = createStorageProviders({
      root: storageRoot,
      state: new SqliteStateProvider(store.db, false),
      secret: new LocalSecretProvider(vault),
    });
  }
  const writable=storage.config.state==="sqlite"?localAuthorityGuard(store.db):()=>true;
  if (!writable()) {
    storage.state.close();
    store.close();
    throw new FactoryError("MANAGEMENT_FENCED","管理写入已冻结，请先核对恢复点");
  }
  const unfencedStore={dbPath:store.dbPath,db:store.db};
  if(storage.config.state==="sqlite")store.fenceWrites(writable);
  let machineWeb!: MachineWebPlatform;
  const onMachineHostFailure = async (machineId:string, reason:string) => {
    const runtime = (await machineWeb.development.get(machineId))?.state.runtimeLifecycle;
    if (!runtime || !["starting", "ready"].includes(runtime.status)) return;
    await machineWeb.development.transitionRuntimeLifecycle(machineId, "degrade", { reason });
  };
  const management = new ManagementPlane({releaseStore:async()=>store,root:storageRoot,blob:storage.blob,secret:storage.secret,env:process.env,
    ownsDatabase:true,database:async()=>managementDatabase(unfencedStore),notify:id=>dispatchForemanIfConfigured(id),
    onMachineHostFailure,
  });
  const desktop = new LocalDesktop(hostRelease(storageRoot,process.env,options.crossdeskRelease));
  // A registry revoke is a terminal host condition. Stop the local CrossDesk
  // surface as soon as its device lease is rejected so a stale watch session
  // cannot remain selectable after the device disappeared from the cluster.
  const onCrossDeskDeviceRevoked = () => {
    const machineId = process.env.MAO_DESKTOP_MACHINE_ID;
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
    const machineId = process.env.MAO_DESKTOP_MACHINE_ID;
    desktop.setDeviceLease(new CrossDeskDeviceBootstrapLease({ ...options.crossdeskDeviceBootstrap, ...(machineId && { expectedMachineId: machineId }) }, globalThis.fetch, onCrossDeskDeviceRevoked));
  }
  const desktopHub = new DesktopSharingHub({ registry: crossdeskDevices });
  desktopHub.add({id:"local",machineId:process.env.MAO_DESKTOP_MACHINE_ID,surfaceId:"desktop.local",desktop});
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
  const managedBrowser = new ManagedBrowser({ root: join(storageRoot, "browser"), ...options.browser });
  const researchBrowser = new ResearchBrowserRuntime({ root: join(storageRoot, "research-browser"), executable: options.browser?.executable, browser: managedBrowser });
  const browserWorkbench = new BrowserWorkbench(managedBrowser, store, storage.secret, id => dispatchOperatorRun(id), { desktop:desktopHub, publicOrigin: process.env.MAO_PUBLIC_ORIGIN, localTest: options.browser?.allowLoopback });
  const events = new EventBus(store);
  const unsubscribeAuthorization = events.subscribe(event => browserWorkbench.onBusinessEvent(event));
  const deliveries = new DeliveryWebhookManager(store, events, storage?.secret ?? new LocalSecretProvider(vault), globalThis.fetch, store.clock, async () => (await management.start()).ledger);
  const runtimeRevisions = new RuntimeRevisionStore(store);
  const operatorSkills = new OperatorSkills(store.db, storage.blob, () => store.clock.now().toISOString());
  const readPlatformSettings = () => {
    const saved = store.getPlatformRecord("platform_settings");
    const patch = stripRemovedPlatformSettings(saved?.value);
    setActivePlatformSettingsOverride(patch);
    return mergePlatformSettings(defaultPlatformSettings(), patch, saved?.updatedAt);
  };
  readPlatformSettings();
  const eventStreams = new AbortController();
  let uploadWarehouse: Warehouse | undefined;
  const uploads = () => uploadWarehouse ??= new Warehouse(storageRoot, store.db, store.clock, new RandomIds(), storage.blob);
  let runtime: RuntimeProbe | ContainerProvider = options.runtime ?? selectedContainerProvider();
  machineWeb = new MachineWebPlatform({authority:async()=> (await management.start()).ledger,root:storageRoot, store, blob:storage.blob, provider:() => {
    if (!("open" in runtime)) throw new FactoryError("MACHINE_RUNTIME_UNAVAILABLE","当前环境缺少 Machine 容器运行时");
    return runtime as ContainerProvider;
  }});
  desktop.setRuntimeLifecycleHook(async (type, details) => {
    const machineId = process.env.MAO_DESKTOP_MACHINE_ID;
    // A LocalDesktop must never run outside the durable Machine supervisor.
    // A no-op path here would make the hook look installed while silently
    // dropping every lifecycle transition, leaving CrossDesk unmanaged.
    if (!machineId) throw new FactoryError("MACHINE_RUNTIME_LIFECYCLE_REQUIRED", "本机桌面缺少 MAO_DESKTOP_MACHINE_ID，无法绑定 Machine 生命周期监管器");
    const lifecycle = await machineWeb.development.get(machineId);
    const runtime = lifecycle?.state.runtimeLifecycle;
    if (!runtime || runtime.kind !== "desktop") throw new FactoryError("MACHINE_RUNTIME_LIFECYCLE_REQUIRED", "本机桌面未登记 desktop Machine 运行生命周期");
    const configurationRef = details?.configurationRef ?? runtime.configurationRef
      ?? (lifecycle.state.configurationTask && configurationTaskRef(lifecycle.state.configurationTask));
    if (type === "ready" && !configurationRef) throw new Error("desktop runtime lifecycle has no configuration reference");
    return machineWeb.development.transitionRuntimeLifecycle(machineId, type,
      type === "ready" ? { ...details, configurationRef } : details);
  });
  let provider = runtimeProvider(runtime);
  if (process.env.NODE_ENV !== "test") {
    for (const profile of store.listHarnessProfiles()) {
      if (provider !== "local" && !profile.image && !profile.imageOrigin && needsManagedImageUpgrade(profile.runtime, profile.image, profile.verification)) {
        store.saveHarnessProfile({ ...profile, imageOrigin: "managed", executionMode: "trusted_container", network: profile.role === "foreman" ? "bridge" : profile.network, verification: { state: "pending", checkedAt: store.timestamp() } });
      }
    }
    store.reconcileForemanUnavailableCards();
  }
  const imageWaits = new HarnessImageWaits(getActivePlatformSettings().runtime);
  const refreshRuntimeFromSettings = () => {
    if (options.runtime) return;
    runtime = selectedContainerProvider();
    imageWaits.refresh(getActivePlatformSettings().runtime);
    provider = runtimeProvider(runtime);
    runtimeHealthPromise = undefined;
    runtimeReadyPromise = undefined;
    runtimeProbeNotification = undefined;
  };
  let runtimeCache: { at: number; health: RuntimeHealth } | undefined;
  let runtimeHealthPromise: Promise<RuntimeHealth> | undefined;
  let runtimeProbeNotification: Promise<void> | undefined;
  const runtimeHealth = async (refresh = false): Promise<RuntimeHealth> => {
    if (!refresh && runtimeCache && store.clock.monotonic() - runtimeCache.at < 5) return runtimeCache.health;
    const previous = runtimeCache;
    const pending = runtimeHealthPromise ?? (runtimeHealthPromise = (async () => {
      const checked = runtime;
      const health = await checked.health();
      if (checked !== runtime) return runtimeHealth();
      // A readiness request can finish while an earlier passive probe is still running.
      if (runtimeCache && runtimeCache !== previous) return runtimeCache.health;
      runtimeCache = { at: store.clock.monotonic(), health };
      return health;
    })());
    try {
      return await pending;
    } finally {
      if (runtimeHealthPromise === pending) runtimeHealthPromise = undefined;
    }
  };
  const warmRuntime = () => {
    if (runtimeProbeNotification) return runtimeProbeNotification;
    runtimeProbeNotification = runtimeHealth().then((health) => {
      events.publish(`runtime.${provider}.checked`, runtimeDependency(health, provider));
    }).catch(() => undefined).finally(() => {
      runtimeProbeNotification = undefined;
    });
    return runtimeProbeNotification;
  };
  let runtimeReadyPromise: Promise<RuntimeHealth> | undefined;
  const ensureRuntimeHealth = async (): Promise<RuntimeHealth> => {
    if (!runtime.ensureReady) return runtimeHealth(true);
    const pending = runtimeReadyPromise ?? (runtimeReadyPromise = (async () => {
      const checked = runtime;
      const health = await checked.ensureReady!();
      if (checked !== runtime) return runtimeHealth();
      runtimeCache = { at: store.clock.monotonic(), health };
      return health;
    })());
    try {
      const health = await pending;
      if (!health.available) throw new Error(`${provider} runtime unavailable: ${health.reason ?? "unknown"}`);
      return health;
    } finally {
      if (runtimeReadyPromise === pending) runtimeReadyPromise = undefined;
    }
  };
  const ensureRuntime = async () => {
    if (runtimeCache?.health.available && store.clock.monotonic() - runtimeCache.at < 5) return;
    const health = await ensureRuntimeHealth();
    if (!health.available) throw new Error(`${provider} runtime unavailable: ${health.reason ?? "unknown"}`);
  };
  let stopped = false;
  const managedDefault = (id: string) => upgradedImage(id, store.getPlatformRecord(upgradedImageKey(id))?.value.image);
  let imageRetry: ReturnType<typeof setTimeout> | undefined;
  const imageResolvers = new WeakMap<ContainerProvider, ManagedHarnessImageResolver>();
  const scheduleImageRetry = (delay = 5_000) => {
    if (stopped || options.dispatchWork === false || imageRetry !== undefined) return;
    imageRetry = setTimeout(() => {
      imageRetry = undefined;
      if (!stopped) recoverQueuedWork();
    }, delay);
  };
  const prepareHarnessImage = async (profile: HarnessProfile, signal?: AbortSignal, candidate = false): Promise<HarnessProfile | undefined> => {
    const managed = isManagedHarnessImageProfile(profile);
    if (!managed && !isManagedHarnessImageReference(profile.image)) return profile;
    const definition = resolveOfficialHarness(profile.runtime);
    const currentRuntime = runtime;
    if (!definition || !("resolveImage" in currentRuntime)) return profile;
    const containerProvider = currentRuntime as ContainerProvider;
    let preferred: string | undefined;
    try {
      preferred = managed && !profile.image ? managedDefault(profile.runtime) : undefined;
      await ensureRuntime();
      let resolver = imageResolvers.get(containerProvider);
      if (!resolver) imageResolvers.set(containerProvider, resolver = new ManagedHarnessImageResolver(containerProvider));
      const image = await resolver.resolve(preferred ? { ...profile, image: preferred, imageOrigin: "managed" } : profile,
        definition.acpExecutable ?? definition.executable);
      if (stopped || signal?.aborted) return;
      if (runtime !== currentRuntime) {
        scheduleImageRetry(0);
        return;
      }
      if (!image) throw new Error("正在准备 Harness 容器镜像");
      imageWaits.ready(profile.id, candidate);
      if (candidate) return { ...profile, image };
      const current = store.listHarnessProfiles().find(({ id }) => id === profile.id);
      if (!managed) {
        if (image === profile.image && current?.image === image && current.imageOrigin === profile.imageOrigin
          && current.runtime === profile.runtime && current.role === profile.role && current.updatedAt === profile.updatedAt) return current;
        scheduleImageRetry(0);
        return;
      }
      if (current?.image === image && current.imageOrigin === "managed" && current.runtime === profile.runtime && current.role === profile.role) return current;
      const updated = store.replaceManagedHarnessImage(profile, image);
      if (!updated) {
        scheduleImageRetry(0);
        return;
      }
      events.publish("harness.image.ready", { id: profile.id, runtime: definition.id, role: profile.role });
      return updated;
    } catch (error) {
      if (!stopped && !signal?.aborted) {
        scheduleImageRetry();
        if (imageWaits.changed(profile, error, preferred, candidate)) {
          try { events.publish("harness.image.waiting", { id: profile.id, runtime: definition.id, role: profile.role }); }
          catch (failure) { imageWaits.ready(profile.id, candidate); throw failure; }
        }
      }
      throw new Error(redactText(error instanceof Error ? error.message : "Harness 容器镜像暂不可用"));
    }
  };
  const imagePreparation = (transport?: { spawn?: OfficialSpawn; acpSpawn?: AcpSpawn }) =>
    options.runtime && "resolveImage" in options.runtime || !(transport?.spawn || transport?.acpSpawn) ? prepareHarnessImage : undefined;
  const verificationJobs = new Map<string, AbortController>();
  const upgradeHarness = createHarnessUpgrade({
    provider: () => !stopped && "resolveImage" in runtime ? runtime : undefined,
    ensureRuntime, build: options.buildHarnessImage, response, verificationJobs,
  });
  const databasePath = (path: string) => path === ":memory:" ? path : resolve(path);
  const archiveRoutesAvailable = store.dbPath !== ":memory:" && storage.config.state === "sqlite";
  let archiveApp: Promise<import("./async-server").AsyncBusinessApp> | undefined;
  const archiveService = () => {
    archiveApp ??= import("./async-server").then(({ createAsyncApp }) => createAsyncApp({
      root: storageRoot, browserOwner: { managedBrowser, workbench: browserWorkbench, researchBrowser },
      env: { ...process.env, FACTORY_DB_PATH: databasePath(store.dbPath), MAO_SQLITE_DSN: "sqlite://" + databasePath(store.dbPath) },
      blob: storage.blob, secret: storage.secret, kms: storage.kms, runtime: "buildRunArgv" in runtime ? runtime as ContainerProvider : undefined,
      cwd: options.operator?.cwd, spawn: options.operator?.spawn, acpSpawn: options.operator?.acpSpawn,
      archiveHarnessProfiles: async () => store.listHarnessProfiles().map(profile => ({
        id: profile.id, role: profile.role, runtime: profile.runtime, model: profile.model, mode: profile.mode,
        interface_type: profile.interfaceType, base_url: profile.baseUrl, execution_mode: profile.executionMode,
        image: profile.image, image_origin: profile.imageOrigin, network: profile.network,
        thinking_effort: profile.thinkingEffort, context: profile.contextTokens, max_turns: profile.maxTurns,
        updated_at: profile.updatedAt, api_key_configured: Boolean(profile.secretRef),
      })),
      archiveHarnessSecretRef: async (id) => store.listHarnessProfiles().find(profile => profile.id === id)?.secretRef,
      stopArchiveRun: async id => { await Promise.all([operator.cancelRun(id), machineExecutor.cancelRun(id), stopKernelRun(id)]); },
    }));
    return archiveApp;
  };
  const archiveRequest = (request: Request) => archiveService().then(app => app.fetch(request));
  const registerProject = ({ name, repoUrl, requirements, systemId }: Parameters<RegisterRepository>[0], snapshot?: AuthoredProjectSnapshot) => {
    const recorded = store.db.transaction(() => {
      const system = systemId === undefined
        ? store.createBusinessSystem({ name, metadata: { intake: true } })
        : store.getBusinessSystem(systemId);
      if (!system) return undefined;
      if (snapshot) store.recordIntakeUpload(snapshot.metadata.digest, snapshot.size);
      const project = store.createIntake({ name, repo_url: snapshot ? undefined : repoUrl, requirements, business_system_id: system.id,
        portable_sources: snapshot ? [snapshot] : undefined });
      return { system, project };
    }).immediate();
    if (!recorded) return undefined;
    const { system, project } = recorded;
    if (systemId === undefined) events.publish("business-system.created", system);
    events.publish("project.intake.created", publicProject(project));
    return { projectId: project.id, systemId: system.id, ...authoredProjectSourceReceipt(snapshot ? project.sources[0] : undefined) };
  };
  const registerRepository: RegisterRepository = (input) => registerProject(input);
  const prepareSources: PrepareProjectSources = (project, sourceOptions) => {
    // Native Windows Harnesses keep repository preparation inside the official
    // process. Container sessions explicitly pass cloneRepositories=false and
    // use the desktop engine's host-path sharing capability.
    if (process.platform === "win32" && sourceOptions?.cloneRepositories !== false && !sourceOptions?.native) {
      if (!project.sources.some((source) => source.metadata.format === authoredProjectSourceFormat)) return Promise.resolve(undefined);
      sourceOptions = { ...sourceOptions, cloneRepositories: false };
    }
    return prepareProjectSources(project, async (digest) => {
    const uploaded = store.db.query<{ size: number }>("SELECT size FROM intake_uploads WHERE digest=?").get(digest);
    if (uploaded) return { path: await uploads().ensureLocal(digest), size: uploaded.size };
    }, [storageRoot, databasePath(store.dbPath), databasePath(store.legacyPath)], { sourceCacheRoot: join(storageRoot, "source-cache"), ...sourceOptions });
  };
  const prepareMachineSources: PrepareProjectSources = (project, sourceOptions) => {
    const trustedForeman = store.listHarnessProfiles().some((profile) => profile.role === "foreman" && profile.executionMode === "trusted_container" && Boolean(profile.image));
    const strict = trustedForeman || project.sources.some((source) => source.kind !== "repo_url");
    return prepareProjectSources(project, async (digest) => {
    const uploaded = store.db.query<{ size: number }>("SELECT size FROM intake_uploads WHERE digest=?").get(digest);
    if (uploaded) return { path: await uploads().ensureLocal(digest), size: uploaded.size };
    }, [storageRoot, databasePath(store.dbPath), databasePath(store.legacyPath)], { sourceCacheRoot: join(storageRoot, "source-cache"), cloneRepositories: false, strict, ...sourceOptions });
  };
  const foremanMailboxRequests = new WeakSet<Request>();
  const foremanResearch = createForemanResearchGateway({ browser: researchBrowser });
  const a2a = new A2ARegistry(async () => (await management.start()).ledger, storage.secret, id => dispatchForemanIfConfigured(id), undefined, store.clock);
  const foreman = new ForemanCoordinator({
    a2a: a2a.client,
    machineDevelopment:machineWeb.development,
    machineGateway: machineWeb,
    store, events, ...options.foreman, ensureRuntime,
    prepareHarnessImage: imagePreparation(options.foreman),
    runtimeContext: (businessSystemId) => ({
      revisions: runtimeRevisions.list(businessSystemId),
      controls: runtimeRevisions.controls(businessSystemId),
      improvements: runtimeRevisions.listImprovements(businessSystemId),
    }),
    readSecret: (ref) => storage.secret.get(ref),
    factoryEnv: { FACTORY_ROOT: storageRoot, FACTORY_DB_PATH: databasePath(store.legacyPath), BUSINESS_DB_PATH: databasePath(store.dbPath) },
    ...delegatedHarness(()=>management.execution()),
    arbitrationLedger: async () => (await management.start()).resources,
    fetchBusiness: (request) => {
      foremanMailboxRequests.add(request);
      return fetch(request);
    },
    research: foremanResearch,
    prepareSources: options.foreman?.prepareSources ?? prepareSources,
    foremanWorkspaceRoot: join(storageRoot, "foreman", "workspaces"),
    projectUploadBlob: storage.blob,
    registerRepository,
    captureProjectSource: (workspace, directory, container, repoUrl) => captureAuthoredProjectSource(storage.blob, workspace, directory, container, repoUrl),
    checkoutAuthoredProject: async (workspace, container, id, input) => {
      const project = store.getProject(id);
      if (project) return checkoutAuthoredProjectSource(storage.blob, project, workspace, container, input);
    },
    registerAuthoredProject: registerProject,
    publishAuthoredProject: (input, snapshot) => {
      const published = store.publishAuthoredProjectSource(input, snapshot);
      if (!published) return;
      const { event, ...receipt } = published;
      if (event) events.notifyCommitted(event);
      return receipt;
    },
    resumeOperator: (runId, unitRunId) => {
      const key = legacyResumeKey(runId, unitRunId);
      const resume = legacyResumers.get(key);
      if (resume) {
        legacyResumers.delete(key);
        resume();
      }
      dispatchOperatorRun(runId);
    },
  });
  const runInBackground = (work: Promise<void>) => {
    void work.catch((error) => {
      if (!stopped) console.error("Background dispatch failed", redactText(error instanceof Error ? error.message : String(error)));
    });
  };
  const operator = new OperatorCoordinator({
    applications,
    a2a: a2a.client,
    ...delegatedHarness(()=>management.execution()),
    factoryRoot: storageRoot,
    skills: operatorSkills,
    scriptProvider: () => runtime as ContainerProvider,
    machineDevelopment:machineWeb.development,
    authoredMachines: new AuthoredMachineRuntime({ desktopPerception: options.desktopPerception, perceptionRuntime, execution: () => management.execution(), localLifecycle: {
      acquire: (machineId, sourceRef, releaseId) => machineWeb.development.acquireLocalRuntime(machineId, sourceRef, releaseId),
    }, provider: () => {
      const provider = runtime as Partial<ContainerProvider>;
      if (typeof provider.open !== "function") throw new FactoryError("AUTHORED_MACHINE_RUNTIME", "当前运行时无法启动 Machine 容器");
      return runtime as ContainerProvider;
    }, prepareSources: prepareMachineSources, reviewBlob: storage.blob, state: syncAuthoredMachineState(store.db), browser: new BrowserMachineRuntime(store.db, managedBrowser, undefined,
      options.uiExperience ? options.uiExperience.matcher ?? matchVerifiedStructure : undefined, options.uiExperience, options.browserPerception), postgres:machineWeb.callablePostgres }),
    store, events, materialStage: (target) => target === "native" || supportsContainerMounts() ? createMaterialFileStage(uploads()) : undefined,
    chrome: { chromeRoot: join(storageRoot, "browser", "runtime"), chromeExecutable: options.browser?.executable },
    ...options.operator, onProgress: dispatchOperatorRun, ensureRuntime, readSecret: (ref) => storage.secret.get(ref),
    researchBrowser,
    prepareHarnessImage: imagePreparation(options.operator),
    prepareSources: options.operator?.prepareSources ?? ((project, sourceOptions) =>
      sourceOptions?.native || supportsContainerMounts()
        ? prepareSources(project, sourceOptions) : Promise.resolve(undefined)),
    onForemanWait: (inboxId) => dispatchForemanIfConfigured(inboxId),
    onForemanSignal: (signal) => {
      const queued = store.enqueueOperatorSignal(signal);
      for (const event of queued.events) events.notifyCommitted(event);
      // Informational lifecycle records remain durable talk context. Only a
      // capability boundary or requested action starts another Foreman turn.
      if (!queued.duplicate && signal.requiresAction) dispatchForemanIfConfigured(queued.envelope.id);
    },
  });
  const hasForeman = () => store.listHarnessProfiles().some((profile) => profile.role === "foreman");
  const foremanQueueState = (): { state: "accepted" | "waiting_foreman" | "waiting_foreman_runtime"; setup_required: boolean } => {
    const profile = store.listHarnessProfiles().find((item) => item.role === "foreman");
    if (!profile) return { state: "waiting_foreman", setup_required: true };
    const executionMode = profile.executionMode ?? (profile.image ? "trusted_container" : "native_host");
    if (executionMode === "trusted_container" && !profile.image) return { state: "waiting_foreman_runtime", setup_required: false };
    return { state: "accepted", setup_required: false };
  };
  const dispatchForemanIfConfigured = (id: string) => {
    if (options.dispatchWork !== false && hasForeman()) runInBackground(foreman.dispatch(id));
  };
  const unsubscribeForemanQueue = events.subscribe((event) => {
    const failedTurn = event.type === "foreman.session.failed" && (event.data as { status?: string }).status === "failed";
    if (stopped || options.dispatchWork === false || !(failedTurn || event.type === "foreman.message.done" || event.type === "foreman.message.cancelled")) return;
    for (const id of store.listQueuedForemanMessageIds()) dispatchForemanIfConfigured(id);
  });
  const improvementFromTalk = (metadata: Record<string, unknown>) => {
    const feedback = typeof metadata.feedback === "string" ? metadata.feedback.trim() : "";
    const businessSystemId = typeof metadata.business_system_id === "string" ? metadata.business_system_id : undefined;
    const artifactRefs = Array.isArray(metadata.artifact_refs) ? metadata.artifact_refs.filter((item): item is string => typeof item === "string" && item.length > 0) : [];
    const materialRefs = Array.isArray(metadata.material_refs) ? metadata.material_refs.filter((item): item is string => typeof item === "string" && item.length > 0) : [];
    if (!feedback || !businessSystemId || artifactRefs.length + materialRefs.length === 0) return undefined;
    return runtimeRevisions.createImprovement({
      businessSystemId,
      projectId: typeof metadata.project_id === "string" ? metadata.project_id : undefined,
      sourceRunId: typeof metadata.run_id === "string" ? metadata.run_id : undefined,
      artifactRefs,
      materialRefs,
      feedback,
      createdBy: "user",
    });
  };
  const recoverStaleForemanClaims = () => {
    const configured = Number(process.env.MAO_FOREMAN_CLAIM_TIMEOUT_S ?? 900);
    const timeoutSeconds = Number.isFinite(configured) && configured >= 30 && configured <= 86_400 ? Math.trunc(configured) : 900;
    const cutoff = new Date(store.clock.now().getTime() - timeoutSeconds * 1_000).toISOString();
    const recovered = store.db.transaction(() => {
      const rows = store.db.query<{ id: string; message_id: string }>(
        "SELECT id, message_id FROM foreman_outbox WHERE status='claimed' AND claimed_at IS NOT NULL AND claimed_at < ?",
      ).all(cutoff);
      if (rows.length) store.db.query("UPDATE foreman_outbox SET status='queued', claimed_at=NULL, claim_token=NULL WHERE status='claimed' AND claimed_at IS NOT NULL AND claimed_at < ?").run(cutoff);
      return rows.map(({ id, message_id: messageId }) => store.appendEvent("foreman.message.requeued", {
        id, messageId, reason: "STALE_CLAIM_RECOVERED", cutoff,
      }));
    }).immediate();
    for (const event of recovered) events.notifyCommitted(event);
    return recovered.length;
  };
  const activeKernelMachines = new Map<string, Promise<void>>();
  const activeKernelCancellations = new Map<string, AbortController>();
  const activeKernelContexts = new Map<string, Context>();
  const legacyResumers = new Map<string, () => void>();
  const legacyResumeKey = (runId: string, unitRunId: string) => `${runId}:${unitRunId}`;
  const ensureMaterialToBeanConversion = (businessSystemId: string, artifact: Artifact, beanId: string, runId: string, upstreamRef?: string): void => {
    const input = upstreamRef ?? `material://${artifact.id}`;
    const output = `legacy://bean/${beanId}`;
    if (store.hasBusinessConversion(businessSystemId, "material-to-legacy-bean", input, output)) return;
    const conversion = store.createBusinessConversion({
      businessSystemId,
      kind: "material-to-legacy-bean",
      summary: `将业务物料 ${artifact.summary ?? artifact.kind} 接入 MAO Bean`,
      status: "completed",
      inputs: [input],
      outputs: [output],
      metadata: { schema: "mao.business-record/1", artifact_id: artifact.id, legacy_bean_id: beanId },
    }, runId);
    events.publish("business-conversion.created", conversion);
  };
  const activeBusinessBeanConversions = new Map<string, Promise<string>>();
  const materializeBusinessArtifactAsBean = async (businessSystemId: string, runId: string, context: Context, artifact: Artifact,
    upstreamRef?: string, upstreamFiles?: readonly { position: number; digest: string }[]): Promise<string> => {
    const legacyBean = artifact.metadata.legacy_bean_id;
    if (!upstreamRef && typeof legacyBean === "string" && legacyBean.length > 0) {
      ensureMaterialToBeanConversion(businessSystemId, artifact, legacyBean, runId);
      return legacyBean;
    }
    const type = typeof artifact.metadata.legacy_type === "string" ? artifact.metadata.legacy_type : artifact.kind;
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*@[0-9]+\.[0-9]+$/.test(type)) {
      throw new Error(`business material ${artifact.ref} has no legacy Bean type`);
    }
    const files = artifact.files ?? [];
    const grants = new Map((upstreamRef ? upstreamFiles ?? [] : store.artifactFileGrants(businessSystemId, [artifact.id]))
      .map((grant) => [grant.position, grant]));
    const stage = join(context.root, "tmp", `business-input-${store.uuid()}`);
    mkdirSync(stage, { recursive: true });
    try {
      const paths: Record<string, string> = {};
      for (const [position, file] of files.entries()) {
        const grant = grants.get(position);
        if (!grant) throw new Error(`business material ${artifact.ref} has no file grant`);
        const source = await uploads().ensureLocal(grant.digest);
        if (!existsSync(source)) throw new Error(`business material ${artifact.ref} file is missing`);
        const relativePath = typeof file.path === "string" && file.path.length > 0 ? file.path : `file-${position}`;
        const destination = join(stage, String(position));
        await Bun.write(destination, Bun.file(source));
        paths[relativePath] = destination;
      }
      const meta = artifact.metadata.legacy_meta && typeof artifact.metadata.legacy_meta === "object" && !Array.isArray(artifact.metadata.legacy_meta)
        ? artifact.metadata.legacy_meta as Record<string, unknown> : {};
      const facts = artifact.metadata.legacy_facts && typeof artifact.metadata.legacy_facts === "object" && !Array.isArray(artifact.metadata.legacy_facts)
        ? artifact.metadata.legacy_facts as Record<string, unknown> : {};
      const bean = await context.warehouse.add({ type, meta, files: paths });
      if (!store.getBusinessRun(runId)) throw new Error("business run is unavailable");
      context.warehouse.sealMany([[bean.id, facts]], null, digestBytes(canonicalBytes({ artifact: artifact.id, type, facts })));
      if (!upstreamRef) store.updateArtifactMetadata(artifact.id, { legacy_bean_id: bean.id, legacy_type: type, legacy_facts: facts });
      ensureMaterialToBeanConversion(businessSystemId, artifact, bean.id, runId, upstreamRef);
      return bean.id;
    } finally {
      rmSync(stage, { recursive: true, force: true });
    }
  };
  const resolveKernelInputs = async (businessSystemId: string, runId: string, context: Context, inputs: Record<string, string | string[]> | undefined) => {
    if (!inputs) return undefined;
    const resolveOne = async (value: string) => {
      if (!/^(?:artifact|material|record):\/\//.test(value)) return value;
      const { record, upstream, upstreamFiles } = store.resolveBusinessRunMaterialRefs(businessSystemId, runId, [value])[0] ?? {};
      if (!record) throw new Error(`business material ${value} was not found`);
      const conversionKey = `${context.root}:${businessSystemId}:${record.id}`;
      const existing = activeBusinessBeanConversions.get(conversionKey);
      if (existing) return existing;
      const pending = materializeBusinessArtifactAsBean(businessSystemId, runId, context, record, upstream ? value : undefined, upstreamFiles)
        .finally(() => activeBusinessBeanConversions.delete(conversionKey));
      activeBusinessBeanConversions.set(conversionKey, pending);
      return pending;
    };
    const resolved: Record<string, string | string[]> = {};
    for (const [port, value] of Object.entries(inputs)) resolved[port] = Array.isArray(value)
      ? await Promise.all(value.map(resolveOne)) : await resolveOne(value);
    return resolved;
  };
  const materializeLegacyOutputs = async (runId: string, unitRunId: string, context: Context, beanIds: readonly string[], signal: AbortSignal): Promise<string[]> => {
    const run = store.getBusinessRun(runId);
    const unitRun = run ? store.getUnitRun(runId, unitRunId) : undefined;
    const unit = unitRun ? store.getBusinessUnit(unitRun.unitId) : undefined;
    if (!run || !unitRun || !unit?.projectId) throw new Error("legacy machine output has no business project");
    const upstreamRefs = store.resolveBusinessRunMaterialRefs(run.businessSystemId, runId, unitRun.inputs)
      .flatMap(({ ref, record, upstream }) => upstream && record ? [ref] : []);
    const outputs: string[] = [];
    const artifactsByLegacy = new Map<string, Artifact>();
    const legacyRefs = new Map<string, string>();
    for (const artifact of store.listArtifacts(unit.projectId)) {
      const legacyId = artifact.metadata.legacy_bean_id;
      if (typeof legacyId === "string") {
        artifactsByLegacy.set(legacyId, artifact);
        legacyRefs.set(legacyId, `${artifact.recordType ?? "material"}://${artifact.id}`);
      }
    }
    for (const beanId of [...new Set(beanIds)]) {
      const bean = context.warehouse.get(beanId);
      const existing = artifactsByLegacy.get(bean.id);
      if (existing) {
        legacyRefs.set(bean.id, `${existing.recordType ?? "material"}://${existing.id}`);
        outputs.push(`${existing.recordType ?? "material"}://${existing.id}`);
        continue;
      }
      const lineage = [...new Set([...upstreamRefs,
        ...context.warehouse.lineage(bean.id, "up").beans.map((id) => legacyRefs.get(id) ?? `legacy://bean/${id}`),
      ])];
      const inputs = [...new Set([...unitRun.inputs, ...lineage])];
      const files = bean.payload.map((file) => ({
        ref: `cas://${file.digest}`,
        path: file.path,
        mediaType: file.mediaType,
        digest: file.digest,
        size: file.size,
      }));
      for (const file of bean.payload) {
        await context.warehouse.ensureLocal(file.digest);
        await uploads().ensureLocal(file.digest);
      }
      signal.throwIfAborted();
      const artifact = store.addWorkerArtifact({
        projectId: unit.projectId,
        recordType: "material",
        kind: bean.type,
        ref: `material://legacy/${bean.id}`,
        title: `MAO Bean ${bean.type}`,
        summary: `Legacy MAO Runner 产出 ${bean.type}`,
        status: bean.sealed ? "sealed" : "produced",
        files,
        inputs: inputs.length ? inputs : undefined,
        lineage: lineage.length ? lineage : undefined,
        metadata: {
          schema: "mao.business-record/1",
          legacy_bean_id: bean.id,
          legacy_type: bean.type,
          legacy_meta: bean.meta,
          legacy_facts: bean.facts,
          ...(typeof (run.metadata.kernel as Record<string, unknown> | undefined)?.epoch === "string"
            ? { validation_epoch: (run.metadata.kernel as Record<string, unknown>).epoch } : {}),
        },
        producer: { machine: unit.id, runId, unitRunId, attempt: unitRun.attempt, callId: `legacy:${runId}:${bean.id}` },
      });
      store.registerArtifactFiles(artifact.id, bean.payload.map((file, position) => ({ position, digest: file.digest, size: file.size })));
      events.publish("artifact.created", artifact);
      const conversion = store.createBusinessConversion({
        businessSystemId: unit.businessSystemId,
        kind: "legacy-run-output",
        summary: `MAO Runner 将 ${bean.type} 产出为业务物料`,
        status: "completed",
        inputs: inputs.length ? inputs : beanIds.map((id) => `legacy://bean/${id}`),
        outputs: [artifact.ref],
        producer: { machine: unit.id, runId, unitRunId, attempt: unitRun.attempt, callId: `legacy:${runId}:${bean.id}` },
        metadata: { schema: "mao.business-record/1", artifact_id: artifact.id, legacy_run_id: run.metadata.legacy_run_id },
      }, runId);
      events.publish("business-conversion.created", conversion);
      artifactsByLegacy.set(bean.id, artifact);
      legacyRefs.set(bean.id, `material://${artifact.id}`);
      outputs.push(`material://${artifact.id}`);
    }
    return outputs;
  };
  const dispatchKernelMachine = (runId: string, unitRunId: string, recovering = false): Promise<void> => {
    const existing = activeKernelMachines.get(unitRunId);
    if (existing) return existing;
    const cancellation = new AbortController();
    activeKernelCancellations.set(unitRunId, cancellation);
    const work = (async () => {
      const unitRun = store.getUnitRun(runId, unitRunId);
      const run = store.getBusinessRun(runId);
      const system = run ? store.getBusinessSystem(run.businessSystemId) : undefined;
      const unit = unitRun ? store.getBusinessUnit(unitRun.unitId) : undefined;
      if (!unitRun || !run || !system || !unit || unitRun.status !== "running") return;
      let context: Context | undefined;
      try {
        const rawKernel = system.metadata.kernel && typeof system.metadata.kernel === "object" && !Array.isArray(system.metadata.kernel)
          ? system.metadata.kernel as Record<string, unknown> : {};
        const root = typeof rawKernel.factory_root === "string" && /^[A-Za-z]:[\\/]|^\//.test(rawKernel.factory_root)
          ? resolve(rawKernel.factory_root) : storageRoot;
        const frozenEpoch = run.metadata.kernel && typeof run.metadata.kernel === "object" && !Array.isArray(run.metadata.kernel)
          && typeof (run.metadata.kernel as Record<string, unknown>).epoch === "string"
          ? (run.metadata.kernel as Record<string, unknown>).epoch as string : undefined;
        const runKernel = run.metadata.kernel && typeof run.metadata.kernel === "object" && !Array.isArray(run.metadata.kernel)
          ? run.metadata.kernel as Record<string, unknown> : {};
        const frozenLine = typeof runKernel.line === "string" ? runKernel.line : undefined;
        const kernel = frozenEpoch
          ? await materializeBusinessKernel(system, root, frozenEpoch, frozenLine)
          : await loadBusinessKernel(system);
        cancellation.signal.throwIfAborted();
        const frozenInputs = runKernel.inputs && typeof runKernel.inputs === "object" && !Array.isArray(runKernel.inputs)
          ? runKernel.inputs as Record<string, string | string[]> : kernel?.inputs;
        if (!kernel || !frozenInputs) throw new Error("business kernel execution requires kernel.inputs grouped by Line port");
        const provider = runtime as unknown as ContainerProvider;
        if (typeof provider.open !== "function") throw new Error(`${runtimeProvider(runtime)} does not expose a ContainerProvider for MAO Runner`);
        const legacyRunId = typeof run.metadata.legacy_run_id === "string" ? run.metadata.legacy_run_id : undefined;
        if (recovering && !legacyRunId) throw new Error("CONTROL_PLANE_RESTART: legacy Run ID was not persisted");
        context = Context.open(root, { clock: store.clock, database: store.db, blob: storage.blob });
        activeKernelContexts.set(unitRunId, context);
        const executableKernel = { ...kernel, inputs: await resolveKernelInputs(system.id, runId, context, frozenInputs) };
        cancellation.signal.throwIfAborted();
        const execution = createBusinessKernelExecution(context, provider, (signal, resume) => {
          if (cancellation.signal.aborted) { resume(); return; }
          const summary = typeof signal.summary === "string" ? signal.summary.trim() : "";
          if (!summary) return;
          const kinds = new Set(["permission_request", "secret_request", "resource_request", "blocked", "failed", "artifact_produced", "completed", "question"]);
          const severities = new Set(["info", "warning", "blocking", "error"]);
          const kind = typeof signal.kind === "string" && kinds.has(signal.kind) ? signal.kind as OperatorSignalKind : "question";
          const severity = typeof signal.severity === "string" && severities.has(signal.severity) ? signal.severity as OperatorSignalSeverity : "blocking";
          const queued = store.enqueueOperatorSignal({
            runId, unitRunId, unitId: unitRun.unitId, businessSystemId: run.businessSystemId, projectId: unit.projectId,
            kind, severity, summary, detail: typeof signal.detail === "string" ? signal.detail : undefined,
            requiredResource: typeof signal.required_resource === "string" ? signal.required_resource : undefined,
            requestedAction: typeof signal.requested_action === "string" ? signal.requested_action : undefined,
            refs: Array.isArray(signal.refs) ? signal.refs.filter((item): item is string => typeof item === "string") : [],
            source: "script", requiresAction: signal.requires_action !== false,
            dedupeKey: `${unitRun.id}:${kind}:${typeof signal.required_resource === "string" ? signal.required_resource : summary}`,
          });
          for (const event of queued.events) events.notifyCommitted(event);
          if (signal.requires_action !== false) {
            const waiting = store.completeUnitRun(unitRun.id, "waiting_resources", [], "waiting-foreman-action");
            if (waiting) {
              events.publish("operator.run.waiting_foreman", waiting);
              legacyResumers.set(legacyResumeKey(runId, unitRunId), resume);
              if (!queued.duplicate) dispatchForemanIfConfigured(queued.envelope.id);
            } else {
              resume();
            }
          }
        }, cancellation.signal);
        const result = legacyRunId
          ? await execution.resume(executableKernel, legacyRunId)
          : await execution.start(executableKernel, (started) => {
            const updated = store.updateBusinessRunMetadata(run.id, { legacy_run_id: started.id, legacy_state: started.state });
            if (updated) events.publish("business-run.legacy.bound", { runId, unitRunId, legacyRunId: started.id, state: started.state });
          });
        if (cancellation.signal.aborted) return;
        const beanIds = Object.values(result.outputs).flatMap((value) => Array.isArray(value) ? value : [value]).filter((value): value is string => typeof value === "string");
        const outputs = await materializeLegacyOutputs(runId, unitRunId, context, beanIds, cancellation.signal);
        cancellation.signal.throwIfAborted();
        store.updateBusinessRunMetadata(run.id, { legacy_run_id: result.id, legacy_state: result.state });
        const failure = result.state === "SUCCEEDED" ? undefined : (typeof result.error?.message === "string" ? result.error.message : `legacy-run-${result.state.toLowerCase()}`);
        const completed = store.completeUnitRun(unitRun.id, result.state === "SUCCEEDED" ? "completed" : "failed", outputs, failure);
        if (completed) {
          events.publish(result.state === "SUCCEEDED" ? "machine.run.completed" : "machine.run.failed", { runId, unitRunId, legacyRunId: result.id, state: result.state, outputs, error: result.error });
          dispatchOperatorRun(runId, completed.id);
        }
      } catch (error) {
        if (cancellation.signal.aborted) return;
        const failed = store.completeUnitRun(unitRun.id, "failed", [], error instanceof Error ? error.message : String(error));
        if (failed) {
          events.publish("machine.run.failed", { runId, unitRunId, error: failed.error });
          dispatchOperatorRun(runId, failed.id);
        }
      } finally {
        legacyResumers.delete(legacyResumeKey(runId, unitRunId));
        activeKernelContexts.delete(unitRunId);
        context?.close();
      }
    })().finally(() => {
      activeKernelMachines.delete(unitRunId);
      activeKernelCancellations.delete(unitRunId);
    });
    activeKernelMachines.set(unitRunId, work);
    return work;
  };
  const machineExecutor = new MachineExecutor({
    store,
    events,
    prepareSources: prepareMachineSources,
    runtimeRevision: (businessSystemId, machineId) => runtimeRevisions.getActive(businessSystemId, "machine", machineId),
    onSourceUnavailable: ({ runId, unitRunId, unitId, businessSystemId, projectId, reason, attempt }) => {
      const foremanProfile = store.listHarnessProfiles().find((profile) => profile.role === "foreman");
      if (!foremanProfile || (foremanProfile.executionMode !== "native_host" && !foremanProfile.image)) return false;
      const queued = store.waitForMachineSource({
        runId, unitRunId, unitId, businessSystemId, projectId,
        kind: "resource_request", severity: "blocking", summary: "Machine 等待 Foreman 准备项目来源",
        detail: reason, requiredResource: "project-source", requestedAction: "在可信 Foreman 工作区准备并激活项目来源",
        refs: [`project://${projectId}`], source: "platform", requiresAction: true,
        dedupeKey: `${unitRunId}:project-source:${attempt.attempt}`,
      }, attempt);
      if (!queued) return false;
      for (const event of queued.events) events.notifyCommitted(event);
      events.publish("machine.run.waiting_foreman", { runId, unitRunId, machineId: unitId, reason, foremanInboxId: queued.envelope.id, signalId: queued.signal.id });
      if (!queued.duplicate) foreman.dispatch(queued.envelope.id).catch((error) => {
        if (!stopped) console.error("Background source Foreman dispatch failed", redactText(error instanceof Error ? error.message : String(error)));
      });
      return true;
    },
    onActivated: (project, facts, machineId, context) => {
      const ref = `material://project-source/${project.id}`;
      const existing = store.listArtifacts(project.id).find((artifact) => artifact.ref === ref);
      if (existing) return [existing.ref];
      const artifact = store.addWorkerArtifact({
        projectId: project.id,
        recordType: "material",
        kind: "project.source",
        ref,
        title: `${project.name} 项目来源`,
        summary: "Machine 已验证并激活项目来源",
        purpose: "交给 Operator 继续构建业务系统",
        status: "sealed",
        producer: { machine: machineId, runId: context.runId, unitRunId: context.unitRunId, attempt: context.attempt, callId: `activation:${context.unitRunId}:${context.attempt}` },
        metadata: { schema: "mao.business-record/1", source_facts: portableValue(facts), activation: "machine" },
      });
      events.publish("artifact.created", artifact);
      return [artifact.ref];
    },
    onProgress: (runId, unitRunId) => {
      const unit = store.getUnitRun(runId, unitRunId);
      const inboxId = unit && store.pendingUnitFaultInbox(unitRunId, unit.attempt);
      if (inboxId && hasForeman()) runInBackground(foreman.dispatch(inboxId));
      dispatchOperatorRun(runId);
    },
  });
  const dispatchSourceMachine = (runId: string, unitRunId: string, recovering = false): Promise<void> => machineExecutor.dispatch(runId, unitRunId, recovering);
  const stopKernelRun = async (runId: string): Promise<void> => {
    const units = store.listUnitRuns(runId);
    for (const { id } of units) {
      activeKernelCancellations.get(id)?.abort();
      legacyResumers.get(legacyResumeKey(runId, id))?.();
    }
    await Promise.all(units.map(({ id }) => activeKernelMachines.get(id)));
  };
  const activeFactoryContinuations = new Map<string, Promise<void>>();
  const captureRunKernel = async (system: BusinessSystem) => {
    const kernel = await loadBusinessKernel(system);
    return kernel ? captureBusinessKernel(kernel, kernel.factoryRoot ?? storageRoot, store.clock) : undefined;
  };
  const startFactoryContinuation = async ({ sourceRunId, targetSystemId }: FactoryRunContinuation) => {
    const system = store.getBusinessSystem(targetSystemId);
    const unavailable = factoryTargetUnavailable(system) ?? (system && store.businessRunAcceptanceFailure(system)?.code);
    let result: { metadata: Record<string, unknown> } | { reason: string } = { metadata: {} };
    if (unavailable) result = { reason: unavailable };
    else if (system) {
      try {
        const kernel = await captureRunKernel(system);
        result = { metadata: kernel ? kernelRunMetadata(kernel) : {} };
      } catch {
        result = { reason: "BUSINESS_KERNEL_INVALID" };
      }
    }
    if (stopped) return;
    let resolved;
    try {
      resolved = store.resolveFactoryRunContinuation(sourceRunId, targetSystemId, result);
    } catch (error) {
      resolved = store.resolveFactoryRunContinuation(sourceRunId, targetSystemId, factoryAdmissionFailure(error));
    }
    if (!resolved) return;
    for (const event of resolved.events) events.notifyCommitted(event);
    if (resolved.run?.status === "queued") dispatchOperatorRun(resolved.run.id);
  };
  const dispatchFactoryContinuations = (sourceRunId?: string) => {
    for (const continuation of store.listPendingFactoryRunContinuations(sourceRunId)) {
      const key = JSON.stringify([continuation.sourceRunId, continuation.targetSystemId]);
      if (activeFactoryContinuations.has(key)) continue;
      const start = startFactoryContinuation(continuation).finally(() => { activeFactoryContinuations.delete(key); });
      activeFactoryContinuations.set(key, start);
      runInBackground(start);
    }
  };
  function dispatchOperatorRun(runId: string, completedUnitRunId?: string) {
    if (stopped || options.dispatchWork === false) return;
    for (const unitRun of store.listReadyUnitRuns(runId, completedUnitRunId)) runInBackground(operator.dispatch(runId, unitRun.id));
    for (const unitRun of store.listReadySourceMachineRuns(runId)) runInBackground(dispatchSourceMachine(runId, unitRun.id));
    for (const unitRun of store.listReadyKernelMachineRuns(runId)) runInBackground(dispatchKernelMachine(runId, unitRun.id));
    dispatchFactoryContinuations(runId);
  }
  const ingress = new IngressService({
    store,
    events,
    secret: storage.secret,
    blob: storage.blob,
    clock: store.clock,
    dispatchRun: dispatchOperatorRun,
    stopRun: async id => { await Promise.all([operator.cancelRun(id), machineExecutor.cancelRun(id), stopKernelRun(id)]); },
  });
  const recoverQueuedWork = () => {
    if (stopped || options.dispatchWork === false || !writable()) return;
    if (archiveRoutesAvailable && store.db.query("SELECT 1 FROM archive_bundle_stops LIMIT 1").get()) {
      runInBackground(archiveService().then(app => app.recoverArchiveStops()));
    }
    if (archiveRoutesAvailable && store.db.query(`SELECT 1 FROM business_runs r JOIN unit_runs u ON u.run_id=r.id
      WHERE r.trigger='package-acceptance' AND r.status IN ('queued','running','failed')
        AND u.status IN ('queued','running','waiting_resources') LIMIT 1`).get()) {
      runInBackground(archiveService().then(app => app.recoverPackageAcceptances()));
    }
    recoverStaleForemanClaims();
    store.settleInformationalForemanTurns();
    store.recoverForemanPlanApprovals((event) => events.notifyCommitted(event));
    store.expireHumanActionCards(store.timestamp());
    store.recoverAppliedForemanActions();
    store.recoverOperatorNetworkWaits();
    recoverLocalRepairs(store.db, store.timestamp(), message => store.enqueueForemanTalk(message).envelope.id);
    for (const event of store.recoverScheduledTasks()) events.notifyCommitted(event);
    store.reconcileCapabilityResolutionCards();
    if (hasForeman()) {
      for (const id of store.listQueuedForemanMessageIds()) runInBackground(foreman.dispatch(id));
    } else {
      const grace = foremanUnavailableGraceSeconds();
      for (const id of store.listQueuedForemanMessageIds()) store.ensureForemanUnavailableCard(id, grace);
    }
    store.resumeResourceRuns();
    runInBackground(recoverBusinessResourceWaits(store).then((runIds) => { for (const runId of runIds) dispatchOperatorRun(runId); }));
    dispatchFactoryContinuations();
    for (const id of store.listRecoverableBusinessRunIds()) dispatchOperatorRun(id);
    for (const { runId, unitRunId } of store.listRunningSourceMachineRuns()) runInBackground(dispatchSourceMachine(runId, unitRunId, true));
    for (const { runId, unitRunId } of store.listRunningKernelMachineRuns()) runInBackground(dispatchKernelMachine(runId, unitRunId, true));
  };
  const handleRequest = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    if (url.pathname.startsWith(nodePath)) return management.node(request);
    if (url.pathname.startsWith("/git/")) return management.smartGit(request);
    if (a2aPublicRoute(url.pathname)) return a2aPublic(request, a2a);
    if (url.pathname === browserCallbackPath) return browserWorkbench.callback(request);
    if (archiveRoutesAvailable && isArchiveRoute(url.pathname)) return archiveRequest(request);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: { ...defaultHeaders(), "access-control-allow-methods": "GET,POST,PUT,DELETE,OPTIONS", "access-control-allow-headers": "authorization,content-type,last-event-id,x-mao-csrf" } });
    const factoryLinksPath = url.pathname === "/api/v1/factory/links" || url.pathname === "/api/v1/factory/links/disconnect";
    const authoredMachinePath = url.pathname.match(/^\/api\/v1\/business-systems\/([^/]+)\/machines\/authored$/);
    const browserMachinePath = url.pathname.match(/^\/api\/v1\/business-systems\/([^/]+)\/machines\/browser(?:\/([^/]+)\/rollback)?$/);
    const developerOperatorPath = url.pathname.match(/^\/api\/v1\/business-systems\/([^/]+)\/operators\/developer$/);
    const runDiagnosis = /^\/api\/v1\/business-systems\/([^/]+)\/runs\/([^/]+)\/(diagnosis|work-log)$/.exec(url.pathname);
    const cancelFaultWaitPath = /^\/api\/v1\/business-systems\/([^/]+)\/runs\/([^/]+)\/fault-wait\/cancel$/.exec(url.pathname);
    const trustedMailbox = foremanMailboxRequests.has(request)
      && (foremanMailboxOperation(request) || browserMailboxInbox(request) || factoryLinksPath || authoredMachinePath || browserMachinePath || developerOperatorPath || foremanMailboxRunSystems(request) !== undefined || foremanMailboxPermissionGrantScope(request) !== undefined
        || foremanMailboxPermissionResponseInbox(request) !== undefined || foremanMailboxResourceScope(request) !== undefined
        || foremanMailboxConstitutionInbox(request) !== undefined);
    const principal: AuthPrincipal | undefined = trustedMailbox ? { role: "admin", scoped: false } : authenticateRequest(request);
    const publicIngress = request.method === "POST" && (url.pathname.startsWith("/api/v1/in/") || url.pathname.startsWith("/api/async/in/"));
    // Device bootstrap and authenticated self-projection calls intentionally
    // bypass the normal MAO Bearer guard. The handler authenticates these
    // requests with the one-time registration token or the device auth token.
    const crossdeskRegistration = request.method === "POST" && /\/crossdesk\/devices\/(?:register|heartbeat|projection\/self(?:\/revoke)?|lease\/(?:acquire|renew|release))$/.test(url.pathname);
    if (url.pathname.startsWith("/api/") && !publicIngress && !crossdeskRegistration && !trustedMailbox && (!principal || !authorizedRequest(request))) return response({ code: "AUTH_REQUIRED", message: "需要本地身份或 Bearer token" }, 401);
    if (a2aAdminRoute(url.pathname)) return a2aAdmin(request, a2a, !foremanMailboxRequests.has(request) && principal?.role === "admin");
    if (managementPath.test(new URL(request.url).pathname)) return management.admin(request, !foremanMailboxRequests.has(request) && principal?.role === "admin");
    if (principal && !foremanMailboxRequests.has(request) && machineWebApiPath.test(url.pathname)) {
      return handleMachineWebApi(request,machineWeb,{role:principal.role,subject:managementActor(request,principal.role),
        system:id => canAccessSystem(principal,id)});
    }
    if (crossDeskDeviceApiPath.test(url.pathname)) {
      return handleCrossDeskDeviceApi(request,crossdeskDevices,principal?.role === "admin");
    }
    if (/^\/api\/v1\/factory\/resources(?:\/(?:resolve|bind|revoke))?$/.test(url.pathname)) {
      if (!trustedMailbox && principal?.role !== "admin") return response({ code: "FORBIDDEN_ROLE" }, 403);
      return businessResourceRoutes(request, { store, grantsChanged:()=>managedBrowser.grantsChanged(), browserAccounts: () => signedInBrowserAccounts(store,managedBrowser), secretProvider: storage.secret.kind, readSecret: (ref) => storage.secret.get(ref), dispatch: dispatchOperatorRun, ...foremanMailboxResourceScope(request) });
    }
    const deploymentSecretDenied = (ref: string) => (foremanMailboxRequests.has(request) || (principal?.scoped && principal.role !== "admin"))
      && isDeploymentVaultReference(ref, storage.secret.kind)
      ? response({ code: "FORBIDDEN_SECRET_NAMESPACE", message: "只有管理员可以管理部署保留的密钥引用" }, 403)
      : undefined;
    const finishSecret=(result:Awaited<ReturnType<typeof submitProjectSecret>>)=>secretSubmissionResponse(result,response,async ids=>{
      for(const id of new Set([...ids,...await recoverBusinessResourceWaits(store)]))dispatchOperatorRun(id);
    },event=>events.notifyCommitted(event));
    if (url.pathname.startsWith("/api/v1/browser/")) {
      const inboxId = browserMailboxInbox(request);
      return browserWorkbench.handle(request, { admin: principal?.role === "admin", mailbox: Boolean(inboxId), inboxId,
        canProject: id => Boolean(principal && canAccessProject(principal, store, id)) });
    }
    if (publicIngress) {
      const prefix = url.pathname.startsWith("/api/async/in/") ? "/api/async/in/" : "/api/v1/in/";
      const routeName = decodeURIComponent(url.pathname.slice(prefix.length));
      if (!routeName || routeName.includes("/")) return response({ code: "INGRESS_ROUTE_NOT_FOUND" }, 404);
      return (await ingress.handle(request, routeName)).response;
    }
    if (principal?.scoped) {
      const decodeSegment = (value: string): string | undefined => {
        try { return decodeURIComponent(value); } catch { return undefined; }
      };
      const systemPath = url.pathname.match(/^\/api\/v1\/business-systems\/([^/]+)/);
      const projectPath = url.pathname.match(/^\/api\/v1\/projects\/([^/]+)/);
      const runPath = url.pathname.match(/^\/api\/v1\/runs\/([^/]+)/);
      const systemId = systemPath && systemPath[1] !== "import" ? decodeSegment(systemPath[1]) : undefined;
      const projectId = projectPath && projectPath[1] !== "intake" ? decodeSegment(projectPath[1]) : undefined;
      const scopedRunPath = /^\/api\/v1\/business-systems\/[^/]+\/runs(?:\/[^/]+\/(?:diagnosis|work-log|unit-runs\/[^/]+\/actions\/[^/]+\/retry))?$/.test(url.pathname)
        && (!url.pathname.endsWith("/runs") || request.method === "GET");
      const scopedProjectId = scopedRunPath ? url.searchParams.get("project_id") : null;
      if (systemId && !cancelFaultWaitPath && !canAccessSystem(principal, systemId)) {
        const scopedProject = scopedProjectId && store.getProject(scopedProjectId)?.businessSystemId === systemId && canAccessProject(principal, store, scopedProjectId);
        const scopedDiagnosis = runDiagnosis?.[3] === "diagnosis" && request.method === "GET" && canViewBusinessSystemProjection(principal, store, systemId);
        if (!scopedProject && !scopedDiagnosis) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该业务系统权限" }, 403);
      }
      if (projectId && !canAccessProject(principal, store, projectId)) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该项目权限" }, 403);
      if (runPath) {
        const run = decodeSegment(runPath[1]) ? store.getBusinessRun(decodeSegment(runPath[1])!) : undefined;
        if (run && !canAccessSystem(principal, run.businessSystemId)) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该运行权限" }, 403);
      }
      if ((url.pathname === "/api/v1/business-systems" || url.pathname === "/api/v1/projects" || url.pathname === "/api/web/constitution") && principal.role !== "admin") {
        return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据需要明确的业务系统范围" }, 403);
      }
      if (url.pathname === "/api/web/graph" && principal.role !== "admin") {
        const requestedScope = url.searchParams.get("scope");
        const requestedWorkarea = url.searchParams.get("workarea");
        if (requestedScope === "workarea" && (!requestedWorkarea || !canAccessBusinessSystem(principal, store, requestedWorkarea))) {
          return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据只能读取已授权生产单元图" }, 403);
        }
      }
      if ((url.pathname.startsWith("/api/v1/foreman/") || url.pathname.startsWith("/api/v1/talk") || url.pathname === "/api/web/talk") && !canMutate(principal, "foreman")) {
        return response({ code: "FORBIDDEN_ROLE", message: "当前凭据没有厂长控制权限" }, 403);
      }
      if (principal.role === "foreman" && (url.pathname === "/api/v1/talk" || url.pathname === "/api/v1/foreman/inbox") && request.method === "GET") {
        return response({ code: "FORBIDDEN_SCOPE", message: "范围厂长需要通过具体业务系统上下文读取对话" }, 403);
      }
    }
    if (principal && (url.pathname === "/api/v1/recycle-bin" || url.pathname.startsWith("/api/v1/business-systems/"))) {
      const result = await handleRecycleRequest(request, url.pathname, {
        store, response, canManage: !trustedMailbox && canMutate(principal, "foreman"),
        allowed: id => canAccessSystem(principal, id),
        resumeSource: options.dispatchWork === false ? undefined : dispatchFactoryContinuations,
        notify: event => events.notifyCommitted(event),
        stopTurn: id => foreman.stopCancelledTurn(id),
        stopRun: async id => { await Promise.all([operator.cancelRun(id), machineExecutor.cancelRun(id), stopKernelRun(id)]); },
        reconcile: () => machineWeb.reconcile(),
      });
      if (result) return result;
    }
    if (factoryLinksPath && principal) {
      if (request.method === "GET" && url.pathname === "/api/v1/factory/links") {
        const systems = store.listBusinessSystemSummaries(true)
          .filter((system) => !system.hidden && canViewBusinessSystemProjection(principal, store, system.id));
        return response(factoryLinkListing(systems, store.listFactoryLinks()));
      }
      if (request.method === "POST") {
        if (!canMutate(principal, "foreman")) return response({ code: "FORBIDDEN_ROLE", message: "只有厂长可以管理工厂连线" }, 403);
        const link = parseFactoryLink(await readJson(request));
        if (!link) return response({ code: "FACTORY_LINK_INVALID", message: "连线需要两个有效的生产单元标识" }, 400);
        if (!canAccessSystem(principal, link.sourceSystemId) || !canAccessSystem(principal, link.targetSystemId)) {
          return response({ code: "FORBIDDEN_SCOPE", message: "需要连线两端的完整生产单元权限" }, 403);
        }
        const result = store.mutateFactoryLink(link, url.pathname === "/api/v1/factory/links");
        if ("event" in result && result.event) events.notifyCommitted(result.event);
        const { body, status } = factoryLinkResponse(link, result);
        return response(body, status);
      }
    }
    if (url.pathname === "/healthz" && request.method === "GET") {
      const health = releaseHealth();
      return response(health, health.ok ? 200 : 503);
    }
    if (url.pathname === "/readyz" && request.method === "GET") {
      try {
        store.db.query("SELECT 1").get();
        const health = await runtimeHealth();
        const ready = health.available;
        return response({ ok: ready, service: "mao-control-plane", runtime: health, foreman_configured: hasForeman() }, ready ? 200 : 503);
      } catch (error) {
        return response({ ok: false, service: "mao-control-plane", error: redactText(error instanceof Error ? error.message : "readiness-check-failed") }, 503);
      }
    }
    if (url.pathname === "/api/v1/runtime" && request.method === "GET") {
      if (principal?.scoped && principal.role !== "admin") return response({ code: "FORBIDDEN_SCOPE", message: "只有管理员凭据可以读取平台运行时信息" }, 403);
      const health = await runtimeHealth();
      return response({ provider, health, dependency: runtimeDependency(health, provider) });
    }
    if (url.pathname === "/api/v1/storage" && request.method === "GET") {
      if (principal?.scoped && principal.role !== "admin") return response({ code: "FORBIDDEN_ROLE", message: "只有管理员凭据可以读取存储 provider 状态" }, 403);
      return response(await probeStorageStatus(storage));
    }
    if (url.pathname === "/api/v1/runtime/ensure-ready" && request.method === "POST") {
      if (principal?.scoped && principal.role !== "admin") return response({ code: "FORBIDDEN_ROLE", message: "只有管理员凭据可以启动平台运行时" }, 403);
      if (!runtime.ensureReady) return response({ error: "runtime readiness is unavailable" }, 501);
      let health: RuntimeHealth;
      try {
        health = await ensureRuntimeHealth();
      } catch (error) {
        if (stopped) return response({ error: "server stopping" }, 503);
        health = runtimeCache?.health ?? await runtime.health();
        if (stopped) return response({ error: "server stopping" }, 503);
        runtimeCache = { at: store.clock.monotonic(), health };
        const dependency = runtimeDependency(health, provider);
        events.publish(`runtime.${provider}.checked`, dependency);
        return response({ provider, health, dependency, message: dependency.message, error: error instanceof Error ? error.message : "runtime unavailable" }, 503);
      }
      if (stopped) return response({ error: "server stopping" }, 503);
      events.publish(`runtime.${provider}.checked`, runtimeDependency(health, provider));
      recoverQueuedWork();
      runInBackground(operator.takeRuntimeDeferredRuns().then((runIds) => {
        for (const id of runIds) dispatchOperatorRun(id);
      }));
      return response({ provider, health, dependency: runtimeDependency(health, provider) }, 200);
    }
    if (url.pathname === "/api/v1/business-systems/import" && request.method === "POST") {
      if (principal?.scoped && principal.role !== "admin") return response({ code: "FORBIDDEN_ROLE", message: "只有管理员凭据可以导入业务系统" }, 403);
      const document = await readJson(request);
      try {
        const imported = importBusinessSystem(store, document, validateDag);
        events.publish("business-system.imported", { id: imported.id, schema: document.schema });
        return response(exportBusinessSystem(store, imported.id, () => graphProjection(store, "workarea", imported.id)), 201);
      } catch (error) {
        return response({ error: error instanceof Error ? error.message : "business system document is invalid" }, 400);
      }
    }
    if (url.pathname === "/api/v1/business-systems" && request.method === "GET") return response(store.listBusinessSystems().map(publicBusinessSystem));
    if (url.pathname === "/api/v1/business-systems" && request.method === "POST") {
      if (principal?.scoped && !canMutate(principal, "foreman")) return response({ code: "FORBIDDEN_ROLE", message: "当前凭据没有创建业务系统权限" }, 403);
      const body = await readJson(request);
      if (!body.name || typeof body.name !== "string") return response({ error: "name is required" }, 400);
      const problem = initialArchitectureProblem(body.metadata);
      if (problem) return response(problem, 400);
      try {
        const candidate = { id: "kernel-check", name: body.name, status: "active", metadata: body.metadata ?? {}, createdAt: "", updatedAt: "" } as BusinessSystem;
        await loadBusinessKernel(candidate);
      } catch (error) {
        return response({ code: "BUSINESS_KERNEL_INVALID", message: error instanceof Error ? error.message : "business kernel is invalid" }, 400);
      }
      const system = store.createBusinessSystem(body as Partial<BusinessSystem> & { name: string });
      events.publish("business-system.created", system);
      return response(publicBusinessSystem(system), 201);
    }
    const businessSystemMatch = url.pathname.match(/^\/api\/v1\/business-systems\/([^/]+)$/);
    const archiveReviewSettings = url.pathname.match(/^\/api\/v1\/business-systems\/([^/]+)\/archive-review$/);
    if (archiveReviewSettings && (request.method === "GET" || request.method === "PATCH")) {
      const systemId = decodeURIComponent(archiveReviewSettings[1]);
      if (principal?.scoped && (!canMutate(principal, "foreman") || !canAccessSystem(principal, systemId))) {
        return response({ code: "FORBIDDEN_SCOPE", message: "需要完整业务系统权限" }, 403);
      }
      const system = store.getBusinessSystem(systemId);
      if (!system) return response({ error: "business system was not found" }, 404);
      if (request.method === "GET") return response({ operatorUnitId: archiveReviewOperatorId(system.metadata.archiveReview) ?? null });
      const input = await readJson(request);
      const operatorUnitId = archiveReviewOperatorId(input);
      const unit = operatorUnitId ? store.getBusinessUnit(operatorUnitId) : undefined;
      if (input.operatorUnitId !== null && (!unit || unit.businessSystemId !== systemId || unit.kind !== "operator" || unit.status === "archived")) {
        return response({ code: "ARCHIVE_REVIEW_OPERATOR_INVALID", message: "请选择该业务中可用的 Operator" }, 400);
      }
      const changed = store.updateBusinessSystemMetadata(systemId, { archiveReview: unit ? { operatorUnitId: unit.id } : null });
      if (!changed) return response({ error: "business system was not found" }, 404);
      return response({ operatorUnitId: unit?.id ?? null });
    }
    if (businessSystemMatch && request.method === "PATCH") {
      if (principal?.scoped && !canMutate(principal, "foreman")) return response({ code: "FORBIDDEN_ROLE", message: "只有厂长或管理员可以管理生产单元状态" }, 403);
      const body = await readJson(request);
      const status = body.status === "active" || body.status === "disabled" || body.status === "archived" ? body.status : undefined;
      const hidden = typeof body.hidden === "boolean" ? body.hidden : undefined;
      const join = body.factory_join;
      if (join !== undefined && !isFactoryJoin(join)) return response(invalidFactoryJoin, 400);
      if (body.status !== undefined && status === undefined || body.hidden !== undefined && hidden === undefined || status === undefined && hidden === undefined && join === undefined) {
        return response({ code: "BUSINESS_SYSTEM_CONTROL_INVALID", message: "生产单元状态或隐藏设置无效" }, 400);
      }
      const updated = store.updateBusinessSystemControl(businessSystemMatch[1], { status, hidden, factoryJoin: join });
      if (!updated) return response({ error: "business system was not found" }, 404);
      events.publish("business-system.updated", { id: updated.id, status: updated.status, hidden: businessSystemHidden(updated) });
      return response(publicBusinessSystem(updated));
    }
    if (businessSystemMatch && request.method === "GET") {
      if (principal?.scoped && !canAccessBusinessSystem(principal, store, businessSystemMatch[1])) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该业务系统权限" }, 403);
      const system = store.getBusinessSystem(businessSystemMatch[1]);
      if (!system) return response({ error: "business system was not found" }, 404);
      const projects = store.listProjects(system.id);
      const artifacts = store.listBusinessSystemArtifacts(system.id);
      return response({ ...publicBusinessSystem(system), projects: projects.map(publicProject), artifacts: artifacts.map(publicArtifact), materials: artifacts.filter((item) => item.recordType === "material").map(publicArtifact) });
    }
    const integrationWriteDenied = (systemId: string, role: "foreman" | "operator", message: string) => {
      if (!principal?.scoped) return;
      if (!canAccessBusinessSystem(principal, store, systemId)) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该业务系统权限" }, 403);
      if (!canMutate(principal, role)) return response({ code: "FORBIDDEN_ROLE", message }, 403);
    };
    const ingressSystemMatch = url.pathname.match(/^\/api\/v1\/business-systems\/([^/]+)\/ingress$/);
    if (ingressSystemMatch && request.method === "GET") {
      if (principal?.scoped && !canAccessBusinessSystem(principal, store, ingressSystemMatch[1])) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该业务系统权限" }, 403);
      if (!store.getBusinessSystem(ingressSystemMatch[1])) return response({ error: "business system was not found" }, 404);
      return response(ingress.listRoutes(ingressSystemMatch[1]));
    }
    if (ingressSystemMatch && request.method === "POST") {
      const denied = integrationWriteDenied(ingressSystemMatch[1], "foreman", "只有厂长或管理员可以配置入站路由");
      if (denied) return denied;
      const body = await readJson(request);
      const project = typeof body.project_id === "string" ? store.getProject(body.project_id) : undefined;
      if (!project || project.businessSystemId !== ingressSystemMatch[1]) return response({ error: "project_id must belong to the business system" }, 400);
      if (typeof body.route !== "string" || typeof body.secret_ref !== "string") return response({ error: "route and secret_ref are required" }, 400);
      try {
        const route = ingress.createRoute({ businessSystemId: ingressSystemMatch[1], projectId: project.id, route: body.route, sourceKind: typeof body.source_kind === "string" ? body.source_kind : "external.material", targetLine: typeof body.target_line === "string" ? body.target_line : undefined, authKind: body.auth_kind === "hmac-sha256" ? "hmac-sha256" : "bearer", secretRef: body.secret_ref, authHeader: typeof body.auth_header === "string" ? body.auth_header.toLowerCase() : undefined, bodyLimit: Number.isSafeInteger(body.body_limit) ? body.body_limit : 5 * 1024 * 1024, rateLimit: Number.isSafeInteger(body.rate_limit) ? body.rate_limit : 60, replayWindowSeconds: Number.isSafeInteger(body.replay_window_seconds) ? body.replay_window_seconds : 300, enabled: body.enabled !== false });
        events.publish("ingress.route.created", route);
        return response(route, 201);
      } catch (error) { return response({ error: error instanceof Error ? error.message : "ingress route is invalid" }, 400); }
    }
    const ingressRequestsForSystem = url.pathname.match(/^\/api\/v1\/business-systems\/([^/]+)\/ingress\/requests$/);
    if (ingressRequestsForSystem && request.method === "GET") {
      if (principal?.scoped && !canAccessBusinessSystem(principal, store, ingressRequestsForSystem[1])) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该业务系统权限" }, 403);
      return response(ingress.list(ingressRequestsForSystem[1], Number(url.searchParams.get("limit") ?? 100)));
    }
    const ingressRouteAction = url.pathname.match(/^\/api\/v1\/ingress\/routes\/([^/]+)$/);
    if (ingressRouteAction && request.method === "PATCH") {
      const route = ingress.getRoute(decodeURIComponent(ingressRouteAction[1]));
      if (!route) return response({ error: "ingress route was not found" }, 404);
      const denied = integrationWriteDenied(route.businessSystemId, "foreman", "只有厂长或管理员可以修改入站路由");
      if (denied) return denied;
      const body = await readJson(request);
      const updated = ingress.updateRoute(route.id, {
        ...(typeof body.enabled === "boolean" ? { enabled: body.enabled } : {}),
        ...(typeof body.secret_ref === "string" ? { secretRef: body.secret_ref } : {}),
        ...(typeof body.auth_header === "string" ? { authHeader: body.auth_header.toLowerCase() } : {}),
        ...(Number.isSafeInteger(body.body_limit) ? { bodyLimit: body.body_limit } : {}),
        ...(Number.isSafeInteger(body.rate_limit) ? { rateLimit: body.rate_limit } : {}),
        ...(Number.isSafeInteger(body.replay_window_seconds) ? { replayWindowSeconds: body.replay_window_seconds } : {}),
      });
      events.publish("ingress.route.updated", updated);
      return response(updated);
    }
    const ingressRequestMatch = url.pathname.match(/^\/api\/v1\/ingress\/([^/]+)$/);
    if (ingressRequestMatch && request.method === "GET") {
      const item = ingress.get(decodeURIComponent(ingressRequestMatch[1]));
      if (!item) return response({ error: "ingress request was not found" }, 404);
      if (principal?.scoped && !canAccessBusinessSystem(principal, store, item.businessSystemId)) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该业务系统权限" }, 403);
      return response(item);
    }
    const ingressRequestAction = url.pathname.match(/^\/api\/v1\/ingress\/([^/]+)\/(retry|cancel)$/);
    if (ingressRequestAction && request.method === "POST") {
      const item = ingress.get(decodeURIComponent(ingressRequestAction[1]));
      if (!item) return response({ error: "ingress request was not found" }, 404);
      const denied = integrationWriteDenied(item.businessSystemId, "foreman", "只有厂长或管理员可以控制入站请求");
      if (denied) return denied;
      const updated = ingressRequestAction[2] === "retry" ? ingress.retry(item.id) : await ingress.cancel(item.id);
      if (!updated) return response({ code: "INGRESS_REQUEST_NOT_RETRYABLE", request_id: item.id }, 409);
      events.publish(`ingress.${ingressRequestAction[2]}`, { request_id: item.id, status: updated?.status });
      return response(updated);
    }
    const graphReleaseMatch = url.pathname.match(/^\/api\/v1\/business-systems\/([^/]+)\/graph\/releases(?:\/([^/]+)\/(publish|rollback|shadow))?$/);
    if (graphReleaseMatch && (request.method === "GET" || request.method === "POST")) {
      const systemId = graphReleaseMatch[1];
      if (principal?.scoped && !canAccessBusinessSystem(principal, store, systemId)) {
        return response({ code: "FORBIDDEN_SCOPE", message: "只有业务系统范围凭据可以管理图版本" }, 403);
      }
      const releaseId = graphReleaseMatch[2];
      const canEdit = !principal?.scoped || canMutate(principal);
      if (request.method === "GET" && !releaseId) {
        const releases = store.listGraphReleases(systemId);
        return releases ? response(portableValue({ ...releases, canEdit: canEdit && !releases.architectureManaged })) : response({ error: "business system was not found" }, 404);
      }
      if (request.method !== "POST") return response({ error: "route not found" }, 404);
      if (!canEdit) return response({ code: "FORBIDDEN_ROLE", message: "当前凭据不能管理图版本" }, 403);
      if (releaseId && graphReleaseMatch[3] === "shadow") {
        const claim = store.claimGraphOfflineShadow(systemId, releaseId);
        if (claim.error === "architecture") return response(architectureGraphConflict, 409);
        if (claim.error === "release") return response({ error: "business graph release was not found" }, 404);
        if (claim.error === "samples") return response({ code: "GRAPH_OFFLINE_SAMPLES_REQUIRED", message: "该版本没有声明离线样本" }, 409);
        if (claim.error === "running") return response({ code: "GRAPH_OFFLINE_SHADOW_RUNNING", message: "离线样本正在执行" }, 409);
        const evidence = await executeOfflineGraphPlan(claim.plan, {
          cwd: options.operator?.cwd ?? harnessControlPlaneRoot, spawn: options.operator?.spawn, acpSpawn: options.operator?.acpSpawn,
        });
        const event = store.saveGraphOfflineShadow(systemId, releaseId, claim.attemptId, evidence);
        if (!event) return response({ code: "GRAPH_OFFLINE_SHADOW_STALE", message: "影子执行期间图、样本或工位绑定发生变化" }, 409);
        events.notifyCommitted(event);
        return response(evidence);
      }
      let result: ReturnType<SqliteStore["changeGraphRelease"]>;
      if (releaseId) {
        if (graphReleaseMatch[3] === "publish") {
          const expectedInputChanges = readBusinessGraphInputChanges((await readJson(request)).expectedInputChanges);
          if (!expectedInputChanges) return response({ code: "GRAPH_SHADOW_EXPECTATION_INVALID", message: "预期物料变化格式无效" }, 400);
          result = store.changeGraphRelease(systemId, { kind: "publish", id: releaseId, expectedInputChanges });
          if(result.error==="stale"){
            const owner=foremanMailboxBindingScope(request)?.graphOwner;
            if(owner||(!foremanMailboxRequests.has(request)&&principal?.role==="admin")){
              const review=await reviewFrozenDraft(store,(await management.start()).resources,systemId,releaseId,owner);
              if(review)return owner?response(review,202):response({...staleGraphConflict,...review},409);
            }
          }
        } else {
          const owner=foremanMailboxBindingScope(request)?.graphOwner;
          const start=owner?undefined:(store.listGraphReleases(systemId,false))?.baseRevision;
          const expected=(await readJson(request)).expectedRevision;
          const guard=owner?await graphGuard(store,owner,systemId,expected,false):undefined;
          if(owner&&!guard)return response(graphReadRequired,409);
          const expectedRevision=guard?.read.graph??expected??start;
          result = store.changeGraphRelease(systemId, { kind: "rollback", id: releaseId, expectedRevision,guard });
          if(result.error==="stale"&&(owner||(!foremanMailboxRequests.has(request)&&principal?.role==="admin"))){
            const review=await reviewLegacyMove(store,(await management.start()).resources,systemId,"rollback",expectedRevision,start,releaseId,guard);
            if(review)return owner?response(review,202):response({...staleGraphConflict,...review},409);
          }
        }
      } else {
        const body = await readJson(request);
        const graphError = validateBusinessGraph(store, systemId, body.graph);
        if (graphError) return response({ error: graphError }, store.getBusinessSystem(systemId) ? 400 : 404);
        const offlineSamples = readGraphShadowCases(body.offlineSamples);
        if (!offlineSamples) return response({ code: "GRAPH_OFFLINE_SAMPLES_INVALID", message: "离线样本格式无效" }, 400);
        result = store.changeGraphRelease(systemId, { kind: "draft", graph: body.graph, offlineSamples, expectedRevision: body.expectedRevision });
      }
      if (result.release) {
        const owner=foremanMailboxBindingScope(request)?.graphOwner;
        if(owner&&releaseId)await observeProduction(store,owner,systemId,undefined,result.release.id);
        if (result.event) events.notifyCommitted(result.event);
        return response(portableValue(result.release), releaseId ? 200 : 201);
      }
      if (result.error === "architecture") return response(architectureGraphConflict, 409);
      if (result.error === "stale") return response(staleGraphConflict, 409);
      if (result.error === "offline-required") return response({ code: "GRAPH_OFFLINE_SHADOW_REQUIRED", message: "已声明的离线样本须通过影子执行" }, 409);
      if (result.error === "offline-samples") return response({ code: "GRAPH_OFFLINE_SAMPLES_INVALID", message: "离线样本必须关联本图的 Operator" }, 400);
      if (result.error === "shadow") {
        events.notifyCommitted(result.event);
        return response({ code: "GRAPH_SHADOW_FAILED", message: "样本回放发现物料输入变化", shadow: result.shadow }, 409);
      }
      if (result.error === "units") return response({ code: "GRAPH_RELEASE_UNITS_INVALID", message: "图中的工位必须属于当前业务系统且类型匹配" }, 400);
      return response({ error: "business system or graph release was not found" }, 404);
    }
    const setupScope = foremanMailboxBindingScope(request);
    const graphOwner=setupScope?.graphOwner;
    const applySetup = async (action: SetupRequest["action"], systemId: string, input: Record<string, unknown>) => {
      const guard=graphOwner&&action==="graph"?await graphGuard(store,graphOwner,systemId,input.expectedRevision,true):undefined;
      if(graphOwner&&action==="graph"&&!guard)return response(graphReadRequired,409);
      const plan = store.applyProductionSetup({ action, systemId, guard,
        input:guard?{...input,expectedRevision:guard.read.architecture}:input,projectId: setupScope?.projectId, inboxId: setupScope?.inboxId });
      if(guard && plan.body.code==="BUSINESS_ARCHITECTURE_REVISION_CONFLICT")
        return response(await submitGraphCompetition((await management.start()).resources,systemId,guard,"architecture",input.architecture),202);
      if(guard&&plan.event)await observeProduction(store,guard.owner,systemId,plan.body.baseRevision);
      if(graphOwner&&action==="validate"&&plan.body.valid===true)
        await observeProduction(store,graphOwner,systemId,plan.body.baseRevision);
      if (plan.event) events.notifyCommitted(plan.event);
      if (plan.status === 202 && typeof plan.body.reviewId === "string" && !plan.body.idempotent) dispatchForemanIfConfigured(plan.body.reviewId);
      if (action === "ensure" && typeof plan.body.unitId === "string") {
        const unit = store.getBusinessUnit(plan.body.unitId);
        if (unit && unit.projectId === setupScope?.projectId) {
          const configuration = operatorConfigurationState(unit, store.listHarnessProfiles(), getActivePlatformSettings().acp.enabled);
          return response(setupReadiness(plan.body, configuration), plan.status);
        }
      }
      return response(plan.body, plan.status);
    };
    const ensureOperator = url.pathname.match(/^\/api\/v1\/business-systems\/([^/]+)\/operators\/ensure$/);
    if (ensureOperator && request.method === "POST") {
      if (!setupScope?.projectId || foremanMailboxOperation(request) !== "business.operator.ensure") return response({ code: "FORBIDDEN_SCOPE", message: "需要已授权的项目 Foreman 执行轮" }, 403);
      return applySetup("ensure", decodeURIComponent(ensureOperator[1]), await readJson(request));
    }
    const architectureMatch = url.pathname.match(/^\/api\/v1\/business-systems\/([^/]+)\/architecture$/);
    if (architectureMatch && request.method === "GET") {
      const systemId = decodeURIComponent(architectureMatch[1]);
      if (principal?.scoped && !canViewBusinessSystemProjection(principal, store, systemId)) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该业务系统权限" }, 403);
      const system = store.getBusinessSystem(systemId);
      if (!system) return response({ error: "business system was not found" }, 404);
      const architecture = readBusinessArchitecture(system);
      const units = store.listBusinessUnits(systemId);
      if (setupScope) {
        const view=setupRead(system,units,setupScope.projectId);
        if(!graphOwner)return response(view);
        await management.start();
        const read=await observeProduction(store,graphOwner,systemId,view.baseRevision);
        return read?response({...view,graphBaseRevision:read.graph}):response(graphReadRequired,409);
      }
      const whole = !principal?.scoped || canAccessBusinessSystem(principal, store, systemId);
      const visibleUnits = whole ? units : units.filter((unit) => Boolean(unit.projectId && canAccessProject(principal, store, unit.projectId)));
      const visibleUnitIds = whole ? undefined : new Set(visibleUnits.map((unit) => unit.id));
      const projectedArchitecture = architecture ? visibleBusinessArchitecture(architecture, visibleUnitIds) : undefined;
      const validation = projectedArchitecture ? validateBusinessArchitecture(projectedArchitecture, visibleUnits) : { errors: [], warnings: ["PRODUCTION_ARCHITECTURE_UNDECLARED"] };
      const productionUnits = projectedArchitecture?.units.map((item) => ({
        ...item,
        operator: units.find((unit) => unit.id === item.primaryOperatorId),
        machine: units.find((unit) => unit.id === item.primaryMachineId),
      })) ?? [];
      const artifacts = store.listBusinessSystemArtifacts(systemId).filter((item) => whole || canAccessProject(principal!, store, item.projectId));
      const conversions = store.listBusinessConversions(systemId).filter((item) => {
        if (whole) return true;
        const projectId = typeof item.metadata?.project_id === "string" ? item.metadata.project_id : typeof item.metadata?.projectId === "string" ? item.metadata.projectId : undefined;
        return Boolean(projectId && canAccessProject(principal!, store, projectId));
      });
      return response({
        baseRevision: setupRevision(system),
        schemaVersion: "mao.business-architecture/1",
        systemId,
        declared: Boolean(architecture),
        legacyAggregate: !architecture,
        visibility: { hidden: businessSystemHidden(system), hiddenReason: system.metadata.hiddenReason ?? (businessSystemHidden(system) ? "system-control" : undefined) },
        actualProductionUnitCount: productionUnits.length,
        canonicalProductionUnitCount: architecture?.units.length ?? 0,
        productionUnits,
        architecture: projectedArchitecture ?? emptyBusinessArchitecture(systemId),
        validation,
        artifacts: artifacts.map(publicArtifact),
        conversions: conversions.map(publicConversion),
      });
    }
    const architectureValidateMatch = url.pathname.match(/^\/api\/v1\/business-systems\/([^/]+)\/architecture\/validate$/);
    if (architectureValidateMatch && request.method === "POST") {
      const systemId = decodeURIComponent(architectureValidateMatch[1]);
      if (principal?.scoped && !canAccessBusinessSystem(principal, store, systemId)) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该业务系统权限" }, 403);
      return applySetup("validate", systemId, await readJson(request));
    }
    const productionUnitMatch = url.pathname.match(/^\/api\/v1\/business-systems\/([^/]+)\/production-units$/);
    if (productionUnitMatch && request.method === "POST") {
      if (principal?.scoped && !canMutate(principal, "foreman")) return response({ code: "FORBIDDEN_ROLE", message: "只有厂长或管理员可以声明生产单元" }, 403);
      const systemId = decodeURIComponent(productionUnitMatch[1]);
      if (principal?.scoped && !canAccessBusinessSystem(principal, store, systemId)) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该业务系统权限" }, 403);
      return applySetup("declare", systemId, await readJson(request));
    }
    const productionArtifactMatch = url.pathname.match(/^\/api\/v1\/business-systems\/([^/]+)\/(artifacts|materials)$/);
    if (productionArtifactMatch && request.method === "POST") {
      if (principal?.scoped && !canMutate(principal, "foreman")) return response({ code: "FORBIDDEN_ROLE", message: "只有厂长或管理员可以登记物料和产物" }, 403);
      const systemId = decodeURIComponent(productionArtifactMatch[1]);
      if (!store.getBusinessSystem(systemId)) return response({ error: "business system was not found" }, 404);
      const body = await readJson(request);
      const projectId = typeof body.projectId === "string" ? body.projectId : typeof body.project_id === "string" ? body.project_id : undefined;
      if (!projectId) return response({ code: "BUSINESS_ARTIFACT_PROJECT_REQUIRED", message: "projectId is required" }, 400);
      const project = store.getProject(projectId);
      if (!project || project.businessSystemId !== systemId) return response({ code: "BUSINESS_ARTIFACT_PROJECT_INVALID", message: "projectId 必须属于当前业务系统" }, 400);
      if (principal?.scoped && !canAccessProject(principal, store, projectId)) return response({ code: "FORBIDDEN_SCOPE", message: "project-only 凭据只能登记自己的项目物料和产物" }, 403);
      const recordType = productionArtifactMatch[2] === "materials" ? "material" : body.recordType === "material" ? "material" : "artifact";
      const argumentError = productionArgumentError(recordType === "material" ? "business.material.register" : "business.artifact.record",
        { ...body, projectId, unitId: body.unitId ?? body.unit_id, runId: body.runId ?? body.run_id, unitRunId: body.unitRunId ?? body.unit_run_id });
      if (argumentError) return response(argumentError, 400);
      const requestedUnitId = typeof body.unitId === "string" ? body.unitId : typeof body.unit_id === "string" ? body.unit_id : undefined;
      const system = store.getBusinessSystem(systemId)!;
      const declaredUnit = resolveProductionUnitReference(readBusinessArchitecture(system), requestedUnitId);
      const unit = requestedUnitId ? store.getBusinessUnit(requestedUnitId) : undefined;
      if (requestedUnitId && !declaredUnit && (!unit || unit.businessSystemId !== systemId)) return response({ code: "BUSINESS_ARTIFACT_UNIT_INVALID", message: "unitId 必须是当前业务系统的生产单元 ID" }, 400);
      if (recordType === "artifact" && !declaredUnit) return response({ code: "BUSINESS_ARTIFACT_UNIT_REQUIRED", message: "产物必须绑定明确的生产单元 ID" }, 400);
      const scopeUnits = declaredUnit ? [store.getBusinessUnit(declaredUnit.primaryOperatorId), store.getBusinessUnit(declaredUnit.primaryMachineId)] : unit ? [unit] : [];
      if (setupScope?.projectId && (projectId !== setupScope.projectId || scopeUnits.some(u => u?.projectId !== projectId))) return response({ code: "FORBIDDEN_SCOPE", message: "仅可登记本项目工位" }, 403);
      if (principal?.scoped && scopeUnits.some((item) => !item?.projectId || !canAccessProject(principal, store, item.projectId))) return response({ code: "FORBIDDEN_SCOPE", message: "project-only 凭据只能登记自己的生产单元产物" }, 403);
      const canonicalUnitId = declaredUnit?.unitId ?? (unit?.metadata.productionUnitId as string | undefined) ?? requestedUnitId;
      if (typeof body.kind !== "string" || !body.kind.trim() || typeof body.ref !== "string" || !body.ref.trim() || typeof body.summary !== "string" || !body.summary.trim()) {
        return response({ code: "BUSINESS_ARTIFACT_SCHEMA_INVALID", message: "kind、ref 和 summary 是必填项" }, 400);
      }
       const requestedStatus = body.status;
       if (requestedStatus !== undefined && (typeof requestedStatus !== "string" || !productionLifecycleStates.includes(requestedStatus as typeof productionLifecycleStates[number]))) return response({ code: "BUSINESS_ARTIFACT_STATUS_INVALID", message: "status 不属于生产生命周期" }, 400);
       const status = typeof requestedStatus === "string" ? requestedStatus as typeof productionLifecycleStates[number] : undefined;
       const digest = typeof body.digest === "string" && body.digest.startsWith("cas://") ? body.digest.slice(6) : body.digest;
       if (digest !== undefined && (typeof digest !== "string" || !/^sha256:[0-9a-f]{64}$/.test(digest))) return response({ code: "BUSINESS_ARTIFACT_DIGEST_INVALID", message: "digest 必须是 sha256:<64位十六进制>" }, 400);
       if (body.attempt !== undefined && (typeof body.attempt !== "number" || !Number.isSafeInteger(body.attempt) || body.attempt < 1)) return response({ code: "BUSINESS_ARTIFACT_ATTEMPT_INVALID", message: "attempt 必须是正整数" }, 400);
      const runId = typeof body.runId === "string" ? body.runId : typeof body.run_id === "string" ? body.run_id : undefined;
      const unitRunId = typeof body.unitRunId === "string" ? body.unitRunId : typeof body.unit_run_id === "string" ? body.unit_run_id : undefined;
      if (runId && (!store.getBusinessRun(runId) || store.getBusinessRun(runId)?.businessSystemId !== systemId)) return response({ code: "BUSINESS_ARTIFACT_RUN_INVALID", message: "runId 必须属于当前业务系统" }, 400);
      if (unitRunId && (!runId || !store.getUnitRun(runId, unitRunId))) return response({ code: "BUSINESS_ARTIFACT_UNIT_RUN_INVALID", message: "unitRunId 必须关联当前 runId" }, 400);
      const refs = [...(Array.isArray(body.inputs) ? body.inputs : []), ...(Array.isArray(body.lineage) ? body.lineage : [])].filter((item): item is string => typeof item === "string");
      if ((setupScope?.projectId || principal?.scoped && !canAccessBusinessSystem(principal, store, systemId))
        && store.resolveBusinessMaterialRefs(systemId, [...refs, body.ref, ...(body.supersedes ? [body.supersedes] : [])])
          .some(({ record }) => record && record.projectId !== projectId)) return response({ code: "FORBIDDEN_SCOPE", message: "请使用本项目可见的物料引用" }, 403);
      const invalid = store.invalidBusinessInputRefs(systemId, refs);
      if (invalid.length) return response({ code: "BUSINESS_ARTIFACT_INPUT_INVALID", message: "输入和血缘必须引用当前业务系统可见物料", refs: invalid }, 400);
      const producer = body.producer && typeof body.producer === "object" && !Array.isArray(body.producer) ? portableValue(body.producer) : undefined;
      const metadata = body.metadata && typeof body.metadata === "object" && !Array.isArray(body.metadata) ? portableValue(body.metadata) as Record<string, unknown> : {};
      const artifact = store.recordBusinessArtifact({
        projectId, recordType, kind: body.kind.trim(), ref: body.ref.trim(), summary: body.summary.trim(),
        title: typeof body.title === "string" ? body.title : undefined, description: typeof body.description === "string" ? body.description : undefined,
        purpose: typeof body.purpose === "string" ? body.purpose : undefined, status: status ?? (recordType === "material" ? "staged" : "produced"),
        phaseKey: typeof body.phaseKey === "string" ? body.phaseKey : typeof body.phase_key === "string" ? body.phase_key : undefined,
        version: typeof body.version === "string" ? body.version : undefined, supersedes: typeof body.supersedes === "string" ? body.supersedes : undefined,
        producer: producer as any, files: Array.isArray(body.files) ? body.files : undefined, inputs: refs,
        outputs: Array.isArray(body.outputs) ? body.outputs.filter((item: unknown): item is string => typeof item === "string") : [], lineage: Array.isArray(body.lineage) ? body.lineage.filter((item: unknown): item is string => typeof item === "string") : [],
        metadata: { ...metadata, business_system_id: systemId, ...(canonicalUnitId ? { unit_id: canonicalUnitId, production_unit_id: canonicalUnitId } : {}), ...(runId ? { run_id: runId } : {}), ...(unitRunId ? { unit_run_id: unitRunId } : {}), ...(body.attempt === undefined ? {} : { attempt: body.attempt }), ...(digest !== undefined ? { content_digest: digest } : {}) },
      });
      return response(publicArtifact(artifact), 201);
    }
    const graphMatch = url.pathname.match(/^\/api\/v1\/business-systems\/([^/]+)\/graph$/);
    if (graphMatch && request.method === "GET") {
      if (principal?.scoped && !canViewBusinessSystemProjection(principal, store, graphMatch[1])) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该业务系统权限" }, 403);
      const system = store.getBusinessSystem(graphMatch[1]);
      if (!system) return response({ error: "business system was not found" }, 404);
      const architecture = readBusinessArchitecture(system);
      if (setupScope?.projectId && architecture) {
        const view = setupRead(system, store.listBusinessUnits(system.id), setupScope.projectId);
        return response({ ...architectureGraph(view.architecture), productionArchitecture: view.architecture });
      }
      if (architecture) {
        const whole = !principal?.scoped || canAccessBusinessSystem(principal, store, graphMatch[1]);
        const visibleUnitIds = whole ? undefined : new Set(store.listBusinessUnits(graphMatch[1]).filter((unit) => Boolean(unit.projectId && canAccessProject(principal!, store, unit.projectId))).map((unit) => unit.id));
        const visibleArchitecture = visibleBusinessArchitecture(architecture, visibleUnitIds);
        return response({ ...architectureGraph(visibleArchitecture), productionArchitecture: visibleArchitecture, canonicalProductionUnitCount: architecture.units.length });
      }
      return response(portableValue(system.metadata.graph ?? graphProjection(store, "workarea", system.id)));
    }
    if (graphMatch && request.method === "POST") {
      if (principal?.scoped && !canAccessBusinessSystem(principal, store, graphMatch[1])) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该业务系统权限" }, 403);
      if (principal?.scoped && !canMutate(principal, "foreman")) return response({ code: "FORBIDDEN_ROLE", message: "只有厂长或管理员可以更新业务产线" }, 403);
      const start=graphOwner?undefined:(store.listGraphReleases(graphMatch[1],false))?.baseRevision;
      const body = await readJson(request);
      if (body.architecture !== undefined) return applySetup("graph", graphMatch[1], body);
      if (setupScope?.projectId && store.listBusinessUnits(graphMatch[1]).some(u => u.projectId !== setupScope.projectId)) {
        return response({ code: "FORBIDDEN_SCOPE", message: "跨项目的旧图需由系统级 Foreman 编辑，请改用 architecture" }, 403);
      }
      if (!body.graph || typeof body.graph !== "object") return response({ error: "graph is required" }, 400);
      const graphError = validateBusinessGraph(store, graphMatch[1], body.graph);
      if (graphError) return response({ error: graphError }, 400);
      const guard=graphOwner?await graphGuard(store,graphOwner,graphMatch[1],body.expectedRevision,false):undefined;
      if(graphOwner&&!guard)return response(graphReadRequired,409);
      const expectedRevision=guard?.read.graph??body.expectedRevision??start;
      const result = store.changeGraphRelease(graphMatch[1], { kind: "apply",guard,expectedRevision,
        graph: body.graph, updatedBy: body.by ?? "foreman", publicGraph: portableValue(body.graph) });
      if(result.release&&graphOwner)await observeProduction(store,graphOwner,graphMatch[1],undefined,result.release.id);
      if(result.error==="stale"&&(guard||(!foremanMailboxRequests.has(request)&&principal?.role==="admin"))){
        const review=await reviewLegacyMove(store,(await management.start()).resources,graphMatch[1],"graph",expectedRevision,start,body.graph,guard);
        if(review)return graphOwner?response(review,202):response({...staleGraphConflict,...review},409);
      }
      if (result.error === "architecture") return response(architectureGraphConflict, 409);
      if (result.error === "stale") return response(staleGraphConflict, 409);
      if (result.error === "offline-required") return response({ code: "GRAPH_OFFLINE_SHADOW_REQUIRED", message: "已声明的离线样本须通过影子执行，请使用图版本发布入口" }, 409);
      if (result.error === "shadow") {
        events.notifyCommitted(result.event);
        return response({ code: "GRAPH_SHADOW_FAILED", message: "样本回放发现物料输入变化", shadow: result.shadow }, 409);
      }
      if (!result.system) return response({ error: "business system was not found" }, 404);
      if (result.event) events.notifyCommitted(result.event);
      return response(publicBusinessSystem(result.system), 200);
    }
    const systemArtifactsMatch = url.pathname.match(/^\/api\/v1\/business-systems\/([^/]+)\/(artifacts|materials)$/);
    if (systemArtifactsMatch && request.method === "GET") {
      if (principal?.scoped && !canViewBusinessSystemProjection(principal, store, systemArtifactsMatch[1])) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该业务系统权限" }, 403);
      const system = store.getBusinessSystem(systemArtifactsMatch[1]);
      if (!system) return response({ error: "business system was not found" }, 404);
      const whole = !principal?.scoped || canAccessBusinessSystem(principal, store, system.id);
      const artifacts = store.listBusinessSystemArtifacts(system.id).filter((item) => whole || canAccessProject(principal!, store, item.projectId));
      return response((systemArtifactsMatch[2] === "materials" ? artifacts.filter((item) => item.recordType === "material") : artifacts).map(publicArtifact));
    }
    const conversionMatch = url.pathname.match(/^\/api\/v1\/business-systems\/([^/]+)\/conversions$/);
    if (conversionMatch && request.method === "GET") {
      if (principal?.scoped && !canViewBusinessSystemProjection(principal, store, conversionMatch[1])) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该业务系统权限" }, 403);
      if (!store.getBusinessSystem(conversionMatch[1])) return response({ error: "business system was not found" }, 404);
      const whole = !principal?.scoped || canAccessBusinessSystem(principal, store, conversionMatch[1]);
      const conversions = store.listBusinessConversions(conversionMatch[1]).filter((item) => {
        if (whole) return true;
        const projectId = typeof item.metadata?.project_id === "string" ? item.metadata.project_id : typeof item.metadata?.projectId === "string" ? item.metadata.projectId : undefined;
        return Boolean(projectId && canAccessProject(principal!, store, projectId));
      });
      return response(conversions.map(publicConversion));
    }
    if (conversionMatch && request.method === "POST") {
      if (principal?.scoped && !canMutate(principal, "foreman")) return response({ code: "FORBIDDEN_ROLE", message: "只有厂长或管理员可以登记 Conversion" }, 403);
      const body = await readJson(request);
      const systemId = decodeURIComponent(conversionMatch[1]);
      const system = store.getBusinessSystem(systemId);
      if (!system) return response({ error: "business system was not found" }, 404);
      if (body.architecture !== undefined || body.sourceUnitId !== undefined || body.targetUnitId !== undefined) {
        if (principal?.scoped && !canAccessBusinessSystem(principal, store, systemId)) return response({ code: "FORBIDDEN_SCOPE" }, 403);
        return applySetup("conversion", systemId, body);
      }
      if (typeof body.kind !== "string" || typeof body.summary !== "string") return response({ error: "kind and summary are required" }, 400);
      if (body.inputs !== undefined && (!Array.isArray(body.inputs) || body.inputs.some((item: unknown) => typeof item !== "string"))) return response({ error: "inputs must be string references" }, 400);
      if (body.outputs !== undefined && (!Array.isArray(body.outputs) || body.outputs.some((item: unknown) => typeof item !== "string"))) return response({ error: "outputs must be string references" }, 400);
      const refs = [...(Array.isArray(body.inputs) ? body.inputs : []), ...(Array.isArray(body.outputs) ? body.outputs : [])];
      const invalid = store.invalidBusinessInputRefs(systemId, refs);
      if (invalid.length) return response({ error: "conversion references must belong to the current business system", detail: { refs: invalid } }, 400);
      const producer = body.producer && typeof body.producer === "object" ? portableValue(body.producer) : undefined;
      if (!isMachineProducerProof(producer)) return response({ code: "MACHINE_PRODUCER_REQUIRED", message: "新业务转换必须带有 Machine 生产证明" }, 400);
      return response({ code: "MACHINE_OUTPUT_MACHINE_ONLY", message: "业务转换只能由 Machine 工具收货" }, 403);
    }
    const improvementMatch = url.pathname.match(/^\/api\/v1\/business-systems\/([^/]+)\/improvements(?:\/([^/]+))?$/);
    if (improvementMatch && request.method === "GET") {
      const systemId = decodeURIComponent(improvementMatch[1]);
      if (principal?.scoped && !canAccessBusinessSystem(principal, store, systemId)) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该业务系统权限" }, 403);
      if (!store.getBusinessSystem(systemId)) return response({ error: "business system was not found" }, 404);
      const item = improvementMatch[2] ? runtimeRevisions.getImprovement(decodeURIComponent(improvementMatch[2])) : undefined;
      if (improvementMatch[2]) return item && item.businessSystemId === systemId ? response(item) : response({ error: "improvement request was not found" }, 404);
      return response(runtimeRevisions.listImprovements(systemId));
    }
    if (improvementMatch?.[2] && request.method === "PATCH") {
      if (principal?.scoped && !canMutate(principal, "foreman")) return response({ code: "FORBIDDEN_ROLE", message: "只有厂长或管理员可以规划产物改进" }, 403);
      const systemId = decodeURIComponent(improvementMatch[1]);
      if (principal?.scoped && !canAccessBusinessSystem(principal, store, systemId)) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该业务系统权限" }, 403);
      const improvementId = decodeURIComponent(improvementMatch[2]);
      const current = runtimeRevisions.getImprovement(improvementId);
      if (!current || current.businessSystemId !== systemId) return response({ error: "improvement request was not found" }, 404);
      const body = await readJson(request);
      const allowedDecisions = new Set(["retry", "new_run", "patch_machine", "patch_operator", "combined"]);
      if (!allowedDecisions.has(body.decision)) return response({ error: "decision must be retry, new_run, patch_machine, patch_operator, or combined" }, 400);
      const decision = body.decision as "retry" | "new_run" | "patch_machine" | "patch_operator" | "combined";
      const patchDecision = decision === "patch_machine" || decision === "patch_operator" || decision === "combined";
      const patchTargetKind = body.target_kind === "machine" || body.target_kind === "operator" ? body.target_kind : undefined;
      const patchTargetId = typeof body.target_id === "string" && body.target_id.length > 0 ? body.target_id : undefined;
      const patchSummary = typeof body.patch_summary === "string" && body.patch_summary.trim() ? redactText(body.patch_summary.trim()) : undefined;
      if (patchDecision && (!patchTargetKind || !patchTargetId || !patchSummary)) return response({ error: "patch decisions require target_kind, target_id, and patch_summary" }, 400);
      const patchTarget = patchDecision ? store.getBusinessUnit(patchTargetId!) : undefined;
      if (patchDecision && (!patchTarget || patchTarget.businessSystemId !== systemId || patchTarget.kind !== patchTargetKind)) return response({ error: "patch target was not found in this business system" }, 404);
      const targetRunId = typeof body.target_run_id === "string" ? body.target_run_id : undefined;
      let targetRun = targetRunId ? store.getBusinessRun(targetRunId) : undefined;
      if (targetRunId && (!targetRun || targetRun.businessSystemId !== systemId)) return response({ error: "target run was not found in this business system" }, 404);
      if ((decision === "retry" || decision === "combined") && !targetRun && current.sourceRunId) targetRun = store.getBusinessRun(current.sourceRunId);
      if ((decision === "retry" || decision === "combined") && targetRun) {
        const retried = store.retryBusinessRun(targetRun.id);
        if (retried) { events.publish("business-run.retried", { ...retried, improvement_id: current.id }); dispatchOperatorRun(retried.id); targetRun = retried; }
      } else if (decision === "new_run" || decision === "combined") {
        const createdEvents: Event[] = [];
        const created = store.createBusinessRun(systemId, "improvement", { improvement_id: current.id, feedback: current.feedback },
          current.materialRefs, true, {}, undefined, { createdEvents, creationDetails: { improvement_id: current.id } });
        for (const event of createdEvents) events.notifyCommitted(event);
        if (created) { if (created.status === "queued") dispatchOperatorRun(created.id); targetRun = created; }
      }
      if (patchDecision) {
        const revision = runtimeRevisions.createRevision({
          businessSystemId: systemId,
          targetKind: patchTargetKind!,
          targetId: patchTargetId!,
          parentRevisionId: typeof body.parent_revision_id === "string" ? body.parent_revision_id : undefined,
          capabilities: body.capabilities && typeof body.capabilities === "object" ? portableValue(body.capabilities) as Record<string, unknown> : {},
          configuration: body.configuration && typeof body.configuration === "object" ? portableValue(body.configuration) as Record<string, unknown> : {},
          patchSummary: patchSummary!,
          patchDigest: typeof body.patch_digest === "string" ? body.patch_digest : undefined,
          createdBy: principal?.role ?? "foreman",
          activate: true,
        });
        const scope = body.scope === "future" || body.scope === "running" ? body.scope : "queued";
        const control = runtimeRevisions.requestControl({
          businessSystemId: systemId, targetKind: patchTargetKind!, targetId: patchTargetId!, revisionId: revision.id,
          kind: "patch", scope, reason: redactText(typeof body.reason === "string" ? body.reason : `产物反馈改进：${current.feedback}`),
          createdBy: principal?.role ?? "foreman",
        });
        if (scope === "running") {
          if (patchTargetKind === "operator") await operator.restartUnit(patchTargetId!);
          else await machineExecutor.restartUnit(patchTargetId!);
        }
        const applied = runtimeRevisions.markControl(control.id, "applied");
        events.publish("runtime.revision.created", revision);
        events.publish("runtime.control.applied", applied ?? control);
      }
      const updated = runtimeRevisions.updateImprovement(improvementId, { decision, targetRunId: targetRun?.id, status: decision ? "planned" : undefined });
      events.publish("improvement.planned", updated ?? current);
      return response(updated ?? current);
    }
    if (improvementMatch && !improvementMatch[2] && request.method === "POST") {
      if (principal?.scoped && !canMutate(principal, "foreman")) return response({ code: "FORBIDDEN_ROLE", message: "只有厂长或管理员可以提交产物改进请求" }, 403);
      const systemId = decodeURIComponent(improvementMatch[1]);
      if (principal?.scoped && !canAccessBusinessSystem(principal, store, systemId)) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该业务系统权限" }, 403);
      if (!store.getBusinessSystem(systemId)) return response({ error: "business system was not found" }, 404);
      const body = await readJson(request);
      const feedback = typeof body.feedback === "string" ? redactText(body.feedback.trim()) : "";
      if (!feedback) return response({ error: "feedback is required" }, 400);
      const refs = (value: unknown) => Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item.length > 0) : [];
      const artifactRefs = refs(body.artifact_refs);
      const materialRefs = refs(body.material_refs);
      const invalid = store.invalidBusinessInputRefs(systemId, [...artifactRefs, ...materialRefs]);
      if (invalid.length) return response({ error: "referenced records must belong to the current business system", detail: { refs: invalid } }, 400);
      const projectId = typeof body.project_id === "string" ? body.project_id : undefined;
      if (projectId && (!store.getProject(projectId) || store.getProject(projectId)?.businessSystemId !== systemId)) return response({ error: "project was not found in this business system" }, 404);
      const sourceRunId = typeof body.source_run_id === "string" ? body.source_run_id : undefined;
      const sourceRun = sourceRunId ? store.getBusinessRun(sourceRunId) : undefined;
      if (sourceRunId && (!sourceRun || sourceRun.businessSystemId !== systemId)) return response({ error: "source run was not found in this business system" }, 404);
      const requestRecord = runtimeRevisions.createImprovement({ businessSystemId: systemId, projectId, sourceRunId, artifactRefs, materialRefs, feedback, createdBy: principal?.role ?? "user" });
      let talk: ReturnType<SqliteStore["enqueueForemanTalk"]>;
      try {
        talk = store.enqueueForemanTalk({
          body: redactText(typeof body.text === "string" && body.text.trim() ? body.text.trim() : `请根据反馈改进产物：${feedback}`),
          metadata: { business_system_id: systemId, ...(projectId ? { project_id: projectId } : {}), ...(sourceRunId ? { run_id: sourceRunId } : {}), artifact_refs: artifactRefs, material_refs: materialRefs, feedback, improvement_id: requestRecord.id },
        });
      } catch (error) {
        runtimeRevisions.updateImprovement(requestRecord.id, { status: "failed" });
        return response({ error: "failed to enqueue improvement request", detail: redactText(error instanceof Error ? error.message : String(error)) }, 500);
      }
      events.publish("improvement.requested", { ...requestRecord, talk_id: talk.message.id, foreman_inbox_id: talk.envelope.id });
      for (const event of talk.events) events.notifyCommitted(event);
      dispatchForemanIfConfigured(talk.envelope.id);
      return response({ improvement: requestRecord, message: talk.message, foremanTurn: foreman.turnState(talk.envelope) }, 201);
    }
    const permissionResponseMatch = url.pathname.match(/^\/api\/v1\/business-systems\/([^/]+)\/runs\/([^/]+)\/unit-runs\/([^/]+)\/permission-responses$/);
    if (permissionResponseMatch && request.method === "POST") {
      const inboxId = foremanMailboxPermissionResponseInbox(request);
      if (!trustedMailbox || !inboxId) return response({ code: "FORBIDDEN_ROLE" }, 403);
      const businessSystemId = decodeURIComponent(permissionResponseMatch[1]);
      const runId = decodeURIComponent(permissionResponseMatch[2]);
      const unitRunId = decodeURIComponent(permissionResponseMatch[3]);
      const { signal_id: signalId, decision, reason, next_step: nextStep } = await readJson(request);
      if (typeof signalId !== "string" || (decision !== "revise" && decision !== "denied")
        || typeof reason !== "string" || !reason.trim() || typeof nextStep !== "string" || !nextStep.trim()) {
        return response({ code: "PERMISSION_RESPONSE_INVALID" }, 400);
      }
      const result = store.respondToOperatorPermission({
        businessSystemId, runId, unitRunId, signalId, inboxId, decision, reason: redactText(reason), nextStep: redactText(nextStep),
      });
      if (!result) return response({ code: "PERMISSION_RESPONSE_NOT_PENDING" }, 409);
      for (const event of result.events) events.notifyCommitted(event);
      if (result.resumed) dispatchOperatorRun(runId);
      return response({ runId, unitRunId, resumed: result.resumed }, 201);
    }
    const permissionGrantMatch = url.pathname.match(/^\/api\/v1\/business-systems\/([^/]+)\/runtime\/permission-grants$/);
    if (permissionGrantMatch && request.method === "POST") {
      if (principal?.scoped && !canMutate(principal, "foreman")) return response({ code: "FORBIDDEN_ROLE", message: "只有厂长或管理员可以授予 Operator 权限" }, 403);
      const systemId = decodeURIComponent(permissionGrantMatch[1]);
      if (principal?.scoped && !canAccessBusinessSystem(principal, store, systemId)) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该业务系统权限" }, 403);
      if (!store.getBusinessSystem(systemId)) return response({ error: "business system was not found" }, 404);
      const body = await readJson(request);
      if (typeof body.target_id !== "string" || !body.target_id.trim() || !body.grant || typeof body.grant !== "object" || Array.isArray(body.grant)) return response({ error: "target_id and grant are required" }, 400);
      if (body.scope !== undefined && body.scope !== "future" && body.scope !== "queued" && body.scope !== "running") return response({ error: "scope must be future, queued, or running" }, 400);
      const target = store.getBusinessUnit(body.target_id);
      if (!target || target.businessSystemId !== systemId || target.kind !== "operator") return response({ error: "permission grant target was not found in this business system" }, 404);
      const mailboxProject = foremanMailboxPermissionGrantScope(request)?.projectId;
      if (mailboxProject) {
        const requestedSignal = typeof body.signal_id === "string" ? store.db.query<{ unit_run_id: string }>(foremanPermissionGrantSignalQuery).get(body.signal_id, target.id, mailboxProject) : undefined;
        if (target.projectId !== mailboxProject || !permissionGrantTargetMatches(body, requestedSignal)
          || (typeof body.unit_run_id === "string" && !store.db.query(foremanPermissionGrantUnitRunQuery).get(body.unit_run_id, target.id))) {
          return response({ code: "FORBIDDEN_SCOPE", message: "权限授权目标不在当前项目范围内" }, 403);
        }
      }
      let requestedGrant;
      try { requestedGrant = validateOperatorSandboxGrant(body.grant); }
      catch (error) { return response({ error: redactText(error instanceof Error ? error.message : "invalid permission grant") }, 400); }
      const service = runtimeRevisions as unknown as { grantOperatorPermission?: (input: Record<string, unknown>) => unknown; grantRuntimePermissions?: (input: Record<string, unknown>) => unknown };
      const grantRuntimePermissions = service.grantOperatorPermission ?? service.grantRuntimePermissions;
      if (!grantRuntimePermissions) return response({ error: "runtime permission grants are unavailable" }, 501);
      try {
        const result = await grantRuntimePermissions.call(runtimeRevisions, {
          businessSystemId: systemId, targetId: body.target_id, targetKind: "operator", grant: portableValue(requestedGrant),
          scope: body.scope, signalId: body.signal_id, unitRunId: body.unit_run_id,
          reason: redactText(typeof body.reason === "string" ? body.reason : "Foreman permission grant"),
          patchSummary: redactText(typeof body.patch_summary === "string" && body.patch_summary.trim() ? body.patch_summary : "Operator permission grant"),
          createdBy: principal?.role ?? "foreman",
        });
        if (result && typeof result === "object" && "card" in result && "actionRequestId" in result) return response({ state: "needs_human", card: result.card, action_request_id: result.actionRequestId }, 202);
        const effects = result && typeof result === "object" ? result as { dispatchRunIds?: string[]; interrupted?: Array<{ runId: string; unitRunId: string; sessionId: string }> } : {};
        if (effects.interrupted?.length) await operator.restartUnit(body.target_id);
        for (const runId of new Set(effects.dispatchRunIds ?? [])) dispatchOperatorRun(runId);
        return response(result, 201);
      } catch (error) { return response({ error: redactText(error instanceof Error ? error.message : String(error)) }, 400); }
    }
    const revisionMatch = url.pathname.match(/^\/api\/v1\/business-systems\/([^/]+)\/runtime\/(revisions|controls)(?:\/([^/]+))?$/);
    if (revisionMatch && request.method === "GET") {
      const systemId = decodeURIComponent(revisionMatch[1]);
      if (principal?.scoped && !canAccessBusinessSystem(principal, store, systemId)) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该业务系统权限" }, 403);
      if (!store.getBusinessSystem(systemId)) return response({ error: "business system was not found" }, 404);
      if (revisionMatch[2] === "revisions") return response(runtimeRevisions.list(systemId));
      const controls = runtimeRevisions.controls(systemId);
      if (revisionMatch[3]) return response(controls.find((item) => item.id === decodeURIComponent(revisionMatch[3])) ?? { error: "runtime control was not found" }, controls.some((item) => item.id === decodeURIComponent(revisionMatch[3])) ? 200 : 404);
      return response(controls);
    }
    if (revisionMatch && request.method === "POST") {
      if (principal?.scoped && !canMutate(principal, "foreman")) return response({ code: "FORBIDDEN_ROLE", message: "只有厂长或管理员可以控制运行时" }, 403);
      const systemId = decodeURIComponent(revisionMatch[1]);
      if (principal?.scoped && !canAccessBusinessSystem(principal, store, systemId)) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该业务系统权限" }, 403);
      if (!store.getBusinessSystem(systemId)) return response({ error: "business system was not found" }, 404);
      const body = await readJson(request);
      if (revisionMatch[2] === "revisions") {
        if (body.target_kind !== "machine" && body.target_kind !== "operator" || typeof body.target_id !== "string" || typeof body.patch_summary !== "string") return response({ error: "target_kind, target_id and patch_summary are required" }, 400);
        const target = store.getBusinessUnit(body.target_id);
        if (!target || target.businessSystemId !== systemId || target.kind !== body.target_kind) return response({ error: "runtime revision target was not found in this business system" }, 404);
        const revision = runtimeRevisions.createRevision({ businessSystemId: systemId, targetKind: body.target_kind, targetId: body.target_id, parentRevisionId: typeof body.parent_revision_id === "string" ? body.parent_revision_id : undefined, capabilities: body.capabilities && typeof body.capabilities === "object" ? portableValue(body.capabilities) as Record<string, unknown> : {}, configuration: body.configuration && typeof body.configuration === "object" ? portableValue(body.configuration) as Record<string, unknown> : {}, patchSummary: redactText(body.patch_summary), patchDigest: typeof body.patch_digest === "string" ? body.patch_digest : undefined, createdBy: principal?.role ?? "foreman", activate: body.activate !== false });
        events.publish("runtime.revision.created", revision);
        return response(revision, 201);
      }
      if (body.target_kind !== "machine" && body.target_kind !== "operator" || typeof body.target_id !== "string" || body.kind !== "patch" && body.kind !== "restart") return response({ error: "target_kind, target_id and kind are required" }, 400);
      const target = store.getBusinessUnit(body.target_id);
      if (!target || target.businessSystemId !== systemId || target.kind !== body.target_kind) return response({ error: "runtime control target was not found in this business system" }, 404);
      if (body.revision_id !== undefined && (typeof body.revision_id !== "string" || !runtimeRevisions.list(systemId, body.target_kind, body.target_id).some((item) => item.id === body.revision_id))) return response({ error: "runtime revision was not found for this target" }, 404);
      const control = runtimeRevisions.requestControl({ businessSystemId: systemId, targetKind: body.target_kind, targetId: body.target_id, revisionId: typeof body.revision_id === "string" ? body.revision_id : undefined, kind: body.kind, scope: body.scope === "future" || body.scope === "running" ? body.scope : "queued", reason: redactText(typeof body.reason === "string" ? body.reason : "Foreman runtime control"), createdBy: principal?.role ?? "foreman" });
      events.publish("runtime.control.requested", control);
      return response(control, 201);
    }
    const controlStatusMatch = url.pathname.match(/^\/api\/v1\/business-systems\/([^/]+)\/runtime\/controls\/([^/]+)\/(apply|fail|cancel)$/);
    if (controlStatusMatch && request.method === "POST") {
      if (principal?.scoped && !canMutate(principal, "foreman")) return response({ code: "FORBIDDEN_ROLE", message: "只有厂长或管理员可以更新运行时控制" }, 403);
      const controlSystemId = decodeURIComponent(controlStatusMatch[1]);
      if (principal?.scoped && !canAccessBusinessSystem(principal, store, controlSystemId)) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该业务系统权限" }, 403);
      const control = runtimeRevisions.controls(controlSystemId).find((item) => item.id === decodeURIComponent(controlStatusMatch[2]));
      if (!control) return response({ error: "runtime control was not found" }, 404);
      const status = controlStatusMatch[3] === "apply" ? "applied" : controlStatusMatch[3] === "fail" ? "failed" : "cancelled";
      if (status === "applied" && control.kind === "restart" && control.scope !== "future") {
        if (control.scope === "running") {
          if (control.targetKind === "operator") await operator.restartUnit(control.targetId);
          else await machineExecutor.restartUnit(control.targetId);
        }
        for (const run of store.listBusinessRuns(control.businessSystemId)) {
          if (run.status !== "failed" || !store.listUnitRuns(run.id).some((unitRun) => unitRun.unitId === control.targetId)) continue;
          const retried = store.retryBusinessRun(run.id);
          if (retried) dispatchOperatorRun(retried.id);
        }
      }
      if (status === "applied" && control.kind === "patch" && control.revisionId) {
        const candidate = runtimeRevisions.list(control.businessSystemId, control.targetKind, control.targetId).find((item) => item.id === control.revisionId);
        if (!candidate) return response({ error: "runtime revision was not found for this control" }, 404);
        const revision = runtimeRevisions.activateRevision(control.revisionId);
        if (!revision) return response({ error: "runtime revision was not found for this control" }, 404);
        if (control.scope === "running") {
          if (control.targetKind === "operator") await operator.restartUnit(control.targetId);
          else await machineExecutor.restartUnit(control.targetId);
        }
      }
      const updated = runtimeRevisions.markControl(control.id, status);
      events.publish(`runtime.control.${status}`, updated ?? control);
      return response(updated ?? control);
    }
    const exportMatch = url.pathname.match(/^\/api\/v1\/business-systems\/([^/]+)\/export$/);
    if (exportMatch && request.method === "GET") {
      const id = exportMatch[1];
      const document = await exportBusinessSystemAsync(store, id, () => graphProjection(store, "workarea", id), (ref) => storage.secret.get(ref));
      return document ? response(document) : response({ error: "business system was not found" }, 404);
    }
    const unitsMatch = url.pathname.match(/^\/api\/v1\/business-systems\/([^/]+)\/units$/);
    if (unitsMatch && request.method === "GET") {
      const systemId = decodeURIComponent(unitsMatch[1]);
      if (!store.getBusinessSystem(systemId)) return response({ error: "business system was not found" }, 404);
      if (principal?.scoped && !canViewBusinessSystemProjection(principal, store, systemId)) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该业务系统权限" }, 403);
      if(graphOwner&&!graphOwner.sessionId)await observeProduction(store,graphOwner,systemId);
      const profiles = store.listHarnessProfiles();
      const selectedId = url.searchParams.get("unit_id");
      const whole = !principal?.scoped || canAccessBusinessSystem(principal, store, systemId);
      return response(store.listBusinessUnits(systemId).filter((unit) => (whole || Boolean(unit.projectId && canAccessProject(principal!, store, unit.projectId))) && (!selectedId || selectedId === unit.id)).map(unit => ({
        ...publicUnit(unit), ...(unit.kind === "operator" && { operatorBinding: operatorBindingView(unit, profiles),
          operatorReadiness: operatorConfigurationState(unit, profiles, getActivePlatformSettings().acp.enabled) }),
      })));
    }
    const bindingMatch = url.pathname.match(/^\/api\/v1\/business-systems\/([^/]+)\/units\/([^/]+)\/binding$/);
    const delegationMatch = url.pathname.match(/^\/api\/v1\/business-systems\/([^/]+)\/units\/([^/]+)\/credential-delegations\/([^/]+)\/(delegate|revoke)$/);
    if (delegationMatch && request.method === "POST") {
      const scope = foremanMailboxBindingScope(request);
      if (trustedMailbox ? !scope?.foremanProfileId : principal?.role !== "admin") return response({ code: "FORBIDDEN_ROLE" }, 403);
      const [systemId, unitId, profileId] = delegationMatch.slice(1, 4).map(decodeURIComponent);
      const unit = store.getBusinessUnit(unitId);
      if (!unit || unit.kind !== "operator" || unit.businessSystemId !== systemId) return response({ code: "OPERATOR_NOT_FOUND" }, 404);
      if (scope?.projectId && scope.projectId !== unit.projectId) return response({ code: "FORBIDDEN_SCOPE" }, 403);
      const body = await readJson(request);
      const sourceProfileId = scope?.foremanProfileId ?? (typeof body.source_profile_id === "string" ? body.source_profile_id : undefined);
      const key = operatorCredentialKey(profileId);
      const result = await operatorCredentialChange({ unit, profileId, sourceProfileId, action: delegationMatch[4],
        read: async () => store.getPlatformRecord(key)?.value, write: async (grant) => store.setPlatformRecord(key, grant),
        profiles: async () => store.listHarnessProfiles(), sourceConfigured: async (id) => Boolean(store.listHarnessProfiles().find((profile) => profile.id === id)?.secretRef) });
      if ("error" in result) return response({ code: result.error, error: "凭据委派未更改" }, 409);
      events.publish(`business-unit.credential.${result.grant.status}`, result.grant);
      return response(result.grant);
    }
    if (bindingMatch && request.method === "PATCH") {
      if (principal?.scoped && !canMutate(principal, "foreman")) return response({ code: "FORBIDDEN_ROLE", message: "只有厂长或管理员可以绑定 Operator" }, 403);
      const input = parseOperatorBinding(await readJson(request));
      if (!input) return response({ error: "需要有效的官方 Harness ID 和模型 ID" }, 400);
      let systemId: string;
      let unitId: string;
      try {
        systemId = decodeURIComponent(bindingMatch[1]);
        unitId = decodeURIComponent(bindingMatch[2]);
      } catch { return response({ error: "业务系统或 Operator 标识无效" }, 400); }
      const mailboxProject = foremanMailboxBindingScope(request)?.projectId;
      if (mailboxProject && store.getBusinessUnit(unitId)?.projectId !== mailboxProject) {
        return response({ code: "FORBIDDEN_SCOPE", message: "当前厂长轮次没有该工位的项目权限" }, 403);
      }
      const unit = store.getBusinessUnit(unitId);
      if (!unit || unit.businessSystemId !== systemId || unit.kind !== "operator") return response({ error: "找不到此业务系统的 Operator" }, 404);
      const profiles = store.listHarnessProfiles();
      const failure = operatorBindingRequestFailure(unit, input, profiles);
      if (failure) return response({ code: failure, error: "具名 Operator profile 与工位绑定不匹配" }, 409);
      const updated = store.updateOperatorBinding(systemId, unitId, input);
      if (!updated) return response({ error: "找不到此业务系统的 Operator" }, 404);
      const binding = operatorBindingView(updated, profiles);
      const before = operatorBindingView(unit, profiles);
      events.publish("business-unit.binding.changed", { unitId, before, binding });
      return response({ unit: publicUnit(updated), before, binding });
    }
    if (developerOperatorPath && request.method === "POST") {
      if (!trustedMailbox) return response({ code: "FORBIDDEN_ROLE", message: "请通过厂长邮箱创建独立开发 Operator" }, 403);
      const systemId = decodeURIComponent(developerOperatorPath[1]);
      if (!store.getBusinessSystem(systemId)) return response({ error: "business system was not found" }, 404);
      const input = parseDeveloperOperator(await readJson(request));
      if (!input) return response({ error: "独立开发 Operator 参数无效" }, 400);
      const { name, harnessRuntime, model, requirements } = input;
      const unit = store.createBusinessUnit({ id: store.uuid(), businessSystemId: systemId, kind: "operator",
        name, harnessRuntime, model, status: "pending", metadata: { operator_role: "developer", ...(requirements && { requirements }) } });
      events.publish("business-unit.operator.created", { unitId: unit.id, businessSystemId: systemId });
      return response(publicUnit(unit), 201);
    }
    if (authoredMachinePath && request.method === "POST") {
      if (!trustedMailbox) return response({ code: "FORBIDDEN_ROLE", message: "请通过厂长邮箱发布 Machine" }, 403);
      const systemId = decodeURIComponent(authoredMachinePath[1]);
      const input = parseAuthoredMachinePublication(await readJson(request));
      if (!input) return response({ error: "Machine 发布参数无效" }, 400);
      const project = store.getProject(input.projectId);
      if (!project || project.businessSystemId !== systemId) return response({ error: "找不到 Machine 的来源项目" }, 404);
      const previous = input.unitId ? store.getBusinessUnit(input.unitId) : undefined;
      const definition = await prepareAuthoredMachinePublication(project, input, previous, prepareMachineSources).catch((error: Error) => error);
      if (definition instanceof Error) return response({ error: definition.message }, 400);
      const unitId = previous?.id ?? store.uuid();
      const metadata = { ...previous?.metadata, authoredMachine: definition };
      if (previous) {
        const problem = machinePublicationProblem(store.getBusinessSystem(systemId),
          { ...previous, metadata, machineRef: definition.sourceRef, status: "ready" });
        if (problem) return response({ code: "BUSINESS_RUN_CONTRACT_INVALID", message: problem }, 409);
        const updated = store.db.query("UPDATE business_units SET name=?,machine_ref=?,metadata=?,status='ready',updated_at=? WHERE id=? AND updated_at=?")
          .run(input.name, definition.sourceRef, JSON.stringify(metadata), store.timestamp(), unitId, previous.updatedAt);
        if (!updated.changes) return response({ error: "Machine 已变更，请重试发布" }, 409);
      } else {
        store.createBusinessUnit({ id: unitId, businessSystemId: systemId, projectId: project.id, kind: "machine", name: input.name,
          machineRef: definition.sourceRef, status: "ready", metadata });
      }
      events.publish("business-unit.machine.published", { unitId, businessSystemId: systemId, projectId: project.id });
      return response({ id: unitId, status: "ready", ...definition }, previous ? 200 : 201);
    }
    if (browserMachinePath && request.method === "POST") {
      if (!trustedMailbox) return response({ code: "FORBIDDEN_ROLE", message: "请通过厂长邮箱管理网页 Machine" }, 403);
      const systemId = decodeURIComponent(browserMachinePath[1]);
      const input = await readJson(request);
      const browserMachines = new BrowserMachineRuntime(store.db, managedBrowser);
      if (browserMachinePath[2]) {
        const unit = store.getBusinessUnit(decodeURIComponent(browserMachinePath[2]));
        if (!unit || unit.businessSystemId !== systemId || unit.projectId !== input.projectId || !browserMachineDefinition(unit)) return response({ error: "找不到网页 Machine" }, 404);
        const recipeId = await browserMachines.rollback(unit.id);
        if (!recipeId) return response({ error: "没有可回退的网页流程版本" }, 409);
        events.publish("business-unit.machine.workflow.rolled-back", { unitId: unit.id, businessSystemId: systemId, recipeId });
        return response({ id: unit.id, status: unit.status, recipeId });
      }
      const publication = parseBrowserMachinePublication(input);
      if (!publication || !browserMachines.hasAccount(publication.accountId)) return response({ error: "网页 Machine 参数或账号无效" }, 400);
      const { projectId, name, recipe, ...definition } = publication;
      if (store.getProject(projectId)?.businessSystemId !== systemId) return response({ error: "找不到 Machine 的来源项目" }, 404);
      const unitId = store.uuid();
      const recipeId = await browserMachines.initRecipe(unitId, recipe);
      store.createBusinessUnit({ id: unitId, businessSystemId: systemId, projectId, kind: "machine", name,
        machineRef: `browser://machine/${unitId}`, status: "ready", metadata: { browserMachine: definition } });
      events.publish("business-unit.machine.published", { unitId, businessSystemId: systemId, projectId });
      return response({ id: unitId, status: "ready", recipeId }, 201);
    }
    const skillsMatch = url.pathname.match(/^\/api\/v1\/business-systems\/([^/]+)\/operator-skills$/);
    if (skillsMatch && (request.method === "GET" || request.method === "POST")) {
      if (!principal || !canMutate(principal, "foreman")) return response({ code: "FORBIDDEN_ROLE" }, 403);
      const systemId = decodeURIComponent(skillsMatch[1]);
      if (!store.getBusinessSystem(systemId)) return response({ code: "BUSINESS_SYSTEM_NOT_FOUND" }, 404);
      const project = foremanMailboxBindingScope(request)?.projectId;
      if (project && (request.method !== "GET" || !url.searchParams.get("unit_id"))) return response({ code: "FORBIDDEN_SCOPE" }, 403);
      return handleOperatorSkillManagement(request, operatorSkills, systemId, unitId => {
        const unit = store.getBusinessUnit(unitId);
        return unit?.kind === "operator" && unit.businessSystemId === systemId && (!project || unit.projectId === project);
      }, (targetId) => Boolean(canAccessSystem(principal, targetId) && store.getBusinessSystem(targetId)));
    }
    const scriptMatch = url.pathname.match(/^\/api\/v1\/business-systems\/([^/]+)\/units\/([^/]+)\/script$/);
    if (scriptMatch && (request.method === "GET" || request.method === "PATCH")) {
      let systemId: string;
      let unitId: string;
      try {
        systemId = decodeURIComponent(scriptMatch[1]);
        unitId = decodeURIComponent(scriptMatch[2]);
      } catch { return response({ error: "业务系统或 Operator 标识无效" }, 400); }
      const unit = store.getBusinessUnit(unitId);
      const mailboxProject = foremanMailboxBindingScope(request)?.projectId;
      if (mailboxProject && unit?.projectId !== mailboxProject) {
        return response({ code: "FORBIDDEN_SCOPE", message: "当前厂长轮次没有该工位的项目权限" }, 403);
      }
      if (!unit || unit.businessSystemId !== systemId || unit.kind !== "operator") return response({ error: "找不到此业务系统的 Operator" }, 404);
      const scriptScope=foremanMailboxBindingScope(request);
      if (request.method === "GET") return response({ unit: publicUnit(unit), script: unit.metadata.script,
        baseRevision:await observeScript(store,unit,scriptScope?.graphOwner) });
      if (principal?.scoped && !canMutate(principal, "foreman")) return response({ code: "FORBIDDEN_ROLE", message: "只有厂长或管理员可以更新脚本 Operator" }, 403);
      const input = await readJson(request);
      if (input.language !== undefined && input.language !== "javascript") return response({ error: "script language must be javascript" }, 400);
      if (typeof input.source !== "string" || !input.source.trim() || input.source.length > 200_000) return response({ error: "script source must be a non-empty JavaScript string up to 200000 characters" }, 400);
      const {updated,review,stale}=await writeScript(store,unit,input.source,input.expectedRevision,
        async()=>(await management.start()).resources,scriptScope);
      if(review)return scriptScope?.graphOwner?response(review,202):response({code:"BUSINESS_SCRIPT_REVISION_CONFLICT",...review},409);
      if(stale)return response({code:"BUSINESS_SCRIPT_REVISION_CONFLICT",message:"请重新读取工位脚本并核对版本。"},409);
      if (!updated) return response({ error: "找不到此业务系统的 Operator" }, 404);
      events.publish("business-unit.script.changed", { unitId: updated.id, businessSystemId: updated.businessSystemId, projectId: updated.projectId });
      return response({ unit: publicUnit(updated), script: updated.metadata.script });
    }
    const canReadUpstream = (sourceSystemId: string, projectId: string) => !principal || canAccessSystem(principal, sourceSystemId)
      || Boolean(principal.projects?.has("*") || principal.projects?.has(projectId));
    const runCandidates = url.pathname.match(/^\/api\/v1\/business-systems\/([^/]+)\/run-input-candidates$/);
    if (runCandidates && request.method === "GET") {
      const systemId = decodeURIComponent(runCandidates[1]);
      if (!store.getBusinessSystem(systemId)) return response({ error: "business system was not found" }, 404);
      const candidates = store.factoryRunInputCandidates(systemId, canReadUpstream);
      return response(publicFactoryInputCandidates(candidates,
        projectWebAssets(store, candidates.map(({ record }) => record), []), projectWebAssets(store, store.rawRunInputs(systemId), [])));
    }
    const continuationsMatch = url.pathname.match(/^\/api\/v1\/business-systems\/([^/]+)\/continuations$/);
    if (continuationsMatch && request.method === "GET") {
      const target = decodeURIComponent(continuationsMatch[1]);
      const canRead = (systemId: string) => !principal || canAccessSystem(principal, systemId);
      if (!canRead(target)) return response({ code: "FORBIDDEN_SCOPE" }, 403);
      const system = store.getBusinessSystem(target);
      if (!system) return response({ error: "business system was not found" }, 404);
      return response({ factory_join: factoryJoin(system.metadata), items: store.factoryContinuations(target, canRead) });
    }
    const runsMatch = url.pathname.match(/^\/api\/v1\/business-systems\/([^/]+)\/runs$/);
    if (runsMatch && request.method === "GET") {
      const systemId = decodeURIComponent(runsMatch[1]);
      if (!store.getBusinessSystem(systemId)) return response({ error: "business system was not found" }, 404);
      const projectId = url.searchParams.get("project_id");
      if (projectId !== null && (store.getProject(projectId)?.businessSystemId !== systemId || (principal && !canAccessProject(principal, store, projectId)))) {
        return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该运行项目权限" }, 403);
      }
      const window = readRunWindow(url);
      if (window === null) return response({ error: "invalid run limit" }, 400);
      const page = store.businessRunWindow(systemId, projectId === null ? undefined : [projectId], window);
      const recovery = window ? await runRecoveryWindow(store.db, page, projectId === null ? undefined : [projectId]) : undefined;
      const projectRun = (run: typeof page.items[number]) => ({
        ...(projectId === null ? publicBusinessRun(run) : { id: run.id, status: run.status, trigger: run.trigger }),
        recovery: recovery?.get(run.id),
        units: run.units.map(publicUnitRun),
      });
      const items = page.items.map(projectRun);
      return response(window ? { items, total: page.total, pinned: page.pinned && projectRun(page.pinned) } : items);
    }
    if (runsMatch && request.method === "POST") {
      if (principal?.scoped && !canMutate(principal, "operator")) return response({ code: "FORBIDDEN_ROLE", message: "当前凭据没有启动业务运行权限" }, 403);
      const body = await readJson(request);
      const systemId = decodeURIComponent(runsMatch[1]);
      const mode = body.mode;
      const join = body.factory_join;
      if (join !== undefined && (mode !== "start" || !isFactoryJoin(join))) return response(invalidFactoryJoin, 400);
      const sourceRunId = continuationSource(body);
      if (sourceRunId === null || (sourceRunId && trustedMailbox)) return response(invalidContinuation, 400);
      if (mode !== undefined && mode !== "debug" && mode !== "start") return response({ code: "FACTORY_RUN_MODE_INVALID", message: "运行模式须为 debug 或 start" }, 400);
      const mailboxSystems = foremanMailboxRunSystems(request);
      const canStartTarget = (targetId: string) => (!principal || canAccessSystem(principal, targetId)) && (!mailboxSystems || mailboxSystems.has(targetId));
      if (mode === "start" && !canStartTarget(systemId)) {
        return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据需要完整生产单元权限才能启动产线" }, 403);
      }
      const materialInputs = Array.isArray(body.inputs) ? body.inputs.filter((item: unknown): item is string => typeof item === "string") : [];
      const upstreamRefs = parseFactoryInputRefs(body.upstream_inputs);
      if (!upstreamRefs) return response(upstreamInputInvalid, 400);
      const rawRefs = parseRawInputRefs(body.raw_inputs);
      if (!rawRefs) return response(rawInputInvalid, 400);
      const invalidInputs = store.invalidBusinessInputRefs(systemId, materialInputs, true);
      if (invalidInputs.length) return response({ error: "运行需要当前业务系统中可用的完整物料", detail: { refs: invalidInputs } }, 400);
      const system = store.getBusinessSystem(systemId);
      if (!system) return response({ error: "business system was not found" }, 404);
      if (businessSystemDisabled(system)) return response({ code: "BUSINESS_SYSTEM_DISABLED", message: "生产单元已禁用，不能启动新的业务运行" }, 409);
      const admission = store.businessRunAcceptanceFailure(system);
      if (admission) return response(admission, 409);
      const externalId = typeof body.external_id === "string" && body.external_id.trim() ? body.external_id.trim() : undefined;
      const idempotencyKey = typeof body.idempotency_key === "string" && body.idempotency_key.trim() ? body.idempotency_key.trim() : undefined;
      if (body.trigger === "package-acceptance") {
        return response({ code: "BUSINESS_IDEMPOTENCY_RESERVED", message: "该触发方式由业务包验收保留" }, 400);
      }
      if (idempotencyKey?.toLowerCase().startsWith("foreman:") && !foremanMailboxRequests.has(request)) {
        return response({ code: "BUSINESS_IDEMPOTENCY_RESERVED", message: "该幂等键前缀由厂长邮箱保留" }, 400);
      }
      const existing = externalId || idempotencyKey ? store.findBusinessRun({ businessSystemId: systemId, externalId, idempotencyKey }) : undefined;
      let kernel;
      try { kernel = await captureRunKernel(system); }
      catch (error) { return response({ code: "BUSINESS_KERNEL_INVALID", message: error instanceof Error ? error.message : "business kernel is invalid" }, 400); }
      if (kernel && upstreamRefs.some((ref) => !Object.values(kernel.inputs ?? {}).flat().includes(ref))) {
        return response({ code: "BUSINESS_KERNEL_INVALID", message: "请先将所选上游产物绑定到 Registry 输入端口，再启动运行" }, 400);
      }
      const dispatch = body.dispatch !== false;
      const metadata:Record<string,unknown> = body.metadata && typeof body.metadata === "object" ? { ...body.metadata } : {};
      delete metadata.kernel;
      delete metadata.registry_route;
      delete metadata.legacy_run_id;
      if (typeof body.source_request_id === "string") metadata.source_request_id=body.source_request_id;
      if (kernel) metadata.kernel=kernelRunMetadata(kernel).kernel;
      let run;
      const createdEvents: Event[] = [];
      try {
        if (sourceRunId) {
          const resolution = store.resolveFactoryRunContinuation(sourceRunId, systemId, { metadata, resume: {
            canStartTarget, parameters: body.parameters, dispatch, inputs: materialInputs, rawInputs: rawRefs,
            upstream: { refs: upstreamRefs, canRead: canReadUpstream },
          } });
          if (!resolution?.run) return response(continuationChanged, 409);
          createdEvents.push(...resolution.events);
          run = resolution.run;
        } else {
          run = store.createBusinessRun(systemId, typeof body.trigger === "string" ? body.trigger : "manual", metadata, materialInputs, dispatch, { externalId, idempotencyKey },
            mode ? { mode, canStartTarget, join } : undefined, { createdEvents, parameters: body.parameters, rawInputs: rawRefs,
              mailboxProjectId: setupScope?.projectId, verificationFor: foremanMailboxRunVerification(request), upstream: { refs: upstreamRefs,
              canRead: (sourceId, projectId) => canReadUpstream(sourceId, projectId) && (!mailboxSystems || mailboxSystems.has(sourceId)),
            } });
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
        if (error instanceof Error && error.message === "FACTORY_LINE_SCOPE_REQUIRED") {
          return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据需要产线上各生产单元的完整权限" }, 403);
        }
        if (error instanceof FactoryError && error.code.startsWith("PRODUCTION_RELEASE_"))
          return response({ code:error.code,message:"已发布资源无法重建或授权已变更，请核对后重新发布" },409);
        if (error instanceof Error && ["BUSINESS_ACCEPTANCE_REQUIRED", "BUSINESS_BUNDLE_ACCEPTANCE_REQUIRED"].includes(error.message)) {
          return response({ code: error.message, message: "生产单元须完成验收后才能运行" }, 409);
        }
        throw error;
      }
      if (!run) return response({ error: "business system was not found" }, 404);
      for (const event of createdEvents) events.notifyCommitted(event);
      if (kernel && !existing && !sourceRunId) events.publish("business-run.kernel.bound", { runId: run.id, ...kernelRunMetadata(kernel).kernel });
      if (run.status === "queued" && dispatch && !existing) dispatchOperatorRun(run.id);
      return response({ ...publicBusinessRun(run), units: store.listUnitRuns(run.id).map(publicUnitRun), duplicate: Boolean(existing) }, existing ? 200 : 201);
    }
    if (runDiagnosis && request.method === "GET") {
      const systemId = decodeURIComponent(runDiagnosis[1]);
      const run = store.getBusinessRun(decodeURIComponent(runDiagnosis[2]));
      if (!run || run.businessSystemId !== systemId) return response({ error: "business run was not found" }, 404);
      const projectId = url.searchParams.get("project_id");
      if (projectId !== null && (store.getProject(projectId)?.businessSystemId !== systemId || (principal && !canAccessProject(principal, store, projectId)))) {
        return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该运行项目权限" }, 403);
      }
      const unitRunId = url.searchParams.get("unit_run_id");
      const selected = unitRunId === null ? undefined : store.getUnitRun(run.id, unitRunId);
      if (unitRunId !== null && !selected) return response({ error: "unit run was not found" }, 404);
      const scoped = projectId !== null || Boolean(principal && !canAccessSystem(principal, systemId));
      const unitRuns = selected ? [selected] : store.listUnitRuns(run.id);
      const units = scoped ? unitRuns.filter(({ unitId }) => {
        const owner = store.getBusinessUnit(unitId)?.projectId;
        return Boolean(owner && (projectId === null || projectId === owner) && (!principal || canAccessProject(principal, store, owner)));
      }) : unitRuns;
      if (scoped && !units.length) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该运行工位权限" }, 403);
      if (runDiagnosis[3] === "work-log") {
        const before = workLogBefore(url.searchParams.get("before"));
        const after = workLogBefore(url.searchParams.get("after"));
        if (Number.isNaN(before) || Number.isNaN(after) || (before !== undefined && after !== undefined)) return response({ error: "invalid work-log cursor" }, 400);
        return response(readRunWorkLog(store.db, run.id, units.map(({ id }) => id), before, after));
      }
      const waits = foremanActionContext(store.db, { systemId, runId: run.id, projectId: projectId ?? undefined, unitRunIds: selected || scoped ? units.map(({ id }) => id) : undefined,
        limit: 32, canCancelExternalWait: Boolean(!foremanMailboxRequests.has(request) && principal && canMutate(principal, "foreman")) });
      const byUnit = new Map(waits.map((wait) => [wait.unitRunId, wait]));
      const unitIds = units.map(unit => unit.id);
      const system = store.getBusinessSystem(systemId);
      const architecture = system && readBusinessArchitecture(system);
      const visibleUnitIds = scoped ? new Set(store.listBusinessUnits(systemId).filter(unit => unit.projectId
        && (projectId === null || unit.projectId === projectId) && (!principal || canAccessProject(principal, store, unit.projectId))).map(unit => unit.id)) : undefined;
      const current = new Map(architecture && visibleBusinessArchitecture(architecture, visibleUnitIds).units
        .filter(unit => !visibleUnitIds || visibleUnitIds.has(unit.primaryMachineId)).map(unit => [unit.primaryOperatorId, unit.primaryMachineId]));
      const [activity, evidence, skillHistory, bindings, programs] = await Promise.all([
        readOperatorEvidence(store.db, run.id, units),
        readDispatchEvidence(store.db, run.id, unitIds),
        readOperatorSkillHistory(store.db, unitIds),
        readRunBindings(store.db, run.id, unitIds),
          readOperatorPrograms(store.db, unitIds),
      ]);
      return response({ id: run.id, status: run.status, trigger: run.trigger, units: units.map(({ id, unitId, status, error, attempt }) => ({
          id, unitId, status, error: activity.get(id)?.error ?? error, attempt, ...bindings.get(id),
          currentPrimaryMachineId: current.get(unitId), evidence: activity.get(id), wait: byUnit.get(id), dispatchHistory: evidence.get(id) ?? [],
           ...(skillHistory.has(id) && { skillHistory: skillHistory.get(id) }),
           ...(programs.has(id) && { programHistory: programs.get(id) }),
        })) });
    }
    if (cancelFaultWaitPath && request.method === "POST") {
      if (!principal || foremanMailboxRequests.has(request) || !canMutate(principal, "foreman")) {
        return response({ code: "FORBIDDEN_ROLE", message: "当前凭据没有取消定时复查权限" }, 403);
      }
      const [systemId, runId] = cancelFaultWaitPath.slice(1).map(decodeURIComponent);
      if (!canViewBusinessSystemProjection(principal, store, systemId)) {
        return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该业务系统权限" }, 403);
      }
      const target = parseFaultWaitCancellation(await readJson(request), runId);
      if (!target) return response({ code: "OPERATOR_FAULT_WAIT_TARGET_INVALID", message: "请提供有效的 unitRunId、attempt 和 waitId" }, 400);
      const run = store.getBusinessRun(runId);
      const unitRun = run?.businessSystemId === systemId ? store.getUnitRun(runId, target.unitRunId) : undefined;
      if (!unitRun) return response({ error: "business run or unit run was not found" }, 404);
      const projectId = store.getBusinessUnit(unitRun.unitId)?.projectId;
      const projectScoped = target.projectId !== undefined || !canAccessSystem(principal, systemId);
      if (projectScoped && (!projectId || (target.projectId !== undefined && target.projectId !== projectId)
        || store.getProject(projectId)?.businessSystemId !== systemId || !canAccessProject(principal, store, projectId))) {
        return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该运行工位权限" }, 403);
      }
      const result = store.cancelFaultExternalWait(systemId, { ...target, projectId: projectScoped ? projectId : undefined });
      if (!result) return response(faultWaitNotCancellable, 409);
      for (const event of result.events) events.notifyCommitted(event);
      return response({ status: "cancelled", wait: publicFaultExternalWait(result.wait) });
    }
    const rebuildPath = url.pathname.match(/^\/api\/v1\/business-systems\/([^/]+)\/runs\/([^/]+)\/rebuild$/);
    if (rebuildPath && request.method === "POST") {
      const [systemId, runId] = rebuildPath.slice(1).map(decodeURIComponent);
      const source = foremanMailboxRunVerification(request);
      const scope = foremanMailboxBindingScope(request);
      if (!source || !scope || scope.inboxId !== source.inboxId || source.runId !== runId ||
          !foremanMailboxRequests.has(request) || foremanMailboxOperation(request) !== "business.run.rebuild" ||
          (!scope.projectId && !foremanMailboxRunSystems(request)?.has(systemId))) {
        return response({ code: "FORBIDDEN_SCOPE", message: renderPrompt("foreman.feedback-run-rebuild-scope", foremanMailboxPromptLocale(request)) }, 403);
      }
      try {
        const result = store.rebuildBusinessRun(systemId, { ...source, projectId: scope.projectId });
        for (const event of result.events) events.notifyCommitted(event);
        if (!result.receipt.idempotent) dispatchOperatorRun(result.receipt.id);
        return response(result.receipt, 202);
      } catch (error) {
        const { code, message } = rebuildRejection(error, foremanMailboxPromptLocale(request));
        return response({ code, message }, 409);
      }
    }
    const faultExternalWait = url.pathname.match(/^\/api\/v1\/business-systems\/([^/]+)\/runs\/([^/]+)\/fault-wait$/);
    if (faultExternalWait && request.method === "POST") {
      const source = foremanMailboxRunVerification(request);
      const [systemId, runId] = faultExternalWait.slice(1).map(decodeURIComponent);
      const result = source?.runId === runId ? store.waitForExternalFault(systemId, source, await readJson(request)) : undefined;
      if (!result) return response({ code: operatorFaultVerificationUnavailable, message: renderPrompt("foreman.feedback-run-wait-unavailable", foremanMailboxPromptLocale(request)) }, 409);
      for (const event of result.events) events.notifyCommitted(event);
      return response({ status: "waiting_external", wait: publicFaultExternalWait(result.wait) }, 202);
    }
    const faultRetry = url.pathname.match(/^\/api\/v1\/business-systems\/([^/]+)\/runs\/([^/]+)\/fault-retry$/);
    if (faultRetry && request.method === "POST") {
      const source = foremanMailboxRunVerification(request);
      const [systemId, runId] = faultRetry.slice(1).map(decodeURIComponent);
      let run;
      try {
        run = source?.runId === runId ? store.retryUnitFault(systemId, source) : undefined;
      } catch (error) {
        const { code, message } = rebuildRejection(error, foremanMailboxPromptLocale(request));
        return response({ code, message }, 409);
      }
      if (!run) return response({ code: operatorFaultVerificationUnavailable, message: renderPrompt("foreman.feedback-run-retry-unavailable", foremanMailboxPromptLocale(request)) }, 409);
      dispatchOperatorRun(runId);
      return response({ id: run.id, status: run.status }, 202);
    }
    const actionRetry = url.pathname.match(/^\/api\/v1\/business-systems\/([^/]+)\/runs\/([^/]+)\/unit-runs\/([^/]+)\/actions\/([^/]+)\/retry$/);
    if (actionRetry && request.method === "POST") {
      if (!principal || !canMutate(principal, "foreman")) return response({ code: "FORBIDDEN_ROLE", message: "当前凭据没有厂长控制权限" }, 403);
      const [systemId, runId, unitRunId, actionId] = actionRetry.slice(1).map(decodeURIComponent);
      const run = store.getBusinessRun(runId);
      const unitRun = store.getUnitRun(runId, unitRunId);
      if (!run || run.businessSystemId !== systemId || !unitRun) return response({ error: "business run or unit run was not found" }, 404);
      const projectId = url.searchParams.get("project_id");
      if (projectId !== null && (store.getBusinessUnit(unitRun.unitId)?.projectId !== projectId || !canAccessProject(principal, store, projectId))) {
        return response({ code: "FORBIDDEN_SCOPE", message: "当前项目没有该运行工位权限" }, 403);
      }
      const envelope = store.retryWaitingForemanAction(runId, unitRunId, actionId);
      if (!envelope) return response({ code: "FOREMAN_ACTION_NOT_RETRYABLE", message: "该工位当前没有可重试的厂长处理轮次" }, 409);
      if (envelope.status === "queued" && options.dispatchWork !== false) runInBackground(foreman.dispatchRetry(envelope.id));
      return response({ inboxId: envelope.id, status: envelope.status }, 202);
    }
    const runMatch = url.pathname.match(/^\/api\/v1\/runs\/([^/]+)$/);
    if (runMatch && request.method === "GET") {
      const run = store.getBusinessRun(runMatch[1]);
      if (!run) return response({ error: "business run was not found" }, 404);
      const recovery = (await runRecoveryWindow(store.db, { items: [run] })).get(run.id);
      return response({ ...publicBusinessRun(run), recovery, units: store.listUnitRuns(run.id).map(publicUnitRun) });
    }
    const dispatchRunMatch = url.pathname.match(/^\/api\/v1\/runs\/([^/]+)\/dispatch$/);
    if (dispatchRunMatch && request.method === "POST") {
      if (principal?.scoped && !canMutate(principal, "operator")) return response({ code: "FORBIDDEN_ROLE", message: "当前凭据没有派发业务运行权限" }, 403);
      const run = store.getBusinessRun(dispatchRunMatch[1]);
      if (!run) return response({ error: "business run was not found" }, 404);
      if (run.status === "paused") return response({ code: "RUN_NOT_DISPATCHABLE", message: "业务运行已暂停，请先继续运行" }, 409);
      const system = store.getBusinessSystem(run.businessSystemId);
      if (system && businessSystemDisabled(system)) return response({ code: "BUSINESS_SYSTEM_DISABLED", message: "生产单元已禁用，不能派发业务运行" }, 409);
      store.authorizeBusinessRunDispatch(run.id);
      dispatchOperatorRun(run.id);
      return response({ state: "dispatching", run_id: run.id }, 202);
    }
    const cancelRunMatch = url.pathname.match(/^\/api\/v1\/runs\/([^/]+)\/(cancel|pause|resume|retry)$/);
    if (cancelRunMatch && request.method === "POST") {
      if (principal?.scoped && !canMutate(principal, "operator")) return response({ code: "FORBIDDEN_ROLE", message: "当前凭据没有控制业务运行权限" }, 403);
      let run;
      if (cancelRunMatch[2] === "cancel") {
        run = store.cancelBusinessRun(cancelRunMatch[1]);
        await Promise.all([operator.cancelRun(cancelRunMatch[1]), machineExecutor.cancelRun(cancelRunMatch[1])]);
      } else if (cancelRunMatch[2] === "pause") {
        run = store.pauseBusinessRun(cancelRunMatch[1]);
        if (run?.status === "paused") await Promise.all([operator.cancelRun(cancelRunMatch[1]), machineExecutor.cancelRun(cancelRunMatch[1])]);
      } else if (cancelRunMatch[2] === "resume") {
        run = store.resumeBusinessRun(cancelRunMatch[1]);
      } else {
        const existing = store.getBusinessRun(cancelRunMatch[1]);
        const system = existing ? store.getBusinessSystem(existing.businessSystemId) : undefined;
        if (system && businessSystemDisabled(system)) return response({ code: "BUSINESS_SYSTEM_DISABLED", message: "生产单元已禁用，不能重试业务运行" }, 409);
        run = store.retryBusinessRun(cancelRunMatch[1]);
      }
      if (!run) return response({ error: "business run was not found" }, 404);
      if (cancelRunMatch[2] === "retry" && run.status === "cancelled") {
        const conflict = await replacedRunConflict(store.db, run.id);
        if (conflict) return response(conflict, 409);
      }
      events.publish(cancelRunMatch[2] === "cancel" ? "business-run.cancelled" : cancelRunMatch[2] === "pause" ? "business-run.paused" : cancelRunMatch[2] === "resume" ? "business-run.resumed" : "business-run.retried", { ...run, units: store.listUnitRuns(run.id) });
      if ((cancelRunMatch[2] === "retry" || cancelRunMatch[2] === "resume") && run.status !== "paused") dispatchOperatorRun(run.id);
      return response({ ...publicBusinessRun(run), units: store.listUnitRuns(run.id).map(publicUnitRun) }, 200);
    }
    const deliveryWebhookCollection = url.pathname.match(/^\/api\/v1\/business-systems\/([^/]+)\/delivery-webhooks$/);
    const systemDeliveriesMatch = url.pathname.match(/^\/api\/v1\/business-systems\/([^/]+)\/deliveries$/);
    if (systemDeliveriesMatch && request.method === "GET") {
      const systemId = decodeURIComponent(systemDeliveriesMatch[1]);
      if (!systemId || !store.getBusinessSystem(systemId)) return response({ error: "business system was not found" }, 404);
      if (principal?.scoped && !canAccessBusinessSystem(principal, store, systemId)) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该业务系统权限" }, 403);
      return response(deliveries.listSystemDeliveries(systemId).map((item) => portableValue(item)));
    }
    if (deliveryWebhookCollection && request.method === "GET") {
      const systemId = decodeURIComponent(deliveryWebhookCollection[1]);
      if (!systemId || !store.getBusinessSystem(systemId)) return response({ error: "business system was not found" }, 404);
      if (principal?.scoped && !canAccessBusinessSystem(principal, store, systemId)) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该业务系统权限" }, 403);
      return response(deliveries.list(systemId));
    }
    if (deliveryWebhookCollection && request.method === "POST") {
      const systemId = decodeURIComponent(deliveryWebhookCollection[1]);
      if (!systemId || !store.getBusinessSystem(systemId)) return response({ error: "business system was not found" }, 404);
      const denied = integrationWriteDenied(systemId, "foreman", "只有厂长或管理员可以配置交付回调");
      if (denied) return denied;
      const body = await readJson(request);
      const eventTypes = Array.isArray(body.event_types) ? body.event_types.filter((item: unknown): item is string => typeof item === "string") : [];
      if (body.project_id !== undefined) {
        const project = typeof body.project_id === "string" ? store.getProject(body.project_id) : undefined;
        if (!project || project.businessSystemId !== systemId) return response({ error: "project_id must belong to the business system" }, 400);
      }
      try {
        const numeric = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : undefined;
        const subscription = deliveries.create({ businessSystemId: systemId, projectId: typeof body.project_id === "string" ? body.project_id : undefined, targetUrl: String(body.target_url ?? ""), eventTypes, secretRef: String(body.secret_ref ?? ""), authKind: body.auth_kind === "bearer" ? "bearer" : "hmac-sha256", enabled: body.enabled !== false, maxAttempts: numeric(body.max_attempts), backoffSeconds: numeric(body.backoff_seconds), timeoutSeconds: numeric(body.timeout_seconds) });
        events.publish("delivery-webhook.created", { id: subscription.id, businessSystemId: systemId, projectId: subscription.projectId, eventTypes: subscription.eventTypes });
        return response(subscription, 201);
      } catch (error) { return response({ code: "DELIVERY_WEBHOOK_INVALID", message: error instanceof Error ? error.message : "invalid delivery webhook" }, 400); }
    }
    const deliveryWebhookMatch = url.pathname.match(/^\/api\/v1\/delivery-webhooks\/([^/]+)$/);
    if (deliveryWebhookMatch && (request.method === "PATCH" || request.method === "DELETE")) {
      const id = decodeURIComponent(deliveryWebhookMatch[1]); const existing = deliveries.get(id);
      if (!existing) return response({ error: "delivery webhook was not found" }, 404);
      const denied = integrationWriteDenied(existing.businessSystemId, "foreman", "只有厂长或管理员可以修改交付回调");
      if (denied) return denied;
      if (request.method === "DELETE") { deliveries.delete(id); events.publish("delivery-webhook.deleted", { id, businessSystemId: existing.businessSystemId }); return response({ deleted: true, id }); }
      try {
        const body = await readJson(request);
        const patch: Parameters<DeliveryWebhookManager["update"]>[1] = {};
        for (const [key, field] of [["target_url", "targetUrl"], ["secret_ref", "secretRef"]] as const) {
          const value = body[key];
          if (value === undefined) continue;
          if (typeof value !== "string") throw new Error(key + " must be a string");
          patch[field] = value;
        }
        for (const [key, field] of [["max_attempts", "maxAttempts"], ["backoff_seconds", "backoffSeconds"], ["timeout_seconds", "timeoutSeconds"]] as const) {
          const value = body[key];
          if (value === undefined) continue;
          if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(key + " must be a number");
          patch[field] = value;
        }
        if (body.enabled !== undefined) {
          if (typeof body.enabled !== "boolean") throw new Error("enabled must be a boolean");
          patch.enabled = body.enabled;
        }
        if (body.auth_kind !== undefined) {
          if (body.auth_kind !== "bearer" && body.auth_kind !== "hmac-sha256") throw new Error("auth_kind is invalid");
          patch.authKind = body.auth_kind;
        }
        if (body.event_types !== undefined) {
          if (!Array.isArray(body.event_types) || !body.event_types.every((item) => DELIVERY_EVENT_TYPES.includes(item as DeliveryEventType))) throw new Error("event_types is invalid");
          patch.eventTypes = body.event_types;
        }
        const updated = deliveries.update(id, patch);
        return response(updated);
      } catch (error) { return response({ code: "DELIVERY_WEBHOOK_INVALID", message: error instanceof Error ? error.message : "invalid delivery webhook" }, 400); }
    }
    const deliveryMatch = url.pathname.match(/^\/api\/v1\/deliveries\/([^/]+)(?:\/(retry|cancel))?$/);
    if (deliveryMatch) {
      const id = decodeURIComponent(deliveryMatch[1]); const record = deliveries.getDelivery(id);
      if (!record) return response({ error: "delivery was not found" }, 404);
      const subscription = deliveries.get(record.subscriptionId);
      if (!subscription) return response({ error: "delivery subscription was not found" }, 404);
      if (request.method === "GET" && !deliveryMatch[2]) {
        if (principal?.scoped && !canAccessBusinessSystem(principal, store, subscription.businessSystemId)) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该业务系统权限" }, 403);
        return response(record);
      }
      if (request.method === "POST" && deliveryMatch[2]) {
        const denied = integrationWriteDenied(subscription.businessSystemId, "operator", "当前凭据没有控制交付投递的权限");
        if (denied) return denied;
        return deliveryMatch[2] === "retry" ? response(await deliveries.retry(id), 202) : response(deliveries.cancel(id));
      }
    }
    if (url.pathname === "/api/v1/projects" && request.method === "GET") return response(store.listProjects().map(publicProject));
    const projectMatch = url.pathname.match(/^\/api\/v1\/projects\/([^/]+)$/);
    if (projectMatch && (request.method === "GET" || request.method === "PATCH")) {
      const projectId = decodeURIComponent(projectMatch[1]);
      const project = store.getProject(projectId);
      if (!project) return response({ error: "project was not found" }, 404);
      if (principal?.scoped && !canAccessProject(principal, store, projectId)) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该项目权限" }, 403);
      if (request.method === "GET") return response(publicProject(project));
      if (principal?.scoped && !canMutate(principal, "foreman")) return response({ code: "FORBIDDEN_ROLE", message: "只有厂长或管理员可以编辑项目来源" }, 403);
      const body = await readJson(request);
      const update: ProjectUpdate = {};
      if (body.name !== undefined) {
        if (typeof body.name !== "string" || !body.name.trim() || body.name.trim().length > 200) return response({ error: "name must be a non-empty string up to 200 characters" }, 400);
        update.name = redactText(body.name.trim());
      }
      if (body.requirements !== undefined) {
        if (body.requirements !== null && (typeof body.requirements !== "string" || body.requirements.length > 20000)) return response({ error: "requirements must be a string up to 20000 characters" }, 400);
        update.requirements = body.requirements === null ? null : redactText(body.requirements.trim());
      }
      if (body.sources !== undefined) {
        if (!Array.isArray(body.sources)) return response({ error: "sources must be an array" }, 400);
        const sourceIds = new Set(project.sources.map((source) => source.id));
        const patches = [];
        for (const item of body.sources) {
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
        const updated = store.updateProject(projectId, update);
        if (!updated) return response({ error: "project was not found" }, 404);
        const visible = publicProject(updated);
        events.publish("project.updated", visible);
        return response(visible);
      } catch (error) {
        return response({ error: error instanceof Error ? error.message : "project update failed" }, 400);
      }
    }
    if (url.pathname === "/api/v1/projects/intake" && request.method === "POST") {
      if (principal?.scoped && !canMutate(principal, "foreman")) return response({ code: "FORBIDDEN_ROLE", message: "只有厂长或管理员可以接收新项目" }, 403);
      let body: Record<string, any>;
      let files: File[] = [];
      if (request.headers.get("content-type")?.startsWith("multipart/form-data")) {
        let form: FormData;
        try { form = await request.formData(); }
        catch { return response({ error: "invalid project upload" }, 400); }
        body = {};
        for (const field of ["name", "repo_url", "local_folder", "business_system_id", "requirements"]) {
          const value = form.get(field);
          if (typeof value === "string" && value.trim()) body[field] = value.trim();
        }
        files = form.getAll("files").filter((file): file is File => typeof file !== "string" && Boolean(file.name));
        body.uploaded_file_refs = form.getAll("uploaded_file_refs").filter((ref): ref is string => typeof ref === "string" && Boolean(ref.trim()));
      } else body = await readJson(request);
      if (principal?.scoped) {
        if (typeof body.business_system_id === "string" && !canAccessBusinessSystem(principal, store, body.business_system_id)) {
          return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该业务系统权限" }, 403);
        }
        if (typeof body.business_system_id !== "string" && !canMutate(principal, "foreman")) {
          return response({ code: "FORBIDDEN_ROLE", message: "当前凭据没有创建业务系统权限" }, 403);
        }
      }
      if (body.repo_url !== undefined && body.repo_url !== "") {
        const reference = repositoryReference(body.repo_url, "intake");
        if (!reference) return response({ error: "请提交不含凭证、查询参数或片段的仓库链接" }, 400);
        body.repo_url = reference;
      }
      if (body.secret_requests !== undefined && (!Array.isArray(body.secret_requests)
        || body.secret_requests.some((item: any) => !item || !projectCredentialName(item.name)))) {
        return response({ error: "project credential requests are invalid" }, 400);
      }
      if (files.length) body.files = await saveProjectUploads(storageRoot, uploads(), store, files);
      const requirements = typeof body.requirements === "string" && body.requirements.trim() ? body.requirements.trim() : undefined;
      if (!body.repo_url && !body.local_folder && !(Array.isArray(body.files) && body.files.length) && !(Array.isArray(body.uploaded_file_refs) && body.uploaded_file_refs.length) && !requirements) {
        return response({ error: "one project source or requirements is required" }, 400);
      }
      const recorded = store.db.transaction(() => {
        let createdSystem: BusinessSystem | undefined;
        let systemId = body.business_system_id;
        if (typeof systemId !== "string") {
          const name = typeof body.name === "string" ? body.name : typeof body.project_name === "string" ? body.project_name : "新业务系统";
          createdSystem = store.createBusinessSystem({ name, metadata: { intake: true } });
          systemId = createdSystem.id;
        } else if (!store.getBusinessSystem(systemId)) return undefined;
        const project = store.createIntake({ ...body, requirements, business_system_id: systemId });
        const text = `项目「${project.name}」已提交。请厂长识别项目、建立 Operator 与 Machine，搭建业务产线，并说明下一步需要的项目资源。${requirements ? ` 业务需求：${redactText(requirements)}` : ""} 项目引用 ${project.id}。`;
        const intakeMessage = store.addTalkMessage({ role: "user", body: text, metadata: { source: "project-intake", project_id: project.id } });
        store.bridgeHumanTalk(intakeMessage.id, intakeMessage.body);
        const intakeEnvelope = store.queueForemanMessage(intakeMessage.id, intakeMessage.body);
        intakeMessage.metadata = { ...intakeMessage.metadata, inbox_id: intakeEnvelope.id };
        store.db.query("UPDATE business_talk_messages SET metadata=? WHERE id=?").run(JSON.stringify(intakeMessage.metadata), intakeMessage.id);
        const visibleProject = publicProject(project);
        const committed = [
          ...(createdSystem ? [store.appendEvent("business-system.created", createdSystem)] : []),
          store.appendEvent("project.intake.created", visibleProject),
          store.appendEvent("talk.message.created", intakeMessage),
          store.appendEvent("foreman.message.queued", intakeEnvelope),
        ];
        return { projectId: project.id, visibleProject, intakeEnvelope, committed };
      }).immediate();
      if (!recorded) return response({ error: "business system was not found" }, 404);
      const { projectId, visibleProject, intakeEnvelope, committed } = recorded;
      for (const event of committed) events.notifyCommitted(event);
      dispatchForemanIfConfigured(intakeEnvelope.id);
      const queueState = foremanQueueState();
      return response({ ...visibleProject, project_id: projectId, ...queueState, foreman_setup_required: queueState.setup_required, foreman_inbox_id: intakeEnvelope.id }, 201);
    }
    const projectFile = url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/files\/(sha256:[0-9a-f]{64})$/);
    if (projectFile && request.method === "GET") {
      const [, projectId, digest] = projectFile;
      const stored = store.db.query("SELECT 1 FROM intake_uploads WHERE digest=?").get(digest);
      const source = store.getProject(projectId)?.sources.find((item) => item.fileRef === `cas://${digest}`);
      if (!stored || !source) return response({ error: "project upload was not found" }, 404);
      const path = await uploads().ensureLocal(digest);
      if (!existsSync(path)) return response({ error: "project upload was not found" }, 404);
      const filename = typeof source.metadata.name === "string" ? source.metadata.name : digest;
      return new Response(Bun.file(path), { headers: {
        "content-type": "application/octet-stream", "x-content-type-options": "nosniff", "cache-control": "no-store",
        "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
      } });
    }
    const artifactFile = url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/artifacts\/([^/]+)\/files\/(sha256:[0-9a-f]{64})$/);
    if (artifactFile && request.method === "GET") {
      const [, projectId, artifactId, digest] = artifactFile;
      const grant = store.projectArtifactFile(projectId, artifactId, digest);
      if (!grant) return response({ error: "artifact file was not found" }, 404);
      const path = await uploads().ensureLocal(digest);
      const file = lstatSync(path, { throwIfNoEntry: false });
      if (!file?.isFile() || file.size !== grant.size) return response({ error: "artifact file was not found" }, 404);
      const declaredMediaType = grant.mediaType && grant.mediaType !== "application/octet-stream" ? grant.mediaType : undefined;
      const namedMediaType = mediaTypeOf(grant.path ?? digest);
      const mediaType = declaredMediaType ?? (namedMediaType !== "application/octet-stream"
        ? namedMediaType
        : mediaTypeFromBytes(new Uint8Array(await Bun.file(path).slice(0, 1024).arrayBuffer())) ?? namedMediaType);
      const filename = fileDownloadName(grant.path, mediaType, `artifact-${artifactId}`);
      return new Response(Bun.file(path), { headers: {
        "content-type": mediaType, "x-content-type-options": "nosniff", "cache-control": "no-store",
        "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
      } });
    }
    const artifactMatch = url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/artifacts$/);
    if (artifactMatch && request.method === "GET") return response(store.listArtifacts(artifactMatch[1]).map(publicArtifact));
    if (artifactMatch && request.method === "POST") {
      if (principal?.scoped && !canMutate(principal, "foreman")) return response({ code: "FORBIDDEN_ROLE", message: "业务产物只能由 Machine 或厂长受控登记" }, 403);
      const body = await readJson(request);
      if (typeof body.kind !== "string" || typeof body.ref !== "string" || typeof body.summary !== "string") return response({ error: "kind, ref, and summary are required" }, 400);
      if (body.record_type !== undefined && body.record_type !== "artifact" && body.record_type !== "material") return response({ error: "record_type must be artifact or material" }, 400);
      if (body.files !== undefined && (!Array.isArray(body.files) || body.files.some((file: unknown) => !file || typeof file !== "object" || typeof (file as any).ref !== "string"))) return response({ error: "files must contain file references" }, 400);
      const project = store.getProject(artifactMatch[1]);
      if (!project) return response({ error: "project was not found" }, 404);
      if (body.schema !== undefined && body.schema !== "mao.business-record/1") return response({ error: "unsupported business record schema" }, 400);
      if (project.businessSystemId) {
        const references = [...(Array.isArray(body.inputs) ? body.inputs : []), ...(Array.isArray(body.lineage) ? body.lineage : [])];
        const invalid = store.invalidBusinessInputRefs(project.businessSystemId, references);
        if (invalid.length) return response({ error: "record references must belong to the current business system", detail: { refs: invalid } }, 400);
      }
      const safeMetadata = body.metadata && typeof body.metadata === "object" ? portableValue(body.metadata) : {};
      const safeTitle = typeof body.title === "string" ? redactText(body.title) : undefined;
      const safeDescription = typeof body.description === "string" ? redactText(body.description) : undefined;
      const safeSummary = redactText(body.summary);
      const safePurpose = typeof body.purpose === "string" ? redactText(body.purpose) : undefined;
      const safeProducer = body.producer && typeof body.producer === "object" ? portableValue(body.producer) : undefined;
      if (!isMachineProducerProof(safeProducer)) return response({ code: "MACHINE_PRODUCER_REQUIRED", message: "新业务产物必须带有 Machine 生产证明" }, 400);
      return response({ code: "MACHINE_OUTPUT_MACHINE_ONLY", message: "业务产物只能由 Machine 工具收货" }, 403);
    }
    if (url.pathname === "/api/v1/talk" && request.method === "POST") {
      const body = await readJson(request);
      const text = typeof body.body === "string" ? body.body : body.text;
      if (typeof text !== "string" || text.length === 0) return response({ error: "body is required" }, 400);
      const scope = talkScopeMetadata(body, principal, store);
      if (scope.error) return response(scope.error, scope.status);
      const metadata = { ...(scope.metadata ?? {}) };
      const appendToInboxId = typeof metadata.append_to_inbox_id === "string" ? metadata.append_to_inbox_id : undefined;
      const rejected = await checkConversationTarget(store, principal?.role === "admin" && !trustedMailbox,
        metadata.foreman_session_id, metadata.business_system_id, metadata.project_id, appendToInboxId);
      if (rejected) return rejected;
      if (appendToInboxId) {
        const appended = foreman.append(appendToInboxId, redactText(text), metadata);
        if (!appended) return response({ code: "FOREMAN_SESSION_NOT_AVAILABLE", message: "目标厂长会话当前不能附加对话" }, 409);
        return response({ ...foremanQueueState(), message: appended.message, eventCursor: store.latestEventSequence(), foremanTurn: foreman.turnState(appended.envelope) }, 202);
      }
      const improvement = improvementFromTalk(metadata);
      if (improvement) metadata.improvement_id = improvement.id;
      const { message, envelope, events: committed } = store.enqueueForemanTalk({ body: redactText(text), metadata }, true);
      for (const event of committed) events.notifyCommitted(event);
      if (improvement) events.publish("improvement.requested", { ...improvement, talk_id: message.id, foreman_inbox_id: envelope.id });
      dispatchForemanIfConfigured(envelope.id);
      if (!hasForeman() && foremanUnavailableGraceSeconds() === 0) store.ensureForemanUnavailableCard(envelope.id, 0);
      return response({ ...foremanQueueState(), message, foremanTurn: foreman.turnState(envelope) }, 201);
    }
    if (url.pathname === "/api/v1/talk" && request.method === "GET") {
      const messages = new Map<string, TalkMessage>();
      for (const message of store.legacyTalk()) messages.set(message.id, message);
      for (const message of store.listTalkMessages()) messages.set(message.id, message);
      return response([...messages.values()].sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id)));
    }
    if (url.pathname === "/api/v1/operator/signals" && request.method === "GET") {
      const requestedSystem = url.searchParams.get("business_system_id") ?? undefined;
      if (principal?.scoped && principal.role !== "admin" && requestedSystem && !canAccessSystem(principal, requestedSystem)) {
        return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该业务系统权限" }, 403);
      }
      const systems = visibleBusinessSystemIds(principal, store);
      const signals = store.listOperatorSignals(requestedSystem, Number(url.searchParams.get("limit") ?? 100))
        .filter((signal) => !systems || systems.has(signal.businessSystemId));
      return response(signals);
    }
    if (url.pathname === "/api/v1/action-requests" && request.method === "GET") {
      const requestedSystem = url.searchParams.get("business_system_id") ?? undefined;
      if (principal?.scoped && principal.role !== "admin" && requestedSystem && !canAccessSystem(principal, requestedSystem)) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该业务系统权限" }, 403);
      const systems = visibleBusinessSystemIds(principal, store);
      const items = store.listActionRequests().filter((item) => {
        const systemId = typeof item.payload.businessSystemId === "string" ? item.payload.businessSystemId : undefined;
        return (!requestedSystem || systemId === requestedSystem) && (!systems || !systemId || systems.has(systemId));
      });
      return response(items);
    }
    const optionsPath = url.pathname.match(/^\/api\/v1\/human-actions\/([^/]+)\/credential-options$/);
    if (optionsPath && request.method === "GET") {
      if (principal?.role !== "admin" || foremanMailboxRequests.has(request)) return response({ code: "FORBIDDEN_ROLE" }, 403);
      const card = store.listHumanActionCards(500).find(item => item.id === decodeURIComponent(optionsPath[1]));
      if (!card || card.kind !== "harness_credential") return response({ error: "凭据卡不存在" }, 404);
      return response(await harnessCredentialOptions(card, store, storage.secret));
    }
    const humanActionEvidencePath = url.pathname.match(/^\/api\/v1\/human-actions\/([^/]+)\/evidence$/);
    if (humanActionEvidencePath && request.method === "GET") {
      const card = store.listHumanActionCards(500, undefined, undefined, principal?.role !== "admin").find((item) => item.id === humanActionEvidencePath[1]);
      if (!card) return response({ error: "human action card was not found" }, 404);
      if (principal?.scoped && card.businessSystemId && !canAccessSystem(principal, card.businessSystemId)) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该人工事项权限" }, 403);
      const unitRunId = typeof card.payload.unit_run_id === "string" ? card.payload.unit_run_id : undefined;
      const actionRequests = store.listActionRequests().filter((item) => item.correlationId === card.correlationId || item.foremanInboxId === card.sourceRef || item.unitRunId === unitRunId);
      const receipts = actionRequests.map((item) => store.getActionReceipt(item.id)).filter((item): item is NonNullable<typeof item> => Boolean(item));
      const validatorRuns = store.db.query("SELECT id,validator_id,request_id,card_id,status,verification_digest,reason,created_at,updated_at FROM validator_runs WHERE card_id=? ORDER BY created_at,id").all(card.id).map((row: any) => ({ id: row.id, validatorId: row.validator_id, requestId: row.request_id, cardId: row.card_id, status: row.status, verificationDigest: row.verification_digest ?? undefined, reason: row.reason ?? undefined, createdAt: row.created_at, updatedAt: row.updated_at }));
      const events = store.recentEvents(500).filter((event) => {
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
    const humanActionPath = url.pathname.match(/^\/api\/v1\/human-actions(?:\/([^/]+)\/(claim|answer|cancel))?$/);
    if (humanActionPath && request.method === "GET" && !humanActionPath[1]) {
      const scope = webReadScope(url, principal, store);
      if (scope instanceof Response) return scope;
      const systems = visibleBusinessSystemIds(principal, store);
      return response(store.listHumanActionCards(Number(url.searchParams.get("limit") ?? 100), scope.systemId, scope.projectId, principal?.role !== "admin")
        .filter((card) => !systems || !card.businessSystemId || systems.has(card.businessSystemId)));
    }
    if (humanActionPath && request.method === "POST" && humanActionPath[1]) {
      const card = store.listHumanActionCards(500, undefined, undefined, principal?.role !== "admin").find((item) => item.id === humanActionPath[1]);
      if (!card) return response({ error: "human action card was not found" }, 404);
      const uploadCard = isProjectUploadCard(card);
      if (uploadCard ? !canManageProjectUpload(card, foremanMailboxRequests.has(request), principal)
        : principal?.scoped && card.businessSystemId && !canAccessSystem(principal, card.businessSystemId)) {
        return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该人工事项权限" }, 403);
      }
      if (card.kind === "harness_credential" && (principal?.role !== "admin" || foremanMailboxRequests.has(request))) {
        return response({ code: "FORBIDDEN_ROLE", message: "只有管理员可以处理 Harness 凭据" }, 403);
      }
      const action = humanActionPath[2];
      const upload = uploadCard && action === "answer"
        ? await readProjectUploadAnswer(request, card, store.timestamp(), storage.blob, response) : undefined;
      if (upload instanceof Response) return upload;
      const input = upload ?? await readJson(request);
      const constitutionCard = card.kind === "constitution_proposal";
      if (constitutionCard && (principal?.role !== "admin" || !authenticatedConstitutionAdministrator(request) || foremanMailboxRequests.has(request))) {
        return response({ code: "CONSTITUTION_HUMAN_REQUIRED" }, 403);
      }
      const by = constitutionCard ? managementActor(request, "admin") : typeof input.by === "string" && input.by.trim() ? input.by.trim() : "human";
      if (action === "claim") {
        const claimed = store.claimHumanActionCard(card.id, by);
        if (claimed) events.publish("human-action.updated", { id: claimed.id, kind: claimed.kind, status: claimed.status, businessSystemId: claimed.businessSystemId, projectId: claimed.projectId });
        return claimed?.status === "claimed" ? response(claimed) : response({ error: "human action card is no longer open" }, 409);
      }
      if (action === "cancel") {
        if (card.kind === "browser_authorization") {
          if (principal?.role !== "admin" || !card.projectId || !card.sourceRef || !canAccessProject(principal,store,card.projectId)) {
            return response({code:"FORBIDDEN_SCOPE",message:"当前凭据没有取消此浏览器授权的权限"},403);
          }
          const result = await browserWorkbench.auth.cancel(card.sourceRef,card.projectId,by,card.id);
          return result === "cancelled" ? response(store.listHumanActionCards(500).find(item => item.id === card.id))
            : response({error:"human action card could not be cancelled"},result === "denied" ? 403 : 409);
        }
        const cancelled = store.cancelHumanActionCard(card.id, by);
        if (cancelled) events.publish("human-action.updated", { id: cancelled.id, kind: cancelled.kind, status: cancelled.status, businessSystemId: cancelled.businessSystemId, projectId: cancelled.projectId });
        return cancelled ? response(cancelled) : response({ error: "human action card could not be cancelled" }, 409);
      }
      if (action === "answer") {
        const token = typeof input.claim_token === "string" ? input.claim_token : "";
        if (constitutionCard) {
          try {
            const result = store.db.transaction(() => {
              const currentCard = store.listHumanActionCards(500).find(item => item.id === card.id);
              if (!currentCard) throw new FactoryError("CONSTITUTION_SIGNOFF_INVALID", "签批卡已失效");
              const decision = constitutionSignoff(currentCard, token, input.answer, by, store.timestamp());
              if (decision.replay) return { card: currentCard, events: [] };
              const answered = decision.answer.action === "defer" ? store.deferHumanActionCard(card.id, token, by)
                : store.answerHumanActionCard(card.id, token, decision.answer, by);
              if (!answered) throw new FactoryError("CONSTITUTION_SIGNOFF_INVALID", "签批卡已失效");
              const changes = [store.appendEvent("human-action.updated", { id: card.id, kind: card.kind, status: answered.status })];
              if (decision.revision) {
                const legacy = store.getPlatformRecord(constitutionActiveKey);
                if (legacy && !store.getPlatformRecord(constitutionLegacyKey)) store.setPlatformRecord(constitutionLegacyKey, legacy);
                changes.push(store.appendEvent("constitution.updated", { id: card.id, by, digest: decision.revision.digest, version: decision.revision.version, rules: decision.check!.rules, limits: decision.check!.limits }));
              } else if (decision.answer.action === "reject") changes.push(store.appendEvent("constitution.proposal.rejected", { id: card.id, by }));
              return { card: answered, events: changes };
            }).immediate();
            for (const event of result.events) events.notifyCommitted(event);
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
          if (card.kind === "secret_request" && !await sameSecretAnswer(store,card,input.answer))
            return response({error:"该申请已有不同的提交"},409);
          return response(card);
        }
        if ((card.kind === "capability_resolution" || card.kind === "harness_credential") && (card.status !== "claimed" || card.claimToken !== token
          || card.expiresAt && card.expiresAt <= store.timestamp() || card.claimExpiresAt && card.claimExpiresAt <= store.timestamp())) {
          return response({ error: "human action card claim is invalid or expired" }, 409);
        }
        let safeAnswer: Record<string, unknown>;
        try { safeAnswer = upload?.answer ?? validateHumanActionAnswer(card, input.answer); }
        catch (error) { return response({ code: error instanceof Error ? error.message : "HUMAN_ACTION_ANSWER_INVALID", message: "人工事项回答格式无效" }, 400); }
        if (safeAnswer.action === "defer" || card.kind === "foreman_unavailable" && safeAnswer.action === "acknowledge") {
          const deferred = store.deferHumanActionCard(card.id, token, by);
          if (!deferred) return response({ error: "human action card claim is invalid or expired" }, 409);
          events.publish("human-action.updated", { id: deferred.id, kind: deferred.kind, status: deferred.status, businessSystemId: deferred.businessSystemId, projectId: deferred.projectId });
          return response(deferred);
        }
        if (card.kind === "foreman_question") {
          const result = store.answerForemanQuestion(card.id, token, safeAnswer, by);
          if (!result) return response({ error: "问题领取已失效或原厂长会话当前无法继续" }, 409);
          for (const event of result.events) events.notifyCommitted(event);
          if (result.operatorRunId && options.dispatchWork !== false) dispatchOperatorRun(result.operatorRunId);
          if (result.dispatchId && options.dispatchWork !== false) runInBackground(foreman.dispatchRetry(result.dispatchId));
          return response(result.card);
        }
        if (card.kind === "foreman_failed" && (safeAnswer.action === "retry" || safeAnswer.action === "recover_session")) {
          if (!card.sourceRef) return response({ error: "Foreman 轮次缺少可重试引用" }, 409);
          const retry=await retryFailedTurn(store,(await management.start()).ledger,{card,token,answer:safeAnswer,by});
          if(!retry)return response({error:"Foreman 轮次当前无法重试，请刷新后查看最新状态"},409);
          for(const event of retry.events)events.notifyCommitted(event);
          if(!retry.replay && options.dispatchWork!==false)runInBackground(foreman.dispatchRetry(card.sourceRef));
          return response(retry.card);
        }
        if (card.kind === "secret_request") {
          const requestId = typeof card.payload.request_id === "string" ? card.payload.request_id : "";
          const value = input.answer && typeof input.answer === "object" && typeof (input.answer as any).value === "string" ? (input.answer as any).value : "";
          const requestRecord = store.getSecretRequest(requestId);
          if (!requestRecord || (requestRecord.status !== "requested" && requestRecord.status !== "available") || (requestRecord.status === "requested" && !value)) return response({ error: "secret request is no longer available" }, 409);
          if(principal?.scoped&&!canAccessProject(principal,store,requestRecord.projectId))return response({code:"FORBIDDEN_SCOPE"},403);
          const denied=deploymentSecretDenied(requestRecord.vaultRef);
          if(denied)return denied;
          return finishSecret(await submitProjectSecret(store,(await management.start()).ledger,storage.secret,
            requestRecord,value,{card,token,by,answer:safeAnswer}));
        }
        if (card.kind === "capability_resolution") {
          try {
            const result = store.answerCapabilityCard(card.id, token, safeAnswer, by);
            if (!result) return response({ error: "capability card claim is invalid or expired" }, 409);
            for (const runId of result.runIds) dispatchOperatorRun(runId);
            const answered = result.card;
            events.publish("human-action.updated", { id: answered.id, kind: answered.kind, status: answered.status, businessSystemId: answered.businessSystemId, projectId: answered.projectId });
            return response(answered);
          } catch (error) {
            return response({ code: error instanceof Error ? error.message : "CAPABILITY_RESOLUTION_FAILED", message: "能力处理未应用" }, 409);
          }
        }
        const credential = card.kind === "harness_credential"
          ? await prepareHarnessCredential(card, safeAnswer, input.answer, store, storage.secret) : undefined;
        if (credential && "error" in credential) return response({ error: credential.error }, credential.unavailable ? 503 : 400);
        const answered = !credential ? store.answerHumanActionCard(card.id, token, safeAnswer, by) : store.db.transaction(() => {
          const result = store.answerHumanActionCard(card.id, token, safeAnswer, by, { requireClaim: true });
          if (!result) return;
          const { id, role, runtime, grant } = credential;
          if (grant) {
            store.setPlatformRecord(operatorCredentialKey(grant.profileId), grant);
          } else {
            const existing = store.listHarnessProfiles(false).find(item => item.id === id);
            store.saveHarnessProfile({
              mode: "session", executionMode: harnessScope(runtime) === "local" ? "native_host" : "trusted_container",
              interfaceType: harnessInterfaceForRuntime(runtime), ...existing, id, role, runtime,
              model: credential.model || existing?.model || "default", baseUrl: credential.baseUrl ?? existing?.baseUrl ?? "",
              secretRef: credential.ref, verification: { state: "pending", checkedAt: store.timestamp() },
            });
            if (role === "operator") store.clearOperatorCredentialDelegation(id);
          }
          return result;
        }).immediate();
        if (!answered) return response({ error: "human action card claim is invalid or expired" }, 409);
        if (credential) {
          if (credential.grant) events.publish("business-unit.credential.active", credential.grant);
          else events.publish("harness.profile.saved", { id: credential.id, runtime: credential.runtime, role: credential.role });
          recoverQueuedWork();
          if (card.sourceRef) runInBackground(foreman.dispatch(card.sourceRef));
        }
        if (card.kind === "foreman_unavailable" && safeAnswer.action === "configure" && card.sourceRef) runInBackground(foreman.dispatch(card.sourceRef));
        if (card.kind === "constitution_request" && safeAnswer.action === "submit") events.publish("constitution.request.submitted", { id: card.id, correlationId: card.correlationId, option: safeAnswer.option, comment: safeAnswer.comment, status: answered.status });
        events.publish("human-action.updated", { id: answered.id, kind: answered.kind, status: answered.status, businessSystemId: answered.businessSystemId, projectId: answered.projectId });
        return response(answered);
      }
    }
    if (url.pathname === "/api/v1/talk/reply" && request.method === "POST") {
      const body = await readJson(request);
      const text = typeof body.text === "string" ? body.text : body.body;
      if (typeof text !== "string" || text.length === 0 || typeof body.turn_id !== "string") return response({ error: "text and turn_id are required" }, 400);
      const envelope = store.getForemanMessage(body.turn_id);
      if (envelope && store.talkMessageMetadata(envelope.messageId).foreman_session_id) return conversationUnavailable();
      if (principal?.scoped && (!envelope || !talkEnvelopeVisible(principal, store, envelope))) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该厂长轮次权限" }, 403);
      const message = store.addTalkMessage({ role: "foreman", body: redactText(text), metadata: { turn_id: body.turn_id, by: typeof body.by === "string" ? body.by : "foreman" } });
      events.publish("talk.foreman.replied", message);
      return response({ state: "accepted", message }, 201);
    }
    if (url.pathname === "/api/v1/foreman/inbox" && request.method === "GET") {
      const limit = Number(url.searchParams.get("limit") ?? 50);
      return response(store.listForemanInbox(limit));
    }
    const foremanAck = url.pathname.match(/^\/api\/v1\/foreman\/inbox\/([^/]+)\/(claim|done)$/);
    if (foremanAck && request.method === "POST") {
      const current = store.getForemanMessage(foremanAck[1]);
      if (!current) return response({ error: "foreman message was not found" }, 404);
      if (store.talkMessageMetadata(current.messageId).foreman_session_id) return conversationUnavailable();
      if (principal?.scoped && !talkEnvelopeVisible(principal, store, current)) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该厂长轮次权限" }, 403);
      const envelope = foremanAck[2] === "claim" ? store.claimForemanMessage(foremanAck[1]) : store.completeForemanMessage(foremanAck[1]);
      if (!envelope) {
        if (foremanAck[2] === "done") {
          return response({ error: "厂长轮次已结束", foremanTurn: foreman.turnState(current) }, 409);
        }
        return response({ error: "foreman message was not found" }, 404);
      }
      if (foremanAck[2] === "done" && envelope.status !== "done") {
        return response({ error: "厂长轮次已结束", foremanTurn: foreman.turnState(envelope) }, 409);
      }
      events.publish(`foreman.message.${foremanAck[2]}`, { ...envelope, cancellable: foreman.turnState(envelope).cancellable });
      return response(envelope, 200);
    }
    if (url.pathname === "/api/v1/foreman/plan-mode" && request.method === "PATCH") {
      const input = await readJson(request);
      if (typeof input.enabled !== "boolean") return response({ error: "enabled must be a boolean" }, 400);
      store.setForemanPlanMode(input.enabled, (event) => events.notifyCommitted(event));
      return response({ enabled: input.enabled });
    }
    const foremanContinue = url.pathname.match(/^\/api\/web\/foreman\/inbox\/([^/]+)\/continue$/);
    const cancelledRetry = url.pathname.match(/^\/api\/web\/foreman\/cancelled\/([^/]+)\/retry$/);
    if ((foremanContinue && request.method === "POST")
      || ((url.pathname === "/api/web/foreman/cancelled" || url.pathname === "/api/web/foreman/history") && request.method === "GET")
      || (cancelledRetry && request.method === "POST")) {
      const mayRetry = !principal?.scoped || canMutate(principal, "foreman");
      if ((foremanContinue || cancelledRetry) && !mayRetry) return response({ code: "FORBIDDEN_ROLE", error: "当前凭据没有厂长控制权限" }, 403);
      const scope = webReadScope(url, principal, store);
      if (scope instanceof Response) return scope;
      const systems = visibleBusinessSystemIds(principal, store);
      const visible = (message: TalkMessage) => talkMetadataVisible(store, message.metadata, principal, systems, scope);
      if (foremanContinue) {
        let inboxId: string;
        try { inboxId = decodeURIComponent(foremanContinue[1]); } catch { return response({ code: "FOREMAN_TURN_NOT_FOUND", error: "厂长轮次不存在" }, 404); }
        const original = inboxId && store.getForemanMessage(inboxId);
        const source = original && cancelledSource(store.db.query<CancelledSourceRow>(cancelledForemanMessage).get(original.messageId));
        if (!original || !source) return response({ code: "FOREMAN_TURN_NOT_FOUND", error: "厂长轮次不存在" }, 404);
        if (!visible(source)) return response({ code: "FORBIDDEN_SCOPE", error: "当前凭据没有该轮次权限" }, 403);
        if (original.status !== "failed") return response({ code: "FOREMAN_SESSION_NOT_FAILED", error: "只有失败的厂长会话可以继续" }, 409);
        const continued = store.retryForemanMessage(inboxId, "human", "continue");
        if (!continued) return response({ code: "FOREMAN_SESSION_NOT_FAILED", error: "该厂长会话当前无法继续，请刷新后查看最新状态" }, 409);
        dispatchForemanIfConfigured(continued.id);
        const [message] = await projectForemanTalkSources(store.db, [source]);
        return response({ foremanTurn: foreman.turnState(continued), message }, 202);
      }
      if (cancelledRetry) {
        let inboxId: string;
        try { inboxId = decodeURIComponent(cancelledRetry[1]); } catch { return response({ code: "FOREMAN_TURN_NOT_FOUND", error: "厂长轮次不存在" }, 404); }
        const original = inboxId && store.getForemanMessage(inboxId);
        const source = original && cancelledSource(store.db.query<CancelledSourceRow>(cancelledForemanMessage).get(original.messageId));
        if (!inboxId || !source) return response({ code: "FOREMAN_TURN_NOT_FOUND", error: "厂长轮次不存在" }, 404);
        if (!visible(source)) return response({ code: "FORBIDDEN_SCOPE", error: "当前凭据没有该轮次权限" }, 403);
        const result = store.retryCancelledForemanTurn(inboxId);
        if (!("envelope" in result)) return response({ code: result.code, error: result.error }, 409);
        for (const event of result.events) events.notifyCommitted(event);
        if (result.envelope.status === "queued") dispatchForemanIfConfigured(result.envelope.id);
        const [message] = await projectForemanTalkSources(store.db, [result.message]);
        return response({ foremanTurn: foreman.turnState(result.envelope), message, duplicate: result.duplicate }, result.duplicate ? 200 : 202);
      }
      const cursor = readCancelledCursor(url.searchParams.get("cursor"));
      if (cursor === null) return response({ code: "INVALID_CURSOR", error: "分页游标无效" }, 400);
      if (url.pathname === "/api/web/foreman/history") {
        return response(await foremanHistoryPage(store, Number(url.searchParams.get("limit") ?? 30), cursor, visible, mayRetry,
          readPlatformSettings().autonomy.foremanPatrolEnabled, turn => foreman.turnState(turn)));
      }
      return response(await cancelledForemanPage(store.db, store.clock.now(), Number(url.searchParams.get("limit") ?? 30), cursor,
        visible, (inboxId) => store.getForemanMessage(inboxId), (inboxId) => Boolean(store.getPlatformRecord(cancelledRetryKey(inboxId))?.value.inboxId),
        mayRetry, readPlatformSettings().autonomy.foremanPatrolEnabled));
    }
    const planRoute = url.pathname.match(/^\/api\/v1\/foreman\/inbox\/([^/]+)\/plan(\/execute)?$/);
    if (planRoute && ((!planRoute[2] && request.method === "GET") || (planRoute[2] && request.method === "POST"))) {
      const inboxId = planRoute[1];
      const envelope = store.getForemanMessage(inboxId);
      if (!envelope) return response({ error: "厂长轮次不存在" }, 404);
      if (principal?.scoped && !talkEnvelopeVisible(principal, store, envelope)) return response({ error: "当前凭据没有该轮次权限" }, 403);
      if (!planRoute[2]) return response({ plan: store.getForemanPlan(inboxId) ?? null });
      const input = await readJson(request);
      if (typeof input.version !== "number" || !Number.isSafeInteger(input.version) || input.version < 1) return response({ error: "计划版本无效" }, 400);
      const result = store.executeForemanPlan(inboxId, input.version);
      if (result.code !== 200) return response({ error: result.code === 404 ? "计划不存在" : "计划尚未定稿或版本已更新" }, result.code);
      for (const event of result.events) events.notifyCommitted(event);
      if (result.queued) dispatchForemanIfConfigured(result.queued.envelope.id);
      const executionEnvelope = result.queued?.envelope
        ?? store.getForemanMessage(result.plan.executionInboxId ?? inboxId);
      return response({ plan: result.plan, enabled: result.enabled, message: result.queued?.message,
        ...(executionEnvelope ? { foremanTurn: foreman.turnState(executionEnvelope) } : {}) });
    }
    const foremanCancel = url.pathname.match(/^\/api\/v1\/foreman\/inbox\/([^/]+)\/cancel$/);
    if (foremanCancel && request.method === "POST") {
      const current = store.getForemanMessage(foremanCancel[1]);
      if (!current) return response({ error: "厂长轮次不存在" }, 404);
      if (principal?.scoped && !talkEnvelopeVisible(principal, store, current)) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该厂长轮次权限" }, 403);
      const { cancelled, foremanTurn } = foreman.cancel(foremanCancel[1]);
      if (!foremanTurn) return response({ error: "厂长轮次不存在" }, 404);
      if (cancelled) {
        const source = cancelledSource(store.db.query<CancelledSourceRow>(cancelledForemanMessage).get(current.messageId));
        const retry = source ? await cancelledRetryInfo(store.db, current.id, source,
          id => Boolean(store.getPlatformRecord(cancelledRetryKey(id))?.value.inboxId), !principal?.scoped || canMutate(principal, "foreman"),
          readPlatformSettings().autonomy.foremanPatrolEnabled) : { retryAvailable: false, retryReason: "找不到原厂长消息" };
        return response({ foremanTurn, ...retry });
      }
      const error = foremanTurn.status === "claimed" && !foremanTurn.cancellable ? "厂长轮次由另一个进程领取" : "厂长轮次状态已改变";
      return response({ error, foremanTurn }, 409);
    }
    const foremanPause = url.pathname.match(/^\/api\/v1\/foreman\/inbox\/([^/]+)\/(pause|resume)$/);
    if (foremanPause && request.method === "POST") {
      const current = store.getForemanMessage(foremanPause[1]);
      if (!current) return response({ error: "厂长轮次不存在" }, 404);
      if (principal?.scoped && !talkEnvelopeVisible(principal, store, current)) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该厂长轮次权限" }, 403);
      if (foremanPause[2] === "pause") {
        const result = foreman.pause(foremanPause[1]);
        if (!result.foremanTurn) return response({ error: "厂长轮次不存在" }, 404);
        return result.paused ? response({ foremanTurn: result.foremanTurn }) : response({ error: "厂长轮次状态已改变", foremanTurn: result.foremanTurn }, 409);
      }
      const resumed = foreman.resume(foremanPause[1]);
      return resumed ? response({ foremanTurn: resumed }) : response({ error: "厂长轮次不存在或不可继续" }, 409);
    }
    const foremanDispatch = url.pathname.match(/^\/api\/v1\/foreman\/inbox\/([^/]+)\/dispatch$/);
    if (foremanDispatch && request.method === "POST") {
      const current = store.getForemanMessage(foremanDispatch[1]);
      if (!current) return response({ error: "厂长轮次不存在" }, 404);
      if (principal?.scoped && !talkEnvelopeVisible(principal, store, current)) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该厂长轮次权限" }, 403);
      runInBackground(foreman.dispatch(foremanDispatch[1]));
      return response({ state: "dispatching", inbox_id: foremanDispatch[1] }, 202);
    }
    if (url.pathname === "/api/v1/secrets/requests" && request.method === "POST") {
      if (principal?.scoped && !canMutate(principal, "foreman")) return response({ code: "FORBIDDEN_ROLE", message: "项目密钥人工卡由厂长发起" }, 403);
      const body = await readJson(request);
      if (typeof body.project_id !== "string" || !projectCredentialName(body.name)) return response({ error: "project_id and a valid credential name are required" }, 400);
      if (!store.getProject(body.project_id)) return response({ error: "project was not found" }, 404);
      if (principal?.scoped && !canAccessProject(principal, store, body.project_id)) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该项目权限" }, 403);
      const requestRecord = store.createSecretRequest({ projectId: body.project_id, name: body.name, vaultRef: `vault://secret/${store.uuid()}`, metadata: { purpose: typeof body.purpose === "string" ? redactText(body.purpose) : undefined, scope: typeof body.scope === "string" ? redactText(body.scope) : undefined } });
      const { vaultRef: _vaultRef, ...visible } = requestRecord;
      events.publish("secret.requested", visible);
      return response({ request_id: requestRecord.id, state: requestRecord.status, request: visible }, 201);
    }
    const secretActionMatch = url.pathname.match(/^\/api\/v1\/secrets\/requests\/([^/]+)\/(deny|revoke|rotate|audit)$/);
    if (secretActionMatch && request.method === "GET" && secretActionMatch[2] === "audit") {
      const record = store.getSecretRequest(secretActionMatch[1]);
      if (record && principal?.scoped && !canAccessProject(principal, store, record.projectId)) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该项目权限" }, 403);
      return record ? response(store.listSecretAudit(record.id)) : response({ error: "secret request was not found" }, 404);
    }
    if (secretActionMatch && request.method === "POST" && secretActionMatch[2] !== "audit") {
      if (principal?.scoped && !canMutate(principal, "foreman")) return response({ code: "FORBIDDEN_ROLE", message: "只有厂长或管理员可以治理项目密钥" }, 403);
      const record = store.getSecretRequest(secretActionMatch[1]);
      if (!record) return response({ error: "secret request was not found" }, 404);
      if (principal?.scoped && !canAccessProject(principal, store, record.projectId)) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该项目权限" }, 403);
      const namespaceDenied = deploymentSecretDenied(record.vaultRef);
      if (namespaceDenied) return namespaceDenied;
      if (secretActionMatch[2] === "rotate") {
        if (record.status === "revoked") return response({ error: "secret request is already revoked" }, 409);
        const rotated = store.revokeProjectSecret(record, true);
        if (!rotated) return response({ error: "secret request changed while rotating" }, 409);
        if (!store.hasProjectSecretReference(record.vaultRef, record.id)) await storage.secret.delete(record.vaultRef);
        events.publish("secret.rotated", { id: rotated.id, projectId: rotated.projectId, name: rotated.name, status: rotated.status });
        return response({ request_id: rotated.id, state: rotated.status }, 201);
      }
      const status = secretActionMatch[2] === "deny" ? "denied" : "revoked";
      const updated = status === "revoked" ? store.revokeProjectSecret(record) : store.setSecretStatus(record.id, status, "user");
      if (!updated) return response({ error: "secret request changed while updating its status" }, 409);
      if (status === "revoked" && !store.hasProjectSecretReference(record.vaultRef, record.id)) await storage.secret.delete(record.vaultRef);
      events.publish(`secret.${status}`, { id: record.id, projectId: record.projectId, name: record.name, status: updated.status });
      return response({ request_id: record.id, state: updated.status }, 200);
    }
    const secretValueMatch = url.pathname.match(/^\/api\/v1\/secrets\/requests\/([^/]+)\/value$/);
    if (secretValueMatch && request.method === "PUT") {
      if (principal?.scoped && !canMutate(principal, "foreman")) return response({ code: "FORBIDDEN_ROLE", message: "只有厂长或管理员可以更新项目密钥" }, 403);
      const record = store.getSecretRequest(decodeURIComponent(secretValueMatch[1]));
      if (!record) return response({ error: "secret request was not found" }, 404);
      if (principal?.scoped && !canAccessProject(principal, store, record.projectId)) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该项目权限" }, 403);
      const namespaceDenied = deploymentSecretDenied(record.vaultRef);
      if (namespaceDenied) return namespaceDenied;
      if (record.metadata.kind === "source-tool") return response({ error: "source-tool resources do not accept values" }, 400);
      if (record.status !== "available") return response({ error: `secret request is ${record.status}` }, 409);
      const { value } = await readJson(request);
      if (typeof value !== "string" || !value) return response({ error: "value is required" }, 400);
      const stagedRef = `vault://secret/${store.uuid()}`;
      const replacement = await replaceProjectSecret({
        vault: storage.secret, name: record.name, value, stagedRef,
        recordValidation: ({ validatorId, ok, verificationDigest, code }) => store.recordSecretValidatorRun({ requestId: record.id, validatorId, status: ok ? "passed" : "failed", verificationDigest, reason: code }),
        commit: () => store.replaceAvailableSecret(record, stagedRef),
      });
      if (replacement.status === "invalid") return response({ code: "SECRET_VALIDATION_FAILED", validator: replacement.validation.validatorId, reason: replacement.validation.code }, 422);
      if (replacement.status === "conflict") return response({ error: "secret request changed while writing" }, 409);
      if (replacement.status !== "saved") return response({ error: "secret update failed" }, 503);
      const { restarted, event } = replacement.result;
      events.notifyCommitted(event);
      await operator.stopUnitsForSecretUpdate(restarted);
      if (ownedProjectSecretRef(record.vaultRef) && !store.hasProjectSecretReference(record.vaultRef)) await storage.secret.delete(record.vaultRef).catch(() => undefined);
      return response({ request_id: record.id, state: "available", restarted_units: restarted.length });
    }
    const resourceReadyMatch = url.pathname.match(/^\/api\/v1\/secrets\/requests\/([^/]+)\/ready$/);
    if (resourceReadyMatch && request.method === "POST") {
      if (principal?.scoped && !canMutate(principal, "foreman")) return response({ code: "FORBIDDEN_ROLE", message: "只有厂长或管理员可以标记项目资源已准备" }, 403);
      const requestRecord = store.getSecretRequest(resourceReadyMatch[1]);
      if (!requestRecord) return response({ error: "resource request was not found" }, 404);
      if (request.headers.has("content-type")) {
        const body = await readJson(request);
        if (body.project_id !== undefined && body.project_id !== requestRecord.projectId) {
          return response({ error: "resource request was not found" }, 404);
        }
      }
      if (principal?.scoped && !canAccessProject(principal, store, requestRecord.projectId)) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该项目权限" }, 403);
      const namespaceDenied = deploymentSecretDenied(requestRecord.vaultRef);
      if (namespaceDenied) return namespaceDenied;
      if (requestRecord.metadata.kind !== "source-tool") return response({ error: "only source-tool resources can be marked ready" }, 400);
      if (requestRecord.status !== "requested") return response({ error: `resource request is ${requestRecord.status}` }, 409);
      const { runIds, event } = store.db.transaction(() => {
        const available = store.markSecretAvailable(requestRecord.id);
        if (!available) throw new Error("resource request changed while writing");
        const runIds = store.resumeResourceRuns(requestRecord.id);
        const event = store.appendEvent("source.tool.available", {
          id: requestRecord.id, projectId: requestRecord.projectId, name: requestRecord.name,
          tool: requestRecord.metadata.tool, status: available.status,
        });
        return { runIds, event };
      }).immediate();
      events.notifyCommitted(event);
      for (const runId of runIds) dispatchOperatorRun(runId);
      return response({ request_id: requestRecord.id, state: "available" }, 200);
    }
    if (secretValueMatch && request.method === "POST") {
      if (principal?.scoped && !canMutate(principal, "foreman")) return response({ code: "FORBIDDEN_ROLE", message: "只有厂长或管理员可以写入项目密钥" }, 403);
      const requestRecord = store.getSecretRequest(secretValueMatch[1]);
      if (!requestRecord) return response({ error: "secret request was not found" }, 404);
      if (principal?.scoped && !canAccessProject(principal, store, requestRecord.projectId)) return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有该项目权限" }, 403);
      const namespaceDenied = deploymentSecretDenied(requestRecord.vaultRef);
      if (namespaceDenied) return namespaceDenied;
      const body = await readJson(request);
      if (typeof body.value !== "string" || body.value.length === 0) return response({ error: "value is required" }, 400);
      if (requestRecord.status !== "requested") return response({ error: `secret request is ${requestRecord.status}` }, 409);
      return finishSecret(await submitProjectSecret(store,(await management.start()).ledger,storage.secret,requestRecord,body.value));
    }
    // The existing web client uses these read-only projections while it migrates to v1.
    if (url.pathname === "/api/web/talk" && request.method === "GET") {
      const requested = Number(url.searchParams.get("limit") ?? 80);
      const limit = Number.isFinite(requested) ? Math.max(1, Math.min(1000, Math.trunc(requested))) : 80;
      const filter = webReadScope(url, principal, store);
      if (filter instanceof Response) return filter;
      const systems = visibleBusinessSystemIds(principal, store);
      const talk = scopedTalkMessages(store, limit, principal, systems, filter);
      const completeTalk = await restoreForemanTalkSources(store.db, talk,
        ({ metadata }) => talkMetadataVisible(store, metadata, principal, systems, filter), false);
      return response(await projectForemanTalkSources(store.db, completeTalk));
    }
    if (url.pathname === "/api/web/logs" && request.method === "GET") {
      const requested = Number(url.searchParams.get("limit") ?? 100);
      const limit = Number.isSafeInteger(requested) ? Math.max(1, Math.min(1000, requested)) : 100;
      const since = url.searchParams.get("since");
      if (since !== null && (!/^\d+$/.test(since) || Number(since) > Number.MAX_SAFE_INTEGER)) return response({ code: "INVALID_CURSOR", message: "日志游标无效" }, 400);
      const filter = webReadScope(url, principal, store);
      if (filter instanceof Response) return filter;
      return response(webLogs(store, limit, since === null ? undefined : Number(since), webLogVisibility(store, principal, filter)));
    }
    if (url.pathname === "/api/web/graph" && request.method === "GET") {
      const scope = url.searchParams.get("scope") ?? "factory";
      const workarea = url.searchParams.get("workarea");
      if (scope !== "factory" && scope !== "workarea") return response({ code: "INVALID_GRAPH_SCOPE", message: "scope 必须是 factory 或 workarea" }, 400);
      if (scope === "factory" && workarea) return response({ code: "INVALID_GRAPH_SCOPE", message: "factory 图不能指定 workarea" }, 400);
      if (scope === "workarea" && !workarea) return response({ code: "WORKAREA_REQUIRED", message: "workarea 图需要业务系统标识" }, 400);
      if (scope === "workarea") {
        const businessSystem = store.getBusinessSystem(workarea!);
        if (businessSystem) {
          const architecture = readBusinessArchitecture(businessSystem);
          if (!architecture) return response(graphProjection(store, scope, workarea));
          const units = store.listBusinessUnits(businessSystem.id);
          const validation = validateBusinessArchitecture(architecture, units);
          const graph = graphProjection(store, scope, workarea, { units, architecture, validation });
          const productionView = await webProductionView(store.db, architecture, units, validation);
          return response({ ...graph, metadata: { ...("metadata" in graph && graph.metadata), productionView } });
        }
        if (await isRecycled(store.db, workarea!)) return response({ code: "WORKAREA_NOT_FOUND" }, 404);
        const registryGraph = await registryWorkareaProjection(store, storageRoot, workarea!);
        return registryGraph ? response(registryGraph) : response({ code: "WORKAREA_NOT_FOUND", message: "生产单元不存在" }, 404);
      }
      const systems = visibleBusinessSystemIds(principal, store);
      return response(systems ? scopedFactoryGraph(businessFactoryGraphProjection(store, principal), systems) : await factoryGraphProjection(store, storageRoot));
    }
    if (url.pathname === "/api/web/mentions" && request.method === "GET") {
      const filter = webReadScope(url, principal, store);
      if (filter instanceof Response) return filter;
      const scope = url.searchParams.get("scope") ?? "factory";
      const workarea = url.searchParams.get("workarea");
      if (scope !== "factory" && scope !== "workarea") return response({ code: "INVALID_MENTION_SCOPE", message: "scope 必须是 factory 或 workarea" }, 400);
      if (scope === "workarea" && !workarea) return response({ code: "WORKAREA_REQUIRED", message: "workarea 引用需要业务系统标识" }, 400);
      const graph = scope === "workarea"
        ? (store.getBusinessSystem(workarea!) ? graphProjection(store, scope, workarea) : await registryWorkareaProjection(store, storageRoot, workarea!))
        : (visibleBusinessSystemIds(principal, store) ? scopedFactoryGraph(graphProjection(store, "factory", null), visibleBusinessSystemIds(principal, store)!) : await factoryGraphProjection(store, storageRoot));
      if (!graph) return response({ code: "WORKAREA_NOT_FOUND", message: "生产单元不存在" }, 404);
      const projects = webProjectIds(store, principal, visibleBusinessSystemIds(principal, store), filter);
      const assetPage = scopedAssets(store, 100, projects);
      return response(buildWebMentionTree({ graph, assets: assetPage, logs: webLogs(store, 50, undefined, webLogVisibility(store, principal, filter)), query: url.searchParams.get("q") ?? "" }));
    }
    if (url.pathname === "/api/web/constitution" && request.method === "GET") {
      return response(await constitutionProjection(storageRoot, store));
    }
    const constitutionInbox = foremanMailboxConstitutionInbox(request);
    const constitutionHuman = principal?.role === "admin" && authenticatedConstitutionAdministrator(request) && !foremanMailboxRequests.has(request) ? managementActor(request, "admin") : undefined;
    if (url.pathname === "/api/v1/constitution" && request.method === "GET") {
      return response(await describedConstitution(store.db, constitutionView(storageRoot, store.getPlatformRecord(constitutionActiveKey), store.getPlatformRecord(constitutionDraftKey))));
    }
    if (url.pathname === "/api/v1/constitution/drafts" && request.method === "PUT") {
      if (!constitutionHuman && !constitutionInbox) return response({ code: "CONSTITUTION_HUMAN_REQUIRED" }, 403);
      const input = await readJson(request);
      try {
        const change = constitutionHuman ? await constitutionChangeRequest(storageRoot, store.db, input) : undefined;
        const result = store.db.transaction(() => {
          const legacy = store.getPlatformRecord(constitutionActiveKey);
          const previous = store.getPlatformRecord(constitutionDraftKey);
          const current = constitutionView(storageRoot, legacy, previous);
          const draftInput = constitutionDraftUpdate(previous?.value, constitutionInbox, input, current, change);
          const built = buildConstitutionDraft(draftInput, current.source, store.timestamp());
          if (!built.draft) return { check: built.check, error: built.error };
          if (legacy && !store.getPlatformRecord(constitutionLegacyKey)) store.setPlatformRecord(constitutionLegacyKey, legacy);
          const queued = constitutionHuman && built.draft.status === "pending_review" ? store.enqueueForemanTalk({
            body: change?.text ?? built.draft.naturalText,
            metadata: { constitution_draft: true, ...(change && { constitution_change: true }) },
          }) : undefined;
          const saved = store.setPlatformRecord(constitutionDraftKey, { draft: built.draft, baseDigest: current.digest, baseVersion: current.version,
            changeRequest: constitutionInbox ? previous?.value.changeRequest : change?.text,
            initiator: constitutionHuman ?? previous?.value.initiator, inboxId: constitutionInbox ?? queued?.envelope.id });
          const event = store.appendEvent("constitution.draft.updated", { digest: built.draft.compiledDigest, status: built.draft.status,
            by: constitutionHuman ?? "foreman", ...(constitutionInbox && { inboxId: constitutionInbox }) });
          return { saved, queued, event, draft: built.draft, check: built.check };
        }).immediate();
        if (!result.saved) return response({ code: "CONSTITUTION_DRAFT_INVALID", message: result.error, diagnostics: result.check.diagnostics }, 422);
        events.notifyCommitted(result.event!);
        if (result.queued) {
          for (const event of result.queued.events) events.notifyCommitted(event);
          dispatchForemanIfConfigured(result.queued.envelope.id);
        }
        return response({ draft: result.draft, validation: result.check, updatedAt: result.saved.updatedAt,
          ...(result.queued && { message: result.queued.message, foremanTurn: foreman.turnState(result.queued.envelope) }) });
      } catch (error) {
        if (!(error instanceof FactoryError)) throw error;
        return response({ code: error.code, message: error.message }, error.code === "CONSTITUTION_CHANGE_INVALID" ? 422 : 409);
      }
    }
    if ((url.pathname === "/api/v1/constitution" && request.method === "PUT")
        || (url.pathname === "/api/v1/constitution/proposals" && request.method === "POST")) {
      if (!constitutionHuman && !(constitutionInbox && request.method === "POST")) return response({ code: "CONSTITUTION_HUMAN_REQUIRED" }, 403);
      const input = await readJson(request);
      const source = typeof input.source === "string" ? input.source : "";
      const summary = typeof input.summary === "string" ? redactText(input.summary.trim()).slice(0, 300) : undefined;
      try {
        const current = constitutionView(storageRoot, store.getPlatformRecord(constitutionActiveKey));
        const origin = constitutionInbox ? constitutionProposalOrigin(store.getPlatformRecord(constitutionDraftKey)?.value, constitutionInbox, source, current) : { initiator: constitutionHuman! };
        const proposed = constitutionProposal(source, summary, current, origin, constitutionInbox, store.uuid());
        if (!proposed.card) return response({ code: "CONSTITUTION_MRL_INVALID", diagnostics: proposed.check.diagnostics }, 422);
        const card = store.createHumanActionCard(proposed.card);
        events.publish("human-action.created", { id: card.id, kind: card.kind, status: card.status });
        return response({ id: card.id, status: card.status, card, validation: proposed.check }, 201);
      } catch (error) {
        if (!(error instanceof FactoryError)) throw error;
        return response({ code: error.code, message: error.message }, 409);
      }
    }
    if (url.pathname === "/api/v1/mrl/evaluate" && request.method === "POST") {
      if (principal?.scoped && principal.role === "viewer") return response({ code: "FORBIDDEN_ROLE", message: "当前凭据没有 MRL 求值权限" }, 403);
      const body = await readJson(request);
      const result = evaluateMrlSandbox({
        mode: body.mode === "template" || body.mode === "rules" ? body.mode : "eval",
        source: typeof body.source === "string" ? body.source : "",
        env: body.env && typeof body.env === "object" && !Array.isArray(body.env) ? body.env as Record<string, unknown> : undefined,
        types: body.types && typeof body.types === "object" && !Array.isArray(body.types) ? body.types as Record<string, string> : undefined,
        budget: typeof body.budget === "number" ? body.budget : undefined,
      });
      return response(result, result.ok ? 200 : 422);
    }
    if (url.pathname === scheduledTasksPath && request.method === "GET") {
      if (!principal || foremanMailboxRequests.has(request)) return response(scheduledTaskAccessDenied, 403);
      const patrols = principal.role === "admin" ? store.scheduledForemanPatrols(scheduledPatrolLimit(url.searchParams.get("patrolLimit"))) : undefined;
      return response(readScheduledTasks(store.db, principal, patrols));
    }
    if ((url.pathname === cancelForemanPatrolPath || url.pathname === skipExperienceReviewPath) && request.method === "POST") {
      if (principal?.role !== "admin" || foremanMailboxRequests.has(request)) return response(scheduledTaskAccessDenied, 403);
      const occurrenceId = scheduledPatrolId(await readJson(request));
      if (!occurrenceId) return response(invalidExperienceReview, 400);
      const result = store.cancelScheduledForemanPatrol(occurrenceId);
      if (!result) return response(experienceReviewNotSkippable, 409);
      for (const event of result.events) events.notifyCommitted(event);
      if (url.pathname === skipExperienceReviewPath) {
        const { id, scheduledAt, cancelledAt } = result.patrol;
        return response({ status: "skipped", review: { id, scheduledAt, skippedAt: cancelledAt } });
      }
      return response({ status: "cancelled", patrol: result.patrol });
    }
    if (url.pathname === "/api/v1/platform/settings" && request.method === "GET") {
      if (principal?.scoped && principal.role !== "admin" && principal.role !== "foreman") {
        return response({ code: "FORBIDDEN_ROLE", message: "只有管理员或厂长可以读取平台底层配置" }, 403);
      }
      return response(readPlatformSettings());
    }
    if (url.pathname === "/api/v1/platform/settings" && request.method === "PATCH") {
      if (principal?.scoped && principal.role !== "admin" && !foremanMailboxRequests.has(request)) {
        return response({ code: "FORBIDDEN_ROLE", message: "只有管理员或受控厂长邮箱可以更新平台底层配置" }, 403);
      }
      const body = await readJson(request);
      let validatedPatch: PlatformSettingsPatch;
      try {
        validatedPatch = validatePlatformSettingsPatch(body);
      } catch (error) {
        return response({ code: "PLATFORM_SETTINGS_INVALID", message: error instanceof Error ? error.message : "平台配置格式无效" }, 400);
      }
      const preview = url.searchParams.get("preview") === "1";
      const { tasks, patrolEvents, affectedUnits } = store.db.transaction(() => {
        const existing = stripRemovedPlatformSettings(store.getPlatformRecord("platform_settings")?.value);
        const mergedPatch = mergePlatformSettingsPatches(existing, validatedPatch);
        const before = mergePlatformSettings(defaultPlatformSettings(), existing);
        const after = mergePlatformSettings(defaultPlatformSettings(), mergedPatch);
        const profiles = store.listHarnessProfiles();
        const units = store.listBusinessSystems().flatMap(({ id, status }) => status === "active" ? store.listBusinessUnits(id) : []);
        const affectedUnits = operatorConfigurationImpact(units, profiles, profiles, before.acp.enabled, after.acp.enabled);
        if (preview) return { affectedUnits, tasks: [], patrolEvents: [] };
        for (const [id, scope] of Object.entries(validatedPatch.acp?.scope ?? {})) {
          const mode = scope === "local" ? "native_host" : "trusted_container";
          store.db.query("UPDATE harness_profiles SET harness_access=CASE WHEN ?='native_host' THEN 'standard' ELSE harness_access END, network=CASE WHEN ?='native_host' THEN NULL WHEN role='foreman' OR execution_mode='native_host' THEN 'bridge' ELSE COALESCE(network,'bridge') END, execution_mode=?, image=NULL, image_origin=CASE WHEN ?='native_host' THEN NULL ELSE 'managed' END WHERE runtime=? AND (execution_mode IS NULL OR execution_mode<>? OR (?='native_host' AND image IS NOT NULL))")
            .run(mode, mode, mode, mode, id, mode, mode);
        }
        store.setPlatformRecord("platform_settings", mergedPatch as unknown as Record<string, unknown>);
        const patrolEvents = store.applyForemanPatrolSetting(before.autonomy.foremanPatrolEnabled, after.autonomy.foremanPatrolEnabled);
        return { affectedUnits, patrolEvents, tasks: store.enqueueOperatorConfigurationTasks(operatorConfigurationTasks(affectedUnits)) };
      }).immediate();
      if (preview) return response({ preview: true, affectedUnits });
      const next = readPlatformSettings();
      refreshRuntimeFromSettings();
      runtimeCache = undefined;
      events.publish("platform.settings.updated", { updatedAt: next.updatedAt });
      for (const event of patrolEvents) events.notifyCommitted(event);
      for (const task of tasks) {
        for (const event of task.events) events.notifyCommitted(event);
        dispatchForemanIfConfigured(task.envelope.id);
      }
      return response({ ...next, affectedUnits, faultInboxIds: tasks.map(({ envelope }) => envelope.id) });
    }
    if (sessionPath(url.pathname)) return handleForemanSessions(request, store,
      principal?.role === "admin" && !foremanMailboxRequests.has(request), dispatchForemanIfConfigured);
    if (url.pathname === "/api/v1/foreman/sessions/reset" && request.method === "POST") {
      if (principal?.scoped && principal.role !== "admin") return response({ code: "FORBIDDEN_ROLE", message: "只有管理员可以重置厂长会话游标" }, 403);
      const cleared = store.clearForemanSessions();
      const resetAt = store.timestamp();
      events.publish("foreman.sessions.reset", { cleared });
      return response({ ok: true, cleared, resetAt });
    }
    if (url.pathname === localHarnessStatusPath && request.method === "GET") {
      if (principal?.role !== "admin" || foremanMailboxRequests.has(request)) return response({ code: "FORBIDDEN_ROLE" }, 403);
      return response(localHarnesses(storageRoot));
    }
    const installAdapterMatch = url.pathname.startsWith("/api/v1/") && url.pathname.match(installAdapterPath);
    if (installAdapterMatch && request.method === "POST") {
      if (principal?.role !== "admin" || foremanMailboxRequests.has(request)) return response({ code: "FORBIDDEN_ROLE", message: "只有管理员可以安装 ACP 适配器" }, 403);
      return installLocalHarness(decodeURIComponent(installAdapterMatch[1]), storageRoot, response,
        runtime => { events.publish("harness.adapter.installed", { runtime }); });
    }
    if (url.pathname === "/api/v1/harnesses/credentials" && request.method === "POST") {
      if (principal?.scoped && principal.role !== "admin") return response({ code: "FORBIDDEN_ROLE", message: "只有管理员可以写入 Harness 保险箱凭据" }, 403);
      const body = await readJson(request);
      const role = body.role === "foreman" ? "foreman" : body.role === "operator" ? "operator" : undefined;
      const definition = typeof body.runtime === "string" ? officialHarness(body.runtime) : undefined;
      const value = typeof body.value === "string" ? body.value.trim() : "";
      if (!role || !definition || !value) return response({ error: "role, runtime, and value are required" }, 400);
      const profileId = `${role}:${definition.id}`;
      const existing = store.listHarnessProfiles().find((item) => item.id === profileId);
      const vaultRef = `vault://harness/${role}/${definition.id}/${store.uuid()}`;
      try {
        await storage.secret.put(vaultRef, value);
      } catch (error) {
        return response({ error: error instanceof Error ? error.message : "secret storage failed" }, 503);
      }
      const model = typeof body.model === "string" && body.model.trim() ? body.model.trim() : existing?.model || "default";
      const baseUrl = typeof body.base_url === "string" ? body.base_url.trim() : existing?.baseUrl ?? "";
      const profile = store.saveHarnessProfile({
        runtime: definition.id,
        role,
        interfaceType: harnessInterfaceForRuntime(definition.id),
        baseUrl,
        model,
        mode: existing?.mode ?? "session",
        executionMode: existing?.executionMode ?? (harnessScope(definition.id) === "local" ? "native_host" : "trusted_container"),
        thinkingEffort: existing?.thinkingEffort,
        contextTokens: existing?.contextTokens,
        maxTurns: existing?.maxTurns,
        image: existing?.image,
        imageOrigin: existing?.imageOrigin ?? (existing?.image ? (isManagedHarnessImageProfile(existing) ? "managed" : "pinned") : undefined),
        network: existing?.network,
        secretRef: vaultRef,
        verification: { state: "pending", checkedAt: store.timestamp() },
      });
      events.publish("harness.profile.saved", { id: profile.id, runtime: profile.runtime, role: profile.role });
      recoverQueuedWork();
      const publicProf = await publicProfileAsync(profile, (ref) => storage.secret.get(ref));
      return response({ ok: true, profile: publicProf });
    }
    if (url.pathname === "/api/v1/harnesses/credential-prompts" && request.method === "POST") {
      if (principal?.scoped && !canMutate(principal, "foreman")) return response({ code: "FORBIDDEN_ROLE", message: "只有厂长或管理员可以发起凭据卡片" }, 403);
      const body = await readJson(request);
      const purpose = typeof body.purpose === "string" ? redactText(body.purpose.trim()).slice(0, 240) : undefined;
      const prompt = harnessCredentialPrompt(body, purpose, typeof body.inbox_id === "string" ? body.inbox_id : undefined);
      if (!prompt) return response({ error: "invalid role, Harness runtime or profile_id" }, 400);
      const card = store.createHumanActionCard(prompt);
      events.publish("human-action.created", { id: card.id, kind: card.kind, status: card.status });
      return response({ id: card.id, status: card.status, card }, 201);
    }
    if (url.pathname === "/api/v1/constitution/requests" && request.method === "POST") {
      const body = await readJson(request);
      const option = typeof body.option === "string" ? body.option : "";
      if (!["tighten_boundary", "expand_capability", "change_policy", "other"].includes(option)) return response({ error: "option is invalid" }, 400);
      const comment = typeof body.comment === "string" ? redactText(body.comment).slice(0, 2000) : undefined;
      const card = store.createHumanActionCard({
        kind: "constitution_request", title: "宪法修改申请", summary: `申请类型 ${option}`,
        detail: comment, payload: { option, comment, requested_by: typeof body.by === "string" ? redactText(body.by) : "human" },
        answerSchema: { type: "object", required: ["action", "option"], properties: { action: { enum: ["submit"] }, option: { enum: ["tighten_boundary", "expand_capability", "change_policy", "other"] }, comment: { type: "string", maxLength: 2000 } } },
        idempotencyKey: typeof body.idempotency_key === "string" && body.idempotency_key.trim() ? `constitution-request:${body.idempotency_key.trim()}` : `constitution-request:${store.uuid()}`,
      });
      events.publish("constitution.requested", { id: card.id, correlationId: card.correlationId, option, status: card.status });
      return response(card, 201);
    }
    if (url.pathname === "/api/web/management/capabilities" && request.method === "GET") {
      if (!trustedMailbox && principal?.role !== "admin" && principal?.role !== "foreman") return response({ code: "FORBIDDEN_ROLE" }, 403);
      const op = url.searchParams.get("op") ?? undefined;
      if (op !== undefined && !managementCapabilities.has(op)) return response({ code: "MANAGEMENT_OPERATION_NOT_FOUND" }, 404);
      return response(managementCapabilityDocument({ op, prefix: url.searchParams.get("prefix") ?? undefined }));
    }
    if (url.pathname === "/api/web/harnesses/profiles" && request.method === "GET") {
      if (!trustedMailbox && principal?.role !== "admin") return response({ code: "FORBIDDEN_ROLE" }, 403);
      return response({ items: harnessProfileDirectory(store.listHarnessProfiles()) });
    }
    if (url.pathname === "/api/web/harnesses" && request.method === "GET") {
      if (principal?.scoped && principal.role !== "admin") return response({ code: "FORBIDDEN_ROLE", message: "只有管理员凭据可以读取全局 Harness 配置" }, 403);
      const profiles = store.listHarnessProfiles();
      const projected = await Promise.all(harnessCatalog(profiles).map(async (item) => ({
        ...item,
        configuration: await publicProfileAsync(profiles.find((profile) => profile.runtime === item.id), (ref) => storage.secret.get(ref)),
      })));
      return response(projected);
    }
    if (url.pathname === "/api/web/harnesses/discover-models" && request.method === "POST") {
      if (principal?.scoped && principal.role !== "admin") return response({ code: "FORBIDDEN_ROLE", message: "只有管理员凭据可以发现模型" }, 403);
      const input = await readJson(request);
      const interfaceType = normalizeHarnessInterface(input.interface_type);
      const baseUrl = typeof input.base_url === "string" ? input.base_url.trim() : "";
      const profileId = typeof input.api_key_profile_id === "string" ? input.api_key_profile_id.trim() : "";
      const profile = profileId ? store.listHarnessProfiles().find((item) => item.id === profileId) : undefined;
      const enteredKey = typeof input.api_key === "string" ? input.api_key.trim() : "";
      if (!enteredKey && profileId && (!profile || !modelCredentialEndpoint(baseUrl) || modelCredentialEndpoint(baseUrl) !== modelCredentialEndpoint(profile.baseUrl))) {
        return response({ error: "saved API key requires its configured endpoint" }, 400);
      }
      const apiKey = enteredKey || (profile?.secretRef ? await storage.secret.get(profile.secretRef) ?? "" : "");
      if (!interfaceType || !baseUrl || !apiKey) return response({ error: "interface_type, base_url, and api_key are required" }, 400);
      try {
        const catalog = await discoverModelCatalog({ interfaceType, baseUrl, apiKey, now: () => store.timestamp() });
        return response(catalog);
      } catch (error) {
        return response({ error: redactText(error instanceof Error ? error.message : "模型目录请求失败") }, 502);
      }
    }
    if (url.pathname === "/api/web/harnesses/thinking" && request.method === "GET") {
      return response(thinkingCapabilities(Object.fromEntries(url.searchParams)));
    }
    if (url.pathname === harnessUpgradePath && request.method === "POST") {
      if (principal?.role !== "admin" || foremanMailboxRequests.has(request)) return response({ code: "FORBIDDEN_ROLE" }, 403);
      return upgradeHarness(await readJson(request), { sync: store });
    }
    if (url.pathname === "/api/web/harnesses/configure" && request.method === "POST") {
      if (principal?.scoped && principal.role !== "admin") return response({ code: "FORBIDDEN_ROLE", message: "只有管理员凭据可以配置 Harness" }, 403);
      const body = await readJson(request);
      const interfaceType = normalizeHarnessInterface(body.interface_type)
        ?? (typeof body.runtime === "string" ? harnessInterfaceForRuntime(body.runtime) : undefined);
      const model = typeof body.model === "string" ? body.model.trim() : "";
      const runtimeCandidate = typeof body.runtime === "string" ? body.runtime : undefined;
      const inferredRuntime = runtimeCandidate ?? (interfaceType && modelHarnessCandidates(model, interfaceType)[0]?.runtime);
      const definition = inferredRuntime ? officialHarness(inferredRuntime) : undefined;
      if (!definition || (body.role !== "foreman" && body.role !== "operator") || !model || !interfaceType) {
        return response({ error: "interface_type, role, and model are required" }, 400);
      }
      const profileId = harnessConfigurationProfileId(body.role, definition.id, body.profile_id);
      if (!profileId) return response({ error: "invalid profile_id for role and runtime" }, 400);
      const baseUrl = typeof body.base_url === "string" ? body.base_url.trim() : "";
      try { harnessEndpointEnv(definition, baseUrl); }
      catch { return response({ error: "invalid Harness base URL" }, 400); }
      const requestedImage = typeof body.image === "string" ? body.image.trim() : "";
      const defaultScope = harnessScope(definition.id, requestedImage || (body.role === "foreman" ? defaultTrustedForemanImage() : undefined));
      const executionMode = body.execution_mode === "native_host" || (!body.execution_mode && defaultScope === "local") ? "native_host" : "trusted_container";
      if (body.role === "operator" && executionMode === "trusted_container" && body.network != null
        && body.network !== "none" && body.network !== "egress" && body.network !== "bridge") {
        return response({ error: "Operator network must be none, egress, or bridge" }, 400);
      }
      const previousProfiles = store.listHarnessProfiles();
      const currentProfile = previousProfiles.find((item) => item.id === profileId);
      if (currentProfile && (currentProfile.role !== body.role || currentProfile.runtime !== definition.id)) return response({ error: "profile_id belongs to a different role or runtime" }, 409);
      const deploymentImage = body.role === "foreman" ? defaultTrustedForemanImage() : undefined;
      const binding = requestedImage || (body.image === undefined ? currentProfile?.image : undefined) || deploymentImage;
      const image = executionMode === "native_host" ? undefined : binding || managedDefault(definition.id);
      const requestedHarnessAccess = body.harness_access === undefined ? undefined : body.harness_access;
      if (requestedHarnessAccess !== undefined && requestedHarnessAccess !== "standard" && requestedHarnessAccess !== "full_container") {
        return response({ error: "harness_access must be standard or full_container" }, 400);
      }
      const harnessAccess = body.role === "operator" && executionMode === "trusted_container"
        ? requestedHarnessAccess ?? currentProfile?.harnessAccess ?? (binding ? "full_container" : "standard")
        : "standard";
      if (harnessAccess === "full_container" && (!image || executionMode !== "trusted_container")) {
        return response({ error: "full_container requires a trusted container image" }, 400);
      }
      const imageOrigin = executionMode === "native_host" ? undefined : !binding ? "managed"
        : currentProfile && currentProfile.image === image && isManagedHarnessImageProfile(currentProfile) ? "managed" : "pinned";

      if (image && !/^[^\s@]+@sha256:[0-9a-f]{64}$/.test(image)) return response({ error: "Harness image must be pinned by digest" }, 400);
      const target = { runtime: definition.id, model, base_url: baseUrl, execution_mode: executionMode, image };
      if (body.thinking_effort != null && !thinkingCapabilities(target).options.includes(body.thinking_effort)) {
        return response({ error: "当前模型与 Harness 不支持所选效果" }, 400);
      }
      const thinkingEffort = body.thinking_effort;
      const apiKey = typeof body.api_key === "string" ? body.api_key.trim() : "";
      const sourceProfileId = !apiKey && typeof body.api_key_profile_id === "string" && body.api_key_profile_id.length > 0 ? body.api_key_profile_id : undefined;
      const sourceProfile = sourceProfileId ? store.listHarnessProfiles().find((item) => item.id === sourceProfileId) : undefined;
      if (sourceProfileId && !sourceProfile) return response({ error: "saved API key configuration was not found" }, 400);
      const endpoint = modelCredentialEndpoint(baseUrl);
      const hostSettings = executionMode === "native_host" && !baseUrl && !apiKey && !sourceProfileId;
      if (sourceProfile && (!endpoint || endpoint !== modelCredentialEndpoint(sourceProfile.baseUrl) || sourceProfile.role !== body.role)) {
        return response({ error: "saved API key requires the same role and endpoint" }, 400);
      }
      if (!hostSettings && !apiKey && currentProfile?.secretRef && currentProfile.baseUrl !== baseUrl && (!endpoint || endpoint !== modelCredentialEndpoint(currentProfile.baseUrl))) {
        return response({ error: "changing the Harness endpoint requires a new API key" }, 400);
      }
      let secretRef = hostSettings ? undefined : sourceProfile?.secretRef ?? currentProfile?.secretRef;
      const contextTokens = body.context;
      if (contextTokens !== undefined && (!Number.isInteger(contextTokens) || contextTokens < 1 || contextTokens > 2_147_483_647)) {
        return response({ error: "context must be a positive whole number" }, 400);
      }
      const maxTurns = body.max_turns;
      if (maxTurns !== undefined && (!Number.isInteger(maxTurns) || maxTurns < 1)) {
        return response({ error: "max_turns must be a positive whole number" }, 400);
      }
      const configuration: Omit<HarnessProfile, "updatedAt"> = {
        id: profileId, runtime: definition.id, role: body.role, interfaceType: interfaceType as HarnessInterfaceType, baseUrl, model,
        mode: typeof body.mode === "string" ? body.mode : currentProfile?.mode ?? (body.role === "foreman" ? "resident" : "session"), executionMode,
        thinkingEffort, contextTokens, maxTurns,
        secretRef,
        image, imageOrigin,
        harnessAccess,
        network: executionMode === "trusted_container"
          ? body.role === "foreman" ? "bridge" : operatorContainerNetwork(body.network ?? (currentProfile?.executionMode === "trusted_container" ? currentProfile.network : undefined))
          : undefined,
        verification: { state: "pending", checkedAt: store.timestamp() },
      };
      const enabled = readPlatformSettings().acp.enabled;
      const systems = store.listBusinessSystems();
      const units = systems.flatMap(({ id, status }) => status === "active" ? store.listBusinessUnits(id) : []);
      const taskTargets = foremanMailboxConfigurationTargets(request);
      if (taskTargets && !configurationTaskAllowsProfile(profileId, taskTargets, systems.flatMap(({ id }) => store.listBusinessUnits(id)))) {
        return response({ code: "FOREMAN_CONFIGURATION_TASK_SCOPE", message: "配置故障轮只能保存不影响其他工位的具名 Operator 配置" }, 403);
      }
      const proposedProfiles = [...previousProfiles.filter(({ id }) => id !== profileId), configuration];
      if (url.searchParams.get("preview") === "1") {
        return response({ preview: true, profileId,
          affectedUnits: operatorProfileImpact(units, previousProfiles, proposedProfiles, profileId),
          compatibilityChanges: operatorConfigurationImpact(units, previousProfiles, proposedProfiles, enabled) });
      }
      if (apiKey) {
        secretRef = `vault://harness/${body.role}/${definition.id}/${store.uuid()}`;
        try { await storage.secret.put(secretRef, apiKey); }
        catch (error) { return response({ error: error instanceof Error ? error.message : "secret storage failed" }, 503); }
        configuration.secretRef = secretRef;
      }
      const configuredBy = foremanMailboxHarnessConfigurer(request);
      if (body.role === "foreman" && configuredBy) {
        const active = previousProfiles.find(({ role }) => role === "foreman");
        if (active?.id !== configuredBy) return response({ code: "FOREMAN_PROFILE_CHANGED", message: "当前厂长配置已变化" }, 409);
        const candidate = { ...configuration, updatedAt: store.timestamp() };
        const prepare = executionMode === "trusted_container" && imagePreparation(options.foreman);
        let preparedImage = image;
        const verified = await verifyHarness(candidate, { ...options.foreman, factoryRoot: storageRoot, ensureRuntime, signal: request.signal,
          timeoutMs: options.harnessVerificationTimeoutMs, readSecret: (ref) => storage.secret.get(ref),
          prepareHarnessImage: prepare ? async () => {
            preparedImage = (await prepare(candidate, request.signal, true))?.image;
            return preparedImage;
          } : undefined,
        });
        if (verified.state !== "verified") return response({ code: "FOREMAN_CANDIDATE_FAILED", reasonCode: verified.reasonCode,
          message: "候选厂长配置未通过隔离验证" }, 409);
        const latest = store.listHarnessProfiles().find(({ role }) => role === "foreman");
        if (latest?.id !== active.id || latest.updatedAt !== active.updatedAt) {
          return response({ code: "FOREMAN_PROFILE_CHANGED", message: "当前厂长配置已变化" }, 409);
        }
        configuration.image = preparedImage;
        configuration.verification = { ...verified, checkedAt: store.timestamp() };
      }
      const { profile, before, profiles, compatibilityChanges, tasks } = store.db.transaction(() => {
        const before = store.listHarnessProfiles();
        const saved = store.saveHarnessProfile(configuration);
        if (saved.role === "foreman") store.setPlatformRecord(activeForemanProfileKey, { id: saved.id });
        const profiles = store.listHarnessProfiles();
        const compatibilityChanges = operatorConfigurationImpact(units, before, profiles, readPlatformSettings().acp.enabled);
        const tasks = store.enqueueOperatorConfigurationTasks(operatorConfigurationTasks(compatibilityChanges));
        return { profile: saved, before, profiles, compatibilityChanges, tasks };
      }).immediate();
      const persistedProfile = profiles.find((item) => item.id === profile.id) ?? profile;
      verificationJobs.get(profile.id)?.abort();
      verificationJobs.delete(profile.id);
      events.publish("harness.profile.saved", { id: profile.id, runtime: profile.runtime, role: profile.role });
      // A project may have been accepted before the Foreman was configured.
      // Reconcile the durable queue immediately so first-run setup does not
      // require a restart or a manual dispatch request.
      if (profile.role === "foreman") for (const id of store.listQueuedForemanMessageIds()) dispatchForemanIfConfigured(id);
      for (const task of tasks) {
        for (const event of task.events) events.notifyCommitted(event);
        if (profile.role !== "foreman") dispatchForemanIfConfigured(task.envelope.id);
      }
      const foremanProfile = persistedProfile.role === "foreman" ? persistedProfile : store.listHarnessProfiles().find((item) => item.role === "foreman");
      const foremanPublic = await publicProfileAsync(foremanProfile, (ref) => storage.secret.get(ref));
      const profilePublic = await publicProfileAsync(persistedProfile, (ref) => storage.secret.get(ref));
      const affectedUnits = operatorProfileImpact(units, before, profiles, profileId);
      return response({ profile: profilePublic, affectedUnits, compatibilityChanges, faultInboxIds: tasks.map(({ envelope }) => envelope.id), foreman: { planMode: store.getForemanPlanMode(), configured: Boolean(foremanProfile), setup_required: !foremanProfile, runtime_provider: provider, runtime: foremanProfile?.runtime, model: foremanProfile?.model, mode: foremanProfile?.mode, runtime_state: foremanPublic?.foreman_runtime?.state, runtime_reason: foremanPublic?.foreman_runtime?.reason, profile: foremanPublic } }, 200);
    }
    if (url.pathname === "/api/web/harnesses/verify" && request.method === "POST") {
      if (principal?.scoped && principal.role !== "admin") return response({ code: "FORBIDDEN_ROLE", message: "只有管理员凭据可以验证 Harness" }, 403);
      const body = await readJson(request);
      if (typeof body.profile_id !== "string") return response({ error: "profile_id is required" }, 400);
      const existing = store.listHarnessProfiles().find((item) => item.id === body.profile_id);
      if (!existing) return response({ error: "profile was not found" }, 404);
      if (verificationJobs.has(existing.id)) return response({ profile: await publicProfileAsync(existing, (ref) => storage.secret.get(ref)) }, 202);
      const imageOrigin = !existing.imageOrigin && existing.image && isManagedHarnessImageProfile(existing) ? "managed" : undefined;
      const profile = store.markHarnessVerification(existing.id, "requested", "正在验证官方 Harness 连通性", undefined, imageOrigin);
      if (!profile) return response({ error: "profile was not found" }, 404);
      const controller = new AbortController();
      verificationJobs.set(profile.id, controller);
      events.publish("harness.profile.verification.requested", { id: profile.id, runtime: profile.runtime, role: profile.role });
      const transportOptions = profile.role === "operator" ? options.operator : options.foreman;
      const prepare = profile.executionMode === "trusted_container" || profile.image ? imagePreparation(transportOptions) : undefined;
      const prepareImage = prepare && (async () => (await prepare(profile, controller.signal))?.image);
      void verifyHarness(profile, { ...transportOptions, factoryRoot: storageRoot, ensureRuntime, prepareHarnessImage: prepareImage, readSecret: (ref) => storage.secret.get(ref), signal: controller.signal, timeoutMs: options.harnessVerificationTimeoutMs }).then(async ({ state, reason, reasonCode, responseKind, responseText }) => {
        if (verificationJobs.get(profile.id) !== controller) return;
        verificationJobs.delete(profile.id);
        const current = store.listHarnessProfiles().find((item) => item.id === profile.id);
        if (current?.updatedAt !== profile.updatedAt || current.verification?.state !== "requested") return;
        const completed = store.markHarnessVerification(profile.id, state, reason, { reasonCode, responseKind, responseText });
        if (completed) {
          const verification = (await publicProfileAsync(completed, (ref) => storage.secret.get(ref)))?.verification;
          const { responseText: _responseText, ...safeVerification } = verification ?? {};
          events.publish("harness.profile.verification.completed", { id: profile.id, runtime: profile.runtime, role: profile.role, verification: safeVerification });
        }
      }).catch(() => {});
      return response({ profile: await publicProfileAsync(profile, (ref) => storage.secret.get(ref)) }, 202);
    }
    if (url.pathname === "/api/web/assets" && request.method === "GET") {
      const limit = Math.trunc(Math.max(1, Number(url.searchParams.get("limit") ?? 100)));
      const systems = visibleBusinessSystemIds(principal, store);
      return response(scopedAssets(store, Number.isSafeInteger(limit) ? limit : 100, webProjectIds(store, principal, systems)));
    }
    const assetContent = url.pathname.match(/^\/api\/web\/assets\/([^/]+)\/content$/);
    if (assetContent && request.method === "GET") {
      const filter = webReadScope(url, principal, store);
      if (filter instanceof Response) return filter;
      let assetId: string;
      try { assetId = decodeURIComponent(assetContent[1]); } catch { return response({ error: "invalid asset id" }, 400); }
      const record = store.getArtifact(assetId);
      const project = record && store.getProject(record.projectId);
      if (!record || !project || (principal?.scoped && principal.role !== "admin" && (!project.businessSystemId
        || !canAccessProject(principal, store, record.projectId)))
        || (filter.projectId && filter.projectId !== record.projectId)
        || (filter.systemId && filter.systemId !== project.businessSystemId))
        return response({ error: "asset was not found" }, 404);
      return response(webAssetContent(record));
    }
    if (url.pathname === "/api/web/assets/page" && request.method === "GET") {
      const recordType = readAssetFilter(url);
      if (!recordType) return response({ error: "invalid asset record type" }, 400);
      const limit = assetPageLimit(url.searchParams.get("limit") ?? "50");
      const token = url.searchParams.get("cursor") ?? url.searchParams.get("older");
      const direction = url.searchParams.get("direction") ?? "older";
      const older = token ? decodeAssetCursor(token) : undefined;
      if (limit === undefined || (token && (!older || direction !== "older"))) return response({ error: "invalid asset page limit or cursor" }, 400);
      const systems = visibleBusinessSystemIds(principal, store);
      const filter = webReadScope(url, principal, store);
      if (filter instanceof Response) return filter;
      const projects = webProjectIds(store, principal, systems, filter);
      if (projects) {
        const page = scopedAssetPage(store, limit, older, projects, recordType);
        const olderCursor = page?.older ? Buffer.from(JSON.stringify({ v: 1, ...page.older })).toString("base64url") : null;
        return response({ items: page?.items ?? [], total: page?.total ?? 0, olderCursor });
      }
      return response(webAssetPage(store, limit, older, recordType));
    }
    if (url.pathname === "/api/web/logs/page" && request.method === "GET") {
      const requested = Number(url.searchParams.get("limit") ?? "50");
      const limit = Number.isSafeInteger(requested) ? Math.max(1, Math.min(100, requested)) : undefined;
      const token = url.searchParams.get("cursor");
      const direction = url.searchParams.get("direction") ?? "older";
      const category = url.searchParams.get("category") ?? "all";
      const cursor = token === null ? undefined : /^\d+$/.test(token) ? Number(token) : undefined;
      if (limit === undefined || (token !== null && cursor === undefined) || direction !== "older" || !isWebLogCategory(category)) {
        return response({ code: "INVALID_CURSOR", message: "日志分页参数无效" }, 400);
      }
      const filter = webReadScope(url, principal, store);
      if (filter instanceof Response) return filter;
      return response(webLogPage(store, limit, cursor, webLogVisibility(store, principal, filter), category as WebLogCategory));
    }
    if (url.pathname === "/api/web/secrets" && request.method === "GET") {
      if (principal?.scoped && principal.role !== "admin") return response({ code: "FORBIDDEN_SCOPE", message: "当前凭据没有全局密钥列表权限" }, 403);
      return response(store.listSecretRequests().map(publicSecretRequest));
    }
    if (url.pathname === "/api/web/foreman/timeline" && request.method === "GET") {
      const query = readForemanTimelineQuery(url);
      if (!query) return response({ error: "invalid Foreman timeline query" }, 400);
      const scope = webReadScope(url, principal, store);
      if (scope instanceof Response) return scope;
      return response(await readForemanTimeline(store.db, query, (metadata = {}) => {
        if (principal?.scoped && principal.role !== "admin" && !envelopeMetadataVisible(principal, store, metadata)) return false;
        const projectId = typeof metadata.project_id === "string" ? metadata.project_id : undefined;
        const systemId = metadata.business_system_id ?? (scope.systemId && projectId ? store.getProject(projectId)?.businessSystemId : undefined);
        return (!scope.systemId || systemId === scope.systemId) && (!scope.projectId || projectId === scope.projectId);
      }));
    }
    if (url.pathname === "/api/web/talk" && request.method === "POST") {
      const talk = await readWebTalk(request);
      if (talk instanceof Response) return talk;
      const { input: body, files } = talk;
      const content = typeof body.text === "string" ? body.text : body.body;
      if (typeof content !== "string" || !content.trim() && !files.length) return response({ error: "text is required" }, 400);
      const scope = talkScopeMetadata(body, principal, store);
      if (scope.error) return response(scope.error, scope.status);
      const rejected = await checkConversationTarget(store, principal?.role === "admin" && !trustedMailbox,
        body.foreman_session_id, scope.metadata?.business_system_id, scope.metadata?.project_id,
        typeof scope.metadata?.append_to_inbox_id === "string" ? scope.metadata.append_to_inbox_id : undefined);
      if (rejected) return rejected;
      const upload = await saveTalkFiles(files, content, storage.blob);
      if (upload instanceof Response) return upload;
      const text = redactText(upload.text);
      const metadata = { ...(scope.metadata ?? {}) };
      const appendToInboxId = typeof metadata.append_to_inbox_id === "string" ? metadata.append_to_inbox_id : undefined;
      if (appendToInboxId) {
        const appended = foreman.append(appendToInboxId, text, metadata, upload.digest);
        if (!appended) return response({ code: "FOREMAN_SESSION_NOT_AVAILABLE", message: "目标厂长会话当前不能附加对话" }, 409);
        return response({ ...foremanQueueState(), message: appended.message, eventCursor: store.latestEventSequence(), foremanTurn: foreman.turnState(appended.envelope) }, 202);
      }
      const improvement = improvementFromTalk(metadata);
      if (improvement) metadata.improvement_id = improvement.id;
      const { message, envelope, events: committed } = store.enqueueForemanTalk({ body: text, metadata }, true, upload.digest);
      for (const event of committed) events.notifyCommitted(event);
      if (improvement) events.publish("improvement.requested", { ...improvement, talk_id: message.id, foreman_inbox_id: envelope.id });
      dispatchForemanIfConfigured(envelope.id);
      const queueState = foremanQueueState();
      if (queueState.state === "waiting_foreman" && foremanUnavailableGraceSeconds() === 0) store.createHumanActionCard({
        kind: "foreman_unavailable", title: "Foreman 运行环境待处理", summary: "尚未配置 Foreman Harness",
        detail: "配置官方 Harness 后可继续处理本轮。",
        businessSystemId: typeof metadata.business_system_id === "string" ? metadata.business_system_id : undefined,
        projectId: typeof metadata.project_id === "string" ? metadata.project_id : undefined, sourceRef: envelope.id,
        payload: { state: queueState.state, inbox_id: envelope.id }, answerSchema: { type: "object", required: ["action"], properties: { action: { enum: ["configure", "acknowledge"] } } }, idempotencyKey: `foreman-unavailable:${envelope.id}`,
      });
      return response({ ...queueState, message, eventCursor: store.latestEventSequence(), foremanTurn: foreman.turnState(envelope) }, 201);
    }
    if (url.pathname === "/api/web/bootstrap" && request.method === "GET") {
      const assetLimit = url.searchParams.get("assetLimit");
      const limit = assetLimit === null ? undefined : assetPageLimit(assetLimit);
      if (assetLimit !== null && limit === undefined) return response({ error: "invalid asset page limit" }, 400);
      const cachedHealth = provider === "local" ? await runtimeHealth() : runtimeCache?.health;
      const runtimeChecking = provider !== "local" && (!runtimeCache || store.clock.monotonic() - runtimeCache.at >= 5);
      const health = cachedHealth ?? { available: false, platform: "unknown", executable: provider, machine: null, rootless: null };
      if (runtimeChecking) setTimeout(() => { void warmRuntime(); }, 0);
      const eventCursor = store.latestEventSequence();
      const filter = webReadScope(url, principal, store);
      if (filter instanceof Response) return filter;
      const systems = visibleBusinessSystemIds(principal, store);
      const projects = webProjectIds(store, principal, systems, filter);
      const scopedFactory = filter.systemId ? new Set([filter.systemId]) : undefined;
      const factoryGraph = scopedFactory
        ? scopedFactoryGraph(businessFactoryGraphProjection(store, principal, filter.projectId), scopedFactory)
        : systems ? scopedFactoryGraph(businessFactoryGraphProjection(store, principal), systems) : await factoryGraphProjection(store, storageRoot);
      const foremanProfile = store.listHarnessProfiles().find((profile) => profile.role === "foreman");
      const recentTalk = scopedTalkMessages(store, 80, principal, systems, filter);
      const completeTalk = await restoreForemanTalkSources(store.db, recentTalk,
        ({ metadata }) => talkMetadataVisible(store, metadata, principal, systems, filter));
      const talk = await projectForemanTalkSources(store.db, completeTalk);
      const foremanTurns = store.listForemanTurns(talk.map(({ id }) => id)).map((turn) => foreman.turnState(turn));
      const turnIds = new Set(foremanTurns.map(({ id }) => id));
      const scopedPage = projects && limit !== undefined ? scopedAssetPage(store, limit, undefined, projects) : undefined;
      const assetPage = limit === undefined ? undefined : scopedPage ?? webAssetPage(store, limit);
      const assets = assetPage ? assetPage.items : scopedAssets(store, 100, projects);
      const logs = webLogs(store, 50, undefined, webLogVisibility(store, principal, filter));
      const secrets = store.listSecretRequests().filter((secret) => !projects || projects.has(secret.projectId));
      const allProfiles = store.listHarnessProfiles();
      const harnesses = systems ? harnessCatalog([]) : harnessCatalog(allProfiles);
      const projectedHarnesses = await Promise.all(harnesses.map(async (item) => ({
        ...item,
        configuration: systems ? null : await publicProfileAsync(allProfiles.find((profile) => profile.runtime === item.id), (ref) => storage.secret.get(ref)),
      })));
      const projectedProfiles = systems ? [] : await Promise.all(allProfiles.map((profile) => publicProfileAsync(profile, (ref) => storage.secret.get(ref))));
      const projectedForeman = systems ? null : await publicProfileAsync(foremanProfile, (ref) => storage.secret.get(ref));
      const visibleSystems = (systems ? [...systems] : store.listBusinessSystems().map((system) => system.id))
        .filter((id) => !filter.systemId || id === filter.systemId);
      const improvements = visibleSystems.flatMap((systemId) => runtimeRevisions.listImprovements(systemId));
      const runtimeRevisionsView = visibleSystems.flatMap((systemId) => runtimeRevisions.list(systemId));
      const runtimeControls = visibleSystems.flatMap((systemId) => runtimeRevisions.controls(systemId));
      const recentSignals = visibleSystems.flatMap((systemId) => store.listOperatorSignals(systemId, 100));
      const humanActionCards = store.listWorkbenchCards(principal?.role !== "admin").filter((card) => !systems || !card.businessSystemId || systems.has(card.businessSystemId));
      const hiddenWorkareas = store.listBusinessSystems()
        .filter((system) => businessSystemHidden(system) && (!systems || systems.has(system.id)))
        .map((system) => ({ id: system.id, name: system.name, description: system.description, status: system.status, hidden: true }));
      const statuses = runStatusQuery(visibleSystems.filter(id => !principal || canAccessSystem(principal, id)));
      const runs = new Map(store.db.query<{ status: string; total: number }>(statuses.sql)
        .all(...statuses.params).map(row => [row.status, Number(row.total)]));
      const running = countRunningFactoryWorkstations(factoryGraph.nodes);
      const platformDefaults = readPlatformSettings();
      const completed = Number(runs.get("completed") ?? runs.get("SUCCEEDED") ?? 0);
      const { exceptions, signals: operatorSignals } = await operatorAttention(store.db, recentSignals,
        Number(runs.get("failed") ?? runs.get("FAILED") ?? 0));
      const dashboard = {
        observedAt: store.timestamp(), running, completed, workareas: visibleSystems.length, exceptions,
        pendingActions: selectPendingActions(humanActionCards, secrets.map(secretRequestState)).count,
        routes: {
          running: { page: "compose", filter: "running" }, completed: { page: "assets" },
          workareas: { page: "compose" }, exceptions: { page: "logs", filter: "exception" },
        },
      };
      return response({ version: "backend-v1", a2aAdmin: principal?.role === "admin" && !foremanMailboxRequests.has(request), connection: { state: "connected" }, status: { at: store.timestamp(), runs: Object.fromEntries(runs) },
        dashboard,
        ...(archiveRoutesAvailable ? { businessPackages: {
          import: Boolean(principal?.role === "admin"),
          export: visibleSystems.filter((id) => Boolean(principal && canAccessSystem(principal, id))),
          accept: visibleSystems.filter((id) => Boolean(principal && canMutate(principal, "foreman") && canAccessSystem(principal, id))),
        } } : {}),
        eventCursor, foremanTurns, foremanPlans: store.listForemanPlans([...turnIds]), pendingForemanReplies: Object.fromEntries(Object.entries(foreman.pendingReplies()).filter(([id]) => turnIds.has(id))),
        graph: { factory: factoryGraph },
        hidden_workareas: hiddenWorkareas,
         assets, logs, talk, improvements, runtime_revisions: runtimeRevisionsView, runtime_controls: runtimeControls, operator_signals: operatorSignals, human_action_cards: humanActionCards,
        ...(assetPage && { assetTotal: assetPage.total, assetOlderCursor: "olderCursor" in assetPage ? assetPage.olderCursor : assetPage.older ? Buffer.from(JSON.stringify({ v: 1, ...assetPage.older })).toString("base64url") : null }),
        harnesses: projectedHarnesses, harness_profiles: projectedProfiles, secrets: secrets.map(publicSecretRequest),
        dependencies: { [provider]: runtimeDependency(health, provider, runtimeChecking), podman: provider === "podman" ? runtimeDependency(health, provider, runtimeChecking) : { state: "inactive", provider: "podman", message: provider === "local" ? "当前使用本机" : "当前使用 Kiri" }, kiri: provider === "kiri" ? runtimeDependency(health, provider, runtimeChecking) : { state: "inactive", provider: "kiri", message: provider === "local" ? "当前使用本机" : "当前使用 Podman" }, harnesses: harnessCatalog(allProfiles), storage: await probeStorageStatus(storage) },
        foreman: { planMode: store.getForemanPlanMode(), configured: Boolean(foremanProfile), setup_required: !foremanProfile, runtime: systems ? null : foremanProfile?.runtime ?? null, model: systems ? null : foremanProfile?.model ?? null, mode: systems ? null : foremanProfile?.mode ?? null, runtime_state: projectedForeman?.foreman_runtime?.state, runtime_reason: projectedForeman?.foreman_runtime?.reason, runtime_provider: provider, profile: projectedForeman },
        languagePreferences: { uiLocale: platformDefaults.uiLocale, promptLocale: platformDefaults.promptLocale, canManage: !systems },
        platform_settings: systems ? undefined : platformDefaults,
        trusted_foreman_image: systems ? undefined : trustedForemanImageProjection(),
        constitution: await constitutionProjection(storageRoot, store) });
    }
    if (url.pathname === "/api/v1/events" && request.method === "GET") {
      const filter = webReadScope(url, principal, store);
      if (filter instanceof Response) return filter;
      const cursor = Number(request.headers.get("last-event-id") ?? url.searchParams.get("cursor"));
      const category = url.searchParams.get("category") ?? "all";
      if (!isWebLogCategory(category)) return response({ code: "INVALID_CURSOR", message: "日志分类无效" }, 400);
      const typeFilter = new Set((url.searchParams.get("event_type") ?? url.searchParams.get("event_types") ?? "").split(",").map((value) => value.trim()).filter(Boolean));
      const visible = webLogVisibility(store, principal, filter, true);
      return eventStreamResponse({
        cursor: Number.isSafeInteger(cursor) && cursor >= 0 ? cursor : 0,
        clock: store.clock,
        signal: AbortSignal.any([request.signal, eventStreams.signal]),
        after: (sequence, limit) => events.after(sequence, limit),
        subscribe: (wake) => events.subscribe(wake),
        visible: (event) => (!typeFilter.size || typeFilter.has(event.type)) && webLogCategoryMatches(event, category)
          && (event.type.startsWith("harness.profile.") ? !principal || scopedEventVisible(principal, store, event) : !visible || visible.allows(event)),
        project: async (data) => portableValue(await projectForemanTalkEvent(store.db, {
          ...rowObject(publicForemanEventData(String(data.type), data)), type: data.type,
        })),
      });
    }
    if (request.method === "GET" && !url.pathname.startsWith("/api/")) return webStaticResponse(url.pathname);
    return response({ error: "not found" }, 404);
  };
  const fetch = async (request: Request): Promise<Response> => {
    if ((!["GET","HEAD","OPTIONS"].includes(request.method) || new URL(request.url).pathname==="/readyz") && !writable())
      return response({code:"MANAGEMENT_FENCED"},503);
    const result = await handleRequest(request).catch(error => {
      if (error instanceof Error && error.message === "FOREMAN_SESSION_NOT_AVAILABLE") return conversationUnavailable();
      throw error;
    });
    const cors = corsHeaders(request);
    if (!Object.keys(cors).length) return result;
    const responseHeaders = new Headers(result.headers);
    for (const [key, value] of Object.entries(cors)) responseHeaders.set(key, value);
    return new Response(result.body, { status: result.status, statusText: result.statusText, headers: responseHeaders });
  };
  let stopPromise: Promise<void> | undefined;
  let stopStarted = false;
  const beginStop = () => {
    if (stopStarted) return;
    stopStarted = true;
    stopped = true;
    // Invalidate an in-flight projection read before closing the hub. Without
    // this fence, a slow peer can resolve after shutdown and re-register a
    // remote desktop that has already been disabled and removed.
    desktopProjectionSyncGeneration++;
    if (desktopProjectionTimer) clearInterval(desktopProjectionTimer);
    clearInterval(crossdeskSweepTimer);
    perceptionRuntime?.close();
    unsubscribeAuthorization();
    unsubscribeForemanQueue();
    void browserWorkbench.close().catch(() => undefined);
    clearTimeout(imageRetry);
    eventStreams.abort();
    for (const job of verificationJobs.values()) job.abort();
    verificationJobs.clear();
    foreman.stop();
    operator.stop();
    machineExecutor.stop();
    void machineWeb.close().catch(() => {});
    deliveries.close();
    void management.close().catch(()=>undefined);
    for (const resume of legacyResumers.values()) resume();
    legacyResumers.clear();
  };
  const shutdown = () => stopPromise ??= (async () => {
    beginStop();
    await management.close();
    await Promise.allSettled([machineWeb.close(), browserWorkbench.close(), researchBrowser.closeAll(), foreman.close(), operator.close(), machineExecutor.close(), archiveApp?.then((app) => app.shutdown()), ...activeKernelMachines.values(), ...activeFactoryContinuations.values()]);
    for (const context of activeKernelContexts.values()) context.close();
    activeKernelContexts.clear();
    storage.state.close();
    store.close();
    if (ownsCrossdeskDevices) crossdeskDevices.close();
  })();
  const stop = () => {
    beginStop();
    void archiveApp?.then((app) => app.shutdown()).catch(() => undefined);
    for (const context of activeKernelContexts.values()) context.close();
    activeKernelContexts.clear();
    storage.state.close();
    store.close();
    if (ownsCrossdeskDevices) crossdeskDevices.close();
  };
  return { management, machineWeb, browserWorkbench, desktop:desktopHub, crossdeskDevices, store, events, vault, storage, foreman, operator, runtimeRevisions, deliveries, ingress, registerRepository, fetch, recoverQueuedWork, stop, shutdown };
}

function isArchiveRoute(path: string): boolean {
  return path.startsWith("/api/archive-downloads/")
    || /^\/api\/(?:v1|async)\/business-(?:bundles\/|systems\/(?:import-package$|[^/]+\/(?:package|accept|archive-bindings)$))/.test(path);
}

async function publicProfileAsync(profile?: HarnessProfile, readSecret?: (ref: string) => Promise<string | undefined>) {
  if (!profile) return null;
  const { secretRef, interfaceType, ...safeProfile } = profile;
  const secretValue = secretRef && readSecret ? await readSecret(secretRef) : undefined;
  const apiKeyPreview = secretValue && secretValue.length > 6 ? `${secretValue.slice(0, 3)}***${secretValue.slice(-3)}` : secretValue ? "***" : undefined;
  const credential = await foremanCredentialAsync(profile, readSecret);
  const localHarnessConfigured = profile.executionMode === "native_host";
  const operatorSecretConfigured = profile.role === "operator" && Boolean(secretRef && readSecret && await readSecret(secretRef));
  const foremanRuntime = profile.role === "foreman"
    ? profile.executionMode === "native_host"
      ? { state: "native_unverified", reason: "本机官方 Harness 的仓库脚本执行能力尚未验证" }
      : profile.image
        ? { state: "trusted_container", reason: "厂长容器已就绪" }
        : { state: "waiting_configuration", reason: "正在准备厂长运行环境" }
    : undefined;
  return {
    ...safeProfile,
    interface_type: interfaceType ?? "openai",
    execution_mode: profile.executionMode,
    base_url: profile.baseUrl,
    thinking_effort: profile.thinkingEffort ?? null,
    context: profile.contextTokens ?? (profile.role === "foreman" ? 500000 : 256000),
    max_turns: profile.maxTurns ?? 20,
    api_key_configured: profile.role === "foreman" ? Boolean(credential) : operatorSecretConfigured,
    local_configured: localHarnessConfigured,
    ...(apiKeyPreview ? { api_key_preview: apiKeyPreview } : {}),
    ...(foremanRuntime ? { foreman_runtime: foremanRuntime, runtime_state: foremanRuntime.state, runtime_reason: foremanRuntime.reason } : {}),
    updated_at: profile.updatedAt,
    verification: profile.verification ? { ...profile.verification, checked_at: profile.verification.checkedAt } : undefined,
    harness_access: profile.harnessAccess ?? "standard",
  };
}

function publicUnit(unit: any) {
  const sourceKind = typeof unit.metadata?.source_kind === "string" ? unit.metadata.source_kind : undefined;
  return { ...unit, metadata: portableValue(unit.metadata ?? {}), machineRef: unit.kind === "machine" ? sourceKind : undefined };
}

function publicUnitRun(run: any) {
  return {
    ...run,
    inputs: publicReferences(run.inputs),
    outputs: publicReferences(run.outputs),
    error: typeof run.error === "string" ? redactText(run.error) : run.error,
  };
}

function publicBusinessRun(run: any) {
  return { ...run, metadata: portableValue(run.metadata ?? {}) };
}

function publicBusinessSystem(system: any) {
  const architecture = readBusinessArchitecture(system);
  const hidden = businessSystemHidden(system);
  return {
    ...system,
    disabled: businessSystemDisabled(system),
    hidden,
    visibility: { hidden, hiddenReason: system.metadata?.hiddenReason ?? (hidden ? "system-control" : undefined) },
    actualProductionUnitCount: architecture?.units.length ?? 0,
    legacyAggregate: !architecture,
    ...(architecture ? { productionArchitecture: architecture } : {}),
    metadata: portableValue(system.metadata ?? {}),
  };
}

function publicConversion(conversion: any) {
  return {
    ...conversion,
    inputs: publicReferences(conversion.inputs),
    outputs: publicReferences(conversion.outputs),
    metadata: portableValue(conversion.metadata ?? {}),
    producer: portableValue(conversion.producer ?? {}),
  };
}

function publicProductionUnit(unit: any, architecture: any) {
  const contract = architecture?.units?.find((item: any) => item?.unitId === unit?.productionUnit?.unitId);
  return {
    id: contract?.unitId ?? unit?.productionUnit?.unitId,
    stageKey: contract?.stageKey,
    name: contract?.name ?? unit?.name,
    purpose: contract?.purpose,
    primaryOperatorId: contract?.primaryOperatorId,
    primaryMachineId: contract?.primaryMachineId,
    inputs: contract?.inputs ?? [],
    outputs: contract?.outputs ?? [],
    retryBoundary: contract?.retryBoundary ?? "unit",
    archivePolicy: contract?.archivePolicy ?? "retain",
    boundaryReasons: contract?.boundaryReasons ?? [],
    automation: contract?.automation ?? { preferredMode: "agent", replacementMode: "program", replaceable: true, deterministicInput: true },
    operator: contract?.primaryOperatorId ? { id: contract.primaryOperatorId } : undefined,
    machine: contract?.primaryMachineId ? { id: contract.primaryMachineId } : undefined,
  };
}

function publicProjectSource(source: any) {
  const { localFolder: _localFolder, fileRef, ...portableSource } = source;
  return {
    ...portableSource,
    ...(fileRef === undefined ? {} : { fileRef: publicReference(fileRef) }),
    repoUrl: repositoryReference(source.repoUrl),
    metadata: portableValue(source.metadata ?? {}),
  };
}

function publicProjectSourceDetails(project: any) {
  if (!project) return undefined;
  const metadata = portableValue(project.metadata ?? {}) as Record<string, unknown>;
  return {
    project_id: project.id,
    project_name: project.name,
    requirements: typeof metadata.requirements === "string" ? metadata.requirements : undefined,
    metadata,
    sources: Array.isArray(project.sources) ? project.sources.map(publicProjectSource) : [],
    created_at: project.createdAt,
    updated_at: project.updatedAt,
  };
}

function publicProject(project: any) {
  return {
    ...project,
    metadata: portableValue(project.metadata ?? {}),
    sources: Array.isArray(project.sources) ? project.sources.map(publicProjectSource) : [],
    secretRequests: Array.isArray(project.secretRequests)
      ? project.secretRequests.map((request: any) => {
        const { vaultRef: _vaultRef, ...publicRequest } = request;
        return { ...publicRequest, metadata: portableValue(request.metadata ?? {}) };
      })
      : [],
  };
}

function publicArtifact(record: any) {
  const files = Array.isArray(record.files) ? record.files.map((file: any) => {
    const view = publicArtifactFile(file);
    const digest = typeof file?.digest === "string" && /^sha256:[0-9a-f]{64}$/.test(file.digest) ? file.digest : undefined;
    return digest ? { ...view, download: `/api/v1/projects/${encodeURIComponent(record.projectId)}/artifacts/${encodeURIComponent(record.id)}/files/${digest}` } : view;
  }) : record.files;
  const contentDigest = typeof record.metadata?.content_digest === "string" ? record.metadata.content_digest : Array.isArray(record.files) && record.files.length === 1 && typeof record.files[0]?.digest === "string" ? record.files[0].digest : undefined;
  return {
    ...record,
    metadata: portableValue(record.metadata ?? {}),
    files,
    inputs: publicReferences(record.inputs),
    outputs: publicReferences(record.outputs),
    lineage: publicReferences(record.lineage),
    project_id: record.projectId,
    source_id: record.sourceId,
    record_type: record.recordType,
    has_content: hasAssetContent(record),
    schema: typeof record.metadata?.schema === "string" ? record.metadata.schema : BUSINESS_RECORD_SCHEMA,
    content_digest: contentDigest,
    validation_epoch: validationEpoch(record),
    created_at: record.createdAt,
  };
}

function validationEpoch(record: any): string | undefined {
  const metadata = record?.metadata && typeof record.metadata === "object" && !Array.isArray(record.metadata) ? record.metadata as Record<string, unknown> : {};
  const value = metadata.validation_epoch ?? metadata.epoch;
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function publicSecretRequest(secret: any) {
  const checks = Array.isArray(secret.metadata?.checks)
    ? secret.metadata.checks.filter((item: unknown): item is string => typeof item === "string" && item.trim().length > 0).map((item: string) => redactText(item))
    : [];
  return {
    id: secret.id,
    key: secret.name,
    configured: secret.status === "available",
    status: secret.status,
    usage_scope: secret.metadata.scope,
    kind: secret.metadata.kind,
    source_tool: secret.metadata.tool,
    agent_generated_checks: checks,
    request: {
      id: secret.id,
      project_id: secret.projectId,
      project_name: secret.projectName,
      status: secret.status,
      purpose: secret.metadata.purpose,
      scope: secret.metadata.scope,
    },
  };
}

function publicArtifactFile(file: unknown): Record<string, unknown> {
  const portable = portableValue(file);
  if (!portable || typeof portable !== "object" || Array.isArray(portable)) return {};
  const value = { ...(portable as Record<string, unknown>) };
  const ref = typeof value.ref === "string" ? value.ref : undefined;
  if (ref?.startsWith("file://")) value.ref = "[REDACTED]";
  const path = typeof value.path === "string" ? value.path : undefined;
  if (path === "[REDACTED]" || (path && /^(?:[A-Za-z]:[\\/]|[\\/]{1,2})/.test(path))) delete value.path;
  return value;
}

function publicReference(value: unknown): unknown {
  const portable = portableValue(value);
  if (typeof portable !== "string") return portable;
  if (/^(?:file|data|blob|javascript):/i.test(portable)
    || /^(?:[A-Za-z]:[\\/]|[\\/]{1,2})/.test(portable)) return "[REDACTED]";
  return portable;
}

function publicReferences(value: unknown): unknown[] {
  return Array.isArray(value) ? value.map(publicReference) : [];
}

function assetPageLimit(raw: string): number | undefined {
  return /^(?:[1-9][0-9]?|100)$/.test(raw) ? Number(raw) : undefined;
}

function decodeAssetCursor(token: string): AssetCursor | undefined {
  if (token.length > 4096 || !/^[A-Za-z0-9_-]+$/.test(token)) return;
  try {
    const value = JSON.parse(Buffer.from(token, "base64url").toString("utf8"));
    if (value?.v !== 1 || typeof value.createdAt !== "string" || value.createdAt.length === 0) return;
    if (value.source === "business" && typeof value.id === "string" && value.id.length > 0) {
      return { source: "business", createdAt: value.createdAt, id: value.id };
    }
    if (value.source === "legacy" && typeof value.rowId === "string" && /^[A-Za-z0-9._:-]{1,255}$/.test(value.rowId)) {
      return { source: "legacy", createdAt: value.createdAt, rowId: value.rowId };
    }
  } catch { return; }
}

function webAssetPage(store: SqliteStore, limit: number, older?: AssetCursor, filter: AssetFilter = "all") {
  return store.db.transaction(() => {
    const page = store.assetPage(limit, older, filter);
    return {
      items: projectWebAssets(store, page.business, page.legacy).sort((left, right) => left.created_at.localeCompare(right.created_at)).reverse(),
      total: page.total,
      olderCursor: page.older ? Buffer.from(JSON.stringify({ v: 1, ...page.older })).toString("base64url") : null,
    };
  })();
}

function webAssets(store: SqliteStore, limit?: number) {
  const records = store.listAllArtifacts(limit);
  return projectWebAssets(store, records, store.legacyArtifacts(limit === undefined ? undefined : limit - records.length));
}

function projectWebAssets(store: SqliteStore, records: Artifact[], archived: Artifact[]) {
  const legacy = archived.map((record) => {
    const document = record.metadata?.document && typeof record.metadata.document === "object" ? record.metadata.document as Record<string, unknown> : {};
    return {
      id: record.id,
      type: typeof document.kind === "string" ? document.kind : record.kind,
      record_type: document.record_type === "material" ? "material" : "artifact",
      has_content: false,
      ref: typeof document.ref === "string" ? document.ref : record.ref,
      title: typeof document.title === "string" ? document.title : undefined,
      description: typeof document.description === "string" ? document.description : undefined,
      summary: typeof document.summary === "string" ? document.summary : undefined,
      purpose: typeof document.purpose === "string" ? document.purpose : undefined,
      status: typeof document.status === "string" ? document.status : undefined,
      validation_epoch: validationEpoch({ metadata: document.metadata }),
      files: Array.isArray(document.files) ? document.files.map(publicArtifactFile) : [],
      inputs: publicReferences(document.inputs),
      outputs: publicReferences(document.outputs),
      lineage: publicReferences(document.lineage),
      sealed: true,
      expired: false,
      created_at: record.createdAt,
      producer: document.producer,
      source: { node: typeof document.producer === "object" && document.producer ? (document.producer as Record<string, unknown>).machine ?? (document.producer as Record<string, unknown>).operator : undefined },
    };
  });
  const grants = new Map(store.artifactFileGrants(null, records.map(({ id }) => id))
    .map(({ artifactId, position, digest }) => [`${artifactId}:${position}`, digest]));
  const projects = store.assetProjects(records);
  const business = records.map((record) => {
    const project = projects.get(record.projectId);
    return {
      ...(record.kind === "project.source" ? { project_source: publicProjectSourceDetails(project) } : {}),
      id: record.id,
      business_system_id: project?.businessSystemId,
      project_id: record.projectId,
      type: record.kind,
      record_type: record.recordType,
      has_content: hasAssetContent(record),
      ref: record.ref,
      title: record.kind === "project.source" && project?.name ? `${project.name} 项目来源` : record.title,
      description: record.description,
      summary: record.summary,
      purpose: record.purpose,
      status: record.status,
      validation_epoch: validationEpoch(record),
      files: (record.files ?? []).flatMap((file, position) => {
        if (typeof file?.ref !== "string") return [];
        const { ref, path, mediaType, digest } = file;
        const trustedDigest = grants.get(`${record.id}:${position}`);
        const download = trustedDigest
          ? `/api/v1/projects/${encodeURIComponent(record.projectId)}/artifacts/${encodeURIComponent(record.id)}/files/${trustedDigest}`
          : undefined;
        return [{ ...publicArtifactFile({ ref, path, mediaType, digest }), download }];
      }),
      inputs: publicReferences(record.inputs),
      outputs: publicReferences(record.outputs),
      lineage: publicReferences(record.lineage),
      sealed: ["sealed", "produced", "completed"].includes(record.status ?? ""),
      expired: false,
      created_at: record.createdAt,
      producer: record.producer,
      source: { node: record.producer?.machine ?? record.producer?.operator, run: typeof record.metadata.run_id === "string" ? record.metadata.run_id : record.producer?.runId },
    };
  });
  return [...legacy, ...business];
}

function portableValue(value: unknown, key = ""): any {
  if (/(secret|token|password|api[_-]?key|authorization|cookie|local[_-]?folder|host[_-]?path)/i.test(key)) return "[REDACTED]";
  if (typeof value === "string") {
    if (/(?:^|[_-])path$/i.test(key) && /^(?:[A-Za-z]:[\\/]|[\\/]{1,2})/.test(value)) return "[REDACTED]";
    if (/^file:/i.test(value)) return "[REDACTED]";
    return redactText(value);
  }
  if (Array.isArray(value)) return value.map((item) => portableValue(item));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, portableValue(item, name)]));
  return value;
}

/**
 * Project the Registry's Lines into the factory-level graph. Business systems
 * remain the compatibility projection when no Registry is configured. A Line
 * is the workarea identity at this level, while Station and Machine facts are
 * used to derive explicit material edges between Lines.
 */
async function factoryGraphProjection(store: SqliteStore, storageRoot: string) {
  const businessGraph = businessFactoryGraphProjection(store);
  const snapshot = await factoryRegistrySnapshot(store, storageRoot);
  if (!snapshot) return businessGraph;
  const recycledIds = new Set(store.db.query<{ business_system_id: string }>("SELECT business_system_id FROM business_recycle_bin").all().map(row => row.business_system_id));
  const lineKeys = snapshot.keys("Line").filter(key => !recycledIds.has(key));
  const activity = registryLineActivity(store, lineKeys, "factory");
  const activeByLine = legacyActiveUnitsByLine(store);

  const lines = lineKeys.map((lineKey, index) => {
    const document = snapshot.doc(lineKey);
    const spec = document?.spec && typeof document.spec === "object" ? document.spec as Record<string, unknown> : {};
    const metadata = document?.metadata && typeof document.metadata === "object" ? document.metadata as Record<string, unknown> : {};
    const facts = activity.get(lineKey);
    const latest = facts?.latest;
    const status = lineStatus(latest?.state);
    const steps = spec.steps && typeof spec.steps === "object" && !Array.isArray(spec.steps) ? Object.keys(spec.steps) : [];
    const references = lineReferences(snapshot, spec);
    return {
      id: lineKey,
      type: "workarea",
      group: "factory",
      label: typeof metadata.name === "string" && metadata.name.trim() ? metadata.name : lineName(lineKey),
      position: { x: 180 + (index % 3) * 300, y: 160 + Math.floor(index / 3) * 200 },
      status,
      metadata: {
        line: lineKey,
        brief: `${steps.length} 个执行步骤`,
        stations: references.stations,
        machines: references.machines,
        active: activeByLine.get(lineKey) ?? 0,
        runs: facts?.runs ?? 0,
        latest: latest?.id ?? null,
        exception: facts?.exceptions ?? 0,
      },
    };
  });
  const statusByLine = new Map(lines.map((node) => [node.id, String(node.status)]));
  const edges = factoryLineEdges(snapshot, lines.map((node) => node.id)).map((edge) => ({
    ...edge,
    status: statusByLine.get(String(edge.target)) === "exception" || statusByLine.get(String(edge.source)) === "exception"
      ? "exception" : statusByLine.get(String(edge.source)) === "running" || statusByLine.get(String(edge.target)) === "running"
        ? "running" : statusByLine.get(String(edge.target)) === "ready" ? "ready" : edge.status,
  }));
  const businessIds = new Set(businessGraph.nodes.map((node) => node.id));
  const registryNodes = lines.filter((line) => !businessIds.has(line.id));
  const offset = 200 * Math.ceil(lines.length / 3);
  return {
    scope: "factory",
    id: "factory",
    title: "工厂",
    nodes: [...registryNodes, ...businessGraph.nodes.map((node) => ({ ...node, position: { ...node.position, y: node.position.y + offset } }))],
    edges: [...edges, ...businessGraph.edges],
    metadata: {
      projection: "web_read_model.registry",
      static_source: "registry Line, Station and Machine",
      runtime_source: "legacy runs and BusinessRun records",
    },
  };
}

function lineReferences(snapshot: Snapshot, line: Record<string, unknown>): { stations: string[]; machines: string[] } {
  const stations = new Set<string>();
  const machines = new Set<string>();
  const steps = line.steps && typeof line.steps === "object" && !Array.isArray(line.steps) ? Object.values(line.steps) : [];
  for (const rawStep of steps) {
    if (!rawStep || typeof rawStep !== "object" || typeof (rawStep as any).station !== "string") continue;
    try {
      const stationKey = snapshot.key("Station", (rawStep as any).station);
      const station = snapshot.spec(stationKey) as Record<string, unknown>;
      stations.add(stationKey);
      if (typeof station.machine === "string") machines.add(snapshot.key("Machine", station.machine));
    } catch {
      // Registry validation reports unresolved references. Keep the projection
      // available for the remaining valid steps.
    }
  }
  return { stations: [...stations].sort(), machines: [...machines].sort() };
}

async function factoryRegistrySnapshot(store: SqliteStore, storageRoot: string): Promise<Snapshot | undefined> {
  const configured = readGovernedRegistry(storageRoot)?.registry;
  if (!configured) return undefined;
  let context: Context | undefined;
  try {
    context = Context.open(storageRoot, { clock: store.clock, database: store.db });
    const epochs = await EpochStore.open(context, { registry: configured });
    const active = epochs.pointers().active;
    if (active) return await epochs.materialize(active);
  } catch {
    // A non-Git example Registry or an uninitialized epoch falls through to
    // the configured working tree for compatibility with local installations.
  } finally {
    context?.close();
  }
  const candidates: string[] = [configured];
  // The governed Registry is the authoritative factory source. Avoid probing
  // business-system rows when it is absent, preserving the compatibility
  // projection's query shape for installations without a Registry.
  for (const candidate of [...new Set(candidates)]) {
    try {
      if (existsSync(candidate)) return await loadSnapshot(candidate);
    } catch {
      // A malformed or unavailable Registry must not make the Web read model
      // fail. The business-system compatibility projection is returned below.
    }
  }
  return undefined;
}

function legacyActiveUnitsByLine(store: SqliteStore): Map<string, number> {
  const database = store.legacy ?? store.db;
  if (!hasTable(database, "runs") || !hasTable(database, "run_nodes") || !hasTable(database, "jobs")) return new Map();
  const rows = database.query<{ line: string; node_id: string }>(`
    SELECT DISTINCT run.line, node.node_id
    FROM jobs AS job JOIN run_nodes AS node ON node.job_id=job.id JOIN runs AS run ON run.id=node.run_id
    WHERE job.state='RUNNING' AND node.state='SUBMITTED'
  `).all();
  const lineNodes = new Map<string, Set<string>>();
  for (const { line, node_id } of rows) {
    const key = line.startsWith("Line:") ? line : "Line:" + line;
    const ids = lineNodes.get(key) ?? new Set<string>();
    ids.add(node_id);
    lineNodes.set(key, ids);
  }
  return new Map([...lineNodes].map(([line, ids]) => [line, ids.size]));
}

function lineStatus(state: string | undefined): string {
  if (!state) return "unknown";
  // FAILING is an exception state even though the run may still be active.
  const normalized = state.toUpperCase();
  if (["FAILED", "FAILING"].includes(normalized)) return "exception";
  if (["PENDING", "RUNNING", "CANCELLING", "QUEUED"].includes(normalized)) return normalized === "QUEUED" ? "waiting" : "running";
  if (["SUCCEEDED", "COMPLETED"].includes(normalized)) return "ready";
  return normalized.toLowerCase();
}

function lineName(lineKey: string): string {
  return lineKey.split(":", 2).at(-1)?.split("@", 1)[0] ?? lineKey;
}

function factoryLineEdges(snapshot: Snapshot, lineKeys: string[]) {
  const inputs = new Map<string, Set<string>>();
  const outputs = new Map<string, Set<string>>();
  for (const lineKey of lineKeys) {
    const line = snapshot.spec(lineKey) as Record<string, unknown>;
    const interfaceSpec = line.interface && typeof line.interface === "object" ? line.interface as Record<string, unknown> : {};
    inputs.set(lineKey, declaredPortTypes(interfaceSpec.inputs));
    const lineOutputs = new Set<string>();
    const steps = line.steps && typeof line.steps === "object" && !Array.isArray(line.steps) ? Object.values(line.steps) : [];
    for (const rawStep of steps) {
      if (!rawStep || typeof rawStep !== "object" || typeof (rawStep as any).station !== "string") continue;
      try {
        const station = snapshot.spec(snapshot.key("Station", (rawStep as any).station)) as Record<string, unknown>;
        for (const type of declaredPortTypes(station.outputs)) lineOutputs.add(type);
      } catch {
        // Invalid references are handled by Registry validation. Ignore one
        // unavailable station when producing a read-only projection.
      }
    }
    outputs.set(lineKey, lineOutputs);
  }
  const edges: Array<Record<string, unknown>> = [];
  for (const source of lineKeys) for (const target of lineKeys) {
    if (source === target) continue;
    const shared = [...(outputs.get(source) ?? [])].filter((type) => inputs.get(target)?.has(type)).sort();
    if (!shared.length) continue;
    edges.push({ id: `${source}:to:${target}`, source, target, kind: "material", condition: `类型为 ${shared[0]}`, status: "unknown", metadata: { types: shared } });
  }
  return edges;
}

function declaredPortTypes(value: unknown): Set<string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return new Set();
  const found = new Set<string>();
  for (const declaration of Object.values(value as Record<string, unknown>)) {
    if (typeof declaration === "string" && declaration) found.add(declaration);
    else if (declaration && typeof declaration === "object" && typeof (declaration as any).type === "string") found.add((declaration as any).type);
  }
  return found;
}

async function registryWorkareaProjection(store: SqliteStore, storageRoot: string, lineKey: string) {
  const snapshot = await factoryRegistrySnapshot(store, storageRoot);
  if (!snapshot || !snapshot.keys("Line").includes(lineKey)) return undefined;
  const line = snapshot.spec(lineKey) as Record<string, unknown>;
  const steps = line.steps && typeof line.steps === "object" && !Array.isArray(line.steps)
    ? Object.entries(line.steps) : [];
  const runtimes = new Set<string>();
  const machines = new Set<string>();
  const internalSteps: Array<Record<string, unknown>> = [];
  for (const [stepName, rawStep] of steps) {
    if (!rawStep || typeof rawStep !== "object" || typeof (rawStep as any).station !== "string") continue;
    const stationKey = snapshot.key("Station", (rawStep as any).station);
    const station = snapshot.spec(stationKey) as Record<string, unknown>;
    const operator = station.operator && typeof station.operator === "object" ? station.operator as Record<string, unknown> : {};
    const runtime = typeof operator.runtime === "string" ? operator.runtime : typeof station.operator === "string" ? station.operator : "operator:" + stepName;
    const machine = typeof station.machine === "string" ? snapshot.key("Machine", station.machine) : "Machine:" + stepName;
    runtimes.add(runtime);
    machines.add(machine);
    internalSteps.push({ name: stepName, station: stationKey, operator: runtime, machine, status: "unknown" });
  }
  const latest = registryLineActivity(store, [lineKey], "workarea").get(lineKey)?.latest;
  const status = lineStatus(latest?.state);
  for (const step of internalSteps) step.status = status;
  const operatorId = "Operator:" + lineKey;
  const machineId = "Machine:" + lineKey;
  const nodes: Array<Record<string, unknown>> = [
    { id: operatorId, type: "operator", group: lineKey, label: "Operator", position: { x: 170, y: 160 }, status, metadata: { line: lineKey, runtimes: [...runtimes].sort(), step_count: internalSteps.length, internal_steps: internalSteps, recent_status: latest?.state ?? "unknown" } },
    { id: machineId, type: "machine", group: lineKey, label: lineName(lineKey), position: { x: 470, y: 160 }, status, metadata: { line: lineKey, machines: [...machines].sort(), step_count: internalSteps.length, internal_steps: internalSteps, recent_status: latest?.state ?? "unknown" } },
  ];
  const edges: Array<Record<string, unknown>> = [{ id: operatorId + ":to:" + machineId, source: operatorId, target: machineId, kind: "material", condition: "Operator 驱动项目机器", status, metadata: { line: lineKey, steps: internalSteps.map(({ name, station }) => ({ name, station })) } }];
  return {
    scope: "workarea", id: lineKey, title: lineName(lineKey), nodes, edges,
    metadata: { projection: "web_read_model.registry_line", line: lineKey, source: "Line, Station, Machine, runs", runtime_status: status },
  };
}

function graphProjection(store: SqliteStore, scope: string, workarea: string | null, production?: {
  units: ReturnType<SqliteStore["listBusinessUnits"]>;
  architecture: NonNullable<ReturnType<typeof readBusinessArchitecture>>;
  validation: ReturnType<typeof validateBusinessArchitecture>;
}) {
  if (scope === "workarea" && workarea) {
    const selectedSystem = store.getBusinessSystem(workarea);
    const units = selectedSystem ? production?.units ?? store.listBusinessUnits(selectedSystem.id) : [];
    const architecture = selectedSystem ? production?.architecture ?? readBusinessArchitecture(selectedSystem) : undefined;
    if (selectedSystem && architecture) {
      const validation = production?.validation ?? validateBusinessArchitecture(architecture, units);
      const profiles = store.listHarnessProfiles();
      const operatorById = new Map(units.filter((unit) => unit.kind === "operator").map((unit) => [unit.id, unit]));
      const nodes = architectureGraph(architecture).nodes.map((node, index) => {
        const unit = operatorById.get(String(node.id));
        const machine = validation.machineReadiness[index];
        return {
          ...node,
          group: selectedSystem.id,
          position: { x: 170, y: 130 + index * 180 },
          status: !unit || unit.status === "ready" && !machine.ready ? "blocked" : unit.status === "pending" ? "waiting" : unit.status,
          metadata: { productionUnitId: node.productionUnitId, stageKey: node.stageKey, primaryMachineId: node.primaryMachineId, visibility: { hidden: businessSystemHidden(selectedSystem), hiddenReason: selectedSystem.metadata.hiddenReason ?? (businessSystemHidden(selectedSystem) ? "system-control" : undefined) } },
          ...(unit ? { operatorBinding: operatorBindingView(unit, profiles) } : {}),
        };
      });
      return {
        scope: "workarea", id: workarea, title: selectedSystem.name, nodes,
        edges: architectureGraph(architecture).edges,
        metadata: {
          ...packageProjection(selectedSystem),
          productionArchitecture: architecture,
          productionUnitCount: architecture.units.length,
          visibility: { hidden: businessSystemHidden(selectedSystem), hiddenReason: selectedSystem.metadata.hiddenReason ?? (businessSystemHidden(selectedSystem) ? "system-control" : undefined) },
          architectureWarnings: validation.warnings,
          ...(selectedSystem.metadata.graphReleaseId ? { graphReleaseId: selectedSystem.metadata.graphReleaseId } : {}),
          inputParameters: businessRunParameters(architecture),
        },
      };
    }
    const operatorUnits = units.filter((unit) => unit.kind === "operator");
    const selectedProjects = operatorUnits.length ? [] : store.listProjects(workarea);
    // A workarea link can also refer directly to a project from an earlier layout.
    if (!operatorUnits.length) {
      const directProject = store.getProject(workarea);
      if (directProject && directProject.businessSystemId !== workarea) {
        selectedProjects.push(directProject);
        selectedProjects.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
      }
    }
    const storedGraph = selectedSystem?.metadata.graph && typeof selectedSystem.metadata.graph === "object" ? selectedSystem.metadata.graph as { nodes?: unknown; edges?: unknown } : undefined;
    const released = typeof selectedSystem?.metadata.graphReleaseId === "string" && Array.isArray(storedGraph?.nodes);
    const storedNodes = Array.isArray(storedGraph?.nodes) ? storedGraph.nodes.filter((node): node is Record<string, any> => Boolean(node && typeof node === "object" && typeof (node as any).id === "string")) : [];
    const alias = new Map([["operator", units.find((unit) => unit.kind === "operator" && unit.status !== "archived")?.id], ["machine", units.find((unit) => unit.kind === "machine" && unit.status !== "archived")?.id]]);
    const storedById = new Map<string, Record<string, any>>();
    for (const node of storedNodes) {
      const id = alias.get(node.id) ?? node.id;
      if (!storedById.has(id)) storedById.set(id, node);
    }
    const profiles = operatorUnits.length ? store.listHarnessProfiles() : [];
    const projectedUnits = released ? units.filter((unit) => unit.status !== "archived" && storedById.has(unit.id)) : units;
    const authoredPositions = new Map(projectedUnits.flatMap(({ id }) => {
      const position = storedById.get(id)?.position;
      return Number.isFinite(position?.x) && Number.isFinite(position?.y) ? [[id, { x: position.x, y: position.y }] as const] : [];
    }));
    const occupied = [...authoredPositions.values()];
    const unitPosition = (unit: typeof projectedUnits[number]) => {
      const authored = authoredPositions.get(unit.id);
      if (authored) return authored;
      const x = unit.kind === "operator" ? 170 : 470;
      let y = 130;
      while (occupied.some((position) => Math.abs(x - position.x) < 210 && Math.abs(y - position.y) < 130)) y += 180;
      const position = { x, y };
      occupied.push(position);
      return position;
    };
    const nodes = units.length || released ? projectedUnits.map((unit) => {
      const saved = storedById.get(unit.id);
      return {
      id: unit.id,
      type: unit.kind,
      group: unit.projectId ?? unit.businessSystemId,
      label: released && typeof saved?.label === "string" ? redactText(saved.label) : unit.kind === "operator" ? "Operator" : unit.name,
      position: unitPosition(unit),
      status: unit.status === "pending" ? "waiting" : unit.status,
      metadata: { ...(portableValue(unit.metadata ?? {}) as Record<string, unknown>), project: unit.name, harness: unit.harnessRuntime, model: unit.model, source_kind: unit.metadata.source_kind },
      ...(unit.kind === "operator" ? { operatorBinding: operatorBindingView(unit, profiles) } : {}),
      };
    }) : selectedProjects.flatMap((project, index) => [
      { id: `${project.id}:operator`, type: "operator", group: project.id, label: "Operator", position: { x: 170, y: 130 + index * 180 }, status: "ready", metadata: { project: project.name, harness: "official" } },
      { id: `${project.id}:machine`, type: "machine", group: project.id, label: project.name, position: { x: 470, y: 130 + index * 180 }, status: "ready", metadata: { project: project.name, sources: project.sources.length } },
    ]);
    const validNodeIds = new Set(nodes.map((node) => node.id));
    const storedEdges = Array.isArray(storedGraph?.edges) ? storedGraph.edges.flatMap((edge): Array<Record<string, any>> => {
      if (!edge || typeof edge !== "object" || typeof (edge as any).source !== "string" || typeof (edge as any).target !== "string") return [];
      const source = alias.get((edge as any).source) ?? (edge as any).source;
      const target = alias.get((edge as any).target) ?? (edge as any).target;
      return typeof source === "string" && typeof target === "string" && validNodeIds.has(source) && validNodeIds.has(target) ? [{ ...edge, source, target }] : [];
    }) : [];
    const authoredEdges = Array.isArray(storedGraph?.edges);
    const edges = authoredEdges ? storedEdges.map((edge) => ({ id: typeof edge.id === "string" ? edge.id : `${edge.source}:${edge.target}`, source: edge.source, target: edge.target, kind: edge.kind ?? "material", condition: edge.condition, status: edge.status ?? "ready" })) : operatorUnits.length ? operatorUnits.map((unit) => ({ id: `${unit.id}:machine-to-operator`, source: `${unit.projectId}:machine`, target: unit.id, kind: "material", condition: "项目物料", status: "ready" })) : selectedProjects.map((project) => ({ id: `${project.id}:machine-to-operator`, source: `${project.id}:machine`, target: `${project.id}:operator`, kind: "material", condition: "项目物料", status: "ready" }));
    const inputParameters = businessRunParameters(storedGraph);
    const workareaMetadata = selectedSystem ? {
      ...packageProjection(selectedSystem),
      ...(selectedSystem.status !== "active" ? { workarea_status: selectedSystem.status } : {}),
      ...(businessSystemHidden(selectedSystem) ? { hidden: true } : {}),
      ...(selectedSystem ? { visibility: { hidden: businessSystemHidden(selectedSystem), hiddenReason: selectedSystem.metadata.hiddenReason ?? (businessSystemHidden(selectedSystem) ? "system-control" : undefined) } } : {}),
      actualProductionUnitCount: 0,
      ...(released ? { graphReleaseId: selectedSystem.metadata.graphReleaseId } : {}),
      ...(inputParameters.length ? { inputParameters } : {}),
    } : undefined;
    return { scope: "workarea", id: workarea, title: selectedSystem?.name ?? workarea, nodes, edges,
      ...(workareaMetadata ? { metadata: workareaMetadata } : {}) };
  }
  return businessFactoryGraphProjection(store);
}

function businessFactoryGraphProjection(store: SqliteStore, principal?: AuthPrincipal, projectId?: string) {
  const systems = store.listBusinessSystemSummaries(true).filter((system) => !system.hidden);
  const counts = factoryWorkareaCounts(store.db.query<FactoryWorkareaCountRow>(factoryWorkareaCountsQuery(store.db.dialect)).all(),
    (systemId, assignedProjectId) => (!projectId || assignedProjectId === projectId)
      && (!principal || canAccessSystem(principal, systemId)
        || Boolean(assignedProjectId && (principal.projects?.has("*") || principal.projects?.has(assignedProjectId)))));
  const nodes = systems.map((system, index) => ({
    id: system.id, type: "workarea", group: "factory", label: system.name,
    position: { x: 180 + (index % 3) * 300, y: 160 + Math.floor(index / 3) * 200 },
    status: system.status === "active" ? "ready" : system.status,
    metadata: {
      description: system.description, ...(counts.get(system.id) ?? { active: 0, project_count: 0 }),
      ...(system.status !== "active" ? { workarea_status: system.status } : {}),
      can_delete: !principal || canMutate(principal, "foreman") && canAccessSystem(principal, system.id),
    },
  }));
  return { scope: "factory", id: "factory", title: "工厂", nodes, edges: factoryLinkEdges(store.listFactoryLinks(), new Set(nodes.map((node) => node.id))) };
}

export function validateDag(value: unknown): string | undefined {
  if (!value || typeof value !== "object") return "graph must be an object";
  const graph = value as { nodes?: unknown; edges?: unknown };
  if (!Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) return "graph requires nodes and edges arrays";
  const incoming = new Map<string, number>();
  for (const node of graph.nodes) {
    if (!node || typeof node !== "object" || typeof (node as any).id !== "string" || !(node as any).id) return "every graph node requires an id";
    if (incoming.has((node as any).id)) return "graph node ids must be unique";
    incoming.set((node as any).id, 0);
  }
  const next = new Map<string, string[]>();
  for (const edge of graph.edges) {
    if (!edge || typeof edge !== "object" || typeof (edge as any).source !== "string" || typeof (edge as any).target !== "string") return "every graph edge requires source and target";
    const source = (edge as any).source as string;
    const target = (edge as any).target as string;
    const count = incoming.get(target);
    if (!incoming.has(source) || count === undefined) return "graph edges must reference existing nodes";
    const successors = next.get(source);
    if (successors) successors.push(target);
    else next.set(source, [target]);
    incoming.set(target, count + 1);
  }
  const ready: string[] = [];
  for (const [id, count] of incoming) if (count === 0) ready.push(id);
  for (let index = 0; index < ready.length; index += 1) {
    for (const target of next.get(ready[index]) ?? []) {
      const count = incoming.get(target)! - 1;
      incoming.set(target, count);
      if (count === 0) ready.push(target);
    }
  }
  return ready.length === incoming.size ? undefined : "graph must be acyclic";
}

function validateBusinessGraph(store: SqliteStore, businessSystemId: string, value: unknown): string | undefined {
  if (!store.getBusinessSystem(businessSystemId)) return "business system was not found";
  const generic = validateDag(value);
  if (generic) return generic;
  const graph = value as { nodes: Array<Record<string, unknown>>; edges: Array<Record<string, unknown>> };
  const units = store.listBusinessUnits(businessSystemId);
  if (!units.length) return undefined;
  // Pre-M18 authored graphs may omit node types. They can use only the two
  // stable presentation aliases below, while every other node is rejected.
  const byId = new Map(units.map((unit) => [unit.id, unit]));
  const aliases = new Set(["operator", "machine"]);
  for (const node of graph.nodes) {
    const id = node.id;
    if (typeof id !== "string" || (!byId.has(id) && !aliases.has(id))) return "graph nodes must reference business units in the current system";
    const type = node.type;
    if (type !== undefined && aliases.has(id) && type !== id) return "graph node type must match its business unit alias";
    if (type !== undefined && byId.has(id) && type !== byId.get(id)!.kind) return "graph node type must match its business unit";
  }
  for (const edge of graph.edges) {
    if (edge.source === edge.target) return "graph edges cannot connect a node to itself";
    if (edge.kind !== undefined && !["material", "condition", "default", "aggregate"].includes(String(edge.kind))) return "graph edge kind must be material, condition, default, or aggregate";
    if (typeof edge.source !== "string" || typeof edge.target !== "string" || (!byId.has(edge.source) && !aliases.has(edge.source)) || (!byId.has(edge.target) && !aliases.has(edge.target))) {
      return "graph edges must reference business units in the current system";
    }
  }
  return undefined;
}

async function readJson(request: Request): Promise<Record<string, any>> {
  try { const value = await request.json(); return value && typeof value === "object" ? value as Record<string, any> : {}; } catch { return {}; }
}

async function saveProjectUploads(root: string, warehouse: Warehouse, store: SqliteStore, files: File[]) {
  const temp = join(root, "tmp");
  mkdirSync(temp, { recursive: true });
  const stage = mkdtempSync(join(temp, "intake-"));
  try {
    const registered: Array<{ name: string; digest: string; ref: string }> = [];
    for (const [index, file] of files.entries()) {
      const path = join(stage, String(index));
      await Bun.write(path, file);
      const digest = await warehouse.putFile(path);
      store.recordIntakeUpload(digest, file.size);
      registered.push({ name: file.name, digest, ref: `cas://${digest}` });
    }
    return registered;
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

type LogVisibility = ReturnType<typeof webLogVisibility>;
type EventLookups = ProjectLookup & Pick<SqliteStore, "db" | "talkMessageMetadata"> & {
  getBusinessRun(id: string): { businessSystemId: string } | undefined;
  getForemanMessage(id: string): { messageId: string } | undefined;
};

function logBatch(store: SqliteStore, limit: number, cursor: number | undefined, visible: LogVisibility,
  category: WebLogCategory, firstBatch: boolean, forward = false) {
  if ((store.db.dialect ?? "sqlite") === "sqlite" && (visible || category !== "all")) {
    const { sql, params } = sqliteLogQuery(visible?.candidates, category, limit, cursor, forward, firstBatch);
    const rows = store.db.query<LogRow>(sql).all(...params);
    const events = (forward ? rows : rows.reverse()).map(logEvent);
    if (visible) {
      const pending = visible.owners.pending(events);
      if (pending) visible.owners.fill(store.db.query<OwnerRow>(logOwnerQuery).all(...pending));
    }
    return events;
  }
  return forward ? store.eventsAfter(cursor, limit) : store.recentEvents(limit, cursor);
}

function webLogs(store: SqliteStore, limit: number, since?: number, visible?: LogVisibility) {
  store.syncLegacyEvents();
  if (visible || since !== undefined) {
    const events: Event[] = [];
    const pageSize = Math.max(limit, 100);
    if (visible && since === undefined) {
      let before: number | undefined;
      while (events.length < limit) {
        const page = logBatch(store, pageSize, before, visible, "all", before === undefined);
        if (!page.length) break;
        events.unshift(...page.filter(visible.allows));
        if (page.length < pageSize) break;
        before = page[0]!.seq;
      }
      return events.slice(-limit).map((event) => ({ id: event.id, seq: event.seq, cursor: String(event.seq), kind: event.type, at: event.createdAt, data: portableValue(publicForemanEventData(event.type, event.data)) }));
    }
    let cursor = since ?? 0;
    while (true) {
      const page = logBatch(store, pageSize, cursor, visible, "all", cursor === since, true);
      events.push(...(visible ? page.filter(visible.allows) : page));
      if (page.length < pageSize || events.length >= limit) break;
      cursor = page.at(-1)!.seq;
    }
    events.length = Math.min(events.length, limit);
    return events.map((event) => ({ id: event.id, seq: event.seq, cursor: String(event.seq), kind: event.type, at: event.createdAt, data: portableValue(publicForemanEventData(event.type, event.data)) }));
  }
  const recent = store.recentEvents(limit);
  const bridged = recent.filter((event) => event.type.startsWith("legacy.")
    && event.data && typeof event.data === "object" && !Array.isArray(event.data)
    && (event.data as Record<string, unknown>).source === "legacy");
  const bridgedIds = new Set(bridged.map((event) => String((event.data as Record<string, unknown>).legacy_id ?? "")));
  return [...store.legacyEvents(limit).filter((event) => !bridgedIds.has(event.id)), ...recent]
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .filter((event) => since === undefined || event.seq > since)
    .slice(-limit)
    .map((event) => ({ id: event.id, seq: event.seq, cursor: String(event.seq), kind: event.type, at: event.createdAt, data: portableValue(publicForemanEventData(event.type, event.data)) }));
}

function webLogPage(
  store: SqliteStore,
  limit: number,
  before?: number,
  visible?: LogVisibility,
  category: WebLogCategory = "all",
) {
  store.syncLegacyEvents();
  const items: Event[] = [];
  const batchSize = Math.max(limit + 1, 100);
  let cursor = before;
  while (items.length <= limit) {
    const batch = logBatch(store, batchSize, cursor, visible, category, cursor === before);
    if (!batch.length) break;
    const filtered = batch.filter((event) => webLogCategoryMatches(event, category) && (!visible || visible.allows(event)));
    items.unshift(...filtered);
    if (batch.length < batchSize) break;
    cursor = batch[0]?.seq;
  }
  const page = items.slice(-limit);
  const first = page[0];
  return {
    items: page.map((event) => {
      const review = faultReviewEvent(event);
      return { id: event.id, exception: !review && isExceptionEvent(event), seq: event.seq, cursor: String(event.seq), kind: event.type,
        at: event.createdAt, data: portableValue(publicForemanEventData(event.type, event.data)), ...(review && { review }) };
    }),
    olderCursor: items.length > limit && first ? String(first.seq) : null,
    newerCursor: null,
  };
}

function webLogVisibility(store: SqliteStore, principal: AuthPrincipal | undefined, scope: WebReadScope, stream = false) {
  if (!scope.systemId && !scope.projectId && (!principal?.scoped || principal.role === "admin")) return undefined;
  // Cache for one finite request only. SSE must re-evaluate later changes to grants and ownership.
  const owners = new LogOwners();
  const lookup: EventLookups = stream ? store : {
    getProject: cacheLogLookup(id => owners.projects.has(id) ? owners.projects.get(id) : store.getProject(id)),
    getBusinessRun: cacheLogLookup(id => owners.runs.has(id) ? owners.runs.get(id) : store.getBusinessRun(id)),
    getForemanMessage: cacheLogLookup(id => owners.turns.has(id) ? owners.turns.get(id) : store.getForemanMessage(id)),
    talkMessageMetadata: cacheLogLookup(id => owners.metadata.get(id) ?? store.talkMessageMetadata(id)),
    db: store.db,
  };
  const allows = (event: Event) => {
    if (faultReviewEvent(event)) {
      const { runId, unitRunId } = faultReviewLocation(event);
      const target = runId && unitRunId ? owners.reviews.has(unitRunId) ? owners.review(runId, unitRunId)
        : store.db.query<FaultReviewScope>(selectFaultReviewScope).get(runId, unitRunId) : undefined;
      if (!target || scope.systemId && target.system_id !== scope.systemId || scope.projectId && target.project_id !== scope.projectId) return false;
      return !principal || (target.project_id ? canAccessProject(principal, lookup, target.project_id) : canAccessSystem(principal, target.system_id));
    }
    return eventInWebScope(lookup, event, scope) && (!principal || scopedEventVisible(principal, lookup, event));
  };
  return { owners, allows, candidates: logCandidates(scope.systemId, scope.projectId, principal) };
}

function eventInWebScope(store: EventLookups, event: Event, scope: WebReadScope): boolean {
  if (event.type === "foreman.plan-mode.updated") return true;
  if (!scope.systemId && !scope.projectId) return true;
  if (isFactoryLinkEvent(event.type)) {
    const link = parseFactoryLink(event.data);
    return Boolean(link && !scope.projectId && (scope.systemId === link.sourceSystemId || scope.systemId === link.targetSystemId));
  }
  const data = rowObject(event.data);
  let metadata = rowObject(data.metadata);
  const inboxId = data.inboxId ?? data.inbox_id ?? metadata.inbox_id ?? (event.type.startsWith("foreman.message.") ? data.id : undefined);
  if (typeof inboxId === "string") {
    const envelope = store.getForemanMessage(inboxId);
    if (envelope) metadata = { ...store.talkMessageMetadata(envelope.messageId), ...metadata };
  }
  const project = data.projectId ?? data.project_id ?? metadata.project_id ?? (event.type.startsWith("project.") ? data.id : undefined);
  const run = data.runId ?? data.run_id ?? metadata.run_id ?? (event.type.startsWith("business-run.") ? data.id : undefined);
  const system = data.businessSystemId ?? data.business_system_id ?? data.systemId ?? data.system_id ?? metadata.business_system_id
    ?? rowObject(data.binding).businessSystemId
    ?? (typeof project === "string" ? store.getProject(project)?.businessSystemId : undefined)
    ?? (typeof run === "string" ? store.getBusinessRun(run)?.businessSystemId : undefined)
    ?? (event.type.startsWith("business-system.") ? data.id : undefined);
  return (!scope.systemId || system === scope.systemId) && (!scope.projectId || project === scope.projectId);
}

function rowObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

async function constitutionProjection(root: string, store: SqliteStore) {
  const sourceView = await describedConstitution(store.db, constitutionView(root, store.getPlatformRecord(constitutionActiveKey)));
  const projection = { ...webConstitution(sourceView), source: sourceView.source, digest: sourceView.digest,
    rules: sourceView.rules, relations: sourceView.relations };
  const configured = readGovernedRegistry(root);
  if (!configured || process.env.MAO_CONSTITUTION_AUTHORITY_DIR?.trim()) return projection;
  let context: Context | undefined;
  try {
    context = Context.open(root);
    const epochs = await EpochStore.open(context, { registry: configured.registry });
    const active = epochs.pointers().active;
    if (!active) return { ...projection, available: false, status: "uninitialized", version: null };
    const row = context.db.query<{ kind: string; data: string; at: string }>(
      "SELECT kind,data,at FROM events WHERE kind LIKE 'epoch.%' ORDER BY seq DESC LIMIT 1",
    ).get();
    let recentChange: Record<string, unknown> | null = null;
    if (row) {
      try { recentChange = { kind: row.kind, at: row.at, ...portableValue(JSON.parse(row.data)) }; }
      catch { recentChange = { kind: row.kind, at: row.at }; }
    }
    return { ...projection, epoch: active, version: active, recent_change: recentChange };
  } catch {
    return { ...projection, available: false, status: "unavailable", version: null };
  } finally {
    context?.close();
  }
}

function scopedEventVisible(principal: AuthPrincipal, store: EventLookups, event: Event): boolean {
  if (event.type === "foreman.plan-mode.updated") return canMutate(principal, "foreman");
  if (!principal.scoped || principal.role === "admin") return true;
  if (isFactoryLinkEvent(event.type)) {
    const link = parseFactoryLink(event.data);
    return Boolean(link && canViewBusinessSystemProjection(principal, store, link.sourceSystemId) && canViewBusinessSystemProjection(principal, store, link.targetSystemId));
  }
  const data = event.data && typeof event.data === "object" && !Array.isArray(event.data) ? event.data as Record<string, unknown> : {};
  if (event.type === unitActivityChangedEvent) {
    if (typeof data.projectId === "string") return canAccessProject(principal, store, data.projectId);
    return typeof data.businessSystemId === "string" && canAccessSystem(principal, data.businessSystemId);
  }
  if (rowObject(data.metadata).foreman_session_id) return false;
  const turnEvent = event.type.startsWith("foreman.message.") || event.type === "foreman.session.failed";
  if (turnEvent || principal.role === "foreman" && (event.type.startsWith("foreman.") || event.type.startsWith("talk.foreman."))) {
    const envelopeId = data.inboxId ?? data.inbox_id ?? (turnEvent ? data.id : undefined);
    const envelope = typeof envelopeId === "string" ? store.getForemanMessage(envelopeId) : undefined;
    return Boolean(envelope && talkEnvelopeVisible(principal, store, envelope));
  }
  if (event.type.startsWith("foreman.")) {
    const id = data.inboxId ?? data.inbox_id;
    if (typeof id === "string") {
      const envelope = store.getForemanMessage(id);
      if (!envelope || !talkEnvelopeVisible(principal, store, envelope)) return false;
    }
  }
  const messageMetadata = data.metadata && typeof data.metadata === "object" && !Array.isArray(data.metadata) ? data.metadata as Record<string, unknown> : {};
  if (event.type === "talk.message.created" && typeof messageMetadata.project_id === "string") {
    return canAccessProject(principal, store, messageMetadata.project_id);
  }
  // Keep system-level events behind the full system grant even when they also name a project.
  const systemId = [data.businessSystemId, data.business_system_id, data.systemId, data.system_id, messageMetadata.business_system_id]
    .find(value => typeof value === "string");
  if (systemId !== undefined) return canAccessBusinessSystem(principal, store, systemId);
  const projectId = [data.projectId, data.project_id, messageMetadata.project_id].find(value => typeof value === "string");
  if (projectId !== undefined) return canAccessProject(principal, store, projectId);
  const runId = [data.runId, data.run_id].find(value => typeof value === "string");
  if (runId !== undefined) {
    const run = store.getBusinessRun(runId);
    return Boolean(run && canAccessSystem(principal, run.businessSystemId));
  }
  if (event.type.startsWith("business-system.") && typeof data.id === "string") return canAccessSystem(principal, data.id);
  if (event.type.startsWith("project.") && typeof data.id === "string") return canAccessProject(principal, store, data.id);
  return false;
}

export function startServer(options: BackendAppOptions & { port?: number; hostname?: string } = {}) {
  const app = createApp(options);
  let draining = false;
  let gatewayReady: Promise<void> = Promise.resolve();
  let server: ReturnType<typeof Bun.serve> | undefined;
  try {
    let cleanup: Promise<void> | undefined;
    const cleanRecycleBin = () => {
      if (!cleanup) cleanup = purgeExpiredBusinessSystems(app.store, app.storage.secret)
        .catch(error => console.error("Recycle bin cleanup failed", redactText(String(error))))
        .finally(() => { cleanup = undefined; });
    };
    cleanRecycleBin();
    server = Bun.serve({
      port: options.port ?? Number(process.env.PORT ?? 3000),
      hostname: options.hostname ?? process.env.HOST ?? "127.0.0.1",
      tls: managementTLS(process.env),
      websocket: viewerWebSocket,
      async fetch(request, server) {
        if (draining) return new Response(null, {status:503, headers:{connection:"close"}});
        await gatewayReady;
        if(new URL(request.url).pathname==="/readyz") await app.management.start();
        const proxied = await app.machineWeb.gateway.handleManagement(request,server);
        if (proxied.matched) return proxied.response;
        const path = new URL(request.url).pathname;
        if (path === nodePath+"socket") return app.management.upgrade(request,server);
        if (path.startsWith(nodePath)) return app.management.node(request,()=>server.timeout(request,0));
        if (a2aPublicRoute(path) || a2aAdminRoute(path)) server.timeout(request,45);
        if (gitRequestPath.test(path)) server.timeout(request,gitIdleSeconds);
        if (workbenchSocketPath.test(path)) return app.browserWorkbench.sockets.upgrade(request,server);
        if ((request.method === "GET" && (path === "/api/v1/events" || browserStreamPath.test(path)))
          || (request.method === "POST" && (path === harnessUpgradePath || installAdapterPath.test(path))) || isArchiveRoute(path)) server.timeout(request, 0);
        return app.fetch(request);
      },
    });
    const listening = server;
    gatewayReady = app.machineWeb.attach(listening.port);
    if (app.management.mode !== "local") gatewayReady = Promise.all([gatewayReady,app.management.start()]).then(()=>undefined);
    void gatewayReady.catch(() => {});
    const dataVersion = app.store.db.query<{ data_version: number }>("PRAGMA data_version");
    let version = dataVersion.get()?.data_version;
    if (options.dispatchWork !== false) app.operator.reconcileInterruptedRuns();
    app.recoverQueuedWork();
    const webRecovery = setInterval(() => { void app.machineWeb.reconcile().catch(() => {}); }, 5000);
    const externalWork = setInterval(() => {
      try {
        const current = dataVersion.get()?.data_version;
        if (current === version) return;
        app.recoverQueuedWork();
        version = current;
      } catch (error) {
        console.error("External work recovery failed", redactText(error instanceof Error ? error.message : String(error)));
      }
    }, 250);
    const faultRecovery = setInterval(() => {
      try { cleanRecycleBin(); }
      catch (error) { console.error("Recycle bin cleanup failed", redactText(String(error))); }
      if (options.dispatchWork !== false) {
        try { app.recoverQueuedWork(); }
        catch (error) { console.error("Scheduled work recovery failed", redactText(error instanceof Error ? error.message : String(error))); }
      }
    }, 60_000);
    return {
      ...app,
      server: listening,
      stop: () => { draining = true; clearInterval(webRecovery); clearInterval(externalWork); clearInterval(faultRecovery); listening.stop(); app.stop(); },
      shutdown: async () => {
        clearInterval(webRecovery);
        clearInterval(externalWork);
        clearInterval(faultRecovery);
        draining = true;
        await cleanup;
        try { await app.shutdown(); } finally {
          // Let Bun flush the final SSE chunk before retiring idle keep-alive connections.
          await new Promise(resolve => setTimeout(resolve, 0));
          await listening.stop(true);
        }
      },
    };
  } catch (error) {
    server?.stop();
    app.stop();
    throw error;
  }
}
