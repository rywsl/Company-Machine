import { matchesSqlWriter, registerSqlWriter, requiresSqlWriter, type SqlWriterProbe } from "./management-writer";
import { ProviderError } from "./provider-errors";
import { FactoryError } from "./legacy/errors";
import { canonicalBytes, canonicalJson, digestBytes, randomUuid } from "./legacy/foundation";
import { insertIgnore, upsert } from "./sql";
import type { AsyncStateDatabase as DB } from "./state-database";

export const managementSchema = [
  `CREATE TABLE IF NOT EXISTS management_authority (
    id INTEGER PRIMARY KEY, incarnation VARCHAR(48) NOT NULL, generation BIGINT NOT NULL,
    phase VARCHAR(24) NOT NULL, changed_at BIGINT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS management_commands (
    request_hash VARCHAR(71) PRIMARY KEY, intent_hash VARCHAR(71) NOT NULL, input_hash VARCHAR(71) NOT NULL,
    recorded_at BIGINT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS management_intents (
    intent_hash VARCHAR(71) PRIMARY KEY, input_hash VARCHAR(71) NOT NULL, scope_id VARCHAR(191) NOT NULL,
    operation VARCHAR(80) NOT NULL, actor_id VARCHAR(191) NOT NULL, authority_epoch VARCHAR(96) NOT NULL,
    evidence TEXT NOT NULL, outcome TEXT, recorded_at BIGINT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS management_effects (
    effect_id VARCHAR(71) PRIMARY KEY, intent_hash VARCHAR(71) NOT NULL, operation VARCHAR(80) NOT NULL,
    target_id VARCHAR(191) NOT NULL, spec_hash VARCHAR(71) NOT NULL, state VARCHAR(24) NOT NULL,
    fence BIGINT NOT NULL, authority_epoch VARCHAR(96) NOT NULL, expires_at BIGINT,
    result_ref VARCHAR(191), updated_at BIGINT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS management_fences (
    lock_id VARCHAR(71) PRIMARY KEY, generation BIGINT NOT NULL)`,
];
export const bootstrapConflict=`SELECT 1 WHERE EXISTS(SELECT 1 FROM management_fences)
  OR EXISTS(SELECT 1 FROM management_commands) OR EXISTS(SELECT 1 FROM management_intents)
  OR EXISTS(SELECT 1 FROM management_effects) OR EXISTS(SELECT 1 FROM management_authority WHERE id<>1)`;
export function rejectManagement(code:string): never { throw new FactoryError(code, code); }
export function requiredId(value:unknown, limit=191):string {
  if (typeof value !== "string" || value.length > limit || !/^[a-zA-Z0-9][a-zA-Z0-9_.:@/-]*$/.test(value))
    rejectManagement("MANAGEMENT_ID_INVALID");
  return value;
}
export const fingerprint = (value: unknown) => digestBytes(canonicalBytes(value));
export const lockSuffix = (db: DB) => db.dialect === "sqlite" ? "" : " FOR UPDATE";
export const dbNow = async (db:DB) => {
  const sql = db.dialect === "postgres" ? "SELECT FLOOR(EXTRACT(EPOCH FROM clock_timestamp())*1000) AS ms"
    : db.dialect === "mysql" ? "SELECT FLOOR(UNIX_TIMESTAMP(CURRENT_TIMESTAMP(3))*1000) AS ms"
    : "SELECT CAST((julianday('now')-2440587.5)*86400000 AS INTEGER) AS ms";
  return Number((await db.query(sql).get())!.ms);
};

// Stable ordering also covers absent rows. An existing row alone cannot lock a new resource or a predicate.
export async function lockResources(db:DB, keys:readonly string[]) {
  const create = db.query(upsert(db.dialect ?? "sqlite","management_fences",["lock_id","generation"],["lock_id"],["lock_id"]));
  for (const key of [...new Set(keys.map(key=>fingerprint(key)))].sort()) {
    await create.run(key,0);
    await db.query("UPDATE management_fences SET generation=generation+1 WHERE lock_id=?").run(key);
  }
}

// Bun.SQL opens a deferred SQLite transaction. Reserve the writer before taking a read
// snapshot so a concurrent CLI or another connection cannot cause a lock upgrade failure.
export async function writeTransaction<T>(db:DB,work:(tx:DB)=>Promise<T>,owner:"management"|"execution"="management"):Promise<T> {
  if (db.dialect!=="sqlite")return db.transaction(work);
  for(let attempt=0;;attempt++) {
    let began=false;
    try {
      return await db.transaction(async tx=>{
        if(owner==="management")await tx.exec("UPDATE management_authority SET id=id WHERE 0");
        else await tx.exec("UPDATE execution_hosts SET host_id=host_id WHERE 0");
        began=true;
        return work(tx);
      });
    } catch(error) {
      if(began||attempt>=7||!sqliteBusy(error))throw error;
      await new Promise<void>(resolve=>setTimeout(resolve,5*2**attempt));
    }
  }
}
const sqliteBusy=(error:unknown)=>error instanceof ProviderError && /database (?:is locked|table is locked)|SQLITE_BUSY/i.test(String(error.detail.reason));

type Authority = { incarnation:string; generation:number; phase:string };
const epoch = (row:Authority) => row.incarnation+"."+row.generation;
export type Command = {
  requestId:string; intentId?:string; scope:string; operation:string; actor:string; input:unknown;
};
export type Decision<T> = { result:T; evidence?:unknown };
export type EffectSpec = { kind:string; target:string; payload:unknown };
export type CommandContext = { db:DB; epoch:string; now:number; intentHash:string;
  effect(spec:EffectSpec):Promise<string> };
export type EffectClaim = { effectId:string; epoch:string; fence:number; expiresAt:number };
const authorityQuery = "SELECT incarnation,generation,phase FROM management_authority WHERE id=1";

export class CommandLedger {
  private opening?:Promise<void>;
  private expected?:string;
  private writerRejected=false;
  private pendingHold?:Promise<void>;
  private requiresProbe=false;
  constructor(readonly db: DB,private readonly probe?:SqlWriterProbe) {}

  private async writerMatches(db:DB,current:string) {
    if(!this.probe)return !this.requiresProbe;
    if(!this.writerRejected) {
      try { if(await matchesSqlWriter(db,current,this.probe))return true; }
      catch { /* An unavailable identity cannot authorize writes. */ }
      this.writerRejected=true;
    }
    // A failing command must roll back its own transaction. Persist the hold
    // separately and retry on the next check if the writer is still read-only.
    this.pendingHold??=this.freeze(current).catch(()=>{}).finally(()=>{this.pendingHold=undefined;});
    return false;
  }

  open() {
    return this.opening ??= this.init().catch(error=>{this.opening=undefined;throw error;});
  }

  private async init() {
    const bind=async(db:DB,row:Authority)=>{
      this.expected=epoch(row);
      // A non-HA process cannot downgrade this epoch. An activation changes
      // the epoch, so a cached admission never covers a subsequent writer.
      this.requiresProbe=!this.probe && await requiresSqlWriter(db,row.incarnation);
    };
    const initialize=async(db:DB)=>{
      for (const sql of managementSchema) await db.exec(sql);
      const bootstrap=async(tx:DB)=>{
        const seed=(this.probe?"ha-":"")+randomUuid();
        await tx.query(insertIgnore(tx.dialect ?? "sqlite","management_authority",
          ["id","incarnation","generation","phase","changed_at"],["id"])).run(1,seed,1,"active",await dbNow(tx));
        const row=(await tx.query<Authority>(authorityQuery).get())!;
        if(row.incarnation===seed) {
          if(await tx.query(bootstrapConflict).get())
            rejectManagement("MANAGEMENT_RECOVERY_REQUIRED");
          if(this.probe)await registerSqlWriter(tx,epoch(row),this.probe);
        }
        await bind(tx,row);
      };
      if(db.dialect==="sqlite")await bootstrap(db);
      else await db.transaction(bootstrap);
    };
    if(this.db.dialect!=="sqlite") {
      const ready=await this.db.query(this.db.dialect==="postgres"
        ? `SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema=current_schema() AND table_name IN
          ('management_authority','management_commands','management_intents','management_fences','management_effects')`
        : `SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name IN
          ('management_authority','management_commands','management_intents','management_fences','management_effects')`).get();
      if(Number(ready?.n)===managementSchema.length) {
        const row=await this.db.query<Authority>(authorityQuery).get();
        if(row)return bind(this.db,row);
      }
      return initialize(this.db);
    }
    for(let attempt=0;;attempt++) {
      try {
        const ready=await this.db.query(`SELECT COUNT(*) AS n FROM sqlite_schema WHERE type='table' AND name IN
          ('management_authority','management_commands','management_intents','management_fences','management_effects')`).get();
        if(Number(ready?.n)===managementSchema.length) {
          const row=await this.db.query<Authority>(authorityQuery).get();
          if(row)return await bind(this.db,row);
        }
        // This work contains only repeatable DDL and the singleton insert.
        await this.db.transaction(initialize);
        return;
      } catch(error) {
        if(attempt>=7||!sqliteBusy(error))throw error;
        await new Promise<void>(resolve=>setTimeout(resolve,5*2**attempt));
      }
    }
  }

  async authority(tx:DB) {
    // Shared read locks allow independent resource writes while excluding a concurrent freeze.
    const suffix = tx.dialect==="postgres"?" FOR SHARE":tx.dialect==="mysql"?" LOCK IN SHARE MODE":"";
    const row=await tx.query<Authority>(authorityQuery+suffix).get();
    if (!row || row.phase!=="active" || epoch(row)!==this.expected || !await this.writerMatches(tx,epoch(row))) rejectManagement("MANAGEMENT_FENCED");
    return epoch(row);
  }

  async status() {
    await this.open();
    const read=async(db:DB)=>{
      const row=await db.query<Authority>(authorityQuery).get();
      if(!row)rejectManagement("MANAGEMENT_FENCED");
      return {epoch:epoch(row),phase:row.phase,writer:row.phase==="active" && epoch(row)===this.expected
        && await this.writerMatches(db,epoch(row))};
    };
    const status=await (this.probe?this.db.transaction(read):read(this.db));
    // Only wait once the read transaction has released its SQL connection.
    if(this.writerRejected && status.phase==="active" && status.epoch===this.expected) {
      await this.pendingHold;
      const row=await this.db.query<Authority>(authorityQuery).get();
      if(!row)rejectManagement("MANAGEMENT_FENCED");
      return {epoch:epoch(row),phase:row.phase,writer:false};
    }
    return status;
  }

  /** Maintenance only. Proof is supplied by the operator's trusted failover procedure, never by a worker. */
  async freeze(expectedEpoch:string) {
    await this.open();
    return writeTransaction(this.db,async db=>{
      const row=(await db.query<Authority>(authorityQuery+lockSuffix(db)).get())!;
      if (epoch(row)!==expectedEpoch || row.phase!=="active") rejectManagement("MANAGEMENT_FENCED");
      const now=await dbNow(db);
      await db.query("UPDATE management_authority SET phase='frozen',changed_at=? WHERE id=1").run(now);
      await db.query("UPDATE management_effects SET state='uncertain',updated_at=? WHERE state='dispatching'").run(now);
    });
  }

  async activateNewAuthority(expectedEpoch:string, proof:{oldWriterIsolated:boolean; continuityVerified:boolean},database:DB=this.db) {
    await this.open();
    if (!proof.oldWriterIsolated || !proof.continuityVerified) rejectManagement("MANAGEMENT_RECOVERY_REQUIRED");
    return writeTransaction(database,async db=>{
      const row=(await db.query<Authority>(authorityQuery+lockSuffix(db)).get())!;
      if (row.phase!=="frozen" || epoch(row)!==expectedEpoch) rejectManagement("MANAGEMENT_FENCED");
      if(!this.probe && await requiresSqlWriter(db,row.incarnation))rejectManagement("MANAGEMENT_RECOVERY_REQUIRED");
      const id=(this.probe?"ha-":"")+randomUuid(),now=await dbNow(db);
      const next=id+"."+(Number(row.generation)+1);
      // A proven-contiguous primary can adopt an unsent outbox entry. claimEffect still
      // checks current permissions and payload. Never transfer a live or historical claim.
      await db.query(`UPDATE management_effects SET authority_epoch=?,updated_at=?
        WHERE state='authorized' AND authority_epoch=? AND fence=0`).run(next,now,expectedEpoch);
      await db.query(`UPDATE management_effects SET state='uncertain',updated_at=? WHERE state='dispatching'
        OR (state='authorized' AND (authority_epoch<>? OR fence<>0))`).run(now,next);
      await db.query("UPDATE management_authority SET incarnation=?,generation=generation+1,phase='active',changed_at=? WHERE id=1")
        .run(id,now);
      if(this.probe)await registerSqlWriter(db,next,this.probe);
      // Even the caller must reopen its writer before taking any new work.
      return next;
    });
  }

  /** Resolve committed attempts before preparing objects from a mutable workspace. Reuse run() for binding and authorization. */
  async replay<T>(command:Command,authorize?:(db:DB)=>Promise<void>) {
    await this.open();
    const key=fingerprint([requiredId(command.scope),requiredId(command.operation,80),requiredId(command.intentId??command.requestId)]);
    if(!await this.db.query("SELECT 1 FROM management_intents WHERE intent_hash=? AND outcome IS NOT NULL").get(key))return;
    return this.run<T>(command,async()=>rejectManagement("MANAGEMENT_FENCED"),authorize);
  }

  async run<T>(command:Command, work:(ctx:CommandContext)=>Promise<Decision<T>>,
    authorize?:(tx:DB)=>Promise<void>,transaction?:DB):Promise<{result:T;replay:boolean}> {
    await this.open();
    const scope=requiredId(command.scope), op=requiredId(command.operation,80);
    const actor=requiredId(command.actor);
    const request=fingerprint([scope,requiredId(command.requestId)]);
    const intentHash=fingerprint([scope,op,requiredId(command.intentId??command.requestId)]);
    const inputHash=fingerprint([scope,op,command.input]);
    const apply=async(db:DB)=>{
      const active=await this.authority(db);
      await authorize?.(db);
      const now=await dbNow(db);
      const requestInsert=upsert(db.dialect??"sqlite","management_commands",
        ["request_hash","intent_hash","input_hash","recorded_at"],["request_hash"],["request_hash"]);
      await db.query(requestInsert).run(request,intentHash,inputHash,now);
      const binding=await db.query(`SELECT intent_hash,input_hash FROM management_commands WHERE request_hash=?${lockSuffix(db)}`).get(request);
      if (!binding || binding.intent_hash!==intentHash || binding.input_hash!==inputHash) rejectManagement("MANAGEMENT_REQUEST_REUSED");
      const insert=upsert(db.dialect??"sqlite","management_intents",
        ["intent_hash","input_hash","scope_id","operation","actor_id","authority_epoch","evidence","recorded_at"],["intent_hash"],["intent_hash"]);
      await db.query(insert).run(intentHash,inputHash,scope,op,actor,active,"{}",now);
      const prior=await db.query(`SELECT input_hash,outcome FROM management_intents WHERE intent_hash=?${lockSuffix(db)}`).get(intentHash);
      if (!prior || prior.input_hash!==inputHash) rejectManagement("MANAGEMENT_INTENT_REUSED");
      if (prior.outcome!==null) return {result:JSON.parse(prior.outcome) as T,replay:true};
      const effects:string[]=[];
      const decision=await work({db,epoch:active,now,intentHash,effect:async spec=>{
        const kind=requiredId(spec.kind,80), target=requiredId(spec.target);
        const id=fingerprint([intentHash,kind,target]);
        const digest=fingerprint(spec.payload);
        await db.query(`INSERT INTO management_effects(effect_id,intent_hash,operation,target_id,spec_hash,state,fence,authority_epoch,updated_at)
          VALUES(?,?,?,?,?,'authorized',0,?,?)`).run(id,intentHash,kind,target,digest,active,now);
        effects.push(id);
        return id;
      }});
      const evidence=canonicalJson({checks:decision.evidence??{},effects});
      const receipt=canonicalJson(decision.result);
      await db.query("UPDATE management_intents SET evidence=?,outcome=? WHERE intent_hash=?").run(evidence,receipt,intentHash);
      return {result:decision.result,replay:false};
    };
    return transaction ? apply(transaction) : writeTransaction(this.db,apply);
  }

  async claimEffect(id:string,spec:EffectSpec,authorize:(db:DB)=>Promise<void>,ttl=60_000,transaction?:DB):Promise<EffectClaim> {
    await this.open();
    const claim=async (db:DB)=>{
      const active=await this.authority(db);
      await authorize(db);
      const item=await db.query(`SELECT * FROM management_effects WHERE effect_id=?${lockSuffix(db)}`).get(id);
      if (!item || item.spec_hash!==fingerprint(spec.payload) || item.operation!==spec.kind || item.target_id!==spec.target)
        rejectManagement("MANAGEMENT_EFFECT_MISMATCH");
      if (item.state!=="authorized" || item.authority_epoch!==active) rejectManagement("MANAGEMENT_EFFECT_NOT_DISPATCHABLE");
      const now=await dbNow(db);
      const expiresAt=now+ttl;
      const updated=await db.query("UPDATE management_effects SET state='dispatching',fence=fence+1,expires_at=?,updated_at=? WHERE effect_id=? AND state='authorized' AND fence=?")
        .run(expiresAt,now,id,item.fence);
      if (!updated.changes) rejectManagement("MANAGEMENT_EFFECT_NOT_DISPATCHABLE");
      return {effectId:id,epoch:active,fence:Number(item.fence)+1,expiresAt};
    };
    return transaction ? claim(transaction) : writeTransaction(this.db,claim);
  }

  async finishEffect(claim:EffectClaim, state:"confirmed"|"failed"|"uncertain",receipt?:string) {
    return writeTransaction(this.db,async db=>{
      if (await this.authority(db)!==claim.epoch) rejectManagement("MANAGEMENT_FENCED");
      const now=await dbNow(db);
      const updated=await db.query(`UPDATE management_effects SET state=?,result_ref=?,updated_at=?
        WHERE effect_id=? AND state='dispatching' AND authority_epoch=? AND fence=? AND expires_at>?`)
        .run(state,receipt?requiredId(receipt):null,now,claim.effectId,claim.epoch,claim.fence,now);
      if (!updated.changes) rejectManagement("MANAGEMENT_FENCED");
    });
  }

  async recoverEffects() {
    await this.open();
    return writeTransaction(this.db,async db=>{
      await this.authority(db);
      const now=await dbNow(db);
      return (await db.query("UPDATE management_effects SET state='uncertain',updated_at=? WHERE state='dispatching' AND expires_at<=?")
        .run(now,now)).changes??0;
    });
  }

  async reconcileEffect(id:string,state:"confirmed"|"failed",evidenceRef:string) {
    await this.open();
    return writeTransaction(this.db,async db=>{
      await this.authority(db);
      const result=await db.query("UPDATE management_effects SET state=?,result_ref=?,updated_at=? WHERE effect_id=? AND state='uncertain'")
        .run(state,requiredId(evidenceRef),await dbNow(db),requiredId(id));
      if (!result.changes) rejectManagement("MANAGEMENT_EFFECT_NOT_UNCERTAIN");
    });
  }
}
