import { canonicalBytes, canonicalJson, digestBytes } from "./legacy/foundation";
import { insertIgnore } from "./sql";
import type { AsyncStateDatabase } from "./state-database";

export function archiveIdentity(manifest: unknown) {
  return digestBytes(canonicalBytes(manifest));
}

export async function importedArchive<T>(database: AsyncStateDatabase, installation: string, digest: string): Promise<T | undefined> {
  const row = await database.query<{manifest_digest: string; result: string}>("SELECT manifest_digest,result FROM archive_import_receipts WHERE installation_id=?").get(installation);
  if (!row) return;
  if (row.manifest_digest !== digest || row.result === "null") throw new Error("archive installation identity conflict");
  return JSON.parse(row.result) as T;
}

/** Installation recovery must also recognize systems hidden from the normal listing. */
export async function findBusinessArchiveInstallation(database: AsyncStateDatabase, installation: string,
  kind?: "packageInstallationId" | "bundleInstallationId",
): Promise<{ id: string; name: string } | undefined> {
  const rows = await database.query<{ id: string; name: string; metadata: string }>(
    "SELECT id,name,metadata FROM business_systems WHERE metadata LIKE ?",
  ).all(`%${installation}%`);
  for (const { id, name, metadata } of rows) {
    try {
      const fields = JSON.parse(metadata);
      const matches = kind ? fields?.[kind] === installation
        : fields?.bundleInstallationId === installation || fields?.packageInstallationId === installation;
      if (matches) return { id, name };
    } catch { /* Metadata from an unrelated row does not identify this installation. */ }
  }
}

/** Commit the result and installation identity with all imported system records. */
export async function installArchiveOnce<T>(transaction: AsyncStateDatabase, installation: string, digest: string, install: () => Promise<T>): Promise<T> {
  const claimed = await transaction.query(insertIgnore(transaction.dialect ?? "sqlite", "archive_import_receipts", ["installation_id","manifest_digest","result"], ["installation_id"]))
    .run(installation, digest, "null");
  if (!claimed.changes) {
    const prior = await importedArchive<T>(transaction, installation, digest);
    if (prior === undefined) throw new Error("archive installation claim was lost");
    return prior;
  }
  const result = await install();
  await transaction.query("UPDATE archive_import_receipts SET result=? WHERE installation_id=? AND manifest_digest=?").run(canonicalJson(result), installation, digest);
  return result;
}
