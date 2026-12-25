/** Progress belongs to a UnitRun. Skill versions contain no per-run state. */
import { supervisionSchema } from "./machine-supervision";

export const operatorProgramSchema = `
  ${supervisionSchema}
  CREATE TABLE IF NOT EXISTS operator_programs (
    unit_run_id VARCHAR(255) NOT NULL, attempt INTEGER NOT NULL, revision INTEGER NOT NULL,
    status VARCHAR(24) NOT NULL, reason VARCHAR(64), updated_at VARCHAR(32) NOT NULL,
    snapshot VARCHAR(71) NOT NULL, summary TEXT, PRIMARY KEY(unit_run_id,attempt)
  );
  CREATE TABLE IF NOT EXISTS operator_program_files (
    unit_run_id VARCHAR(255) NOT NULL, digest VARCHAR(71) NOT NULL, size INTEGER NOT NULL,
    PRIMARY KEY(unit_run_id,digest)
  );
`;
