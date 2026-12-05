import type { AsyncBusinessStore } from "./async-db";
import type { AsyncStateDatabase } from "./state-database";
import type { BlobProvider, SecretProvider } from "./providers";
import { captureExternalResources, withExternalArchiveCut, restoreExternalResources, resumeExternalBindings, validateExternalResources, type InstalledResourceBindings, type ResourceRestoreResult } from "./external-archive";
import { missingArchiveReviewResources, reviewPortableArchiveDocument, selectedArchiveResource, validateArchiveReviewDocument, type ArchiveReviewContext, type ArchiveDocumentOptions } from "./archive-review";
import { canonicalJson } from "./legacy/foundation";
import { MachineDevelopment, machineIdentifier, machineObject } from "./machine-development";
import { validateMachineDevelopmentArchive } from "./machine-development-archive";

type Json = Record<string, unknown>;
type Capture = ArchiveReviewContext & { blob: BlobProvider };
type Restore = { store: AsyncBusinessStore; root: string; blob: BlobProvider; secret?: SecretProvider };
type InstallationRow = { installation_id: string; source_system_id: string; resources: string; results: string };

export type ArchiveInstallation = {
  installationId: string; sourceSystemId: string; resources: ReturnType<typeof validateExternalResources>; results: ResourceRestoreResult[];
  reviewOmissions: string[];
};

export async function withArchiveCuts<T>(ids: readonly string[], context: { root: string }, work: (cuts: ReadonlySet<string>) => Promise<T>): Promise<T> {
  const members = [...new Set(ids)].sort();
  const cuts = new Set<string>();
  const next = (index: number): Promise<T> => index === members.length ? work(cuts)
    : withExternalArchiveCut(members[index], context, async acquired => {
      if (acquired) cuts.add(acquired);
      return next(index + 1);
    });
  return next(0);
}

export async function prepareArchiveDocument(document: Json, context: Capture, options: ArchiveDocumentOptions & { cutSystemId?: string } = {}): Promise<Json> {
  const source: Json = JSON.parse(JSON.stringify(document));
  delete source.archiveReview;
  delete source.externalResources;
  const systemId = String((source.system as Json)?.id);
  const scope = "system/" + encodeURIComponent(systemId);
  const prefix = scope + "/";
  const includeSensitive = options.includeSensitive?.flatMap(item => {
    if (item === scope) return ["*"];
    if (item.startsWith(prefix)) return [item.slice(prefix.length)];
    return item.startsWith("system/") ? [] : [item];
  });
  const selection = { ...options, includeSensitive };
  if (selectedArchiveResource(selection.includeSensitive, "platform/continuity", systemId)) {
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
  const reviewed = await reviewPortableArchiveDocument(source, context, selection);
  if (source.externalResources !== undefined) reviewed.externalResources = validateExternalResources(source.externalResources);
  validateArchivePayload(reviewed);
  return reviewed;
}

export function validateArchivePayload(document: Json) {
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
  const installations: ArchiveInstallation[] = [];
  for (const doc of documents) {
    const resources = validateExternalResources(doc.externalResources);
    const results = resources.length ? await restoreExternalResources(doc, { ...context, installationId }) : [];
    installations.push({ installationId, sourceSystemId: String((doc.system as Json).id), resources, results, reviewOmissions: missingArchiveReviewResources(doc) });
  }
  return installations;
}

export async function recordArchiveInstallation(db: AsyncStateDatabase, id: string, installation?: ArchiveInstallation) {
  if (!installation?.resources.length) return;
  await db.query("INSERT INTO archive_resource_installations(business_system_id,installation_id,source_system_id,resources,results) VALUES (?,?,?,?,?)")
    .run(id, installation.installationId, installation.sourceSystemId, canonicalJson(installation.resources), canonicalJson(installation.results));
}

export async function missingArchiveBindings(store: AsyncBusinessStore, id: string): Promise<string[]> {
  const [system, row] = await Promise.all([
    store.getBusinessSystem(id),
    store.db.query<{ results: string }>("SELECT results FROM archive_resource_installations WHERE business_system_id=?").get(id),
  ]);
  const omitted = system?.metadata.archiveReviewMissing;
  const missing = Array.isArray(omitted) ? omitted.filter((resource): resource is string => typeof resource === "string") : [];
  const external = row ? (JSON.parse(row.results) as ResourceRestoreResult[]).filter(item => item.required && item.status === "needs_binding").map(item => item.id) : [];
  return [...missing, ...external];
}

export async function rebindArchiveResources(id: string, context: Restore) {
  const row = await archiveInstallationRow(context.store, id);
  if (!row) throw new Error("installed archive has no external resources");
  const prior = installedResourceBindings(row);
  const doc = { system: { id: prior.sourceSystemId }, externalResources: prior.resources };
  const results = await resumeExternalBindings(doc, { ...context, installationId: row.installation_id, priorResults: prior.results });
  await context.store.db.query("UPDATE archive_resource_installations SET results=? WHERE business_system_id=? AND installation_id=?")
    .run(canonicalJson(results), id, row.installation_id);
  return results;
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
    results: JSON.parse(row.results) as ResourceRestoreResult[],
  };
}
