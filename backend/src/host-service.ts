import type { ExecutionPlane } from "./execution-plane";
import type { ExecutionLedger } from "./execution-ledger";
import { browserAction, browserRoute, executionId, harnessAction, hash, ownerMatches, record, requireExecution, terminal, type ExecutionSpec } from "./execution-model";
import { canonicalBytes, digestBytes, SystemClock } from "./legacy/foundation";
import { dbNow, lockSuffix, type EffectClaim } from "./management-command";
import type { BlobProvider } from "./providers";
import type { AsyncStateDatabase } from "./state-database";
import type { RemoteHarnessRun } from "./remote-harness";
import { liveGitConnection, validateHostGitResult } from "./host-git-protocol";

export type OperatorClaim = {
  unitId:string; projectId:string; runId:string; unitRunId:string; attempt:number; releaseId:string;
  claimSource:"unit_run_owners"|"session_id";
};
type GitRequest={gitAction?:"git.read"|"git.fetch"|"git.push";gitStep?:"observe"|"fetch"|"download"|"stage"|"push";
  repoId?:string;connectionId?:string;effect?:EffectClaim};
export type HostService =
  | { service:"harness"; sessionId:string; turnId:string; claimDigest:string; operator?:OperatorClaim }
  | ({ service:"git" } & GitRequest)
  | { service:"browser";operator?:OperatorClaim;claimDigest?:string;effect?:EffectClaim };
export type HostOperation = HostService & {kind:"host"; resourceId:string; grantVersion:number;ownerVersion:string;profileDigest?:string};
export type HostServiceContext = GitRequest & {root:string;resourceId:string;hostId:string;scope:string;authorize?:()=>Promise<void>};
export type HostHandler = (input:unknown,signal:AbortSignal,context:HostServiceContext)=>Promise<unknown>;
export type HostHandlers = Partial<Record<HostService["service"],HostHandler>>;
export const serviceActions = {harness:"harness.chat",git:"git.read",browser:"browser.check"} as const;
export function serviceAction(kind:HostService["service"],resourceId:string) {
  return kind==="harness"?harnessAction(resourceId):kind==="browser"?browserAction(resourceId):serviceActions[kind];
}
export const serviceCapability=(kind:HostService["service"])=>"host."+kind+".1";

export async function liveOperator(db:AsyncStateDatabase,scope:string,proof:OperatorClaim,digest:string) {
  const owned=proof.claimSource==="unit_run_owners";
  const row=await db.query<{token:string}>(`SELECT ${owned?"o.token":"u.session_id"} AS token
    FROM unit_runs u ${owned?"JOIN unit_run_owners o ON o.unit_run_id=u.id":""}
    JOIN business_runs r ON r.id=u.run_id AND r.status='running' AND r.business_system_id=?
    JOIN business_systems s ON s.id=r.business_system_id AND s.status='active'
    JOIN business_units b ON b.id=u.unit_id AND b.business_system_id=s.id AND b.kind='operator'
      AND b.status IN ('ready','running') AND b.project_id=?
    JOIN management_releases m ON m.run_id=r.id AND m.business_id=s.id AND m.release_id=?
    WHERE u.id=? AND u.unit_id=? AND u.run_id=? AND u.attempt=? AND u.status='running'
      AND (u.error IS NULL OR u.error<>'project-secret-updated')${lockSuffix(db)}`)
    .get(scope,proof.projectId,proof.releaseId,proof.unitRunId,proof.unitId,proof.runId,proof.attempt);
  return !!row?.token && hash(row.token)===digest;
}

export async function liveHostEffect(db:AsyncStateDatabase,spec:ExecutionSpec,claim:EffectClaim,operation:string,target?:string) {
  const op=spec.operation;
  if(op.kind!=="host"||spec.taskId!=="host:"+hash([spec.scope,op.resourceId,spec.action,claim.effectId]))return false;
  const row=await db.query(`SELECT 1 FROM management_effects WHERE effect_id=? AND target_id=? AND operation=?
    AND state='dispatching' AND authority_epoch=? AND fence=? AND expires_at>?${lockSuffix(db)}`)
    .get(claim.effectId,target??op.resourceId,operation,claim.epoch,claim.fence,await dbNow(db));
  return !!row;
}

export async function hostCaller(db:AsyncStateDatabase,spec:ExecutionSpec) {
  const op=spec.operation;
  if(op.kind!=="host")return false;
  const action=op.service==="git"?op.gitAction??"git.read":serviceAction(op.service,op.resourceId);
  if(spec.action!==action||spec.recoveryClass!=="host_bound"||!spec.requirements.hostId||
    spec.requirements.bindings.length!==1||spec.requirements.bindings[0]!==op.resourceId||spec.inputs.length!==1)return false;
  if(op.service==="browser") {
    if(spec.action==="browser.check")return !op.operator&&!op.claimDigest&&!op.effect;
    const route=browserRoute(op.resourceId),caller=op.operator;
    if(!route||!caller||!op.claimDigest||route.unitId!==caller.unitId||spec.unitRunId!==caller.unitRunId
      ||spec.runId!==caller.runId||spec.releaseId!==caller.releaseId||spec.inputs[0]!==hash({operation:"browser.operator"})
      ||!await liveOperator(db,spec.scope,caller,op.claimDigest))return false;
    return route.type==="verify"?!op.effect:!!op.effect&&liveHostEffect(db,spec,op.effect,"browser.operator.submit");
  }
  if(op.service==="git") {
    if(!op.gitStep)return action==="git.read"&&!op.effect&&!op.repoId&&!op.connectionId;
    if(!op.repoId||!op.connectionId||action==="git.read"||!await liveGitConnection(db,spec))return false;
    return op.gitStep==="push"?action==="git.push"&&!!op.effect&&liveHostEffect(db,spec,op.effect,"git.push",op.repoId):!op.effect;
  }
  if(op.operator) {
    const caller=op.operator;
    return op.sessionId==="operator:"+caller.unitId && op.resourceId==="harness:"+op.sessionId
      && spec.unitRunId===caller.unitRunId && spec.runId===caller.runId && spec.releaseId===caller.releaseId
      && liveOperator(db,spec.scope,caller,op.claimDigest);
  }
  if(spec.action!=="harness.chat")return false;
  const row=await db.query(`SELECT t.claim_token,c.business_system_id FROM foreman_conversations c
    JOIN foreman_outbox t ON t.conversation_id=c.id WHERE c.id=? AND c.kind='chat' AND c.status='active'
    AND t.id=? AND t.status='claimed'${lockSuffix(db)}`).get(op.sessionId,op.turnId);
  return !!row?.claim_token && hash(row.claim_token)===op.claimDigest && (row.business_system_id??"factory")===spec.scope
    && op.resourceId==="harness:"+op.sessionId;
}

export function hostResult(op:HostOperation,bytes:Uint8Array) {
  requireExecution(bytes.byteLength<=1024*1024);
  const value=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes));
  requireExecution(record(value));
  if(op.service==="harness")requireExecution(Object.keys(value).length===1 && typeof value.text==="string" && value.text.trim());
  if(op.service==="git") {
    if(op.gitAction==="git.fetch"||op.gitAction==="git.push")validateHostGitResult(value,op.gitAction);
    else requireExecution(Object.keys(value).length===1 &&
      (value.oid===null||typeof value.oid==="string" && /^[0-9a-f]{40}$/.test(value.oid)));
  }
  if(op.service==="browser"){
    const submit=browserRoute(op.resourceId)?.type==="submit";
    requireExecution(Object.keys(value).length===1&&typeof value.state==="string"
      &&(submit?value.state==="confirmed":["verified","missing","unknown"].includes(value.state)));
  }
  return value;
}

type Target = { ledger:ExecutionLedger; blob:BlobProvider; tick:()=>Promise<void>; cancel:(id:string)=>Promise<unknown> };
export type Invocation = { service:HostService; resourceId:string; scope:string; requestId:string; payload:unknown;
  expectedVersion?:number; signal?:AbortSignal };

export async function invokeBoundService({ledger,blob,tick,cancel}:Target,input:Invocation) {
  const {service,signal}=input;
  const kind=service.service;
  const resourceId=executionId(input.resourceId),scope=executionId(input.scope);
  const action=service.service==="git"?service.gitAction??"git.read":serviceAction(kind,resourceId);
  const check=async()=>{
    const grant=(await ledger.bindings()).find(g=>g.resourceId===resourceId);
    requireExecution(grant && grant.scope===scope && grant.kind===kind && grant.action===action && !grant.revoked
      && (input.expectedVersion===undefined || input.expectedVersion===grant.version)
      && grant.expiresAt>await dbNow(ledger.options.db),"EXECUTION_FENCED","主机资源授权已失效");
    const host=(await ledger.hosts()).find(item=>item.hostId===grant.hostId);
    requireExecution(host&&grant.ownerVersion&&ownerMatches(host,grant),"EXECUTION_FENCED","主机资源登记已失效");
    return {...grant,ownerVersion:grant.ownerVersion};
  };
  signal?.throwIfAborted();
  const grant=await check();
  const host=(await ledger.hosts()).find(item=>item.hostId===grant.hostId);
  const capability=serviceCapability(kind);
  requireExecution(host&&!host.local&&host.state==="ready"&&host.capability.capabilities.includes(capability),
    "HOST_SERVICE_UNAVAILABLE","绑定主机未就绪或尚未启用所需的服务");
  const id="host:"+hash([scope,resourceId,action,executionId(input.requestId)]);
  const data=canonicalBytes(input.payload);
  requireExecution(data.byteLength<=1024*1024);
  const digest=digestBytes(data);
  const operation:HostOperation={kind:"host",resourceId,grantVersion:grant.version,ownerVersion:grant.ownerVersion,...service};
  if(kind==="harness") {
    const payload=input.payload;
    requireExecution(record(payload));
    operation.profileDigest=hash([payload.projectId??null,payload.runtime,payload.model]);
  }
  const spec:ExecutionSpec={taskId:id,scope,inputs:[digest],operation,action,releaseId:hash([action,grant.version,digest]),
    recoveryClass:"host_bound",requirements:{cpu:1,memoryMiB:256,hostId:grant.hostId,capabilities:[capability],bindings:[resourceId]}};
  if((service.service==="harness"||service.service==="browser") && service.operator) {
    const {releaseId,runId,unitRunId}=service.operator;
    Object.assign(spec,{releaseId,runId,unitRunId});
  }
  requireExecution(await hostCaller(ledger.options.db,spec),"EXECUTION_FENCED","原请求已失效");
  requireExecution(await blob.put(data,digest)===digest);
  let task=await ledger.submit(spec);
  const clock=ledger.options.clock??new SystemClock();
  let deadline=clock.monotonic()+300;
  try {
    while(!terminal.includes(task.state)) {
      signal?.throwIfAborted();
      if(task.state==="conflict")deadline=clock.monotonic()+300;
      requireExecution(clock.monotonic()<deadline && task.state!=="host_bound" && task.state!=="paused",
        "HOST_SERVICE_UNAVAILABLE","绑定主机尚未完成操作");
      if(task.state==="queued"||task.state==="conflict") {
        const current=await check();
        requireExecution(current.version===grant.version&&current.hostId===grant.hostId&&await hostCaller(ledger.options.db,spec),
          "EXECUTION_FENCED","原授权已失效");
        if(task.state==="queued")await tick();
      }
      await clock.sleep(0.2);
      const updated=await ledger.task(id);
      requireExecution(updated);
      task=updated;
    }
    requireExecution(task.state==="completed" && task.result,"HOST_SERVICE_INCOMPLETE","执行结果尚未确认，无法自动重试");
    const bytes=await blob.get(task.result);
    requireExecution(digestBytes(bytes)===task.result);
    const result=hostResult(operation,bytes);
    signal?.throwIfAborted();
    const current=await check();
    requireExecution(current.version===grant.version&&current.hostId===grant.hostId&&await hostCaller(ledger.options.db,spec),
      "EXECUTION_FENCED","原授权已失效");
    return result;
  } catch(error) {
    if(!terminal.includes(task.state))await cancel(id).catch(()=>undefined);
    throw error;
  }
}

export function delegatedHarness(plane:()=>Promise<ExecutionPlane>) {
  const hasRemoteHarness=async(sessionId:string)=> (await (await plane()).ledger.bindings())
    .some(binding=>binding.resourceId==="harness:"+sessionId);
  const remoteHarness:RemoteHarnessRun=async input=>{
    const {sessionId,turnId,role,runtime,model,prompt,projectId,businessSystemId}=input;
    requireExecution(role==="foreman"&&/^fs-[\da-f-]{36}$/.test(sessionId)&&!!input.claimToken);
    const payload={sessionId,turnId,role,runtime,model,prompt,...(projectId&&{projectId}),...(businessSystemId&&{businessSystemId})};
    const result=await (await plane()).invoke({service:{service:"harness",sessionId,turnId,claimDigest:hash(input.claimToken)},
      scope:businessSystemId??"factory",resourceId:"harness:"+sessionId,requestId:turnId,payload,signal:input.signal});
    return {text:result.text as string};
  };
  return {hasRemoteHarness,remoteHarness,operatorPlane:plane};
}
