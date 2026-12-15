import type { Receipt } from "./legacy/connectors";
import { receiptIdentityDigest } from "./legacy/connectors";
import { canonicalJson } from "./legacy/foundation";
import { asyncTableColumns, type AsyncStateDatabase } from "./state-database";
import { sanitizePortableValue } from "./portable-sanitizer";

export const archivePublicationSchema = `CREATE TABLE IF NOT EXISTS archive_publication_receipts (
  business_system_id VARCHAR(192) NOT NULL, identity_digest VARCHAR(64) NOT NULL, receipt TEXT NOT NULL,
  PRIMARY KEY (business_system_id,identity_digest)
);`;

// Ownership follows the persisted Registry run binding, never a station name shared by several businesses.
export async function capturePublications(db: AsyncStateDatabase, systemId: string, secrets: readonly string[] | null) {
  const archived = await db.query<{receipt: string}>("SELECT receipt FROM archive_publication_receipts WHERE business_system_id=? ORDER BY identity_digest").all(systemId);
  const result = archived.map(row => JSON.parse(row.receipt) as Receipt);
  if ((await asyncTableColumns(db, "async_business_registry_runs")).size && (await asyncTableColumns(db, "receipts")).size) {
    const rows = await db.query(`SELECT p.* FROM receipts p JOIN async_business_registry_runs binding ON binding.legacy_run_id=p.run_id
      JOIN business_runs b ON b.id=binding.business_run_id WHERE b.business_system_id=? AND p.status!='void' ORDER BY p.id`).all(systemId);
    for (const row of rows) {
      if (row.status !== "verified") throw new Error("business publication requires reconciliation before archiving");
      const { idempotency_digest: _identity, ...receipt } = row;
      result.push({ ...receipt, inputs: JSON.parse(row.inputs), locator: JSON.parse(row.locator), items: JSON.parse(row.items) } as Receipt);
    }
  }
  return secrets === null ? result : sanitizePortableValue(result, secrets);
}

export async function restorePublications(db: AsyncStateDatabase, id: string, value: unknown) {
  if (value === undefined) return;
  if (!Array.isArray(value)) throw new Error("invalid archive publication receipts");
  for (const r of value) {
    if (!r || typeof r.id !== "string" || typeof r.station !== "string" || typeof r.station_name !== "string"
      || r.station.replace(/^Station:/,"").replace(/@[^@]+$/,"") !== r.station_name || r.status !== "verified"
      || typeof r.idempotency_key !== "string" || !r.idempotency_key || !r.locator || Array.isArray(r.locator)
      || typeof r.locator !== "object" || !Array.isArray(r.items)) throw new Error("invalid archive publication receipt");
    await db.query("INSERT INTO archive_publication_receipts(business_system_id,identity_digest,receipt) VALUES (?,?,?)")
      .run(id, receiptIdentityDigest(r.station_name, r.idempotency_key), canonicalJson(r));
  }
}

/** A recovered receipt suppresses the external effect only for the installation which owns the new run. */
export async function recoveredPublication(db: AsyncStateDatabase, runId: string, identity: string): Promise<Receipt | undefined> {
  if (!(await asyncTableColumns(db, "async_business_registry_runs")).size || !(await asyncTableColumns(db, "archive_publication_receipts")).size) return;
  const row = await db.query<{receipt: string}>(`SELECT p.receipt FROM archive_publication_receipts p JOIN business_runs b ON b.business_system_id=p.business_system_id
    JOIN async_business_registry_runs binding ON binding.business_run_id=b.id WHERE binding.legacy_run_id=? AND p.identity_digest=?`).get(runId, identity);
  return row ? JSON.parse(row.receipt) as Receipt : undefined;
}
