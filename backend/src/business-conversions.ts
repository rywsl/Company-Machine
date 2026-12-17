import { createHash } from "node:crypto";

export function businessConversionIdentity(businessSystemId: string, kind: string, summary: string, inputs: string, outputs: string): string {
  return createHash("sha256").update(JSON.stringify([businessSystemId, kind, summary, inputs, outputs])).digest("hex");
}

// A partially migrated database can already have the unique index: SQLite
// permits multiple NULLs. On a current database the NULL check uses that index.
export const sqliteConversionsNeedUpgrade = `
  SELECT 1 WHERE NOT EXISTS (
    SELECT 1 FROM sqlite_schema WHERE type='index' AND name='business_conversions_identity'
  ) OR EXISTS (SELECT 1 FROM business_conversions WHERE identity_digest IS NULL)
`;

export const conversionRowsById = `
  SELECT id,business_system_id,kind,summary,inputs,outputs,identity_digest FROM business_conversions ORDER BY id
`;
export const uniqueConversionIndex = "CREATE UNIQUE INDEX IF NOT EXISTS business_conversions_identity ON business_conversions(identity_digest)";

export type ConversionIdentityRow = {
  id: string; business_system_id: string; kind: string; summary: string;
  inputs: string; outputs: string; identity_digest: string | null;
};

// The database orders IDs using its own collation. Delete all later copies
// before filling a surviving NULL, since a later copy may own its digest.
export function planConversionUpgrade(rowsById: ConversionIdentityRow[]) {
  const seen = new Set<string>();
  const duplicates: string[] = [];
  const updates: { id: string; digest: string }[] = [];
  for (const row of rowsById) {
    const digest = businessConversionIdentity(row.business_system_id, row.kind, row.summary, row.inputs, row.outputs);
    if (seen.has(digest)) {
      duplicates.push(row.id);
      continue;
    }
    seen.add(digest);
    if (digest !== row.identity_digest) updates.push({ id: row.id, digest });
  }
  return { duplicates, updates };
}
