import { localArchiveStates, restoreLocalArchiveStates } from "./archive-continuity";
import type { SqliteStore } from "./db";
import { validatePortableReviewers } from "./portable-reviewers";
import type { Artifact, BusinessConversion, BusinessSystem, BusinessUnit, ProjectSourceKind } from "./models";
import { isMachineProducerProof } from "./machine-provenance";
import { projectCredentialName } from "./operator";
import { resolveOperatorBinding } from "./operator-binding";
import { LOCAL_PATH, REDACTED, sanitizePortableText, sensitiveKey } from "./portable-sanitizer";

type Json = Record<string, unknown>;
type Rewrite = (value: unknown, literal?: boolean) => string | undefined;
type GraphValidator = (graph: unknown) => string | undefined;
const SCHEMA = "mao.business-system/1";

function object(value: unknown): Json | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Json : undefined;
}

export function portableOperatorBinding<T extends { id: string; role: string; runtime: string; model?: string }>(
  unit: BusinessUnit, profiles: readonly T[],
) {
  if (unit.kind !== "operator" || unit.metadata.operator_mode === "script") return;
  const binding = resolveOperatorBinding(unit, profiles);
  if (!("reason" in binding)) return binding;
}

/** Historical Operator outputs keep a distinct record identity even when review removed their files. */
export function importedOperatorOutputReference(record: Json, id: string): string | undefined {
  if (typeof object(record.producer)?.operator !== "string") return;
  return `${record.recordType === "material" || record.record_type === "material" ? "material" : "artifact"}://${id}`;
}

/** Executable unit settings are literal values and can coincide with legacy unit IDs. */
export function portableUnitMetadata(original: unknown, rewritten: Json): Json {
  const source = object(original);
  if (!source) return rewritten;
  const authoredMachine = object(rewritten.authoredMachine);
  const originalMachine = object(source.authoredMachine);
  const tools = originalMachine?.tools;
  return {
    ...rewritten,
    ...(source.operator_role === "developer" && { operator_role: "developer" }),
    ...(source.operator_mode === "script" && { operator_mode: "script" }),
    ...(authoredMachine && originalMachine && (originalMachine.access === "system" || originalMachine.access === "factory") && {
      authoredMachine: { ...authoredMachine, access: originalMachine.access,
        entrypoint: typeof originalMachine.entrypoint === "string" ? originalMachine.entrypoint : authoredMachine.entrypoint,
        ...(Array.isArray(tools) && Array.isArray(authoredMachine.tools) && {
          tools: authoredMachine.tools.map((tool, index) => {
            const original = object(tools[index]);
            return original && object(tool) && typeof original.name === "string" && typeof original.entrypoint === "string"
              ? { ...tool, name: original.name, entrypoint: original.entrypoint } : tool;
          }),
        }) },
    }),
  };
}

export function withoutRunGraphRelease(value: unknown): unknown {
  const run = object(value);
  const data = object(run?.metadata);
  if (!run || !data || !Object.hasOwn(data, "graphReleaseId")) return value;
  const { graphReleaseId: _localRelease, ...metadata } = data;
  return { ...run, metadata };
}

function rows(value: unknown, field: string): Json[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((item) => !object(item))) throw new Error("invalid business system " + field);
  return value as Json[];
}

function text(value: unknown, secrets: readonly string[]): string | undefined {
  if (typeof value !== "string") return undefined;
  return sanitizePortableText(value, secrets);
}

function portable(value: unknown, clean: Rewrite, key = "", literal = false): unknown {
  if (sensitiveKey(key)) return undefined;
  if (typeof value === "string") return clean(value, literal);
  if (Array.isArray(value)) return value.map((item) => portable(item, clean, "", literal));
  if (object(value)) {
    return Object.fromEntries(Object.entries(value as Json).flatMap(([name, item]) => {
      const safe = portable(item, clean, name, key === "acceptance" && (name === "reviewTool" || name === "criteria"));
      return safe === undefined ? [] : [[name, safe]];
    }));
  }
  return value;
}

function metadata(value: unknown, clean: Rewrite): Json {
  return object(portable(value, clean)) ?? {};
}

function ref(value: unknown, clean: Rewrite): string | undefined {
  const safe = clean(value);
  if (!safe || safe.includes(REDACTED) || safe.includes(LOCAL_PATH) || /^(?:[a-z]|data|blob|javascript):/i.test(safe)
    || /^~(?:[\\/]|$)/.test(safe) || /(?:^|\/)\.\.(?:\/|$)|\\|\x00/.test(safe)) return undefined;
  return safe;
}

function refs(value: unknown, clean: Rewrite): string[] {
  return Array.isArray(value) ? value.flatMap((item) => ref(item, clean) ?? []) : [];
}

function files(value: unknown, clean: Rewrite): Artifact["files"] {
  if (!Array.isArray(value)) return undefined;
  return value.flatMap((item) => {
    const file = object(item);
    const reference = ref(file?.ref, clean);
    if (!reference) return [];
    const path = ref(file?.path, clean);
    return [{ ref: reference, path, mediaType: clean(file?.mediaType), digest: ref(file?.digest, clean) }];
  });
}

function producer(value: unknown, clean: Rewrite): Artifact["producer"] {
  const data = object(value);
  if (!data) return undefined;
  return {
    operator: ref(data.operator, clean), machine: ref(data.machine, clean), harness: clean(data.harness),
    ...(typeof data.runId === "string" && { runId: ref(data.runId, clean) }),
    ...(typeof data.unitRunId === "string" && { unitRunId: ref(data.unitRunId, clean) }),
    ...(typeof data.attempt === "number" && Number.isSafeInteger(data.attempt) && { attempt: data.attempt }),
    ...(typeof data.callId === "string" && { callId: ref(data.callId, clean) }),
    ...(typeof data.revisionId === "string" && { revisionId: ref(data.revisionId, clean) }),
    ...(typeof data.ownershipDigest === "string" && { ownershipDigest: ref(data.ownershipDigest, clean) }),
  } as Artifact["producer"];
}

function recordsFields(record: Json, clean: Rewrite, useRef: string) {
  const { run_id: oldRun, unit_run_id: oldUnitRun, ...rest } = metadata(record.metadata, clean);
  const recordProducer = producer(record.producer, clean);
  return {
    recordType: record.recordType === "material" || record.record_type === "material" ? "material" as const : "artifact" as const,
    kind: clean(record.kind) ?? "artifact",
    ref: ref(record.ref, clean) ?? useRef,
    title: clean(record.title),
    description: clean(record.description),
    summary: clean(record.summary),
    purpose: clean(record.purpose),
    status: clean(record.status),
    producer: recordProducer,
    files: files(record.files, clean),
    inputs: Array.isArray(record.inputs) ? refs(record.inputs, clean) : undefined,
    outputs: Array.isArray(record.outputs) ? refs(record.outputs, clean) : undefined,
    lineage: Array.isArray(record.lineage) ? refs(record.lineage, clean) : undefined,
    metadata: {
      ...rest,
      ...(!isMachineProducerProof(recordProducer) ? { legacy: true, historical: true, provenance: "historical" } : {}),
      ...(typeof oldRun === "string" || typeof oldUnitRun === "string"
        ? { origin: { ...object(rest.origin), run_id: oldRun, unit_run_id: oldUnitRun } } : {}),
    },
  };
}

export function exportBusinessSystem(
  store: SqliteStore, id: string, fallbackGraph: () => unknown, readSecret?: (ref: string) => string | undefined, includeContinuity = false,
) {
  const system = store.getBusinessSystem(id);
  if (!system) return undefined;
  const ownedProjects = store.listProjects(id);
  const units = store.listBusinessUnits(id);
  const profiles = store.listHarnessProfiles();
  const bindings = units.map(unit => portableOperatorBinding(unit, profiles));
  const records = store.listBusinessSystemArtifacts(id);
  const secrets = readSecret ? ownedProjects.flatMap((project) => project.secretRequests.flatMap((request) => {
    if (request.status !== "available") return [];
    const value = readSecret(request.vaultRef);
    return value ? [value] : [];
  })) : [];
  if (readSecret) {
    const profileRefs = new Set(bindings.flatMap(binding => binding?.profile.secretRef ?? []));
    for (const ref of profileRefs) {
      const value = readSecret(ref);
      if (value) secrets.push(value);
    }
  }
  const knownIds = new Set([
    id, ...units.map((unit) => unit.id), ...records.map((record) => record.id),
    ...ownedProjects.flatMap((project) => [project.id, ...project.sources.map((source) => source.id)]),
  ]);
  const clean: Rewrite = (value) => typeof value === "string" && knownIds.has(value) ? value : text(value, secrets);
  const { imported_runs: importedRuns, graph: _graph, graphReleaseId: _localRelease, ...systemMetadata } = system.metadata;
  const projects = ownedProjects.map((project) => ({
    id: project.id,
    name: clean(project.name),
    metadata: metadata(project.metadata, clean),
    sources: project.sources.map((source) => ({
      id: source.id, kind: source.kind,
      ref: source.kind === "local_folder" ? "intake://" + project.id : ref(source.repoUrl ?? source.fileRef, clean),
      metadata: metadata(source.metadata, clean),
    })),
    secretRequests: project.secretRequests.map((request) => ({
      id: request.id, name: request.name, status: "requested",
      metadata: metadata(request.metadata, clean),
    })),
  }));
  const liveHistory = store.listBusinessRunsWithUnits(id).map((run) => ({
    ...run,
    units: run.units.map(({ sessionId: _sessionId, error: _error, ...unit }) => unit),
  }));
  return {
    schema: SCHEMA,
    ...(includeContinuity ? { continuity: { machineStates: localArchiveStates(store.db, id, secrets) } } : {}),
    exportedAt: store.timestamp(),
    system: { ...system, name: clean(system.name), description: clean(system.description), metadata: metadata(systemMetadata, clean) },
    graph: portable(system.metadata.graph ?? fallbackGraph(), clean),
    units: units.map(({ profileId: _localProfileId, ...unit }, index) => ({
      ...unit,
      name: clean(unit.name), model: clean(bindings[index]?.model ?? unit.model),
      harnessRuntime: clean(bindings[index]?.definition.id ?? unit.harnessRuntime),
      machineRef: unit.machineRef === "local_folder" ? undefined : ref(unit.machineRef, clean),
      metadata: metadata(unit.metadata, clean),
    })),
    projects,
    records: records.map((record) => ({
      id: record.id, projectId: record.projectId, sourceId: record.sourceId, createdAt: record.createdAt,
      ...recordsFields(record as unknown as Json, clean, "artifact://" + record.id),
    })),
    conversions: store.listBusinessConversions(id).map((conversion) => portable(conversion, clean)),
    runs: portable([...(Array.isArray(importedRuns) ? importedRuns : []), ...liveHistory].map(withoutRunGraphRelease), clean),
  };
}

/**
 * Provider-neutral export boundary for secret stores whose reads are async.
 * The document serializer remains deterministic and only receives an in-memory
 * lookup of the selected project's available secret values.
 */
export async function exportBusinessSystemAsync(
  store: SqliteStore,
  id: string,
  fallbackGraph: () => unknown,
  readSecret: (ref: string) => Promise<string | undefined>,
  onSecret?: (value: string) => void,
) {
  const values = new Map<string, string>();
  const system = store.getBusinessSystem(id);
  if (!system) return undefined;
  const profiles = store.listHarnessProfiles();
  const refs = new Set([
    ...store.listProjects(id).flatMap(project => project.secretRequests.flatMap(request => request.status === "available" ? [request.vaultRef] : [])),
    ...store.listBusinessUnits(id).flatMap(unit => portableOperatorBinding(unit, profiles)?.profile.secretRef ?? []),
  ]);
  for (const ref of refs) {
    const value = await readSecret(ref);
    if (value) {
      values.set(ref, value);
      onSecret?.(value);
    }
  }
  return exportBusinessSystem(store, id, fallbackGraph, (ref) => values.get(ref));
}

export function importBusinessSystem(store: SqliteStore, document: Json, validateGraph: GraphValidator): BusinessSystem {
  const sourceSystem = object(document.system);
  if (document.schema !== SCHEMA || typeof sourceSystem?.name !== "string" || !sourceSystem.name.trim()) {
    throw new Error("business system document schema or name is invalid");
  }
  if (Array.isArray(document.externalResources) && document.externalResources.length) throw new Error("use the archive importer to restore external business resources");
  validatePortableReviewers(document);
  const sourceName = sourceSystem.name;
  const sourceGraph = document.graph === undefined ? object(sourceSystem.metadata)?.graph : document.graph;
  if (sourceGraph !== undefined) {
    const error = validateGraph(sourceGraph);
    if (error) throw new Error("business system graph is invalid: " + error);
  }
  const projects = rows(document.projects, "projects");
  const units = rows(document.units, "units");
  const records = rows(document.records, "records");
  const conversions = rows(document.conversions, "conversions");
  const ids = new Map<string, string>();
  const allocate = (value: unknown, id = store.uuid()) => {
    if (typeof value === "string") {
      if (ids.has(value)) throw new Error("business system document contains duplicate IDs");
      ids.set(value, id);
    }
    return id;
  };
  const projectIds = new Map<string, string>();
  const sourceIds = new Map<string, { projectId: string; sourceId: string }>();
  const legacySourceIds = new Map<string, string>();
  const projectRows = projects.map((project) => {
    const id = allocate(project.id);
    if (typeof project.id === "string") projectIds.set(project.id, id);
    const sources = rows(project.sources, "sources").map((source) => {
      const sourceId = allocate(source.id);
      if (typeof source.id === "string") sourceIds.set(source.id, { projectId: id, sourceId });
      return { source, sourceId };
    });
    if (sources.length === 1 && sources[0].source.id === undefined) legacySourceIds.set(id, sources[0].sourceId);
    return { project, id, sources };
  });
  const applyUnits = units.length > 0;
  const unitRows = units.map((unit) => {
    const projectId = typeof unit.projectId === "string" ? projectIds.get(unit.projectId) : undefined;
    const kind = unit.kind === "operator" || unit.kind === "machine" ? unit.kind : undefined;
    const standardId = projectId && kind && unit.id === String(unit.projectId) + ":" + kind ? projectId + ":" + kind : undefined;
    return { unit, id: allocate(unit.id, standardId) };
  });
  for (const [oldProject, newProject] of projectIds) {
    for (const kind of ["operator", "machine"] as const) {
      const oldUnit = oldProject + ":" + kind;
      if (!ids.has(oldUnit) && !applyUnits) ids.set(oldUnit, newProject + ":" + kind);
    }
  }
  const recordRows = records.map((record) => ({ record, id: allocate(record.id) }));
  const clean: Rewrite = (value, literal) => {
    if (typeof value !== "string") return undefined;
    if (literal) return text(value, []);
    if (/^cas:\/\/sha256:[a-f0-9]{64}$/.test(value)) return value;
    const direct = ids.get(value);
    if (direct) return direct;
    const link = /^((?:intake|project|unit|source|record|artifact|material):\/\/)([^/]+)(.*)$/.exec(value);
    if (link && ids.has(link[2])) return text(link[1] + ids.get(link[2]) + link[3], []);
    return text(value, []);
  };
  return store.db.transaction(() => {
    const system = store.createBusinessSystem({
      name: clean(sourceName)!, description: clean(sourceSystem.description),
      status: sourceSystem.status === "archived" ? "archived" : sourceSystem.status === "disabled" ? "disabled" : "active",
    });
    if (typeof sourceSystem.id === "string") allocate(sourceSystem.id, system.id);
    for (const { project, id, sources } of projectRows) {
      if (typeof project.name !== "string" || !project.name.trim()) throw new Error("invalid project name");
      const portableSources = sources.map(({ source, sourceId }) => {
        if (source.kind !== "repo_url" && source.kind !== "uploaded_file" && source.kind !== "local_folder") {
          throw new Error("invalid project source kind");
        }
        const reference = ref(source.ref, clean);
        return {
          kind: source.kind as ProjectSourceKind,
          ref: source.kind === "local_folder" ? undefined : reference ?? "intake://" + sourceId,
          metadata: metadata(source.metadata, clean),
        };
      });
      const imported = store.createIntake({
        business_system_id: system.id, name: clean(project.name), metadata: metadata(project.metadata, clean),
        portable_sources: portableSources, skip_default_units: applyUnits,
      }, { projectId: id, sourceIds: sources.map(({ sourceId }) => sourceId) });
      for (const request of rows(project.secretRequests, "secret requests")) {
        if (!projectCredentialName(request.name)) throw new Error("invalid project credential name");
        store.createSecretRequest({
          projectId: imported.id, name: request.name, vaultRef: "vault://secret/" + store.uuid(),
          status: "requested", metadata: metadata(request.metadata, clean),
        });
      }
    }
    for (const { unit, id } of unitRows) {
      const projectId = typeof unit.projectId === "string" ? projectIds.get(unit.projectId) : undefined;
      if ((unit.kind !== "operator" && unit.kind !== "machine") || typeof unit.name !== "string"
        || (unit.projectId !== undefined && !projectId)) throw new Error("invalid business unit");
      store.createBusinessUnit({
        id, businessSystemId: system.id, projectId, kind: unit.kind, name: clean(unit.name)!,
        harnessRuntime: text(unit.harnessRuntime, []), model: text(unit.model, []), machineRef: ref(unit.machineRef, clean),
        status: unit.status === "archived" ? "archived" : unit.kind === "machine" ? "ready" : "pending",
        metadata: portableUnitMetadata(unit.metadata, metadata(unit.metadata, clean)),
      });
    }
    const machines = new Map(unitRows.filter(({unit}) => unit.kind === "machine").map(({unit,id}) => [String(unit.id), id]));
    restoreLocalArchiveStates(store.db, object(document.continuity)?.machineStates, machines);
    for (const { record, id } of recordRows) {
      const projectId = projectIds.get(String(record.projectId ?? record.project_id));
      if (!projectId || typeof record.kind !== "string") throw new Error("invalid business record project or kind");
      const oldSourceId = record.sourceId ?? record.source_id;
      const source = typeof oldSourceId === "string" ? sourceIds.get(oldSourceId) : undefined;
      if (source && source.projectId !== projectId) throw new Error("record source belongs to another project");
      store.addArtifact({
        projectId, sourceId: source?.sourceId ?? (typeof oldSourceId === "string" ? legacySourceIds.get(projectId) : undefined),
        ...recordsFields(record, clean, "artifact://" + id),
      }, id);
    }
    for (const conversion of conversions) {
      if (typeof conversion.kind !== "string" || typeof conversion.summary !== "string") throw new Error("invalid business conversion");
      const status = conversion.status === "completed" || conversion.status === "failed" ? conversion.status : "planned";
      const conversionProducer = producer(conversion.producer, clean);
      store.createBusinessConversion({
        businessSystemId: system.id, kind: clean(conversion.kind)!, summary: clean(conversion.summary)!,
        status: status satisfies BusinessConversion["status"], inputs: refs(conversion.inputs, clean), outputs: refs(conversion.outputs, clean),
        producer: conversionProducer,
        metadata: { ...metadata(conversion.metadata, clean), ...(!isMachineProducerProof(conversionProducer) ? { legacy: true, historical: true, provenance: "historical" } : {}) },
      });
    }
    const { graph: _oldGraph, graph_updated_by: _oldBy, graphReleaseId: _localRelease, imported_runs: _oldRuns, ...rest } = metadata(sourceSystem.metadata, clean);
    const graph = portable(sourceGraph, clean);
    if (graph !== undefined) {
      const error = validateGraph(graph);
      if (error) throw new Error("business system graph is invalid after import: " + error);
    }
    const history = portable(rows(document.runs, "runs").map(withoutRunGraphRelease), clean);
    return store.updateBusinessSystemMetadata(system.id, {
      ...rest,
      ...(graph === undefined ? {} : { graph, graph_updated_by: "import" }),
      ...(Array.isArray(history) && history.length ? { imported_runs: history } : {}),
    }) ?? system;
  }).immediate();
}
