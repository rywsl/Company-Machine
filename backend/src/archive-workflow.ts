import { managedMachinePostgresDigest } from "./machine-postgres";
import { validatePortableReviewers } from "./portable-reviewers";
import { withManagedArchiveInstallation } from "./archive-postgres-install";
import type { AsyncBusinessStore } from "./async-db";
import type { AsyncStateDatabase } from "./state-database";
import type { BlobProvider, SecretProvider } from "./providers";
import { captureExternalResources, planMachinePostgresArchive, preflightMachinePostgresRestore, withExternalArchiveCut, restoreExternalResources, resumeExternalBindings, validateExternalResources, type InstalledResourceBindings, type ResourceRestoreResult } from "./external-archive";
import { missingArchiveReviewResources, reviewPortableArchiveDocument, selectedArchiveResource, validateArchiveReviewDocument, type ArchiveReviewContext, type ArchiveDocumentOptions } from "./archive-review";
import { canonicalJson } from "./legacy/foundation";
import { MachineDevelopment, machineIdentifier, machineObject } from "./machine-development";
import { validateMachineDevelopmentArchive } from "./machine-development-archive";
import type { Substitution } from "./archive-linked-credentials";
import { pendingNativeCredentialReferences, readArchiveResourceResults, resumeNativeCredentialSubstitutions, storeNativeCredentialReferences, type NativeCredentialReferences } from "./archive-native-credential-rebind";

type Json = Record<string, unknown>;
type Capture = ArchiveReviewContext & { blob: BlobProvider; substitutions?: readonly Substitution[] };
type Restore = { env?: NodeJS.ProcessEnv; substitutions?: readonly Substitution[]; beforeManagedCreate?: import("./machine-postgres").BeforeMachinePostgresCreate; store: AsyncBusinessStore; root: string; blob: BlobProvider; secret?: SecretProvider };
type InstallationRow = { installation_id: string; source_system_id: string; resources: string; results: string };

export type ArchiveInstallation = {
  installationId: string; sourceSystemId: string; resources: ReturnType<typeof validateExternalResources>; results: ResourceRestoreResult[];
  reviewOmissions: string[];
  nativeCredentialRefs?: NativeCredentialReferences;
};

export type ArchiveCaptureCut = { cutSystemId?: string; machineCut?: ReadonlySet<string> };

function archiveSelection(systemId: string, options: ArchiveDocumentOptions) {
  if (options.mode === "composition") return ["*"];
  const selection = options.includeSensitive;
  const scope = "system/" + encodeURIComponent(systemId);
  const prefix = scope + "/";
  return selection?.flatMap(item => {
    if (item === scope) return ["*"];
    if (item.startsWith(prefix)) return [item.slice(prefix.length)];
    return item.startsWith("system/") ? [] : [item];
  });
}

export async function withArchiveCuts<T>(
  ids: readonly string[], context: Pick<Capture, "root" | "store" | "blob">, options: ArchiveDocumentOptions,
  work: (cuts: ReadonlyMap<string, ArchiveCaptureCut>) => Promise<T>,
): Promise<T> {
  const members = [...new Set(ids)].sort();
  const plans = await Promise.all(members.map(async systemId => {
    const row = await archiveInstallationRow(context.store, systemId);
    const installed = row && installedResourceBindings(row);
    return planMachinePostgresArchive(context, systemId, archiveSelection(systemId, options), installed ?? undefined);
  }));
  const cuts = new Map<string, ArchiveCaptureCut>();
  const next = (index: number): Promise<T> => index === members.length ? work(cuts)
    : withExternalArchiveCut(members[index], context, async acquired => {
      cuts.set(members[index], { cutSystemId: acquired, machineCut: new Set(plans[index]) });
      return next(index + 1);
    }, plans[index]);
  return next(0);
}

export async function prepareArchiveDocument(document: Json, context: Capture, options: ArchiveDocumentOptions & ArchiveCaptureCut = {}): Promise<Json> {
  const source: Json = JSON.parse(JSON.stringify(document));
  delete source.archiveReview;
  delete source.externalResources;
  // A re-export must never carry forward an older unrestricted repository, even
  // if there are no longer any shareable commits in this factory.
  const continuity=machineObject(source.continuity);
  if(continuity)delete continuity.machineDevelopment;
  const systemId = String((source.system as Json)?.id);
  const selection = { ...options, includeSensitive: archiveSelection(systemId, options) };
  if (options.requireDefinitions || selectedArchiveResource(selection.includeSensitive, "platform/continuity", systemId)) {
    const development = new MachineDevelopment(context);
    const records = await development.list(systemId);
    const machineDevelopment = [];
    for (const { machineId } of records) {
      const archive = await development.archive(machineId, context.knownSecrets);
      if (archive) machineDevelopment.push({ machineId, ...archive });
    }
    if (machineDevelopment.length) source.continuity = { ...machineObject(source.continuity), machineDevelopment };
  }
  const row = await archiveInstallationRow(context.store, systemId);
  const installation = row ? installedResourceBindings(row) : undefined;
  await captureExternalResources(source, { ...context, ...selection, installation });
  if (options.mode === "composition") {
    validateArchivePayload(source);
    return source;
  }
  const reviewed = await reviewPortableArchiveDocument(source, context, selection);
  if (source.externalResources !== undefined) reviewed.externalResources = validateExternalResources(source.externalResources);
  validateArchivePayload(reviewed);
  return reviewed;
}

export function validateArchivePayload(document: Json) {
  validatePortableReviewers(document);
  if (document.archiveReview !== undefined && !validateArchiveReviewDocument(document)) throw new Error("archive review does not match contents");
  validateExternalResources(document.externalResources);
  const units = Array.isArray(document.units) ? document.units.flatMap(value => {
    const unit = machineObject(value);
    return unit?.kind === "machine" && machineIdentifier(unit.id) && !Object.hasOwn(machineObject(unit.metadata) ?? {}, "browserMachine")
      ? [{ id: unit.id, projectId: typeof unit.projectId === "string" ? unit.projectId : undefined }] : [];
  }) : [];
  validateMachineDevelopmentArchive(machineObject(document.continuity)?.machineDevelopment, units);
}

export async function prepareArchiveRestore(documents: readonly Json[], context: Restore, installationId: string): Promise<ArchiveInstallation[]> {
  for (const doc of documents) validateArchivePayload(doc);
  for (const doc of documents) await preflightMachinePostgresRestore(doc, context);
  const installations: ArchiveInstallation[] = [];
  for (const doc of documents) {
    const resources = validateExternalResources(doc.externalResources);
    const results = resources.length ? await restoreExternalResources(doc, { ...context, installationId }) : [];
    const nativeCredentialRefs = await pendingNativeCredentialReferences(resources, results, context.blob, context.substitutions);
    installations.push({ installationId, sourceSystemId: String((doc.system as Json).id), resources, results, reviewOmissions: missingArchiveReviewResources(doc),
      ...(nativeCredentialRefs.size && { nativeCredentialRefs }) });
  }
  return installations;
}

export async function installWithArchiveResources<T>(documents: readonly Json[], context: Restore, installationId: string,
  install: (installations: ArchiveInstallation[]) => Promise<T>): Promise<T> {
  const restore = async (beforeManagedCreate?: Restore["beforeManagedCreate"]) =>
    install(await prepareArchiveRestore(documents, { ...context, beforeManagedCreate }, installationId));
  const managed = documents.some(doc => validateExternalResources(doc.externalResources)
    .some(resource => resource.adapter === "machine-postgresql" && resource.status === "included"));
  return managed ? withManagedArchiveInstallation(context, installationId, restore) : restore();
}

export async function recordArchiveInstallation(db: AsyncStateDatabase, id: string, installation?: ArchiveInstallation) {
  if (!installation?.resources.length) return;
  await db.query("INSERT INTO archive_resource_installations(business_system_id,installation_id,source_system_id,resources,results) VALUES (?,?,?,?,?)")
    .run(id, installation.installationId, installation.sourceSystemId, canonicalJson(installation.resources),
      canonicalJson(storeNativeCredentialReferences(installation.results, installation.nativeCredentialRefs)));
  await commitAllocations(db, installation.installationId, installation.results);
}

async function commitAllocations(db: AsyncStateDatabase, installationId: string, results: ResourceRestoreResult[]) {
  // Transfer ownership in the same transaction that makes the business visible.
  const receipts = new Set(results.filter(r => r.status === "restored").map(r => r.bindingDigest));
  const allocated = await db.query<{database_name: string}>("SELECT database_name FROM archive_postgres_allocations WHERE installation_id=?").all(installationId);
  for (const { database_name: database } of allocated) {
    if (receipts.has(managedMachinePostgresDigest({ mode: "native-database", database }))) {
      await db.query("DELETE FROM archive_postgres_allocations WHERE installation_id=? AND database_name=?").run(installationId, database);
    }
  }
}

export async function missingArchiveBindings(store: AsyncBusinessStore, id: string): Promise<string[]> {
  const [system, row] = await Promise.all([
    store.getBusinessSystem(id),
    store.db.query<{ results: string }>("SELECT results FROM archive_resource_installations WHERE business_system_id=?").get(id),
  ]);
  const omitted = system?.metadata.archiveReviewMissing;
  const missing = Array.isArray(omitted) ? omitted.filter((resource): resource is string => typeof resource === "string") : [];
  const external = row ? readArchiveResourceResults(row.results).results.filter(item => item.required && item.status === "needs_binding").map(item => item.id) : [];
  return [...missing, ...external];
}

export async function rebindArchiveResources(id: string, context: Restore) {
  const row = await archiveInstallationRow(context.store, id);
  if (!row) throw new Error("installed archive has no external resources");
  const prior = installedResourceBindings(row);
  const doc = { system: { id: prior.sourceSystemId }, externalResources: prior.resources };
  const restore = async (beforeManagedCreate?: Restore["beforeManagedCreate"]) => {
    const current = await archiveInstallationRow(context.store, id);
    if (!current || current.installation_id !== row.installation_id) throw new Error("archive installation changed");
    const { results: priorResults, references } = readArchiveResourceResults(current.results);
    const substitutions = await resumeNativeCredentialSubstitutions(references, context.secret);
    const results = await resumeExternalBindings(doc, { ...context, substitutions, beforeManagedCreate, installationId: row.installation_id, priorResults });
    await context.store.transaction(async db => {
      await db.query("UPDATE archive_resource_installations SET results=? WHERE business_system_id=? AND installation_id=?")
        .run(canonicalJson(storeNativeCredentialReferences(results, references)), id, row.installation_id);
      await commitAllocations(db, row.installation_id, results);
    });
    return results;
  };
  return prior.resources.some(r => r.adapter === "machine-postgresql" && r.status === "included")
    ? withManagedArchiveInstallation(context, row.installation_id, restore) : restore();
}

function archiveInstallationRow(store: AsyncBusinessStore, id: string) {
  return store.db.query<InstallationRow>(
    "SELECT installation_id,source_system_id,resources,results FROM archive_resource_installations WHERE business_system_id=?").get(id);
}

function installedResourceBindings(row: InstallationRow): InstalledResourceBindings {
  return {
    installationId: row.installation_id,
    sourceSystemId: row.source_system_id,
    resources: validateExternalResources(JSON.parse(row.resources)),
    results: readArchiveResourceResults(row.results).results,
  };
}
