import type { AsyncBusinessStore } from "./async-db";
import type { AsyncStateDatabase } from "./state-database";
import type { BlobProvider, SecretProvider } from "./providers";
import { captureExternalResources, withExternalArchiveCut, restoreExternalResources, resumeExternalBindings, validateExternalResources, type ResourceRestoreResult } from "./external-archive";
import { reviewPortableArchiveDocument, validateArchiveReviewDocument, type ArchiveReviewContext, type ArchiveDocumentOptions } from "./archive-review";
import { canonicalJson } from "./legacy/foundation";

type Json = Record<string, unknown>;
type Capture = ArchiveReviewContext & { blob: BlobProvider };
type Restore = { store: AsyncBusinessStore; root: string; blob: BlobProvider; secret?: SecretProvider };

export type ArchiveInstallation = {
  installationId: string; sourceSystemId: string; resources: ReturnType<typeof validateExternalResources>; results: ResourceRestoreResult[];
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
  const prefix = "system/" + encodeURIComponent(systemId) + "/";
  const includeSensitive = options.includeSensitive?.flatMap(item => item.startsWith(prefix) ? [item.slice(prefix.length)] : item.startsWith("system/") ? [] : [item]);
  const selection = { ...options, includeSensitive };
  await captureExternalResources(source, { ...context, ...selection });
  const reviewed = await reviewPortableArchiveDocument(source, context, selection);
  if (source.externalResources !== undefined) reviewed.externalResources = validateExternalResources(source.externalResources);
  validateArchivePayload(reviewed);
  return reviewed;
}

export function validateArchivePayload(document: Json) {
  if (document.archiveReview !== undefined && !validateArchiveReviewDocument(document)) throw new Error("archive review does not match contents");
  validateExternalResources(document.externalResources);
}

export async function prepareArchiveRestore(documents: readonly Json[], context: Restore, installationId: string): Promise<ArchiveInstallation[]> {
  for (const doc of documents) validateArchivePayload(doc);
  const installations: ArchiveInstallation[] = [];
  for (const doc of documents) {
    const resources = validateExternalResources(doc.externalResources);
    const results = resources.length ? await restoreExternalResources(doc, { ...context, installationId }) : [];
    installations.push({ installationId, sourceSystemId: String((doc.system as Json).id), resources, results });
  }
  return installations;
}

export async function recordArchiveInstallation(db: AsyncStateDatabase, id: string, installation?: ArchiveInstallation) {
  if (!installation?.resources.length) return;
  await db.query("INSERT INTO archive_resource_installations(business_system_id,installation_id,source_system_id,resources,results) VALUES (?,?,?,?,?)")
    .run(id, installation.installationId, installation.sourceSystemId, canonicalJson(installation.resources), canonicalJson(installation.results));
}

export async function missingArchiveBindings(store: AsyncBusinessStore, id: string): Promise<string[]> {
  const row = await store.db.query<{ results: string }>("SELECT results FROM archive_resource_installations WHERE business_system_id=?").get(id);
  return row ? (JSON.parse(row.results) as ResourceRestoreResult[]).filter(item => item.required && item.status === "needs_binding").map(item => item.id) : [];
}

export async function rebindArchiveResources(id: string, context: Restore) {
  const row = await context.store.db.query<{ installation_id: string; source_system_id: string; resources: string }>(
    "SELECT installation_id,source_system_id,resources FROM archive_resource_installations WHERE business_system_id=?").get(id);
  if (!row) throw new Error("installed archive has no external resources");
  const doc = { system: { id: row.source_system_id }, externalResources: JSON.parse(row.resources) };
  const results = await resumeExternalBindings(doc, { ...context, installationId: row.installation_id });
  await context.store.db.query("UPDATE archive_resource_installations SET results=? WHERE business_system_id=? AND installation_id=?")
    .run(canonicalJson(results), id, row.installation_id);
  return results;
}
