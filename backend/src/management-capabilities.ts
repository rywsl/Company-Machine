import { getActivePlatformSettings, type PlatformLocale } from "./platform-settings";
import { prompts } from "./prompt-library";
import { productionExamples } from "./production-arguments";
import { resourceSchemas } from "./resource-arguments";

type Scope = "platform" | "factory" | "system" | "project" | "unit" | "run" | "signal" | "authorization" | "turn" | "workspace" | "maintenance" | "experience" | "arbitration";
type Effect = "read" | "write";
type Channel = "mailbox" | "machine-development" | "maintenance";

const authorization: Record<Scope, string[]> = {
  platform: ["activeForemanTurn", "platformPolicy"],
  factory: ["activeForemanTurn", "turnVisibleSystems"],
  system: ["activeForemanTurn", "businessSystemScope"],
  project: ["activeForemanTurn", "projectScope"],
  unit: ["activeForemanTurn", "businessSystemScope", "targetUnit"],
  run: ["activeForemanTurn", "businessSystemScope", "runScope"],
  signal: ["activeForemanTurn", "currentSignalScope"],
  authorization: ["activeForemanTurn", "projectScope", "currentBrowserAuthorization"],
  turn: ["activeForemanTurn"],
  workspace: ["activeForemanTurn", "projectScope", "turnWorkspace"],
  maintenance: ["registeredMaintenanceService", "registeredResourceOrRelease"],
  experience: ["activeForemanTurn", "currentWorkScope"],
  arbitration: ["activeForemanTurn", "assignedConflict", "currentCaseGeneration"],
};

type Capability = {
  op: string;
  effect: Effect;
  scope: Scope;
  authorization: string[];
  parameters: { required: string[]; optional: string[] };
  parameterSchema?: { type: "object"; properties: Record<string, Record<string, unknown>>; required: string[]; oneOf?: Record<string, unknown>[] };
  examples?: Array<Record<string, unknown>>;
  description?: string;
  readBack: string[];
  execution: { channel: Channel; identities: ("foreman" | "local-maintainer")[] };
};

function capability(op: string, effect: Effect, scope: Scope, required = "", optional = "", readBack = "",
  channel: Channel = "mailbox", identities: Capability["execution"]["identities"] = ["foreman"]): Capability {
  const fields = (value: string) => value ? value.split(" ") : [];
  return { op, effect, scope, authorization: authorization[scope], parameters: { required: fields(required), optional: fields(optional) },
    readBack: ["result", ...fields(readBack)], execution: { channel, identities } };
}

const machine = (op: string, effect: Effect, required = "systemId machineId", optional = "", readBack = "") =>
  capability(op, effect, "system", required, optional, readBack, "machine-development");

const maintenance = (op: string, effect: Effect, required = "", readBack = "", mailbox = true) =>
  capability(op, effect, "maintenance", required, mailbox && op === "maintenance.repair" ? "requestId" : "", readBack, "maintenance",
    mailbox ? ["foreman", "local-maintainer"] : ["local-maintainer"]);

function capabilityEntries(locale: PlatformLocale, library = prompts): Capability[] {
  const renderPrompt = library.render.bind(library);
  const productionArguments = productionExamples(locale, library);
  const { authorizationSchema, resolutionSchema } = resourceSchemas(locale, library);

  function resolution(op: string, list: string): Capability {
    return {
      ...capability(op, "write", "signal", resolutionSchema.required.join(" "), "resourceId purpose", "business.run.show " + list),
      description: renderPrompt("management.resource.resolve", locale),
      parameterSchema: resolutionSchema,
      examples: [{ signalId: "signal-1", name: "SITE_LOGIN", kind: "browser_account", resourceId: "site-account" }],
    };
  }

  return [
    capability("management.capabilities", "read", "turn", "", "prefix"),
    capability("management.help", "read", "turn", "op"),
    capability("conflict.inspect", "read", "arbitration", "", "candidate"),
    capability("conflict.resolve", "write", "arbitration", "expectedGeneration decision reason", "candidate", "conflict.inspect"),
    capability("conflict.recommend", "write", "arbitration", "expectedGeneration decision reason", "candidate", "conflict.inspect"),
    {
      ...capability("operator.signal", "write", "turn", "kind summary", "input options detail allow_custom signalId requestId"),
      description: renderPrompt("management.operator.signal", locale),
    },
    {
      ...capability("business.question.answer", "write", "turn", "signalId value"),
      description: renderPrompt("management.business.question.answer", locale),
    },
    capability("foreman.diagnostics.get", "read", "turn"),
    capability("foreman.experience.list", "read", "experience", "", "key"),
    capability("foreman.experience.save", "write", "experience", "key appliesWhen guidance", "", "foreman.experience.list"),
    capability("a2a.list", "read", "turn"),
    capability("a2a.send", "write", "turn", "peer text messageId", "contextId taskId", "a2a.get"),
    capability("a2a.get", "read", "turn", "peer taskId"),
    capability("a2a.review", "write", "turn", "peer verdict reason", "", "a2a.list"),
    capability("research.fetch", "read", "turn", "url", "method headers body maxBytes outputPath"),
    capability("research.search", "read", "turn", "query", "maxResults"),
    {
      ...capability("research.browser.open", "read", "turn", "url", "accountId"),
      description: renderPrompt("management.research.browser.open", locale),
    },
    capability("research.browser.observe", "read", "turn", "sessionId"),
    capability("research.browser.step", "read", "turn", "sessionId action"),
    capability("research.browser.close", "read", "turn", "", "sessionId"),
    capability("factory.resources", "read", "factory", "", "after q"),
    capability("external.resources", "read", "factory", "", "after q"),
    capability("factory.links", "read", "factory"),
    capability("factory.link.connect", "write", "factory", "sourceSystemId targetSystemId", "", "factory.links"),
    capability("factory.link.disconnect", "write", "factory", "sourceSystemId targetSystemId", "", "factory.links"),
    capability("business.system.update", "write", "system", "systemId", "status hidden", "factory.links"),
    capability("business.units", "read", "system", "systemId", "unitId"),
    capability("business.architecture", "read", "system", "systemId", "", "business.units business.artifacts business.materials business.conversions"),
    capability("business.bind", "write", "unit", "systemId unitId harness", "profileId model", "business.units"),
    capability("business.credential.delegate", "write", "unit", "systemId unitId profileId", "", "business.units business.run.show"),
    capability("business.credential.revoke", "write", "unit", "systemId unitId profileId"),
    {
      ...capability("business.operator.ensure", "write", "project", "systemId stageKey name", "requestSystemReview", "business.units business.architecture"),
      description: renderPrompt("management.business.operator.ensure", locale),
      parameterSchema: { type: "object", required: Object.keys(productionArguments["business.operator.ensure"]), properties: {
        systemId: { type: "string" }, stageKey: { type: "string" }, name: { type: "string" }, requestSystemReview: { type: "boolean" },
      } },
      examples: [productionArguments["business.operator.ensure"]],
    },
    capability("business.operator.create", "write", "system", "systemId name", "requirements harness model", "business.units"),
    {
      ...capability("business.unit.declare", "write", "system", "systemId unitId stageKey name purpose primaryOperatorId primaryMachineId inputs outputs retryBoundary archivePolicy automation", "complexityHint boundaryReasons metadata", "business.units business.architecture business.architecture.validate"),
      description: renderPrompt("management.business.unit.declare", locale),
      parameterSchema: { type: "object", required: ["systemId", "unitId", "stageKey", "name", "purpose", "primaryOperatorId", "primaryMachineId", "inputs", "outputs", "retryBoundary", "archivePolicy", "automation"], properties: { systemId: { type: "string" }, unitId: { type: "string" }, stageKey: { type: "string" }, name: { type: "string" }, purpose: { type: "string" }, primaryOperatorId: { type: "string" }, primaryMachineId: { type: "string" }, inputs: { type: "array", items: { type: "object" } }, outputs: { type: "array", items: { type: "object" } }, retryBoundary: { type: "string", enum: ["unit"] }, archivePolicy: { type: "string", enum: ["retain", "supersede"] }, automation: { type: "object", required: ["preferredMode", "replacementMode", "replaceable", "deterministicInput"], properties: { preferredMode: { type: "string", enum: ["agent", "script", "program", "hybrid"] }, replacementMode: { type: "string", enum: ["script", "program"] }, replaceable: { type: "boolean", enum: [true] }, deterministicInput: { type: "boolean" }, agentOnlyReason: { type: "string" } } } } },
      examples: [{ systemId: "system", unitId: "unit:convert", stageKey: "convert", name: renderPrompt("management.example.business.unit.declare.name", locale), purpose: renderPrompt("management.example.business.unit.declare.purpose", locale), primaryOperatorId: "operator:convert", primaryMachineId: "machine:convert", inputs: [], outputs: [{ portId: "result", artifactKind: "result", phaseKey: "result", schema: { type: "object" }, acceptance: { required: true } }], retryBoundary: "unit", archivePolicy: "retain", automation: { preferredMode: "script", replacementMode: "script", replaceable: true, deterministicInput: true } }],
    },
    {
      ...capability("business.architecture.validate", "read", "system", "systemId", "architecture", "business.units business.architecture"),
      description: renderPrompt("management.business.architecture.validate", locale),
      parameterSchema: { type: "object", required: ["systemId"], properties: { systemId: { type: "string" }, architecture: { type: "object", description: renderPrompt("management.business.architecture.validate.architecture", locale) } } },
    },
    capability("business.script.get", "read", "unit", "systemId unitId"),
    capability("business.script.update", "write", "unit", "systemId unitId source", "expectedRevision", "business.script.get"),
    capability("business.operator.skill.list", "read", "system", "systemId", "unitId"),
    capability("business.operator.skill.read", "read", "unit", "systemId unitId versionId path"),
    capability("business.operator.skill.publish", "write", "unit", "systemId unitId versionId targetSystemId", "", "business.operator.skill.list"),
    capability("business.machine.publish", "write", "project", "systemId projectId sourceId name entrypoint", "usage access unitId tools usesPostgres", "business.units"),
    capability("business.machine.browser.publish", "write", "project", "systemId projectId accountId entryUrl name", "usage access recipe unitId", "business.units"),
    capability("business.machine.browser.rollback", "write", "project", "systemId projectId unitId", "", "business.units"),
    capability("business.artifact", "write", "project", "projectId kind ref summary", "recordType files phaseKey status version supersedes", "business.artifacts business.materials"),
    {
      ...capability("business.artifact.record", "write", "project", "projectId unitId kind ref summary", "recordType files phaseKey status version supersedes runId unitRunId attempt inputs outputs lineage producer metadata", "business.artifacts business.materials business.conversions"),
      description: renderPrompt("management.business.artifact.record", locale),
      examples: [productionArguments["business.artifact.record"]],
      parameterSchema: { type: "object", required: Object.keys(productionArguments["business.artifact.record"]), properties: { projectId: { type: "string" }, kind: { type: "string" }, ref: { type: "string" }, summary: { type: "string" }, recordType: { type: "string", enum: ["artifact"] }, status: { type: "string", enum: ["staged", "produced", "validated", "archived", "superseded", "rejected"] }, unitId: { type: "string" }, runId: { type: "string" }, unitRunId: { type: "string" }, attempt: { type: "integer", minimum: 1 }, inputs: { type: "array", items: { type: "string" } }, outputs: { type: "array", items: { type: "string" } }, lineage: { type: "array", items: { type: "string" } } } },
    },
    {
      ...capability("business.material.register", "write", "project", "projectId kind ref summary", "files phaseKey status version supersedes unitId runId unitRunId attempt inputs outputs lineage producer metadata", "business.materials"),
      description: renderPrompt("management.business.material.register", locale),
      examples: [productionArguments["business.material.register"]],
      parameterSchema: { type: "object", required: Object.keys(productionArguments["business.material.register"]), properties: { projectId: { type: "string" }, kind: { type: "string" }, ref: { type: "string" }, summary: { type: "string" }, recordType: { type: "string", enum: ["material"] }, status: { type: "string", enum: ["staged", "produced", "validated", "archived", "superseded", "rejected"] }, unitId: { type: "string" }, runId: { type: "string" }, unitRunId: { type: "string" }, attempt: { type: "integer", minimum: 1 }, inputs: { type: "array", items: { type: "string" } }, outputs: { type: "array", items: { type: "string" } }, lineage: { type: "array", items: { type: "string" } } } },
    },
    capability("business.artifacts", "read", "system", "systemId"),
    capability("business.materials", "read", "system", "systemId"),
    capability("business.conversion", "write", "system", "systemId kind summary", "inputs outputs sourceUnitId sourcePortId targetUnitId targetPortId materialKind producer", "business.conversions business.graph"),
    {
      ...capability("business.conversion.register", "write", "system", "systemId sourceUnitId sourcePortId targetUnitId targetPortId materialKind", "expectedRevision", "business.conversions business.graph"),
      examples: [productionArguments["business.conversion.register"]],
      parameterSchema: { type: "object", required: Object.keys(productionArguments["business.conversion.register"]), properties: { systemId: { type: "string" }, sourceUnitId: { type: "string" }, sourcePortId: { type: "string" }, targetUnitId: { type: "string" }, targetPortId: { type: "string" }, materialKind: { type: "string" } } },
    },
    capability("business.conversions", "read", "system", "systemId"),
    {
      ...capability("business.graph", "write", "system", "systemId", "graph architecture expectedRevision", "business.units business.architecture"),
      description: renderPrompt("management.business.graph", locale),
      parameterSchema: { type: "object", required: ["systemId"], properties: { systemId: { type: "string" }, expectedRevision: { type: "string", description: renderPrompt("management.business.graph.expectedRevision", locale) }, graph: { type: "object", description: renderPrompt("management.business.graph.graph", locale) }, architecture: { type: "object", description: renderPrompt("management.business.graph.architecture", locale) } } },
    },
    capability("business.graph.release.publish", "write", "system", "systemId releaseId", "expectedInputChanges"),
    capability("business.graph.release.rollback", "write", "system", "systemId releaseId", "expectedRevision", "business.architecture"),
    capability("business.graph.release.shadow", "write", "system", "systemId releaseId"),
    capability("business.runs", "read", "system", "systemId"),
    {
      ...capability("business.run.parameters", "read", "system", "systemId"),
      description: renderPrompt("management.business.run.parameters", locale),
    },
    {
      ...capability("business.run", "write", "system", "systemId", "inputs parameters mode verificationFor", "business.run.show business.artifacts"),
      description: renderPrompt("management.business.run", locale),
      parameterSchema: { type: "object", required: ["systemId"], properties: { systemId: { type: "string" }, inputs: { type: "array", items: { type: "string" } }, parameters: { type: "object" }, mode: { type: "string", enum: ["start", "debug"] }, verificationFor: { type: "object" } } },
    },
    capability("business.run.show", "read", "run", "systemId runId", "unitRunId"),
    capability("business.run.retry", "write", "run", "systemId runId unitRunId attempt", "", "business.run.show"),
    {
      ...capability("business.run.rebuild", "write", "run", "systemId runId unitRunId attempt", "", "business.run.show business.architecture"),
      description: renderPrompt("management.business.run.rebuild", locale),
      parameterSchema: { type: "object", required: ["systemId", "runId", "unitRunId", "attempt"], properties: {
        systemId: { type: "string" }, runId: { type: "string" }, unitRunId: { type: "string" }, attempt: { type: "integer", minimum: 1 },
      } },
      examples: [{ systemId: "factory", runId: "original-run", unitRunId: "original-unit-run", attempt: 1 }],
    },
    capability("business.run.wait_external", "write", "run", "systemId runId unitRunId attempt dependency wakeAt wakeOnEvidenceChange", "", "business.run.show"),
    capability("business.action.retry", "write", "run", "systemId runId unitRunId actionId", "", "business.run.show"),
    capability("business.improvements", "read", "system", "systemId"),
    capability("business.improvement.plan", "write", "system", "systemId improvementId decision",
      "targetRunId targetKind targetId patchSummary patchDigest capabilities configuration scope reason", "business.improvements business.runs"),
    capability("business.revisions", "read", "system", "systemId"),
    capability("business.revision.create", "write", "unit", "systemId targetKind targetId patchSummary", "patchDigest capabilities configuration activate", "business.revisions"),
    capability("business.controls", "read", "system", "systemId"),
    capability("business.control.request", "write", "unit", "systemId targetKind targetId kind", "revisionId scope reason", "business.controls"),
    capability("business.control.apply", "write", "system", "systemId controlId", "", "business.controls business.runs"),
    capability("business.permission.grant", "write", "signal", "systemId grant", "targetId signalId unitRunId reason scope patchSummary", "business.run.show"),
    capability("business.permission.respond", "write", "signal", "systemId runId unitRunId signalId decision reason nextStep", "", "business.run.show"),
    resolution("business.resource.resolve", "factory.resources"),
    capability("business.resource.bind", "write", "unit", "systemId unitId kind resourceId", "name", "factory.resources"),
    capability("business.resource.revoke", "write", "unit", "systemId unitId kind resourceId", "name", "factory.resources"),
    resolution("external.resource.resolve", "external.resources"),
    capability("external.resource.bind", "write", "unit", "systemId unitId kind resourceId", "name", "external.resources"),
    capability("external.resource.revoke", "write", "unit", "systemId unitId kind resourceId", "name", "external.resources"),
    capability("project.register", "write", "project", "", "repoUrl requirements workspaceDir name systemId"),
    capability("project.source.publish", "write", "workspace", "projectId workspaceDir", "sourceId expectedDigest"),
    capability("project.source.checkout", "write", "workspace", "projectId workspaceDir", "sourceId sourceDigest"),
    capability("project.resource.ready", "write", "project", "projectId requestId", "", "business.run.show"),
    capability("project.secret.request", "write", "project", "projectId name", "purpose scope", "factory.resources"),
    {
      ...capability("browser.authorization.start", "write", "authorization", authorizationSchema.required.join(" "),
        "accountName entry businessOrigin match codeSelector authorizeUrl tokenUrl clientId scope", "browser.authorization.step business.run.show"),
      authorization: ["activeForemanTurn", "projectScope", "currentSignalScope"],
      description: renderPrompt("management.browser.authorization.start", locale),
      parameterSchema: authorizationSchema,
      examples: [{ projectId: "project-1", signalId: "signal-1", name: "SITE_LOGIN", accountId: "site-account", accountName: renderPrompt("management.example.browser.authorization.start.accountName", locale), mode: "web", entry: "https://example.com/login" }],
    },
    capability("browser.authorization.present", "write", "authorization", "projectId authorizationId actions", "", "browser.authorization.step"),
    capability("browser.authorization.step", "write", "authorization", "projectId authorizationId operation", "selector text resourceId", "browser.authorization.step"),
    capability("browser.authorization.verification", "write", "authorization", "projectId authorizationId origin pathPrefix selector", "", "browser.authorization.step"),
    capability("browser.authorization.list","read","project","projectId","name after","browser.authorization.health"),
    {
      ...capability("browser.authorization.health","write","authorization","projectId authorizationId operation",
        "origin pathPrefix selector text exactText","browser.authorization.health"),
      authorization:["activeForemanTurn","projectScope","appliedBrowserAuthorization","activeBrowserGrant"],
      parameterSchema:{type:"object",required:["projectId","authorizationId","operation"],properties:{
        projectId:{type:"string"},authorizationId:{type:"string"},operation:{enum:["get","set","clear"]},
        origin:{type:"string",format:"uri"},pathPrefix:{type:"string"},selector:{type:"string"},
        text:{type:"string"},exactText:{type:"boolean"},
      },oneOf:[
        {properties:{operation:{const:"set"}},required:["origin","pathPrefix","selector"]},
        {properties:{operation:{enum:["get","clear"]}}},
      ]},
      examples:[{projectId:"project-1",authorizationId:"authorization-1",operation:"set",
        origin:"https://example.com",pathPrefix:"/",selector:"#account-menu"}],
    },
    capability("platform.settings.get", "read", "platform"),
    capability("platform.settings.preview", "read", "platform", "", "runtime sandbox acp autonomy prompt_locale"),
    capability("platform.settings.patch", "write", "platform", "", "runtime sandbox acp autonomy prompt_locale", "platform.settings.get"),
    capability("platform.harness.profiles", "read", "platform"),
    capability("platform.harness.preview", "read", "platform", "role runtime model",
      "profileId interfaceType baseUrl thinkingEffort context executionMode image network harness_access"),
    capability("platform.harness.configure", "write", "platform", "role runtime model",
      "profileId interfaceType baseUrl thinkingEffort context executionMode image network harness_access", "platform.harness.profiles business.units"),
    { ...capability("platform.credential.prompt", "write", "platform", "role runtime", "profileId model baseUrl purpose", "platform.harness.profiles"),
      description: renderPrompt("management.platform.credential.prompt", locale) },
    capability("platform.constitution.propose", "write", "platform", "mrlSource", "summary"),
    capability("platform.constitution.draft.save", "write", "platform", "naturalText", "compiledMrl variables references"),
    {
      ...capability("machine.gateway.settings.get", "read", "factory"),
      description: renderPrompt("management.machine.gateway.settings.get", locale),
    },
    {
      ...capability("machine.gateway.settings.configure", "write", "platform", "sharedPort", "", "machine.gateway.settings.get"),
      description: renderPrompt("management.machine.gateway.settings.configure", locale),
    },
    machine("machine.dev.list", "read", "systemId"),
    machine("machine.dev.status", "read"),
    machine("machine.dev.create", "write", "systemId name", "projectId", "machine.dev.status"),
    machine("machine.dev.invite", "write", "systemId machineId operatorId", "", "machine.dev.status"),
    machine("machine.dev.history", "read", "systemId machineId", "ref"),
    machine("machine.dev.diff", "read", "systemId machineId from to"),
    machine("machine.dev.checkout", "write", "systemId machineId workspaceDir", "ref branch paths"),
    machine("machine.dev.commit", "write", "systemId machineId workspaceDir expectedHead message", "branch changedPaths deletedPaths", "machine.dev.history"),
    machine("machine.dev.branch", "write", "systemId machineId", "branch from", "machine.dev.history"),
    {
      ...machine("machine.dev.request", "write", "systemId machineId scope reason", "", "machine.dev.status"),
      description: renderPrompt("management.machine.dev.request", locale),
    },
    machine("machine.dev.decide", "write", "systemId machineId decision reason", "requestId codeRequestId", "machine.dev.status machine.gateway.settings.get"),
    machine("machine.dev.publish", "write", "systemId machineId commit", "lifecycle", "machine.dev.status"),
    machine("machine.dev.rollback", "write", "systemId machineId releaseId", "", "machine.dev.status"),
    machine("machine.policy.validate","read","systemId machineId","commit lifecycle"),
    machine("machine.policy.simulate","read","systemId machineId frame","commit lifecycle"),
    machine("machine.policy.diff","read","systemId machineId","commit lifecycle"),
    machine("machine.policy.explain","read","systemId machineId","releaseId frame"),
    machine("machine.policy.draft","write","systemId machineId commit lifecycle","","machine.policy.diff machine.dev.status"),
    machine("machine.policy.publish","write","systemId machineId commit revision","","machine.policy.explain machine.gateway.settings.get"),
    machine("machine.policy.rollback","write","systemId machineId releaseId","","machine.policy.explain machine.gateway.settings.get"),
    machine("machine.instance.inspect","read"),
    machine("machine.instance.stop","write","systemId machineId requestId expectedGeneration","","machine.instance.inspect"),
    machine("machine.instance.start","write","systemId machineId requestId expectedGeneration","","machine.instance.inspect"),
    machine("machine.instance.restart","write","systemId machineId requestId expectedGeneration","","machine.instance.inspect"),
    machine("machine.lifecycle.inspect","read"),
    machine("machine.lifecycle.create","write","systemId machineId taskId claimBy progressBy totalDeadline","mode context incidentId evidence","machine.lifecycle.inspect"),
    machine("machine.lifecycle.transition","write","systemId machineId type","at revision releaseId reason targetActor targetContext","machine.lifecycle.inspect"),
    machine("machine.runtime.inspect","read"),
    machine("machine.runtime.create","write","systemId machineId kind totalDeadline","runtimeId context configurationRef releaseId","machine.runtime.inspect"),
    machine("machine.runtime.transition","write","systemId machineId type expectedGeneration","at configurationRef releaseId incidentId reason targetActor targetContext","machine.runtime.inspect"),
    maintenance("maintenance.resources", "read"),
    maintenance("maintenance.jobs", "read"),
    maintenance("maintenance.repair", "write", "resource", "maintenance.jobs"),
    maintenance("maintenance.releases", "read"),
    maintenance("maintenance.release", "write", "revision expected", "maintenance.releases maintenance.jobs"),
    maintenance("maintenance.rollback", "write", "revision expected", "maintenance.releases maintenance.jobs"),
    maintenance("maintenance.source.begin", "write", "expected", "maintenance.source.read"),
    maintenance("maintenance.source.read", "read", "workspace path"),
    maintenance("maintenance.source.commit", "write", "workspace expected message files", "maintenance.releases maintenance.jobs"),
  ];
}

// The operation registry is independent of the active locale and never resolves platform settings at import time.
const entries = new Map<PlatformLocale, Capability[]>();
function localizedEntries(locale: PlatformLocale, library = prompts) {
  if (library !== prompts) return capabilityEntries(locale, library);
  let items = entries.get(locale);
  if (!items) {
    items = capabilityEntries(locale);
    entries.set(locale, items);
  }
  return items;
}
export const managementCapabilities = new Map(localizedEntries("zh-CN").map((entry) => [entry.op, entry]));

export function managementCapabilityDocument(query: { op?: string; prefix?: string }, available?: (entry: Capability) => boolean,
  locale: PlatformLocale = getActivePlatformSettings().promptLocale, library = prompts) {
  const items = localizedEntries(locale, library).filter(({ op }) => (!query.op || query.op === op) && (!query.prefix || op.startsWith(query.prefix)))
    .map(entry => ({ ...entry, ...(available && { available: available(entry) }) }));
  return {
    schema: "mao.management-capabilities/1",
    reads: { web: "/api/web/management/capabilities", cli: "factory management discover|help", mailbox: ["management.capabilities", "management.help"] },
    result: { mailbox: "responses/<id>.json", fields: ["ok", "result", "error"] },
    items,
  };
}
