import { businessConversionIdentity, type AsyncBusinessStore } from "./async-db";
import type { AsyncStateDatabase } from "./state-database";
import type { BlobProvider } from "./providers";
import { businessPackageBlob, createBusinessPackage, readBusinessPackage } from "./business-package";
import { projectCredentialName } from "./operator";

type Json = Record<string, unknown>;
const schema = "mao.business-system/1";
const sensitive = /(?:api[_-]?key|password|secret|token|authorization|cookie|vault[_-]?ref|local[_-]?folder|host[_-]?path|workspace[_-]?(?:path|root)|session[_-]?id)/i;

function object(value: unknown): Json | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Json : undefined;
}

function scrub(value: unknown, secrets: readonly string[], key = ""): unknown {
  if (sensitive.test(key)) return undefined;
  if (typeof value === "string") {
    let result = value;
    for (const secret of secrets) if (secret) result = result.replaceAll(secret, "[REDACTED]");
    return result.replace(/(?:file|vault|secret):\/\/[^\s]+/gi, "[REDACTED]");
  }
  if (Array.isArray(value)) return value.map((item) => scrub(item, secrets));
  const record = object(value);
  if (record) return Object.fromEntries(Object.entries(record).flatMap(([name, item]) => {
    const safe = scrub(item, secrets, name);
    return safe === undefined ? [] : [[name, safe]];
  }));
  return value;
}

function rows(value: unknown, name: string): Json[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((item) => !object(item))) throw new Error(`invalid business package ${name}`);
  return value as Json[];
}

function rewrite(value: unknown, ids: Map<string, string>): unknown {
  if (typeof value === "string") {
    const direct = ids.get(value);
    if (direct) return direct;
    const link = /^((?:intake|project|unit|source|record|artifact|material):\/\/)([^/]+)(.*)$/.exec(value);
    return link && ids.has(link[2]) ? `${link[1]}${ids.get(link[2])}${link[3]}` : value;
  }
  if (Array.isArray(value)) return value.map((item) => rewrite(item, ids));
  const record = object(value);
  if (record) return Object.fromEntries(Object.entries(record).map(([key, item]) => [key, rewrite(item, ids)]));
  return value;
}

function importedReference(value: unknown, ids: Map<string, string>): string | undefined {
  if (typeof value !== "string" || value.length === 0) return undefined;
  const rewritten = rewrite(value, ids);
  if (typeof rewritten !== "string" || rewritten.includes("\u0000")) return undefined;
  if (/^(?:file|vault|secret):\/\//i.test(rewritten)
    || /^[A-Za-z]:[\\/]/.test(rewritten)
    || /^(?:\\\\|\/|~(?:[\\/]|$))/.test(rewritten)
    || /(?:^|[\\/])\.\.(?:[\\/]|$)|\\/.test(rewritten)) return undefined;
  return rewritten;
}

/** Exports a business document directly from the Promise-only repository. */
export async function exportAsyncBusinessSystem(
  store: AsyncBusinessStore,
  businessSystemId: string,
  readSecret: (ref: string) => Promise<string | undefined>,
  fallbackGraph: unknown = { nodes: [], edges: [] },
  onSecret?: (value: string) => void,
): Promise<Json | undefined> {
  const system = await store.getBusinessSystem(businessSystemId);
  if (!system) return undefined;
  const projects = await store.listProjects(businessSystemId);
  const secrets: string[] = [];
  const projectDocuments = [];
  for (const project of projects) {
    const sources = await store.listProjectSources(project.id);
    const requests = await store.listSecretRequests(project.id);
    for (const request of requests) if (request.status === "available") {
      const value = await readSecret(request.vaultRef);
      if (value) { secrets.push(value); onSecret?.(value); }
    }
    projectDocuments.push({
      id: project.id, name: project.name, metadata: scrub(project.metadata, secrets),
      sources: sources.map((source) => ({ id: source.id, kind: source.kind, ref: source.kind === "repo_url" ? source.repoUrl : source.kind === "uploaded_file" ? source.fileRef : `intake://${project.id}`, metadata: scrub(source.metadata, secrets) })),
      secretRequests: requests.map((request) => ({ id: request.id, name: request.name, status: "requested", metadata: scrub(request.metadata, secrets) })),
    });
  }
  const units = await store.listBusinessUnits(businessSystemId);
  const artifacts = await store.listBusinessSystemArtifacts(businessSystemId);
  const conversions = await store.listBusinessConversions(businessSystemId);
  const runs = [];
  for (const run of await store.listBusinessRuns(businessSystemId)) runs.push({ ...run, units: await store.listUnitRuns(run.id) });
  return {
    schema,
    exportedAt: store.timestamp(),
    system: { ...system, metadata: scrub(system.metadata, secrets) },
    graph: scrub(system.metadata.graph ?? fallbackGraph, secrets),
    units: units.map((unit) => scrub(unit, secrets)),
    projects: projectDocuments,
    records: artifacts.map((artifact) => ({ ...(object(scrub(artifact, secrets)) ?? {}), id: artifact.id, projectId: artifact.projectId, sourceId: artifact.sourceId })),
    conversions: conversions.map((conversion) => scrub(conversion, secrets)),
    runs: scrub(runs, secrets),
  };
}

/** Imports a portable business document into a Promise-only state provider. */
export async function importAsyncBusinessSystem(
  store: AsyncBusinessStore,
  document: Json,
  options: { blobSizes?: ReadonlyMap<string, number>; validateGraph?: (graph: unknown) => string | undefined; transaction?: AsyncStateDatabase; appendEvent?: boolean } = {},
): Promise<{ id: string; name: string }> {
  const source = object(document.system);
  if (document.schema !== schema || typeof source?.name !== "string" || !source.name.trim()) throw new Error("business system document schema or name is invalid");
  const projects = rows(document.projects, "projects");
  const units = rows(document.units, "units");
  const records = rows(document.records, "records");
  const conversions = rows(document.conversions, "conversions");
  const runs = rows(document.runs, "runs");
  const sourceGraph = document.graph ?? object(source.metadata)?.graph;
  if (sourceGraph !== undefined && options.validateGraph) {
    const error = options.validateGraph(sourceGraph);
    if (error) throw new Error("business system graph is invalid: " + error);
  }
  const ids = new Map<string, string>();
  const allocate = (oldId: unknown, newId = store.uuid()): string => {
    if (typeof oldId === "string" && oldId.length > 0) {
      if (ids.has(oldId)) throw new Error("business system document contains duplicate IDs");
      ids.set(oldId, newId);
    }
    return newId;
  };
  const projectIds = new Map<string, string>();
  const sourceIds = new Map<string, { projectId: string; sourceId: string }>();
  const legacySourceIds = new Map<string, string>();
  const unitIds = new Map<string, string>();
  const recordIds = new Map<string, string>();
  const conversionIds = new Map<string, string>();
  const systemId = store.uuid();
  if (typeof source.id === "string") allocate(source.id, systemId);
  const projectRows = projects.map((project) => {
    const id = allocate(project.id);
    if (typeof project.id === "string") projectIds.set(project.id, id);
    const sources = rows(project.sources, "sources").map((sourceValue) => {
      const sourceId = allocate(sourceValue.id);
      if (typeof sourceValue.id === "string") sourceIds.set(sourceValue.id, { projectId: id, sourceId });
      return { source: sourceValue, sourceId };
    });
    if (sources.length === 1 && sources[0].source.id === undefined) legacySourceIds.set(id, sources[0].sourceId);
    return { project, id, sources };
  });
  const unitRows = units.map((unit) => {
    const id = allocate(unit.id);
    if (typeof unit.id === "string") unitIds.set(unit.id, id);
    return { unit, id };
  });
  const recordRows = records.map((record) => {
    const id = allocate(record.id);
    if (typeof record.id === "string") recordIds.set(record.id, id);
    return { record, id };
  });
  const conversionRows = conversions.map((conversion) => {
    const id = allocate(conversion.id);
    if (typeof conversion.id === "string") conversionIds.set(conversion.id, id);
    return { conversion, id };
  });
  // Include standard project unit references for documents produced before
  // units were explicitly serialized.
  if (!units.length) for (const [oldProject, newProject] of projectIds) {
    for (const kind of ["operator", "machine"] as const) ids.set(oldProject + ":" + kind, newProject + ":" + kind);
  }
  const now = store.timestamp();
  const sourceMetadata = object(source.metadata) ?? {};
  const graph = sourceGraph === undefined ? undefined : rewrite(sourceGraph, ids);
  if (graph !== undefined && options.validateGraph) {
    const error = options.validateGraph(graph);
    if (error) throw new Error("business system graph is invalid after import: " + error);
  }
  const importRows = async (database: AsyncStateDatabase) => {
    const { graph: _oldGraph, graph_updated_by: _oldBy, imported_runs: _oldRuns, ...restMetadata } = sourceMetadata;
    await database.query("INSERT INTO business_systems(id,name,description,status,metadata,created_at,updated_at) VALUES (?,?,?,?,?,?,?)")
      .run(systemId, source.name, typeof source.description === "string" ? source.description : null, source.status === "archived" ? "archived" : "active", JSON.stringify({ ...(rewrite(restMetadata, ids) as Json), ...(graph === undefined ? {} : { graph, graph_updated_by: "import" }), ...(runs.length ? { imported_runs: rewrite(runs, ids) } : {}) }), now, now);
    for (const { project, id: projectId, sources } of projectRows) {
      if (typeof project.name !== "string" || !project.name.trim()) throw new Error("invalid project name");
      await database.query("INSERT INTO projects(id,business_system_id,name,metadata,created_at,updated_at) VALUES (?,?,?,?,?,?)")
        .run(projectId, systemId, project.name, JSON.stringify(rewrite(object(project.metadata) ?? {}, ids)), now, now);
      for (const { source: sourceValue, sourceId } of sources) {
        if (sourceValue.kind !== "repo_url" && sourceValue.kind !== "uploaded_file" && sourceValue.kind !== "local_folder") throw new Error("invalid project source kind");
        const kind = sourceValue.kind;
        const ref = importedReference(sourceValue.ref, ids);
        await database.query("INSERT INTO project_sources(id,project_id,kind,repo_url,file_ref,local_folder,metadata,created_at) VALUES (?,?,?,?,?,?,?,?)")
          .run(sourceId, projectId, kind, kind === "repo_url" ? ref : null, kind === "uploaded_file" ? ref : null, null, JSON.stringify(rewrite(object(sourceValue.metadata) ?? {}, ids)), now);
      }
      for (const request of rows(project.secretRequests, "secret requests")) {
        if (!projectCredentialName(request.name)) throw new Error("invalid project credential name");
        await database.query("INSERT INTO secret_requests(id,project_id,name,vault_ref,status,metadata,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)")
          .run(store.uuid(), projectId, request.name, `vault://secret/${store.uuid()}`, "requested", JSON.stringify(rewrite(object(request.metadata) ?? {}, ids)), now, now);
      }
    }
    for (const { unit, id } of unitRows) {
      const projectId = typeof unit.projectId === "string" ? projectIds.get(unit.projectId) : undefined;
      if ((unit.kind !== "operator" && unit.kind !== "machine") || typeof unit.name !== "string" || !unit.name.trim()
        || (unit.projectId !== undefined && !projectId)) throw new Error("invalid business unit");
      const rewritten = rewrite(unit, ids) as Json;
      await database.query("INSERT INTO business_units(id,business_system_id,project_id,kind,name,harness_runtime,model,machine_ref,status,metadata,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
        .run(id, systemId, projectId ?? null, unit.kind, unit.name, typeof rewritten.harnessRuntime === "string" ? rewritten.harnessRuntime : null, typeof rewritten.model === "string" ? rewritten.model : null, typeof rewritten.machineRef === "string" ? rewritten.machineRef : null, unit.status === "archived" ? "archived" : "ready", JSON.stringify(object(rewritten.metadata) ?? {}), now, now);
    }
    for (const { record, id } of recordRows) {
      const projectId = typeof record.projectId === "string" ? projectIds.get(record.projectId) : undefined;
      if (!projectId || typeof record.kind !== "string") throw new Error("invalid business record project or kind");
      const oldSourceId = typeof record.sourceId === "string" ? record.sourceId : undefined;
      const source = oldSourceId ? sourceIds.get(oldSourceId) : undefined;
      if (oldSourceId && !source) throw new Error("invalid business record source reference");
      if (source && source.projectId !== projectId) throw new Error("record source belongs to another project");
      const rewritten = rewrite(record, ids) as Json;
      const sourceId = source?.sourceId ?? (!oldSourceId ? legacySourceIds.get(projectId) : undefined);
      const value = { ...rewritten, id, projectId, ...(sourceId ? { sourceId } : {}) };
      await database.query("INSERT INTO artifacts(id,project_id,source_id,kind,ref,metadata,created_at) VALUES (?,?,?,?,?,?,?)")
        .run(id, projectId, sourceId ?? null, String(rewritten.kind ?? "artifact"), String(rewritten.ref ?? `artifact://${id}`), JSON.stringify(value), typeof record.createdAt === "string" ? record.createdAt : now);
      if (options.blobSizes) {
        const files = Array.isArray(rewritten.files) ? rewritten.files : [];
        for (const [position, file] of files.entries()) {
          const fileObject = object(file);
          const fileRef = typeof fileObject?.ref === "string" ? fileObject.ref : "";
          if (!fileRef.startsWith("cas://")) continue;
          const digest = fileRef.slice(6);
          const size = options.blobSizes.get(digest);
          if (size === undefined) throw new Error("business record file is outside package closure");
          await database.query("INSERT INTO artifact_file_grants(artifact_id,position,digest,size) VALUES (?,?,?,?)").run(id, position, digest, size);
        }
      }
    }
    for (const { conversion, id } of conversionRows) {
      const rewritten = rewrite(conversion, ids) as Json;
      if (typeof rewritten.kind !== "string" || typeof rewritten.summary !== "string") throw new Error("invalid business conversion");
      const inputs = JSON.stringify(rewritten.inputs ?? []);
      const outputs = JSON.stringify(rewritten.outputs ?? []);
      await database.query("INSERT INTO business_conversions(id,business_system_id,kind,summary,status,inputs,outputs,identity_digest,producer,metadata,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
        .run(id, systemId, rewritten.kind, rewritten.summary, ["running", "completed", "failed"].includes(String(rewritten.status)) ? String(rewritten.status) : "planned", inputs, outputs,
          businessConversionIdentity(systemId, rewritten.kind, rewritten.summary, inputs, outputs), rewritten.producer ? JSON.stringify(rewritten.producer) : null, JSON.stringify(object(rewritten.metadata) ?? {}), now, now);
    }
  };
  if (options.transaction) await importRows(options.transaction);
  else await store.transaction(importRows);
  if (options.appendEvent !== false) await store.appendEvent("business.system.imported", { businessSystemId: systemId, sourceSchema: schema });
  return { id: systemId, name: source.name };
}

export async function createAsyncBusinessPackage(destination: string, document: Json, root: string, secrets: readonly string[], blob: BlobProvider | undefined) {
  return createBusinessPackage(destination, document, root, secrets, blob);
}

export { businessPackageBlob, readBusinessPackage };
