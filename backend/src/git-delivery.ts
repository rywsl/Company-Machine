import {loadRepository,type Repository} from "./git-gateway";
import type {Connection} from "./git-connections";
import {branchName,gitOid} from "./git-projection";
import {gitDestination} from "./host-git-protocol";
import type {ResourceManager} from "./management-resources";
import {type EffectClaim,fingerprint,lockResources,lockSuffix,rejectManagement,requiredId} from "./management-command";
import type {AsyncStateDatabase as DB} from "./state-database";

export type PushTransport={
  observe:(branch:string)=>Promise<string|null>;
  includes:(ancestor:string,commit:string)=>Promise<boolean>;
  prepare?:(branch:string,commit:string)=>Promise<void>;
  send:(branch:string,commit:string,expected:string|null,claim:EffectClaim)=>Promise<void>;
};
type Delivery={repo_id:string;connection_id:string;branch:string;target_oid:string;effect_id:string;destination_id:string|null;account_hash:string|null};

function destination(connection:Connection,branch:string) {
  if(connection.login==="deploy-key") {
    const b=connection.hostBinding;
    if(!b?.deploy||branchName(b.branch)!==branch)rejectManagement("GIT_HOST_GRANT_INVALID");
    return {target:b.deploy.branchId,account:b.deploy.accountId};
  }
  return gitDestination(connection.url,connection.account,branch);
}

async function delivery(db:DB,id:string,repoId:string,connection:Connection) {
  const row=await db.query<Delivery>(`SELECT d.*,g.destination_id,g.account_hash FROM management_git_deliveries d
    LEFT JOIN management_git_destinations g ON g.effect_id=d.effect_id WHERE d.effect_id=?`).get(id);
  if(!row || row.repo_id!==repoId)rejectManagement("GIT_RESULT_UNKNOWN");
  const key=destination(connection,row.branch);
  if(row.account_hash ? row.account_hash!==key.account || row.destination_id!==key.target : row.connection_id!==connection.id)
    rejectManagement("GIT_RESULT_UNKNOWN");
  return row;
}

export async function deliverGitPush(resources:ResourceManager,repo:Repository,connection:Connection,
  operation:"push"|"reconcile",requestId:string,data:Record<string,unknown>,authorize:(db:DB)=>Promise<void>,transport:PushTransport) {
  const {ledger,db}=resources;
  const cmd={actor:"administrator",scope:"git:"+repo.id,requestId};
  if(operation==="reconcile") {
    const item=await delivery(db,requiredId(data.effectId),repo.id,connection);
    await authorize(db);
    const review={...cmd,operation:"git.reconcile",input:{effectId:item.effect_id}};
    const done=await ledger.replay<{effectId:string;status:string;oid:string}>(review,authorize);
    if(done)return done.result;
    const actual=await transport.observe(item.branch);
    if(!actual || (actual!==item.target_oid && !await transport.includes(item.target_oid,actual)))
      rejectManagement("GIT_RESULT_UNKNOWN");
    return (await ledger.run(review,async ctx=>{
      await delivery(ctx.db,item.effect_id,repo.id,connection);
      const result=await ctx.db.query("UPDATE management_effects SET state='confirmed',result_ref=?,updated_at=? WHERE effect_id=? AND state='uncertain' AND operation='git.push'")
        .run(actual,ctx.now,item.effect_id);
      if(!result.changes)rejectManagement("MANAGEMENT_EFFECT_NOT_UNCERTAIN");
      return {result:{effectId:item.effect_id,status:"confirmed",oid:item.target_oid},evidence:{observed:actual,target:item.target_oid}};
    },authorize)).result;
  }
  const ref=branchName(data.branch??"main");
  const id=repo.refs[ref];
  const prior=data.expectedRemoteOid;
  if(!id || id!==data.oid || !(prior===null || typeof prior==="string" && gitOid.test(prior)))rejectManagement("GIT_REF_INVALID");
  const key=destination(connection,ref);
  const spec={kind:"git.push",target:repo.id,payload:{...key,ref,id,prior}};
  const retry=data.retryCancelled===undefined?undefined:requiredId(data.retryCancelled);
  const payload=retry?{...spec.payload,retry}:spec.payload;
  const command={...cmd,operation:spec.kind,intentId:fingerprint(payload),input:payload};
  const verify=async(tx:DB)=>{
    await authorize(tx);
    if(!retry)return;
    const previous=await tx.query("SELECT 1 FROM management_effects WHERE effect_id=? AND operation='git.push' AND target_id=? AND spec_hash=? AND state='cancelled' AND fence=0")
      .get(retry,repo.id,fingerprint(spec.payload));
    if(!previous)rejectManagement("GIT_RESULT_UNKNOWN");
  };
  const replay=async(effectId:string)=>{
    const effect=await db.query("SELECT state FROM management_effects WHERE effect_id=?").get(effectId);
    if(!effect)rejectManagement("GIT_RESULT_UNKNOWN");
    return {effectId,status:effect.state as string,replay:true};
  };
  const previous=await ledger.replay<{effectId:string}>(command,verify);
  if(previous) {
    const result=await replay(previous.result.effectId);
    if(result.status!=="authorized")return result;
  }
  await verify(db);
  // Pending sends take precedence over creating a new business conflict.
  const idleBranch=async(tx:DB)=>{
    const current=await loadRepository(tx,repo.id,true);
    if(current.refs[ref]!==id)rejectManagement("GIT_REF_MOVED");
    await lockResources(tx,["git-branch:"+key.target,"git-ref:"+key.target]);
    const pending=await tx.query(`SELECT e.effect_id FROM management_effects e JOIN management_git_deliveries d ON d.effect_id=e.effect_id
      WHERE e.state IN ('dispatching','uncertain') AND
      (EXISTS (SELECT 1 FROM management_git_destinations t WHERE t.effect_id=e.effect_id AND t.destination_id=?)
        OR (d.repo_id=? AND d.branch=? AND NOT EXISTS (SELECT 1 FROM management_git_destinations t WHERE t.effect_id=e.effect_id)))${lockSuffix(tx)}`)
      .get(key.target,repo.id,ref);
    if(pending)rejectManagement("GIT_RESULT_UNKNOWN");
  };
  const actual=await transport.observe(ref);
  if(actual!==id && (actual!==prior || actual && !await transport.includes(actual,id))) {
    await resources.gitCompetition(key.target,{repository:repo.id,branch:ref,expected:prior,remote:actual,proposed:id},async tx=>{
      await verify(tx);
      await idleBranch(tx);
    });
    rejectManagement("GIT_REF_MOVED");
  }
  const reserve=(effectId:string,transaction?:DB)=>ledger.claimEffect(effectId,spec,async tx=>{
    await authorize(tx);
    await idleBranch(tx);
    const conflict="git-ref:"+key.target;
    if(await tx.query(`SELECT 1 FROM management_conflicts WHERE resource_id=? AND state IN ('open','escalated')${lockSuffix(tx)}`).get(conflict))
      rejectManagement("GIT_REF_MOVED");
  },120_000,transaction);
  // Validation and network reads precede the write. A rejected preflight must
  // never leave an unsent push that looks uncertain after a historical restore.
  if(actual!==id&&transport.prepare)await transport.prepare(ref,id);
  let claim:EffectClaim|undefined;
  const receipt=previous??await ledger.run(command,async ctx=>{
    const effectId=await ctx.effect(spec);
    await ctx.db.query("INSERT INTO management_git_deliveries(effect_id,repo_id,connection_id,branch,expected_oid,target_oid) VALUES(?,?,?,?,?,?)")
      .run(effectId,repo.id,connection.id,ref,prior,id);
    await ctx.db.query("INSERT INTO management_git_destinations(effect_id,destination_id,account_hash) VALUES(?,?,?)").run(effectId,key.target,key.account);
    claim=await reserve(effectId,ctx.db);
    return {result:{effectId}};
  },verify);
  const effectId=receipt.result.effectId;
  if(!claim){
    const result=await replay(effectId);
    if(result.status!=="authorized")return result;
    // Only old versions could commit an intent before reserving its send.
    claim=await reserve(effectId);
  }
  try {
    if(actual!==id)await transport.send(ref,id,prior,claim);
    if(await transport.observe(ref)!==id)rejectManagement("GIT_RESULT_UNKNOWN");
  } catch {
    await ledger.finishEffect(claim,"uncertain");
    return {effectId,status:"uncertain"};
  }
  await ledger.finishEffect(claim,"confirmed",id);
  return {effectId,status:"confirmed",oid:id};
}
