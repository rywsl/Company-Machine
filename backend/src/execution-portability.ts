import {
  checkpointContract, executionId, hash, positive, record, requireExecution,
  type Binding, type CheckpointContract, type ExecutionSpec, type Requirements,
} from "./execution-model";

type PureSource = Omit<CheckpointContract,"format">;
export type MachineReplica = PureSource & {machineId:string};
export type ReplicaPin = {hostId:string;resourceId:string;version:number};
export type MachinePortability = PureSource & {replicas:ReplicaPin[]};
export type Placement = MachinePortability & {primary:string};

function permit(value:unknown):asserts value {
  requireExecution(value,"BINDING_CONFLICT","请核对纯计算程序、主机范围及每台备选主机的授权版本");
}
function source(value:unknown):PureSource {
  permit(record(value));
  const {mode,entrypoint,sourceDigest}=checkpointContract({...value,format:"mao.machine/1"});
  return {mode,entrypoint,sourceDigest};
}
export function pureBudget(value:Requirements) {
  return !value.hostId&&!value.gpu&&!value.bindings.length
    &&value.capabilities.every(id=>id==="machine.bun"||id==="machine.checkpoint.v1");
}
export function replicaApproval(value:unknown):MachineReplica {
  permit(record(value)&&Object.keys(value).every(k=>["machineId","sourceDigest","entrypoint","mode"].includes(k)));
  return {...source(value),machineId:executionId(value.machineId)};
}
export function requestedReplicas(value:unknown) {
  permit(record(value)&&Object.keys(value).every(k=>["replicas","sourceDigest","entrypoint","mode"].includes(k))
    &&Array.isArray(value.replicas)&&value.replicas.length>0&&value.replicas.length<=16);
  const ids=new Set<string>();
  return value.replicas.map(item=>{
    permit(record(item)&&Object.keys(item).every(k=>k==="resourceId"||k==="version"));
    const resourceId=executionId(item.resourceId);
    permit(resourceId.startsWith("machine-replica:")&&!ids.has(resourceId));
    ids.add(resourceId);
    return {resourceId,version:positive(item.version)};
  });
}
function approved(grant:Binding|undefined,pin:ReplicaPin,scope:string,replica:MachineReplica,now:number) {
  return grant?.kind==="service"&&grant.action==="machine.call"&&grant.scope===scope&&!grant.revoked
    &&grant.expiresAt>now&&grant.hostId===pin.hostId&&grant.version===pin.version&&grant.resourceId===pin.resourceId
    &&grant.replica&&hash(grant.replica)===hash(replica);
}
export function approvePlacement(input:unknown,service:Binding,grants:Binding[],now:number):MachinePortability {
  const contract=source(input);
  permit(service.kind==="service"&&service.action==="machine.call"&&service.resourceId.startsWith("machine:")
    &&(!service.reservation||pureBudget(service.reservation))
    &&(!service.checkpoint||hash(source(service.checkpoint))===hash(contract)));
  const machineId=executionId(service.resourceId.slice(8));
  const hosts=new Set([service.hostId]);
  const replicas=requestedReplicas(input).map(item=>{
    const grant=grants.find(g=>g.resourceId===item.resourceId);
    permit(grant&&!hosts.has(grant.hostId));
    const pin={...item,hostId:grant.hostId};
    permit(approved(grant,pin,service.scope,{...contract,machineId},now));
    hosts.add(grant.hostId);
    return pin;
  });
  return {...contract,replicas};
}

// A worker needs both the primary service approval and its own pinned grant.
// Only the scheduler's private matching view substitutes the selected host.
// Neither SQL bindings nor the frozen specification change on handoff.
export function placementGrants(spec:ExecutionSpec,hostId:string,grants:Binding[],now:number):Binding[] {
  const plan=spec.placement;
  if(!plan)return grants;
  const key="machine:"+spec.machineId;
  const service=grants.find(g=>g.resourceId===key);
  const op=spec.operation;
  const req=spec.requirements;
  if(!service?.portability||service.hostId!==plan.primary||service.revoked||service.expiresAt<=now
    ||service.version!==spec.serviceGrantVersion||service.scope!==spec.scope||spec.action!=="machine.call"
    ||!spec.machineId||op.kind!=="machine"||plan.sourceDigest!==spec.inputs[0]||plan.entrypoint!==op.entrypoint
    ||hash(plan)!==hash({...service.portability,primary:service.hostId})
    ||req.bindings.length!==1||req.bindings[0]!==key||!pureBudget({...req,bindings:[]})
    ||spec.recoveryClass!==(op.checkpoint?"checkpointable":"migratable")
    ||hash(op.checkpoint??null)!==hash(service.checkpoint??null))return [];
  if(hostId===plan.primary)return [service];
  const pin=plan.replicas.find(p=>p.hostId===hostId);
  const grant=grants.find(g=>g.resourceId===pin?.resourceId);
  if(!pin||!grant||!approved(grant,pin,spec.scope,{...source(plan),machineId:spec.machineId},now))return [];
  return [{...service,hostId,limit:Math.min(service.limit,grant.limit)},grant];
}
