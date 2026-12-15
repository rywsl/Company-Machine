import { machineFailure, privateMachineTrial, type MachineTrial } from "./machine-development-types";
import type { AsyncStateDatabase, StateDatabase } from "./state-database";
import { browserMachineSchema } from "./browser-machine";
import { machinePostgresSchema } from "./machine-postgres";
import { archiveInstallationSchema } from "./archive-installation-schema";

export const authoredMachineStateSchema = `
  CREATE TABLE IF NOT EXISTS authored_machine_state (
    unit_id VARCHAR(192) PRIMARY KEY, revision INTEGER NOT NULL, value TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS authored_machine_trial_state (
    unit_id VARCHAR(192) NOT NULL, trial_key VARCHAR(71) NOT NULL, revision INTEGER NOT NULL, value TEXT NOT NULL,
    PRIMARY KEY (unit_id,trial_key)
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
type Invocation = {
  machineId: string; sourceRef: string; machineUpdatedAt: string;
  runId: string; unitRunId: string; unitId: string; businessSystemId: string; ownerToken?: string;
  trial?: MachineTrial;
};
type Commit = Invocation & {
  callId: string; digest: string; revision: number; state: string; output: string;
};
export type AuthoredMachineState = {
  assertTrial?(input: Invocation): void | Promise<void>;
  read(machineId: string, trial?: MachineTrial): State | null | Promise<State | null>;
  replay(callId: string): Receipt | null | Promise<Receipt | null>;
  commit(input: Commit): boolean | Promise<boolean>;
  databaseClaim(callId: string): ReceiptDigest | null | Promise<ReceiptDigest | null>;
  claimDatabaseCall(callId: string, digest: string): string | null | Promise<string | null>;
};

type ReceiptDigest = { digest: string };

const readState = "SELECT revision,value FROM authored_machine_state WHERE unit_id=?";
const readTrial = "SELECT revision,value FROM authored_machine_trial_state WHERE unit_id=? AND trial_key=?";

type TrialRow = { state: string; metadata: string; machine_ref: string; updated_at: string };

function trialAuthorization(input: Invocation, asyncClaims: boolean, lock = false): [string, ...string[]] {
  const owner = asyncClaims ? "u.session_id=?" : "EXISTS (SELECT 1 FROM unit_run_owners o WHERE o.unit_run_id=u.id AND o.token=?)";
  return [`SELECT d.state,b.metadata,m.machine_ref,m.updated_at
    FROM machine_development d JOIN business_units m ON m.id=d.machine_id AND m.business_system_id=d.business_system_id
    JOIN business_systems sys ON sys.id=d.business_system_id AND sys.status='active'
    JOIN business_units b ON b.id=? AND b.kind='operator' AND b.project_id IS NULL AND b.business_system_id=sys.id AND b.status<>'archived'
    JOIN unit_runs u ON u.id=? AND u.unit_id=b.id AND u.run_id=? AND u.status='running'
    JOIN business_runs r ON r.id=u.run_id AND r.status='running' AND r.business_system_id=sys.id
    WHERE m.id=? AND m.kind='machine' AND m.status='ready' AND sys.id=? AND ${owner}${lock ? " FOR UPDATE" : ""}`,
    input.unitId, input.unitRunId, input.runId, input.machineId, input.businessSystemId, input.ownerToken ?? ""];
}

function verifyTrial(row: TrialRow | null, input: Invocation) {
  const trial = input.trial;
  if (!trial || !row || !input.ownerToken || JSON.parse(row.metadata).operator_role !== "developer") {
    machineFailure("MACHINE_REVISION_FORBIDDEN", "仅当前获授权的开发工位可以试运行私有修订");
  }
  const current = privateMachineTrial(JSON.parse(row.state), input.unitId, trial.revisionId, row.machine_ref);
  if (current.sourceRef !== input.sourceRef || current.owner !== trial.owner || current.key !== trial.key
    || current.publishedSourceRef !== trial.publishedSourceRef || current.ownershipDigest !== trial.ownershipDigest
    || current.sourceRef !== trial.sourceRef || row.updated_at !== input.machineUpdatedAt) {
    machineFailure("MACHINE_REVISION_STALE", "修订或发布基线已变更，请重新检出并合并后再试");
  }
}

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
  const check = [input.unitRunId, input.unitId, input.runId, input.businessSystemId, input.machineId, input.trial?.publishedSourceRef ?? input.sourceRef, input.machineUpdatedAt];
  if (input.ownerToken) check.push(input.ownerToken);
  const table = input.trial ? "authored_machine_trial_state" : "authored_machine_state";
  const columns = input.trial ? "unit_id,trial_key" : "unit_id";
  const key = input.trial ? [input.machineId, input.trial.key] : [input.machineId];
  if (input.revision) {
    const selector = input.trial ? "unit_id=? AND trial_key=?" : "unit_id=?";
    return [`UPDATE ${table} SET revision=revision+1,value=? WHERE ${selector} AND revision=? AND ${eligibility}`,
      input.state, ...key, input.revision, ...check];
  }
  const prefix = dialect === "mysql" ? "INSERT IGNORE" : "INSERT";
  const suffix = dialect === "mysql" ? "" : ` ON CONFLICT(${columns}) DO NOTHING`;
  return [`${prefix} INTO ${table}(${columns},revision,value) SELECT ${key.map(() => "?").join(",")},1,? WHERE ${eligibility}${suffix}`,
    ...key, input.state, ...check];
}

export function syncAuthoredMachineState(db: StateDatabase): AuthoredMachineState {
  const assertTrial = (input: Invocation) => {
    const [sql, ...params] = trialAuthorization(input, false);
    verifyTrial(db.query<TrialRow>(sql).get(...params), input);
  };
  return {
    assertTrial,
    read: (id, trial) => trial ? db.query<State>(readTrial).get(id, trial.key) : db.query<State>(readState).get(id),
    replay: (id) => db.query<Receipt>(readReceipt).get(id),
    databaseClaim: (id) => db.query<ReceiptDigest>(readDatabaseClaim).get(id),
    claimDatabaseCall: (id, digest) => db.transaction(() => {
      if (db.query(databaseClaim(db.dialect)).run(id, digest).changes) return null;
      return db.query<{ digest: string }>(readDatabaseClaim).get(id)?.digest ?? digest;
    }).immediate(),
    commit: (input) => db.transaction(() => {
      if (input.trial) assertTrial(input);
      const [sql, ...parameters] = writeState(db.dialect, input, false);
      if (db.query<Receipt>(readReceipt).get(input.callId) || !db.query(sql).run(...parameters).changes) return false;
      db.query(insertReceipt).run(input.callId, input.digest, input.output);
      return true;
    }).immediate(),
  };
}

export function asyncAuthoredMachineState(db: AsyncStateDatabase): AuthoredMachineState {
  const assertTrial = async (input: Invocation, tx = db, lock = false) => {
    const [sql, ...params] = trialAuthorization(input, true, lock && db.dialect !== "sqlite");
    verifyTrial(await tx.query<TrialRow>(sql).get(...params), input);
  };
  return {
    assertTrial,
    read: (id, trial) => trial ? db.query<State>(readTrial).get(id, trial.key) : db.query<State>(readState).get(id),
    replay: (id) => db.query<Receipt>(readReceipt).get(id),
    databaseClaim: (id) => db.query<ReceiptDigest>(readDatabaseClaim).get(id),
    claimDatabaseCall: (id, digest) => db.transaction(async (transaction) => {
      if ((await transaction.query(databaseClaim(db.dialect)).run(id, digest)).changes) return null;
      return (await transaction.query<{ digest: string }>(readDatabaseClaim).get(id))?.digest ?? digest;
    }),
    commit: (input) => db.transaction(async (transaction) => {
      if (input.trial) await assertTrial(input, transaction, true);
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
