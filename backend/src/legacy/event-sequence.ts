import { insertIgnore } from "../sql";
import type { StateDatabase } from "../state-database";
import { canonicalJson } from "./foundation";

export function seedLegacyEventSequence(dialect: StateDatabase["dialect"]): string {
  return insertIgnore(dialect ?? "sqlite", "legacy_sequences", ["name", "value"], ["name"], ["'events'", "0"]);
}

// Allocate and insert in the caller's transaction. In CLI-backed remote
// transactions the final SQL batch cannot depend on a value read by the host.
export const advanceLegacyEventSequence = `
  UPDATE legacy_sequences SET value =
    CASE WHEN value < (SELECT COALESCE(MAX(seq), 0) FROM events)
      THEN (SELECT COALESCE(MAX(seq), 0) FROM events) + 1
      ELSE value + 1 END
  WHERE name = 'events'`;
export const insertLegacyEvent = `
  INSERT INTO events (seq, id, at, kind, job_id, data, run_id)
  SELECT value, ?, ?, ?, ?, ?, ? FROM legacy_sequences WHERE name = 'events'`;

export function writeGovernanceEvent(db: StateDatabase, id: string, at: string, kind: string, data: unknown): void {
  db.query(advanceLegacyEventSequence).run();
  db.query(insertLegacyEvent).run(id, at, kind, null, canonicalJson(data), null);
}
