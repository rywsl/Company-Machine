import type { ExecutionPlane } from "./execution-plane";
import { browserRoute, executionId, hash, requireExecution } from "./execution-model";
import type { OperatorClaim } from "./host-service";
import type { BusinessUnit, UnitRun } from "./models";
import type { AsyncStateDatabase } from "./state-database";
import { trackUnitCall } from "./unit-recovery";
import { lockSuffix } from "./management-command";
import { recordLineage } from "./management-resources";

/** Resolve the action from the active workstation. No caller may supply an
 * account, URL, selector, form fields, operator ID or browser script. */
export async function runBrowserOperator(plane:ExecutionPlane,unit:BusinessUnit,run:UnitRun,ownerToken:string,
  claimSource:OperatorClaim["claimSource"],args:Record<string,unknown>,active:()=>boolean|Promise<boolean>,
  log:(event:string,data:Record<string,unknown>)=>unknown) {
  const {type,name,requestId}=args;
  requireExecution(Object.keys(args).every(key=>["type","name","requestId"].includes(key))
    &&(type==="verify"||type==="submit")&&typeof name==="string"&&/^[a-zA-Z0-9][\w.-]{0,47}$/.test(name)
    &&typeof requestId==="string"&&/^[\w.:-]{1,128}$/.test(requestId),"CTL_REQUEST_INVALID","请提供已登记的动作、名称和业务请求编号");
  const scope=unit.businessSystemId;
  const resourceId=executionId("browser:operator:"+unit.id+":"+type+":"+name);
  const {ledger,commands}=plane;
  const db=ledger.options.db;
  const grant=await ledger.binding(resourceId);
  requireExecution(unit.kind==="operator"&&unit.projectId&&run.unitId===unit.id&&browserRoute(resourceId)?.unitId===unit.id
    &&grant?.scope===scope&&grant.kind==="browser"&&grant.action==="browser.operator"&&ownerToken,
    "EXECUTION_FENCED","原工位未获此浏览器操作授权");
  const frozen=await db.query<{release_id:string}>("SELECT release_id FROM management_releases WHERE run_id=? AND business_id=?").get(run.runId,scope);
  requireExecution(frozen?.release_id,"EXECUTION_FENCED","工位没有当前发布版本");
  const operator:OperatorClaim={unitId:unit.id,projectId:unit.projectId,runId:run.runId,unitRunId:run.id,
    attempt:run.attempt,releaseId:frozen.release_id,claimSource};
  const claimDigest=hash(ownerToken);
  const authorize=async(tx?:AsyncStateDatabase)=>{
    await ledger.operatorAuthority(grant,operator,claimDigest,tx);
  };
  const service={service:"browser" as const,operator,claimDigest};
  const common={scope,resourceId,expectedVersion:grant.version,payload:{operation:"browser.operator"}};
  const key=hash(["browser.operator",scope,requestId]);
  const event={unitId:unit.id,runId:run.runId,unitRunId:run.id,attempt:run.attempt,tool:"browser.operator",callId:key};
  await authorize();
  if(type==="verify") {
    const result=await plane.invoke({...common,service,requestId:hash([key,resourceId,operator])});
    requireExecution(await active(),"EXECUTION_FENCED","工位已失效");
    await log("operator.browser.observation.finished",{...event,status:"completed"});
    return result;
  }
  requireExecution(commands&&resourceId.length<=191,"EXECUTION_FENCED","需要可用的外部操作台账");
  const effect={kind:"browser.operator.submit",target:resourceId,payload:{operator,resourceId,hostId:grant.hostId,
    ownerVersion:grant.ownerVersion,version:grant.version}};
  const intent=await commands.run({requestId:key,scope,operation:effect.kind,actor:"operator:"+unit.id,input:effect.payload},
    async ctx=>{
      // Authorization already holds this host and binding. Do not let a new
      // request ID circumvent an earlier unresolved submission on the same form.
      const pending=await ctx.db.query(`SELECT effect_id FROM management_effects WHERE operation=? AND target_id=?
        AND state IN ('authorized','dispatching','uncertain')${lockSuffix(ctx.db)}`).get(effect.kind,resourceId);
      requireExecution(!pending,"HOST_SERVICE_INCOMPLETE","上次提交尚未核对，不能再次提交");
      const effectId=await ctx.effect(effect);
      await trackUnitCall(ctx.db,operator,effectId,"interactive");
      await recordLineage(ctx.db,"unit-run:"+operator.unitRunId,"effect:"+effectId,"authorized");
      const claim=await commands.claimEffect(effectId,effect,authorize,330_000,ctx.db);
      return {result:claim};
    },authorize);
  const {effectId}=intent.result;
  if(intent.replay) {
    const row=await db.query("SELECT state FROM management_effects WHERE effect_id=?").get(effectId);
    requireExecution(row?.state==="confirmed"&&await active(),"HOST_SERVICE_INCOMPLETE","操作尚未确认，请核对原请求");
    return {state:"confirmed",effectId,replayed:true};
  }
  const claim=intent.result;
  try {
    requireExecution(await active(),"EXECUTION_FENCED","工位已失效");
    await log("operator.browser.action.started",{...event,effectId});
    const result=await plane.invoke({...common,requestId:effectId,service:{...service,effect:claim}});
    requireExecution(result.state==="confirmed"&&await active(),"HOST_SERVICE_INCOMPLETE","操作尚未确认，请核对原请求");
    await authorize();
    await commands.finishEffect(claim,"confirmed","host:"+hash([scope,resourceId,grant.action,effectId]));
  } catch(error) {
    await commands.finishEffect(claim,"uncertain").catch(()=>undefined);
    await log("operator.browser.action.finished",{...event,effectId,status:"uncertain"});
    throw error;
  }
  await log("operator.browser.action.finished",{...event,effectId,status:"completed"});
  return {state:"confirmed",effectId,replayed:false};
}
