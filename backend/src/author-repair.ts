import { join } from "node:path";
import type { SqliteStore } from "./db";
import type { AsyncBusinessStore, AsyncHarnessProfile } from "./async-db";
import type { HarnessProfile } from "./models";
import type { OperatorSkillScope, OperatorSkills, ScriptOrigin } from "./operator-skills";
import { AcpTransport, acpSpawnForRoot, type AcpSpawn } from "./acp";
import { harnessCredentialVariable, harnessEndpointEnv, harnessEventTerminal, harnessEventOfficialFailure,
  harnessEventTransportFailure, OfficialCliTransport, type OfficialSpawn, useAcpProcess } from "./harness";
import { HarnessTurn } from "./harness-turn";
import { missingNamedCodexCredential, operatorContainerNetwork, resolveOperatorBinding } from "./operator-binding";
import { getActivePlatformSettings } from "./platform-settings";
import { openOperatorMailbox, writePlatformContract } from "./platform-contract";
import { operatorFeedback } from "./prompt-feedback";
import { scriptBoundary, scriptEffectUnknown } from "./script-boundary";
import { assertAuthorRepairResponsibility } from "./script-responsibility";
import { commitSupervisedWrites, idOf, logTransition, type SupervisedRecord, type SupervisedWrite } from "./machine-supervision";
import { hasTable } from "./legacy/schema";

type Host = { store:SqliteStore | AsyncBusinessStore; spawn?:OfficialSpawn; acpSpawn?:AcpSpawn;
  readSecret?:(ref:string)=>Promise<string|undefined>; factoryRoot?:string };
type Job = { claim:{owner:string}|{session:string}; scope:OperatorSkillScope; scriptId:string; revision:number; versionId:string; entry:string;
  originId:string; skills:OperatorSkills; verify:()=>Promise<void>; signal:AbortSignal };
type Profile = HarnessProfile | AsyncHarnessProfile;
function binding(profile: Profile) {
  const row = profile as HarnessProfile & AsyncHarnessProfile;
  return [row.id,row.role,row.runtime,row.baseUrl ?? row.base_url ?? "",row.model ?? "",
    row.image ?? "",row.executionMode ?? row.execution_mode ?? "",row.network ?? ""];
}
function unavailable():never { throw Error("AUTHOR_CONTEXT_UNAVAILABLE"); }

// Do not use the consumer binding, an unrelated current chat or a historical login.
// Rebuild a fresh repair-only turn from the sealed version and the original binding.
async function authorBinding(host:Host, origin:ScriptOrigin) {
  const {store}=host;
  const {unitId,businessSystemId,runId,unitRunId,attempt}=origin.context;
  const unit=await store.getBusinessUnit(unitId);
  const prior=await store.getUnitRun(runId,unitRunId);
  if (!unit || unit.businessSystemId!==businessSystemId || unit.kind!=="operator" || unit.status==="archived" ||
      unit.metadata.operator_mode==="script" || prior?.unitId!==unitId || prior.attempt!==attempt) unavailable();
  let pinned:Profile|undefined, ref:string|undefined;
  if ("getUnitExecution" in store) {
    const old=await store.getUnitExecution(unitRunId);
    if (store.harnessHost || old?.origin || old?.unit.id!==unitId || old.unit.businessSystemId!==businessSystemId) unavailable();
    pinned=old.profile;
    if (pinned) ref=await store.getHarnessProfileSecretRef(pinned.id);
    if (ref!==old.credentialRef) unavailable();
  } else {
    const resourceId=`harness:operator:${unitId}`;
    if (hasTable(store.db,"execution_bindings") &&
      store.db.query("SELECT 1 FROM execution_bindings WHERE resource_id=?").get(resourceId)) unavailable();
    const old=store.db.query<{binding:string}>("SELECT binding FROM operator_binding_snapshots WHERE unit_run_id=? AND attempt=?")
      .get(unitRunId,attempt);
    pinned=old && JSON.parse(old.binding).profile;
    ref=(pinned as HarnessProfile|undefined)?.secretRef;
  }
  if (!pinned || pinned.role!=="operator") unavailable();
  const active=resolveOperatorBinding<Profile>(unit,await store.listHarnessProfiles());
  if ("reason" in active || idOf(binding(active.profile))!==idOf(binding(pinned)) ||
      (!("getUnitExecution" in store) && (active.profile as HarnessProfile).secretRef!==ref)) unavailable();
  const {profile,definition}=active;
  if (!host.spawn && !host.acpSpawn && !(getActivePlatformSettings().acp.enabled[definition.id] ?? definition.id==="codex")) unavailable();
  const fields=profile as HarnessProfile & AsyncHarnessProfile;
  if ((fields.executionMode ?? fields.execution_mode)==="trusted_container" && !profile.image) unavailable();
  return {...active,ref,base:fields.baseUrl ?? fields.base_url ?? ""};
}

export async function dispatchAuthorRepair(host:Host, job:Job):Promise<"waiting"|"escalate"|"returned"> {
  const {scope,skills,signal}=job;
  const {store}=host, db=store.db;
  const local=!("getUnitExecution" in store);
  const now=()=>store.clock.now().toISOString();
  const id=idOf(["script-exit",scope,job.scriptId,job.revision]);
  const read=()=>db.query<SupervisedRecord>("SELECT * FROM supervised_work WHERE id=?").get(id);
  const row=await read();
  if (!row || row.disposition!=="dispatch" || row.unit_run_id!==scope.unitRunId ||
      Number(row.attempt)!==scope.attempt || row.business_system_id!==scope.businessSystemId) return "escalate";
  if (row.phase==="resolved") return "returned";
  if (row.owner_role!=="operator") return "escalate";
  if (row.phase!=="offered" || row.next_wake_at<=now()) return "waiting";
  const evidence=JSON.parse(row.evidence);
  const origin:ScriptOrigin=evidence.origin;
  const turn=new HarnessTurn();
  const abort=()=>{ void turn.close(); };
  signal.addEventListener("abort",abort,{once:true});
  let timer:ReturnType<typeof setTimeout>|undefined;
  let mailbox:ReturnType<typeof openOperatorMailbox>|undefined;
  let claimed=false;
  let fault="context_unavailable";
  const transition=async (phase:string,seconds:number,event:string,data:object,extra:SupervisedWrite[]=[])=>{
    await job.verify();
    signal.throwIfAborted();
    const at=now();
    const next=[row.deadline,new Date(Date.parse(at)+seconds*1000).toISOString()].sort()[0];
    const escalate=phase==="escalated";
    const lease="owner" in job.claim
      ? "EXISTS (SELECT 1 FROM unit_run_owners o WHERE o.unit_run_id=u.id AND o.token=?)"
      : "u.session_id=?";
    const change:SupervisedWrite={sql:`UPDATE supervised_work SET phase=?,next_wake_at=?,updated_at=?,
      revision=revision+1,epoch=epoch+1 ${escalate?",owner_role='foreman',owner_ref=business_system_id,context_ref=NULL":""}
      WHERE id=? AND revision=? AND epoch=? AND phase=? AND deadline>? AND next_wake_at>?
        AND EXISTS (SELECT 1 FROM operator_programs p JOIN unit_runs u ON u.id=p.unit_run_id AND u.attempt=p.attempt
          JOIN business_runs r ON r.id=u.run_id JOIN business_systems s ON s.id=r.business_system_id
          WHERE p.unit_run_id=? AND p.attempt=? AND p.revision=? AND p.status='needs_agent' AND p.snapshot=?
          AND u.status='running' AND r.status IN ('running','queued') AND s.status='active'
          AND (u.error IS NULL OR u.error<>'project-secret-updated') AND ${lease})`,
      params:[phase,next,at,id,row.revision,row.epoch,row.phase,at,at,scope.unitRunId,scope.attempt,job.revision,evidence.snapshot,
        "owner" in job.claim ? job.claim.owner : job.claim.session]};
    const release=claimed && ["escalated","verifying"].includes(phase);
    if (release) extra.push({sql:"DELETE FROM script_repair_claims WHERE context_ref=? AND work_id=?",params:[row.context_ref,id]});
    await commitSupervisedWrites(db,local,[change,...extra,logTransition(row,event,at,{...data,next})]);
    Object.assign(row,{phase,next_wake_at:next,revision:Number(row.revision)+1,epoch:Number(row.epoch)+1});
    if (release) claimed=false;
    clearTimeout(timer);
    timer=setTimeout(abort,Math.max(0,Date.parse(next)-Date.parse(now())));
  };
  try {
    if (origin?.contextRef!==row.context_ref || origin.context.unitId!==row.owner_ref ||
        origin.context.businessSystemId!==scope.businessSystemId || evidence.policy!==scriptBoundary.revision ||
        evidence.versionId!==job.versionId || origin.originId!==job.originId || origin.entry!==job.entry ||
        idOf(evidence.execution)!==idOf(scope) || await scriptEffectUnknown(db,scope)) unavailable();
    assertAuthorRepairResponsibility({
      originId: origin.originId,
      release: origin.sourceVersion,
      entry: origin.entry,
      operatorId: origin.context.unitId,
      contextRef: origin.contextRef,
      businessForeman: scope.businessSystemId,
    });
    const resolved=await skills.scriptOrigin(scope,job.versionId,job.entry);
    if (!resolved || idOf(resolved)!==idOf(origin)) unavailable();
    const source=await skills.repairSource(origin);
    const auth=await authorBinding(host,origin);
    const {profile,definition,model,base}=auth;
    const check=async()=>{
      await job.verify();
      signal.throwIfAborted();
      turn.signal.throwIfAborted();
      const current=await read();
      if (current?.phase!==row.phase || Number(current.epoch)!==Number(row.epoch) || current.next_wake_at<=now()) unavailable();
      const fresh=await authorBinding(host,origin);
      if (fresh.ref!==auth.ref || fresh.model!==model || idOf(binding(fresh.profile))!==idOf(binding(profile))) unavailable();
    };
    try {
      await transition("claimed",30,"author_claimed",{context:origin.contextRef,mode:"rebuild",profile:profile.id},[
        {sql:"INSERT INTO script_repair_claims(context_ref,work_id,unit_run_id) VALUES(?,?,?)",params:[origin.contextRef,id,scope.unitRunId]}]);
      claimed=true;
    } catch (error) {
      if (await db.query("SELECT 1 FROM script_repair_claims WHERE context_ref=?").get(origin.contextRef) ||
          (await read())?.phase!=="offered") return "waiting";
      throw error;
    }
    fault="author_start_failed";
    const name=harnessCredentialVariable(definition);
    const value=auth.ref && await turn.wait(Promise.resolve(host.readSecret?.(auth.ref)));
    if (auth.ref && (!value || !name)) unavailable();
    const env=name && value ? {[name]:value} : {};
    if (missingNamedCodexCredential(profile,base,env)) unavailable();
    let draft:Awaited<ReturnType<OperatorSkills["prepareRepair"]>>|undefined;
    let declined=false;
    mailbox=openOperatorMailbox(async args=>{
      if (args.kind!=="blocked" || draft) unavailable();
      await check();
      declined=true;
    },undefined,undefined,async (op,args)=>{
      await check();
      if (declined || draft || op!=="operator.skill.save") throw Error("OPERATOR_SKILL_OPERATION_INVALID");
      const candidate=await skills.prepareRepair(origin,id,args,text=>value?text.replaceAll(value,"[REDACTED]"):text);
      await check();
      draft=candidate;
      return {versionId:candidate.id,staged:true};
    });
    const locale=getActivePlatformSettings().promptLocale;
    const contract=writePlatformContract(join(mailbox.root,"platform"),"operator",locale);
    await turn.wait(skills.stage(contract,[source],!!profile.image));
    await check();
    const transport=useAcpProcess(host.spawn,host.acpSpawn)
      ? new AcpTransport(definition,turn.ownProcess(host.acpSpawn ?? acpSpawnForRoot(host.factoryRoot)))
      : new OfficialCliTransport(definition,turn.ownCliProcess(host.spawn),store.clock);
    const session=await turn.start(transport,{
      task:JSON.stringify({kind:"script_repair",workId:id,authorContext:origin.contextRef,sourceVersion:origin.sourceVersion,
        key:source.version.key,entry:origin.entry,reason:evidence.reason,mode:"rebuild"}),
      contract:operatorFeedback("author-repair"),promptLocale:locale,model,requireModelSelection:auth.explicitModel,
      env:{...env,...harnessEndpointEnv(definition,base)},cwd:mailbox.root,containerImage:profile.image,
      network:operatorContainerNetwork(profile.network),egressBaseUrl:base,operatorHarnessAccess:"standard",
      platformContractRoot:contract,operatorMailbox:mailbox.root,
    });
    await check();
    await transition("repairing",300,"author_started",{context:origin.contextRef});
    fault="author_unresolved";
    let finished=false;
    for await (const event of turn.events(session)) {
      if (declined || event.type==="session.failed" || harnessEventTransportFailure(event) || harnessEventOfficialFailure(event)) break;
      if (harnessEventTerminal(event)) {finished=true;break;}
    }
    await mailbox.stop();
    if (declined) fault="author_declined";
    if (!finished || !draft || declined) unavailable();
    await check();
    await transition("verifying",300,"replacement",{replacement:draft.id,entry:origin.entry},[draft.write]);
    return "waiting";
  } catch (error) {
    signal.throwIfAborted();
    if ((await read())?.phase!==row.phase || row.next_wake_at<=now()) return "waiting";
    await transition("escalated",60,"author_unavailable",{reason:fault});
    return "escalate";
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort",abort);
    try { await turn.close(); }
    finally { try { await mailbox?.stop(); } finally { mailbox?.remove(); } }
  }
}
