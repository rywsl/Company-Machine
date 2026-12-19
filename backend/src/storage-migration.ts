import { createHash, createHmac } from "node:crypto";
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { providerProfilesSchema, providerRunPlansSchema } from "./provider-business-schema";
import { assertObjectiveOperationsResolved } from "./backup";
import { FactoryError } from "./legacy/errors";
import { canonicalJson, digestFile, randomBearerToken, randomUuid, utcIso, SystemClock, type Clock } from "./legacy/foundation";
import { S3BlobProvider } from "./storage-s3";
import { ManagedDatabase } from "./sqlite";
import { VaultStore, openBaoVaultKey } from "./vault";
import { managementRetention } from "./management-retention";
import { ProviderError } from "./provider-errors";
import type { AsyncStorageProviders, StorageProviders } from "./storage-factory";
import { normalizeSql } from "./storage-sql";
import { assigned } from "./execution-model";
import { fingerprint, lockSuffix, rejectManagement } from "./management-command";
import { AsyncProviderStateDatabase, type AsyncStateDatabase } from "./state-database";
import { assertIdentifier } from "./sql";

export type FrozenReceipt={epoch:string;digest:string} & (
  {format:"mao.frozen-authority/1"} | {format:"mao.frozen-authority/2";storageDigest:string}
);
const mismatch=():never=>rejectManagement("MANAGEMENT_RECOVERY_REQUIRED");
const rowFingerprint=(row:Record<string,unknown>)=>fingerprint(Object.entries(row).sort(([a],[b])=>a<b?-1:a>b?1:0)
  .map(([column,value])=>[column,typeof value==="bigint"?{bigint:String(value)}:
    value instanceof Uint8Array?{binary:Buffer.from(value).toString("base64")}:value]));
export async function frozenAuthorityReceipt(db:AsyncStateDatabase, inspect?:(name:string,rows:Array<Record<string,unknown>>)=>void):Promise<FrozenReceipt> {
  const a=await db.query("SELECT * FROM management_authority WHERE id=1"+(db.dialect==="sqlite"?"":lockSuffix(db))).get();
  if(a?.phase!=="frozen") return mismatch();
  const epoch=a.incarnation+"."+a.generation;
  // Read the complete catalog under the authority lock, including grants, Git delivery fences and archived sessions.
  const catalog=await db.query<{name:string}>(db.dialect==="mysql"
    ? "SELECT TABLE_NAME AS name FROM information_schema.tables WHERE table_schema=DATABASE() AND table_type='BASE TABLE'"
    : db.dialect==="postgres" ? "SELECT table_name AS name FROM information_schema.tables WHERE table_schema=current_schema() AND table_type='BASE TABLE'"
      : "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'").all();
  const evidence=[];
  let storageDigest:string|undefined;
  for(const name of Array.from(catalog,t=>assertIdentifier(t.name)).sort()){
    const safeTable=db.dialect==="mysql"?"`"+name+"`":'"'+name+'"';
    const rows=await db.query(`SELECT * FROM ${safeTable}`).all();
    if(name==="management_cutovers") {
      const entry=rows.find(item=>item.epoch===epoch);
      if(entry)storageDigest=fingerprint(entry.manifest);
    }
    const hashes=Array.from(rows,rowFingerprint);
    inspect?.(name,Array.from(rows,row=>({...row})));
    evidence.push([name,fingerprint(hashes.sort())]);
  }
  const digest=fingerprint([epoch,evidence]);
  if(storageDigest)return {format:"mao.frozen-authority/2",epoch,digest,storageDigest};
  if(epoch.startsWith("cutover-"))return mismatch();
  return {format:"mao.frozen-authority/1",epoch,digest};
}

export interface StorageMigrationOptions {
  root: string;
  sourceDatabase?: string;
  factoryDatabase?: string;
  sourceCas?: string;
  sourceVault?: VaultStore;
  sourceVaultPath?: string;
  sourceVaultKeyPath?: string;
  target: StorageProviders;
  dryRun?: boolean;
  clock?: Clock;
}

export type AsyncMigrationOptions = Omit<StorageMigrationOptions, "target"> & { target: AsyncStorageProviders; asyncTarget: true };

export interface StorageMigrationReport {
  schema: "mao.storage-migration/1";
  source: { state: string; blob: string; secret: string };
  target: { state: string; blob: string; secret: string };
  tables: Array<{ name: string; rows: number; digest: string }>;
  blobs: { count: number; digest: string };
  secrets: { count: number; digest: string };
  digest: string;
  dryRun: boolean;
  switched: boolean;
  requiresActivation?: boolean;
  consolidated?: boolean;
  receipt?: FrozenReceipt;
}

type SqliteTable = { name: string; sql: string };
type SqliteColumn = { name: string; pk?:number };
type TableSnapshot = {
  table: SqliteTable; columns: string[]; primaryKey:string[]; references: string[]; rows: Array<Record<string, unknown>>;
  indexed: Set<string>; uniqueIndexes: string[];
};

function stopMigration(reason: string,table?:string): never {
  throw new ProviderError("MIGRATE_UNSUPPORTED", "Storage migration requires a frozen, drained source and an empty target", { reason,...(table?{table}:{}) });
}

/** Change only the staged snapshot. The source stays frozen and can still be restored before target activation. */
function fenceSnapshot(tables: TableSnapshot[], now: number, requireAuthority:boolean) {
  const rows = (name: string) => tables.find(t => t.table.name === name)?.rows ?? [];
  const [authority] = rows("management_authority");
  if (!authority && !requireAuthority && !tables.some(t => ["management_commands","management_git_repositories","execution_hosts","execution_tasks"].includes(t.table.name))) return;
  if (!authority || authority.id!==1 || rows("management_authority").length!==1 || authority.phase !== "frozen") stopMigration("management_not_frozen");
  if (rows("execution_tasks").some(row => assigned.some(state => row.state === state) || row.state==="result_unknown")
    || ["business_runs","unit_runs","machine_attempts"].some(table => rows(table).some(row=>row.status==="running"))
    || rows("deliveries").some(row=>row.status==="delivering")
    || rows("foreman_outbox").some(row=>row.status==="claimed"||row.status==="processing"))stopMigration("execution_not_drained");
  const sourceEpoch = authority.incarnation+"."+authority.generation;
  if(sourceEpoch.startsWith("stage-")) {
    const locks=tables.find(t=>t.table.name==="management_fences")!;
    locks.rows=locks.rows.filter(row=>!String(row.lock_id).startsWith("stage:"));
  }
  authority.incarnation = (requireAuthority?"cutover-":"")+randomUuid();
  authority.generation = Number(authority.generation) + 1;
  authority.changed_at = now;
  for (const row of rows("management_effects")) {
    if (row.state !== "dispatching" && row.state!=="authorized") continue;
    // Only the drained authority itself can prove that no push was claimed. Historical
    // restores change epoch and mark their outstanding effects uncertain before migration.
    const unsent = row.operation==="git.push" && row.state==="authorized" &&
      row.fence===0 && row.authority_epoch===sourceEpoch;
    row.state = unsent ? "cancelled" : "uncertain";
    row.expires_at=null;
    row.updated_at=now;
  }
  for (const row of rows("management_conflicts")) row.owner_token=row.expires_at=null;
  for (const row of rows("execution_invites")) row.expires_at = 0;
  for (const row of rows("execution_hosts")) {
    const entry = JSON.parse(String(row.body));
    entry.epoch = entry.tokenHash = entry.challenge = "";
    entry.challengeUntil = entry.host.lastSeen = 0;
    entry.host.grantVersion++;
    entry.host.state = entry.host.local ? "offline" : "revoked";
    row.body = canonicalJson(entry);
  }
  for (const row of rows("execution_bindings")) {
    const binding = JSON.parse(String(row.body));
    row.body = canonicalJson({ ...binding, revoked: true, version: binding.version + 1 });
  }
  for (const row of rows("management_git_repositories")) {
    row.grants_json = "[]";
    if (row.remote_json) row.remote_json = canonicalJson({ ...JSON.parse(String(row.remote_json)), expiresAt: 0 });
    row.generation = Number(row.generation) + 1;
  }
}

type CutoverManifest={
  providers:string;
  objects:Array<{digest:string;size:number}>;
  references:string[];
  vaultProof:string;
};
const proofKey=(epoch:string)=>"vault://secret/mao-cutover-"+epoch;

async function vaultProof(key:string,references:string[],read:(ref:string)=>Promise<string|undefined>|string|undefined) {
  const hmac=createHmac("sha256",key);
  for(const ref of references) {
    const value=await read(ref);
    if(!value)return mismatch();
    hmac.update(canonicalJson([ref,value]));
  }
  return hmac.digest("hex");
}

/** Only the isolated destination gets the activation manifest. No credentials are written to SQL or a CLI report. */
async function prepareCutover(tables:TableSnapshot[],target:AsyncStorageProviders,objects:CutoverManifest["objects"],references:string[],vault?:VaultStore) {
  const authority=tables.find(t=>t.table.name==="management_authority")!.rows[0];
  const epoch=authority.incarnation+"."+authority.generation;
  if(!target.locationDigest)return mismatch();
  const key=randomBearerToken();
  const manifest:CutoverManifest={providers:target.locationDigest,objects,references,
    vaultProof:await vaultProof(key,references,ref=>vault?.get(ref))};
  let table=tables.find(t=>t.table.name==="management_cutovers");
  if(!table){
    table={table:{name:"management_cutovers",sql:"CREATE TABLE management_cutovers(epoch VARCHAR(96) PRIMARY KEY,manifest TEXT NOT NULL)"},
      columns:["epoch","manifest"],references:[],rows:[],indexed:new Set(["epoch"]),uniqueIndexes:[],primaryKey:["epoch"]};
    tables.push(table);
  }
  table.rows.push({epoch,manifest:canonicalJson(manifest)});
  return {epoch,key,manifest};
}

/** Re-read every object from its origin outside the SQL transaction. The transaction
 * then checks that the manifest and the complete SQL snapshot still match the receipt. */
export async function verifyCutoverStorage(target:AsyncStorageProviders,receipt:FrozenReceipt) {
  if(receipt.format!=="mao.frozen-authority/2"||!target.locationDigest)return mismatch();
  try {
    const [row]=await target.state.query<{manifest:string}>("SELECT manifest FROM management_cutovers WHERE epoch=?",[receipt.epoch]);
    if(!row || fingerprint(row.manifest)!==receipt.storageDigest)return mismatch();
    const manifest:CutoverManifest=JSON.parse(row.manifest);
    if(manifest.providers!==target.locationDigest)return mismatch();
    for(const {digest,size} of manifest.objects) {
      if(!/^sha256:[0-9a-f]{64}$/.test(digest)||!Number.isSafeInteger(size)||size<0)return mismatch();
      if(target.blob instanceof S3BlobProvider)await target.blob.verifyRemoteDigest(digest,size);
      else if(target.blob.kind!=="local" || (await target.blob.head(digest))?.size!==size ||
        await digestFile(target.blob.blobPath(digest))!==digest)return mismatch();
    }
    const key=await target.secret.get(proofKey(receipt.epoch));
    if(!key||!(/^[a-f0-9]{64}$/.test(key))||
      await vaultProof(key,manifest.references,ref=>target.secret.get(ref))!==manifest.vaultProof)return mismatch();
  }catch{return mismatch();}
}

function vaultForMigration(root:string,options:StorageMigrationOptions|AsyncMigrationOptions) {
  if(options.sourceVault)return options.sourceVault;
  const path=options.sourceVaultPath??join(root,"vault.json");
  if(!existsSync(path))return undefined;
  const keyPath=options.sourceVaultKeyPath??join(root,"vault.key");
  // Never let the normal fresh-install constructor replace a missing or damaged recovery key.
  if(process.env.MAO_VAULT_KEY)return new VaultStore(path,keyPath);
  if(!existsSync(keyPath))stopMigration("source_key_missing");
  const key=readFileSync(keyPath);
  if(key.length!==32)stopMigration("source_key_invalid");
  return new VaultStore(path,keyPath,undefined,{MAO_VAULT_KEY:key.toString("hex")} as NodeJS.ProcessEnv);
}

function verifyLegacySource(root:string,tables:TableSnapshot[],refs:string[]){
  const rows=(table:string)=>tables.find(item=>item.table.name===table)?.rows??[];
  const repositories=new Set<string>();
  for(const machine of rows("machine_development")){
    if(!JSON.parse(String(machine.state)).versions)stopMigration("machine_history_not_staged");
    repositories.add(createHash("sha256").update(String(machine.machine_id)).digest("hex"));
  }
  const dir=join(root,"machine-git");
  if(existsSync(dir)&&readdirSync(dir).some(name=>/^[a-f0-9]{64}$/.test(name)&&!repositories.has(name)))
    stopMigration("machine_history_unassigned");
  const known=new Set(refs);
  for(const profile of rows("async_harness_profiles"))
    if(profile.secret_ref&&!known.has(String(profile.secret_ref)))stopMigration("source_secret_missing","async_harness_profiles");
  for(const repo of rows("management_git_repositories"))if(repo.remote_json){
    const remote=JSON.parse(String(repo.remote_json));
    if(remote.secretRef&&!known.has(remote.secretRef))stopMigration("source_secret_missing");
  }
  for(const request of rows("secret_requests"))if(request.status==="available"&&!known.has(String(request.vault_ref)))
    stopMigration("source_secret_missing");
}

/** Project only the frozen copy. Local archives may have created some of the
 * provider tables already. Never let a second record silently replace a binding. */
function projectProviderState(tables:TableSnapshot[],now:string) {
  const byName=new Map(tables.map(t=>[t.table.name,t]));
  const rows=(name:string)=>byName.get(name)?.rows??[];
  const ensure=(name:string,schema:string)=>{
    const prior=byName.get(name);
    if(prior)return prior;
    const scratch=new ManagedDatabase(":memory:");
    try {
      scratch.exec(schema);
      const [created]=sourceTables(scratch);
      if(created.table.name!==name)stopMigration("provider_schema_mismatch",name);
      tables.push(created);
      byName.set(name,created);
      return created;
    } finally {scratch.close();}
  };

  const profiles=rows("harness_profiles");
  if(profiles.length) {
    const target=ensure("async_harness_profiles",providerProfilesSchema);
    const prior=new Map(target.rows.map(row=>[row.id,row]));
    for(const p of profiles) {
      const settings=canonicalJson({context_tokens:p.context_tokens,context:p.context_tokens,max_turns:p.max_turns,
        thinking_effort:p.thinking_effort||null,verification:JSON.parse(String(p.verification??"{}"))});
      // Keep the original revision timestamp. It is part of the publication's
      // configuration digest. No native cursor or login is inferred from it.
      const row:Record<string,unknown>={id:p.id,runtime:p.runtime,role:p.role,interface_type:p.interface_type,
        base_url:p.base_url,model:p.model,mode:p.mode,execution_mode:p.execution_mode,image:p.image,image_origin:p.image_origin,
        network:p.network,harness_access:p.harness_access,secret_ref:p.secret_ref,settings,updated_at:p.updated_at};
      if(Object.keys(row).some(key=>!target.columns.includes(key)))stopMigration("provider_schema_mismatch",target.table.name);
      const existing=prior.get(p.id);
      if(!existing)target.rows.push(row);
      else if(canonicalJson({...existing,settings:canonicalJson(JSON.parse(String(existing.settings)))})!==canonicalJson(row))
        stopMigration("provider_profile_conflict",target.table.name);
    }
  }

  // Falling back to today's graph would change a queued run. A run explicitly
  // created without dispatch must not become dispatchable during the conversion.
  const graphs=rows("business_run_graphs");
  if(graphs.length) {
    const target=ensure("async_business_run_plans",providerRunPlansSchema);
    const plans=new Map(target.rows.map(plan=>[plan.run_id,plan]));
    const history=new Map(rows("management_releases").map(row=>[row.run_id,row]));
    const authorized=new Set(rows("business_run_dispatch").map(row=>row.run_id));
    for(const run of graphs) {
      const prior=plans.get(run.run_id);
      const edges=JSON.parse(String(run.edges));
      if(!Array.isArray(edges))stopMigration("run_graph_invalid",target.table.name);
      const release=history.get(run.run_id);
      if(release) {
        const manifest=JSON.parse(String(release.manifest));
        if(fingerprint(manifest)!==release.release_id || manifest.graphDigest!==fingerprint(edges))
          stopMigration("run_graph_invalid","business_run_graphs");
      }
      const allowed=authorized.has(run.run_id)?1:0;
      if(!prior)target.rows.push({run_id:run.run_id,edges:run.edges,dispatch_allowed:allowed});
      else if(prior.dispatch_allowed!==allowed || canonicalJson(JSON.parse(String(prior.edges)))!==canonicalJson(edges))
        stopMigration("provider_plan_conflict",target.table.name);
    }
  }

  const captured=new Set(rows("async_business_run_plans").map(row=>row.run_id));
  const pending=new Set(rows("unit_runs").filter(row=>["queued","paused","waiting_resources"].includes(String(row.status))).map(row=>row.run_id));
  for(const run of rows("business_runs")) {
    if(!captured.has(run.id)&&pending.has(run.id)&&!["completed","cancelled"].includes(String(run.status)))
      stopMigration("run_graph_missing","business_runs");
  }

  const grants=byName.get("runtime_permission_grants");
  if(grants?.columns.includes("grant")) {
    if(grants.columns.includes("grant_json"))stopMigration("provider_schema_mismatch",grants.table.name);
    grants.table.sql=grants.table.sql.replace(/\bgrant\b(?=\s+TEXT\b)/i,"grant_json");
    grants.columns[grants.columns.indexOf("grant")]="grant_json";
    for(const row of grants.rows){row.grant_json=row.grant;delete row.grant;}
  }

  const boundary=rows("business_sequences").find(row=>row.name==="foreman_session_reset");
  if(boundary) {
    const kv=byName.get("platform_kv")??stopMigration("provider_schema_mismatch","platform_kv");
    const key="foreman_session_reset";
    const current=kv.rows.find(row=>row.key===key);
    const queueSeq=Number(boundary.value);
    const saved=current?Number(JSON.parse(String(current.value)).queueSeq):0;
    if(!Number.isSafeInteger(queueSeq)||!Number.isSafeInteger(saved))stopMigration("invalid_session_reset",kv.table.name);
    if(!current||saved<queueSeq) {
      const value=canonicalJson({queueSeq});
      if(current)Object.assign(current,{value,updated_at:now});
      else kv.rows.push({key,value,updated_at:now});
    }
  }
}

const sourceSignature=(tables:TableSnapshot[])=>digest(tables.map(t=>[t.table,t.uniqueIndexes,tableDigest(t.rows)]));

function stagedDatabaseDigest(file:string,epoch?:string) {
  const db=new ManagedDatabase(file,{readonly:true,safeIntegers:true});
  try {
    db.exec("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON");
    return db.transaction(()=>{
      if(db.query("PRAGMA quick_check").get()?.quick_check!=="ok")return mismatch();
      const schema=db.query("SELECT type,name,sql FROM sqlite_schema ORDER BY type,name").all();
      return fingerprint(schema.map(entry=>{
        if(entry.type!=="table")return [rowFingerprint(entry),null];
        const rows=db.query(`SELECT * FROM ${identifier(entry.name)}`).all();
        // The seal is written together with its stage incarnation. Canonicalize
        // those two fields only to avoid a circular dependency on the seal.
        const hashes:string[]=[];
        for(const row of rows) {
          if(epoch&&entry.name==="management_fences"&&String(row.lock_id).startsWith("stage:"))continue;
          if(epoch&&entry.name==="management_authority"&&Number(row.id)===1)row.incarnation=epoch.split(".")[0];
          hashes.push(rowFingerprint(row));
        }
        return [rowFingerprint(entry),fingerprint(hashes.sort())];
      }));
    })();
  } finally {db.close();}
}

/** Seal only the restored copy. The epoch binds this marker to its SQL receipt.
 * Compare logical SQLite contents, including WAL records, not database file bytes. */
export async function localStageMarker(root:string,business:string,epoch:string) {
  try {
    const factory=join(root,"factory.db");
    // SQLite may canonicalize the parent directory (e.g. /var to /private/var).
    // Keep the final file itself subject to lstat, including for split stores.
    const location=relative(realpathSync(root),join(realpathSync(dirname(business)),basename(business)));
    const split=location==="business.db";
    if(!split&&location!=="factory.db")return mismatch();
    for(const file of new Set([business,factory])) {
      if(!lstatSync(file).isFile()||!(await managementRetention(root,file)).ok)return mismatch();
    }
    const warehouse=split?stagedDatabaseDigest(factory):null;
    const state=stagedDatabaseDigest(business,epoch);
    // Retention verifies every physical digest. Include the exact retained set,
    // so deletion of an optional historical object is detected as well.
    const objects=blobRecords(join(root,"cas")).map(item=>[item.digest,item.size]);
    const repos:Array<[string,string]>=[];
    const visit=async(relative:string)=>{
      const path=join(root,relative);
      const item=lstatSync(path,{throwIfNoEntry:false});
      if(!item&&relative==="machine-git")return;
      if(item?.isFile())repos.push([relative,await digestFile(path)]);
      else if(item?.isDirectory()) {
        repos.push([relative,"directory"]);
        for(const name of readdirSync(path).sort())await visit(relative+"/"+name);
      } else return mismatch();
    };
    await visit("machine-git");
    return "stage:"+fingerprint([epoch,state,warehouse,objects,repos]).slice(7);
  } catch {return mismatch();}
}

/** Merge only proven identities. A conflicting legacy key must never replace a business row. */
function consolidateSnapshots(business:TableSnapshot[],factory:TableSnapshot[]) {
  const merged=new Map(business.map(t=>[t.table.name.toLowerCase(),t]));
  for(const legacy of factory){
    const name=legacy.table.name;
    const current=merged.get(name.toLowerCase());
    if(!current){merged.set(name.toLowerCase(),legacy);continue;}
    if(legacy.table.sql!==current.table.sql || canonicalJson(legacy.uniqueIndexes)!==canonicalJson(current.uniqueIndexes))
      stopMigration("split_schema_conflict",name);
    if(!legacy.rows.length)continue;
    if(!current.rows.length){current.rows=legacy.rows;continue;}
    if(!current.primaryKey.length){
      if(tableDigest(current.rows)!==tableDigest(legacy.rows))stopMigration("split_unkeyed_conflict",name);
      continue;
    }
    const key=(row:Record<string,unknown>)=>{
      const values=current.primaryKey.map(k=>row[k]);
      if(values.includes(null))stopMigration("split_null_key",name);
      return canonicalJson(values);
    };
    const existing=new Map(current.rows.map(row=>[key(row),canonicalJson({...row})]));
    for(const row of legacy.rows){
      const prior=existing.get(key(row));
      if(prior===undefined)current.rows.push(row);
      else if(prior!==canonicalJson({...row}))stopMigration("split_row_conflict",name);
    }
    // Check secondary uniqueness before the target is touched, including multi-column indexes.
    const check=new ManagedDatabase(":memory:");
    try {
      check.exec("PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=OFF");
      check.exec(current.table.sql);
      for(const sql of current.uniqueIndexes)check.exec(sql);
      const safeTable=identifier(name);
      const insert=check.query(`INSERT INTO ${safeTable} VALUES (${current.columns.map(()=>"?").join(",")})`);
      for(const row of current.rows)insert.run(...current.columns.map(c=>row[c] as string|number|null));
    } catch {stopMigration("split_constraint_conflict",name);}
    finally {check.close();}
  }
  return [...merged.values()];
}

const remoteIdentifier = (name: string, mysql: boolean) => mysql ? "`" + identifier(name).slice(1,-1) + "`" : identifier(name);

/** Use native Bun SQL for remote cutover. Do not stamp provider schema migrations for imported tables. */
async function importTables(target: AsyncStorageProviders, tables: TableSnapshot[]) {
  const { state } = target;
  const dialect = state.kind;
  const mysql = dialect === "mysql";
  const quote = (value: string) => remoteIdentifier(value, mysql);
  const existing = await state.query<{name:string}>(mysql
    ? "SELECT TABLE_NAME AS name FROM information_schema.tables WHERE table_schema=DATABASE()"
    : dialect === "postgres" ? "SELECT table_name AS name FROM information_schema.tables WHERE table_schema=current_schema()"
      : "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'");
  if (existing.length) stopMigration("target_not_empty");
  for (const {table,indexed,uniqueIndexes} of tables) {
    let sql = table.sql;
    if (dialect === "postgres") sql = normalizeSql(sql, dialect);
    if (mysql) {
      // Derive key columns from the SQLite catalog. Other text includes JSON documents that must not be narrowed.
      sql = sql.replace(/\b([a-zA-Z_][a-zA-Z0-9_]*)\s+TEXT\b/gi, (_,name:string) =>
        name + (indexed.has(name) || ["business_system_id","target_kind","target_id","signal_id"].includes(name) ? " VARCHAR(128)" : " LONGTEXT"));
      sql = sql.replace(/\bLONGTEXT(\s+NOT NULL)?\s+DEFAULT\s+('[^']*')/gi, (_,required="",value:string) =>
        "LONGTEXT"+required+" DEFAULT ("+value+")");
      sql = normalizeSql(sql, dialect);
    }
    try {
      await state.execute(sql);
      for (const index of uniqueIndexes) await state.execute(index);
    } catch (error) {
      if (error instanceof ProviderError) throw new ProviderError(error.code, error.message, { ...error.detail, table: table.name });
      throw error;
    }
  }
  await state.transaction(async tx => {
    for (const {table,columns,rows} of tables) {
      if (!rows.length) continue;
      const safeTable = quote(table.name);
      const sql = `INSERT INTO ${safeTable} (${columns.map(quote).join(",")}) VALUES (${columns.map(()=>"?").join(",")})`;
      for(const row of rows)await tx.execute(sql,columns.map(name=>row[name]??null));
      if(dialect==="postgres") {
        const generated = /\b([a-z_][a-z_0-9]*)\s+INTEGER\s+PRIMARY\s+KEY/i.exec(table.sql);
        if (generated) {
          const column=generated[1];
          const max=rows.reduce((value,row)=>Math.max(value,Number(row[column])),1);
          await tx.query("SELECT setval(pg_get_serial_sequence(?, ?), ?, true)",[table.name,column,max]);
        }
      }
    }
  });
}

function typedRows(rows:Array<Record<string,unknown>>, table: TableSnapshot) {
  // Bun.SQL may return BIGINT as a decimal string. Do not coerce numeric-looking TEXT.
  const numeric = table.columns.filter(col => table.rows.some(row => typeof row[col] === "number") &&
    table.rows.every(row => row[col] === null || typeof row[col] === "number"));
  for(const row of rows) for(const col of numeric) {
    if(typeof row[col] === "string" && /^-?\d+$/.test(row[col] as string) && Number.isSafeInteger(Number(row[col]))) row[col]=Number(row[col]);
  }
  return rows;
}

const digest = (value: unknown): string => `sha256:${createHash("sha256").update(canonicalJson(value)).digest("hex")}`;
const identifier = (value: string): string => {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(value)) throw new ProviderError("PROVIDER_CONFIG_INVALID", "storage identifier is invalid", { value });
  return `"${value}"`;
};

function files(root: string): string[] {
  if (!existsSync(root)) return [];
  const output: string[] = [];
  const walk = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true }) as Array<{ name: string; isDirectory(): boolean; isFile(): boolean }>) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) output.push(path);
    }
  };
  walk(root);
  return output.sort();
}

function blobRecords(root: string): Array<{ digest: string; path: string; size: number }> {
  const base = join(root, "sha256");
  return files(base).flatMap((path) => {
    const relative = path.slice(base.length + 1).replaceAll("\\", "/").split("/");
    if (relative.length !== 2 || !/^[0-9a-f]{2}$/.test(relative[0]) || !/^[0-9a-f]{62}$/.test(relative[1])) return [];
    return [{ digest: `sha256:${relative[0]}${relative[1]}`, path, size: statSync(path).size }];
  });
}

function sourceTables(database: ManagedDatabase): TableSnapshot[] {
  const tables = database.query<SqliteTable>("SELECT name,sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all();
  return tables.flatMap((table) => {
    if (!table.sql) return [];
    const schema = database.query<SqliteColumn>(`PRAGMA table_info(${identifier(table.name)})`).all();
    const columns=schema.map(c=>c.name);
    const primaryKey=schema.filter(c=>c.pk).sort((a,b)=>a.pk!-b.pk!).map(c=>c.name);
    const keys = database.query<{table:string; from:string}>(`PRAGMA foreign_key_list(${identifier(table.name)})`).all();
    const references = keys.map(({ table: referenced }) => referenced.toLowerCase());
    const indexed = new Set(keys.map(key => key.from));
    const indexes = database.query<{name:string;unique:number;origin:string}>(`PRAGMA index_list(${identifier(table.name)})`).all();
    const uniqueIndexes: string[] = [];
    for (const index of indexes) {
      for (const col of database.query<SqliteColumn>(`PRAGMA index_info(${identifier(index.name)})`).all()) if (col.name) indexed.add(col.name);
      if (index.unique && index.origin === "c") {
        const sql = database.query<{sql:string}>("SELECT sql FROM sqlite_master WHERE type='index' AND name=?").get(index.name)?.sql;
        if (sql) uniqueIndexes.push(sql);
      }
    }
    const rows = database.query<Record<string, unknown>>(`SELECT * FROM ${identifier(table.name)}`).all();
    return [{ table, columns, primaryKey, references, rows, indexed, uniqueIndexes:uniqueIndexes.sort() }];
  });
}

function orderTables(tables: TableSnapshot[], target: StorageProviders["config"]["state"]): TableSnapshot[] {
  if (target === "sqlite") return tables;
  const pending = new Map(tables.map((entry) => [entry.table.name.toLowerCase(), entry]));
  const ordered: TableSnapshot[] = [];
  while (pending.size) {
    const ready = [...pending].find(([name, { references }]) => references.every((reference) => reference === name || !pending.has(reference)));
    if (!ready) {
      throw new ProviderError("MIGRATE_UNSUPPORTED", "remote migration has cyclic foreign key dependencies", {
        reason: "cyclic_foreign_keys", tables: [...pending.values()].map(({ table }) => table.name),
      });
    }
    pending.delete(ready[0]);
    ordered.push(ready[1]);
  }
  return ordered;
}

function assertObjectiveMigrationSafe(source: ManagedDatabase, known: ReadonlySet<string>, at: string): void {
  const refuse = (reason: string): never => {
    throw new ProviderError("MIGRATE_UNSUPPORTED", "目标状态仍需要完成停机或移交，不能迁移到远程数据库", { reason });
  };
  if (known.has("objective_restore_state") && source.query(`
    SELECT 1 FROM objective_restore_state WHERE singleton=1 AND COALESCE(accepted_at,'')='' LIMIT 1
  `).get()) refuse("restore_needs_acceptance");
  if (known.has("objectives") && source.query(`
    SELECT 1 FROM objectives WHERE state='active' AND json_extract(grant_json,'$.expires_at')>? LIMIT 1
  `).get(at)) refuse("active_objective_grant");
  if (known.has("objective_cycles") && source.query(`
    SELECT 1 FROM objective_cycles WHERE state IN ('discovering','executing') LIMIT 1
  `).get()) refuse("unfinished_objective_cycle");
  if (known.has("runs")) {
    if (source.query(`
      SELECT 1 FROM runs WHERE state IN ('PENDING','RUNNING','FAILING','CANCELLING') AND json_extract(trigger,'$.on')='objective' LIMIT 1
    `).get()) refuse("unfinished_objective_run");
    if (known.has("execution_origins") && source.query(`
      SELECT 1 FROM runs JOIN execution_origins AS origin ON origin.kind='run' AND origin.execution_id=runs.id
      WHERE runs.state IN ('PENDING','RUNNING','FAILING','CANCELLING') LIMIT 1
    `).get()) refuse("unfinished_objective_run");
    if (known.has("run_requests") && source.query(`
      SELECT 1 FROM runs JOIN run_requests AS request ON request.run_id=runs.id
      WHERE request.cycle_id IS NOT NULL AND runs.state IN ('PENDING','RUNNING','FAILING','CANCELLING') LIMIT 1
    `).get()) refuse("unfinished_objective_run");
  }
  try { assertObjectiveOperationsResolved(source, known); }
  catch (error) {
    if (error instanceof FactoryError && error.code === "BACKUP_EXTERNAL_UNRESOLVED") refuse("unresolved_objective_operation");
    throw error;
  }
}

function tableDigest(rows: Array<Record<string, unknown>>): string {
  const normalized = rows.map((row) => Object.fromEntries(Object.entries(row).sort(([left], [right]) => left.localeCompare(right))));
  normalized.sort((left, right) => canonicalJson(left).localeCompare(canonicalJson(right)));
  return digest(normalized);
}

function targetTableRows(target: StorageProviders, { table: { name }, columns }: TableSnapshot): Array<Record<string, unknown>> {
  try {
    const safeTable = identifier(name);
    if (target.config.state !== "mysql") return target.state.query<Record<string, unknown>>(`SELECT * FROM ${safeTable}`);
    // The MySQL CLI returns every field as text. Encode rows on the server to
    // retain the distinction between numeric values and numeric-looking text.
    const names = columns.map((column) => `?,${identifier(column)}`).join(",");
    return target.state.query<{ migration_row: string }>(`SELECT JSON_OBJECT(${names}) AS migration_row FROM ${safeTable}`, columns)
      .map(({ migration_row }) => JSON.parse(migration_row));
  } catch (error) {
    throw new ProviderError("MIGRATE_VERIFY_FAILED", "target table cannot be read after migration", {
      table: name,
      reason: error instanceof Error ? error.message : String(error),
    });
  }
}

function writePointer(root: string, report: StorageMigrationReport, config: StorageProviders["config"], clock: Clock): void {
  const path = join(root, "storage-active.json");
  mkdirSync(dirname(path), { recursive: true });
  const body = canonicalJson({
    schema: "mao.storage-active/1",
    mode: config.mode,
    provider: report.target,
    configuration_digest: digest({ mode: config.mode, provider: report.target }),
    migration_digest: report.digest,
    switched_at: utcIso(clock.now()),
  });
  const temporary = `${path}.${randomUuid()}.part`;
  writeFileSync(temporary, body, { encoding: "utf8", mode: 0o600, flag: "wx" });
  renameSync(temporary, path);
}

export async function migrateStorage(options: (StorageMigrationOptions & { asyncTarget?:false }) | AsyncMigrationOptions): Promise<StorageMigrationReport> {
  const root = resolve(options.root);
  const factory = resolve(options.factoryDatabase ?? join(root,"factory.db"));
  const staged=join(root,"business.db");
  const sourceDatabase = resolve(options.sourceDatabase ?? (options.asyncTarget&&existsSync(staged)?staged:factory));
  const sourceCas = resolve(options.sourceCas ?? join(root, "cas"));
  const clock = options.clock ?? new SystemClock();
  const split=options.asyncTarget&&factory!==sourceDatabase&&existsSync(factory);
  if(options.asyncTarget && existsSync(staged)&&staged!==sourceDatabase && staged!==factory)
    stopMigration("split_business_database_ambiguous");
  if(options.asyncTarget && options.factoryDatabase && !existsSync(factory))stopMigration("factory_database_missing");
  if (!existsSync(sourceDatabase)) throw new ProviderError("PROVIDER_UNAVAILABLE", "source SQLite database is missing", { reason: sourceDatabase });
  mkdirSync(root, { recursive: true });
  const lockPath = join(root, "storage-migration.lock");
  let lockHandle: number | undefined;
  try {
    lockHandle = openSync(lockPath, "wx");
    writeFileSync(lockHandle, Buffer.from(`${process.pid}\n`, "utf8"));
  } catch (error) {
    if ((error as { code?: string }).code === "EEXIST") {
      throw new ProviderError("MIGRATE_IN_PROGRESS", "storage migration is already in progress");
    }
    try { if (lockHandle !== undefined) closeSync(lockHandle); } catch { /* preserve the primary error */ }
    try { unlinkSync(lockPath); } catch { /* the lock was not published */ }
    throw error;
  }
  let source: ManagedDatabase | undefined,warehouse:ManagedDatabase|undefined;
  try {
    source = new ManagedDatabase(sourceDatabase, { readonly: true });
    if(split)warehouse=new ManagedDatabase(factory,{readonly:true});
    const inputs=warehouse?[source,warehouse]:[source];
    const fullCopy=options.asyncTarget&&!options.dryRun;
    const snapshots=inputs.map(database=>{
      database.exec("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON");
      return database.transaction(()=>{
        const snapshot=sourceTables(database);
        if(!options.dryRun && (options.asyncTarget || options.target.config.state!=="sqlite"))
          assertObjectiveMigrationSafe(database,new Set(snapshot.map(({table})=>table.name)),utcIso(clock.now()));
        return snapshot;
      })();
    });
    const original=fullCopy?snapshots.map(sourceSignature):[];
    const authority=snapshots[0].find(t=>t.table.name==="management_authority")?.rows[0];
    const stageLocks=snapshots[0].find(t=>t.table.name==="management_fences")?.rows
      .filter(row=>String(row.lock_id).startsWith("stage:"))??[];
    if(authority&&String(authority.incarnation).startsWith("stage-")) {
      const epoch=authority.incarnation+"."+authority.generation;
      const marker=await localStageMarker(root,sourceDatabase,epoch);
      if(relative(realpathSync(sourceCas),realpathSync(join(root,"cas")))!==""||
        relative(realpathSync(factory),realpathSync(join(root,"factory.db")))!==""||
        stageLocks.length!==1||stageLocks[0].lock_id!==marker||stageLocks[0].generation!==1)
        stopMigration("stage_content_changed");
    } else if(stageLocks.length)stopMigration("stage_content_changed");
    const tables=split?consolidateSnapshots(snapshots[0],snapshots[1]):snapshots[0];
    if(!options.dryRun&&(options.asyncTarget||options.target.config.state!=="sqlite"))
      fenceSnapshot(tables,clock.now().getTime(),Boolean(options.asyncTarget));
    const sourceVault=vaultForMigration(root,options);
    const refs=sourceVault?.refs()??[];
    if(options.asyncTarget){
      projectProviderState(tables,utcIso(clock.now()));
      verifyLegacySource(root,tables,refs);
      if(!(await managementRetention(root,sourceDatabase,sourceCas)).ok)stopMigration("source_cas_invalid");
      if(split && !(await managementRetention(root,factory,sourceCas)).ok)stopMigration("factory_cas_invalid");
      const destinations=new Set<string>();
      for(const ref of refs){
        const name=options.target.config.secret==="openbao"?openBaoVaultKey(ref):ref;
        if(destinations.has(name))stopMigration("secret_name_collision");
        destinations.add(name);
        const value=sourceVault!.get(ref);
        if(value===undefined)stopMigration("source_secret_missing");
        if(fullCopy && await options.target.secret.has(ref) && await options.target.secret.get(ref)!==value)
          stopMigration("target_secret_conflict");
      }
    }
    const blobs = blobRecords(sourceCas);
    const cutover=options.asyncTarget&&!options.dryRun
      ?await prepareCutover(tables,options.target,blobs.map(({digest,size})=>({digest,size})),refs,sourceVault):undefined;
    const tableReports = tables.map(({ table, rows }) => ({ name: table.name, rows: rows.length, digest: tableDigest(rows) }));
    const reportBase = {
      schema: "mao.storage-migration/1" as const,
      ...(options.asyncTarget?{requiresActivation:true,consolidated:split}:{}),
      source: { state: "sqlite", blob: "local", secret: "local" },
      target: { state: options.target.config.state, blob: options.target.config.blob, secret: options.target.config.secret },
      tables: tableReports,
      blobs: { count: blobs.length, digest: digest(blobs.map(({ digest: value, size }) => ({ digest: value, size }))) },
      secrets: { count: refs.length, digest: digest(refs) },
    };
    let receipt:FrozenReceipt|undefined;
    if (!options.dryRun) {
      const ordered = orderTables(tables, options.target.config.state);
      if (options.asyncTarget) await importTables(options.target, ordered);
      else {
        const sync = options.target.state;
        sync.migrate(ordered.map(({ table }) => table.sql));
        sync.transaction(() => {
          for (const { table, columns, rows } of ordered) {
            if (!columns.length) continue;
            const names = columns.map(identifier).join(",");
            const placeholders = columns.map(() => "?").join(",");
            for (const row of rows) sync.execute(`INSERT INTO ${identifier(table.name)} (${names}) VALUES (${placeholders})`, columns.map((column) => row[column] ?? null));
          }
        });
      }
      if(cutover) {
        const ref=proofKey(cutover.epoch);
        if(await options.target.secret.has(ref))stopMigration("target_secret_conflict");
        await options.target.secret.put(ref,cutover.key);
      }
      for (const blob of blobs) {
        const stored = await options.target.blob.putFile(blob.path);
        if (stored !== blob.digest) throw new ProviderError("CAS_CONFLICT", "migrated blob digest does not match", { digest: blob.digest });
      }
      for (const ref of refs) {
        const value = sourceVault!.get(ref);
        if (value === undefined)stopMigration("source_secret_missing");
        if (options.asyncTarget && await options.target.secret.has(ref)){
          if(await options.target.secret.get(ref)!==value)stopMigration("target_secret_conflict");
        }else await options.target.secret.put(ref, value);
      }
      const stateProblems = await options.target.state.verify();
      const blobProblems = await options.target.blob.verify(blobs.map(({ digest: value }) => value));
      const tableProblems: Array<Record<string, string>> = [];
      const verifyRows=(index:number,rows:Array<Record<string,unknown>>)=>{
        const expected=tableReports[index]!;
        if (rows.length !== expected.rows || tableDigest(rows) !== expected.digest) {
          tableProblems.push({ kind: "table_mismatch", table: expected.name, expected_rows: String(expected.rows), actual_rows: String(rows.length) });
        }
      };
      if(options.asyncTarget){
        const expected=new Map(tables.map((t,i)=>[t.table.name,i]));
        receipt=await AsyncProviderStateDatabase.from(options.target.state).transaction(tx=>frozenAuthorityReceipt(tx,(name,rows)=>{
          const index=expected.get(name);
          if(index===undefined)stopMigration("unexpected_target_table",name);
          verifyRows(index,typedRows(rows,tables[index]));
          expected.delete(name);
        }));
        if(expected.size)stopMigration("missing_target_table");
      }else{
        for(const [index,table] of tables.entries())verifyRows(index,targetTableRows(options.target,table));
      }
      const secretProblems: Array<Record<string, string>> = [];
      for (const ref of refs) {
        if (!(await options.target.secret.has(ref)) || await options.target.secret.get(ref) !== sourceVault!.get(ref))
          secretProblems.push({ kind: "secret_mismatch", ref });
      }
      if (stateProblems.length || blobProblems.length || tableProblems.length || secretProblems.length) {
        throw new ProviderError("MIGRATE_VERIFY_FAILED", "target provider verification failed", {
          state_problems: stateProblems.length,
          table_problems: tableProblems.length,
          blob_problems: blobProblems.length,
          secret_problems: secretProblems.length,
        });
      }
      if(fullCopy && (inputs.some((db,i)=>db.transaction(()=>sourceSignature(sourceTables(db)))()!==original[i]) ||
        digest(vaultForMigration(root,options)?.refs()??[])!==reportBase.secrets.digest ||
        digest(blobRecords(sourceCas).map(({digest,size})=>({digest,size})))!==reportBase.blobs.digest))
        stopMigration("source_changed");
      if(options.asyncTarget && cutover && receipt) {
        if(await vaultProof(cutover.key,refs,ref=>sourceVault?.get(ref))!==cutover.manifest.vaultProof)stopMigration("source_changed");
        await verifyCutoverStorage(options.target,receipt);
      }
    }
    const reportWithoutDigest = { ...reportBase,...(receipt?{receipt}:{}), dryRun: Boolean(options.dryRun), switched: false };
    const report: StorageMigrationReport = { ...reportWithoutDigest, digest: digest(reportWithoutDigest), switched: false };
    if (!options.dryRun) {
      writePointer(root, report, options.target.config, clock);
      report.switched = true;
    }
    return report;
  } finally {
    warehouse?.close();
    source?.close();
    if (lockHandle !== undefined) closeSync(lockHandle);
    try { unlinkSync(lockPath); } catch { /* preserve the migration result when the lock was removed externally */ }
  }
}

export function readActiveStoragePointer(root: string): Record<string, unknown> | undefined {
  const path = join(resolve(root), "storage-active.json");
  if (!existsSync(path)) return undefined;
  try {
    const value = JSON.parse(readFileSync(path, "utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  } catch {
    throw new ProviderError("PROVIDER_CONFIG_INVALID", "storage-active.json is invalid");
  }
}
