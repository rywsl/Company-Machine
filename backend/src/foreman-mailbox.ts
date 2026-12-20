import { productionArgumentError, productionId } from "./production-arguments";
import type { arbitrationMailbox } from "./foreman-arbitration";
import type { A2AClient } from "./a2a-client";
import { a2aMailboxError, externalOperations } from "./a2a-mailbox";
import { resourceArgumentError, resourceResponseError } from "./resource-arguments";
import { getActivePlatformSettings, type PlatformLocale } from "./platform-settings";
import { renderPrompt } from "./prompt-library";

const setupOperations = new Set(["business.architecture", "business.architecture.validate", "business.operator.ensure",
  "business.unit.declare", "business.graph", "business.conversion", "business.conversion.register", "business.artifact.record", "business.material.register"]);
import { chmodSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CtlServer, request as maintenanceRequest, type CtlRequest, type CtlResponse } from "./legacy/factoryctl";
import { canonicalBytes, digestBytes } from "./legacy/foundation";
import { foremanMailboxReceipt } from "./foreman-tool-diagnostics";
import { foremanMailboxTraceDetail } from "./foreman-trace-detail";
import type { OperatorInstructions } from "./foreman-operator-instructions";
import { sanitizePortableText } from "./portable-sanitizer";
import { parseFactoryLink } from "./factory-links";
import { AuthoredProjectSourceError, parseWorkspaceDirectory } from "./authored-project-source";
import { parseAuthoredMachinePublication } from "./authored-machine";
import { parseBrowserMachinePublication } from "./browser-machine";
import { browserHealthTurns } from "./browser-session-health";
import { parseDeveloperOperator, validOperatorProfileId } from "./operator-binding";
import { parseRepositoryRegistration, type CaptureProjectSource, type CheckoutAuthoredProject, type PublishAuthoredProject, type RegisterAuthoredProject,
  type RegisterRepository, type RegisterRepositoryAsync } from "./project-registration";
import { readBusinessGraphInputChanges } from "./business-graph-shadow";
import { businessRunParameterContract } from "./business-run-parameters";
import { isMachineDevelopmentRead, machineDevelopmentOperations, type MachineDevelopment, type MachineWorkspace } from "./machine-development";
import type { MachineWebPlatform } from "./machine-web-platform";
import { FactoryError } from "./legacy/errors";
import { managementCapabilities, managementCapabilityDocument } from "./management-capabilities";
import { ForemanExperienceError, type ForemanExperience } from "./foreman-experience";
import { operatorFaultVerificationUnavailable, type OperatorFaultVerification } from "./operator-faults";
import type { readFaultRepair } from "./operator-run-rebuild";
import { classifyResearchError, ForemanResearchError, normalizeResearchUrl } from "./foreman-research";

export const foremanMailboxTarget = "/mao/foreman";


const runSystemScopes = new WeakMap<Request, ReadonlySet<string>>();
const runVerifications = new WeakMap<Request, OperatorFaultVerification>();
export const foremanMailboxRunVerification = (request: Request) => runVerifications.get(request);
const harnessConfigurer = new WeakMap<Request, string>();
export const foremanMailboxHarnessConfigurer = (request: Request) => harnessConfigurer.get(request);
const permissionGrantScopes = new WeakMap<Request, { projectId?: string }>();
type BindingScope = { projectId?: string; foremanProfileId?: string; inboxId?: string;
  graphOwner?: {sessionId?:string;claimToken:string;inboxId:string;requestId:string} };
const bindingScopes = new WeakMap<Request, BindingScope>();
const configurationTargets = new WeakMap<Request, ReadonlySet<string>>();
export const foremanMailboxConfigurationTargets = (request: Request) => configurationTargets.get(request);
const configurationFaultWrites = new Set(["business.bind", "business.credential.delegate", "business.credential.revoke", "platform.harness.configure"]);
const permissionResponseScopes = new WeakMap<Request, string>();
const browserInboxes = new WeakMap<Request,string>();
const authenticatedOperations = new WeakMap<Request, string>();
export const foremanMailboxOperation = (request: Request) => authenticatedOperations.get(request);
const promptLocales = new WeakMap<Request, PlatformLocale>();
export const foremanMailboxPromptLocale = (request: Request) => promptLocales.get(request) ?? getActivePlatformSettings().uiLocale;
const constitutionInboxes = new WeakMap<Request, string>();
export const foremanMailboxConstitutionInbox = (request: Request) => constitutionInboxes.get(request);
export const browserMailboxInbox = (request: Request) => browserInboxes.get(request);
const resourceScopes = new WeakMap<Request, { inboxId: string; projectScope?: string }>();

export function foremanMailboxResourceScope(request: Request) {
  return resourceScopes.get(request);
}

export function foremanMailboxRunSystems(request: Request): ReadonlySet<string> | undefined {
  return runSystemScopes.get(request);
}

export function foremanMailboxPermissionGrantScope(request: Request): { projectId?: string } | undefined {
  return permissionGrantScopes.get(request);
}

export function foremanMailboxBindingScope(request: Request): BindingScope | undefined {
  return bindingScopes.get(request);
}

export function foremanMailboxPermissionResponseInbox(request: Request): string | undefined {
  return permissionResponseScopes.get(request);
}

export type ForemanPermissionSignal = {
  system_id: string;
  project_id: string | null;
  target_id: string;
  signal_id: string;
  run_id: string;
  unit_run_id: string;
};

export type ForemanResearchGateway = {
  execute: (op: "research.fetch" | "research.search" | "research.browser.open" | "research.browser.observe" | "research.browser.step" | "research.browser.close", args: Record<string, unknown>, context: { inboxId: string; projectId?: string }) => Promise<unknown>;
};

export const foremanPermissionSignalQuery = `
  SELECT requested.business_system_id AS system_id, requested.project_id, requested.unit_id AS target_id,
    requested.id AS signal_id, requested.run_id, requested.unit_run_id
  FROM operator_foreman_signals requested
  JOIN unit_runs unit_run ON unit_run.id=requested.unit_run_id AND unit_run.run_id=requested.run_id AND unit_run.unit_id=requested.unit_id
  JOIN business_runs business_run ON business_run.id=requested.run_id AND business_run.business_system_id=requested.business_system_id
  JOIN business_units target ON target.id=requested.unit_id AND target.business_system_id=requested.business_system_id
  WHERE requested.foreman_inbox_id=? AND requested.id=? AND requested.kind='permission_request'
    AND requested.requires_action=1 AND target.kind='operator'
    AND (target.project_id=requested.project_id OR (target.project_id IS NULL AND requested.project_id IS NULL))
`;

export const foremanPermissionGrantUnitRunQuery = "SELECT 1 FROM unit_runs WHERE id=? AND unit_id=?";
export const foremanPermissionGrantSignalQuery = `
  SELECT unit_run_id FROM operator_foreman_signals
  WHERE id=? AND unit_id=? AND project_id=? AND kind='permission_request' AND requires_action=1
`;

export function permissionGrantTargetMatches(
  grant: { signal_id?: string; unit_run_id?: string },
  signal?: { unit_run_id: string } | null,
): boolean {
  return grant.signal_id === undefined || Boolean(signal && (grant.unit_run_id === undefined || signal.unit_run_id === grant.unit_run_id));
}

type FetchBusiness = (request: Request) => Promise<Response>;
export type ForemanMailboxServices = {
  fetchBusiness: FetchBusiness;
  registerRepository?: RegisterRepository | RegisterRepositoryAsync;
  registerAuthoredProject?: RegisterAuthoredProject;
  publishAuthoredProject?: PublishAuthoredProject;
};
export type ForemanMailboxMutation = (
  request: { id: string; digest: string; operation?:string },
  apply: (services: ForemanMailboxServices) => Promise<CtlResponse>,
) => Promise<CtlResponse>;
export type ForemanQuestionOption = { value: string; label: string };
export type ForemanQuestion = { summary: string; detail?: string; input?: "project_upload"; options: ForemanQuestionOption[]; allowCustomInput?: boolean; decisionKey?: string; signalId?: string; requestId?: string };
type Scope = {
  a2a?: A2AClient;
  externalPeer?: string;
  externalActive?: () => Promise<boolean>;
  graphOwner?: {sessionId?:string;claimToken:string};
  arbitration?: ReturnType<typeof arbitrationMailbox>;
  inboxId: string;
  promptLocale?: PlatformLocale;
  foremanProfileId?: string;
  systems: ReadonlySet<string>;
  projectSystem: (projectId: string) => string | undefined;
  projectId?: string;
  permissionSignal?: ForemanPermissionSignal | null;
  operatorInstructions?: (systemId: string, projectId: string, unitId: string) => Promise<OperatorInstructions | undefined>;
  redactText?: (value: string) => string;
  mutate?: ForemanMailboxMutation;
  captureProjectSource?: CaptureProjectSource;
  checkoutAuthoredProject?: CheckoutAuthoredProject;
  registerAuthoredProject?: RegisterAuthoredProject;
  publishAuthoredProject?: PublishAuthoredProject;
  onOperation?: (record: ReturnType<typeof foremanMailboxReceipt> & {
    inboxId: string; startedAt?: string; completedAt?: string; detail?: ReturnType<typeof foremanMailboxTraceDetail>;
  }) => void | Promise<void>;
  traceRedact?: (value: string) => string;
  traceNow?: () => string;
  diagnostics?: () => unknown | Promise<unknown>;
  experience?: ForemanExperience;
  readOnly?: boolean;
  canWrite?: () => boolean;
  ownsClaim?: () => boolean | Promise<boolean>;
  resultRunId?: string;
  resultDiagnosisSystemId?: string;
  handlingRunFault?: boolean;
  faultOperatorId?: string;
  faultRepair?: () => ReturnType<typeof readFaultRepair>;
  handlingExecutionFault?: boolean;
  handlingResourceRequest?: boolean;
  configurationTargetIds?: ReadonlySet<string>;
  onConfigurationChecked?: (unitId: string, readiness: Record<string, unknown>) => void | Promise<void>;
  onQuestion?: (question: ForemanQuestion) => void | { paused: boolean; answer?: unknown } | Promise<void | { paused: boolean; answer?: unknown }>;
  onQuestionAnswer?: (signalId: string, value: string) => Promise<unknown>;
  onQuestionAccepted?: () => void | Promise<void>;
  onFaultRetryAccepted?: () => void;
  machineDevelopment?: { service: MachineDevelopment; subjectId: string; active: () => boolean | Promise<boolean>; workspace?: MachineWorkspace };
  machineGateway?: { service: Pick<MachineWebPlatform, "settings" | "configure">; canConfigureSharedPort: boolean };
  research?: ForemanResearchGateway;
};
type Operation = { method: "GET" | "POST" | "PATCH" | "PUT"; path: string; body?: Record<string, unknown>; preview?: boolean };

const object = (value: unknown): value is Record<string, unknown> =>
  Boolean(value && typeof value === "object" && !Array.isArray(value));

export function configurationFaultTargets(metadata: Record<string, unknown>): ReadonlySet<string> | undefined {
  if (metadata.signal_kind !== "operator_configuration_fault" || !Array.isArray(metadata.configuration_targets)) return;
  return new Set(metadata.configuration_targets.filter(object).flatMap(({ unitId }) => typeof unitId === "string" ? [unitId] : []));
}
const identifier = productionId;
// These entries can open a user card. A program fault can only be handed back
// to the Operator, investigated, or deferred. A real authorization owns its own turn.
const executionCardOperations = new Set(["operator.signal", "browser.authorization.start", "platform.credential.prompt",
  "project.secret.request", "business.permission.grant", "platform.constitution.propose"]);
function opensExecutionCard(op: string, args: Record<string, unknown>) {
  return executionCardOperations.has(op)
    || (op === "business.resource.resolve" || op === "external.resource.resolve") && args.kind === "request_human";
}
function canRebuild(scope: Scope) {
  return Boolean(scope.ownsClaim && (scope.handlingRunFault || scope.handlingResourceRequest) && scope.canWrite?.());
}

function readRebuildReceipt(value: unknown, args: Record<string, unknown>) {
  if (!object(value)) return;
  const { id, status, sourceRunId, sourceUnitRunId, sourceAttempt, graphReleaseId, idempotent } = value;
  if (!identifier(id) || !identifier(status) || !identifier(graphReleaseId) || typeof idempotent !== "boolean"
    || !identifier(sourceRunId) || sourceRunId !== args.runId || id === sourceRunId
    || !identifier(sourceUnitRunId) || sourceUnitRunId !== args.unitRunId
    || typeof sourceAttempt !== "number" || sourceAttempt !== args.attempt) return;
  return { id, status, sourceRunId, sourceUnitRunId, sourceAttempt, graphReleaseId, idempotent };
}

function isRunError(op: string, code: unknown): code is string {
  if (typeof code !== "string" || !["business.run", "business.run.retry", "business.run.rebuild", "business.run.wait_external"].includes(op)) return false;
  if (code === "FORBIDDEN_SCOPE" || code === operatorFaultVerificationUnavailable || code === "RUN_REBUILD_UNSAFE") return true;
  return op === "business.run" ? code === "BUSINESS_RUN_PARAMETERS_INVALID" || code === "BUSINESS_RUN_CONTRACT_INVALID"
    : code.startsWith("RUN_REBUILD_");
}
const text = (value: unknown): value is string => typeof value === "string" && Boolean(value.trim());
const reference = (value: unknown): value is string =>
  text(value) && !/^(?:[\\/]|[a-z]:[\\/]|(?:file|vault|secret):)/i.test(value.trim());
const references = (value: unknown): boolean => value === undefined || Array.isArray(value) && value.every(reference);

/** Accept both direct signal arguments and Harness records with a nested metadata object. */
export function foremanQuestionFromSignal(value: unknown, allowStringOptions = false): ForemanQuestion | undefined {
  if (!object(value)) return undefined;
  const nested = object(value.metadata) ? value.metadata : undefined;
  const signal = nested ? { ...value, ...nested } : value;
  if (signal.kind !== "question" || typeof signal.summary !== "string") return undefined;
  const summary = signal.summary.trim();
  const upload = signal.input === "project_upload";
  if (signal.input !== undefined && !upload) return;
  const choices = upload && signal.options === undefined ? [] : signal.options;
  if (!summary || summary.length > 4000 || !Array.isArray(choices) || (!upload && choices.length === 0 && !(signal.signalId || signal.signal_id))) return undefined;
  const options = choices.flatMap((option): ForemanQuestionOption[] => {
    if (allowStringOptions && typeof option === "string" && option.trim()) {
      const value = option.trim();
      return [{ value, label: value }];
    }
    if (!object(option) || typeof option.value !== "string" || !option.value.trim()
      || typeof option.label !== "string" || !option.label.trim()) return [];
    return [{ value: option.value.trim(), label: option.label.trim() }];
  });
  if (options.length !== choices.length || new Set(options.map(({ value }) => value)).size !== options.length) return undefined;
  const detail = typeof signal.detail === "string" && signal.detail.trim() ? signal.detail.trim() : undefined;
  const customInput = signal.allow_custom ?? signal.allowCustomInput;
  if (customInput !== undefined && typeof customInput !== "boolean") return undefined;
  const decisionKey = signal.decision_key ?? signal.decisionKey;
  if (decisionKey !== undefined && (typeof decisionKey !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,191}$/.test(decisionKey))) return undefined;
  const signalId = signal.signalId ?? signal.signal_id;
  const requestId = signal.requestId ?? signal.request_id;
  if ((signalId !== undefined && !identifier(signalId)) || (requestId !== undefined && !identifier(requestId))
    || (signal.signal_id !== undefined && signal.signalId !== undefined && signal.signal_id !== signal.signalId)
    || (signal.request_id !== undefined && signal.requestId !== undefined && signal.request_id !== signal.requestId)) return;
  if (upload && (options.length || customInput || signalId || decisionKey)) return;
  return { summary, ...(signalId ? { signalId } : {}), ...(requestId ? { requestId } : {}), ...(detail ? { detail } : {}), options,
    ...(upload ? { input: "project_upload" as const, allowCustomInput: false } : customInput === undefined ? {} : { allowCustomInput: customInput }),
    ...(decisionKey ? { decisionKey } : {}) };
}

function projectInScope(projectId: unknown, scope: Scope): projectId is string {
  if (!identifier(projectId) || (scope.projectId && projectId !== scope.projectId)) return false;
  const systemId = scope.projectSystem(projectId);
  return systemId !== undefined && scope.systems.has(systemId);
}

function secretRequest(args: Record<string, unknown>, scope: Scope): Operation | undefined {
  const { projectId, name, purpose, scope: usageScope } = args;
  if (Object.keys(args).some((key) => !["projectId", "name", "purpose", "scope"].includes(key))) return;
  if (!projectInScope(projectId, scope) || !text(name)) return;
  const redact = scope.redactText ?? ((value) => value);
  if (redact(name) !== name) return;
  if ((purpose !== undefined && typeof purpose !== "string") || (usageScope !== undefined && typeof usageScope !== "string")) return;
  return { method: "POST", path: "/api/v1/secrets/requests", body: {
    project_id: projectId,
    name,
    purpose: purpose === undefined ? undefined : redact(purpose.trim()),
    scope: usageScope === undefined ? undefined : redact(usageScope.trim()),
  } };
}

function operation(id: string, op: string, args: Record<string, unknown>, scope: Scope): Operation | undefined {
  if (scope.readOnly) {
    if (op !== "business.run.show" || !identifier(args.runId) || args.runId !== scope.resultRunId) return;
    const runId = encodeURIComponent(args.runId);
    const path = scope.resultDiagnosisSystemId
      ? "/api/v1/business-systems/" + encodeURIComponent(scope.resultDiagnosisSystemId) + "/runs/" + runId + "/diagnosis"
      : "/api/v1/runs/" + runId + "/evidence";
    return { method: "GET", path: scope.projectId ? path + "?project_id=" + encodeURIComponent(scope.projectId) : path };
  }
  const { systemId, projectId, unitId, harness, model, graph, kind, ref, summary, recordType, files, inputs, outputs } = args;
  if (op === "factory.resources" || op === "external.resources") {
    const { after, q } = args;
    if ((after !== undefined && (typeof after !== "string" || after.length > 256))
      || (q !== undefined && (typeof q !== "string" || q.length > 160))) return;
    const parameters = new URLSearchParams();
    if (typeof after === "string") parameters.set("after", after);
    if (typeof q === "string") parameters.set("q", q);
    return { method: "GET", path: "/api/v1/factory/resources?" + parameters };
  }
  const externalResourceOp = op.startsWith("external.resource.") ? "business.resource." + op.slice("external.resource.".length) : op;
  if (op === "business.resource.resolve" || op === "external.resource.resolve" || externalResourceOp === "business.resource.resolve") {
    if (!identifier(args.signalId) || !identifier(args.name) || typeof kind !== "string"
      || (kind !== "request_human" && !identifier(args.resourceId))) return;
    const purpose = typeof args.purpose === "string" ? (scope.redactText?.(args.purpose) ?? args.purpose) : undefined;
    return { method: "POST", path: "/api/v1/factory/resources/resolve", body: { signalId: args.signalId, name: args.name, kind, resourceId: args.resourceId, purpose } };
  }
  if (op === "business.resource.bind" || op === "business.resource.revoke" || op === "external.resource.bind" || op === "external.resource.revoke"
    || externalResourceOp === "business.resource.bind" || externalResourceOp === "business.resource.revoke") {
    if (!identifier(systemId) || !scope.systems.has(systemId) || !identifier(unitId) || typeof kind !== "string"
      || !identifier(args.resourceId) || (args.name !== undefined && !identifier(args.name))) return;
    return { method: "POST", path: "/api/v1/factory/resources/" + externalResourceOp.split(".").at(-1), body: { systemId, unitId, kind, resourceId: args.resourceId, name: args.name } };
  }
  if (op === "factory.links") return { method: "GET", path: "/api/v1/factory/links" };
  if (op === "factory.link.connect" || op === "factory.link.disconnect") {
    const link = parseFactoryLink(args);
    if (!link || scope.projectId || !scope.systems.has(link.sourceSystemId) || !scope.systems.has(link.targetSystemId)) return;
    const path = op === "factory.link.connect" ? "/api/v1/factory/links" : "/api/v1/factory/links/disconnect";
    return { method: "POST", path, body: link };
  }
  if (op === "browser.authorization.present") {
    if (!projectInScope(args.projectId,scope) || !identifier(args.authorizationId) || !Array.isArray(args.actions)) return;
    return {method:"POST",path:"/api/v1/browser/authorizations/"+encodeURIComponent(args.authorizationId as string)+"/presentation",body:args};
  }
  if (op === "browser.authorization.step") {
    if (!projectInScope(args.projectId,scope) || !identifier(args.authorizationId)) return;
    return {method:"POST",path:"/api/v1/browser/authorizations/"+encodeURIComponent(args.authorizationId)+"/step",body:args};
  }
  if (op === "browser.authorization.verification") {
    if (!projectInScope(args.projectId,scope) || !identifier(args.authorizationId)) return;
    const {origin,pathPrefix,selector} = args;
    return {method:"POST",path:"/api/v1/browser/authorizations/"+encodeURIComponent(args.authorizationId)+"/verification",body:{origin,pathPrefix,selector}};
  }
  if (op === "browser.authorization.list") {
    if (!scope.ownsClaim || !projectInScope(projectId,scope) || Object.keys(args).some(k=>!["projectId","after","name"].includes(k))) return;
    const params = new URLSearchParams({projectId});
    for (const key of ["after","name"]) {
      const value = args[key];
      if (value === undefined) continue;
      if (typeof value !== "string" || value.length > 96) return;
      params.set(key,value);
    }
    return {method:"GET",path:"/api/v1/browser/authorizations?"+params};
  }
  if (op === "browser.authorization.health") {
    if (!scope.ownsClaim || !projectInScope(args.projectId,scope) || !identifier(args.authorizationId)) return;
    const {authorizationId,...body} = args;
    return {method:"POST",path:"/api/v1/browser/authorizations/"+encodeURIComponent(authorizationId)+"/health",body,
      preview:args.operation === "get"};
  }
  if (op === "browser.authorization.start") {
    if (!projectInScope(args.projectId, scope) || !identifier(args.signalId) || !identifier(args.accountId)) return;
    return { method: "POST", path: "/api/v1/browser/authorizations", body: args };
  }
  if (op === "platform.settings.get") return { method: "GET", path: "/api/v1/platform/settings" };
  if (op === "platform.harness.profiles") return { method: "GET", path: "/api/web/harnesses/profiles" };
  if (op === "platform.settings.patch" || op === "platform.settings.preview") {
    const preview = op === "platform.settings.preview";
    return { method: "PATCH", path: "/api/v1/platform/settings" + (preview ? "?preview=1" : ""), body: args, preview };
  }
  if (op === "platform.harness.configure" || op === "platform.harness.preview") {
    if ((args.role !== "foreman" && args.role !== "operator") || !text(args.runtime) || !text(args.model)) return;
    const preview = op === "platform.harness.preview";
    return {
      method: "POST",
      path: "/api/web/harnesses/configure" + (preview ? "?preview=1" : ""), preview,
      body: {
        role: args.role,
        runtime: args.runtime,
        model: args.model,
        ...(args.profileId !== undefined && { profile_id: args.profileId }),
        ...(typeof args.interfaceType === "string" && { interface_type: args.interfaceType }),
        ...(typeof args.baseUrl === "string" ? { base_url: args.baseUrl } : typeof args.base_url === "string" ? { base_url: args.base_url } : {}),
        ...(typeof args.thinkingEffort === "string" ? { thinking_effort: args.thinkingEffort } : args.thinkingEffort === null || args.thinking_effort === null ? { thinking_effort: null } : typeof args.thinking_effort === "string" ? { thinking_effort: args.thinking_effort } : {}),
        ...(typeof args.context === "number" ? { context: args.context } : {}),
        ...(typeof args.executionMode === "string" ? { execution_mode: args.executionMode } : typeof args.execution_mode === "string" ? { execution_mode: args.execution_mode } : {}),
        ...(typeof args.image === "string" ? { image: args.image } : {}),
        ...(typeof args.network === "string" ? { network: args.network } : {}),
        ...(args.harnessAccess === "standard" || args.harnessAccess === "full_container" ? { harness_access: args.harnessAccess } : args.harness_access === "standard" || args.harness_access === "full_container" ? { harness_access: args.harness_access } : {}),
      },
    };
  }
  if (op === "platform.credential.prompt") {
    if ((args.role !== "foreman" && args.role !== "operator") || !text(args.runtime)) return;
    return {
      method: "POST",
      path: "/api/v1/harnesses/credential-prompts",
      body: {
        role: args.role,
        runtime: args.runtime,
        ...(args.profileId !== undefined && { profile_id: args.profileId }),
        ...(typeof args.model === "string" ? { model: args.model } : {}),
        ...(typeof args.baseUrl === "string" ? { base_url: args.baseUrl } : typeof args.base_url === "string" ? { base_url: args.base_url } : {}),
        ...(typeof args.purpose === "string" ? { purpose: args.purpose } : {}),
        inbox_id: scope.inboxId,
      },
    };
  }
  if (op === "platform.constitution.propose") {
    const mrlSource = typeof args.mrlSource === "string" ? args.mrlSource : typeof args.source === "string" ? args.source : "";
    if (!mrlSource.trim()) return;
    return {
      method: "POST",
      path: "/api/v1/constitution/proposals",
      body: {
        source: mrlSource,
        summary: typeof args.summary === "string" ? args.summary : undefined,
        inbox_id: scope.inboxId,
      },
    };
  }
  if (op === "platform.constitution.draft.save") {
    const naturalText = typeof args.naturalText === "string" ? args.naturalText : typeof args.natural_text === "string" ? args.natural_text : "";
    if (!text(naturalText)) return;
    if (args.variables !== undefined && !Array.isArray(args.variables)) return;
    if (args.references !== undefined && !Array.isArray(args.references)) return;
    const compiledMrl = typeof args.compiledMrl === "string" ? args.compiledMrl : typeof args.compiled_mrl === "string" ? args.compiled_mrl : undefined;
    return { method: "PUT", path: "/api/v1/constitution/drafts", body: {
      natural_text: naturalText,
      variables: args.variables,
      references: args.references,
      ...(compiledMrl ? { compiled_mrl: compiledMrl } : {}),
    } };
  }
  if (op === "project.secret.request") return secretRequest(args, scope);
  if (op === "project.resource.ready") {
    if (!projectInScope(args.projectId, scope) || !identifier(args.requestId)) return;
    return { method: "POST", path: "/api/v1/secrets/requests/" + encodeURIComponent(args.requestId) + "/ready", body: { project_id: args.projectId } };
  }
  if (op === "business.operator.ensure" || op === "business.unit.declare" || op === "business.architecture.validate" || op === "business.artifact.record"
    || op === "business.material.register" || op === "business.conversion.register") {
    const effectiveSystemId = identifier(systemId) ? systemId : typeof projectId === "string" ? scope.projectSystem(projectId) : undefined;
    if (!identifier(effectiveSystemId) || !scope.systems.has(effectiveSystemId)) return;
    if ((op === "business.artifact.record" || op === "business.material.register") && !projectInScope(projectId, scope)) return;
    const path = "/api/v1/business-systems/" + encodeURIComponent(effectiveSystemId);
    if (op === "business.operator.ensure") {
      if (!scope.projectId || scope.projectSystem(scope.projectId) !== effectiveSystemId || (projectId && scope.projectId !== projectId)) return;
      return { method: "POST", path: path + "/operators/ensure", body: { stageKey: args.stageKey, name: args.name, requestSystemReview: args.requestSystemReview } };
    }
    if (op === "business.unit.declare") {
      const unit = object(args.unit) ? args.unit : args;
      if (!identifier(unit.unitId) && !identifier(args.unitId)) return;
      if (!text(unit.stageKey ?? args.stageKey) || !text(unit.name ?? args.name) || !text(unit.purpose ?? args.purpose)) return;
      return { method: "POST", path: path + "/production-units", body: { ...unit, ...(args.unitId === undefined ? {} : { unitId: args.unitId }), ...(args.projectId === undefined ? {} : { projectId: args.projectId }) } };
    }
    if (op === "business.architecture.validate") {
      return { method: "POST", path: path + "/architecture/validate", preview: true, body: { architecture: args.architecture } };
    }
    if (op === "business.artifact.record") return { method: "POST", path: path + "/artifacts", body: { ...args, recordType: "artifact", project_id: args.projectId ?? args.project_id } };
    if (op === "business.material.register") return { method: "POST", path: path + "/materials", body: { ...args, project_id: args.projectId ?? args.project_id } };
    return { method: "POST", path: path + "/conversions", body: { ...args, architecture: args.architecture ?? {
      sourceUnitId: args.sourceUnitId, sourcePortId: args.sourcePortId, targetUnitId: args.targetUnitId, targetPortId: args.targetPortId, materialKind: args.materialKind,
    } } };
  }
  if (op === "business.artifact") {
    return;
  }
  if (!identifier(systemId) || !scope.systems.has(systemId)) return;
  const projectScopedRun = op === "business.runs" || op === "business.run.show" || op === "business.action.retry";
  if (projectScopedRun && scope.projectId && scope.projectSystem(scope.projectId) !== systemId) return;
  const path = "/api/v1/business-systems/" + systemId;
  const projectScope = scope.projectId ? "?project_id=" + encodeURIComponent(scope.projectId) : "";
  if (op === "business.run.retry" || op === "business.run.wait_external" || op === "business.run.rebuild") {
    const { runId, unitRunId, attempt } = args;
    if (!identifier(runId) || !identifier(unitRunId) || typeof attempt !== "number" || !Number.isSafeInteger(attempt) || attempt < 1) return;
    if (scope.projectId && scope.projectSystem(scope.projectId) !== systemId) return;
    if (op === "business.run.rebuild") {
      if (!canRebuild(scope) || Object.keys(args).some(key => !["systemId", "runId", "unitRunId", "attempt"].includes(key))) return;
      return { method: "POST", path: path + "/runs/" + encodeURIComponent(runId) + "/rebuild" };
    }
    if (op === "business.run.wait_external") {
      const { dependency, wakeAt, wakeOnEvidenceChange } = args;
      if (!text(dependency) || typeof wakeAt !== "string" || typeof wakeOnEvidenceChange !== "boolean") return;
      return { method: "POST", path: path + "/runs/" + encodeURIComponent(runId) + "/fault-wait",
        body: { dependency: scope.redactText?.(dependency) ?? dependency, wakeAt, wakeOnEvidenceChange } };
    }
    return { method: "POST", path: path + "/runs/" + encodeURIComponent(runId) + "/fault-retry" };
  }
  if (op === "business.operator.create") {
    if (scope.projectId || args.projectId !== undefined) return;
    const input = parseDeveloperOperator(args);
    if (!input) return;
    return { method: "POST", path: path + "/operators/developer", body: {
      name: scope.redactText?.(input.name) ?? input.name,
      requirements: input.requirements && (scope.redactText?.(input.requirements) ?? input.requirements),
      harness: input.harnessRuntime, model: input.model,
    } };
  }
  if (op === "business.machine.publish") {
    const input = parseAuthoredMachinePublication(args);
    if (!input || !projectInScope(input.projectId, scope) || scope.projectSystem(input.projectId) !== systemId
      || (scope.projectId && input.access === "factory")) return;
    return { method: "POST", path: path + "/machines/authored", body: { ...input, ...(scope.projectId && { access: "system" }) } };
  }
  if (op === "business.machine.browser.publish") {
    const input = parseBrowserMachinePublication(args);
    if (!input || !projectInScope(input.projectId, scope) || scope.projectSystem(input.projectId) !== systemId
      || (scope.projectId && input.access === "factory")) return;
    return { method: "POST", path: path + "/machines/browser", body: { ...input,
      name: scope.redactText?.(input.name) ?? input.name,
      ...(input.usage && { usage: scope.redactText?.(input.usage) ?? input.usage }),
    } };
  }
  if (op === "business.machine.browser.rollback") {
    if (!identifier(unitId) || !projectInScope(projectId, scope) || scope.projectSystem(projectId) !== systemId) return;
    return { method: "POST", path: path + `/machines/browser/${unitId}/rollback`, body: { projectId } };
  }
  if (op === "business.run.show" || op === "business.action.retry") {
    const { runId, unitRunId, actionId } = args;
    if (!identifier(runId)) return;
    const runPath = path + "/runs/" + encodeURIComponent(runId);
    if (op === "business.run.show") {
      if (unitRunId !== undefined && !identifier(unitRunId)) return;
      const query = new URLSearchParams();
      if (scope.projectId) query.set("project_id", scope.projectId);
      if (unitRunId) query.set("unit_run_id", unitRunId);
      return { method: "GET", path: runPath + "/diagnosis" + (query.size ? "?" + query : "") };
    }
    if (!identifier(unitRunId) || !identifier(actionId)) return;
    return { method: "POST", path: runPath + "/unit-runs/" + encodeURIComponent(unitRunId) + "/actions/" + encodeURIComponent(actionId) + "/retry" + projectScope };
  }
  if (op === "business.system.update") {
    const status = args.status;
    const hidden = args.hidden;
    if ((status !== undefined && status !== "active" && status !== "disabled" && status !== "archived") || (hidden !== undefined && typeof hidden !== "boolean") || (status === undefined && hidden === undefined)) return;
    return { method: "PATCH", path, body: { ...(status === undefined ? {} : { status }), ...(hidden === undefined ? {} : { hidden }) } };
  }
  if (op === "business.script.get" || op === "business.script.update") {
    if (!identifier(unitId)) return;
    const unitPath = path + "/units/" + encodeURIComponent(unitId) + "/script";
    if (op === "business.script.get") return { method: "GET", path: unitPath };
    if (typeof args.source !== "string" || !args.source.trim() || args.source.length > 200_000) return;
    return { method: "PATCH", path: unitPath, body: { language: "javascript", source: args.source, expectedRevision:args.expectedRevision } };
  }
  if (op === "business.operator.skill.list" || op === "business.operator.skill.read" || op === "business.operator.skill.publish") {
    if (scope.projectId && (op === "business.operator.skill.publish" || !scope.ownsClaim || !scope.handlingRunFault
      || !scope.faultOperatorId || unitId !== scope.faultOperatorId || scope.projectSystem(scope.projectId) !== systemId)) return;
    const skillsPath = path + "/operator-skills";
    const versionId = args.versionId;
    if (op === "business.operator.skill.list") {
      if (unitId !== undefined && !identifier(unitId)) return;
      return { method: "GET", path: skillsPath + (unitId ? "?unit_id=" + encodeURIComponent(unitId) : "") };
    }
    if (!identifier(unitId) || typeof versionId !== "string" || !/^sha256:[a-f0-9]{64}$/.test(versionId)) return;
    if (op === "business.operator.skill.read") {
      if (typeof args.path !== "string" || args.path.length > 280) return;
      return { method: "GET", path: skillsPath + "?" + new URLSearchParams({ unit_id: unitId, version_id: versionId, path: args.path }) };
    }
    const targetSystemId = args.targetSystemId;
    if (!identifier(targetSystemId) || !scope.systems.has(targetSystemId)) return;
    return { method: "POST", path: skillsPath, body: { unitId, versionId, targetSystemId } };
  }
  if (op === "business.improvements") return { method: "GET", path: path + "/improvements" };
  if (op === "business.revisions") return { method: "GET", path: path + "/runtime/revisions" };
  if (op === "business.controls") return { method: "GET", path: path + "/runtime/controls" };
  if (op === "business.improvement.plan") {
    const improvementId = args.improvementId;
    const decision = args.decision;
    if (!identifier(improvementId) || !["retry", "new_run", "patch_machine", "patch_operator", "combined"].includes(String(decision))) return;
    const body: Record<string, unknown> = { decision };
    const optional: Array<[string, string]> = [
      ["targetRunId", "target_run_id"], ["targetKind", "target_kind"], ["targetId", "target_id"],
      ["patchSummary", "patch_summary"], ["patchDigest", "patch_digest"], ["capabilities", "capabilities"],
      ["configuration", "configuration"], ["scope", "scope"], ["reason", "reason"],
    ];
    for (const [from, to] of optional) if (args[from] !== undefined) body[to] = args[from];
    return { method: "PATCH", path: path + "/improvements/" + encodeURIComponent(improvementId), body };
  }
  if (op === "business.revision.create") {
    if ((args.targetKind !== "machine" && args.targetKind !== "operator") || !identifier(args.targetId) || !text(args.patchSummary)) return;
    return { method: "POST", path: path + "/runtime/revisions", body: {
      target_kind: args.targetKind, target_id: args.targetId, patch_summary: args.patchSummary,
      patch_digest: args.patchDigest, capabilities: args.capabilities, configuration: args.configuration,
      activate: args.activate !== false,
    } };
  }
  if (op === "business.control.request") {
    if ((args.targetKind !== "machine" && args.targetKind !== "operator") || !identifier(args.targetId)
      || (args.kind !== "patch" && args.kind !== "restart")) return;
    return { method: "POST", path: path + "/runtime/controls", body: {
      target_kind: args.targetKind, target_id: args.targetId, kind: args.kind, revision_id: args.revisionId,
      scope: args.scope, reason: args.reason,
    } };
  }
  if (op === "business.control.apply") {
    if (!identifier(args.controlId)) return;
    return { method: "POST", path: path + "/runtime/controls/" + encodeURIComponent(args.controlId) + "/apply" };
  }
  if (op === "business.permission.grant") {
    const signal = scope.permissionSignal;
    if (signal === null || !object(args.grant)) return;
    if (scope.projectId && scope.projectSystem(scope.projectId) !== systemId) return;
    if (signal && (signal.system_id !== systemId || (signal.project_id ?? undefined) !== scope.projectId
      || (args.targetId !== undefined && args.targetId !== signal.target_id)
      || (args.signalId !== undefined && args.signalId !== signal.signal_id)
      || (args.unitRunId !== undefined && args.unitRunId !== signal.unit_run_id))) return;
    const targetId = signal?.target_id ?? args.targetId;
    const signalId = signal?.signal_id ?? args.signalId;
    const unitRunId = signal?.unit_run_id ?? args.unitRunId;
    if (!identifier(targetId)) return;
    if (args.scope !== undefined && args.scope !== "future" && args.scope !== "queued" && args.scope !== "running") return;
    if (signalId !== undefined && !identifier(signalId)) return;
    if (unitRunId !== undefined && !identifier(unitRunId)) return;
    if (args.reason !== undefined && !text(args.reason)) return;
    if (args.patchSummary !== undefined && !text(args.patchSummary)) return;
    return { method: "POST", path: path + "/runtime/permission-grants", body: {
      target_id: targetId, scope: args.scope, grant: args.grant,
      signal_id: signalId, unit_run_id: unitRunId, reason: args.reason,
      patch_summary: args.patchSummary,
    } };
  }
  if (op === "business.permission.respond") {
    const signal = scope.permissionSignal;
    const { runId, unitRunId, signalId, decision, reason, nextStep } = args;
    if (!signal || signal.system_id !== systemId || (signal.project_id ?? undefined) !== scope.projectId
      || signal.signal_id !== signalId || signal.unit_run_id !== unitRunId || signal.run_id !== runId
      || (decision !== "revise" && decision !== "denied") || !text(reason) || !text(nextStep)) return;
    const safeText = (value: string) => (scope.redactText?.(value.trim()) ?? value.trim()).slice(0, 2000);
    return {
      method: "POST",
      path: path + "/runs/" + encodeURIComponent(runId) + "/unit-runs/" + encodeURIComponent(signal.unit_run_id) + "/permission-responses",
      body: { signal_id: signal.signal_id, decision, reason: safeText(reason), next_step: safeText(nextStep) },
    };
  }
  if (op === "business.graph.release.publish" || op === "business.graph.release.rollback" || op === "business.graph.release.shadow") {
    if (!identifier(args.releaseId)) return;
    const releasePath = path + "/graph/releases/" + encodeURIComponent(args.releaseId);
    if (op === "business.graph.release.publish") {
      const expectedInputChanges = readBusinessGraphInputChanges(args.expectedInputChanges);
      if (expectedInputChanges === undefined) return;
      return { method: "POST", path: releasePath + "/publish", body: { expectedInputChanges } };
    }
    if (op === "business.graph.release.rollback") return { method: "POST", path: releasePath + "/rollback",body:{expectedRevision:args.expectedRevision} };
    return { method: "POST", path: releasePath + "/shadow" };
  }
  switch (op) {
    case "business.units":
      if (args.unitId !== undefined && (!identifier(args.unitId) || (scope.configurationTargetIds && !scope.configurationTargetIds.has(args.unitId)))) return;
      return { method: "GET", path: path + "/units" + (args.unitId ? "?unit_id=" + encodeURIComponent(args.unitId) : "") };
    case "business.architecture":
      return { method: "GET", path: path + "/architecture" };
    case "business.runs":
      return { method: "GET", path: path + "/runs" + projectScope };
    case "business.run.parameters":
      return { method: "GET", path: path + "/graph" };
    case "business.artifacts":
      return { method: "GET", path: path + "/artifacts" };
    case "business.materials":
      return { method: "GET", path: path + "/materials" };
    case "business.conversions":
      return { method: "GET", path: path + "/conversions" };
    case "business.graph":
      if (object(args.architecture)) return { method: "POST", path: path + "/graph", body: { architecture: args.architecture, expectedRevision: args.expectedRevision, by: "foreman" } };
      if (object(graph)) return { method: "POST", path: path + "/graph", body: { graph, expectedRevision:args.expectedRevision, by: "foreman" } };
      return;
    case "business.bind":
      if (identifier(unitId) && text(harness) && (model == null || text(model)) && (args.profileId == null || validOperatorProfileId(args.profileId))) {
        return { method: "PATCH", path: path + "/units/" + encodeURIComponent(unitId) + "/binding", body: { harness_runtime: harness, model, profile_id: args.profileId } };
      }
      return;
    case "business.credential.delegate":
    case "business.credential.revoke":
      if (identifier(unitId) && validOperatorProfileId(args.profileId)) {
        return { method: "POST", path: `${path}/units/${encodeURIComponent(unitId)}/credential-delegations/${encodeURIComponent(args.profileId)}/${op.split(".").at(-1)}`,
          body: {} };
      }
      return;
    case "business.conversion":
      // Keep the historical, free-form conversion operation fenced.  A
      // structured value-boundary conversion can use the old mailbox name as
      // a compatibility alias, but it must carry the complete port contract
      // so the Foreman never has to guess how `kind`/`summary` map to the
      // production architecture.
      if (identifier(args.sourceUnitId) && text(args.sourcePortId)
        && identifier(args.targetUnitId) && text(args.targetPortId) && text(args.materialKind)) {
        return {
          method: "POST", path: path + "/conversions",
          body: { architecture: {
            sourceUnitId: args.sourceUnitId, sourcePortId: args.sourcePortId,
            targetUnitId: args.targetUnitId, targetPortId: args.targetPortId,
            materialKind: args.materialKind,
          } },
        };
      }
      return;
    case "business.run":
      return {
        method: "POST",
        path: path + "/runs",
        body: { trigger: "foreman", inputs, parameters: args.parameters, mode: args.mode,
          idempotency_key: `foreman:${scope.inboxId}:${scope.externalPeer !== undefined ? "a2a-run" : id}` },
      };
  }
}

const productionWrites=new Set(["business.graph","business.graph.release.publish","business.graph.release.rollback","business.script.update"]);
function reported(op: string, value: unknown, scope: Scope): unknown {
  if(productionWrites.has(op)&&object(value)&&value.status==="conflict"&&typeof value.conflictId==="string"
    &&typeof value.candidate==="string")return {status:"conflict",conflictId:value.conflictId,candidate:value.candidate};
  if (setupOperations.has(op) && object(value) && (value.architecture || op === "business.operator.ensure")) {
    const { id, systemId, projectId, stageKey, unitId, primaryOperatorId, reserved, ready, missing, configuration, operatorReadiness, status, reviewId,
      baseRevision, graphBaseRevision, declared, architecture, validation, machineReadiness, productionUnits, valid, errors, warnings, field, fields, missingInputs,
      parameters, materialInputs, nextAction, hint, idempotent, unit, conversion, graph } = value;
    return { id, systemId, projectId, stageKey, unitId, primaryOperatorId, reserved, ready, missing, configuration, operatorReadiness, status, reviewId,
      baseRevision, graphBaseRevision, declared, architecture, validation, machineReadiness, productionUnits, valid, errors, warnings, field, fields, missingInputs,
      parameters, materialInputs, nextAction, hint, idempotent, unit, conversion, graph };
  }
  if (op === "business.run.parameters") {
    const contract = businessRunParameterContract(value);
    if (scope.externalPeer !== undefined) return { declared: contract.declared, parameters: contract.parameters };
    return {
      declared: contract.declared,
      parameters: contract.parameters,
      materialInputs: contract.materialInputs,
      rootInputs: contract.rootInputs,
      missingExternalInputs: contract.missingExternalInputs,
      architectureWarnings: contract.architectureWarnings,
    };
  }
  if (op === "factory.resources" || op === "external.resources") return value;
  if (op === "factory.links") {
    const result = object(value) ? value : {};
    const systems = Array.isArray(result.systems) ? result.systems.filter((item) => object(item) && typeof item.id === "string" && scope.systems.has(item.id)) : [];
    const links = Array.isArray(result.links) ? result.links.filter((item) => {
      const link = parseFactoryLink(item);
      return link && scope.systems.has(link.sourceSystemId) && scope.systems.has(link.targetSystemId);
    }) : [];
    return { systems, links };
  }
  const items = object(value) && Array.isArray(value.items) ? value.items : value;
  if (op === "business.units") {
    if (!Array.isArray(items)) return [];
    return items.filter(object).filter(item => (!scope.projectId || item.projectId === scope.projectId)
      && (!scope.configurationTargetIds || (typeof item.id === "string" && scope.configurationTargetIds.has(item.id))))
      .map(({ id, kind, projectId, name, status, harnessRuntime, model, operatorBinding, operatorReadiness,
        productionUnit, productionUnitId, productionStageKey }) => ({
        id, kind, projectId, name, status, harnessRuntime, model,
        ...(productionUnit ? { productionUnit } : {}),
        ...(typeof productionUnitId === "string" ? { productionUnitId } : {}),
        ...(typeof productionStageKey === "string" ? { productionStageKey } : {}),
        operatorBinding: reportedOperatorBinding(operatorBinding), operatorReadiness,
      }));
  }
  if (["business.runs", "business.artifacts", "business.materials", "business.conversions", "business.improvements", "business.revisions", "business.controls"].includes(op)) {
    if (!Array.isArray(items)) return [];
    return items.map((item) => {
      if (!object(item)) return null;
      if (scope.projectId && ["business.artifacts", "business.materials", "business.conversions"].includes(op)) {
        const metadata = object(item.metadata) ? item.metadata : {};
        if ((item.projectId ?? item.project_id ?? metadata.project_id ?? metadata.projectId) !== scope.projectId) return null;
      }
      const { id, status, trigger, ref, kind, summary, record_type: recordType, recordType: camelRecordType, units, inputs, outputs } = item;
      if (op === "business.improvements") return {
        ...(typeof id === "string" ? { id } : {}),
        ...(typeof status === "string" ? { status } : {}),
        ...(typeof item.feedback === "string" ? { feedback: item.feedback } : {}),
        ...(typeof item.decision === "string" ? { decision: item.decision } : {}),
        ...(typeof item.sourceRunId === "string" ? { source_run_id: item.sourceRunId } : {}),
        ...(Array.isArray(item.artifactRefs) ? { artifact_refs: item.artifactRefs } : {}),
        ...(Array.isArray(item.materialRefs) ? { material_refs: item.materialRefs } : {}),
      };
      if (op === "business.revisions") return {
        ...(typeof id === "string" ? { id } : {}),
        ...(typeof status === "string" ? { status } : {}),
        ...(typeof item.targetKind === "string" ? { target_kind: item.targetKind } : {}),
        ...(typeof item.targetId === "string" ? { target_id: item.targetId } : {}),
        ...(typeof item.patchSummary === "string" ? { patch_summary: item.patchSummary } : {}),
      };
      if (op === "business.controls") return {
        ...(typeof id === "string" ? { id } : {}),
        ...(typeof status === "string" ? { status } : {}),
        ...(typeof item.targetKind === "string" ? { target_kind: item.targetKind } : {}),
        ...(typeof item.targetId === "string" ? { target_id: item.targetId } : {}),
        ...(typeof item.kind === "string" ? { kind: item.kind } : {}),
        ...(typeof item.scope === "string" ? { scope: item.scope } : {}),
        ...(typeof item.reason === "string" ? { reason: item.reason } : {}),
      };
      return {
        ...(typeof id === "string" ? { id } : {}),
        ...(typeof status === "string" ? { status } : {}),
        ...(typeof trigger === "string" ? { trigger } : {}),
        ...(typeof ref === "string" ? { ref } : {}),
        ...(typeof kind === "string" ? { kind } : {}),
        ...(typeof summary === "string" ? { summary } : {}),
        ...(typeof recordType === "string" ? { record_type: recordType } : typeof camelRecordType === "string" ? { record_type: camelRecordType } : {}),
        ...(Array.isArray(units) ? { units } : {}),
        ...(Array.isArray(inputs) ? { inputs } : {}),
        ...(Array.isArray(outputs) ? { outputs } : {}),
      };
    }).filter(Boolean);
  }
  if (!object(value)) return null;
  if (op.startsWith("business.resource.") || op.startsWith("external.resource.")) return value;
  if (op === "factory.link.connect" || op === "factory.link.disconnect") {
    return { ...parseFactoryLink(value), changed: value.changed === true };
  }
  if (op === "business.run.show") {
    return { id: value.id, status: value.status, trigger: value.trigger, units: value.units, registry_runs: value.registry_runs };
  }
  if (op === "business.action.retry") return { inboxId: value.inboxId, status: value.status };
  if (op === "business.run.wait_external") return { status: value.status, wait: value.wait };
  if (op === "business.permission.grant" && object(value.permissionGrant)) {
    const grant = value.permissionGrant;
    return { id: grant.id, status: value.status, signalId: grant.signalId, unitRunId: grant.unitRunId, revisionId: grant.revisionId, grantDigest: grant.grantDigest };
  }
  if (op === "business.permission.grant" && value.state === "needs_human") {
    return { status: value.state, actionRequestId: value.action_request_id };
  }
  if (op === "business.permission.respond") {
    return { runId: value.runId, unitRunId: value.unitRunId, resumed: value.resumed };
  }
  if (op === "business.machine.publish") {
    return { unitId: value.id, status: value.status, sourceRef: value.sourceRef, entrypoint: value.entrypoint, access: value.access, usage: value.usage };
  }
  if (op === "business.machine.browser.publish" || op === "business.machine.browser.rollback") {
    return { unitId: value.id, status: value.status, recipeId: value.recipeId };
  }
  if (op === "business.operator.create") {
    return { unitId: value.id, status: value.status, harnessRuntime: value.harnessRuntime, model: value.model };
  }
  if (op === "project.secret.request" || op === "project.resource.ready" || op === "platform.credential.prompt" || op === "platform.constitution.propose" || op === "platform.constitution.draft.save") {
    return { id: value.request_id ?? value.id, status: value.state ?? value.status, ...(value.diagnostics ? { diagnostics: value.diagnostics } : {}) };
  }
  if (op === "browser.authorization.present") return {revision:value.revision,actions:value.actions};
  if (op === "browser.authorization.step") return { status:value.status, elements:value.elements, cardReceipt:value.cardReceipt };
  if (op === "browser.authorization.verification") return { updated:value.updated };
  if (op === "browser.authorization.health") return {configured:value.configured,health:value.health,lastCheck:value.lastCheck};
  if (op === "browser.authorization.list") return {items:value.items,nextCursor:value.nextCursor};
  if (op === "browser.authorization.start") return { id:value.id, cardId:value.cardId, status:value.status };
  if (op === "platform.settings.get" || op === "platform.settings.patch" || op === "platform.settings.preview" || op === "platform.harness.configure" || op === "platform.harness.preview" || op === "platform.harness.profiles"
    || op === "business.credential.delegate" || op === "business.credential.revoke") {
    return value;
  }
  if (op === "business.system.update") {
    const metadata = object(value.metadata) ? value.metadata : {};
    return {
      id: value.id,
      name: value.name,
      status: value.status,
      hidden: value.hidden === true || value.status === "archived" || metadata.hidden === true,
      disabled: value.disabled === true || value.status === "disabled" || value.status === "archived",
    };
  }
  if (op === "business.script.get") {
    const unit = object(value.unit) ? value.unit : value;
    const script = object(value.script) ? value.script : object(unit.metadata) && object(unit.metadata.script) ? unit.metadata.script : undefined;
    return { id: unit.id, language: script?.language, source: script?.source, updated_at: script?.updated_at,baseRevision:value.baseRevision };
  }
  if (op === "business.script.update") {
    const unit = object(value.unit) ? value.unit : value;
    const script = object(value.script) ? value.script : object(unit.metadata) && object(unit.metadata.script) ? unit.metadata.script : undefined;
    return { id: unit.id, status: unit.status, language: script?.language, updated_at: script?.updated_at };
  }
  if (op === "business.operator.skill.list" || op === "business.operator.skill.read" || op === "business.operator.skill.publish") return value;
  if (op === "business.bind" && object(value.unit) && object(value.binding)) {
    return { id: value.unit.id, harness: value.binding.harnessRuntime, model: value.binding.model, before: reportedOperatorBinding(value.before), operatorBinding: reportedOperatorBinding(value.binding) };
  }
  if (["business.graph.release.publish", "business.graph.release.rollback", "business.graph.release.shadow"].includes(op)) {
    return {
      id: value.id,
      status: value.status,
      base_release_id: value.baseReleaseId,
      created_at: value.createdAt,
      published_at: value.publishedAt,
      ...(value.shadow !== undefined ? { shadow: value.shadow } : {}),
      ...(value.offlineShadow !== undefined ? { offline_shadow: value.offlineShadow } : {}),
    };
  }
  return { id: value.id, status: value.status, ref: value.ref };
}

function reportedOperatorBinding(value: unknown) {
  if (!object(value)) return undefined;
  const { requestedRuntime, requestedProfileId, harnessRuntime, model, effectiveModel, profileId, profileRole, reason, requiredRuntime, configuredRuntimes } = value;
  return { requestedRuntime, requestedProfileId, harnessRuntime, model, effectiveModel, profileId, profileRole, reason, requiredRuntime, configuredRuntimes };
}

function denied(id: string, code: string, message: string, detail?: Record<string, unknown>): CtlResponse {
  return { id, ok: false, result: null, error: { code, message, ...(detail && { detail }) } };
}

type ResearchFailure = {
  source?: string;
  status?: number;
  errorCode?: string;
  failureClass?: string;
  fallbackPath?: string[];
  retryable?: boolean;
  message?: string;
  detail?: Record<string, unknown>;
};

type ResearchAttempt = { attempts: number; result?: unknown; lastFailure?: ResearchFailure };

function researchRequestKey(op: string, args: Record<string, unknown>): string {
  return digestBytes(canonicalBytes({ op, args }));
}

function normalizedResearchArgs(op: string, args: Record<string, unknown>): Record<string, unknown> {
  if (!op.startsWith("research.") || typeof args.url !== "string") return args;
  return { ...args, url: normalizeResearchUrl(args.url) };
}

function researchSource(op: string, args: Record<string, unknown>, error?: unknown): string | undefined {
  if (error instanceof ForemanResearchError && error.url) return error.url;
  if (typeof args.url === "string" && args.url.trim()) return args.url;
  if (op === "research.search") return "search-provider";
  if (op.startsWith("research.browser")) return typeof args.sessionId === "string" ? `research-browser:${args.sessionId}` : "research-browser";
  return undefined;
}

function researchStatus(error: unknown): number | undefined {
  const message = error instanceof Error ? error.message : String(error);
  const match = message.match(/\bHTTP\s+(\d{3})\b/i);
  return match ? Number(match[1]) : undefined;
}

function researchErrorDetail(error: unknown): Record<string, unknown> | undefined {
  if (error instanceof ForemanResearchError && object(error.detail)) return error.detail;
  if (object(error) && object(error.detail)) return error.detail;
  if (object(error) && object(error.researchDetail)) return error.researchDetail;
  return undefined;
}

function researchFallbackPath(failureClass: string): string[] {
  if (failureClass === "transient") return ["research-browser", "alternate-search-provider", "direct-url"];
  if (failureClass === "source_unavailable") return ["research-browser", "alternate-source"];
  if (failureClass === "policy") return ["stop-source"];
  return ["correct-request"];
}

function researchNextAction(locale: PlatformLocale, failureClass?: string): string {
  if (failureClass === "source_unavailable") return renderPrompt("foreman.feedback-research-source", locale);
  if (failureClass === "transient") return renderPrompt("foreman.feedback-research-transient", locale);
  if (failureClass === "policy") return renderPrompt("foreman.feedback-research-policy", locale);
  return renderPrompt("foreman.feedback-research-invalid", locale);
}

function factoryResearchFailureClass(code: string): "transient" | "invalid" {
  return code === "BROWSER_NOT_READY" || code === "BROWSER_TAB_BUSY" ? "transient" : "invalid";
}

function researchDetail(locale: PlatformLocale, input: {
  attempts: number;
  calls: number;
  elapsedMs: number;
  source?: string;
  status?: number;
  errorCode?: string;
  failureClass?: string;
  fallbackPath?: string[];
  retryCount?: number;
  retryable?: boolean;
  sourceUnavailable?: boolean;
  detail?: Record<string, unknown>;
}) {
  return {
    research: {
      attempts: input.attempts,
      retryCount: input.retryCount ?? Math.max(0, input.attempts - 1),
      callsUsed: input.calls,
      elapsedMs: input.elapsedMs,
      ...(input.source ? { source: input.source } : {}),
      ...(input.status !== undefined ? { status: input.status } : {}),
      ...(input.errorCode ? { errorCode: input.errorCode } : {}),
      ...(input.failureClass ? { failureClass: input.failureClass } : {}),
      ...(input.fallbackPath?.length ? { fallbackPath: input.fallbackPath } : {}),
      ...(input.detail ? { detail: input.detail } : {}),
      retryable: input.retryable ?? false,
      sourceUnavailable: input.sourceUnavailable ?? false,
      limited: false,
      nextAction: researchNextAction(locale, input.failureClass),
    },
  } satisfies Record<string, unknown>;
}

export function openForemanMailbox(scope: Scope, fetchBusiness: FetchBusiness, registerRepository?: RegisterRepository | RegisterRepositoryAsync) {
  const locale = scope.promptLocale ?? getActivePlatformSettings().promptLocale;
  const root = mkdtempSync(join(tmpdir(), "mao-foreman-"));
  let active = true;
  let stopped: Promise<void> | undefined;
  try {
    const requests = join(root, "requests");
    const responses = join(root, "responses");
    mkdirSync(requests);
    mkdirSync(responses);
    chmodSync(requests, 0o1777);
    chmodSync(responses, 0o755);
    const systems = new Set(scope.systems);
    const external = scope.externalPeer !== undefined;
    // Reviews authorize this claimed turn only. Stored peer ratings and previous turns never authorize a run.
    let positiveReview = false;
    let externalRun: { digest: string; reply: CtlResponse } | undefined;
    const externalActive = async () => {
      if (!external) return true;
      try {
        return Boolean(active && scope.externalPeer && scope.ownsClaim && await scope.externalActive?.() === true);
      } catch { return false; }
    };
    const externalDenied = (id: string) => denied(id, "A2A_FOREMAN_SCOPE",
      locale === "zh-CN" ? "该操作超出外部对话授权，请管理员在本地另行确认。" : "This operation requires separate approval from a local administrator.");
    const externalAccess = async ({ id, op, args }: CtlRequest) => {
      if (!await externalActive() || !externalOperations.has(op)) return externalDenied(id);
      if (op === "management.help" && (typeof args.op !== "string" || !externalOperations.has(args.op))) return externalDenied(id);
      if (op === "a2a.review") {
        if (args.peer !== scope.externalPeer || Object.keys(args).some(k => !["peer", "verdict", "reason"].includes(k))) return externalDenied(id);
        positiveReview = false;
      }
      if (op === "business.run.parameters" || op === "business.run") {
        if (!identifier(args.systemId) || !systems.has(args.systemId)
          || Object.keys(args).some(k => k !== "systemId" && !(k === "parameters" && op === "business.run"))) return externalDenied(id);
        if (op === "business.run") {
          if (!scope.canWrite?.()) return externalDenied(id);
          if (!positiveReview) return denied(id, "A2A_REVIEW_REQUIRED", locale === "zh-CN"
            ? "请先核验本次请求并提交 a2a.review，只有本轮肯定评价才能启动业务。" : "Verify the request and submit a positive a2a.review for this turn before starting a run.");
        }
      }
    };
    const registeredProjects = new Map<string, string>();
    const operations = { ...scope, systems, projectSystem: (id: string) => registeredProjects.get(id) ?? scope.projectSystem(id) };
    const services = { fetchBusiness, registerRepository, registerAuthoredProject: scope.registerAuthoredProject,
      publishAuthoredProject: scope.publishAuthoredProject };
    const mutate = (request: CtlRequest, apply: (services: ForemanMailboxServices) => Promise<CtlResponse>) =>
      scope.mutate ? scope.mutate({ id: request.id, digest: digestBytes(canonicalBytes(request)),
        ...(productionWrites.has(request.op)&&{operation:request.op}) }, apply) : apply(services);
    let operationCount = 0;
    const researchStartedAt = scope.traceNow?.();
    const researchElapsedMs = () => {
      const current = scope.traceNow?.();
      if (!researchStartedAt || !current) return 0;
      return Math.max(0, Date.parse(current) - Date.parse(researchStartedAt));
    };
    const researchAttempts = new Map<string, ResearchAttempt>();
    let researchCalls = 0;
    let questionPending = false;
    let faultRetryAccepted = false;
    let rebuildAccepted: ReturnType<typeof readRebuildReceipt>;
    let repair: Awaited<ReturnType<typeof readFaultRepair>>;
    let originalRepair: typeof repair;
    let recoveryReason: string | undefined;
    let recoveryHandled = false;
    const execute = async (command: CtlRequest, recordEffect: (effect: string) => void): Promise<CtlResponse> => {
        const { id, op, args } = command;
        if (!active) return denied(id, "FOREMAN_MAILBOX_CLOSED", "厂长邮箱已关闭");
        if (faultRetryAccepted) return denied(id, "FOREMAN_RETRY_ACCEPTED", renderPrompt("foreman.feedback-retry-accepted", locale));
        if (rebuildAccepted) return denied(id, "FOREMAN_REBUILD_ACCEPTED", renderPrompt("foreman.feedback-rebuild-accepted", locale));
        if (scope.ownsClaim && !await scope.ownsClaim()) return denied(id, "FOREMAN_CLAIM_LOST", "厂长轮次已结束");
        // The dedicated review mailbox has no fallback to the general management API.
        if (scope.arbitration && op !== "management.capabilities" && op !== "management.help") {
          if (op !== "conflict.inspect" && op !== "conflict.recommend" && op !== "conflict.resolve") return denied(id, "FOREMAN_ARBITRATION_SCOPE", "裁决会话只能处理当前案件");
          if (op === "conflict.resolve" && (scope.readOnly || !scope.canWrite?.())) return denied(id, "FOREMAN_ARBITRATION_SCOPE", "当前轮次不可裁决");
          const reply = await scope.arbitration(command, scope.redactText ?? (text => text));
          if (reply.ok && op === "conflict.recommend") recordEffect("pending");
          if (reply.ok && op === "conflict.resolve") {
            recordEffect("written");
            if (object(reply.result) && !reply.result.replay) operationCount++;
          }
          return reply;
        }
        if (op === "conflict.inspect" || op === "conflict.recommend" || op === "conflict.resolve") return denied(id, "FOREMAN_ARBITRATION_SCOPE", "仅裁决会话可以处理案件");
        if (scope.handlingExecutionFault && opensExecutionCard(op, args)) {
          return denied(id, "FOREMAN_EXECUTION_FAULT_OWNED", renderPrompt("foreman.feedback-fault-ownership", locale));
        }
        if (op === "business.question.answer") {
          if (!scope.onQuestionAnswer || scope.readOnly || !scope.canWrite?.()) return denied(id, "OPERATOR_QUESTION_UNAVAILABLE", renderPrompt("foreman.feedback-question-scope", locale));
          if (!identifier(args.signalId) || typeof args.value !== "string" || Object.keys(args).some(key => !["signalId", "value"].includes(key))) {
            return denied(id, "FOREMAN_OPERATION_INVALID", renderPrompt("foreman.feedback-question-fields", locale));
          }
          try {
            const result = await scope.onQuestionAnswer(args.signalId, args.value.trim());
            recordEffect("written");
            operationCount++;
            return { id, ok: true, result, error: null };
          } catch (error) {
            const code = error instanceof Error && error.message.startsWith("OPERATOR_QUESTION_") ? error.message : "OPERATOR_QUESTION_FAILED";
            return denied(id, code, renderPrompt("foreman.feedback-question-answer", locale));
          }
        }
        if (op === "operator.signal") {
          const question = foremanQuestionFromSignal(args);
          if (!scope.onQuestion || !question) {
            return denied(id, "FOREMAN_OPERATION_INVALID", renderPrompt("foreman.feedback-signal-format", locale));
          }
          if (question.signalId && (scope.readOnly || !scope.canWrite?.())) {
            return denied(id, "OPERATOR_QUESTION_UNAVAILABLE", renderPrompt("foreman.feedback-signal-scope", locale));
          }
          try {
            const result = await scope.onQuestion(question);
            if (result && !result.paused) return { id, ok: true, result: { accepted: true, ...result }, error: null };
          } catch (error) {
            const code = error instanceof Error && /^(FOREMAN|OPERATOR)_QUESTION_/.test(error.message) ? error.message : "FOREMAN_QUESTION_FAILED";
            return denied(id, code, renderPrompt("foreman.feedback-signal-mismatch", locale));
          }
          questionPending = true;
          recordEffect("pending");
          return { id, ok: true, result: { accepted: true, paused: true, signal_id: id }, error: null };
        }
        if (op === "management.capabilities" || op === "management.help") {
          const key = op === "management.help" ? "op" : "prefix";
          const filter = args[key];
          if (Object.keys(args).some((name) => name !== key) || (filter !== undefined && !identifier(filter))
            || (key === "op" && (typeof filter !== "string" || !managementCapabilities.has(filter)))) {
            return denied(id, "FOREMAN_OPERATION_INVALID", renderPrompt("foreman.feedback-capability-name", locale));
          }
          const result = managementCapabilityDocument(typeof filter === "string" ? { [key]: filter } : {}, (entry) => {
            if (!entry.execution.identities.includes("foreman")) return false;
            if (scope.arbitration) return entry.scope === "arbitration" || entry.op.startsWith("management.");
            if (entry.scope === "arbitration") return false;
            if (scope.handlingExecutionFault && executionCardOperations.has(entry.op)) return false;
            if (entry.op === "business.question.answer") return Boolean(!scope.readOnly && scope.onQuestionAnswer && scope.canWrite?.());
            if (entry.op.startsWith("a2a.") && (!scope.a2a || !scope.foremanProfileId || !scope.ownsClaim || scope.readOnly
              || entry.effect === "write" && !scope.canWrite?.())) return false;
            if (scope.readOnly) return entry.op === "business.run.show" || entry.scope === "turn";
            if (entry.op === "operator.signal") return Boolean(scope.onQuestion);
            if (entry.op === "foreman.experience.list") return Boolean(scope.experience);
            if (entry.op === "foreman.experience.save") return Boolean(scope.experience && scope.canWrite?.());
            if (entry.effect === "write" && scope.canWrite?.() === false) return false;
            if (entry.effect === "write" && scope.configurationTargetIds && !configurationFaultWrites.has(entry.op)) return false;
            if (entry.execution.channel === "machine-development" && !scope.machineDevelopment) return false;
            if (entry.op === "machine.gateway.settings.get" && !scope.machineGateway) return false;
            if (entry.op === "machine.gateway.settings.configure" && (!scope.machineGateway?.canConfigureSharedPort || !scope.ownsClaim || !scope.canWrite?.())) return false;
            if (entry.execution.channel === "maintenance" && (!process.env.MAO_MAINTENANCE_DIR || (entry.effect === "write" && !scope.canWrite?.()))) return false;
            if (scope.projectId && (entry.op.startsWith("maintenance.source.") || ["maintenance.releases", "maintenance.release", "maintenance.rollback"].includes(entry.op))) return false;
            if (entry.op === "foreman.diagnostics.get") return Boolean(scope.diagnostics);
            if (entry.op === "business.run.wait_external") return Boolean(scope.handlingRunFault);
            if (scope.projectId && entry.op.startsWith("business.operator.skill.")) return entry.effect === "read"
              && Boolean(scope.ownsClaim && scope.handlingRunFault && scope.faultOperatorId);
            if (entry.op === "business.run.rebuild") return canRebuild(scope);
            if (entry.op === "business.run" && scope.handlingResourceRequest) return false;
            if (entry.op === "business.operator.ensure" && (!scope.projectId || !scope.ownsClaim)) return false;
            if (scope.projectId && ["factory.link.connect", "factory.link.disconnect", "business.operator.create"].includes(entry.op)) return false;
            if (entry.op === "business.permission.respond") return Boolean(scope.permissionSignal);
            if (entry.op === "project.register") return Boolean(registerRepository);
            if (entry.op === "project.source.publish") return Boolean(scope.captureProjectSource && scope.publishAuthoredProject);
            if (entry.op === "project.source.checkout") return Boolean(scope.checkoutAuthoredProject);
            return true;
          }, locale);
          recordEffect("read");
          if (external) {
            // Avoid advertising host management paths, readbacks or unsupported run fields to an external turn.
            const items = result.items.filter(entry => externalOperations.has(entry.op)).map(entry => ({
              op: entry.op, effect: entry.effect, available: entry.available
                && (!entry.op.startsWith("business.") || systems.size > 0)
                && (entry.op !== "business.run" || positiveReview && !externalRun && Boolean(scope.canWrite?.())),
              parameters: entry.op === "business.run" ? { required: ["systemId"], optional: ["parameters"] } : entry.parameters,
            }));
            return { id, ok: true, result: { schema: result.schema, items }, error: null };
          }
          return { id, ok: true, result, error: null };
        }
        if (op === "foreman.diagnostics.get") {
          if (!scope.diagnostics || Object.keys(args).length) return denied(id, "FOREMAN_OPERATION_INVALID", renderPrompt("foreman.feedback-diagnostics", locale));
          const result = await scope.diagnostics();
          return result ? { id, ok: true, result, error: null } : denied(id, "FOREMAN_MAILBOX_CLOSED", "厂长邮箱已关闭");
        }
        if (op === "research.fetch" || op === "research.search" || op === "research.browser.open" || op === "research.browser.observe" || op === "research.browser.step" || op === "research.browser.close") {
          if (scope.readOnly) return denied(id, "FOREMAN_MAILBOX_READ_ONLY", renderPrompt("foreman.feedback-research-read-only", locale));
          if (!scope.research) return denied(id, "FOREMAN_RESEARCH_UNAVAILABLE", "当前 Foreman 没有外部研究能力");
          const requestArgs = normalizedResearchArgs(op, args);
          const key = researchRequestKey(op, requestArgs);
          const previous = researchAttempts.get(key) ?? { attempts: 0 };
          if (previous.result !== undefined) {
            recordEffect("external");
            return { id, ok: true, result: previous.result, error: null };
          }
          if (previous.lastFailure?.retryable === false) {
            return denied(id, previous.lastFailure.errorCode ?? "FOREMAN_RESEARCH_FAILED", previous.lastFailure.message ?? renderPrompt("foreman.feedback-research-cached-failure", locale), researchDetail(locale, {
              attempts: previous.attempts, calls: researchCalls, elapsedMs: researchElapsedMs(), ...previous.lastFailure,
            }));
          }
          previous.attempts++;
          researchAttempts.set(key, previous);
          researchCalls++;
          try {
            const result = await scope.research.execute(op, requestArgs, { inboxId: scope.inboxId, projectId: scope.projectId });
            previous.result = result;
            recordEffect("external");
            return { id, ok: true, result, error: null };
          } catch (error) {
            const message = scope.redactText?.(error instanceof Error ? error.message : String(error)) ?? String(error);
            const factoryError = error instanceof FactoryError ? error : undefined;
            const code = error instanceof ForemanResearchError ? error.code : factoryError?.code ?? "FOREMAN_RESEARCH_FAILED";
            const failureClass = error instanceof ForemanResearchError ? classifyResearchError(error.code)
              : factoryError ? factoryResearchFailureClass(factoryError.code) : "transient";
            const sourceUnavailable = failureClass === "source_unavailable" || failureClass === "policy";
            const retryable = failureClass === "transient";
            const detail = researchErrorDetail(error);
            previous.lastFailure = {
              source: researchSource(op, requestArgs, error),
              status: researchStatus(error),
              errorCode: code,
              failureClass,
              fallbackPath: researchFallbackPath(failureClass),
              retryable,
              message,
              ...(detail && Object.keys(detail).length ? { detail } : {}),
            };
            return denied(id, code, message.slice(0, 400), researchDetail(locale, {
              attempts: previous.attempts, calls: researchCalls, elapsedMs: researchElapsedMs(),
              ...previous.lastFailure,
              failureClass, retryable, sourceUnavailable,
            }));
          }
        }
        if (scope.readOnly && op !== "business.run.show") return denied(id, "FOREMAN_MAILBOX_READ_ONLY", renderPrompt("foreman.feedback-result-scope", locale));
        if (op === "foreman.experience.list" || op === "foreman.experience.save") {
          if (!scope.experience) return denied(id, "FOREMAN_EXPERIENCE_SCOPE_UNAVAILABLE", "无法确定本轮经验的保存范围");
          const write = op === "foreman.experience.save";
          if (write && !scope.canWrite?.()) return denied(id, "FOREMAN_PLAN_READ_ONLY", renderPrompt("foreman.feedback-experience-scope", locale));
          try {
            const result = write
              ? await scope.experience.save(args)
              : await scope.experience.list(args);
            if ("saved" in result ? result.saved : true) recordEffect(write ? "written" : "read");
            return { id, ok: true, result, error: null };
          } catch (error) {
            if (!(error instanceof ForemanExperienceError)) throw error;
            return denied(id, error.code, error.message);
          }
        }
        if (scope.configurationTargetIds && managementCapabilities.get(op)?.effect !== "read" && op !== "business.run.wait_external") {
          if (!configurationFaultWrites.has(op) || (op !== "platform.harness.configure" &&
            (typeof args.unitId !== "string" || !scope.configurationTargetIds.has(args.unitId)))) {
            return denied(id, "FOREMAN_CONFIGURATION_TASK_SCOPE", renderPrompt("foreman.feedback-configuration-scope", locale));
          }
        }
        if (managementCapabilities.get(op)?.execution.channel === "maintenance") {
          const directory = process.env.MAO_MAINTENANCE_DIR;
          if (!directory) return denied(id, "MAINTENANCE_UNCONFIGURED", "本工厂尚未登记宿主维护服务");
          const releaseMutation = op === "maintenance.release" || op === "maintenance.rollback";
          const sourceWorkspace = op.startsWith("maintenance.source.");
          if (scope.projectId && (sourceWorkspace || releaseMutation || op === "maintenance.releases")) return denied(id, "FOREMAN_OPERATION_INVALID", renderPrompt("foreman.feedback-release-scope", locale));
          const write = managementCapabilities.get(op)?.effect === "write";
          if (write && !scope.canWrite?.()) return denied(id, "FOREMAN_PLAN_READ_ONLY", renderPrompt("foreman.feedback-maintenance-write", locale));
          if (releaseMutation && (Object.keys(args).length !== 2 || typeof args.revision !== "string" || typeof args.expected !== "string")) {
            return denied(id, "FOREMAN_OPERATION_INVALID", renderPrompt("foreman.feedback-release-commit", locale));
          }
          const forwarded = sourceWorkspace
            ? op === "maintenance.source.begin"
              ? { expected: args.expected, owner: scope.inboxId, workspace: id }
              : op === "maintenance.source.read"
                ? { workspace: args.workspace, path: args.path, owner: scope.inboxId }
                : { workspace: args.workspace, expected: args.expected, message: args.message, files: args.files, owner: scope.inboxId }
            : releaseMutation ? { revision: args.revision, expected: args.expected, requestId: id, origin: "foreman" }
            : op === "maintenance.repair" ? { resource: args.resource, requestId: id } : {};
          recordEffect(write ? "pending" : "read");
          try {
            const sent = await maintenanceRequest(op, forwarded, { ctl: directory, timeoutMs: 15000 });
            return { ...sent, id };
          } catch { return denied(id, "MAINTENANCE_UNAVAILABLE", "宿主维护服务未返回回执"); }
        }
        const refusePlanWrite = () => {
          const code = "FOREMAN_PLAN_READ_ONLY";
          return denied(id, code, renderPrompt("foreman.feedback-plan-read-only", locale));
        };
        // Keep the plan-mode boundary visible even when a write request also
        // has malformed or incomplete arguments. The model needs the
        // permission result before it spends another turn repairing a write
        // call that cannot run in this mode.
        if (scope.canWrite?.() === false && managementCapabilities.get(op)?.effect === "write") {
          return refusePlanWrite();
        }
        if (op === "a2a.list" || op === "a2a.send" || op === "a2a.get" || op === "a2a.review") {
          if (!scope.a2a || !scope.foremanProfileId || !scope.ownsClaim) return denied(id, "A2A_UNAVAILABLE", "本轮厂长未启用 A2A");
          const write = op === "a2a.send" || op === "a2a.review";
          if (write && !scope.canWrite?.()) return refusePlanWrite();
          const actor = { role: "foreman" as const, profileId: scope.foremanProfileId, sessionId: scope.graphOwner?.sessionId };
          const current = async () => active && (!write || Boolean(scope.canWrite?.())) && await scope.ownsClaim!() && await externalActive();
          try {
            const result = await scope.a2a.call(actor, op, args, current);
            if (!await current()) return denied(id, "FOREMAN_CLAIM_LOST", "厂长轮次已结束");
            if (external && op === "a2a.review") {
              if (!object(result) || result.recorded !== true) return denied(id, "A2A_REVIEW_FAILED", "A2A_REVIEW_FAILED");
              positiveReview = args.verdict === "positive";
            }
            recordEffect(write ? "written" : "read");
            return { id, ok: true, result, error: null };
          } catch (cause) {
            const error = a2aMailboxError(cause);
            return denied(id, error.code, error.message);
          }
        }
        if (op === "machine.gateway.settings.get" || op === "machine.gateway.settings.configure") {
          const gateway = scope.machineGateway;
          if (!gateway) return denied(id, "MACHINE_GATEWAY_UNAVAILABLE", "当前工厂的 Machine 应用网关不可用");
          const write = op === "machine.gateway.settings.configure";
          if (write && !scope.canWrite?.()) return refusePlanWrite();
          if (write && (!gateway.canConfigureSharedPort || !scope.ownsClaim)) {
            return denied(id, "FORBIDDEN_SCOPE", renderPrompt("foreman.feedback-gateway-scope", locale));
          }
          if (Object.keys(args).length !== (write ? 1 : 0) || (write && !Object.hasOwn(args, "sharedPort"))) {
            return denied(id, "MACHINE_REQUEST_INVALID", write ? renderPrompt("foreman.feedback-gateway-write", locale) : renderPrompt("foreman.feedback-gateway-read", locale));
          }
          try {
            if (write) {
              await gateway.service.configure(args.sharedPort, () => active && scope.ownsClaim!());
              operationCount++;
            }
            const result = await gateway.service.settings(undefined, systemId => systems.has(systemId), scope.projectId);
            recordEffect(write ? "written" : "read");
            return { id, ok: true, result, error: null };
          } catch (error) {
            if (!(error instanceof FactoryError)) throw error;
            return denied(id, error.code, scope.redactText?.(error.message) ?? error.message);
          }
        }
        if (scope.canWrite?.() === false && ["project.register", "project.source.publish", "project.source.checkout"].includes(op)) {
          return refusePlanWrite();
        }
        if (machineDevelopmentOperations.has(op)) {
          const { systemId } = args;
          const development = scope.machineDevelopment;
          const read = isMachineDevelopmentRead(op);
          if (!development || !identifier(systemId) || !systems.has(systemId)) {
            return denied(id, "MACHINE_DEVELOPMENT_FORBIDDEN", renderPrompt("foreman.feedback-machine-scope", locale));
          }
          if (!read && scope.canWrite?.() === false) return refusePlanWrite();
          try {
            const result = await development.service.execute(op, args, { role: "foreman", id: development.subjectId,
              businessSystemId: systemId, projectId: scope.projectId, active: development.active }, development.workspace);
            recordEffect(op === "machine.dev.request" ? "pending" : read ? "read" : "written");
            if (!read) operationCount++;
            return { id, ok: true, result, error: null };
          } catch (error) {
            if (!(error instanceof FactoryError)) throw error;
            return denied(id, error.code, scope.redactText?.(error.message) ?? error.message);
          }
        }
        if (op === "project.register") {
          const input = parseRepositoryRegistration(args);
          if (!input || !registerRepository || input.workspaceDir && !scope.captureProjectSource
            || (input.systemId !== undefined && !systems.has(input.systemId))) {
            return denied(id, "FOREMAN_OPERATION_INVALID", renderPrompt("foreman.feedback-project-register", locale));
          }
          const reply = await mutate(command, async (services) => {
            try {
              const { workspaceDir, ...registration } = input;
              const result = workspaceDir && scope.captureProjectSource
                ? await services.registerAuthoredProject?.(registration, await scope.captureProjectSource(workspaceDir, registration.repoUrl))
                : await services.registerRepository?.(registration);
              return result ? { id, ok: true, result, error: null } : denied(id, "FOREMAN_OPERATION_FAILED", "无法登记目标业务系统中的项目");
            } catch (error) {
              if (error instanceof AuthoredProjectSourceError) return denied(id, "PROJECT_SOURCE_INVALID", error.message);
              throw error;
            }
          });
          if (reply.ok && object(reply.result) && typeof reply.result.systemId === "string") {
            systems.add(reply.result.systemId);
            if (typeof reply.result.projectId === "string") registeredProjects.set(reply.result.projectId, reply.result.systemId);
            operationCount++;
          }
          return reply;
        }
        if (op === "project.source.publish") {
          const { projectId, sourceId, expectedDigest } = args;
          const workspaceDir = parseWorkspaceDirectory(args.workspaceDir);
          if (!scope.captureProjectSource || !projectInScope(projectId, operations) || !workspaceDir
            || sourceId !== undefined && !identifier(sourceId)
            || expectedDigest !== undefined && (typeof expectedDigest !== "string" || !/^sha256:[0-9a-f]{64}$/.test(expectedDigest))) {
            return denied(id, "FOREMAN_OPERATION_INVALID", renderPrompt("foreman.feedback-project-publish", locale));
          }
          const reply = await mutate(command, async ({ publishAuthoredProject }) => {
            try {
              const snapshot = await scope.captureProjectSource!(workspaceDir);
              const result = await publishAuthoredProject?.({ projectId, sourceId, expectedDigest }, snapshot);
              return result ? { id, ok: true, result, error: null } : denied(id, "FOREMAN_OPERATION_FAILED", "目标项目已不存在");
            } catch (error) {
              if (error instanceof AuthoredProjectSourceError) return denied(id, "PROJECT_SOURCE_INVALID", error.message);
              throw error;
            }
          });
          if (reply.ok) operationCount++;
          return reply;
        }
        if (op === "project.source.checkout") {
          const { projectId, sourceId, sourceDigest } = args;
          const workspaceDir = parseWorkspaceDirectory(args.workspaceDir);
          if (!scope.checkoutAuthoredProject || !projectInScope(projectId, operations) || !workspaceDir
            || sourceId !== undefined && !identifier(sourceId)
            || sourceDigest !== undefined && (typeof sourceDigest !== "string" || !/^sha256:[0-9a-f]{64}$/.test(sourceDigest))) {
            return denied(id, "FOREMAN_OPERATION_INVALID", renderPrompt("foreman.feedback-project-checkout", locale));
          }
          try {
            const result = await scope.checkoutAuthoredProject(projectId, { workspaceDir, sourceId, sourceDigest });
            return result ? { id, ok: true, result, error: null } : denied(id, "FOREMAN_OPERATION_FAILED", "目标项目已不存在");
          } catch (error) {
            if (error instanceof AuthoredProjectSourceError) return denied(id, "PROJECT_SOURCE_INVALID", error.message);
            throw error;
          }
        }
        if (op === "business.run" || op === "business.run.parameters") {
          const { systemId, mode, verificationFor, inputs, parameters } = args;
          if (!identifier(systemId)) return denied(id, "BUSINESS_RUN_SYSTEM_INVALID", renderPrompt("foreman.feedback-run-system", locale), { field: "systemId" });
          if (!systems.has(systemId) || (scope.projectId && operations.projectSystem(scope.projectId) !== systemId)) {
            return denied(id, "FORBIDDEN_SCOPE", renderPrompt("foreman.feedback-run-scope", locale), { field: "systemId" });
          }
          if (op === "business.run") {
            if (scope.canWrite?.() === false) return refusePlanWrite();
            if (scope.handlingResourceRequest) {
              return denied(id, "RESOURCE_RUN_SCOPE_REQUIRED", renderPrompt("foreman.feedback-resource-rebuild", locale));
            }
            if (mode !== undefined && mode !== "debug" && mode !== "start") {
              return denied(id, "FACTORY_RUN_MODE_INVALID", renderPrompt("foreman.feedback-run-mode", locale), { field: "mode" });
            }
            if (scope.handlingRunFault && (mode !== "debug" || verificationFor === undefined)) {
              return denied(id, "FAULT_VERIFICATION_REQUIRED", renderPrompt("foreman.feedback-verification-required", locale));
            }
            if (verificationFor !== undefined && (mode !== "debug" || !object(verificationFor)
              || !identifier(verificationFor.runId) || !identifier(verificationFor.unitRunId)
              || typeof verificationFor.attempt !== "number" || !Number.isSafeInteger(verificationFor.attempt) || verificationFor.attempt < 1)) {
              return denied(id, "FAULT_VERIFICATION_INVALID", renderPrompt("foreman.feedback-verification-format", locale), { field: "verificationFor" });
            }
            if (!references(inputs)) {
              return denied(id, "BUSINESS_RUN_INPUTS_INVALID", renderPrompt("foreman.feedback-run-inputs", locale), { field: "inputs" });
            }
            if (parameters !== undefined && !object(parameters)) {
              return denied(id, "BUSINESS_RUN_PARAMETERS_INVALID", renderPrompt("foreman.feedback-run-parameters", locale), { field: "parameters" });
            }
          }
        }
        if (op === "business.artifact") {
          return denied(id, "BUSINESS_ARTIFACT_OPERATION_RETIRED", renderPrompt("foreman.feedback-artifact-retired", locale));
        }
        const argumentError = productionArgumentError(op, op === "business.conversion.register" && object(args.architecture)
          ? { ...args.architecture, systemId: args.systemId } : args, locale);
        if (argumentError) return denied(id, argumentError.code, argumentError.message, argumentError);
        const resourceError = resourceArgumentError(op, args, locale);
        if (resourceError) return denied(id, resourceError.code, resourceError.message, resourceError.detail);
        const request = operation(id, op, args, operations);
        if (!request) {
          return denied(id, "FOREMAN_OPERATION_INVALID", renderPrompt("foreman.feedback-operation-scope", locale));
        }
        const read = request.method === "GET" || request.preview;
        if (!read && scope.canWrite?.() === false) return refusePlanWrite();
        recordEffect(read ? "read" : "written");
        const apply = async ({ fetchBusiness }: ForemanMailboxServices): Promise<CtlResponse> => {
          const businessRequest = new Request("http://localhost" + request.path, {
            method: request.method,
            ...(request.body && { headers: { "content-type": "application/json" }, body: JSON.stringify(request.body) }),
          });
          promptLocales.set(businessRequest, locale);
          if (op.startsWith("browser.authorization.")) browserInboxes.set(businessRequest,scope.inboxId);
          if (scope.ownsClaim && await scope.ownsClaim()) authenticatedOperations.set(businessRequest, op);
          else if (scope.ownsClaim) return denied(id, "FOREMAN_CLAIM_LOST", "厂长轮次已结束");
          if ((op === "browser.authorization.health" || op === "browser.authorization.list") && projectInScope(args.projectId,operations)) {
            browserHealthTurns.set(businessRequest, {inboxId:scope.inboxId,projectId:args.projectId,systemId:operations.projectSystem(args.projectId)!});
          }
          if (op === "platform.constitution.propose" || op === "platform.constitution.draft.save") constitutionInboxes.set(businessRequest, scope.inboxId);
          if (op === "platform.harness.configure" && scope.foremanProfileId) harnessConfigurer.set(businessRequest, scope.foremanProfileId);
          if (op === "business.run") {
            runSystemScopes.set(businessRequest, new Set(scope.projectId ? [] : systems));
            const verification = args.verificationFor as Omit<OperatorFaultVerification, "inboxId"> | undefined;
            if (verification) runVerifications.set(businessRequest, { ...verification, inboxId: scope.inboxId });
          }
          if (op === "business.run.retry" || op === "business.run.wait_external" || op === "business.run.rebuild") {
            const { runId, unitRunId, attempt } = args as unknown as Omit<OperatorFaultVerification, "inboxId">;
            runSystemScopes.set(businessRequest, new Set(scope.projectId ? [] : systems));
            runVerifications.set(businessRequest, { runId, unitRunId, attempt, inboxId: scope.inboxId });
          }
          if (op === "business.permission.grant") permissionGrantScopes.set(businessRequest, { projectId: scope.projectId });
          if (setupOperations.has(op) || productionWrites.has(op) || op === "business.units" || op === "business.run" || op === "business.run.rebuild" || op === "business.run.parameters" || op === "business.bind" || op.startsWith("business.credential.") || op === "business.script.get"
            || op === "business.operator.skill.list" || op === "business.operator.skill.read") {
            bindingScopes.set(businessRequest, { inboxId: scope.inboxId, projectId: scope.projectId, foremanProfileId: scope.foremanProfileId,
              ...(scope.graphOwner && {graphOwner:{...scope.graphOwner,inboxId:scope.inboxId,requestId:id}}) });
          }
          if (scope.configurationTargetIds && (op === "platform.harness.configure" || op === "platform.harness.preview")) {
            configurationTargets.set(businessRequest, scope.configurationTargetIds);
          }
          if (op === "business.permission.respond") permissionResponseScopes.set(businessRequest, scope.inboxId);
          if (op === "factory.resources" || op === "external.resources" || op === "project.secret.request" || op.startsWith("business.resource.") || op.startsWith("external.resource.")) resourceScopes.set(businessRequest, { inboxId: scope.inboxId, projectScope: scope.projectId });
          if (external && (!await externalActive() || op === "business.run" && !positiveReview)) return externalDenied(id);
          const response = await fetchBusiness(businessRequest);
          if (external && !response.ok) return denied(id, "A2A_RUN_FAILED",
            locale === "zh-CN" ? "业务请求未成功，请管理员在本地核对。" : "Request failed. Ask a local administrator to verify it.");
          if (op === "project.secret.request" && response.status === 400) {
            return denied(id, "FOREMAN_OPERATION_INVALID", "项目密钥名称无效");
          }
          if (!response.ok) {
            let detail = "";
            try {
              const payload = await response.json() as unknown;
              if (object(payload)) {
                const resourceError = resourceResponseError(op, payload.code, locale);
                if (resourceError) return denied(id, resourceError.code, resourceError.message, resourceError.detail);
                const value = [payload.message, payload.error, payload.code].find((item): item is string => typeof item === "string" && item.trim().length > 0);
                if (value) detail = (scope.redactText?.(value) ?? value).slice(0, 400);
                if (setupOperations.has(op) && typeof payload.code === "string") {
                  const { field, fields, format, example, errors, warnings, missingInputs, nextAction, hint, help, requiredScope } = payload;
                  const visible = JSON.parse(JSON.stringify({ op, field, fields, format, example, errors, warnings, missingInputs, nextAction, hint, help, requiredScope },
                    (_key, item) => typeof item === "string" ? (scope.redactText?.(item) ?? item) : item));
                  return denied(id, payload.code, detail, visible);
                }
                if (isRunError(op, payload.code)) {
                  const field = typeof payload.field === "string" ? (scope.redactText?.(payload.field) ?? payload.field).slice(0, 192) : undefined;
                  return denied(id, payload.code, detail, field ? { field } : undefined);
                }
                if (op === "business.action.retry" && response.status === 409 && payload.code === "FOREMAN_ACTION_NOT_RETRYABLE") {
                  return denied(id, payload.code, detail || renderPrompt("foreman.feedback-action-unavailable", locale));
                }
                if (op.startsWith("factory.link.") && typeof payload.code === "string" && payload.code.startsWith("FACTORY_LINK_")) {
                  return denied(id, payload.code, detail);
                }
              }
            } catch { /* Preserve the stable status-only error when the response is not JSON. */ }
            return denied(id, "FOREMAN_OPERATION_FAILED", `业务操作失败（HTTP ${response.status}）${detail ? `：${detail}` : ""}`);
          }
          if (op === "business.run.rebuild") {
            const result = readRebuildReceipt(await response.json().catch(() => undefined), args);
            if (!result) return denied(id, "RUN_REBUILD_RECEIPT_INVALID", renderPrompt("foreman.feedback-rebuild-receipt", locale));
            return { id, ok: true, result, error: null };
          }
          const result = reported(op, await response.json(), operations);
          if (op === "business.units" && typeof args.unitId === "string" && scope.configurationTargetIds?.has(args.unitId) && Array.isArray(result)) {
            const readiness = result.find((unit) => unit?.id === args.unitId)?.operatorReadiness;
            if (object(readiness)) await scope.onConfigurationChecked?.(args.unitId, readiness);
          }
          return { id, ok: true, result, error: null };
        };
        if (read) return apply(services);
        let reply: CtlResponse;
        if (external) {
          // Check the grant and the latest review before any local or persistent receipt can be replayed.
          if (op !== "business.run" || !positiveReview || !scope.canWrite?.() || !await externalActive()) return externalDenied(id);
          const digest = digestBytes(canonicalBytes(command));
          if (externalRun) return externalRun.digest === digest ? externalRun.reply : externalDenied(id);
          // A stable slot per inbox also prevents a second run after reclaiming a stale turn.
          const result = scope.mutate ? await scope.mutate({ id: "a2a-run", digest }, apply) : await apply(services);
          reply = { ...result, id };
          if (reply.ok) externalRun = { digest, reply };
        } else reply = await mutate(command, apply);
        // The candidate receipt commits with the mailbox transaction. This is
        // not a successful graph write and must not count as an applied change.
        if (productionWrites.has(op)&&reply.ok&&object(reply.result)&&reply.result.status==="conflict")
          return denied(id,"BUSINESS_GRAPH_COMPETITION","已保留候选并提交独立裁决，生产版本未变更。",
            {conflictId:reply.result.conflictId,candidate:reply.result.candidate});
        if (reply.ok && op !== "business.operator.ensure"
          && !(setupOperations.has(op) && object(reply.result) && reply.result.idempotent)) operationCount++;
        return reply;
    };
    const handle = async (command: CtlRequest) => {
        if (external) {
          const rejection = await externalAccess(command);
          if (rejection) return rejection;
        }
        const graph = command.op === "business.graph" || command.op === "business.unit.declare";
        const operator = command.op === "business.bind" || command.op === "business.script.update";
        const publish = command.op === "business.machine.publish" && identifier(command.args.unitId);
        const before = scope.handlingRunFault && (graph || operator || publish) && !recoveryHandled && scope.canWrite?.()
          ? await scope.faultRepair?.() : undefined;
        const startedAt = scope.traceNow?.();
        let effect: string | undefined;
        const reply = await execute(command, value => { effect = value; });
        if (before && reply.ok && command.args.systemId === before.args.systemId) {
          const after = await scope.faultRepair?.();
          const republished = publish && before.callable && after?.callable && before.primary === after.primary
            && before.unitId === scope.faultOperatorId && before.callable.projectId === scope.projectId
            && before.callable.unitId === command.args.unitId && before.callable.projectId === command.args.projectId
            && after.callable.unitId === before.callable.unitId && after.callable.projectId === before.callable.projectId
            && after.callable.digest !== before.callable.digest && object(reply.result) && reply.result.status === "ready"
            && reply.result.unitId === after.callable.unitId && reply.result.sourceRef === after.callable.sourceRef
            && reply.result.entrypoint === after.callable.entrypoint;
          if (after && after.args.unitRunId === before.args.unitRunId && (graph && after.primary !== before.primary
            || operator && command.args.unitId === before.unitId && after.implementation !== before.implementation || republished)) {
            originalRepair ??= before;
            repair = after;
          }
        }
        if (scope.handlingRunFault) {
          if (command.op === "business.run.wait_external" && reply.ok) {
            recoveryReason = "operator-fault-waiting-external";
            recoveryHandled = true;
          } else if (command.op === "business.run.retry" || command.op === "business.run.rebuild") {
            recoveryReason = reply.error?.code ?? undefined;
            recoveryHandled = recoveryReason !== "RUN_REBUILD_REQUIRED";
          } else if (command.op === "business.run" && (reply.ok || reply.error?.code === "RUN_REBUILD_UNSAFE")) {
            recoveryReason = reply.error?.code ?? undefined;
            recoveryHandled = true;
          }
        }
        if (reply.ok && effect === "written" && object(reply.result)) {
          const binding = reply.result.operatorBinding;
          if (object(binding) && binding.reason) effect = "blocked";
          else if (["queued", "needs_human", "pending_review", "waiting_resources"].includes(String(reply.result.status ?? reply.result.state))) effect = "pending";
        }
        if (command.op !== "foreman.diagnostics.get") {
          await scope.onOperation?.({
            inboxId: scope.inboxId, ...foremanMailboxReceipt({ op: command.op, ok: reply.ok, code: reply.error?.code, effect }),
            startedAt, completedAt: scope.traceNow?.(),
            detail: external ? undefined : foremanMailboxTraceDetail(command.op, command.args, reply.ok ? reply.result : reply.error, scope.traceRedact),
          });
        }
        // Enrich only the scoped single-unit reply, after recording the ordinary mailbox trace.
        if (command.op === "business.units" && reply.ok && Array.isArray(reply.result) && reply.result.length === 1
          && scope.operatorInstructions && scope.ownsClaim && scope.redactText && !scope.readOnly
          && scope.permissionSignal === undefined && !scope.configurationTargetIds) {
          const { systemId, unitId } = command.args;
          const [unit] = reply.result;
          if (identifier(systemId) && identifier(unitId) && unit.id === unitId && unit.kind === "operator"
            && projectInScope(unit.projectId, operations) && operations.projectSystem(unit.projectId) === systemId) {
            if (!active || !await scope.ownsClaim()) return denied(command.id, "FOREMAN_CLAIM_LOST", "厂长轮次已结束");
            const definition = await scope.operatorInstructions(systemId, unit.projectId, unitId);
            if (!active || !await scope.ownsClaim()) return denied(command.id, "FOREMAN_CLAIM_LOST", "厂长轮次已结束");
            if (definition) {
              const requirements = scope.redactText(sanitizePortableText(definition.requirements));
              return { ...reply, result: [{ ...unit, operatorInstructions: { ...definition, requirements } }] };
            }
          }
        }
        return reply;
    };
    const server = new CtlServer(root, { handle }, {
      responseMode: 0o644,
      afterResponse: async (command, response) => {
        if (command.op === "operator.signal" && response.ok && questionPending) await scope.onQuestionAccepted?.();
        if (command.op === "business.run.rebuild" && response.ok) {
          rebuildAccepted = readRebuildReceipt(response.result, command.args);
          if (rebuildAccepted) scope.onFaultRetryAccepted?.();
        }
        if (command.op === "business.run.retry" && response.ok && scope.handlingRunFault && scope.onFaultRetryAccepted) {
          // Only a committed retry transfers control to the existing fault-verification lifecycle.
          faultRetryAccepted = true;
          scope.onFaultRetryAccepted();
        }
      },
    });
    server.start();
    return {
      root,
      get operationCount() { return operationCount; },
      get questionPending() { return questionPending; },
      get faultRetryAccepted() { return faultRetryAccepted; },
      get rebuildAccepted() { return rebuildAccepted; },
      get recoveryReason() { return recoveryReason; },
      async recoverRepair() {
        if (!repair || recoveryHandled || questionPending || !active || !scope.canWrite?.() || !await scope.ownsClaim?.()) return;
        const latest = await scope.faultRepair?.();
        if (!latest || latest.args.unitRunId !== repair.args.unitRunId || latest.primary !== repair.primary
          || latest.implementation !== repair.implementation || latest.callable?.digest !== repair.callable?.digest) return;
        if (originalRepair && latest.primary === originalRepair.primary && latest.implementation === originalRepair.implementation
          && latest.callable?.digest === originalRepair.callable?.digest) return;
        recoveryHandled = true;
        const op = latest.primary !== latest.frozen ? "business.run.rebuild" : "business.run.retry";
        const reply = await handle({ id: "repair-" + scope.inboxId, op, args: latest.args });
        if (reply.ok && op === "business.run.rebuild") rebuildAccepted = readRebuildReceipt(reply.result, latest.args);
        if (reply.ok && op === "business.run.retry") faultRetryAccepted = true;
      },
      flush: () => server.pollOnce(),
      stop: () => { active = false; return stopped ??= server.stop(); },
      remove: () => rmSync(root, { recursive: true, force: true, maxRetries: 3 }),
    };
  } catch (error) {
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    throw error;
  }
}
