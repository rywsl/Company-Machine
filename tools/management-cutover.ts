import { Database } from "bun:sqlite";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createBackup, restoreBackup, verifyBackup } from "../backend/src/backup";
import { SqliteStore } from "../backend/src/db";
import { AsyncBusinessStore } from "../backend/src/async-db";
import { CommandLedger, fingerprint, lockSuffix, rejectManagement } from "../backend/src/management-command";
import { ResourceManager } from "../backend/src/management-resources";
import { MachineDevelopment } from "../backend/src/machine-development";
import { machineRevisionObjects } from "../backend/src/machine-git-store";
import { LocalBlobProvider } from "../backend/src/providers";
import { AsyncProviderStateDatabase, type AsyncStateDatabase } from "../backend/src/state-database";
import { BunSqliteStateProvider } from "../backend/src/storage-bun-sql";
import { createAsyncStorageProviders, closeAsyncStorage } from "../backend/src/storage-factory";
import { managementInventory } from "./management-inventory";

type Receipt={format:"mao.frozen-authority/1";epoch:string;digest:string};
const mismatch=():never=>rejectManagement("MANAGEMENT_RECOVERY_REQUIRED");
async function receipt(db:AsyncStateDatabase):Promise<Receipt> {
  const a=await db.query("SELECT * FROM management_authority WHERE id=1"+(db.dialect==="sqlite"?"":lockSuffix(db))).get();
  if(a?.phase!=="frozen") return mismatch();
  const epoch=a.incarnation+"."+a.generation;
  // Stable identifiers and content only. Do not rely on a maximum sequence after a history rollback.
  const evidence=[
    await db.query("SELECT request_hash,intent_hash,input_hash FROM management_commands ORDER BY request_hash").all(),
    await db.query("SELECT intent_hash,input_hash,evidence,outcome FROM management_intents ORDER BY intent_hash").all(),
    await db.query("SELECT effect_id,state,spec_hash,result_ref FROM management_effects ORDER BY effect_id").all(),
    await db.query("SELECT revision_id,resource_id,tree_digest,parents,inputs FROM management_revisions ORDER BY revision_id").all(),
    await db.query("SELECT resource_id,head_id FROM management_refs ORDER BY resource_id").all(),
    await db.query("SELECT run_id,release_id,manifest FROM management_releases ORDER BY run_id").all(),
    await db.query("SELECT id,status,metadata FROM business_runs ORDER BY id").all(),
    await db.query("SELECT id,status,message_id FROM foreman_outbox ORDER BY id").all(),
    await db.query("SELECT machine_id,state FROM machine_development ORDER BY machine_id").all(),
  ];
  return {format:"mao.frozen-authority/1",epoch,digest:fingerprint([epoch,evidence.map(group=>Array.from(group,row=>({...row})))])};
}

export async function freezeAuthority(ledger:CommandLedger) {
  const status=await ledger.status();
  if(status.writer)await ledger.freeze(status.epoch);
  return ledger.db.transaction(receipt);
}

export async function acceptAuthority(ledger:CommandLedger,expected:Receipt,proof:{oldWriterIsolated:boolean;continuityVerified:boolean}) {
  if(!proof.oldWriterIsolated||!proof.continuityVerified||expected?.format!=="mao.frozen-authority/1")return mismatch();
  await ledger.open();
  return ledger.db.transaction(async tx=>{
    const checked=await receipt(tx);
    if(checked.epoch!==expected.epoch||checked.digest!==expected.digest)return mismatch();
    return ledger.activateNewAuthority(checked.epoch,proof,tx);
  });
}

function inspectSource(path:string) {
  const db=new Database(path,{readonly:true});
  try {
    const tables=new Set(db.query("SELECT name FROM sqlite_schema WHERE type='table'").all().map(r=>r.name));
    if(!tables.has("business_systems"))return mismatch();
    if(tables.has("deliveries")&&db.query("SELECT 1 FROM deliveries WHERE status='delivering' LIMIT 1").get()
      ||tables.has("foreman_outbox")&&db.query("SELECT 1 FROM foreman_outbox WHERE status IN ('claimed','processing') LIMIT 1").get()
      ||tables.has("management_effects")&&db.query("SELECT 1 FROM management_effects WHERE state IN ('dispatching','uncertain') LIMIT 1").get()
      ||tables.has("execution_tasks")&&db.query("SELECT 1 FROM execution_tasks WHERE state NOT IN ('completed','cancelled','failed') LIMIT 1").get()
      ||tables.has("management_authority")&&db.query("SELECT 1 FROM management_authority WHERE phase<>'frozen'").get())
      rejectManagement("MANAGEMENT_DRAIN_REQUIRED");
    return tables.has("async_unit_execution");
  } finally {db.close();}
}

/** Always convert the restored copy. No migrations or API calls are performed against the source. */
export async function stageCutover(root:string,checkpoint:string,target:string,businessPath=join(root,"factory.db")) {
  const source=resolve(root);
  for(const path of [checkpoint,target]) {
    const relative=resolve(path);
    if(relative===source||relative.startsWith(source+"/")||relative.startsWith(source+"\\"))return mismatch();
  }
  const asyncMode=inspectSource(businessPath);
  const before=await managementInventory(source,businessPath);
  if(before.running||before.unassignedRepositories)rejectManagement("MANAGEMENT_DRAIN_REQUIRED");
  await createBackup({root:source,businessDatabase:businessPath},checkpoint);
  if(!(await verifyBackup(checkpoint)).ok)return mismatch();
  const restored=await restoreBackup(checkpoint,target);
  const path=restored.business_database??mismatch();
  const blob=new LocalBlobProvider(join(target,"cas"));
  const db=AsyncProviderStateDatabase.from(new BunSqliteStateProvider({dsn:"sqlite://"+path}));
  let local:SqliteStore|undefined;
  try {
    const store=asyncMode?await AsyncBusinessStore.open(db):(local=new SqliteStore(path,restored.factory_database));
    const ledger=new CommandLedger(db);
    await new ResourceManager(ledger,blob).open();
    const authority=await ledger.status();
    if(authority.writer)await ledger.freeze(authority.epoch);
    const development=new MachineDevelopment({root:target,store,blob});
    const pending:string[]=[];
    const rows=await db.query("SELECT m.machine_id,m.state,u.status AS unit_status,b.status AS business_status FROM machine_development m LEFT JOIN business_units u ON u.id=m.machine_id LEFT JOIN business_systems b ON b.id=m.business_system_id").all();
    let converted=0;
    for(const row of rows){
      if(row.unit_status==="archived"||row.business_status!=="active"){
        pending.push(fingerprint(row.machine_id));
        continue;
      }
      const record=await development.migrateVersions(row.machine_id,{role:"foreman",id:"foreman"});
      if(!record.state.versions)return mismatch();
      for(const digest of await machineRevisionObjects(blob,record.state)) {
        if(!await blob.head(digest))return mismatch();
      }
      if(!JSON.parse(row.state).versions)converted++;
    }
    const after=await managementInventory(target,path);
    for(const [table,count] of Object.entries(before.counts))if(after.counts[table]!==count)return mismatch();
    for(const prior of before.history)if(prior.bare && prior.digest!==after.history.find(h=>h.key===prior.key)?.digest)return mismatch();
    const frozen=await freezeAuthority(ledger);
    return {format:"mao.staged-factory/1",converted,pending,receipt:frozen,counts:after.counts,
      historyVerified:true,missingSecrets:restored.secrets_missing.length,dbPath:path};
  } finally {local?.close();await db.close();}
}

async function main() {
  const [action,location,artifact,destination,...extra]=process.argv.slice(2);
  if(!location||!artifact)throw Error("Provide an explicit factory root and a backup directory or receipt path");
  const root=resolve(location);
  if(action==="stage" && destination){
    const result=await stageCutover(root,resolve(artifact),resolve(destination),extra[0]?resolve(extra[0]):undefined);
    console.log(JSON.stringify(result,null,2));
    return;
  }
  if(action!=="freeze"&&action!=="activate")throw Error("Expected stage, freeze or activate");
  const path=resolve(artifact);
  if(action==="freeze"&&existsSync(path))throw Error("Receipt path must be new");
  const env={...process.env};
  if(!env.MAO_STATE_PROVIDER&&env.MAO_STORAGE_MODE!=="production"||env.MAO_STATE_PROVIDER==="sqlite"){
    const business=env.BUSINESS_DB_PATH??join(root,"factory.db");
    if(!existsSync(business))return mismatch();
    env.MAO_SQLITE_DSN="sqlite://"+resolve(business);
  }
  const storage=createAsyncStorageProviders({root,env});
  try {
    const db=AsyncProviderStateDatabase.from(storage.state);
    const ledger=new CommandLedger(db);
    const flags=[destination,...extra];
    if(action==="freeze"){
      const value=await freezeAuthority(ledger);
      writeFileSync(path,JSON.stringify(value)+"\n",{flag:"wx",mode:0o600});
      console.log(JSON.stringify({phase:"frozen",epoch:value.epoch}));
    }else{
      const value=JSON.parse(readFileSync(path,"utf8"));
      const epoch=await acceptAuthority(ledger,value.receipt??value,{oldWriterIsolated:flags.includes("--old-writer-isolated"),
        continuityVerified:flags.includes("--continuity-verified")});
      console.log(JSON.stringify({phase:"active",epoch}));
    }
  } finally {await closeAsyncStorage(storage);}
}
if(import.meta.main)await main();
