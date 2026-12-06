type Row = Record<string, unknown>;

/** Resolve record-to-record references used by material lineage, conversion I/O and portable metadata. */
export function archiveRecordLinks(records: readonly Row[], includeAliases = true) {
  const byReference = new Map<string, Set<string>>();
  for (const record of records) {
    if (typeof record.id !== "string") continue;
    for (const key of [record.id, includeAliases ? record.ref : undefined, "record://" + record.id, "artifact://" + record.id, "material://" + record.id]) {
      if (typeof key !== "string") continue;
      const found = byReference.get(key) ?? new Set<string>();
      found.add(record.id);
      byReference.set(key, found);
    }
  }
  return (row: Row): Set<string> => {
    const result = new Set<string>();
    for (const field of ["inputs", "outputs", "lineage"]) {
      const entries = row[field];
      if (Array.isArray(entries)) for (const entry of entries) {
        if (typeof entry === "string") for (const id of byReference.get(entry) ?? []) result.add(id);
      }
    }
    return result;
  };
}
