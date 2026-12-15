import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { AsyncBusinessStore } from "./async-db";
import type { Substitution } from "./archive-linked-credentials";
import { reviewArchiveValue, selectedArchiveResource, type ArchiveReviewReason, type ArchiveReviewRunner } from "./archive-review";
import { inspectPortableFile } from "./business-package";
import {
  inlineResourceConnection, resourceConnection, resourceFileKey, resourceIdentifier, resourceObject, type ExternalResource, type ExternalResourceAdapter,
  type ExternalResourceDeclaration, type ResourceFile, type ResourceObject, type ResourceSensitivity, type ReviewRecord,
} from "./external-resource-types";
import { canonicalJson, digestBytes } from "./legacy/foundation";
import { postgresResource } from "./postgres-resource";
import { adoptedMachinePostgresSettings, drainMachinePostgres, drainPreboundMachinePostgres, machinePostgresDeclarations, managedMachinePostgresAdapter, managedMachinePostgresDigest, managedMachinePostgresSettings, verifyMachinePostgresRuntime, withMachinePostgresCut, type MachinePostgresCreateIntent } from "./machine-postgres";
import { MissingNativePostgresCredentials, nativePostgresScope, resolveNativePostgresCredentials, verifyNativePostgres, verifyNativePostgresArchive } from "./postgres-native-resource";
import { fileResource } from "./file-resource";
import type { BlobProvider, SecretProvider } from "./providers";
import { wikibaseResource } from "./wikibase-resource";

type ResourceContext = {
  root: string;
  blob: BlobProvider;
  env?: NodeJS.ProcessEnv;
  adapters?: ReadonlyMap<string, ExternalResourceAdapter>;
};
type ResourceCaptureContext = ResourceContext & {
  store: AsyncBusinessStore;
  secret: SecretProvider;
  mode?: "composition";
  includeSensitive?: boolean | readonly string[];
  reviewArchive?: ArchiveReviewRunner;
  signal?: AbortSignal;
  cutSystemId?: string;
  machineCut?: ReadonlySet<string>;
  installation?: InstalledResourceBindings;
  substitutions?: readonly Substitution[];
};
type ResourceRestoreContext = ResourceContext & {
  installationId: string;
  store?: AsyncBusinessStore;
  secret?: SecretProvider;
  allowExisting?: boolean;
  priorResults?: readonly ResourceRestoreResult[];
  beforeManagedCreate?: (intent: MachinePostgresCreateIntent) => Promise<void>;
  substitutions?: readonly Substitution[];
};
export type ResourceRestoreResult = { id: string; status: "restored" | "needs_binding"; required: boolean; binding?: string; bindingDigest?: string; adopted?: boolean };
export type InstalledResourceBindings = {
  installationId: string;
  sourceSystemId: string;
  resources: ExternalResource[];
  results: ResourceRestoreResult[];
};

function builtInAdapter(name: string): ExternalResourceAdapter | undefined {
  switch (name) {
    case "postgresql": case managedMachinePostgresAdapter: return postgresResource;
    case "wikibase": return wikibaseResource;
    case "files": return fileResource;
  }
}
const digestRef = /^cas:\/\/sha256:[a-f0-9]{64}$/;
const digest = /^sha256:[a-f0-9]{64}$/;
const sensitivities = new Set<ResourceSensitivity>(["non-sensitive", "sensitive", "unknown"]);
const resourceFields = new Set(["id", "adapter", "required", "dependsOn", "description", "status", "version", "snapshotAt", "files", "sensitivity", "review"]);
const reviewFields = new Set(["policyVersion", "records", "redacted", "digest", "decisionDigest", "reason"]);
const omissionReasons = new Set(["sensitive", "unconfigured", "unavailable", "uninspectable", "invalid_decision", "dependency_omitted"]);

function hash(value: unknown): string {
  return digestBytes(new TextEncoder().encode(canonicalJson(value)));
}

function declarations(raw: unknown): ExternalResourceDeclaration[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new Error("businessResources must be an array");
  return raw.map((item) => {
    const value = resourceObject(item);
    if (!value || (value.required !== undefined && typeof value.required !== "boolean")
      || (value.dependsOn !== undefined && !Array.isArray(value.dependsOn))
      || (value.description !== undefined && (typeof value.description !== "string" || value.description.length > 300))) throw new Error("invalid business data resource declaration");
    const description = typeof value.description === "string" ? value.description : undefined;
    return {
      id: resourceIdentifier(value.id), adapter: resourceIdentifier(value.adapter), required: value.required !== false,
      dependsOn: Array.isArray(value.dependsOn) ? value.dependsOn.map(resourceIdentifier) : [], ...(description ? { description } : {}),
    };
  });
}

// A dependency is always another resource of this business. Restore order is
// derived from the graph, never from executable commands or imported paths.
function order<T extends ExternalResourceDeclaration>(resources: T[]): T[] {
  const byId = new Map(resources.map((resource) => [resource.id, resource]));
  if (byId.size !== resources.length) throw new Error("duplicate business data resource");
  const visiting = new Set<string>();
  const done = new Set<string>();
  const result: T[] = [];
  function visit(resource: T): void {
    if (done.has(resource.id)) return;
    if (visiting.has(resource.id)) throw new Error("business data resource dependencies form a cycle");
    if (new Set(resource.dependsOn).size !== resource.dependsOn.length) throw new Error("duplicate business data resource dependency");
    visiting.add(resource.id);
    for (const dependency of resource.dependsOn) {
      const candidate = byId.get(dependency);
      if (!candidate) throw new Error("missing business data resource dependency");
      visit(candidate);
    }
    visiting.delete(resource.id);
    done.add(resource.id);
    result.push(resource);
  }
  for (const resource of resources) visit(resource);
  return result;
}

export function validateExternalResources(value: unknown): ExternalResource[] {
  if (value === undefined) return [];
  const specs = declarations(value);
  return order(specs.map((spec, index) => {
    const row = (value as ResourceObject[])[index];
    if (Object.keys(row).some((key) => !resourceFields.has(key))
      || !Array.isArray(row.files) || !sensitivities.has(row.sensitivity as ResourceSensitivity)) throw new Error("invalid portable business data resource");
    const review = resourceObject(row.review);
    if (!review || Object.keys(review).some((key) => !reviewFields.has(key))
      || typeof review.policyVersion !== "string" || !digest.test(String(review.digest)) || !digest.test(String(review.decisionDigest))
      || !Number.isSafeInteger(review.records) || !Number.isSafeInteger(review.redacted)
      || Number(review.records) < Number(review.redacted) || Number(review.redacted) < 0) throw new Error("invalid business data resource review");
    const { review: _review, ...content } = row;
    const { digest: reviewDigest, ...decision } = review;
    if (reviewDigest !== hash({ content, decision })) throw new Error("business data resource review digest does not match");
    if (row.status === "omitted" && row.files.length === 0) {
      if (row.description !== undefined || row.version !== undefined || row.snapshotAt !== undefined
        || !omissionReasons.has(String(review.reason)) || row.sensitivity !== (review.reason === "sensitive" ? "sensitive" : "unknown")) {
        throw new Error("omitted business data resource contains unavailable data");
      }
      return row as ExternalResource;
    }
    if (row.status !== "included" || row.files.length === 0 || typeof row.version !== "string"
      || typeof row.snapshotAt !== "string" || !Number.isFinite(Date.parse(row.snapshotAt))
      || review.reason !== undefined || row.sensitivity === "unknown") throw new Error("invalid included business data resource");
    const keys = new Set<string>();
    for (const file of row.files) {
      const key = resourceFileKey(file?.key).toLowerCase();
      if (keys.has(key) || Object.keys(file).length !== 4 || typeof file.ref !== "string" || !digestRef.test(file.ref)
        || !Number.isSafeInteger(file.size) || file.size < 0 || !sensitivities.has(file.sensitivity)) throw new Error("invalid portable business data resource file");
      if (row.sensitivity === "non-sensitive" && file.sensitivity !== "non-sensitive") throw new Error("non-sensitive resource contains a sensitive or unknown file");
      keys.add(key);
    }
    return row as ExternalResource;
  }));
}

async function hostConfiguration(context: Pick<ResourceContext, "env">): Promise<ResourceObject> {
  const path = (context.env ?? process.env).MAO_BUSINESS_RESOURCE_CONFIG;
  if (!path) return {};
  const config = resourceObject(JSON.parse(await readFile(path, "utf8")));
  if (config?.format !== "mao.business-resource-config/1" || !resourceObject(config.bindings)) throw new Error("invalid host business data resource configuration");
  return config;
}

async function configuration(context: ResourceContext, systemId: string): Promise<ResourceObject> {
  const config = await hostConfiguration(context);
  if (!config.bindings) return {};
  const bound = resourceObject(config.bindings)!;
  return Object.hasOwn(bound, systemId) ? resourceObject(bound[systemId]) ?? {} : {};
}

async function registryDeclarations(document: ResourceObject, blob: BlobProvider): Promise<ExternalResourceDeclaration[]> {
  const system = resourceObject(document.system);
  const metadata = resourceObject(system?.metadata);
  const local = declarations(metadata?.businessResources);
  const reference = resourceObject(resourceObject(document.registry)?.files)?.["business-resources.json"];
  if (reference === undefined) return local;
  if (typeof reference !== "string" || !digestRef.test(reference)) throw new Error("invalid Registry business data resource declaration reference");
  const meta = await blob.head(reference.slice(6));
  if (!meta || meta.size > 1024 * 1024) throw new Error("invalid Registry business data resource declaration size");
  const bytes = await blob.get(reference.slice(6));
  if (digestBytes(bytes) !== reference.slice(6)) throw new Error("Registry business data resource declaration checksum differs");
  const registry = resourceObject(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
  const lines = resourceObject(registry?.lines);
  const line = resourceObject(metadata?.kernel)?.line;
  if (registry?.format !== "mao.business-resource-registry/1" || !lines || typeof line !== "string") throw new Error("invalid Registry business data resource declarations");
  const lineId = line.replace(/^Line:/i, "");
  const registered = declarations(Object.hasOwn(lines, lineId) ? lines[lineId] : undefined);
  if (local.length && registered.length && canonicalJson(order(local)) !== canonicalJson(order(registered))) throw new Error("business data resource declarations differ from Registry");
  return registered.length ? registered : local;
}

function barrierArguments(raw: unknown): string[] {
  if (!Array.isArray(raw) || !raw.length || raw.some((value) => typeof value !== "string" || !value || value.includes("\0"))) {
    throw new Error("invalid business archive write barrier command");
  }
  return raw;
}

async function barrierCommand(args: string[], root: string): Promise<void> {
  const process = Bun.spawn(args, { cwd: root, stdout: "ignore", stderr: "ignore", timeout: 120_000 });
  if (await process.exited !== 0) throw new Error("business archive write barrier command failed");
}

/** The host owns the drain and resume hooks and supplies executable argv. */
export async function withExternalArchiveCut<T>(
  systemId: string, context: Pick<ResourceContext, "env" | "root">, work: (cutSystemId?: string) => Promise<T>,
  machineResources: readonly string[],
): Promise<T> {
  const config = await hostConfiguration(context);
  const barriers = resourceObject(config.barriers);
  const spec = barriers && Object.hasOwn(barriers, systemId) ? resourceObject(barriers[systemId]) : undefined;
  return withMachinePostgresCut(context.root, systemId, machineResources, async () => {
    if (!spec) return work();
    const acquire = barrierArguments(spec.acquire);
    const release = barrierArguments(spec.release);
    try {
      await barrierCommand(acquire, context.root);
      return await work(systemId);
    } finally { await barrierCommand(release, context.root); }
  });
}

function includesOriginalData(selection: ResourceCaptureContext["includeSensitive"], id: string) {
  return selection === true || selectedArchiveResource(Array.isArray(selection) ? selection : undefined, "external/" + id);
}

export async function planMachinePostgresArchive(
  context: Pick<ResourceCaptureContext, "root" | "store" | "blob" | "env">, systemId: string,
  selection: ResourceCaptureContext["includeSensitive"], installation?: InstalledResourceBindings,
) {
  const runtime = await machinePostgresDeclarations(context.store.db, systemId);
  const candidates = new Map([...installation?.resources.filter(item => item.adapter === managedMachinePostgresAdapter) ?? [], ...runtime]
    .map(item => [item.id, item]));
  if (!candidates.size) return [];
  const current = await configuration(context, systemId);
  const original = installation ? await configuration(context, installation.sourceSystemId) : {};
  const env = context.env ?? process.env;
  return [...candidates.values()].filter(spec => {
    const previous = installation?.results.find(result => result.id === spec.id);
    if (spec.adapter === managedMachinePostgresAdapter) {
      return previous?.status !== "needs_binding" && includesOriginalData(selection, spec.id) && env.MAO_MACHINE_POSTGRES_ARCHIVE_KEY
        && (previous?.adopted || (env.MAO_MACHINE_POSTGRES_ADMIN_DSN && env.MAO_MACHINE_POSTGRES_KEY));
    }
    const source = sourceBinding(current, original, spec, postgresResource, previous);
    return source && (!nativePostgresScope(source) || includesOriginalData(selection, spec.id));
  }).map(item => item.id);
}

function binding(config: ResourceObject, spec: ExternalResourceDeclaration, direction: "source" | "target"): ResourceObject | undefined {
  const match = Object.hasOwn(config, spec.id) ? resourceObject(config[spec.id]) : undefined;
  if (match && match.adapter !== spec.adapter) throw new Error("business data resource adapter does not match the host binding");
  return resourceObject(match?.[direction]);
}

function sourceBinding(
  config: ResourceObject, original: ResourceObject, spec: ExternalResourceDeclaration,
  adapter: ExternalResourceAdapter | undefined, installed: ResourceRestoreResult | undefined,
): ResourceObject | undefined {
  const explicit = binding(config, spec, "source");
  if (explicit || installed?.status !== "restored" || !installed.bindingDigest || !adapter) return explicit;
  const target = binding(original, spec, "target");
  if (!target || hash(target) !== installed.bindingDigest) return;
  return adapter.captureBinding ? adapter.captureBinding(target) : target;
}

function installedDeclarations(resources: readonly ExternalResource[], live: ExternalResourceDeclaration[]): ExternalResourceDeclaration[] {
  const specs = new Map<string, ExternalResourceDeclaration>(resources.map(({ id, adapter, required, dependsOn, description }) =>
    [id, { id, adapter, required, dependsOn, ...(description ? { description } : {}) }]));
  for (const spec of live) {
    const previous = specs.get(spec.id);
    if (previous && previous.adapter !== spec.adapter) throw new Error("installed business data resource adapter changed");
    specs.set(spec.id, spec);
  }
  return order([...specs.values()]);
}

async function configuredAdapter(context: ResourceContext, name: string): Promise<ExternalResourceAdapter | undefined> {
  const builtin = context.adapters?.get(name) ?? builtInAdapter(name);
  if (builtin) return builtin;
  const trusted = resourceObject((await hostConfiguration(context)).adapterModules);
  if (!trusted || !Object.hasOwn(trusted, name)) return;
  const modulePath = trusted[name];
  if (typeof modulePath !== "string" || !isAbsolute(modulePath)) throw new Error("business data resource module path must be local and absolute");
  const module = await import(pathToFileURL(modulePath).href);
  if (!isExternalAdapter(module.default)) throw new Error("business data resource module has an invalid adapter");
  return module.default;
}

function isExternalAdapter(value: unknown): value is ExternalResourceAdapter {
  const adapter = resourceObject(value);
  return Boolean(adapter && typeof adapter.version === "string" && typeof adapter.capture === "function" && typeof adapter.restore === "function"
    && (adapter.verifyBinding === undefined || typeof adapter.verifyBinding === "function")
    && (adapter.captureBinding === undefined || typeof adapter.captureBinding === "function"));
}

async function withResourceDirectory<T>(work: (directory: string) => Promise<T>): Promise<T> {
  const parent = resolve(tmpdir());
  const directory = mkdtempSync(join(parent, "mao-resource-"));
  try { return await work(directory); }
  finally {
    if (dirname(resolve(directory)) === parent) await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 });
  }
}

function credentialValues(config: ResourceObject, env: NodeJS.ProcessEnv): string[] {
  const connection = inlineResourceConnection(config);
  const values: string[] = connection ? [connection.dsn, decodeURIComponent(new URL(connection.dsn).password)] : [];
  if (connection?.signingKey) values.push(connection.signingKey);
  for (const [key, name] of Object.entries(config)) {
    if (!/^(?:dsn|password|token|key|secret|signingKey)Env$/i.test(key) || typeof name !== "string") continue;
    const value = env[name];
    if (!value) continue;
    values.push(value);
    if (key === "dsnEnv") {
      try {
        const password = new URL(value).password;
        if (password) values.push(decodeURIComponent(password));
      } catch { /* Invalid DSNs are reported by the adapter. */ }
    }
  }
  return values;
}

export async function captureExternalResources(document: ResourceObject, context: ResourceCaptureContext): Promise<void> {
  const system = resourceObject(document.system);
  const installation = context.installation;
  const systemId = resourceIdentifier(system?.id);
  const runtimeResources = await machinePostgresDeclarations(context.store.db, systemId);
  const runtimeResourceIds = new Set(runtimeResources.map(({ id }) => id));
  const specs = installedDeclarations(installation?.resources ?? [], await registryDeclarations(document, context.blob));
  const known = new Map(specs.map(({ id, adapter }) => [id, adapter]));
  for (const resource of runtimeResources) {
    if (known.has(resource.id) && known.get(resource.id) !== resource.adapter) throw new Error("Machine PostgreSQL resource adapter conflicts with an existing declaration");
    if (!known.has(resource.id)) specs.push(resource);
  }
  if (!specs.length) return;
  const config = await configuration(context, systemId);
  const original = installation ? await configuration(context, installation.sourceSystemId) : {};
  const installed = new Map(installation?.results.map((result) => [result.id, result]));
  const boundResources = await Promise.all(specs.map(async (spec) => {
    const adapter = await configuredAdapter(context, spec.adapter);
    const managed = spec.adapter === managedMachinePostgresAdapter;
    const previous = installed.get(spec.id);
    const includeSensitive = includesOriginalData(context.includeSensitive, spec.id);
    const adopted = managed && includeSensitive && previous?.adopted && installation
      ? await adoptedMachinePostgresSettings(context, installation.sourceSystemId, spec.id, previous.bindingDigest) : undefined;
    const source = managed
      ? adopted?.settings ?? (previous?.adopted || previous?.status === "needs_binding" || !includeSensitive ? undefined : await managedMachinePostgresSettings(context,
        previous && installation ? installation.sourceSystemId : systemId, spec.id, previous && installation?.installationId,
        { readOnly: true, expectedBinding: previous?.bindingDigest }).catch(() => undefined))
      : sourceBinding(config, original, spec, adapter, previous);
    const captures = source && !(spec.adapter === "postgresql" && nativePostgresScope(source) && !includeSensitive);
    return { spec, adapter, source: captures ? source : undefined, managed, adopted, includeSensitive };
  }));
  const available = boundResources.filter(({ source }) => source !== undefined);
  const requiresCut = available.length > 1 && available.some(({ managed }) => !managed);
  const resources: ExternalResource[] = [];
  const included = new Set<string>();
  const businessCredentials = new Set<string>();
  const originalData = context.mode === "composition";
  for (const project of originalData ? [] : await context.store.listProjects(systemId)) {
    for (const request of await context.store.listSecretRequests(project.id)) {
      if (request.status !== "available") continue;
      const value = await context.secret.get(request.vaultRef);
      if (value) businessCredentials.add(value);
    }
  }
  for (const { spec, adapter, source, managed, adopted, includeSensitive } of boundResources) {
    context.signal?.throwIfAborted();
    const id = "external/" + spec.id;
    const secrets = originalData ? [] : [...businessCredentials, ...(source ? credentialValues(source, context.env ?? process.env) : [])];
    const reviewHash = createHash("sha256");
    let records = 0;
    let redacted = 0;
    let policyVersion = originalData ? "mao.composition/1" : "mao.archive-review/1";
    let reason: ArchiveReviewReason | undefined;
    const review: ReviewRecord = async (record, canRedact) => {
      if (originalData) {
        context.signal?.throwIfAborted();
        records++;
        reviewHash.update("included\n");
        return record;
      }
      const serialized = canonicalJson(record);
      if (secrets.some((secret) => serialized.includes(secret) || serialized.includes(JSON.stringify(secret).slice(1, -1)))) {
        reason = "sensitive";
        return undefined;
      }
      const { value, receipt } = await reviewArchiveValue(context, {
        systemId, resourceId: id + "/" + String(records + 1), value: record, includeSensitive, canRedact, signal: context.signal,
      });
      records += 1;
      if (receipt.decision === "redact") redacted += 1;
      reviewHash.update(canonicalJson(receipt) + "\n");
      policyVersion = receipt.policyVersion;
      reason ??= receipt.reason;
      return value;
    };
    let portable: ExternalResource | undefined;
    if (spec.dependsOn.some((dependency) => !included.has(dependency))) reason = "dependency_omitted";
    else if (requiresCut && context.cutSystemId !== systemId) reason = "unavailable";
    else if (!source || !adapter) reason = managed && !includeSensitive ? "uninspectable" : "unconfigured";
    else if (context.machineCut && (managed || runtimeResourceIds.has(spec.id)) && !context.machineCut.has(spec.id)) reason = "unavailable";
    else {
      portable = await withResourceDirectory(async (directory) => {
        try {
          const connection = managed ? inlineResourceConnection(source) : undefined;
          if (connection && includeSensitive) {
            if (!connection.signingKey) throw new Error("Machine PostgreSQL archive signing key is unavailable");
            await drainMachinePostgres(adopted?.runtimeDsn ?? connection.dsn);
          }
          if (!managed && runtimeResourceIds.has(spec.id)) await drainPreboundMachinePostgres(context, systemId, spec.id);
          if (spec.description && await review({ description: spec.description }, () => false) === undefined) return undefined;
          const parts = await adapter.capture(source, directory, review, includeSensitive, adapter === postgresResource ? context.substitutions : undefined);
          if (!parts?.length || (!includeSensitive && records === 0)) { reason ??= "uninspectable"; return undefined; }
          const sensitivity: ResourceSensitivity = includeSensitive ? "sensitive" : "non-sensitive";
          const keys = new Set<string>();
          const checks = [];
          for (const { key, path } of parts) {
            const normalized = resourceFileKey(key).toLowerCase();
            if (dirname(resolve(path)) !== resolve(directory) || keys.has(normalized)) throw new Error("adapter returned an invalid archive file");
            keys.add(normalized);
            checks.push({ key, path, ...await inspectPortableFile(path, secrets) });
          }
          const files: ResourceFile[] = [];
          for (const { key, path, digest, size } of checks) {
            if (await context.blob.putFile(path) !== digest) throw new Error("business data resource CAS verification failed");
            files.push({ key, ref: "cas://" + digest, size, sensitivity });
          }
          const content: Omit<ExternalResource, "review"> = { ...spec, status: "included", version: adapter.version, snapshotAt: context.store.timestamp(), files, sensitivity };
          const decision = { policyVersion, records, redacted, decisionDigest: "sha256:" + reviewHash.digest("hex") };
          return { ...content, review: { ...decision, digest: hash({ content, decision }) } };
        } catch (error) {
          context.signal?.throwIfAborted();
          if (includeSensitive) throw new Error("business data resource capture failed for " + spec.id, { cause: error });
          reason ??= "unavailable";
          return undefined;
        }
      });
    }
    if (portable) {
      included.add(spec.id);
      resources.push(portable);
    } else {
      if (includeSensitive && spec.required) throw new Error("required business data resource capture unavailable for " + spec.id);
      const { description: _description, ...safe } = spec;
      const content = { ...safe, status: "omitted" as const, files: [], sensitivity: reason === "sensitive" ? "sensitive" as const : "unknown" as const };
      const decision = { policyVersion, records, redacted, decisionDigest: "sha256:" + reviewHash.digest("hex"), reason: reason ?? "unavailable" as const };
      resources.push({ ...content, review: { ...decision, digest: hash({ content, decision }) } });
    }
  }
  document.externalResources = resources;
}

async function stageResourceFiles(resource: ExternalResource, blob: BlobProvider, directory: string) {
  const files = new Map<string, string>();
  for (const { key, ref, size } of resource.files) {
    const path = join(directory, key);
    await blob.getFile(ref.slice(6), path);
    const actual = await inspectPortableFile(path);
    if (actual.digest !== ref.slice(6) || actual.size !== size) throw new Error("business data resource archive file checksum differs");
    files.set(key, path);
  }
  return files;
}

export async function preflightMachinePostgresRestore(document: ResourceObject, context: ResourceContext) {
  const env = context.env ?? process.env;
  if (!env.MAO_MACHINE_POSTGRES_ADMIN_DSN || !env.MAO_MACHINE_POSTGRES_KEY || !env.MAO_MACHINE_POSTGRES_ARCHIVE_KEY) return;
  for (const resource of validateExternalResources(document.externalResources)) {
    if (resource.adapter !== managedMachinePostgresAdapter || resource.status !== "included" || resource.version !== postgresResource.version) continue;
    await withResourceDirectory(async directory => {
      const files = await stageResourceFiles(resource, context.blob, directory);
      await verifyMachinePostgresResources(files, resource, env.MAO_MACHINE_POSTGRES_ARCHIVE_KEY!);
    });
  }
}

function verifyMachinePostgresResources(files: ReadonlyMap<string, string>, resource: ExternalResource, signingKey: string) {
  const signed = { [resourceConnection]: { dsn: "", signingKey } };
  return verifyNativePostgresArchive(signed, "native-database", files, resource.files.find(item => item.key === "postgresql.dump")?.ref.slice(6));
}

export async function restoreExternalResources(document: ResourceObject, context: ResourceRestoreContext): Promise<ResourceRestoreResult[]> {
  const resources = validateExternalResources(document.externalResources);
  if (!resources.length) return [];
  const systemId = resourceIdentifier(resourceObject(document.system)?.id);
  const config = await configuration(context, systemId);
  const previouslyRestored = new Map(context.priorResults?.filter((result) => result.status === "restored" && result.bindingDigest)
    .map((result) => [result.id, result]));
  const restored = new Set<string>();
  const results: ResourceRestoreResult[] = [];
  for (const resource of resources) {
    const prior = previouslyRestored.get(resource.id);
    if (prior) {
      restored.add(resource.id);
      results.push(prior);
      continue;
    }
    const managed = resource.adapter === managedMachinePostgresAdapter;
    const env = context.env ?? process.env;
    const adapter = await configuredAdapter(context, resource.adapter);
    const markRestored = (bindingDigest: string, adopted?: true) => {
      restored.add(resource.id);
      results.push({ id: resource.id, required: resource.required, status: "restored", binding: resource.adapter + "://" + resource.id,
        bindingDigest, ...(adopted && { adopted }) });
    };
    const defer = () => results.push({ id: resource.id, required: resource.required, status: "needs_binding" });
    if (!adapter || resource.dependsOn.some((dependency) => !restored.has(dependency))) {
      defer();
      continue;
    }
    if (managed && resource.status === "omitted") {
      const adopted = context.allowExisting && await adoptedMachinePostgresSettings(context, systemId, resource.id);
      if (!adopted) { defer(); continue; }
      await verifyNativePostgres(adopted.settings, "native-database");
      await verifyMachinePostgresRuntime(adopted.runtimeDsn);
      markRestored(adopted.bindingDigest, true);
      continue;
    }
    if (managed && (!env.MAO_MACHINE_POSTGRES_ADMIN_DSN || !env.MAO_MACHINE_POSTGRES_KEY || !env.MAO_MACHINE_POSTGRES_ARCHIVE_KEY)) {
      results.push({ id: resource.id, required: resource.required, status: "needs_binding" });
      continue;
    }
    const target = managed ? undefined : binding(config, resource, "target");
    if (!managed && !target) {
      defer();
      continue;
    }
    if (resource.status === "omitted") {
      if (!context.allowExisting || target?.adoptExisting !== true || !adapter.verifyBinding) {
        defer();
        continue;
      }
      try { await adapter.verifyBinding(target); }
      catch (error) { throw new Error("business data resource binding verification failed for " + resource.id, { cause: error }); }
      markRestored(hash(target));
      continue;
    }
    if (resource.version !== adapter.version) {
      results.push({ id: resource.id, required: resource.required, status: "needs_binding" });
      continue;
    }
    // Archive identity is stable across command retries. A different snapshot
    // cannot claim a target partially restored by this snapshot.
    const restoreKey = digestBytes(new TextEncoder().encode(canonicalJson({
      systemId, id: resource.id, version: resource.version, files: resource.files, installationId: context.installationId,
    })));
    const bindingDigest = await withResourceDirectory(async directory => {
      const files = await stageResourceFiles(resource, context.blob, directory);
      if (managed) {
        const manifest = await verifyMachinePostgresResources(files, resource, env.MAO_MACHINE_POSTGRES_ARCHIVE_KEY!);
        try { resolveNativePostgresCredentials(manifest, context.substitutions ?? []); }
        catch (error) { if (error instanceof MissingNativePostgresCredentials) return; throw error; }
      }
      const settings = managed ? await managedMachinePostgresSettings(context, systemId, resource.id, context.installationId,
        { beforeCreate: context.beforeManagedCreate }) : target;
      if (!settings) return;
      try { await adapter.restore(settings, files, restoreKey, adapter === postgresResource ? context.substitutions : undefined); }
      catch (error) {
        if (error instanceof MissingNativePostgresCredentials) return;
        throw new Error("business data resource restore failed for " + resource.id, { cause: error });
      }
      return managed ? managedMachinePostgresDigest(settings) : hash(settings);
    });
    if (bindingDigest) markRestored(bindingDigest);
    else defer();
  }
  return results;
}

export function resumeExternalBindings(document: ResourceObject, context: ResourceRestoreContext): Promise<ResourceRestoreResult[]> {
  return restoreExternalResources(document, { ...context, allowExisting: true });
}
