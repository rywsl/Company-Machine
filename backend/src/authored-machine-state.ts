import { machineFailure, privateMachineTrial, type MachineTrial } from "./machine-development-types";
import type { AsyncStateDatabase, StateDatabase } from "./state-database";
import { browserMachineSchema } from "./browser-machine";
import { uiExperienceSchema } from "./ui-experience";
import { machinePostgresSchema } from "./machine-postgres";
import { archiveInstallationSchema } from "./archive-installation-schema";
import { trackUnitCall, unitRecoverySchema } from "./unit-recovery";
import { decodePinnedMachine } from "./production-lineage";

export const authoredMachineStateSchema = `
  ${unitRecoverySchema}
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
  CREATE TABLE IF NOT EXISTS unit_product_reviews (
    unit_run_id VARCHAR(191) NOT NULL, attempt INTEGER NOT NULL, artifact_id VARCHAR(191) NOT NULL,
    call_id VARCHAR(71) NOT NULL UNIQUE, PRIMARY KEY(unit_run_id,attempt,artifact_id)
  );
  CREATE TABLE IF NOT EXISTS authored_machine_database_claims (
    id VARCHAR(71) PRIMARY KEY, digest VARCHAR(71) NOT NULL
  );
  ${browserMachineSchema}
  ${uiExperienceSchema}
  ${archiveInstallationSchema}
  ${machinePostgresSchema}
`;

type State = { revision: number; value: string };
type Receipt = { digest: string; output: string };
type Invocation = {
  liveSourceRef?:string; frozenReleaseId?:string; requiresMachineGrant?:boolean;
  machineId: string; sourceRef: string; machineUpdatedAt: string;
  runId: string; unitRunId: string; unitId: string; businessSystemId: string; ownerToken?: string;
  trial?: MachineTrial;
  review?: { attempt: number; artifactId: string };
};
type Commit = Invocation & {
  applyExecution?: (commit: (tx: AsyncStateDatabase) => Promise<boolean>) => Promise<boolean>;
  callId: string; digest: string; revision: number; state: string; output: string;
};
const releaseForCaller="SELECT release_id,manifest FROM management_releases WHERE run_id=? AND business_id=?";
type ReleaseRow={release_id:string;manifest:string};
export type AuthoredMachineState = {
  pinned?(runId:string,scope:string,machineId:string):ReturnType<typeof decodePinnedMachine>|Promise<ReturnType<typeof decodePinnedMachine>>;
  trackCall?: (caller: Invocation, callId: string, kind: "execution" | "database" | "native") => Promise<void>;
  claimSource?: "unit_run_owners" | "session_id";
  assertTrial?(input: Invocation): void | Promise<void>;
  assertReview?(input: Invocation, callId: string): void | Promise<void>;
  read(machineId: string, trial?: MachineTrial): State | null | Promise<State | null>;
  replay(callId: string): Receipt | null | Promise<Receipt | null>;
  commit(input: Commit): boolean | Promise<boolean>;
  effectClaim(callId: string): ReceiptDigest | null | Promise<ReceiptDigest | null>;
  claimEffect(callId: string, digest: string): string | null | Promise<string | null>;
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
const readReview = "SELECT call_id FROM unit_product_reviews WHERE unit_run_id=? AND attempt=? AND artifact_id=?";
const insertReview = "INSERT INTO unit_product_reviews(unit_run_id,attempt,artifact_id,call_id) VALUES (?,?,?,?)";
const reviewKey = (input: Invocation) => [input.unitRunId, input.review!.attempt, input.review!.artifactId] as const;

function reviewAuthorization(input: Invocation, asyncClaims: boolean, lock = false): [string, ...(string | number)[]] {
  if (input.trial || !input.ownerToken || !input.review) machineFailure("AUTHORED_MACHINE_REVIEW_FORBIDDEN", "质检需要当前工位的有效归属");
  const owner = asyncClaims ? "u.session_id=?" : "EXISTS (SELECT 1 FROM unit_run_owners o WHERE o.unit_run_id=u.id AND o.token=?)";
  return [`SELECT p.producer FROM unit_machine_products p
    JOIN unit_runs u ON u.id=p.unit_run_id AND u.attempt=p.attempt AND u.status='running'
    JOIN business_runs r ON r.id=u.run_id AND r.status='running'
    JOIN business_systems s ON s.id=r.business_system_id AND s.status='active'
    JOIN business_units m ON m.business_system_id=s.id AND m.kind='machine' AND m.status='ready'
    WHERE p.unit_run_id=? AND p.attempt=? AND p.artifact_id=? AND u.unit_id=? AND r.id=? AND s.id=?
      AND m.id=? AND m.machine_ref=? AND m.updated_at=? AND (u.error IS NULL OR u.error<>'project-secret-updated')
      AND ${owner}${lock ? " FOR UPDATE" : ""}`, ...reviewKey(input), input.unitId, input.runId, input.businessSystemId,
    input.machineId, input.sourceRef, input.machineUpdatedAt, input.ownerToken];
}

function verifyReview(input: Invocation, callId: string, product: { producer: string } | null, prior: { call_id: string } | null) {
  const producer = product && JSON.parse(product.producer)?.machine;
  if (!producer || producer === input.machineId) machineFailure("AUTHORED_MACHINE_REVIEW_FORBIDDEN", "质检需要当前工位的已登记产物和独立 Machine");
  if (prior && prior.call_id !== callId) machineFailure("AUTHORED_MACHINE_CALL_CONFLICT", "本次产物已绑定其他质检回执");
}

const insertReceipt = "INSERT INTO authored_machine_calls(id,digest,output) VALUES (?,?,?)";
// Keep the original SQL table so a PostgreSQL operation pending at upgrade
// remains fenced. Other declared external writes use a binding-aware digest.
const readEffectClaim = "SELECT digest FROM authored_machine_database_claims WHERE id=?";
const effectClaim = (dialect: StateDatabase["dialect"]) => dialect === "mysql"
  ? "INSERT IGNORE INTO authored_machine_database_claims(id,digest) VALUES (?,?)"
  : "INSERT INTO authored_machine_database_claims(id,digest) VALUES (?,?) ON CONFLICT(id) DO NOTHING";
function writeState(dialect: StateDatabase["dialect"], input: Commit, asyncClaims: boolean): [string, ...Array<string | number>] {
  const owner = !input.ownerToken ? "" : asyncClaims
    ? " AND caller.session_id=?"
    : " AND EXISTS (SELECT 1 FROM unit_run_owners AS claim WHERE claim.unit_run_id=caller.id AND claim.token=?)";
  const grant = input.requiresMachineGrant
    ? " AND EXISTS (SELECT 1 FROM business_resource_grants g WHERE g.unit_id=caller.unit_id AND g.kind='machine' AND g.resource_id=machine.id AND g.revoked_at IS NULL)" : "";
  const frozen = input.frozenReleaseId
    ? " AND EXISTS (SELECT 1 FROM management_releases mr WHERE mr.run_id=caller.run_id AND mr.business_id=run.business_system_id AND mr.release_id=?)" : "";
  const eligibility = `EXISTS (
    SELECT 1 FROM business_units AS machine
    JOIN business_systems AS system ON system.id=machine.business_system_id
    JOIN unit_runs AS caller ON caller.id=? AND caller.unit_id=? AND caller.run_id=? AND caller.status='running'
    JOIN business_runs AS run ON run.id=caller.run_id AND run.status='running' AND run.business_system_id=?
    WHERE machine.id=? AND machine.kind='machine' AND machine.status='ready' AND machine.machine_ref=? AND machine.updated_at=?
      AND system.status='active' AND (caller.error IS NULL OR caller.error<>'project-secret-updated')${owner}${grant}${frozen}
  )`;
  const check = [input.unitRunId, input.unitId, input.runId, input.businessSystemId, input.machineId,
    input.trial?.publishedSourceRef ?? input.liveSourceRef ?? input.sourceRef, input.machineUpdatedAt];
  if (input.ownerToken) check.push(input.ownerToken);
  if (input.frozenReleaseId) check.push(input.frozenReleaseId);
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

// Both entrypoints use the execution ledger's transaction for dispatched calls.
async function writeCall(tx:AsyncStateDatabase,input:Commit,asyncClaims:boolean) {
  const [sql,...parameters]=writeState(tx.dialect,input,asyncClaims);
  const written=tx.dialect==="mysql"
    ? (await tx.query(sql).run(...parameters)).changes
    : await tx.query(sql+" RETURNING unit_id").get(...parameters);
  if(!written) return false;
  if(await tx.query<Receipt>(readReceipt).get(input.callId)) throw replayedCall;
  await tx.query(insertReceipt).run(input.callId,input.digest,input.output);
  if(input.review) await tx.query(insertReview).run(...reviewKey(input),input.callId);
  return true;
}
function replayOrFail(error:unknown) {
  if(error===replayedCall) return false;
  throw error;
}

export function syncAuthoredMachineState(db: StateDatabase): AuthoredMachineState {
  const assertReview = (input: Invocation, callId: string) => {
    const [sql, ...params] = reviewAuthorization(input, false);
    verifyReview(input, callId, db.query<{ producer: string }>(sql).get(...params),
      db.query<{ call_id: string }>(readReview).get(...reviewKey(input)));
  };
  const assertTrial = (input: Invocation) => {
    const [sql, ...params] = trialAuthorization(input, false);
    verifyTrial(db.query<TrialRow>(sql).get(...params), input);
  };
  return {
    claimSource: "unit_run_owners", assertTrial, assertReview,
    pinned: (run,scope,id)=>decodePinnedMachine(db.query<ReleaseRow>(releaseForCaller).get(run,scope),id),
    trackCall: (caller, id, kind) => trackUnitCall(db, caller, id, kind),
    read: (id, trial) => trial ? db.query<State>(readTrial).get(id, trial.key) : db.query<State>(readState).get(id),
    replay: (id) => db.query<Receipt>(readReceipt).get(id),
    effectClaim: (id) => db.query<ReceiptDigest>(readEffectClaim).get(id),
    claimEffect: (id, digest) => db.transaction(() => {
      if (db.query(effectClaim(db.dialect)).run(id, digest).changes) return null;
      return db.query<{ digest: string }>(readEffectClaim).get(id)?.digest ?? digest;
    }).immediate(),
    commit: (input) => input.applyExecution ? input.applyExecution(tx=>writeCall(tx,input,false)).catch(replayOrFail) : db.transaction(() => {
      if (input.trial) assertTrial(input);
      if (input.review) assertReview(input, input.callId);
      const [sql, ...parameters] = writeState(db.dialect, input, false);
      if (db.query<Receipt>(readReceipt).get(input.callId) || !db.query(sql).run(...parameters).changes) return false;
      db.query(insertReceipt).run(input.callId, input.digest, input.output);
      if (input.review) db.query(insertReview).run(...reviewKey(input), input.callId);
      return true;
    }).immediate(),
  };
}

export function asyncAuthoredMachineState(db: AsyncStateDatabase): AuthoredMachineState {
  const assertReview = async (input: Invocation, callId: string, tx = db, committing = false) => {
    const lock = committing && (db.dialect === "postgres" || db.dialect === "mysql");
    if (committing && !lock) await tx.query("UPDATE unit_runs SET attempt=attempt WHERE id=?").run(input.unitRunId);
    const [sql, ...params] = reviewAuthorization(input, true, lock);
    verifyReview(input, callId, await tx.query<{ producer: string }>(sql).get(...params),
      await tx.query<{ call_id: string }>(readReview + (lock ? " FOR UPDATE" : "")).get(...reviewKey(input)));
  };
  const assertTrial = async (input: Invocation, tx = db, lock = false) => {
    const [sql, ...params] = trialAuthorization(input, true, lock && db.dialect !== "sqlite");
    verifyTrial(await tx.query<TrialRow>(sql).get(...params), input);
  };
  return {
    claimSource: "session_id", assertTrial, assertReview,
    pinned: async (run,scope,id)=>decodePinnedMachine(await db.query<ReleaseRow>(releaseForCaller).get(run,scope),id),
    trackCall: (caller, id, kind) => trackUnitCall(db, caller, id, kind),
    read: (id, trial) => trial ? db.query<State>(readTrial).get(id, trial.key) : db.query<State>(readState).get(id),
    replay: (id) => db.query<Receipt>(readReceipt).get(id),
    effectClaim: (id) => db.query<ReceiptDigest>(readEffectClaim).get(id),
    claimEffect: (id, digest) => db.transaction(async (transaction) => {
      if ((await transaction.query(effectClaim(db.dialect)).run(id, digest)).changes) return null;
      return (await transaction.query<{ digest: string }>(readEffectClaim).get(id))?.digest ?? digest;
    }),
    commit: (input) => input.applyExecution ? input.applyExecution(tx=>writeCall(tx,input,true)).catch(replayOrFail) : db.transaction(async (transaction) => {
      if (input.trial) await assertTrial(input, transaction, true);
      if (input.review) await assertReview(input, input.callId, transaction, true);
      // Update first so a concurrent writer cannot change this state between
      // the compare-and-swap and the receipt insert.
      return writeCall(transaction,input,true);
    }).catch(replayOrFail),
  };
}

const replayedCall = new Error("authored-machine-call-already-recorded");
