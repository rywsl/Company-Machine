import { createPublicKey, verify } from "node:crypto";
import { hostname } from "node:os";
import { canonicalBytes, randomBearerToken, randomUuid, type Clock } from "./legacy/foundation";
import type { AsyncStateDatabase as DB } from "./state-database";
import { insertIgnore, upsert } from "./sql";
import { dbNow, writeTransaction } from "./management-command";
import { hostCaller, liveOperator, type OperatorClaim } from "./host-service";
import { browserRoute, ownerMatches } from "./execution-model";
import { checkOffline, offlineProof } from "./execution-offline";
import { competition, validPrioritySeconds, type PriorityPolicy } from "./execution-priority";
import { nativeHarnessApprovals, type NativeGrant, type NativeProfile } from "./execution-native";
import { approvePlacement, placementGrants, replicaApproval, requestedReplicas } from "./execution-portability";
import { decodePinnedMachine } from "./production-lineage";
import {
  allocationFits, assigned, capacity, checkpointContract, compatible, digest, executionId, executionProtocol, executionVersion, hash, heartbeatMs, inviteMs, leaseMs, localCapacity,
  runtimeFingerprint, reserved, approveReservation, approvedService, supportedGpu,
  positive, rankHost, requireExecution, requirements, scopeMatches, staleMs, type Allocation, type Binding, type Capacity,
  type ExecutionAuthority, type ExecutionSpec, type Host, type Owner,
} from "./execution-model";

export type ExecutionStoreOptions = {
  db:DB; hostId?:string; mode?:"local"|"distributed"|"ha"; clock?:Clock;
  authorityEpoch?:(tx:DB)=>Promise<string>;
  onConflict?:(resourceId:string,taskIds:string[],tx:DB)=>Promise<void|(()=>void)>;
  recordProgress?:(db:DB,task:Allocation)=>Promise<void>;
  localCapacity?:Capacity;
  localResources?:string;
  recordReceipt?:(db:DB,task:Allocation)=>Promise<void>;
  /** Notify the Machine supervisor after a host failure has committed. */
  onMachineHostFailure?:(machineId:string, reason:string)=>Promise<void>|void;
};
type Tx = {db:DB; epoch:string; now:number; progress?:ExecutionStoreOptions["recordProgress"]};
type HostEntry = {host:Host; publicKey:string; tokenHash:string; challenge:string; challengeUntil:number; epoch:string; fence:number; drain?:boolean; awaitingSocket?:boolean};
type Row = {body:string};
const parsed = <T>(row:Row):T => JSON.parse(row.body);
const token = randomBearerToken;
// Factory and Objective selectors are not business space identifiers.
const outsideBusiness=(grant:Pick<Binding,"action"|"resourceId">)=>grant.action==="harness.login"&&
  (grant.resourceId.startsWith("login:foreman:")||grant.resourceId.startsWith("login:worker:"));
const hostKey = (key:string) => "host-" + hash(key).slice(7,39);

const invalid = (value:unknown) => requireExecution(value,"NODE_AUTH_INVALID","节点身份不可用");
function authorize(value:unknown): asserts value {
  requireExecution(value,"EXECUTION_FENCED","执行授权已失效，请重新核对任务");
}
function proof(publicKey:string, data:unknown, signature:unknown) {
  try {
    const key = createPublicKey(publicKey);
    return key.asymmetricKeyType === "ed25519" && key.export({type:"spki",format:"pem"}) === publicKey &&
      typeof signature === "string" && verify(null,canonicalBytes(data),key,Buffer.from(signature,"base64"));
  } catch { return false; }
}
function ownerFor(host:Host, authorityEpoch:string):Owner {
  const {hostId,nodeId,nodeGeneration,connectionGeneration,grantVersion} = host;
  return {hostId,nodeId,nodeGeneration,connectionGeneration,grantVersion,authorityEpoch};
}
function sameOwner(a:Owner,b:Owner) {
  return a.hostId===b.hostId && a.nodeId===b.nodeId && a.nodeGeneration===b.nodeGeneration &&
    a.connectionGeneration===b.connectionGeneration && a.grantVersion===b.grantVersion && a.authorityEpoch===b.authorityEpoch;
}
function safeHostName(name:unknown):string {
  requireExecution(typeof name==="string" && name.trim() && name.length<=96 && !/[\u0000-\u001f]/.test(name));
  return name.trim();
}
async function lockHost(tx:Tx, hostId:string) {
  // All resource reservations, revocations and results lock this host before individual tasks.
  if (tx.db.dialect==="sqlite") await tx.db.query("UPDATE execution_hosts SET body=body WHERE host_id=?").run(hostId);
  const row=await tx.db.query<Row>("SELECT body FROM execution_hosts WHERE host_id=?"+(tx.db.dialect==="sqlite"?"":" FOR UPDATE")).get(hostId);
  requireExecution(row,"HOST_UNAVAILABLE","主机不可用");
  return parsed<HostEntry>(row);
}
async function saveHost(db:DB, entry:HostEntry) {
  await db.query("UPDATE execution_hosts SET body=? WHERE host_id=?").run(JSON.stringify(entry),entry.host.hostId);
}
async function saveTask(tx:Tx, task:Allocation, material=true) {
  task.updatedAt=tx.now;
  const host=task.waitingFor ?? task.authority?.hostId ?? "";
  await tx.db.query("UPDATE execution_tasks SET state=?,host_id=?,body=? WHERE task_id=?")
    .run(task.state,host,JSON.stringify(task),task.spec.taskId);
  if (task.authority) {
    const {allocationId,taskId}=task.authority;
    await tx.db.query(upsert(tx.db.dialect??"sqlite","execution_allocations",["allocation_id","task_id","body"],["allocation_id"],["body"]))
      .run(allocationId,taskId,JSON.stringify(task.upload&&!task.upload.sealed?{...task,upload:undefined}:task));
    if (material&&task.state!=="completed") await tx.progress?.(tx.db,task);
  }
}
async function getTask(db:DB, id:string, locked=false) {
  const row=await db.query<Row>("SELECT body FROM execution_tasks WHERE task_id=?"+(locked&&db.dialect!=="sqlite"?" FOR UPDATE":"")).get(id);
  return row ? parsed<Allocation>(row) : undefined;
}
async function activeTasks(db:DB, hostId:string) {
  const rows=await db.query<Row>("SELECT body FROM execution_tasks WHERE host_id=? AND state IN ('allocated','preparing','running','committing','pausing','cancelling','result_unknown')"
    +(db.dialect==="sqlite"?"":" FOR UPDATE")).all(hostId);
  return rows.map(parsed<Allocation>).filter(reserved);
}
async function readGrants(db:DB, hostId:string) {
  return (await db.query<Row>("SELECT body FROM execution_bindings WHERE host_id=?"+(db.dialect==="sqlite"?"":" FOR UPDATE")).all(hostId)).map(parsed<Binding>);
}
async function matchingGrants(tx:Tx,hostId:string,spec:ExecutionSpec) {
  const grants=await readGrants(tx.db,hostId);
  if(spec.placement&&spec.placement.primary!==hostId) grants.push(...await readGrants(tx.db,spec.placement.primary));
  return placementGrants(spec,hostId,grants,tx.now);
}
async function lockPlacement(tx:Tx,spec:ExecutionSpec,hostId:string) {
  const primary=spec.placement?.primary;
  if(!primary||primary===hostId)return lockHost(tx,hostId);
  if(primary<hostId)await lockHost(tx,primary);
  const entry=await lockHost(tx,hostId);
  if(primary>hostId)await lockHost(tx,primary);
  return entry;
}
async function serviceConsumers(db:DB,grant:Binding) {
  const hosts=[grant.hostId,...(grant.portability?.replicas.map(pin=>pin.hostId)??[])];
  const consumers:Allocation[]=[];
  for(const id of hosts.sort()) {
    for(const task of await activeTasks(db,id)) {
      if(task.spec.requirements.bindings.includes(grant.resourceId)||Object.hasOwn(task.authority?.grants??{},grant.resourceId))
        consumers.push(task);
    }
  }
  return consumers;
}
async function liveCaller(db:DB,spec:ExecutionSpec) {
  if (spec.operation.kind==="host") return hostCaller(db,spec);
  if (spec.machineId&&spec.serviceGrantVersion===undefined&&!spec.requirements.bindings.includes("machine:"+spec.machineId)) {
    const key="machine:"+spec.machineId;
    if (await db.query("SELECT 1 FROM execution_bindings WHERE resource_id=?"+(db.dialect==="sqlite"?"":" FOR UPDATE"))
      .get(key)) return false;
  }
  const guard=spec.callerGuard;
  if (!guard) return true;
  if (guard.requiresMachineGrant) {
    const grant=await db.query("SELECT 1 FROM business_resource_grants WHERE unit_id=? AND resource_id=? AND kind='machine' AND revoked_at IS NULL"
      +(db.dialect==="sqlite"?"":" FOR UPDATE")).get(guard.unitId,spec.machineId!);
    if (!grant) return false;
  }
  const claim=guard.claimSource==="unit_run_owners";
  const row=await db.query<{owner:string|null;metadata:string}>(`SELECT ${claim?"o.token":"u.session_id"} AS owner,m.metadata FROM unit_runs u
    ${claim?"JOIN unit_run_owners o ON o.unit_run_id=u.id":""}
    JOIN business_runs r ON r.id=u.run_id AND r.status='running' AND r.business_system_id=?
    JOIN business_units m ON m.id=? AND m.status='ready' AND m.kind='machine' AND m.machine_ref=? AND m.updated_at=?
    JOIN business_systems s ON s.id=m.business_system_id AND s.status='active'
    WHERE u.id=? AND u.unit_id=? AND u.run_id=? AND u.status='running'
      AND (u.error IS NULL OR u.error<>'project-secret-updated')${db.dialect==="sqlite"?"":" FOR UPDATE"}`)
    .get(spec.scope,spec.machineId!,guard.liveSourceRef??"cas://"+spec.inputs[0],guard.machineUpdatedAt,spec.unitRunId!,guard.unitId,spec.runId!);
  if (row&&guard.frozenReleaseId) {
    const manifest=await db.query("SELECT release_id,manifest FROM management_releases WHERE run_id=? AND business_id=?").get(spec.runId!,spec.scope);
    const pin=decodePinnedMachine(manifest,spec.machineId!);
    const current=JSON.parse(row.metadata).authoredMachine;
    if (!pin||!current||pin.releaseId!==guard.frozenReleaseId||pin.releaseId!==spec.releaseId||pin.sourceRef!=="cas://"+spec.inputs[0]
      ||current.sourceRef!==guard.liveSourceRef||pin.definitionDigest!==hash({...current,sourceRef:null})) return false;
  }
  return !!row&&(!guard.ownerHash||!!row.owner&&hash(row.owner)===guard.ownerHash);
}
function grantVersions(spec:ExecutionSpec,grants:Binding[]) {
  return Object.fromEntries(grants.filter(g=>spec.requirements.bindings.includes(g.resourceId)||spec.placement&&g.replica)
    .map(g=>[g.resourceId,g.version]));
}
async function checkedCompetition(tx:Tx,entry:HostEntry,waiter:Allocation,holders:Allocation[],grants:Binding[]) {
  const owner=ownerFor(entry.host,tx.epoch);
  const match=competition(entry.host,owner,waiter,holders,grants,tx.now);
  if(!match||entry.epoch!==tx.epoch||!await liveCaller(tx.db,waiter.spec))return;
  for(const task of holders) {
    const claim=task.authority;
    if(!claim||!sameOwner(claim,owner)||(task.expiresAt??0)<=tx.now||
      hash(claim.grants)!==hash(grantVersions(task.spec,grants))||!await liveCaller(tx.db,task.spec))return;
  }
  return match;
}
async function yieldAtCheckpoint(tx:Tx,task:Allocation) {
  if(task.state!=="running"||task.spec.recoveryClass!=="checkpointable")return;
  task.state="pausing";task.priorityUntil=tx.now+leaseMs;
  await saveTask(tx,task);
}
function checkpointGrants(spec:ExecutionSpec,versions:Record<string,number>) {
  // The approved pool is immutable within a call. Each allocation also records
  // the active replica version, which may change at the next safe point.
  return spec.placement?hash([spec.serviceGrantVersion,spec.placement]):hash(versions);
}
function assertMachineContract(spec:ExecutionSpec,grants:Binding[]) {
  const operation=spec.operation;
  authorize(operation.kind==="machine"&&operation.checkpoint&&spec.recoveryClass==="checkpointable"&&spec.machineId);
  const approval=grants.find(g=>g.resourceId==="machine:"+spec.machineId);
  authorize(approval?.checkpoint&&!approval.revoked&&approval.kind==="service"&&(spec.placement||approval.hostId===spec.requirements.hostId)
    &&approval.checkpoint.sourceDigest===spec.inputs[0]&&approval.checkpoint.entrypoint===operation.entrypoint
    &&hash(approval.checkpoint)===hash(operation.checkpoint)&&spec.requirements.bindings.includes(approval.resourceId));
}
function assertMachineCheckpoint(task:Allocation,host:Host,grants:Binding[]) {
  const cp=task.checkpoint,spec=task.spec;
  assertMachineContract(spec,grants);
  authorize(cp&&cp.format==="mao.machine/1"&&cp.taskId===spec.taskId&&cp.releaseId===spec.releaseId
    &&hash(cp.inputs)===hash(spec.inputs)&&cp.runtimeFingerprint===runtimeFingerprint(host.capability)
    &&cp.bindingDigest===checkpointGrants(spec,grantVersions(spec,grants))&&cp.stateDigest
    &&cp.digest===hash([spec,cp.completed,cp.stateDigest,cp.runtimeFingerprint,cp.bindingDigest]));
}
function returnCheckpoint(task:Allocation) {
  // Ownership expires, not the immutable checkpoint. A successor must be able to
  // adopt it again if the previous worker died before sealing another step.
  if (task.checkpoint?.status==="adopted"&&task.checkpoint.adoptedBy===task.authority?.allocationId) {
    task.checkpoint.status="sealed";
    delete task.checkpoint.adoptedBy;
  }
}
function invalidate(task:Allocation,reason:string) {
  returnCheckpoint(task);
  if (task.hold) return;
  const beforeRun=task.state==="allocated"||task.state==="preparing";
  if (task.state==="cancelling") task.state=task.reason==="cancel_after_start"?"result_unknown":"cancelled";
  else if ((task.spec.operation.kind==="machine"||task.spec.operation.kind==="host")&&!beforeRun) task.state="result_unknown";
  else if (task.spec.recoveryClass==="host_bound") task.state="host_bound";
  else task.state="queued";
  // Losing an execution permit is not evidence that a process or an exclusive device stopped.
  if (task.state==="result_unknown") task.hold=true;
  task.reason=reason;
  delete task.waitingFor;
}
async function invalidateHost(tx:Tx, hostId:string, reason:string) {
  for (const task of await activeTasks(tx.db,hostId)) {
    invalidate(task,reason);
    await saveTask(tx,task);
  }
}

function capacityKey(cap:Capacity) {
  return hash([cap.cpu,cap.memoryMiB,cap.gpus,cap.capabilities,cap.platform,cap.arch,cap.bun]);
}
function capacitySlot(host:Host|Owner,epoch:string) {
  return hash([epoch,host.hostId,host.nodeId,host.nodeGeneration,host.connectionGeneration,host.grantVersion]);
}
function capacityDeclines(task:Allocation):Record<string,number>|undefined {
  if(task.capacityDeclines)return task.capacityDeclines;
  // Older queued tasks have only the most recent decline. Carry that
  // deadline across the next allocation before replacing its authority.
  if(task.reason==="capacity_declined"&&task.authority)
    return {[capacitySlot(task.authority,task.authority.authorityEpoch)]:task.updatedAt+heartbeatMs};
}
function declined(task:Allocation,host:Host,now:number,epoch:string) {
  const slots=capacityDeclines(task);
  return !!slots&&slots[capacitySlot(host,epoch)]>now;
}

async function recheckOffers(tx:Tx,host:Host) {
  // A capacity reduction cannot prove that an already started process stopped.
  // Retain those reservations and return only excess pre-start offers.
  const active=await activeTasks(tx.db,host.hostId);
  const pending=(task:Allocation)=>task.state==="allocated"||task.state==="preparing";
  const kept=active.filter(task=>!pending(task));
  for(const task of active.filter(pending).sort((a,b)=>a.authority!.fencingToken-b.authority!.fencingToken)) {
    if(allocationFits(task,host.capability,kept)) {
      kept.push(task);
      continue;
    }
    returnCheckpoint(task);
    task.state="queued";
    task.reason="capacity_changed";
    await saveTask(tx,task);
  }
}
const localEntry = (hostId:string, name:string, capability:Capacity):HostEntry => ({
  host:{hostId,name,capability,nodeId:randomUuid(),nodeGeneration:1,connectionGeneration:1,local:true,
    state:"ready",grantVersion:1,lastSeen:0,version:executionVersion},
  publicKey:"",tokenHash:"",challenge:"",challengeUntil:0,epoch:"",fence:0,
});

export class ExecutionLedger {
  readonly localId:string;
  localOwner!:Owner;
  private initialized?:Promise<void>;
  constructor(readonly options:ExecutionStoreOptions) {
    requireExecution(options.mode!=="ha"||!!options.hostId,"EXECUTION_HOST_REQUIRED","集群模式需要独立主机标识");
    this.localId=executionId(options.hostId??"local");
  }
  start() { return this.initialized??=this.initialize().catch(error=>{this.initialized=undefined; throw error;}); }
  private async initialize() {
    const {db}=this.options;
    const schema=[
      "CREATE TABLE IF NOT EXISTS execution_hosts(host_id VARCHAR(160) PRIMARY KEY,body TEXT NOT NULL)",
      "CREATE TABLE IF NOT EXISTS execution_invites(digest VARCHAR(80) PRIMARY KEY,expires_at BIGINT NOT NULL)",
      "CREATE TABLE IF NOT EXISTS execution_tasks(task_id VARCHAR(192) PRIMARY KEY,host_id VARCHAR(160) NOT NULL,state VARCHAR(32) NOT NULL,body TEXT NOT NULL)",
      "CREATE TABLE IF NOT EXISTS execution_allocations(allocation_id VARCHAR(64) PRIMARY KEY,task_id VARCHAR(192) NOT NULL,body TEXT NOT NULL)",
      "CREATE TABLE IF NOT EXISTS execution_offline_evidence(allocation_id VARCHAR(64) PRIMARY KEY,task_id VARCHAR(192) NOT NULL,body TEXT NOT NULL)",
      "CREATE TABLE IF NOT EXISTS execution_priorities(signature VARCHAR(71) PRIMARY KEY, host_id VARCHAR(160) NOT NULL, winner VARCHAR(71) NOT NULL, case_id VARCHAR(64) NOT NULL, expires_at BIGINT NOT NULL)",
      "CREATE TABLE IF NOT EXISTS execution_bindings(resource_id VARCHAR(200) PRIMARY KEY,host_id VARCHAR(160) NOT NULL,body TEXT NOT NULL)",
    ];
    const create=async(tx:DB)=>{for(const sql of schema)await tx.exec(sql);};
    if(db.dialect==="sqlite")await db.transaction(create);
    else await create(db);
    const entry=localEntry(this.localId,hostname(),capacity(this.options.localCapacity??localCapacity()));
    delete entry.host.capability.ownerResources;
    if(this.options.mode==="ha"&&this.options.localResources)
      entry.host.capability.ownerResources=nativeHarnessApprovals(this.options.localResources,this.localId);
    this.localOwner=await this.write(async tx=>{
      const inserted=await tx.db.query(insertIgnore(tx.db.dialect??"sqlite","execution_hosts",["host_id","body"],["host_id"]))
        .run(this.localId,JSON.stringify(entry));
      const previous=await lockHost(tx,this.localId);
      requireExecution(previous.host.local);
      if (!inserted.changes) {
        await invalidateHost(tx,this.localId,"node_restarted");
        entry.host.nodeGeneration=previous.host.nodeGeneration+1;
        entry.host.connectionGeneration=previous.host.connectionGeneration+1;
        entry.host.grantVersion=previous.host.grantVersion;
        entry.fence=previous.fence??0;
        if (previous.host.homeScope) entry.host.homeScope=previous.host.homeScope;
        entry.host.state=previous.host.state==="draining"?"draining":"ready";
        if(previous.host.capability.ownerResources?.length)await this.withdrawMissing(tx,entry.host);
      }
      entry.epoch=tx.epoch;
      entry.host.lastSeen=tx.now;
      await saveHost(tx.db,entry);
      return ownerFor(entry.host,tx.epoch);
    });
  }
  private async write<T>(fn:(tx:Tx)=>Promise<T>) {
    return writeTransaction(this.options.db,async db=>{
      const epoch=await this.options.authorityEpoch?.(db)??"standalone";
      const now=this.options.clock?.now().getTime()??await dbNow(db);
      requireExecution(epoch&&Number.isSafeInteger(now),"EXECUTION_AUTHORITY_UNAVAILABLE","管理权威不可用");
      return fn({db,epoch,now,progress:this.options.recordProgress});
    },"execution");
  }
  private async owned(tx:Tx,owner:Owner,connecting=false) {
    const entry=await lockHost(tx,owner.hostId);
    authorize(entry.epoch===tx.epoch&&sameOwner(ownerFor(entry.host,tx.epoch),owner)
      &&(entry.awaitingSocket?connecting&&entry.host.state!=="revoked"&&entry.host.lastSeen+staleMs>tx.now:
        ["ready","draining","incompatible"].includes(entry.host.state)));
    return entry;
  }
  async invite() {
    const invitation=token();
    return this.write(async ({db,now})=>{
      await db.query("DELETE FROM execution_invites WHERE expires_at<=?").run(now);
      await db.query("INSERT INTO execution_invites(digest,expires_at) VALUES(?,?)").run(hash(invitation), now+inviteMs);
      return {invitation,expiresAt:now+inviteMs};
    });
  }
  async enroll(input:Record<string,unknown>) {
    const {publicKey,invitation,name,signature}=input;
    requireExecution(typeof publicKey==="string"&&publicKey.length<=256&&typeof invitation==="string");
    invalid(proof(publicKey,{publicKey,invitation,name},signature));
    const hostId=hostKey(publicKey);
    const entry=localEntry(hostId,safeHostName(name),capacity(input.capability));
    // The invitation proves identity only. Per-resource offers first arrive
    // in the signed connect challenge, never in an unsigned pairing field.
    delete entry.host.capability.ownerResources;
    Object.assign(entry.host,{state:"pending",local:false,nodeGeneration:0,connectionGeneration:0});
    entry.publicKey=publicKey;
    return this.write(async tx=>{
      invalid((await tx.db.query("DELETE FROM execution_invites WHERE digest=? AND expires_at>?").run(hash(invitation),tx.now)).changes);
      const inserted=await tx.db.query(insertIgnore(tx.db.dialect??"sqlite","execution_hosts",["host_id","body"],["host_id"]))
        .run(hostId,JSON.stringify(entry));
      requireExecution(inserted.changes,"HOST_ALREADY_REGISTERED","请使用新的节点身份配对");
      return {hostId,state:"pending"};
    });
  }
  async hostAction(hostId:string,action:string) {
    const result = await this.write(async tx=>{
      const entry=await lockHost(tx,hostId), host=entry.host;
      const failedMachines:string[]=[];
      requireExecution(host.state!=="revoked","HOST_REVOKED","主机已撤销");
      if (action==="approve"&&host.state==="pending") host.state="authorized";
      else if (action==="revoke"&&!host.local) {
        host.state="revoked"; host.grantVersion++; entry.tokenHash=""; entry.challenge="";
        for (const grant of await readGrants(tx.db,hostId)) {
          if (!grant.revoked && grant.resourceId.startsWith("machine:")) failedMachines.push(grant.resourceId.slice("machine:".length));
        }
        await invalidateHost(tx,hostId,"host_revoked");
        for (const grant of await readGrants(tx.db,hostId)) if(!grant.revoked) await this.withdraw(tx,grant);
      } else if (action==="drain"&&["ready","incompatible"].includes(host.state)) {
        entry.drain=true;
        host.state="draining";
        for (const task of await activeTasks(tx.db,host.hostId)) {
          if (task.state!=="allocated"&&task.state!=="preparing") continue;
          returnCheckpoint(task);
          task.state="queued";
          await saveTask(tx,task);
        }
      } else if (action==="resume"&&host.state==="draining"&&compatible(host.version)) {
        entry.drain=false;
        host.state=host.local||entry.tokenHash&&!entry.awaitingSocket&&host.lastSeen+staleMs>tx.now?"ready":"offline";
      }
      else requireExecution(false,"HOST_STATE_INVALID","主机状态不允许该操作");
      await saveHost(tx.db,entry);
      return {host, failedMachines};
    });
    if (action === "revoke") {
      for (const machineId of result.failedMachines) {
        try { await this.options.onMachineHostFailure?.(machineId,"execution_host_revoked"); } catch { /* lifecycle supervision must not roll back a committed revoke */ }
      }
    }
    return result.host;
  }
  async challenge(hostId:string) {
    return this.write(async tx=>{
      const entry=await lockHost(tx,hostId);
      invalid(!entry.host.local&&!["pending","revoked"].includes(entry.host.state));
      entry.challenge=token();entry.challengeUntil=tx.now+30_000;
      await saveHost(tx.db,entry);
      return {challenge:entry.challenge};
    });
  }
  async connect(input:Record<string,unknown>) {
    const {nodeId,hostId,version,challenge,signature,protocol}=input;
    requireExecution(typeof version==="string"&&version.length<=24&&protocol===executionProtocol);
    const cap=capacity(input.capability);
    return this.write(async tx=>{
      const entry=await lockHost(tx,executionId(hostId)), host=entry.host;
      invalid(!host.local&&!["pending","revoked"].includes(host.state)&&entry.challenge&&entry.challenge===challenge&&entry.challengeUntil>tx.now
        &&proof(entry.publicKey,{hostId,nodeId,version,protocol,challenge,capability:input.capability,
          ...(input.upgrade===true&&{upgrade:true})},signature));
      if (input.upgrade===true) {
        requireExecution(entry.drain&&compatible(version)&&!(await activeTasks(tx.db,host.hostId)).length,
          "NODE_NOT_DRAINED","请先排空主机并验证升级版本");
      }
      entry.challenge="";
      const access=token();
      entry.epoch=tx.epoch;
      entry.tokenHash=hash([access,tx.epoch]);
      if (host.nodeId!==nodeId) { host.nodeId=executionId(nodeId);host.nodeGeneration++; }
      host.connectionGeneration++;host.capability=cap;host.lastSeen=tx.now;host.version=version;
      // A successful HTTPS proof does not establish a usable dispatch channel.
      entry.awaitingSocket=true;
      if (!compatible(version)) host.state="incompatible";
      else host.state=entry.drain?"draining":"authorized";
      await invalidateHost(tx,host.hostId,"connection_replaced");
      await this.withdrawMissing(tx,host);
      await saveHost(tx.db,entry);
      return {owner:ownerFor(host,tx.epoch),access,state:host.state};
    });
  }
  async activate(owner:Owner) {
    return this.write(async tx=>{
      const entry=await this.owned(tx,owner,true);
      authorize(entry.awaitingSocket&&!entry.host.local&&entry.tokenHash);
      delete entry.awaitingSocket;
      entry.host.lastSeen=tx.now;
      entry.host.state=!compatible(entry.host.version)?"incompatible":entry.drain?"draining":"ready";
      await saveHost(tx.db,entry);
      return entry.host.state;
    });
  }
  async authenticate(hostId:string,access:string) {
    return this.write(async tx=>{
      const entry=await lockHost(tx,hostId);
      invalid(!entry.host.local&&entry.tokenHash===hash([access,tx.epoch])&&entry.host.state!=="revoked"
        &&(!entry.awaitingSocket||entry.host.lastSeen+staleMs>tx.now));
      return ownerFor(entry.host,tx.epoch);
    });
  }
  async disconnect(owner:Owner) {
    const result = await this.write(async tx=>{
      const entry=await this.owned(tx,owner);
      authorize(!entry.host.local);
      const failedMachines = (await readGrants(tx.db,owner.hostId))
        .filter(grant=>!grant.revoked && grant.resourceId.startsWith("machine:"))
        .map(grant=>grant.resourceId.slice("machine:".length));
      entry.tokenHash="";
      if (entry.host.state==="ready") entry.host.state="offline";
      await invalidateHost(tx,owner.hostId,"node_disconnected");
      await saveHost(tx.db,entry);
      return {failedMachines};
    });
    for (const machineId of result.failedMachines) {
      try { await this.options.onMachineHostFailure?.(machineId,"execution_host_disconnected"); } catch { /* keep the disconnect committed */ }
    }
  }
  private async withdrawMissing(tx:Tx,host:Host) {
    const grants=await readGrants(tx.db,host.hostId);
    for(const grant of grants) {
      if(grant.revoked||ownerMatches(host,grant)) continue;
      await this.withdraw(tx,grant);
    }
  }
  async heartbeat(owner:Owner,cap?:Capacity,report?:{sequence:number;signature:unknown}) {
    return this.write(async tx=>{
      const entry=await this.owned(tx,owner);
      authorize(entry.host.local||entry.host.lastSeen+staleMs>tx.now);
      entry.host.lastSeen=tx.now;
      const native=entry.host.local&&owner.hostId===this.localId&&this.options.mode==="ha"&&this.options.localResources;
      if(native) {
        const next=nativeHarnessApprovals(native,this.localId);
        const prior=entry.host.capability.ownerResources??[];
        const value=cap?capacity(cap):entry.host.capability;
        entry.host.capability={...value,ownerResources:next};
        if(hash(prior)!==hash(next))await this.withdrawMissing(tx,entry.host);
        if(cap)await recheckOffers(tx,entry.host);
      } else if (cap) {
        const next=capacity(cap);
        const prior=entry.host.capability;
        if(next.ownerResources!==undefined||prior.ownerResources!==undefined) {
          authorize(report&&next.ownerResources&&proof(entry.publicKey,
            {owner,sequence:report.sequence,ownerResources:next.ownerResources},report.signature));
        }
        entry.host.capability=next;
        if(hash([prior.ownerResources??[],prior.capabilities])!==hash([next.ownerResources??[],next.capabilities]))
          await this.withdrawMissing(tx,entry.host);
        if(capacityKey(prior)!==capacityKey(next)) await recheckOffers(tx,entry.host);
      }
      await saveHost(tx.db,entry);
      return entry.host.state;
    });
  }
  async hosts() {
    const rows=await this.options.db.query<Row>("SELECT body FROM execution_hosts ORDER BY host_id").all();
    const now=this.options.clock?.now().getTime()??await dbNow(this.options.db);
    return rows.map(row=>{
      const {host,epoch}=parsed<HostEntry>(row);
      if (host.state==="ready"&&(this.localOwner&&epoch!==this.localOwner.authorityEpoch
        ||(!host.local||host.hostId!==this.localId)&&host.lastSeen+staleMs<=now)) host.state="offline";
      return host;
    });
  }
  async setHomeScope(hostId:string,input:Record<string,unknown>) {
    const scope=executionId(input.homeScope);
    return this.write(async tx=>{
      const entry=await lockHost(tx,hostId);
      requireExecution(!["pending","revoked"].includes(entry.host.state)&&input.expectedScope===(entry.host.homeScope??null),
        "BINDING_CONFLICT","主机所属业务空间已变化");
      if(entry.host.homeScope===scope) return entry.host;
      const grants=(await readGrants(tx.db,hostId)).filter(g=>!outsideBusiness(g)&&!g.revoked&&g.expiresAt>tx.now);
      requireExecution(grants.every(g=>g.shared?g.scope!==scope:g.scope===scope)
        &&!(await activeTasks(tx.db,hostId)).length,
        "BINDING_BUSY","变更所属空间前需要排空任务并撤销冲突授权");
      entry.host.homeScope=scope;
      await saveHost(tx.db,entry);
      return entry.host;
    });
  }
  async requireUnbound(machineId:string) {
    await this.write(async tx=>{
      const key="machine:"+machineId;
      const entry=await tx.db.query("SELECT 1 FROM execution_bindings WHERE resource_id=?").get(key);
      requireExecution(!entry,"EXECUTION_BOUND_UNSUPPORTED","该 Machine 已指定执行主机，当前调用方式不支持此委托");
    });
  }
  async bind(input:Record<string,unknown>) {
    const kind=input.kind as Binding["kind"];
    requireExecution(["gpu","account","browser","git","harness","directory","service"].includes(kind));
    const hostId=executionId(input.hostId), resourceId=executionId(input.resourceId);
    const checkpoint=input.checkpoint===undefined?undefined:checkpointContract(input.checkpoint);
    const replica=input.replica===undefined?undefined:replicaApproval(input.replica);
    requireExecution(!resourceId.startsWith("machine-replica:")||replica);
    requireExecution(!replica||kind==="service"&&input.action==="machine.call"&&resourceId.startsWith("machine-replica:")
      &&resourceId.length>"machine-replica:".length&&!checkpoint&&!input.reservation&&!input.portability);
    const candidates=input.portability===undefined?[]:requestedReplicas(input.portability);
    const scope=executionId(input.scope);
    const deviceId=kind==="gpu"?executionId(input.deviceId??resourceId):undefined;
    requireExecution(kind==="gpu"||input.deviceId===undefined);
    requireExecution(input.shared===undefined||typeof input.shared==="boolean");
    const reservation=input.reservation===undefined?undefined:requirements(input.reservation,"machine");
    requireExecution(!reservation || kind==="service"&&resourceId.startsWith("machine:")&&input.action==="machine.call"
      &&(!reservation.hostId||reservation.hostId===hostId)&&!reservation.bindings.includes(resourceId));
    requireExecution(!checkpoint||kind==="service"&&resourceId.startsWith("machine:")&&input.action==="machine.call");
    const prior=await this.options.db.query<{host_id:string}>("SELECT host_id FROM execution_bindings WHERE resource_id=?").get(resourceId);
    const peers:string[]=[];
    for(const {resourceId} of candidates) {
      const row=await this.options.db.query<{host_id:string}>("SELECT host_id FROM execution_bindings WHERE resource_id=?").get(resourceId);
      requireExecution(row,"BINDING_CONFLICT","请先单独登记每台备选主机");
      peers.push(row.host_id);
    }
    return this.write(async tx=>{
      const previousHost=prior?.host_id??hostId;
      const locked=new Map<string,HostEntry>();
      for(const id of [...new Set([previousHost,hostId,...peers])].sort()) locked.set(id,await lockHost(tx,id));
      const entry=locked.get(hostId)!,host=entry.host;
      requireExecution(!["pending","revoked"].includes(host.state)&&positive(input.expiresAt)>tx.now);
      const grants=await readGrants(tx.db,hostId);
      const existing=(previousHost===hostId?grants:await readGrants(tx.db,previousHost)).find(grant=>grant.resourceId===resourceId);
      requireExecution(!existing||existing.kind===kind,"BINDING_CONFLICT","资源类型与原登记不一致");
      if (previousHost!==hostId) {
        requireExecution(existing?.revoked&&existing.version===input.expectedVersion&&existing.kind===kind,
          "BINDING_CONFLICT","跨主机重新绑定前必须撤销原授权并核对版本");
      }
      if (existing) requireExecution(!(await serviceConsumers(tx.db,existing)).length,
        "BINDING_BUSY","请先停止原任务并核对资源释放");
      if (deviceId) {
        requireExecution(host.capability.gpus.some(g=>g.id===deviceId&&supportedGpu(g.backend))&&!grants.some(g=>g.kind==="gpu"&&g.resourceId!==resourceId
          &&!g.revoked&&g.expiresAt>tx.now&&(g.deviceId??g.resourceId)===deviceId),"BINDING_CONFLICT","设备不可用或已绑定");
      }
      const valid=grants.filter(g=>!outsideBusiness(g)&&g.resourceId!==resourceId&&!g.revoked&&g.expiresAt>tx.now);
      const separateScope=outsideBusiness({action:executionId(input.action),resourceId});
      let home=host.homeScope??valid.find(g=>!g.shared)?.scope;
      if (kind==="service"&&resourceId.startsWith("machine:")) {
        const catalog=tx.db.dialect==="sqlite"?"SELECT 1 FROM sqlite_schema WHERE type='table' AND name='business_units'":
          tx.db.dialect==="mysql"?"SELECT 1 FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name='business_units'":
          "SELECT 1 FROM information_schema.tables WHERE table_schema=current_schema() AND table_name='business_units'";
        if (await tx.db.query(catalog).get()) {
          const row=await tx.db.query("SELECT business_system_id FROM business_units WHERE id=? AND kind='machine'").get(resourceId.slice(8));
          if (row&&!home&&input.shared!==true) home=row.business_system_id;
        }
      }
      const shared=!separateScope&&(!!(input.shared??existing?.shared)||!!home&&home!==scope);
      if (!home&&!shared&&!separateScope) home=scope;
      const running=await activeTasks(tx.db,hostId);
      if (home&&!host.homeScope) {
        requireExecution(!running.some(task=>task.spec.scope!==home&&!task.spec.requirements.bindings.length),
          "BINDING_BUSY","请先排空其他业务空间的未委托任务");
        host.homeScope=home;
        await saveHost(tx.db,entry);
      }
      // Revocation prevents future access, but does not release a running
      // process or a held reservation in the previous shared space.
      const occupied=running.filter(task=>task.spec.requirements.bindings.length).map(task=>task.spec.scope);
      const additional=new Set([...valid.map(g=>g.scope),...occupied,...(separateScope?[]:[scope])].filter(id=>id!==home));
      requireExecution(additional.size<=1,"EXECUTION_SHARED_SCOPE","主机已有其他有效共享范围");
      requireExecution(kind!=="browser"&&kind!=="gpu" || (input.limit??1)===1);
      const reservationVersions=reservation?approveReservation(host,valid,scope,reservation):undefined;
      const binding:Binding={resourceId,hostId,kind,scope,action:executionId(input.action),
        ...(input.ownerVersion!==undefined&&{ownerVersion:digest(input.ownerVersion)}),
        ...(deviceId&&{deviceId}),...(shared&&{shared:true}),...(reservation&&{reservation,reservationVersions}),
        ...(checkpoint&&{checkpoint}),...(replica&&{replica}),
        limit:positive(input.limit??1,65536),expiresAt:positive(input.expiresAt),version:(existing?.version??0)+1,revoked:false};
      if(candidates.length) {
        const grants:Binding[]=[];
        for(const peer of peers) grants.push(...await readGrants(tx.db,peer));
        binding.portability=approvePlacement(input.portability,binding,grants,tx.now);
      }
      requireExecution(ownerMatches(host,binding)&&(!binding.ownerVersion||
        (host.state==="ready"&&host.lastSeen+staleMs>tx.now&&entry.epoch===tx.epoch)),
        "HOST_OWNER_REQUIRED","请先在执行主机登记并核对资源、业务范围、动作和版本");
      if (existing) {
        requireExecution(input.expectedVersion===existing.version,"BINDING_CONFLICT","资源绑定已变化");
        const changed=await tx.db.query("UPDATE execution_bindings SET host_id=?,body=? WHERE resource_id=? AND host_id=?")
          .run(hostId,JSON.stringify(binding),resourceId,previousHost);
        requireExecution(changed.changes,"BINDING_CONFLICT","原绑定已变化");
      } else {
        const inserted=await tx.db.query(insertIgnore(tx.db.dialect??"sqlite","execution_bindings",["resource_id","host_id","body"],["resource_id"]))
          .run(resourceId,hostId,JSON.stringify(binding));
        requireExecution(inserted.changes,"BINDING_CONFLICT","资源已绑定其他主机");
      }
      return binding;
    });
  }
  async revoke(resourceId:string,expectedVersion?:unknown) {
    const prior=await this.options.db.query("SELECT host_id FROM execution_bindings WHERE resource_id=?").get(resourceId);
    requireExecution(prior);
    return this.write(async tx=>{
      await lockHost(tx,prior.host_id);
      const binding=(await readGrants(tx.db,prior.host_id)).find(grant=>grant.resourceId===resourceId);
      requireExecution(binding&&binding.hostId===prior.host_id&&(expectedVersion===undefined||binding.version===expectedVersion),
        "BINDING_CONFLICT","资源绑定已变化");
      if (!binding.revoked) await this.withdraw(tx,binding);
      return binding;
    });
  }
  private async withdraw(tx:Tx,binding:Binding) {
    binding.revoked=true;binding.version++;
    await tx.db.query("UPDATE execution_bindings SET body=? WHERE resource_id=?").run(JSON.stringify(binding),binding.resourceId);
    for (const task of await serviceConsumers(tx.db,binding)) {
      invalidate(task,"binding_revoked");
      if (task.state==="queued") task.state="host_bound";
      await saveTask(tx,task);
    }
  }
  async binding(resourceId:string) {
    const row=await this.options.db.query<Row>("SELECT body FROM execution_bindings WHERE resource_id=?").get(resourceId);
    return row ? parsed<Binding>(row) : undefined;
  }
  async nativeHarnessGrant(transaction:DB|null,profile:NativeProfile,scope:string,
    expected?:Omit<NativeGrant,"limit">):Promise<NativeGrant|undefined> {
    if(this.options.mode!=="ha"||!this.options.localResources||!this.localOwner)return;
    const verify=async(tx:Tx)=>{
      const {host,epoch}=await lockHost(tx,this.localId);
      if(host.state!=="ready"||epoch!==tx.epoch||host.lastSeen+staleMs<=tx.now||
        !sameOwner(ownerFor(host,epoch),this.localOwner))return;
      const resourceId="login:"+profile.role+":"+profile.id;
      const grant=(await readGrants(tx.db,this.localId)).find(g=>g.resourceId===resourceId);
      if(!grant||grant.kind!=="harness"||grant.action!=="harness.login"||grant.revoked||grant.expiresAt<=tx.now||
        !grant.ownerVersion||grant.scope!==scope||!ownerMatches(host,grant))return;
      if(expected&&(expected.hostId!==this.localId||expected.version!==grant.version||expected.ownerVersion!==grant.ownerVersion))return;
      const [approval]=nativeHarnessApprovals(this.options.localResources,this.localId,profile);
      if(!approval||approval.scope!==scope||approval.ownerVersion!==grant.ownerVersion)return;
      return {hostId:this.localId,version:grant.version,ownerVersion:grant.ownerVersion,limit:grant.limit};
    };
    return transaction?verify({db:transaction,epoch:await this.options.authorityEpoch?.(transaction)??"standalone",
      now:this.options.clock?.now().getTime()??await dbNow(transaction)}):this.write(verify);
  }
  async operatorAuthority(initial:Binding,operator:OperatorClaim,digest:string,transaction?:DB) {
    const verify=async(tx:Tx)=>{
      const {host,epoch,awaitingSocket}=await lockHost(tx,initial.hostId);
      authorize(!awaitingSocket && epoch===tx.epoch && host.state==="ready" && host.lastSeen+staleMs>tx.now && compatible(host.version));
      const grant=(await readGrants(tx.db,host.hostId)).find(item=>item.resourceId===initial.resourceId);
      authorize(grant && (grant.kind==="harness" && grant.action==="harness.operator" && grant.resourceId==="harness:operator:"+operator.unitId
        ||grant.kind==="browser"&&grant.action==="browser.operator"&&browserRoute(grant.resourceId)?.unitId===operator.unitId)
        && grant.scope===initial.scope && grant.kind===initial.kind && grant.action===initial.action
        && grant.version===initial.version && !grant.revoked && grant.expiresAt>tx.now && ownerMatches(host,grant)
        && await liveOperator(tx.db,grant.scope,operator,digest));
      return hash(ownerFor(host,epoch));
    };
    return transaction?verify({db:transaction,epoch:await this.options.authorityEpoch?.(transaction)??"standalone",
      now:await dbNow(transaction)}):this.write(verify);
  }
  async bindings() {
    return (await this.options.db.query<Row>("SELECT body FROM execution_bindings ORDER BY resource_id").all()).map(parsed<Binding>);
  }
  async submit(spec:ExecutionSpec) {
    if(spec.offlineSeconds!==undefined) checkOffline(spec);
    const body=JSON.stringify(spec);
    requireExecution(Buffer.byteLength(body)<32_768);
    return this.write(async tx=>{
      if (spec.operation.kind==="host") {
        authorize(spec.requirements.hostId);
        const {host,epoch}=await lockHost(tx,spec.requirements.hostId);
        authorize(!host.local && epoch===tx.epoch && rankHost(host,spec,[],await readGrants(tx.db,host.hostId),tx.now));
      }
      if (spec.operation.kind==="snapshot") {
        const {resourceId}=spec.operation;
        authorize(spec.action==="cas.snapshot"&&spec.recoveryClass==="host_bound"&&spec.requirements.hostId
          &&spec.requirements.bindings.length===1&&spec.requirements.bindings[0]===resourceId&&!spec.inputs.length);
        const {host,epoch}=await lockHost(tx,spec.requirements.hostId);
        authorize(epoch===tx.epoch&&rankHost(host,spec,[],await readGrants(tx.db,host.hostId),tx.now));
      }
      if(spec.placement) {
        const hostId=spec.placement.primary;
        await lockHost(tx,hostId);
        const grants=await matchingGrants(tx,hostId,spec);
        authorize(grants.length&&spec.operation.kind==="machine");
        if(spec.operation.checkpoint) assertMachineContract(spec,grants);
      } else if (spec.operation.kind==="machine"&&spec.requirements.hostId) {
        const {host,epoch}=await lockHost(tx,spec.requirements.hostId);
        requireExecution(epoch===tx.epoch,"EXECUTION_WAITING","等待主机重新连接");
        const grants=await readGrants(tx.db,host.hostId);
        requireExecution(rankHost(host,spec,[],grants,tx.now),"EXECUTION_WAITING","等待指定主机或资源授权");
        if (spec.operation.checkpoint) assertMachineContract(spec,grants);
      }
      requireExecution(await liveCaller(tx.db,spec),"AUTHORED_MACHINE_CALL_ENDED","工位授权已失效");
      const task:Allocation={spec,state:"queued",attempt:0,createdAt:tx.now,updatedAt:tx.now};
      // A duplicate INSERT IGNORE on InnoDB takes a shared row lock. Multiple
      // submitters would deadlock upgrading that lock for the read below.
      await tx.db.query(upsert(tx.db.dialect??"sqlite","execution_tasks",["task_id","host_id","state","body"],["task_id"],["task_id"]))
        .run(spec.taskId,"","queued",JSON.stringify(task));
      const existing=await getTask(tx.db,spec.taskId,true);
      requireExecution(existing&&existing.spec.taskId===spec.taskId&&hash(existing.spec)===hash(spec),"EXECUTION_INTENT_CONFLICT","相同任务标识的执行参数发生变化");
      return existing;
    });
  }
  task(taskId:string) { return getTask(this.options.db,taskId); }
  async tasks(status?:string) {
    const db=this.options.db;
    const rows=status ? await db.query<Row>("SELECT body FROM execution_tasks WHERE state=? ORDER BY task_id").all(status)
      : await db.query<Row>("SELECT body FROM execution_tasks ORDER BY task_id").all();
    return rows.map(parsed<Allocation>);
  }
  private async schedule(item:Allocation,hosts:Host[],active:Allocation[],bindings:Binding[],now:number) {
    const primary=item.spec.placement?.primary??item.spec.requirements.hostId;
    if(item.spec.serviceGrantVersion!==undefined && primary) {
      const service=bindings.find(g=>g.resourceId==="machine:"+item.spec.machineId);
      if(!service||service.version!==item.spec.serviceGrantVersion||!approvedService(service,bindings,now)) {
        await this.write(async tx=>{
          const hostId=primary;
          await lockHost(tx,hostId);
          const task=await getTask(tx.db,item.spec.taskId,true);
          if(task?.state!=="queued")return;
          const grants=await readGrants(tx.db,hostId);
          const current=grants.find(g=>g.resourceId==="machine:"+item.spec.machineId);
          if(!current||current.version!==task.spec.serviceGrantVersion||!approvedService(current,grants,tx.now)) {
            task.state="host_bound";task.reason="service_grant_changed";
            await saveTask(tx,task);
          }
        });
        return;
      }
    }
    const choices=hosts.map(host=>{
      if(this.localOwner&&declined(item,host,now,this.localOwner.authorityEpoch))return;
      if(item.spec.placement&&item.checkpoint&&item.checkpoint.runtimeFingerprint!==runtimeFingerprint(host.capability))return;
      const grants=placementGrants(item.spec,host.hostId,bindings,now);
      if(item.spec.placement&&!grants.length)return;
      return rankHost(host,item.spec,active,grants,now);
    }).filter(value=>value!==undefined)
      .sort((a,b)=>Number(a.busy)-Number(b.busy)||Number(b.host.hostId===primary)-Number(a.host.hostId===primary)
        ||b.score-a.score||a.host.hostId.localeCompare(b.host.hostId));
    for (const {host} of choices) {
      const result=await this.write(async tx=>{
        const entry=await lockPlacement(tx,item.spec,host.hostId);
        const task=await getTask(tx.db,item.spec.taskId,true);
        if (!task || task.state!=="queued") return;
        if(declined(task,entry.host,tx.now,tx.epoch))return;
        const grants=await matchingGrants(tx,host.hostId,task.spec);
        const running=await activeTasks(tx.db,host.hostId);
        if (entry.epoch!==tx.epoch||entry.host.hostId!==this.localId&&entry.host.lastSeen+staleMs<=tx.now) return;
        if (!await liveCaller(tx.db,task.spec)) {
          task.state="cancelled";task.reason="owner_expired";
          await saveTask(tx,task);
          return;
        }
        if(task.spec.placement) {
          if(!grants.length||task.checkpoint&&task.checkpoint.runtimeFingerprint!==runtimeFingerprint(entry.host.capability))return;
          const service=(await readGrants(tx.db,task.spec.placement.primary)).find(g=>g.resourceId==="machine:"+task.spec.machineId);
          if(!service)return;
          const consumers=await serviceConsumers(tx.db,service);
          if(consumers.length>=service.limit&&consumers.some(t=>t.authority?.hostId!==host.hostId))return;
        }
        const match=rankHost(entry.host,task.spec,running,grants,tx.now);
        if (!match) {
          if (task.spec.serviceGrantVersion!==undefined && grants.find(g=>g.resourceId==="machine:"+task.spec.machineId)?.version!==task.spec.serviceGrantVersion) {
            task.state="host_bound";task.reason="service_grant_changed";await saveTask(tx,task);
          }
          return;
        }
        if (task.spec.operation.kind==="machine"&&task.spec.operation.checkpoint) {
          try {
            if (task.checkpoint) assertMachineCheckpoint(task,entry.host,grants);
            else assertMachineContract(task.spec,grants);
          } catch {
            task.state="host_bound";task.reason="checkpoint_incompatible";
            await saveTask(tx,task);
            return;
          }
        }
        if (match.busy) {
          const holders=running.filter(t=>match.blockers.includes(t.spec.taskId));
          if (holders.some(t=>t.hold)) return;
          if (choices.length>1&&host.hostId!==choices.at(-1)?.host.hostId) return;
          if (!this.options.onConflict || !task.reusedPriority&&(task.priorityUntil??0)>tx.now) return;
          if (task.reusedPriority&&holders.every(holder=>holder.state==="pausing"))return;
          const taskIds=[task.spec.taskId,...match.blockers].sort();
          if (taskIds.length<2) return;
          const current=await checkedCompetition(tx,entry,task,holders,grants);
          if(current) {
            const rule=await tx.db.query<{winner:string;case_id:string;expires_at:number}>(
              "SELECT winner,case_id,expires_at FROM execution_priorities WHERE signature=? AND host_id=? AND expires_at>?")
              .get(current.signature,host.hostId,tx.now);
            // Leave unrelated cases on the same host independent. Older
            // waiters without a blocker list conservatively require review.
            const pending=rule?await tx.db.query<Row>("SELECT body FROM execution_tasks WHERE host_id=? AND state='conflict'").all(host.hostId):[];
            const reviewing=pending.map(parsed<Allocation>).some(t=>!t.waitingOn||t.waitingOn.some(id=>match.blockers.includes(id)));
            if(rule&&!reviewing&&[...current.identities.values()].includes(rule.winner)) {
              const expiresAt=Number(rule.expires_at);
              if(task.reusedPriority?.caseId===rule.case_id&&(task.priorityUntil??0)>tx.now)return;
              const preferred=current.identities.get(task.spec.taskId)===rule.winner;
              if(preferred)for(const holder of holders)await yieldAtCheckpoint(tx,holder);
              task.reusedPriority={caseId:rule.case_id,expiresAt};
              task.priorityUntil=Math.min(tx.now+leaseMs*(preferred?2:1),expiresAt);
              await saveTask(tx,task);
              return;
            }
          }
          delete task.reusedPriority;delete task.priorityUntil;
          task.competition=current?.signature;
          task.waitingOn=match.blockers;
          task.state="conflict";task.waitingFor=host.hostId;
          await saveTask(tx,task);
          const notify=await this.options.onConflict("execution:"+host.hostId,taskIds,tx.db);
          return {taskIds,notify};
        }
        // Monotonic for both a migrating task and every physical slot on this locked host.
        entry.fence=Math.max(entry.fence??0,task.authority?.fencingToken??0)+1;
        requireExecution(Number.isSafeInteger(entry.fence),"EXECUTION_FENCED","执行令牌超出范围");
        await saveHost(tx.db,entry);
        const authority:ExecutionAuthority={...ownerFor(entry.host,tx.epoch),attempt:task.attempt+1,
          allocationId:randomUuid(),taskId:task.spec.taskId,fencingToken:entry.fence,
          grants:grantVersions(task.spec,grants)};
        const slots=capacityDeclines(task);
        if(slots) {
          const live=Object.entries(slots).filter(([,until])=>until>tx.now);
          if(live.length)task.capacityDeclines=Object.fromEntries(live);
          else delete task.capacityDeclines;
        }
        task.attempt++;task.authority=authority;task.devices=match.devices;
        task.state="allocated";task.expiresAt=tx.now+leaseMs;
        delete task.reason;delete task.waitingFor;delete task.priorityUntil;delete task.result;delete task.provisionalReceipt;delete task.offlineStarted;delete task.stopEvidence;
        await saveTask(tx,task);
        return {task};
      });
      if (result?.task) {active.push(result.task);return;}
      if (result?.taskIds) {
        if (typeof result.notify==="function") result.notify();
        return;
      }
    }
  }
  async dispatch() {
    const queued=await this.tasks("queued");
    if (!queued.length) return;
    const hosts=await this.hosts(), bindings=await this.bindings();
    const active=(await this.options.db.query<Row>("SELECT body FROM execution_tasks WHERE state IN ('allocated','preparing','running','pausing','committing','cancelling','result_unknown')").all()).map(parsed<Allocation>).filter(reserved);
    const now=this.options.clock?.now().getTime()??await dbNow(this.options.db);
    const priority=(task:Allocation)=>Math.max(0,(task.priorityUntil??0)-now);
    queued.sort((a,b)=>priority(b)-priority(a)||a.createdAt-b.createdAt);
    for (const item of queued) await this.schedule(item,hosts,active,bindings,now);
  }
  async prioritize(resourceId:string, taskId:string, taskIds:string[],txDb?:DB,policy?:PriorityPolicy):Promise<number|undefined> {
    if (txDb) return new ExecutionLedger({...this.options,db:txDb}).prioritize(resourceId,taskId,taskIds,undefined,policy);
    requireExecution(resourceId.startsWith("execution:")&&taskIds.includes(taskId));
    if(policy)requireExecution(validPrioritySeconds(policy.reuseSeconds));
    const hostId=executionId(resourceId.slice("execution:".length));
    return this.write(async tx=>{
      const entry=await lockHost(tx,hostId);
      const contenders:Allocation[]=[];
      for (const id of [...new Set(taskIds)].sort()) {
        const task=await getTask(tx.db,id,true);
        if (!task) continue;
        // A contender can leave while the Foreman evaluates the case. Never
        // requeue a terminal task, lift a hold or preempt it on another host.
        if (task.state==="conflict"&&task.waitingFor===hostId||
          task.authority?.hostId===hostId&&(assigned.includes(task.state)&&task.state!=="cancelling"||task.state==="completed")) {
          contenders.push(task);
        }
      }
      const winner=contenders.find(task=>task.spec.taskId===taskId);
      if (!winner&&!contenders.some(task=>task.state==="conflict")) return;
      requireExecution(winner,"EXECUTION_CONFLICT_CHANGED","获选任务已退出竞争，请选择仍在等待的任务");
      const waiting=winner.state==="conflict";
      const blockers=new Set<string>();
      let reuseUntil:number|undefined;
      if(winner.state!=="completed") {
        const grants=await matchingGrants(tx,hostId,winner.spec);
        const match=rankHost(entry.host,winner.spec,waiting?await activeTasks(tx.db,hostId):[],grants,tx.now);
        authorize(entry.epoch===tx.epoch&&await liveCaller(tx.db,winner.spec)&&match);
        for(const id of match.blockers) blockers.add(id);
        if (winner.authority&&winner.state!=="conflict") await this.check(tx,winner.authority);
        if (winner.checkpoint?.format==="mao.machine/1") assertMachineCheckpoint(winner,entry.host,grants);
      }
      const waiters=contenders.filter(t=>t.state==="conflict");
      if(policy&&waiters.length===1&&contenders.length===taskIds.length&&waiters[0].competition) {
        const waiter=waiters[0],grants=await matchingGrants(tx,hostId,waiter.spec);
        const active=await activeTasks(tx.db,hostId);
        const match=rankHost(entry.host,waiter.spec,active,grants,tx.now);
        const holders=active.filter(t=>match?.blockers.includes(t.spec.taskId));
        const current=await checkedCompetition(tx,entry,waiter,holders,grants);
        if(current&&current.signature===waiter.competition&&current.identities.size===taskIds.length&&
          taskIds.every(id=>current.identities.has(id))) {
          await tx.db.query("DELETE FROM execution_priorities WHERE host_id=? AND (signature=? OR expires_at<=?)")
            .run(hostId,current.signature,tx.now);
          if(policy.reuseSeconds) {
            reuseUntil=tx.now+policy.reuseSeconds*1000;
            await tx.db.query("INSERT INTO execution_priorities(signature,host_id,winner,case_id,expires_at) VALUES(?,?,?,?,?)")
              .run(current.signature,hostId,current.identities.get(taskId)!,policy.caseId,reuseUntil);
          }
        }
      }
      for (const task of contenders) {
        if (task.state==="conflict") {
          task.state="queued";task.priorityUntil=tx.now+(task===winner?leaseMs*2:leaseMs);
          delete task.waitingFor;delete task.competition;delete task.waitingOn;
          await saveTask(tx,task);
        } else if (blockers.has(task.spec.taskId)) await yieldAtCheckpoint(tx,task);
      }
      return reuseUntil;
    });
  }
  async offers(owner:Owner) {
    return this.write(async tx=>{
      const entry=await this.owned(tx,owner);
      authorize(entry.host.local||entry.host.lastSeen+staleMs>tx.now);
      return (await activeTasks(tx.db,owner.hostId)).filter(t=>sameOwner(t.authority!,owner)
        &&(t.hold||t.state==="cancelling"||entry.host.state==="ready"&&t.state==="allocated"&&(t.expiresAt??0)>tx.now));
    });
  }
  private async check(tx:Tx,authority:ExecutionAuthority,mode:"live"|"ack"|"apply"|"prepare"="live") {
    if(Object.keys(authority.grants??{}).some(id=>id.startsWith("machine-replica:"))) {
      const prior=await getTask(tx.db,authority.taskId);
      authorize(prior&&prior.authority?.allocationId===authority.allocationId);
      await lockPlacement(tx,prior.spec,authority.hostId);
    }
    const entry=await this.owned(tx,authority);
    authorize(entry.host.state==="ready"||entry.host.state==="draining");
    authorize(entry.host.local||entry.host.lastSeen+staleMs>tx.now);
    const task=await getTask(tx.db,authority.taskId,true);
    authorize(task&&task.authority&&hash(task.authority)===hash(authority));
    if (mode==="ack"&&task.state==="completed") return task;
    authorize((mode==="apply"?task.state==="completed":assigned.includes(task.state)&&task.state!=="cancelling")
      &&(task.expiresAt??0)>tx.now);
    if(mode==="prepare"&&(task.state==="allocated"||task.state==="preparing")) {
      const others=(await activeTasks(tx.db,authority.hostId)).filter(other=>other.authority!.allocationId!==authority.allocationId);
      authorize(entry.host.state==="ready"&&allocationFits(task,entry.host.capability,others));
    }
    authorize(await liveCaller(tx.db,task.spec));
    const grants=await matchingGrants(tx,authority.hostId,task.spec);
    authorize(scopeMatches(entry.host,task.spec,grants,tx.now));
    if(task.spec.placement)authorize(grants.length&&hash(grantVersions(task.spec,grants))===hash(authority.grants));
    for (const id of task.spec.requirements.bindings) {
      const grant=grants.find(g=>g.resourceId===id);
      authorize(grant&&grant.hostId===authority.hostId&&grant.scope===task.spec.scope&&grant.action===task.spec.action
        &&!grant.revoked&&grant.expiresAt>tx.now&&grant.version===authority.grants[id]&&ownerMatches(entry.host,grant));
    }
    return task;
  }
  async inspect(authority:ExecutionAuthority) { return this.write(tx=>this.check(tx,authority)); }
  // A durable worker acknowledgement alone does not apply Machine business state.
  // Host and grant locks must cover the final write to both the state and receipt.
  async applyMachine(authority:ExecutionAuthority,specDigest:string,result:string,apply:(tx:DB)=>Promise<boolean>) {
    return this.write(async tx=>{
      const task=await this.check(tx,authority,"apply");
      authorize(task.spec.operation.kind==="machine"&&task.spec.machineId&&task.spec.callerGuard
        &&hash(task.spec)===specDigest&&task.result===result);
      if(task.businessReceipt==="applied") return false;
      authorize(task.businessReceipt==="pending");
      if(!await apply(tx.db)) return false;
      task.businessReceipt="applied";
      await saveTask(tx,task,false);
      return true;
    });
  }
  async acknowledgeUpload(authority:ExecutionAuthority,manifest:string,indices:number[]=[],sealed?:string) {
    return this.write(async tx=>{
      const task=await this.check(tx,authority);
      const op=task.spec.operation;
      authorize(task.state==="running"&&op.kind==="snapshot"&&authority.grants[op.resourceId]===op.grantVersion);
      const upload=task.upload??{manifest:digest(manifest),confirmed:[] as number[],sealed:undefined};
      authorize(upload.manifest===manifest&&(!sealed||sealed===op.digest));
      const next=[...new Set([...upload.confirmed,...indices])].sort((a,b)=>a-b);
      if (!task.upload||next.length!==upload.confirmed.length||sealed&&!upload.sealed) {
        task.upload={manifest,confirmed:next,sealed:sealed??upload.sealed};
        await saveTask(tx,task,false);
      }
      return task.upload!;
    });
  }
  async transition(authority:ExecutionAuthority, event:"accept"|"reject"|"start"|"renew"|"commit"|"stage"|"complete"|"pause"|"failed",result?:string) {
    return this.write(async tx=>{
      const task=await this.check(tx,authority,event==="complete"?"ack":event==="accept"||event==="start"?"prepare":"live");
      if (task.state==="completed") { authorize(task.result===result);return task; }
      const state=task.state;
      if (event==="accept") {
        authorize(["allocated","preparing"].includes(state));
        task.state="preparing";
      } else if (event==="reject") {
        authorize(["allocated","preparing"].includes(state));
        returnCheckpoint(task);
        task.state="queued";
        if(result==="capacity"){
          task.reason="capacity_declined";
          task.capacityDeclines ??= {};
          task.capacityDeclines[capacitySlot(authority,tx.epoch)]=tx.now+heartbeatMs;
        }
      } else if (event==="start") {
        authorize(state==="preparing"||state==="running");
        if (task.spec.operation.kind==="machine"&&task.checkpoint) {
          authorize(task.checkpoint.status==="adopted"&&task.checkpoint.adoptedBy===authority.allocationId);
          assertMachineCheckpoint(task,(await lockHost(tx,authority.hostId)).host,await matchingGrants(tx,authority.hostId,task.spec));
        }
        if(task.spec.offlineSeconds!==undefined) {checkOffline(task.spec);task.offlineStarted=true;}
        delete task.capacityDeclines;
        task.state="running";
      } else if (event==="commit") {
        authorize(["running","pausing","committing"].includes(state));
        if(task.spec.operation.kind==="snapshot") authorize(task.upload?.sealed===task.spec.operation.digest);
        task.state="committing";
      } else if (event==="stage") {
        authorize(state==="committing"&&result&&(!task.result||task.result===result));
        task.result=result;
      } else if (event==="complete") {
        authorize(state==="committing"&&result&&task.result===result);
        task.result=result;task.state="completed";
        if(task.spec.operation.kind==="machine"&&task.spec.callerGuard) task.businessReceipt="pending";
      } else if (event==="pause") {
        authorize(task.spec.operation.kind==="verify"&&state==="pausing"&&task.checkpoint?.status==="sealed");
        task.state="paused";
      } else if (event==="failed") {
        if (result==="stop_unconfirmed" && task.spec.operation.kind==="machine") {
          task.state="result_unknown";
          task.reason="stop_unconfirmed";
          task.hold=true;
        } else {
          task.state=(task.spec.operation.kind==="machine"||task.spec.operation.kind==="host")&&state!=="preparing"?"result_unknown":
            task.spec.operation.kind==="snapshot"?"host_bound":"failed";
          if(task.spec.placement&&task.state==="result_unknown")task.hold=true;
        }
      }
      task.expiresAt=tx.now+leaseMs;
      await saveTask(tx,task,event!=="renew");
      if (event==="complete") await this.options.recordReceipt?.(tx.db,task);
      return task;
    });
  }
  async failedExit(authority:ExecutionAuthority,exitCode:number) {
    return this.write(async tx=>{
      const task=await this.check(tx,authority);
      authorize((task.state==="running"||task.state==="pausing")&&task.spec.operation.kind==="machine");
      task.reason="exit_"+positive(exitCode,127);
      task.state="failed";
      await saveTask(tx,task);
      return task;
    });
  }
  async stopped(authority:ExecutionAuthority) {
    return this.write(async tx=>{
      await this.owned(tx,authority);
      const task=await getTask(tx.db,authority.taskId,true);
      authorize(task&&task.authority&&hash(task.authority)===hash(authority));
      if (task.state==="cancelled"||task.state==="result_unknown") {
        if (task.hold) {delete task.hold;await saveTask(tx,task);}
        return task;
      }
      authorize(task.state==="cancelling");
      task.state=task.reason==="cancel_after_start"?"result_unknown":"cancelled";
      await saveTask(tx,task);
      return task;
    });
  }
  async sealMachine(authority:ExecutionAuthority,completed:number,stateDigest:string) {
    return this.write(async tx=>{
      const task=await this.check(tx,authority);
      const {spec}=task;
      authorize(task.state==="running"||task.state==="pausing");
      const grants=await matchingGrants(tx,authority.hostId,spec);
      assertMachineContract(spec,grants);
      if (task.checkpoint) authorize(task.checkpoint.adoptedBy===authority.allocationId);
      requireExecution(positive(completed,1024)===(task.checkpoint?.completed??0)+1);
      const runtime=runtimeFingerprint((await lockHost(tx,authority.hostId)).host.capability);
      const bindingDigest=checkpointGrants(spec,authority.grants);
      task.checkpoint={id:randomUuid(),taskId:spec.taskId,releaseId:spec.releaseId,inputs:spec.inputs,completed,format:"mao.machine/1",
        sourceAllocationId:authority.allocationId,sourceGeneration:authority.nodeGeneration,sealedAt:tx.now,status:"sealed",
        stateDigest:digest(stateDigest),bindingDigest,runtimeFingerprint:runtime,
        digest:hash([spec,completed,stateDigest,runtime,bindingDigest])};
      task.state=task.state==="pausing"?"paused":"queued";
      await saveTask(tx,task);
      return task;
    });
  }
  async seal(authority:ExecutionAuthority,completed:number) {
    return this.write(async tx=>{
      const task=await this.check(tx,authority);
      authorize(task.spec.recoveryClass==="checkpointable"&&task.spec.operation.kind==="verify"&&["running","pausing"].includes(task.state));
      requireExecution(Number.isSafeInteger(completed)&&completed>0&&completed<=task.spec.inputs.length);
      if (task.checkpoint) {
        authorize(completed>=task.checkpoint.completed);
        if (task.checkpoint.completed===completed) return task;
      }
      const {taskId,releaseId,inputs}=task.spec, format="mao.verify/1";
      task.checkpoint={id:randomUuid(),taskId,releaseId,inputs,completed,format,sourceAllocationId:authority.allocationId,
        digest:hash([taskId,releaseId,inputs,completed,format]),sourceGeneration:authority.nodeGeneration,sealedAt:tx.now,status:"sealed"};
      await saveTask(tx,task);
      return task;
    });
  }
  async adopt(authority:ExecutionAuthority) {
    return this.write(async tx=>{
      const task=await this.check(tx,authority);
      const cp=task.checkpoint;
      authorize(task.state==="preparing"&&cp&&cp.status==="sealed"&&cp.sourceAllocationId!==authority.allocationId);
      if (task.spec.operation.kind==="machine") {
        assertMachineCheckpoint(task,(await lockHost(tx,authority.hostId)).host,await matchingGrants(tx,authority.hostId,task.spec));
      } else authorize(cp.format==="mao.verify/1"&&cp.digest===hash([task.spec.taskId,task.spec.releaseId,task.spec.inputs,cp.completed,"mao.verify/1"]));
      cp.status="adopted";cp.adoptedBy=authority.allocationId;
      await saveTask(tx,task);
      return task;
    });
  }
  async offlineHistory(taskId:string) {
    return (await this.options.db.query<Row>("SELECT body FROM execution_offline_evidence WHERE task_id=? ORDER BY allocation_id")
      .all(taskId)).map(row=>JSON.parse(row.body));
  }
  async observeOffline(owner:Owner,input:Record<string,unknown>) {
    const allocationId=executionId(input.allocationId),taskId=executionId(input.taskId);
    return this.write(async tx=>{
      const current=await this.owned(tx,owner);
      authorize(!current.host.local&&owner.hostId===input.hostId);
      const row=await tx.db.query<Row>("SELECT body FROM execution_allocations WHERE allocation_id=? AND task_id=?"
        +(tx.db.dialect==="sqlite"?"":" FOR UPDATE")).get(allocationId,taskId);
      authorize(row);
      const original=parsed<Allocation>(row),old=original.authority;
      authorize(old&&old.allocationId===allocationId&&old.taskId===taskId&&old.hostId===owner.hostId&&old.grantVersion===owner.grantVersion
        &&old.authorityEpoch===tx.epoch&&old.connectionGeneration<owner.connectionGeneration&&!original.cancelRequested
        &&!assigned.includes(original.state));
      const proof=offlineProof(original,input.elapsedMs as number);
      authorize(hash(input)===hash(proof));
      const prior=await tx.db.query<Row>("SELECT body FROM execution_offline_evidence WHERE allocation_id=?").get(allocationId);
      if(prior) {authorize(hash(JSON.parse(prior.body).proof)===hash(proof));return;}
      // Historical observation only. Never stage a result, renew an allocation or advance a task.
      await tx.db.query("INSERT INTO execution_offline_evidence(allocation_id,task_id,body) VALUES (?,?,?)")
        .run(allocationId,taskId,JSON.stringify({proof,receivedAt:tx.now}));
    });
  }
  async observeReceipt(owner:Owner,taskId:string,allocationId:string,id:string) {
    return this.write(async tx=>{
      await this.owned(tx,owner,true);
      const task=await getTask(tx.db,taskId,true);
      authorize(task&&(task.spec.operation.kind==="machine"||task.spec.operation.kind==="host")&&task.authority?.hostId===owner.hostId
        &&task.authority.allocationId===allocationId&&(!task.result||task.result===id));
      if (task.state==="completed"&&task.result===id) return;
      authorize(task.state==="result_unknown"&&(!task.provisionalReceipt||task.provisionalReceipt.digest===id));
      // This is evidence for an administrator. It never releases a receipt or advances a business run.
      if (!task.provisionalReceipt) {
        task.provisionalReceipt={allocationId,digest:digest(id),receivedAt:tx.now};
        await saveTask(tx,task);
      }
    });
  }
  async releaseStopped(taskId:string,allocationId:string,evidenceRef:string) {
    const prior=await this.task(taskId);
    authorize(prior?.authority);
    return this.write(async tx=>{
      await lockHost(tx,prior.authority!.hostId);
      const task=await getTask(tx.db,taskId,true);
      authorize(task?.state==="result_unknown"&&task.reason!=="restore-review"&&task.hold&&task.authority?.allocationId===allocationId);
      task.stopEvidence=evidenceRef;
      delete task.hold;
      await saveTask(tx,task);
      return task;
    });
  }
  async reconcile(taskId:string,allocationId:string,checkpointId:string|undefined,evidenceRef:string) {
    const prior=await this.task(taskId);
    authorize(prior?.authority);
    const hostId=prior.authority.hostId;
    return this.write(async tx=>{
      const entry=await lockPlacement(tx,prior.spec,hostId);
      const task=await getTask(tx.db,taskId,true);
      authorize(task&&task.state==="result_unknown"&&task.reason!=="restore-review"&&!task.hold&&task.authority?.allocationId===allocationId&&task.authority.hostId===hostId
        &&task.authority.authorityEpoch===tx.epoch&&!task.provisionalReceipt&&!task.result
        &&task.checkpoint?.id===checkpointId&&!task.cancelRequested&&task.reason!=="cancel_after_start"&&await liveCaller(tx.db,task.spec));
      const grants=await matchingGrants(tx,hostId,task.spec);
      if(task.spec.placement) {
        // An offline origin may not be able to return. Recheck its authorization
        // now and the successor's eligibility under lock at actual dispatch.
        authorize(grants.length&&hash(grantVersions(task.spec,grants))===hash(task.authority.grants));
      } else authorize(task.checkpoint&&entry.epoch===tx.epoch&&rankHost(entry.host,task.spec,[],grants,tx.now));
      if(task.checkpoint) {
        assertMachineCheckpoint(task,entry.host,grants);
        task.checkpoint.status="sealed";
        delete task.checkpoint.adoptedBy;
      }
      task.reconciliation={allocationId,...(checkpointId&&{checkpointId}),evidenceRef,confirmedAt:tx.now};
      task.state="queued";
      await saveTask(tx,task);
      return task;
    });
  }
  async control(taskId:string,action:string) {
    const current=await this.task(taskId);
    requireExecution(current);
    return this.write(async tx=>{
      const host=current.waitingFor??current.authority?.hostId;
      if (host) await lockHost(tx,host);
      else if (tx.db.dialect==="sqlite") await tx.db.query("UPDATE execution_tasks SET state=state WHERE task_id=?").run(taskId);
      const task=await getTask(tx.db,taskId,true);
      requireExecution(task&&task.authority?.allocationId===current.authority?.allocationId,"EXECUTION_CONFLICT_CHANGED","任务已变化");
      if (action==="cancel"&&!["cancelled","completed","failed","result_unknown"].includes(task.state)) {
        if (task.state==="cancelling") return task;
        task.cancelRequested=true;
        task.reason=(task.spec.operation.kind==="machine"||task.spec.operation.kind==="host")&&["running","pausing","committing"].includes(task.state)?"cancel_after_start":"cancelled";
        task.state=assigned.includes(task.state)&&task.state!=="allocated"?"cancelling":"cancelled";
      } else if (action==="pause"&&task.state==="running"&&task.spec.recoveryClass==="checkpointable") task.state="pausing";
      else if (action==="resume"&&["paused","host_bound"].includes(task.state)) task.state="queued";
      else requireExecution(false,"EXECUTION_STATE_INVALID","任务状态不允许此操作");
      await saveTask(tx,task);
      return task;
    });
  }
  async recover() {
    const pending=(await this.options.db.query<Row>("SELECT body FROM execution_tasks WHERE state IN ('allocated','preparing','running','pausing','committing','cancelling')").all()).map(parsed<Allocation>);
    for (const item of pending) {
      await this.write(async tx=>{
        const authority=item.authority!;
        const {host}=await lockHost(tx,authority.hostId);
        const task=await getTask(tx.db,item.spec.taskId,true);
        if (!task?.authority||task.authority.allocationId!==authority.allocationId||!assigned.includes(task.state)) return;
        if ((task.expiresAt??0)>tx.now&&sameOwner(ownerFor(host,tx.epoch),authority)) return;
        invalidate(task,"allocation_expired");
        await saveTask(tx,task);
      });
    }
  }
}
