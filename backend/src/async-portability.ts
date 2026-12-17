import { restorePublications } from "./archive-publications";
import { validatePortableReviewers } from "./portable-reviewers";
import { missingArchiveBindings, recordArchiveInstallation, type ArchiveInstallation } from "./archive-workflow";
import { missingArchiveReviewResources, type ArchiveReviewContext } from "./archive-review";
import { captureArchiveContinuity, restoreArchiveStates, restoreIngressReceipts } from "./archive-continuity";
import { restoreMachineDevelopmentArchive, validateMachineDevelopmentArchive } from "./machine-development-archive";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { businessConversionIdentity, type AsyncBusinessStore } from "./async-db";
import type { AsyncStateDatabase } from "./state-database";
import type { BlobProvider } from "./providers";
import { businessPackageBlob, createBusinessPackage, publishBusinessDirectory, readBusinessPackage } from "./business-package";
import { importedOperatorOutputReference, portableOperatorBinding, portableUnitMetadata, withoutRunGraphRelease } from "./business-portability";
import { businessRunInputs } from "./business-run-parameters";
import { bundleInstallation, commitBundleAcceptance, type AcceptanceCommit } from "./business-bundle-installation";
import { projectCredentialName } from "./operator";
import { AsyncRegistrySnapshots } from "./legacy/async-registry-snapshots";
import { canonicalBytes, digestBytes } from "./legacy/foundation";
import { readGovernedRegistry } from "./legacy/registry-config";
import { businessKernelBinding } from "./business-kernel-bridge";
import { verifyRegistryRunRoute } from "./registry-run-route";
import { loadRegistryTree, readRegistryTree } from "./legacy/snapshot";
import { DELIVERY_EVENT_TYPES } from "./delivery-webhooks";
import type { BusinessRun, BusinessSystem } from "./models";
import type { SecretProvider } from "./providers";
import { portableUri, sanitizePortableValue, sensitiveKey } from "./portable-sanitizer";
import { createImportedCredentialCards, requiredPackageCredential } from "./package-credentials";
import { captureArchiveCredentialBindings, restoreArchiveCredentialBindings, validateArchiveCredentialBindings } from "./archive-credential-bindings";
import type { ArchiveCredentials, CompositionCredentials } from "./archive-linked-credentials";

type Json = Record<string, unknown>;
const schema = "mao.business-system/1";
const portableDigest = /^sha256:[a-f0-9]{64}$/;

function object(value: unknown): Json | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Json : undefined;
}

function scrub(value: unknown, secrets: readonly string[], key = ""): unknown {
  return sanitizePortableValue(value, secrets, key);
}

function portableUrl(value: unknown, original = false): string | undefined {
  if (typeof value !== "string") return undefined;
  try {
    const url = new URL(value);
    if (original) return /^https?:$/.test(url.protocol) ? value : undefined;
    if (!/^https?:$/.test(url.protocol) || url.username || url.password
      || [...url.searchParams.keys()].some((key) => sensitiveKey(key) || /^key$/i.test(key))) return undefined;
    return portableUri(value);
  } catch { return undefined; }
}

export async function exportPortableRegistry(store: AsyncBusinessStore, systemId: string, root: string, blob: BlobProvider): Promise<Json | undefined> {
  const system = await store.getBusinessSystem(systemId);
  const kernel = system && businessKernelBinding(system);
  if (!kernel) return undefined;
  const { registryRoot: registry, line } = kernel;
  const governed = readGovernedRegistry(root)?.registry === registry;
  if (!governed) {
    const tree = await readRegistryTree(registry);
    const snapshot = loadRegistryTree(tree);
    snapshot.spec(snapshot.key("Line", line));
    for (const [path, digest] of Object.entries(tree.entries)) {
      if (await blob.putFile(join(registry, ...path.split("/"))) !== digest) throw new Error("Registry file changed during export");
    }
    return { treeDigest: tree.digest, files: Object.fromEntries(Object.entries(tree.entries).map(([name, digest]) => [name, "cas://" + digest])) };
  }
  const snapshots = new AsyncRegistrySnapshots(store.db, blob);
  await snapshots.init();
  const active = await store.db.query<{ commit: string }>("SELECT \"commit\" FROM epoch_pointers WHERE name='active'").get();
  if (!active) throw new Error("governed Registry has no active epoch");
  const snapshot = await snapshots.capture(registry, active.commit);
  snapshot.spec(snapshot.key("Line", line));
  const row = await store.db.query<{ files: string }>("SELECT files FROM async_registry_files WHERE epoch=?").get(snapshot.epoch);
  if (!row) throw new Error("governed Registry did not freeze its files");
  const files = Object.entries(JSON.parse(row.files) as Record<string, string>);
  return { treeDigest: digestBytes(canonicalBytes(Object.fromEntries(files))), files: Object.fromEntries(files.map(([name, digest]) => [name, "cas://" + digest])) };
}

function portableRegistryEntries(value: unknown): { treeDigest: string; files: Record<string, string> } | undefined {
  if (value === undefined) return undefined;
  const registry = object(value);
  const manifest = object(registry?.files);
  if (!manifest || typeof registry?.treeDigest !== "string" || !portableDigest.test(registry.treeDigest)) throw new Error("invalid portable Registry manifest");
  const paths = new Set<string>();
  const files: Record<string, string> = Object.create(null);
  for (const [path, ref] of Object.entries(manifest)) {
    if (path.split("/").some((part) => !part || /^\.{1,2}$/.test(part) || /^\.git$/i.test(part) || /[\\:\0]/.test(part))
      || paths.has(path.toLowerCase()) || typeof ref !== "string" || !ref.startsWith("cas://") || !portableDigest.test(ref.slice(6))) {
      throw new Error("invalid portable Registry file");
    }
    paths.add(path.toLowerCase());
    files[path] = ref.slice(6);
  }
  if (digestBytes(canonicalBytes(files)) !== registry.treeDigest) throw new Error("portable Registry manifest digest does not match");
  return { treeDigest: registry.treeDigest, files };
}

export async function installPortableRegistry(document: Json, root: string | undefined, blob: BlobProvider): Promise<string | undefined> {
  const registry = portableRegistryEntries(document.registry);
  if (!registry) return undefined;
  if (!root) throw new Error("the target root is required to install a portable Registry");
  const destination = join(root, "imported-registries", registry.treeDigest.slice(7));
  const verify = async (path: string) => {
    const tree = await readRegistryTree(path);
    if (tree.digest !== registry.treeDigest) throw new Error("portable Registry directory digest does not match");
    loadRegistryTree(tree);
  };
  if (!existsSync(destination)) {
    try {
      await publishBusinessDirectory(destination, async (stage) => {
        for (const [path, digest] of Object.entries(registry.files)) {
          const file = join(stage, ...path.split("/"));
          await mkdir(dirname(file), { recursive: true });
          await blob.getFile(digest, file);
        }
        await verify(stage);
      });
    } catch (error) {
      if (!existsSync(destination)) throw error;
    }
  }
  await verify(destination);
  return destination;
}

export function validatePortableBusinessDocument(document: Json, validateGraph?: (graph: unknown) => string | undefined): void {
  const source = object(document.system);
  if (document.schema !== schema || typeof source?.name !== "string" || !source.name.trim()) throw new Error("business system document schema or name is invalid");
  validatePortableReviewers(document);
  const graph = document.graph ?? object(source.metadata)?.graph;
  const error = graph === undefined ? undefined : validateGraph?.(graph);
  if (error) throw new Error("business system graph is invalid: " + error);
  if (document.credentialBindings !== undefined) {
    if (object(document.composition)?.version !== 1) throw new Error("unsupported archive credential bindings");
    const ids = (items: Json[]) => new Set(items.flatMap(item => typeof item.id === "string" ? [item.id] : []));
    validateArchiveCredentialBindings(document.credentialBindings, ids(rows(document.units, "units")),
      ids(rows(document.projects, "projects").flatMap(project => rows(project.secretRequests, "secret requests"))));
  }
  portableRegistryEntries(document.registry);
}

async function importPortableConnectors(
  db: AsyncStateDatabase, store: AsyncBusinessStore, document: Json, systemId: string, projectIds: ReadonlyMap<string, string>, at: string,
  credentials?: ArchiveCredentials,
): Promise<void> {
  const ingress = rows(document.ingress, "ingress routes");
  const deliveries = rows(document.deliveryWebhooks, "delivery webhooks");
  const routes = new Map<string, { id: string; project: string; originalProject: string }>();
  const receipts = object(document.continuity)?.ingressReceipts;
  if (!ingress.length && !deliveries.length) {
    if (rows(receipts, "ingress receipts").length) throw new Error("archive ingress receipts require their route");
    return;
  }
  let defaultProject = projectIds.values().next().value;
  if (!defaultProject) {
    defaultProject = store.uuid();
    await db.query("INSERT INTO projects(id,business_system_id,name,metadata,created_at,updated_at) VALUES (?,?,?,?,?,?)")
      .run(defaultProject, systemId, "Connection resources", "{}", at, at);
  }
  const bind = async (projectId: string, kind: "ingress" | "delivery", connectorId: string, row: Json) => {
    const requestId = store.uuid();
    const linked = credentials?.get(String(row.credentialId));
    const ref = linked?.vaultRef ?? "vault://secret/" + requestId;
    const name = kind.toUpperCase() + "_" + connectorId.replace(/[^a-z0-9]/gi, "").slice(0, 40).toUpperCase();
    await db.query("INSERT INTO secret_requests(id,project_id,name,vault_ref,status,metadata,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)")
      .run(requestId, projectId, name, ref, linked ? "available" : "requested", JSON.stringify({ connector: { kind, id: connectorId, enabled: row.enabled === true } }), at, at);
    return ref;
  };
  const integer = (value: unknown, min: number, max: number) => {
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) throw new Error("invalid portable connector limit");
    return value;
  };
  const auth = (value: unknown) => {
    if (value !== "hmac-sha256" && value !== "bearer") throw new Error("invalid portable connector authentication");
    return value;
  };
  for (const route of ingress) {
    const projectId = typeof route.projectId === "string" ? projectIds.get(route.projectId) : undefined;
    if (!projectId || typeof route.route !== "string" || !/^[a-zA-Z0-9_.-]{1,100}$/.test(route.route)
      || typeof route.sourceKind !== "string" || !route.sourceKind) throw new Error("invalid portable ingress route");
    const routeId = store.uuid();
    if (typeof route.id === "string") routes.set(route.id, { id: routeId, project: projectId, originalProject: String(route.projectId) });
    const ref = await bind(projectId, "ingress", routeId, route);
    await db.query("INSERT INTO ingress_routes(id,business_system_id,project_id,route,source_kind,target_line,input_port,auth_kind,secret_ref,auth_header,body_limit,rate_limit,replay_window_s,enabled,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .run(routeId, systemId, projectId, route.route, route.sourceKind,
        typeof route.targetLine === "string" ? route.targetLine : null,
        typeof route.inputPort === "string" ? route.inputPort : null, auth(route.authKind), ref,
        typeof route.authHeader === "string" && /^[a-zA-Z0-9-]+$/.test(route.authHeader) ? route.authHeader : null,
        integer(route.bodyLimit, 1, 1_073_741_824), integer(route.rateLimit, 1, 100_000), integer(route.replayWindowSeconds, 1, 86_400), 0, at, at);
  }
  await restoreIngressReceipts(db, receipts, routes, systemId, store.uuid);
  for (const delivery of deliveries) {
    const projectId = typeof delivery.projectId === "string" ? projectIds.get(delivery.projectId) : undefined;
    if (delivery.projectId !== undefined && !projectId) throw new Error("invalid portable delivery project");
    const targetUrl = portableUrl(delivery.targetUrl, object(document.composition)?.version === 1);
    const events = Array.isArray(delivery.eventTypes) ? delivery.eventTypes : [];
    if (!targetUrl || !events.length || events.some((item) => !(DELIVERY_EVENT_TYPES as readonly unknown[]).includes(item))) {
      throw new Error("invalid portable delivery webhook");
    }
    const deliveryId = store.uuid();
    const ref = await bind(projectId ?? defaultProject, "delivery", deliveryId, delivery);
    const sequence = await db.query<{ value: number }>("SELECT value FROM business_sequences WHERE name='business_events'").get();
    await db.query("INSERT INTO delivery_webhooks(id,business_system_id,project_id,target_url,event_types,secret_ref,auth_kind,enabled,max_attempts,backoff_seconds,timeout_seconds,created_at,updated_at,after_event_seq) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .run(deliveryId, systemId, projectId ?? null, targetUrl, JSON.stringify(events), ref, auth(delivery.authKind), 0,
        integer(delivery.maxAttempts, 1, 20), integer(delivery.backoffSeconds, 1, 86_400), integer(delivery.timeoutSeconds, 1, 300), at, at, Number(sequence?.value ?? 0));
  }
}

function rows(value: unknown, name: string): Json[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((item) => !object(item))) throw new Error(`invalid business package ${name}`);
  return value as Json[];
}

function rewrite(value: unknown, ids: Map<string, string>, field = ""): unknown {
  if (typeof value === "string") {
    if (/^cas:\/\/sha256:[a-f0-9]{64}$/.test(value)) return value;
    const direct = ids.get(value);
    if (direct) return direct;
    const link = /^((?:intake|project|unit|source|record|artifact|material):\/\/)([^/]+)(.*)$/.exec(value);
    return link && ids.has(link[2]) ? `${link[1]}${ids.get(link[2])}${link[3]}` : value;
  }
  if (Array.isArray(value)) return value.map((item) => rewrite(item, ids));
  const record = object(value);
  if (record) return Object.fromEntries(Object.entries(record).map(([key, item]) =>
    [key, field === "acceptance" && (key === "reviewTool" || key === "criteria") ? item : rewrite(item, ids, key)]));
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
  fallbackGraph?: unknown,
  onSecret?: (value: string) => void,
  includeContinuity = false,
  harnessAccess?: Pick<ArchiveReviewContext, "archiveHarnessProfiles" | "archiveHarnessSecretRef">,
  composition?: CompositionCredentials,
): Promise<Json | undefined> {
  const system = await store.getBusinessSystem(businessSystemId);
  if (!system) return undefined;
  const projects = await store.listProjects(businessSystemId);
  const ingress = await store.listIngressRoutes(businessSystemId);
  const deliveries = await store.listDeliveryWebhooks(businessSystemId);
  const connectorRefs = new Set([
    ...ingress.map(({ secretRef }) => secretRef),
    ...deliveries.flatMap(({ secret_ref: ref }) => typeof ref === "string" ? [ref] : []),
  ]);
  const secrets: string[] = [];
  const projectValue = (value: unknown) => composition ? value : scrub(value, secrets);
  const vaultValues = new Map<string, string>();
  const units = await store.listBusinessUnits(businessSystemId);
  const profiles = await (harnessAccess?.archiveHarnessProfiles?.() ?? store.listHarnessProfiles());
  const bindings = units.map(unit => portableOperatorBinding(unit, profiles));
  const projectStates = await Promise.all(projects.map(async (project) => ({
    project, sources: await store.listProjectSources(project.id), requests: await store.listSecretRequests(project.id, composition ? "composition" : "display"),
  })));
  const refs = new Set([
    ...projectStates.flatMap(({ requests }) => requests.filter(({ status }) => status === "available").map(({ vaultRef }) => vaultRef)),
    ...connectorRefs,
  ]);
  const profileIds = new Set(bindings.flatMap(binding => binding?.profile.id ?? []));
  for (const id of profileIds) {
    const ref = await (harnessAccess?.archiveHarnessSecretRef?.(id) ?? store.getHarnessProfileSecretRef(id));
    if (ref) refs.add(ref);
  }
  for (const ref of refs) {
    const value = await readSecret(ref);
    if (value) {
      vaultValues.set(ref, value);
      if (!composition) { secrets.push(value); onSecret?.(value); }
    }
    if (composition) composition.register(ref, value, "HARNESS_API_KEY", system.name, false);
  }
  const pendingAcceptance = object(system.metadata.portability)?.state === "needs_acceptance";
  const pendingConnectors = new Set(projectStates.flatMap(({ requests }) => requests.flatMap((request) =>
    object(request.metadata.connector)?.enabled === true ? [request.vaultRef] : [])));
  const projectDocuments = projectStates.map(({ project, sources, requests }) => ({
      id: project.id, name: projectValue(project.name), metadata: projectValue(project.metadata),
      sources: sources.map((source) => ({
        id: source.id, kind: source.kind,
        ref: projectValue(source.kind === "repo_url" ? (composition ? source.repoUrl : portableUrl(source.repoUrl)) : source.kind === "uploaded_file" ? source.fileRef : `intake://${project.id}`),
        metadata: projectValue(source.metadata),
      })),
      secretRequests: [...new Map(requests.filter((request) => (composition || !connectorRefs.has(request.vaultRef))
        && !object(request.metadata.connector) && (request.status === "requested" || request.status === "available"))
        .map((request) => [request.name, request])).values()].map((request) => ({
        id: request.id, name: request.name, status: "requested", metadata: projectValue(request.metadata),
        ...(composition && { credentialId: composition.register(request.vaultRef, vaultValues.get(request.vaultRef), request.name, system.name + " / " + project.name) }),
      })),
  }));
  const artifacts = await store.listBusinessSystemArtifacts(businessSystemId);
  const conversions = await store.listBusinessConversions(businessSystemId);
  const runs = [];
  for (const run of await store.listBusinessRuns(businessSystemId)) runs.push({ ...run, units: await store.listUnitRuns(run.id) });
  const { graph, graphReleaseId: _localRelease, portability: _portability, ...metadata } = system.metadata;
  const credentialBindings = composition && await captureArchiveCredentialBindings(store.db, businessSystemId,
    new Set(projectDocuments.flatMap(project => project.secretRequests.map(request => request.id))), async (ref, name) => {
      const value = vaultValues.get(ref) ?? await readSecret(ref);
      if (value) vaultValues.set(ref, value);
      return composition.register(ref, value, name, system.name);
    });
  for (const key of ["bundleInstallationId", "bundleMemberKind", "bundleSourceId", "packageInstallationId"]) delete metadata[key];
  if (composition) {
    for (const key of ["archiveReview", "archiveReviewMissing"]) delete metadata[key];
    if (object(metadata.kernel)) {
      const { registry_root, factory_root, ...kernel } = metadata.kernel as Json;
      metadata.kernel = kernel;
    }
  }
  return {
    schema,
    exportedAt: store.timestamp(),
    system: projectValue({ ...system, metadata }),
    ...(credentialBindings?.length && { credentialBindings }),
    ...(includeContinuity ? { continuity: await captureArchiveContinuity(store.db, businessSystemId, composition ? null : secrets) } : {}),
    graphMode: graph === undefined ? "default" : "explicit",
    graph: projectValue(graph ?? fallbackGraph),
    units: units.map(({ profileId: _localProfileId, ...unit }, index) => projectValue({
      ...unit, model: bindings[index]?.model ?? unit.model,
      harnessRuntime: bindings[index]?.definition.id ?? unit.harnessRuntime,
    })),
    projects: projectDocuments,
    records: artifacts.map((artifact) => ({ ...(object(projectValue(artifact)) ?? {}), id: artifact.id, projectId: artifact.projectId, sourceId: artifact.sourceId })),
    conversions: conversions.map((conversion) => projectValue(conversion)),
    runs: projectValue(runs),
    ingress: ingress.map(({ secretRef, ...route }) => projectValue({ ...route, enabled: route.enabled || (pendingAcceptance && pendingConnectors.has(secretRef)),
      ...(composition && { credentialId: composition.register(secretRef, vaultValues.get(secretRef), "INGRESS_" + route.route, system.name) }),
    })),
    deliveryWebhooks: deliveries.map((item) => {
      const raw = typeof item.event_types === "string" ? JSON.parse(item.event_types) as unknown : item.event_types;
      return projectValue({
        id: item.id, projectId: item.project_id ?? undefined, targetUrl: portableUrl(item.target_url, Boolean(composition)),
        ...(composition && { credentialId: composition.register(String(item.secret_ref), vaultValues.get(String(item.secret_ref)), "DELIVERY_WEBHOOK", system.name) }),
        eventTypes: raw, authKind: item.auth_kind, enabled: Boolean(Number(item.enabled)) || (pendingAcceptance && pendingConnectors.has(String(item.secret_ref))),
        maxAttempts: Number(item.max_attempts), backoffSeconds: Number(item.backoff_seconds), timeoutSeconds: Number(item.timeout_seconds),
      });
    }),
  };
}

/** Imports a portable business document into a Promise-only state provider. */
export async function importAsyncBusinessSystem(
  store: AsyncBusinessStore,
  document: Json,
  options: { blobSizes?: ReadonlyMap<string, number>; validateGraph?: (graph: unknown) => string | undefined; transaction?: AsyncStateDatabase; appendEvent?: boolean; registryRoot?: string; requireAcceptance?: boolean; archiveInstallation?: ArchiveInstallation;
    installation?: { packageInstallationId: string } | { bundleInstallationId: string; bundleMemberKind: string; bundleSourceId: string };
    reservedRecordIds?: ReadonlyMap<string, string>; upstreamRecordIds?: ReadonlyMap<string, string>; credentials?: ArchiveCredentials } = {},
): Promise<{ id: string; name: string }> {
  validatePortableBusinessDocument(document, options.validateGraph);
  const source = object(document.system);
  if (document.schema !== schema || typeof source?.name !== "string" || !source.name.trim()) throw new Error("business system document schema or name is invalid");
  const projects = rows(document.projects, "projects");
  const composition = object(document.composition)?.version === 1 && options.requireAcceptance === true;
  if (document.credentialLinks !== undefined && !options.credentials) throw new Error("archive requires credential input");
  const importValue = (value: unknown) => composition ? value : scrub(value, []);
  const units = rows(document.units, "units");
  const records = rows(document.records, "records");
  const conversions = rows(document.conversions, "conversions");
  const runs = rows(document.runs, "runs");
  const originalGraph = object(source.metadata)?.graph;
  const candidateGraph = document.graph ?? originalGraph;
  const legacyEmpty = document.graphMode === undefined && originalGraph === undefined && units.length > 0
    && Array.isArray(object(candidateGraph)?.nodes) && !(object(candidateGraph)!.nodes as unknown[]).length
    && Array.isArray(object(candidateGraph)?.edges) && !(object(candidateGraph)!.edges as unknown[]).length;
  const sourceGraph = document.graphMode === "default" || legacyEmpty ? undefined : candidateGraph;
  const ids = new Map<string, string>();
  const allocate = (oldId: unknown, newId = store.uuid()): string => {
    if (typeof oldId === "string" && oldId.length > 0) {
      if (ids.has(oldId)) throw new Error("business system document contains duplicate IDs");
      ids.set(oldId, newId);
    }
    return newId;
  };
  const projectIds = new Map<string, string>();
  const requestIds = new Map<string, string>();
  const validatedRequestIds = new Set<string>();
  const sourceIds = new Map<string, { projectId: string; sourceId: string }>();
  const legacySourceIds = new Map<string, string>();
  if (Array.isArray(document.externalResources) && document.externalResources.length && !options.archiveInstallation) throw new Error("restore external archive resources before installing the business system");
  const unitIds = new Map<string, string>();
  const recordIds = new Map<string, string>();
  const conversionIds = new Map<string, string>();
  const systemId = store.uuid();
  if (typeof source.id === "string") allocate(source.id, systemId);
  const projectRows = projects.map((project) => {
    const id = allocate(project.id);
    if (typeof project.id === "string") projectIds.set(project.id, id);
    for (const request of rows(project.secretRequests, "secret requests")) {
      if (typeof request.id === "string") requestIds.set(request.id, allocate(request.id));
    }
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
  const historicalRefs = new Map<string, string>();
  const duplicateRefs = new Set<string>();
  const recordRows = records.map((record) => {
    const reservedId = typeof record.id === "string" ? options.reservedRecordIds?.get(record.id) : undefined;
    const id = allocate(record.id, reservedId);
    if (typeof record.id === "string") recordIds.set(record.id, id);
    const historicalRef = importedOperatorOutputReference(record, id);
    if (historicalRef && typeof record.ref === "string") {
      if (historicalRefs.has(record.ref)) duplicateRefs.add(record.ref);
      historicalRefs.set(record.ref, historicalRef);
    }
    return { record, id, historicalRef };
  });
  for (const ref of duplicateRefs) historicalRefs.delete(ref);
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
  const outputIds = historicalRefs.size ? new Map([...historicalRefs, ...ids]) : ids;
  const lineageIds = options.upstreamRecordIds?.size ? new Map([...options.upstreamRecordIds, ...outputIds]) : outputIds;
  const reviewOmissions = options.archiveInstallation?.reviewOmissions ?? missingArchiveReviewResources(document);
  const graph = sourceGraph === undefined ? undefined : rewrite(sourceGraph, ids);
  if (graph !== undefined && options.validateGraph) {
    const error = options.validateGraph(graph);
    if (error) throw new Error("business system graph is invalid after import: " + error);
  }
  const importRows = async (database: AsyncStateDatabase) => {
    const { graph: _oldGraph, graph_updated_by: _oldBy, graphReleaseId: _localRelease, imported_runs: _oldRuns, portability: _oldPortability,
      bundleInstallationId: _oldBundle, bundleMemberKind: _oldMember, bundleSourceId: _oldSource, packageInstallationId: _oldPackage,
      archiveReviewMissing: _oldReviewMissing, kernel, ...restMetadata } = sourceMetadata;
    const kernelFields = object(importValue(kernel));
    const portableKernel = kernelFields && { ...kernelFields };
    if (portableKernel) {
      delete portableKernel.registry_root;
      delete portableKernel.factory_root;
    }
    const rewrittenKernel = object(rewrite(portableKernel, ids));
    if (rewrittenKernel?.inputs !== undefined && lineageIds !== ids) rewrittenKernel.inputs = rewrite(portableKernel?.inputs, lineageIds);
    const registryRequired = Boolean(portableKernel && !options.registryRoot);
    const needsAcceptance = options.requireAcceptance || registryRequired || reviewOmissions.length > 0;
    await database.query("INSERT INTO business_systems(id,name,description,status,metadata,created_at,updated_at) VALUES (?,?,?,?,?,?,?)")
      .run(systemId, source.name, typeof source.description === "string" ? source.description : null, source.status === "archived" ? "archived" : source.status === "disabled" ? "disabled" : "active", JSON.stringify({
        ...(rewrite(importValue(restMetadata), ids) as Json),
        ...options.installation,
        ...(graph === undefined ? {} : { graph, graph_updated_by: "import" }),
        ...(rewrittenKernel && options.registryRoot ? { kernel: { ...rewrittenKernel, registry_root: options.registryRoot } } : {}),
        ...(registryRequired ? { portable_registry_binding: rewrittenKernel } : {}),
        ...(reviewOmissions.length ? { archiveReviewMissing: reviewOmissions } : {}),
        ...(needsAcceptance ? { portability: { state: "needs_acceptance" } } : {}),
        ...(runs.length ? { imported_runs: rewrite(runs.map(withoutRunGraphRelease), ids) } : {}),
      }), now, now);
    for (const { project, id: projectId, sources } of projectRows) {
      if (typeof project.name !== "string" || !project.name.trim()) throw new Error("invalid project name");
      await database.query("INSERT INTO projects(id,business_system_id,name,metadata,created_at,updated_at) VALUES (?,?,?,?,?,?)")
        .run(projectId, systemId, project.name, JSON.stringify(rewrite(object(project.metadata) ?? {}, ids)), now, now);
      for (const { source: sourceValue, sourceId } of sources) {
        if (sourceValue.kind !== "repo_url" && sourceValue.kind !== "uploaded_file" && sourceValue.kind !== "local_folder") throw new Error("invalid project source kind");
        const kind = sourceValue.kind;
        const ref = importedReference(sourceValue.ref, ids);
        await database.query("INSERT INTO project_sources(id,project_id,kind,repo_url,file_ref,local_folder,metadata,created_at) VALUES (?,?,?,?,?,?,?,?)")
          .run(sourceId, projectId, kind, kind === "repo_url" ? portableUrl(ref, composition) ?? null : null, kind === "uploaded_file" ? ref ?? null : null, null, JSON.stringify(rewrite(importValue(object(sourceValue.metadata) ?? {}), ids)), now);
      }
      for (const request of rows(project.secretRequests, "secret requests")) {
        if (!projectCredentialName(request.name)) throw new Error("invalid project credential name");
        const linked = options.credentials?.get(String(request.credentialId));
        const requestId = requestIds.get(String(request.id)) ?? store.uuid();
        if (linked) validatedRequestIds.add(requestId);
        await database.query("INSERT INTO secret_requests(id,project_id,name,vault_ref,status,metadata,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)")
          .run(requestId, projectId, request.name, linked?.vaultRef ?? `vault://secret/${store.uuid()}`, linked ? "available" : "requested", JSON.stringify(rewrite(object(request.metadata) ?? {}, ids)), now, now);
      }
    }
    for (const { unit, id } of unitRows) {
      const projectId = typeof unit.projectId === "string" ? projectIds.get(unit.projectId) : undefined;
      if ((unit.kind !== "operator" && unit.kind !== "machine") || typeof unit.name !== "string" || !unit.name.trim()
        || (unit.projectId !== undefined && !projectId)) throw new Error("invalid business unit");
      const rewritten = rewrite(unit, ids) as Json;
      await database.query("INSERT INTO business_units(id,business_system_id,project_id,kind,name,harness_runtime,model,machine_ref,status,metadata,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
        .run(id, systemId, projectId ?? null, unit.kind, unit.name, typeof unit.harnessRuntime === "string" ? unit.harnessRuntime : null, typeof unit.model === "string" ? unit.model : null,
          typeof rewritten.machineRef === "string" ? rewritten.machineRef : null, unit.status === "archived" ? "archived" : "ready",
          JSON.stringify(portableUnitMetadata(unit.metadata, object(rewritten.metadata) ?? {})), now, now);
    }
    for (const { record, id, historicalRef } of recordRows) {
      const projectId = typeof record.projectId === "string" ? projectIds.get(record.projectId) : undefined;
      if (!projectId || typeof record.kind !== "string") throw new Error("invalid business record project or kind");
      const oldSourceId = typeof record.sourceId === "string" ? record.sourceId : undefined;
      const source = oldSourceId ? sourceIds.get(oldSourceId) : undefined;
      if (oldSourceId && !source) throw new Error("invalid business record source reference");
      if (source && source.projectId !== projectId) throw new Error("record source belongs to another project");
      const rewritten = rewrite(record, ids) as Json;
      if (lineageIds !== ids) for (const key of ["inputs", "outputs", "lineage"]) {
        if (record[key] !== undefined) rewritten[key] = rewrite(record[key], lineageIds);
      }
      const sourceId = source?.sourceId ?? (!oldSourceId ? legacySourceIds.get(projectId) : undefined);
      const ref = historicalRef ?? String(rewritten.ref ?? `artifact://${id}`);
      const value = { ...rewritten, ref, id, projectId, ...(sourceId ? { sourceId } : {}) };
      await database.query("INSERT INTO artifacts(id,project_id,source_id,kind,ref,metadata,created_at) VALUES (?,?,?,?,?,?,?)")
        .run(id, projectId, sourceId ?? null, String(rewritten.kind ?? "artifact"), ref, JSON.stringify(value), typeof record.createdAt === "string" ? record.createdAt : now);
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
      const inputs = JSON.stringify(lineageIds === ids ? rewritten.inputs ?? [] : rewrite(conversion.inputs ?? [], lineageIds));
      const outputs = JSON.stringify(outputIds === ids ? rewritten.outputs ?? [] : rewrite(conversion.outputs ?? [], outputIds));
      await database.query("INSERT INTO business_conversions(id,business_system_id,kind,summary,status,inputs,outputs,identity_digest,producer,metadata,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
        .run(id, systemId, rewritten.kind, rewritten.summary, ["running", "completed", "failed"].includes(String(rewritten.status)) ? String(rewritten.status) : "planned", inputs, outputs,
          businessConversionIdentity(systemId, rewritten.kind, rewritten.summary, inputs, outputs), rewritten.producer ? JSON.stringify(rewritten.producer) : null, JSON.stringify(object(rewritten.metadata) ?? {}), now, now);
    }
    const machines = new Map(unitRows.filter(({unit}) => unit.kind === "machine").map(({unit,id}) => [String(unit.id), id]));
    await restoreArchiveStates(database, object(document.continuity)?.machineStates, machines);
    const authored = unitRows.filter(({ unit }) => unit.kind === "machine" && !Object.hasOwn(object(unit.metadata) ?? {}, "browserMachine"));
    await restoreMachineDevelopmentArchive(database, systemId, validateMachineDevelopmentArchive(object(document.continuity)?.machineDevelopment,
      authored.map(({ unit }) => ({ id: String(unit.id), projectId: typeof unit.projectId === "string" ? unit.projectId : undefined }))), machines, projectIds);
    await importPortableConnectors(database, store, document, systemId, projectIds, now, options.credentials);
    if (composition) await restoreArchiveCredentialBindings(database, document.credentialBindings, {
      systemId, unitIds, requestIds, validatedRequestIds, credentials: options.credentials, timestamp: now, uuid: store.uuid,
    });
    if (options.credentials?.size) {
      const validated = new Map([...options.credentials.values()].map(item => [item.vaultRef, item.verificationDigest]));
      const imported = await database.query<{ id: string; vault_ref: string }>(
        "SELECT r.id,r.vault_ref FROM secret_requests r JOIN projects p ON p.id=r.project_id WHERE p.business_system_id=? AND r.status='available'",
      ).all(systemId);
      for (const request of imported) {
        const digest = validated.get(request.vault_ref);
        if (digest) await database.query("INSERT INTO validator_runs(id,validator_id,request_id,status,verification_digest,created_at,updated_at) VALUES (?,?,?,?,?,?,?)")
          .run(store.uuid(), "project-secret-structure@1", request.id, "passed", digest, now, now);
      }
    }
    if (options.requireAcceptance) await createImportedCredentialCards(database, systemId, now, store.uuid);
    await restorePublications(database, systemId, object(document.continuity)?.publications);
    await recordArchiveInstallation(database, systemId, options.archiveInstallation);
    if (options.appendEvent !== false) await store.appendEventInTransaction(database, "business.system.imported", { businessSystemId: systemId, sourceSchema: schema });
  };
  if (options.transaction) await importRows(options.transaction);
  else await store.transaction(importRows);
  return { id: systemId, name: source.name };
}

export async function createAsyncBusinessPackage(destination: string, document: Json, root: string, secrets: readonly string[], blob: BlobProvider | undefined) {
  return createBusinessPackage(destination, JSON.parse(JSON.stringify(document)), root, secrets, blob);
}

/** Checks the buyer's resources before atomically making the installation runnable. */
export type PackageAcceptanceBindings = { registry_root?: string; kernel_inputs?: Json; run_key?: string; inputs?: string[]; parameters?: Json };
export type PackageAcceptanceValidation = { epoch?: string; admitted: number; kernel?: Json };
export function packageAcceptanceBindings(value: unknown): PackageAcceptanceBindings | undefined {
  const bindings = object(value);
  if (!bindings || Object.keys(bindings).some((key) => !["registry_root", "kernel_inputs", "run_key", "inputs", "parameters"].includes(key))) return;
  const { registry_root, kernel_inputs, run_key, inputs, parameters } = bindings;
  const validRef = (ref: unknown): ref is string => typeof ref === "string" && Boolean(ref.trim());
  if (registry_root !== undefined && (typeof registry_root !== "string" || registry_root.includes("\0") || !isAbsolute(registry_root))) return;
  if (run_key !== undefined && (typeof run_key !== "string" || !/^[a-z0-9][a-z0-9._-]{0,95}$/.test(run_key))) return;
  if (inputs !== undefined && (!Array.isArray(inputs) || !inputs.every(validRef))) return;
  if (parameters !== undefined && !object(parameters)) return;
  if (kernel_inputs !== undefined && (!object(kernel_inputs) || Object.entries(kernel_inputs as Json)
    .some(([port, refs]) => !port.trim() || !(validRef(refs) || Array.isArray(refs) && refs.every(validRef))))) return;
  return bindings as PackageAcceptanceBindings;
}

function pendingPackageAcceptance(run?: BusinessRun): Json {
  return { state: "needs_acceptance", runStatus: run?.status ?? "not_started", ...(run ? { runId: run.id } : {}) };
}

export async function acceptAsyncBusinessSystem(
  store: AsyncBusinessStore,
  id: string,
  secrets: SecretProvider,
  validate: (system: BusinessSystem, admitInputs: boolean) => Promise<PackageAcceptanceValidation>,
  bindings: PackageAcceptanceBindings = {},
  bundle?: { installationId: string; commits: Map<string, AcceptanceCommit> },
): Promise<Json> {
  const system = await store.getBusinessSystem(id);
  if (!system) throw new Error("business system was not found");
  const installationId = system.metadata.bundleInstallationId;
  if (bundle && bundle.installationId !== installationId) throw new Error("business bundle members changed");
  const singleton = !bundle && typeof installationId === "string" ? await bundleInstallation(store, installationId) : undefined;
  if (singleton?.state === "rolled_back") throw new Error("business bundle rolled back");
  if (singleton && (singleton.ids.length !== 1 || singleton.ids[0] !== id)) throw new Error("business bundle acceptance required");
  const state = object(system.metadata.portability);
  if (state?.state === "accepted") return state;
  if (state?.state !== "needs_acceptance") throw new Error("business system does not have a pending package acceptance");
  const required = await missingArchiveBindings(store, id);
  if (required.length) throw new Error("buyer archive resources must be bound: " + required.join(", "));
  const previous = await store.findPackageAcceptanceRun(id, bindings.run_key);
  if (previous && previous.status !== "completed") return pendingPackageAcceptance(previous);
  if (!previous && !bindings.run_key) return pendingPackageAcceptance();
  const { portable_registry_binding: missingRegistry, ...metadata } = system.metadata;
  const kernel = object(metadata.kernel ?? missingRegistry);
  if (bindings?.registry_root !== undefined && (typeof bindings.registry_root !== "string" || !isAbsolute(bindings.registry_root))) {
    throw new Error("buyer Registry path must be absolute");
  }
  const registry = bindings?.registry_root ?? kernel?.registry_root;
  if (kernel && typeof registry !== "string") throw new Error("bind a buyer Registry before accepting this business system");
  if (bindings?.kernel_inputs !== undefined && !object(bindings.kernel_inputs)) throw new Error("Registry inputs must be grouped by port");
  const buyerMetadata = { ...metadata, ...(kernel ? { kernel: { ...kernel, registry_root: registry,
    ...(bindings?.kernel_inputs === undefined ? {} : { inputs: bindings.kernel_inputs }) } } : {}) };
  const projects = await store.listProjects(id);
  const sources = (await Promise.all(projects.map(({ id }) => store.listProjectSources(id))))
    .flat().sort((left, right) => left.id.localeCompare(right.id));
  const requests = (await Promise.all(projects.map(({ id }) => store.listSecretRequests(id)))).flat().filter(requiredPackageCredential);
  const missing = [];
  for (const request of requests) {
    if (request.status !== "available" || !await secrets.has(request.vaultRef)) missing.push(request.name);
  }
  if (missing.length) throw new Error("buyer resources must be configured: " + [...new Set(missing)].join(", "));
  const materialInputs = [...new Set(bindings.inputs ?? [])];
  const invalid = await store.invalidBusinessInputRefs(id, materialInputs);
  if (invalid.length) throw new Error("package acceptance input is outside the buyer business system");
  const inputs = businessRunInputs(system.productionArchitecture ?? metadata.graph, materialInputs, bindings.parameters);
  const { kernel: execution, epoch, admitted } = await validate({ ...system, metadata: buyerMetadata }, !previous);
  if (kernel && execution?.execution !== "legacy") throw new Error("bind executable buyer Registry inputs before accepting this business system");
  const { registry_route: _route, ...executionBinding } = execution ?? {};
  const context = digestBytes(canonicalBytes(JSON.parse(JSON.stringify({
    metadata: buyerMetadata, inputs, executionBinding, sources,
    resources: requests.map(({ id, vaultRef, updatedAt }) => ({ id, vaultRef, updatedAt })).sort((left, right) => left.id.localeCompare(right.id)),
  }))));
  if (!previous) {
    const run = await store.startPackageAcceptanceRun(system, bindings.run_key!, {
      packageAcceptanceContext: context, packageAdmittedMaterials: admitted, ...(execution ? { kernel: execution } : {}),
    }, inputs);
    return pendingPackageAcceptance(run);
  }
  if (previous.metadata.packageAcceptanceContext !== context) throw new Error("buyer bindings changed during acceptance");
  const accepted = { state: "accepted", acceptedAt: store.timestamp(), acceptanceRunId: previous.id,
    admitted: previous.metadata.packageAdmittedMaterials, ...(epoch ? { epoch } : {}) };
  const commit: AcceptanceCommit = async (db) => {
    await db.query("UPDATE business_systems SET updated_at=updated_at WHERE id=?").run(id);
    const row = await db.query<{ metadata: string }>("SELECT metadata FROM business_systems WHERE id=?").get(id);
    const current = row && JSON.parse(row.metadata) as Json;
    const currentState = object(current?.portability);
    if (currentState?.state === "accepted") return currentState;
    if (!current || JSON.stringify(current) !== JSON.stringify(system.metadata)) throw new Error("business system changed during acceptance");
    await verifyRegistryRunRoute(db, execution);
    await store.verifyPackageAcceptanceExecution(id, previous.id, db);
    for (const request of requests) {
      const active = await db.query("SELECT id FROM secret_requests WHERE id=? AND status='available' AND vault_ref=? AND updated_at=?").get(request.id, request.vaultRef, request.updatedAt);
      if (!active) throw new Error("buyer resources changed during acceptance");
      const connector = object(request.metadata.connector);
      if (connector?.enabled !== true || typeof connector.id !== "string") continue;
      if (connector.kind === "ingress") await db.query("UPDATE ingress_routes SET enabled=1 WHERE id=? AND business_system_id=? AND secret_ref=?").run(connector.id, id, request.vaultRef);
      if (connector.kind === "delivery") await db.query("UPDATE delivery_webhooks SET enabled=1 WHERE id=? AND business_system_id=? AND secret_ref=?").run(connector.id, id, request.vaultRef);
    }
    await db.query("UPDATE business_systems SET metadata=?,updated_at=? WHERE id=?").run(JSON.stringify({ ...buyerMetadata, portability: accepted }), store.timestamp(), id);
    await store.appendEventInTransaction(db, "business.system.accepted", { businessSystemId: id, ...accepted });
    return accepted;
  };
  if (bundle) {
    bundle.commits.set(id, commit);
    return pendingPackageAcceptance(previous);
  }
  if (singleton) return (await commitBundleAcceptance(store, singleton, new Map([[id, commit]]))).get(id)!;
  return store.transaction(commit);
}

export { businessPackageBlob, readBusinessPackage };
