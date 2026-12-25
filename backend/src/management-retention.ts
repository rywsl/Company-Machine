import type { Database } from "bun:sqlite";
import { lstatSync, readdirSync } from "node:fs";
import { join,resolve } from "node:path";
import { FactoryError } from "./legacy/errors";
import { canonicalBytes,digestBytes,digestFile } from "./legacy/foundation";
import { machineRevisionObjects,verifyMachineHistory } from "./machine-git-store";
import type { BlobProvider } from "./providers";
import { resourceTreeObjects } from "./resource-tree";
import { ManagedDatabase } from "./sqlite";

type Reader=Pick<BlobProvider,"get">;
const digest=/^sha256:[0-9a-f]{64}$/;
const invalid=():never=>{throw new FactoryError("RETENTION_INVALID","CAS 引用或版本清单校验失败");};
const ref=(value:unknown):string=>{
  if(typeof value!=="string")return invalid();
  const key=value.replace(/^cas:\/\//,"");
  if(!digest.test(key))return invalid();
  return key;
};
const tables=(db:Database)=>new Set(db.query<{name:string}>("SELECT name FROM sqlite_schema WHERE type='table'").all().map(r=>r.name));

class Roots {
  readonly required=new Set<string>();
  readonly pins=new Set<string>();
  readonly sizes=new Map<string,number>();
  readonly reasons=new Map<string,Set<string>>();
  readonly problems:Record<string,number>={};
  constructor(private readonly auditing:boolean) {}
  issue(code:string) {
    if(!this.auditing)invalid();
    this.problems[code]=(this.problems[code]??0)+1;
  }
  keep(reason:string,value:unknown,required=true,expectedSize?:number) {
    let key:string;
    try {key=ref(value);}catch{return this.issue("invalid_reference");}
    if(required)this.required.add(key);
    this.pins.add(key);
    if(expectedSize!==undefined) {
      const known=this.sizes.get(key);
      if(!Number.isSafeInteger(expectedSize)||expectedSize<0 || known!==undefined && known!==expectedSize)this.issue("invalid_length");
      else this.sizes.set(key,expectedSize);
    }
    let group=this.reasons.get(reason);
    if(!group)this.reasons.set(reason,group=new Set());
    group.add(key);
  }
  optional(reason:string,value:unknown) {
    if(typeof value==="string" && /^cas:\/\/sha256:[0-9a-f]{64}$/.test(value))this.keep(reason,value,false);
  }
}

/** Collect from a stable SQL snapshot. Check version manifests and Git object graphs.
 * The backup copier separately verifies and retains every physical blob. */
export async function collectManagementRoots(db:Database,reader:Reader,auditing=false) {
  const roots=new Roots(auditing);
  const known=tables(db);
  const trees=new Set<string>();
  if(known.has("management_revisions")) {
    // The revision table covers former heads, pending submissions, private drafts and arbitration candidates.
    for(const row of db.query("SELECT DISTINCT tree_digest FROM management_revisions").all())trees.add(row.tree_digest);
  }
  if(known.has("management_git_mappings")) {
    for(const row of db.query("SELECT DISTINCT tree_digest FROM management_git_mappings").all())trees.add(row.tree_digest);
  }
  if(known.has("management_git_reference_objects")) {
    for(const row of db.query("SELECT kind,digest,size_bytes FROM management_git_reference_objects").all()) {
      if(row.kind==="tree"&&Number(row.size_bytes)===0)trees.add(row.digest);
      else if(row.kind==="lfs")roots.keep("git-reference",row.digest,true,Number(row.size_bytes));
      else roots.issue("invalid_git_reference");
    }
  }
  for(const root of trees) {
    roots.keep("revision",root);
    try {
      for(const key of await resourceTreeObjects(reader,root,roots.sizes))roots.keep("revision",key);
    } catch {roots.issue("invalid_tree");}
  }
  if(known.has("machine_development")) {
    for(const row of db.query("SELECT state FROM machine_development").all()) {
      try {
        const state=JSON.parse(row.state);
        if(state.versions)await verifyMachineHistory(reader,state);
        for(const key of await machineRevisionObjects(reader,state,roots.sizes))roots.keep("machine",key);
      } catch {roots.issue("invalid_machine");}
    }
  }
  if(known.has("management_git_repositories")) {
    for(const row of db.query("SELECT bundle_ref FROM management_git_repositories WHERE bundle_ref IS NOT NULL").all())roots.keep("git",row.bundle_ref);
  }
  if(known.has("management_git_repositories")||known.has("management_git_mappings")||known.has("management_git_history")) {
    try {await (await import("./git-recovery")).verifyGatewayHistory(db,reader,known);}
    catch {roots.issue("invalid_git_history");}
  }
  if(known.has("unit_recovery_reviews")) {
    for(const row of db.query("SELECT evidence_ref FROM unit_recovery_reviews WHERE evidence_ref IS NOT NULL").all())roots.keep("evidence",row.evidence_ref);
  }
  if(known.has("production_release_seals")&&known.has("production_publications")) {
    for(const row of db.query(`SELECT p.manifest,p.publication_id,s.payload FROM production_publications p
      LEFT JOIN production_release_seals s ON s.graph_id=p.graph_id AND s.business_id=p.business_id`).all()) {
      try {
        const manifest=JSON.parse(row.manifest);
        if(digestBytes(canonicalBytes(manifest))!==row.publication_id)invalid();
        if(!manifest.sealDigest&&!row.payload)continue;
        const sealed=JSON.parse(row.payload);
        if(!Array.isArray(sealed)||digestBytes(canonicalBytes(sealed))!==manifest.sealDigest)invalid();
        for(const item of sealed)if(item.sourceRef)roots.keep("publication",item.sourceRef);
      }catch {roots.issue("invalid_publication");}
    }
  }
  if(known.has("management_releases")) {
    for(const row of db.query("SELECT release_id,manifest FROM management_releases").all()) {
      try {
        const manifest=JSON.parse(row.manifest);
        if(manifest.format!=="mao.run-release/1" || digestBytes(canonicalBytes(manifest))!==row.release_id)invalid();
        for(const item of [...manifest.units,...manifest.machines])if(item.sourceRef)roots.keep("release",item.sourceRef);
      } catch {roots.issue("invalid_release");}
    }
  }
  for(const table of ["execution_tasks","execution_allocations"])if(known.has(table)) {
    const sql=table==="execution_tasks"?"SELECT body FROM execution_tasks":"SELECT body FROM execution_allocations";
    for(const row of db.query(sql).all()) {
      try {
        const task=JSON.parse(row.body);
        for(const input of task.spec.inputs)roots.keep("execution",input);
        if(task.result)roots.keep("execution",task.result);
        if(task.reconciliation?.evidenceRef)roots.keep("evidence",task.reconciliation.evidenceRef);
        if(task.restoreReview?.evidenceRef)roots.keep("evidence",task.restoreReview.evidenceRef);
        if(task.stopEvidence)roots.keep("evidence",task.stopEvidence);
        if(task.upload) {
          const upload=task.upload;
          const key=ref(upload.manifest);
          roots.keep("upload",key);
          const bytes=await reader.get(key);
          if(digestBytes(bytes)!==key)invalid();
          const manifest=JSON.parse(new TextDecoder().decode(bytes));
          if(!Array.isArray(manifest.chunks)||!Array.isArray(upload.confirmed))invalid();
          if(upload.sealed){
            if(upload.sealed!==manifest.digest)invalid();
            roots.keep("upload",upload.sealed,true,manifest.size);
          } else {
            for(const index of upload.confirmed){
              if(!Number.isSafeInteger(index)||index<0||index>=manifest.chunks.length)invalid();
              roots.keep("upload",manifest.chunks[index]);
            }
          }
        }
        if(task.provisionalReceipt?.digest)roots.keep("execution",task.provisionalReceipt.digest);
        const cp=task.checkpoint;
        if(cp) {
          // The checkpoint proof is inline. Machine application state is an additional immutable object.
          if(cp.taskId!==task.spec.taskId || cp.releaseId!==task.spec.releaseId ||
            digestBytes(canonicalBytes(cp.inputs))!==digestBytes(canonicalBytes(task.spec.inputs)))invalid();
          const proof=cp.format==="mao.machine/1"?[task.spec,cp.completed,cp.stateDigest,cp.runtimeFingerprint,cp.bindingDigest]:
            cp.format==="mao.verify/1"?[cp.taskId,cp.releaseId,cp.inputs,cp.completed,cp.format]:invalid();
          if(cp.digest!==digestBytes(canonicalBytes(proof)))invalid();
          if(cp.format==="mao.machine/1")roots.keep("checkpoint",cp.stateDigest);
          for(const input of cp.inputs)roots.keep("checkpoint",input);
        }
      } catch {roots.issue("invalid_execution");}
    }
  }
  return roots;
}

/** Legacy history is preserved even if a previously expired payload was already collected. */
function legacyPins(db:Database,roots:Roots) {
  const known=tables(db);
  if(known.has("beans") && known.has("payload_files")) for(const r of db.query(
    "SELECT p.digest,p.size,b.expired_at FROM payload_files p JOIN beans b ON b.id=p.bean_id").all()) {
    roots.keep(r.expired_at?"history":"material",r.digest,!r.expired_at,r.size);
  }
  if(known.has("artifact_file_grants"))for(const r of db.query("SELECT digest,size FROM artifact_file_grants").all())roots.keep("artifact",r.digest,true,r.size);
  if(known.has("business_upstream_artifact_files"))for(const r of db.query("SELECT digest,size FROM business_upstream_artifact_files").all())roots.keep("artifact",r.digest,true,r.size);
  if(known.has("intake_uploads"))for(const r of db.query("SELECT digest,size FROM intake_uploads").all())roots.keep("upload",r.digest,false,r.size);
  if(known.has("project_sources") && known.has("intake_uploads")) {
    for(const r of db.query("SELECT digest FROM intake_uploads JOIN project_sources ON file_ref='cas://'||digest WHERE kind='uploaded_file'").all())roots.keep("project",r.digest);
  }
  if(known.has("operator_program_files"))for(const r of db.query("SELECT digest,size FROM operator_program_files").all())roots.keep("program",r.digest,true,r.size);
  if(known.has("supervised_work"))for(const r of db.query("SELECT evidence FROM supervised_work WHERE kind='script_repair'").all()) {
    try { roots.keep("program",JSON.parse(r.evidence).snapshot); }
    catch { roots.issue("invalid_supervised_program"); }
  }
  if(known.has("operator_programs"))for(const r of db.query("SELECT snapshot FROM operator_programs").all())roots.keep("program",r.snapshot);
  if(known.has("operator_skill_versions"))for(const r of db.query("SELECT document FROM operator_skill_versions").all()) {
    try {for(const file of JSON.parse(r.document).files)roots.keep("skill",file.digest,true,file.size);}
    catch {roots.issue("invalid_skill");}
  }
  if(known.has("async_registry_files"))for(const r of db.query("SELECT files FROM async_registry_files").all()) {
    try {for(const key of Object.values(JSON.parse(r.files)))roots.keep("registry",key,false);}
    catch {roots.issue("invalid_registry");}
  }
  if(known.has("management_lineage"))for(const r of db.query("SELECT source_id,target_id FROM management_lineage").all()) {
    roots.optional("lineage",r.source_id);roots.optional("lineage",r.target_id);
  }
  if(known.has("management_effects"))for(const r of db.query("SELECT result_ref FROM management_effects WHERE result_ref IS NOT NULL").all()) {
    if(typeof r.result_ref==="string" && r.result_ref.startsWith("cas://"))roots.keep("evidence",r.result_ref);
  }
  if(known.has("management_intents"))for(const r of db.query("SELECT evidence FROM management_intents WHERE operation LIKE 'git.%'").all()) {
    try {roots.optional("history",JSON.parse(r.evidence).checks?.bundleRef);}
    catch {roots.issue("invalid_history");}
  }
  if(known.has("business_units"))for(const r of db.query("SELECT machine_ref FROM business_units WHERE machine_ref IS NOT NULL").all())roots.optional("machine",r.machine_ref);
  if(known.has("business_resource_grants"))for(const r of db.query("SELECT resource_id FROM business_resource_grants").all())roots.optional("grant",r.resource_id);
  if(known.has("business_resource_uses"))for(const r of db.query("SELECT resource_id FROM business_resource_uses").all())roots.optional("grant",r.resource_id);
  if(known.has("execution_bindings"))for(const r of db.query("SELECT resource_id FROM execution_bindings").all())roots.optional("grant",r.resource_id);
  if(known.has("management_refs") && known.has("management_revisions")) {
    if(db.query("SELECT 1 FROM management_refs f LEFT JOIN management_revisions r ON f.head_id=r.revision_id AND f.resource_id=r.resource_id WHERE r.revision_id IS NULL LIMIT 1").get())roots.issue("dangling_head");
  }
  if(known.has("management_conflicts") && known.has("management_revisions")) {
    const candidate=db.query("SELECT 1 FROM management_revisions WHERE resource_id=? AND revision_id=?");
    for(const row of db.query("SELECT resource_id,candidates FROM management_conflicts WHERE resource_id NOT LIKE 'execution:%'").all()) {
      try {
        const ids=JSON.parse(row.candidates);
        if(!Array.isArray(ids) || ids.some(id=>typeof id!=="string" || !candidate.get(row.resource_id,id)))roots.issue("dangling_conflict");
      } catch {roots.issue("invalid_conflict");}
    }
  }
  if(known.has("management_workspaces") && known.has("management_revisions")) {
    if(db.query("SELECT 1 FROM management_workspaces w WHERE (w.base_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM management_revisions r WHERE r.revision_id=w.base_id AND r.resource_id=w.resource_id)) OR (w.draft_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM management_revisions r WHERE r.revision_id=w.draft_id AND r.resource_id=w.resource_id)) LIMIT 1").get())roots.issue("dangling_workspace");
  }
}

type Usage={objects:number;bytes:number};
const usage=():Usage=>({objects:0,bytes:0});
const count=(bucket:Usage,size:number)=>{bucket.objects++;bucket.bytes+=size;};
const info=(path:string)=>lstatSync(path,{throwIfNoEntry:false});
function localFiles(cas:string,issues:()=>void) {
  const files=new Map<string,{path:string;size:number}>();
  const staging=usage();
  const base=join(cas,"sha256");
  if(!info(cas))return {files,staging};
  if(!info(cas)?.isDirectory() || info(cas)?.isSymbolicLink()){issues();return {files,staging};}
  if(!info(base))return {files,staging};
  if(!info(base)?.isDirectory() || info(base)?.isSymbolicLink()){issues();return {files,staging};}
  for(const prefix of readdirSync(base)) {
    const dir=join(base,prefix);
    const shard=info(dir);
    if(shard?.isFile()){count(staging,shard.size);continue;}
    if(!/^[0-9a-f]{2}$/.test(prefix)||!shard?.isDirectory()||shard.isSymbolicLink()){issues();continue;}
    for(const name of readdirSync(dir)) {
      const path=join(dir,name);
      const file=info(path);
      if(!file?.isFile() || file.isSymbolicLink()){issues();continue;}
      if(!/^[0-9a-f]{62}$/.test(name)){count(staging,file.size);continue;}
      files.set("sha256:"+prefix+name,{path,size:file.size});
    }
  }
  return {files,staging};
}

/** No mkdir, database migrations, provider configuration, credentials or deletes. Run on an offline local snapshot. */
export async function managementRetention(root:string,file=join(root,"factory.db"),cas=join(root,"cas")) {
  const db=new ManagedDatabase(resolve(file),{readonly:true});
  try {
    db.exec("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN");
    let unsafe=0;
    const {files,staging}=localFiles(resolve(cas),()=>unsafe++);
    const reader:Reader={get:async key=>{
      const source=files.get(key);
      if(!source)return invalid();
      return new Uint8Array(await Bun.file(source.path).arrayBuffer());
    }};
    const roots=await collectManagementRoots(db,reader,true);
    legacyPins(db,roots);
    db.exec("ROLLBACK");
    const required=usage(),history=usage(),unclassified=usage(),retained=usage();
    let missing=0,absentHistory=0,corrupt=0;
    for(const key of roots.pins)if(!files.has(key)) {
      if(roots.required.has(key))missing++;
      else absentHistory++;
    }
    const verified=new Set<string>();
    for(const [id,{path,size}] of files) {
      count(retained,size);
      count(roots.required.has(id)?required:roots.pins.has(id)?history:unclassified,size);
      const expected=roots.sizes.get(id);
      try {
        if((expected!==undefined && expected!==size) || await digestFile(path)!==id)corrupt++;
        else verified.add(id);
      } catch {corrupt++;}
    }
    const categories=Object.fromEntries([...roots.reasons].sort(([a],[b])=>a.localeCompare(b)).map(([reason,keys])=>{
      const group=usage();
      for(const key of keys)if(verified.has(key))count(group,files.get(key)!.size);
      return [reason,group];
    }));
    return {format:"mao.management-retention/1",ok:!missing&&!corrupt&&!unsafe&&!Object.keys(roots.problems).length,
      policy:"retain-all",retained,required,history,unclassified,staging,categories,
      missing,absentHistory,corrupt,unsafe,issues:roots.problems};
  } finally {db.close();}
}
