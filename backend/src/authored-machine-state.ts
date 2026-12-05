import type { AsyncStateDatabase, StateDatabase } from "./state-database";
import { browserMachineSchema } from "./browser-machine";
import { machinePostgresSchema } from "./machine-postgres";
import { archiveInstallationSchema } from "./archive-installation-schema";

export const authoredMachineStateSchema = `
  CREATE TABLE IF NOT EXISTS authored_machine_state (
    unit_id VARCHAR(192) PRIMARY KEY, revision INTEGER NOT NULL, value TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS authored_machine_calls (
    id VARCHAR(71) PRIMARY KEY, digest VARCHAR(71) NOT NULL, output TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS authored_machine_database_claims (
    id VARCHAR(71) PRIMARY KEY, digest VARCHAR(71) NOT NULL
  );
  ${browserMachineSchema}
  ${archiveInstallationSchema}
  ${machinePostgresSchema}
`;

type State = { revision: number; value: string };
type Receipt = { digest: string; output: string };
type Commit = {
  machineId: string; sourceRef: string; machineUpdatedAt: string;
  runId: string; unitRunId: string; unitId: string; businessSystemId: string; ownerToken?: string;
  callId: string; digest: string; revision: number; state: string; output: string;
};
export type AuthoredMachineState = {
  read(machineId: string): State | null | Promise<State | null>;
  replay(callId: string): Receipt | null | Promise<Receipt | null>;
  commit(input: Commit): boolean | Promise<boolean>;
  databaseClaim(callId: string): ReceiptDigest | null | Promise<ReceiptDigest | null>;
  claimDatabaseCall(callId: string, digest: string): string | null | Promise<string | null>;
};

type ReceiptDigest = { digest: string };

const readState = "SELECT revision,value FROM authored_machine_state WHERE unit_id=?";
const readReceipt = "SELECT digest,output FROM authored_machine_calls WHERE id=?";
const insertReceipt = "INSERT INTO authored_machine_calls(id,digest,output) VALUES (?,?,?)";
const readDatabaseClaim = "SELECT digest FROM authored_machine_database_claims WHERE id=?";
const databaseClaim = (dialect: StateDatabase["dialect"]) => dialect === "mysql"
  ? "INSERT IGNORE INTO authored_machine_database_claims(id,digest) VALUES (?,?)"
  : "INSERT INTO authored_machine_database_claims(id,digest) VALUES (?,?) ON CONFLICT(id) DO NOTHING";
function writeState(dialect: StateDatabase["dialect"], input: Commit, asyncClaims: boolean): [string, ...Array<string | number>] {
  const owner = !input.ownerToken ? "" : asyncClaims
    ? " AND caller.session_id=?"
    : " AND EXISTS (SELECT 1 FROM unit_run_owners AS claim WHERE claim.unit_run_id=caller.id AND claim.token=?)";
  const eligibility = `EXISTS (
    SELECT 1 FROM business_units AS machine
    JOIN business_systems AS system ON system.id=machine.business_system_id
    JOIN unit_runs AS caller ON caller.id=? AND caller.unit_id=? AND caller.run_id=? AND caller.status='running'
    JOIN business_runs AS run ON run.id=caller.run_id AND run.status='running' AND run.business_system_id=?
    WHERE machine.id=? AND machine.kind='machine' AND machine.status='ready' AND machine.machine_ref=? AND machine.updated_at=?
      AND system.status='active' AND (caller.error IS NULL OR caller.error<>'project-secret-updated')${owner}
  )`;
  const check = [input.unitRunId, input.unitId, input.runId, input.businessSystemId, input.machineId, input.sourceRef, input.machineUpdatedAt];
  if (input.ownerToken) check.push(input.ownerToken);
  if (input.revision) {
    return [`UPDATE authored_machine_state SET revision=revision+1,value=? WHERE unit_id=? AND revision=? AND ${eligibility}`,
      input.state, input.machineId, input.revision, ...check];
  }
  const prefix = dialect === "mysql" ? "INSERT IGNORE" : "INSERT";
  const suffix = dialect === "mysql" ? "" : " ON CONFLICT(unit_id) DO NOTHING";
  return [`${prefix} INTO authored_machine_state(unit_id,revision,value) SELECT ?,1,? WHERE ${eligibility}${suffix}`,
    input.machineId, input.state, ...check];
}

export function syncAuthoredMachineState(db: StateDatabase): AuthoredMachineState {
  return {
    read: (id) => db.query<State>(readState).get(id),
    replay: (id) => db.query<Receipt>(readReceipt).get(id),
    databaseClaim: (id) => db.query<ReceiptDigest>(readDatabaseClaim).get(id),
    claimDatabaseCall: (id, digest) => db.transaction(() => {
      if (db.query(databaseClaim(db.dialect)).run(id, digest).changes) return null;
      return db.query<{ digest: string }>(readDatabaseClaim).get(id)?.digest ?? digest;
    }).immediate(),
    commit: (input) => db.transaction(() => {
      const [sql, ...parameters] = writeState(db.dialect, input, false);
      if (db.query<Receipt>(readReceipt).get(input.callId) || !db.query(sql).run(...parameters).changes) return false;
      db.query(insertReceipt).run(input.callId, input.digest, input.output);
      return true;
    }).immediate(),
  };
}

export function asyncAuthoredMachineState(db: AsyncStateDatabase): AuthoredMachineState {
  return {
    read: (id) => db.query<State>(readState).get(id),
    replay: (id) => db.query<Receipt>(readReceipt).get(id),
    databaseClaim: (id) => db.query<ReceiptDigest>(readDatabaseClaim).get(id),
    claimDatabaseCall: (id, digest) => db.transaction(async (transaction) => {
      if ((await transaction.query(databaseClaim(db.dialect)).run(id, digest)).changes) return null;
      return (await transaction.query<{ digest: string }>(readDatabaseClaim).get(id))?.digest ?? digest;
    }),
    commit: (input) => db.transaction(async (transaction) => {
      // Update first so a concurrent writer cannot change this state between
      // the compare-and-swap and the receipt insert.
      const [sql, ...parameters] = writeState(db.dialect, input, true);
      const written = db.dialect === "mysql"
        ? (await transaction.query(sql).run(...parameters)).changes
        : await transaction.query(sql + " RETURNING unit_id").get(...parameters);
      if (!written) return false;
      if (await transaction.query<Receipt>(readReceipt).get(input.callId)) throw replayedCall;
      await transaction.query(insertReceipt).run(input.callId, input.digest, input.output);
      return true;
    }).catch((error) => {
      if (error === replayedCall) return false;
      throw error;
    }),
  };
}

const replayedCall = new Error("authored-machine-call-already-recorded");
