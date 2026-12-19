import * as os from "node:os";
import { resolve } from "node:path";
import type { HostOperation } from "./host-service";
import type { MachinePortability, MachineReplica, Placement } from "./execution-portability";
import { FactoryError } from "./legacy/errors";
import { canonicalBytes, digestBytes } from "./legacy/foundation";

export const executionProtocol = "mao.execution/1";
export const executionVersion = "1.1";
export const frameLimit = 256 * 1024;
export const leaseMs = 60_000;
export const heartbeatMs = 15_000;
export const staleMs = 45_000;
export const inviteMs = 600_000;
export const idPattern = /^[a-zA-Z0-9_][a-zA-Z0-9.:@_-]{0,191}$/;
export const digestPattern = /^sha256:[a-f0-9]{64}$/;

export function requireExecution(value: unknown, code = "EXECUTION_INVALID", message = "执行参数无效"): asserts value {
  if (!value) throw new FactoryError(code, message);
}
export function executionId(input: unknown): string {
  requireExecution(typeof input === "string" && idPattern.test(input));
  return input;
}
export function positive(input: unknown, max = Number.MAX_SAFE_INTEGER): number {
  requireExecution(typeof input === "number" && Number.isSafeInteger(input) && input > 0 && input <= max);
  return input;
}
export function record(input: unknown): input is Record<string, unknown> {
  return !!input && typeof input === "object" && !Array.isArray(input);
}
export function hash(input: unknown) { return digestBytes(canonicalBytes(input)); }
export function digest(input: unknown) {
  requireExecution(typeof input === "string" && digestPattern.test(input));
  return input;
}
function ids(input: unknown) {
  requireExecution(Array.isArray(input) && input.length <= 64);
  const result = input.map(executionId);
  requireExecution(new Set(result).size === result.length);
  return result.sort();
}

export type Gpu = { id: string; memoryMiB: number; backend: string };
export type OwnerResource = {
  resourceId:string; scope:string; action:"git.read"|"git.fetch"|"git.push"|"browser.check"|"browser.operator"|"harness.chat"|"harness.operator"|"harness.login"; ownerVersion:string;
  git?:{repoId:string;branch:string;login:"manager"|"ssh-agent"|"deploy-key";deploy?:import("./host-git-protocol").DeployTarget};
};
export type Capacity = {
  ownerResources?:OwnerResource[];
  platform: string; arch: string; bun: string; cpu: number; memoryMiB: number; gpus: Gpu[];
  capabilities: string[]; cache: string[]; speed: number; bandwidth: number;
};
export type Host = {
  hostId: string; nodeId: string; name: string; nodeGeneration: number; connectionGeneration: number;
  local: boolean; state: "pending" | "authorized" | "ready" | "draining" | "revoked" | "incompatible" | "offline";
  version: string; capability: Capacity; lastSeen: number; grantVersion: number; homeScope?:string;
};
export type CheckpointContract = { format:"mao.machine/1"; mode:"pure"; sourceDigest:string; entrypoint:string };
export function checkpointContract(value:unknown):CheckpointContract {
  requireExecution(record(value)&&value.format==="mao.machine/1"&&value.mode==="pure"&&
    typeof value.entrypoint==="string"&&value.entrypoint.length<=512&&/^[\w./-]+$/.test(value.entrypoint)
    &&value.entrypoint.split("/").every(part=>part&&part!==".."&&part!=="."));
  return {format:"mao.machine/1",mode:"pure",sourceDigest:digest(value.sourceDigest),entrypoint:value.entrypoint};
}
export const runtimeFingerprint=(cap:Capacity)=>hash([cap.platform,cap.arch,cap.bun,"mao.machine/1"]);
export type Binding = {
  replica?:MachineReplica;
  portability?:MachinePortability;
  ownerVersion?:string;
  deviceId?:string;
  shared?:boolean;
  reservation?:Requirements;
  reservationVersions?:Record<string,number>;
  checkpoint?:CheckpointContract;
  resourceId: string; hostId:string; kind: "gpu" | "account" | "browser" | "git" | "harness" | "directory" | "service";
  scope: string; action: string; limit: number; expiresAt: number; version: number; revoked:boolean;
};
export type Requirements = {
  cpu: number; memoryMiB: number; capabilities: string[]; bindings: string[]; hostId?: string;
  platform?: string; arch?: string; gpu?: { count: number; minimumMemoryMiB:number; backend?: string };
};
export type CallerGuard = {
  requiresMachineGrant?:boolean; frozenReleaseId?:string; liveSourceRef?:string;
  unitId:string; machineUpdatedAt:string; ownerHash?:string; claimSource?:"unit_run_owners"|"session_id";
};
export type ExecutionSpec = {
  placement?:Placement;
  offlineSeconds?:number;
  machineId?:string; runId?:string; unitRunId?:string; callerGuard?:CallerGuard; serviceGrantVersion?:number;
  taskId:string; releaseId:string; scope:string; action:string; inputs:string[];
  recoveryClass:"migratable"|"checkpointable"|"host_bound"; requirements:Requirements;
  operation: HostOperation | { kind:"verify" } | { kind:"machine"; entrypoint:string; checkpoint?:CheckpointContract }
    | {kind:"snapshot";resourceId:string;grantVersion:number;size:number;digest:string};
};
export type TaskState = "queued" | "allocated" | "preparing" | "running" | "committing" | "completed" |
  "paused" | "pausing" | "cancelling" | "cancelled" | "failed" | "result_unknown" | "host_bound" | "conflict";
export type Owner = {
  authorityEpoch:string; hostId:string; nodeId:string; nodeGeneration:number; connectionGeneration:number; grantVersion:number;
};
export type ExecutionAuthority = Owner & {
  taskId:string; attempt:number; allocationId:string; fencingToken:number; grants:Record<string,number>;
};
export type Allocation = {
  capacityDeclines?:Record<string,number>;
  competition?:string; waitingOn?:string[]; reusedPriority?:{caseId:string;expiresAt:number};
  offlineStarted?:boolean;
  businessReceipt?:"pending"|"applied";
  cancelRequested?:boolean; hold?:boolean; stopEvidence?:string;
  upload?:{manifest:string;confirmed:number[];sealed?:string};
  spec:ExecutionSpec; state:TaskState; attempt:number; createdAt:number; updatedAt:number;
  authority?:ExecutionAuthority; expiresAt?:number; devices?:string[]; result?:string;
  checkpoint?:Checkpoint; reason?:string; waitingFor?:string; priorityUntil?:number;
  reconciliation?:{allocationId:string;checkpointId?:string;evidenceRef:string;confirmedAt:number};
  restoreReview?:{reviewId:string;outcome:"applied"|"not_applied";action:"rebuild_required"|"do_not_replay";evidenceRef:string;reviewedAt:number};
  provisionalReceipt?:{allocationId:string;digest:string;receivedAt:number};
};
export type Checkpoint = {
  id:string; taskId:string; releaseId:string; inputs:string[]; format:"mao.verify/1"|"mao.machine/1";
  stateDigest?:string; runtimeFingerprint?:string; bindingDigest?:string;
  completed:number; sourceAllocationId:string; sourceGeneration:number; sealedAt:number;
  digest:string; status:"sealed"|"adopted"; adoptedBy?:string;
};
export const assigned: TaskState[] = ["allocated","preparing","running","pausing","committing","cancelling"];
export const terminal: TaskState[] = ["cancelled","failed","completed","result_unknown"];
export const reserved=(task:Allocation)=>assigned.includes(task.state)||!!task.hold;

export function localCapacity(): Capacity {
  const api = os as typeof os & { availableParallelism():number; totalmem():number };
  const capabilities = ["cas.verify", "machine.bun", "machine.checkpoint.v1"];
  for (const name of ["git","podman","kiri","chromium","google-chrome","chrome","codex","claude","kimi","qwen","agy","pi","dsh-acp","zcode"]) {
    if (Bun.which(name)) capabilities.push("executable." + name);
  }
  return { platform:process.platform, arch:process.arch, bun:Bun.version, cpu:api.availableParallelism(),
    memoryMiB:Math.max(1,Math.floor(api.totalmem()/1048576)), capabilities, gpus:[], cache:[], speed:0.5, bandwidth:0.5 };
}

function fraction(value:unknown) {
  requireExecution(typeof value === "number" && value >= 0 && value <= 1);
  return value;
}
export function capacity(input: unknown): Capacity {
  requireExecution(record(input) && Array.isArray(input.gpus) && input.gpus.length <= 128 &&
    Array.isArray(input.cache) && input.cache.length <= 256);
  const gpus = input.gpus.map(gpu => {
    requireExecution(record(gpu));
    return { id:executionId(gpu.id), memoryMiB:positive(gpu.memoryMiB), backend:executionId(gpu.backend) };
  });
  requireExecution(new Set(gpus.map(gpu => gpu.id)).size === gpus.length);
  const resources=input.ownerResources??[];
  requireExecution(Array.isArray(resources)&&resources.length<=128);
  const ownerResources=resources.map((item):OwnerResource=>{
    requireExecution(record(item)&&Object.keys(item).length===(item.git===undefined?4:5)&&
      (item.action==="git.read"||item.action==="git.fetch"||item.action==="git.push"
        ||item.action==="browser.check"||item.action==="browser.operator"||item.action==="harness.chat"||item.action==="harness.operator"));
    const result:OwnerResource={resourceId:executionId(item.resourceId),scope:executionId(item.scope),action:item.action,ownerVersion:digest(item.ownerVersion)};
    const git=item.git;
    if(git!==undefined) {
      requireExecution((item.action==="git.fetch"||item.action==="git.push")&&record(git)&&Object.keys(git).length===(git.login==="deploy-key"?4:3)
        &&typeof git.repoId==="string"&&/^[a-z0-9][a-z0-9_-]{0,95}$/.test(git.repoId)
        &&typeof git.branch==="string"&&/^[a-zA-Z0-9][a-zA-Z0-9_./-]{0,159}$/.test(git.branch)
        &&(git.login==="manager"||git.login==="ssh-agent"||git.login==="deploy-key"));
      result.git={repoId:git.repoId,branch:git.branch,login:git.login};
      if(git.login==="deploy-key"){
        const deploy=git.deploy;
        requireExecution(record(deploy)&&Object.keys(deploy).length===3);
        result.git.deploy={target:digest(deploy.target),branchId:digest(deploy.branchId),accountId:digest(deploy.accountId)};
      }
    }
    return result;
  });
  requireExecution(new Set(ownerResources.map(item=>item.resourceId)).size===ownerResources.length);
  return { cpu:positive(input.cpu,65536), memoryMiB:positive(input.memoryMiB), capabilities:ids(input.capabilities),
    ...(input.ownerResources!==undefined&&{ownerResources}),
    platform:executionId(input.platform), arch:executionId(input.arch), bun:executionId(input.bun),
    speed:fraction(input.speed), bandwidth:fraction(input.bandwidth), cache:input.cache.map(digest), gpus };
}

// A capacity file can declare hardware and scheduling limits, never a login,
// file delegation or private node service. Those require separate local opt-in.
export async function configuredCapacity(path?:string):Promise<Capacity|undefined> {
  if(!path) return;
  try {
    const file=Bun.file(resolve(path));
    requireExecution(file.size<=frameLimit);
    const value=capacity(await file.json());
    delete value.ownerResources;
    value.capabilities=value.capabilities.filter(name=>!name.startsWith("host.")
      &&name!=="cas.snapshot"&&name!=="cas.verify.offline.1");
    return value;
  } catch {
    throw new FactoryError("NODE_CAPACITY_INVALID","请检查 MAO_NODE_CAPABILITIES 指定的节点容量文件");
  }
}

export function requirements(value:unknown, kind:"verify"|"machine"):Requirements {
  requireExecution(record(value));
  const supported = ["cpu","memoryMiB","capabilities","bindings","hostId","platform","arch","gpu","runtime"];
  requireExecution(Object.keys(value).every(k=>supported.includes(k)) && (value.runtime === undefined || value.runtime === "local"));
  let gpu:Requirements["gpu"];
  if (value.gpu !== undefined) {
    requireExecution(record(value.gpu));
    gpu = {count:positive(value.gpu.count,128),minimumMemoryMiB:positive(value.gpu.minimumMemoryMiB),
      ...(value.gpu.backend !== undefined && {backend:executionId(value.gpu.backend)})};
  }
  const capabilities = ids(value.capabilities ?? []);
  const required = kind === "machine" ? "machine.bun" : "cas.verify";
  if (!capabilities.includes(required)) capabilities.push(required);
  return {
    cpu:positive(value.cpu ?? 1,65536), memoryMiB:positive(value.memoryMiB ?? (kind === "machine" ? 256 : 64)),
    capabilities, bindings:ids(value.bindings ?? []),
    ...(value.hostId !== undefined && {hostId:executionId(value.hostId)}),
    ...(value.platform !== undefined && {platform:executionId(value.platform)}),
    ...(value.arch !== undefined && {arch:executionId(value.arch)}), ...(gpu && {gpu}),
  };
}

export function compatible(version:string) {
  const match = /^(\d+)\.(\d+)(?:\.\d+)?$/.exec(version);
  const [major, minor] = executionVersion.split(".").map(Number);
  return !!match && Number(match[1]) === major && Number(match[2]) <= minor && Number(match[2]) >= minor-1;
}

export const supportedGpu=(backend:string)=>backend==="cuda"||backend==="rocm";

// Pin nested permissions as part of the Machine service approval. Rebinding a
// logical GPU handle must not silently change which device a service can use.
export function approveReservation(host:Host,grants:Binding[],scope:string,reservation:Requirements) {
  const versions:Record<string,number>=Object.create(null);
  const devices=new Set<string>();
  for(const id of reservation.bindings) {
    const grant=grants.find(g=>g.resourceId===id);
    requireExecution(grant&&!grant.replica&&!grant.portability&&grant.hostId===host.hostId&&grant.scope===scope&&grant.action==="machine.call"&&!grant.revoked,
      "BINDING_CONFLICT","预留资源必须使用同一主机和业务范围内有效的 Machine 授权");
    versions[id]=grant.version;
    if(grant.kind!=="gpu") continue;
    const device=host.capability.gpus.find(g=>g.id===(grant.deviceId??id));
    const gpu=reservation.gpu;
    requireExecution(gpu&&device&&supportedGpu(device.backend)&&device.memoryMiB>=gpu.minimumMemoryMiB
      &&(!gpu.backend||gpu.backend===device.backend),"BINDING_CONFLICT","GPU 后端、显存或授权不符");
    gpu.backend=device.backend;
    devices.add(device.id);
  }
  requireExecution(devices.size===(reservation.gpu?.count??0),"BINDING_CONFLICT","GPU 数量必须匹配指定的独占设备授权");
  return versions;
}

export function approvedService(grant:Binding,grants:Binding[],now:number) {
  if(grant.revoked||grant.expiresAt<=now) return false;
  const ids=grant.reservation?.bindings??[];
  if(!ids.length) return !grant.reservation?.gpu;
  return ids.every(id=>grants.some(g=>g.resourceId===id&&g.hostId===grant.hostId&&g.scope===grant.scope&&g.action===grant.action
    &&!g.revoked&&g.expiresAt>now&&g.version===grant.reservationVersions?.[id]));
}

export const harnessAction=(id:string)=>id.startsWith("harness:operator:")?"harness.operator":"harness.chat";
export const browserAction=(id:string)=>id.startsWith("browser:operator:")?"browser.operator":"browser.check";
export function browserRoute(id:string) {
  const match=/^browser:operator:([\w.:-]+):(verify|submit):([a-zA-Z0-9][a-zA-Z0-9_.-]{0,47})$/.exec(id);
  if(match)return {unitId:match[1],type:match[2] as "verify"|"submit",name:match[3]};
}

export function ownerMatches(host:Host,grant:Binding) {
  const kind=grant.kind;
  if(grant.action==="harness.login"||grant.resourceId.startsWith("login:"))return kind==="harness"&&host.local&&grant.hostId===host.hostId
    &&grant.action==="harness.login"&&host.capability.ownerResources?.some(row=>row.resourceId===grant.resourceId
      &&row.action===grant.action&&row.scope===grant.scope&&row.ownerVersion===grant.ownerVersion)===true;
  if(kind!=="git"&&kind!=="browser"&&kind!=="harness") return !grant.ownerVersion;
  if(kind==="git"&&!["git.read","git.fetch","git.push"].includes(grant.action))return false;
  const action=kind==="git"?grant.action:kind==="browser"?browserAction(grant.resourceId):harnessAction(grant.resourceId);
  return !host.local&&grant.hostId===host.hostId&&grant.action===action&&host.capability.capabilities.includes("host."+kind+".1")
    &&host.capability.ownerResources?.some(row=>row.action===action&&row.scope===grant.scope
      &&row.resourceId===grant.resourceId&&row.ownerVersion===grant.ownerVersion)===true;
}

export type Match = {host:Host; devices:string[]; score:number; busy:boolean; blockers:string[]};

// Recheck the exact devices that were assigned. A replacement GPU, even with
// the same backend and memory, is not the device the administrator approved.
export function allocationFits(task:Allocation,cap:Capacity,others:Allocation[]) {
  const req=task.spec.requirements, devices=task.devices??[], gpu=req.gpu;
  return (!req.hostId||req.hostId===task.authority?.hostId)&&(!req.arch||req.arch===cap.arch)&&(!req.platform||req.platform===cap.platform)
    &&others.reduce((sum,v)=>sum+v.spec.requirements.cpu,req.cpu)<=cap.cpu
    &&others.reduce((sum,v)=>sum+v.spec.requirements.memoryMiB,req.memoryMiB)<=cap.memoryMiB
    &&devices.length===(gpu?.count??0)&&new Set(devices).size===devices.length
    &&(!gpu||task.spec.operation.kind!=="machine"||!!gpu.backend&&supportedGpu(gpu.backend))
    &&devices.every(id=>cap.gpus.some(g=>g.id===id&&g.memoryMiB>=(gpu?.minimumMemoryMiB??0)
      &&(!gpu?.backend||g.backend===gpu.backend))&&!others.some(other=>other.devices?.includes(id)))
    &&req.capabilities.every(value=>cap.capabilities.includes(value))
    &&(task.checkpoint?.format!=="mao.machine/1"||task.checkpoint.runtimeFingerprint===runtimeFingerprint(cap))
    &&!others.some(other=>other.spec.taskId===task.spec.taskId);
}

// A named home scope makes sharing opt-in. A grant for an account, directory
// or GPU alone does not delegate execution of arbitrary Machine programs.
export function scopeMatches(host:Host,spec:ExecutionSpec,grants:Binding[],now:number) {
  if(!host.homeScope||spec.scope===host.homeScope) return true;
  const required=spec.requirements.bindings;
  if(!required.length)return false;
  if(spec.operation.kind==="machine") {
    const key="machine:"+spec.machineId;
    if(!spec.machineId||!required.includes(key)||!grants.some(g=>g.resourceId===key&&g.kind==="service"&&g.version===spec.serviceGrantVersion))
      return false;
  }
  return required.every(id=>grants.some(g=>g.resourceId===id&&g.hostId===host.hostId&&g.scope===spec.scope&&g.action===spec.action
    &&!g.revoked&&g.expiresAt>now));
}

export function rankHost(host:Host, spec:ExecutionSpec, allocated:Allocation[], grants:Binding[], now:number):Match | undefined {
  const cap = host.capability;
  const req = spec.requirements;
  if (host.state !== "ready" || !scopeMatches(host,spec,grants,now) || !compatible(host.version) || (!host.local && host.lastSeen + staleMs <= now)
    || (req.hostId && req.hostId !== host.hostId) || (req.arch && req.arch !== cap.arch) || (req.platform && req.platform !== cap.platform)
    || cap.cpu < req.cpu || cap.memoryMiB < req.memoryMiB || req.capabilities.some(c => !cap.capabilities.includes(c))) return;
  const gpu = req.gpu;
  const gpuGrants=grants.filter(g=>g.hostId===host.hostId&&g.kind==="gpu");
  const required=gpuGrants.filter(g=>req.bindings.includes(g.resourceId));
  const named=new Set(required.map(g=>g.deviceId??g.resourceId));
  if (required.length&&(!gpu||named.size!==gpu.count)) return;
  if (spec.operation.kind==="machine"&&gpu&&(!named.size||!gpu.backend||!supportedGpu(gpu.backend))) return;
  const eligible = gpu ? cap.gpus.filter(device => device.memoryMiB >= gpu.minimumMemoryMiB &&
    (!gpu.backend || device.backend === gpu.backend) &&
    (named.size?named.has(device.id):!gpuGrants.some(g=>(g.deviceId??g.resourceId)===device.id))) : [];
  if (gpu && eligible.length < gpu.count) return;
  const active = allocated.filter(task => reserved(task) && task.authority?.hostId === host.hostId);
  const free = eligible.filter(device => !active.some(task=>task.devices?.includes(device.id)));
  const cpu = active.reduce((n,task) => n + task.spec.requirements.cpu, 0);
  const memory = active.reduce((n,task) => n + task.spec.requirements.memoryMiB, 0);
  const overBudget=cpu+req.cpu>cap.cpu||memory+req.memoryMiB>cap.memoryMiB;
  const blockers=new Set(active.filter(task=>overBudget||gpu&&free.length<gpu.count&&
    task.devices?.some(id=>eligible.some(device=>device.id===id))).map(task=>task.spec.taskId));
  for (const resourceId of req.bindings) {
    const grant = grants.find(entry => entry.resourceId === resourceId);
    if (!grant || grant.hostId !== host.hostId || grant.revoked || grant.scope !== spec.scope || grant.action !== spec.action || grant.expiresAt <= now) return;
    if (spec.serviceGrantVersion!==undefined && resourceId==="machine:"+spec.machineId
      &&(grant.version!==spec.serviceGrantVersion||!approvedService(grant,grants,now)
        ||grant.reservation?.bindings.some(id=>!req.bindings.includes(id)))) return;
    if (!ownerMatches(host,grant)) return;
    if (spec.operation.kind==="host"&&(spec.operation.ownerVersion!==grant.ownerVersion
      ||grant.kind!==spec.operation.service||grant.resourceId!==spec.operation.resourceId
      ||grant.version!==spec.operation.grantVersion)) return;
    if (spec.operation.kind==="snapshot"&&(grant.kind!=="directory"||grant.resourceId!==spec.operation.resourceId
      ||grant.version!==spec.operation.grantVersion)) return;
    const consumers=active.filter(task=>task.spec.requirements.bindings.includes(resourceId));
    if(consumers.length>=grant.limit) for(const task of consumers) blockers.add(task.spec.taskId);
  }
  // A repeated input is transferred once. Server-side CAS is directly
  // available to the built-in worker. Cache hints never replace a grant.
  const inputs=[...new Set(spec.inputs)];
  const available=(id:string)=>host.local||cap.cache.includes(id);
  const hit=inputs.length?inputs.filter(available).length/inputs.length:1;
  const headroom=Math.max(0,Math.min(1-cpu/cap.cpu,1-memory/cap.memoryMiB));
  // Required tools already passed the capability filter. A Machine additionally
  // needs its frozen program, which is the first object in its execution spec.
  const ready=spec.operation.kind!=="machine"||!!inputs.length&&available(inputs[0]);
  const transfer=spec.operation.kind==="snapshot"&&!host.local?1:1-hit;
  const network=1-transfer*(1-cap.bandwidth);
  const score=30*hit+25*headroom+20*cap.speed+(ready?15:0)+10*network;
  return {host,devices:free.slice(0,gpu?.count ?? 0).map(value=>value.id),score,busy:blockers.size>0,blockers:[...blockers]};
}
