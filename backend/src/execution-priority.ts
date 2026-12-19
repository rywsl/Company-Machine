import { hash, rankHost, type Allocation, type Binding, type Host, type Owner } from "./execution-model";

export const prioritySeconds=900;
export type PriorityPolicy={caseId:string;reuseSeconds:number};
export function validPrioritySeconds(value:unknown):value is number {
  return typeof value==="number"&&Number.isSafeInteger(value)&&value>=0&&value<=prioritySeconds;
}

// This identifies work, never a particular dispatch or an authorization.
// Keep service operations intact: distinct login sessions, external effect
// claims and repository actions must not inherit one another's precedence.
function identity(task:Allocation,grants:Binding[]) {
  const {spec}=task;
  const {scope,releaseId,action,requirements,operation,machineId,serviceGrantVersion,recoveryClass,callerGuard,offlineSeconds}=spec;
  const bindings=grants.filter(g=>requirements.bindings.includes(g.resourceId))
    .sort((a,b)=>a.resourceId<b.resourceId?-1:a.resourceId>b.resourceId?1:0);
  return hash({scope,releaseId,action,requirements,operation,recoveryClass,bindings,
    source:operation.kind==="machine"?spec.inputs[0]:null,machineId:machineId??null,serviceGrantVersion:serviceGrantVersion??null,
    caller:callerGuard?[callerGuard.unitId,callerGuard.machineUpdatedAt,callerGuard.frozenReleaseId??null,
      callerGuard.liveSourceRef??null,callerGuard.requiresMachineGrant??false]:null,offlineSeconds:offlineSeconds??null});
}

// Do not infer priorities for duplicates, takeovers or other lifecycle phases.
// The execution ledger checks live ownership and caller authority in the same transaction.
export function competition(host:Host,owner:Owner,waiter:Allocation,holders:Allocation[],grants:Binding[],now:number) {
  if(!holders.length||waiter.attempt!==0||holders.some(t=>t.attempt!==1||!["running","preparing","allocated"].includes(t.state)))return;
  const identities=new Map<string,string>();
  const actors=[];
  for(const task of [waiter,...holders]) {
    if(task.spec.placement||task.hold||task.cancelRequested||task.checkpoint||task.provisionalReceipt||
      !rankHost(host,task.spec,[],grants,now))return;
    const key=identity(task,grants);
    identities.set(task.spec.taskId,key);
    actors.push(hash([key,task===waiter?"waiting":task.state,task.devices??[]]));
  }
  if(new Set(identities.values()).size!==identities.size)return;
  const {cpu,memoryMiB,gpus,platform,arch,bun,capabilities}=host.capability;
  const signature=hash([owner,host.homeScope??null,host.version,cpu,memoryMiB,gpus,platform,arch,bun,capabilities,actors.sort()]);
  return {signature,identities};
}
