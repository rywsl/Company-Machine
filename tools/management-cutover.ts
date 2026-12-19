import { Database } from "bun:sqlite";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createBackup, restoreBackup, verifyBackup } from "../backend/src/backup";
import { SqliteStore } from "../backend/src/db";
import { AsyncBusinessStore } from "../backend/src/async-db";
import { CommandLedger, fingerprint, lockSuffix, rejectManagement } from "../backend/src/management-command";
import { ResourceManager } from "../backend/src/management-resources";
import { MachineGit } from "../backend/src/machine-git";
import type { MachineDevelopmentState } from "../backend/src/machine-development-types";
import { managementRetention } from "../backend/src/management-retention";
import { assertIdentifier } from "../backend/src/sql";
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
  // Read the complete catalog under the authority lock, including grants, Git delivery fences and archived sessions.
  const catalog=await db.query<{name:string}>(db.dialect==="mysql"
    ? "SELECT TABLE_NAME AS name FROM information_schema.tables WHERE table_schema=DATABASE() AND table_type='BASE TABLE'"
    : db.dialect==="postgres" ? "SELECT table_name AS name FROM information_schema.tables WHERE table_schema=current_schema() AND table_type='BASE TABLE'"
      : "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'").all();
  const evidence=[];
  for(const name of Array.from(catalog,t=>assertIdentifier(t.name)).sort()){
    const safeTable=db.dialect==="mysql"?"`"+name+"`":'"'+name+'"';
    const rows=await db.query(`SELECT * FROM ${safeTable}`).all();
    const hashes=Array.from(rows,row=>fingerprint(Object.entries(row).sort(([a],[b])=>a<b?-1:a>b?1:0)
      .map(([column,value])=>[column,typeof value==="bigint"?{bigint:String(value)}:
        value instanceof Uint8Array?{binary:Buffer.from(value).toString("base64")}:value])));
    evidence.push([name,fingerprint(hashes.sort())]);
  }
  return {format:"mao.frozen-authority/1",epoch,digest:fingerprint([epoch,evidence])};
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
    if(asyncMode)await AsyncBusinessStore.open(db);
    else local=new SqliteStore(path,restored.factory_database);
    const ledger=new CommandLedger(db);
    await new ResourceManager(ledger,blob).open();
    const authority=await ledger.status();
    if(authority.writer)await ledger.freeze(authority.epoch);
    const rows=await db.query("SELECT machine_id,state,revision FROM machine_development").all();
    let converted=0;
    for(const row of rows){
      const state=JSON.parse(row.state) as MachineDevelopmentState;
      // Maintenance may convert archived records. Never reactivate a business or manufacture a live actor grant.
      if(!state.versions){
        const git=new MachineGit(target,row.machine_id,blob,false);
        await git.openVersions(state);
        await git.seal(state);
        const result=await db.query(`UPDATE machine_development SET revision=revision+1,state=?
          WHERE machine_id=? AND revision=? AND state=? AND EXISTS(SELECT 1 FROM management_authority WHERE id=1 AND phase='frozen')`)
          .run(JSON.stringify(state),row.machine_id,row.revision,row.state);
        if(result.changes!==1)return mismatch();
        converted++;
      }
    }
    if(!(await managementRetention(target,path)).ok)return mismatch();
    const after=await managementInventory(target,path);
    for(const [table,count] of Object.entries(before.counts))if(after.counts[table]!==count)return mismatch();
    for(const prior of before.history)if(prior.bare && prior.digest!==after.history.find(h=>h.key===prior.key)?.digest)return mismatch();
    const frozen=await freezeAuthority(ledger);
    return {format:"mao.staged-factory/1",converted,pending:[],receipt:frozen,counts:after.counts,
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
