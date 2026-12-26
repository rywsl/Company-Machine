import { createHash } from "node:crypto";
import type { ContainerProvider } from "../runtime/podman";
import type { AsyncBusinessStore } from "./async-db";
import type { SqliteStore } from "./db";
import type { CommandLedger } from "./management-command";
import { FactoryError } from "./legacy/errors";
import { MachineDevelopment, machineBasePath, machinePort, type MachineDevelopmentRecord, type MachinePublishCandidate, type MachineScope } from "./machine-development";
import { configurationTaskRef, lifecycleNeedsSupervision, machineRuntimeLifecycleRef } from "./machine-lifecycle-contract";
import { machineInstanceRef } from "./machine-development-types";
import { MachinePostgres } from "./machine-postgres";
import { MachineWebGateway, type MachineGatewayRoute } from "./machine-web-gateway";
import { startMachineWebInstance, type StartWebInstance, type WebInstance } from "./machine-web-instance";
import type { BlobProvider } from "./providers";
import { vaultRandomBytes } from "./vault";
import { reapWebInstances } from "./machine-web-ownership";
import { compileResidentPolicy } from "./machine-lifecycle";

type Store = AsyncBusinessStore | SqliteStore;
type Deployment = { key: string; instance: WebInstance; intent?:string };
type Retry = { at: number; delay: number };
type Options = {
  authority?:()=>Promise<CommandLedger>;
  store: Store; root: string; blob: BlobProvider; provider: () => ContainerProvider;
  env?: NodeJS.ProcessEnv; start?: StartWebInstance;
};
const settingsKey = "machine_web_gateway";
const cleanupPolicy = compileResidentPolicy(undefined);
const cleanupDecision = cleanupPolicy.disposition("stopped","unknown",false);
const tokenKey = (id: string) => "machine_web_token_" + createHash("sha256").update(id).digest("hex");
const keyFor = (c: MachinePublishCandidate) => JSON.stringify([c.commit,c.sourceRef,c.runtime,machineBasePath(c.scope),
  c.scope.postgres??null,c.lifecycle??null]);
const runtimeConfigurationRef = (candidate: MachinePublishCandidate) => candidate.configurationTaskRef
  ?? `sha256:${createHash("sha256").update(JSON.stringify(["mao.machine-web-runtime/1",candidate.machineId,candidate.commit,candidate.sourceRef])).digest("hex")}`;

export class MachineWebPlatform {
  readonly gateway: MachineWebGateway;
  readonly development: MachineDevelopment;
  readonly postgres: MachinePostgres;
  private readonly start: StartWebInstance;
  private readonly running = new Map<string, Deployment>();
  private readonly routes = new Map<string, MachineGatewayRoute>();
  private readonly problems = new Map<string, string>();
  private readonly preparations = new Map<string, Promise<void>>();
  private readonly cleanups = new Map<Promise<void>, string>();
  private readonly restoreRetries = new Map<string, Retry>();
  private sharedPort?: number;
  private configuredSharedPort?: number;
  private sharedPortError?: string;
  private sharedRetry?: Retry;
  private managementPort?: number;
  private recovery?: Promise<void>;
  private tail: Promise<void> = Promise.resolve();
  private closing = false;
  private staleCleanup?: Promise<void>;
  private nextCleanup = 0;
  private readonly unresolved = new Map<string,string[]>();
  private closed?: Promise<void>;

  constructor(private readonly options: Options) {
    const env = options.env ?? process.env;
    this.gateway = new MachineWebGateway({ hostname: env.MAO_MACHINE_BIND ?? env.HOST ?? "127.0.0.1", managementOrigin:env.MAO_MACHINE_MANAGEMENT_ORIGIN,
      applicationOrigin:env.MAO_MACHINE_APPS_ORIGIN, isolatedOriginTemplate:env.MAO_MACHINE_ORIGIN_TEMPLATE });
    this.postgres = new MachinePostgres(options);
    this.start = options.start ?? startMachineWebInstance({...options, postgres:this.postgres});
    this.development = new MachineDevelopment({...options, publish: (candidate,current) => this.prepare(candidate.machineId, candidate.scope, candidate,current),
      instance:(record,apply)=>this.instance(record,apply),
      prepareApproval: (record, audit) => this.prepare(record.machineId, audit.scope, record.state.webIntent?.desired==="stopped"?undefined:record.state.active && {
        ...record.state.active, scope:audit.scope, expectedImageDigest:record.state.active.imageDigest }),
      onChange: id => this.remove(id),
      notifyForeman: async (record, request) => {
        await options.store.enqueueForemanTalk({ role:"operator", body:"请审批 Machine 对外入口与权限：" + record.name + "。申请原因：" + request.reason,
          metadata:{ business_system_id:record.businessSystemId, project_id:record.projectId, machineId:record.machineId, requestId:request.id } });
      }});
  }

  get callablePostgres() {
    return { service:this.postgres, grant:async (machine: {id:string;businessSystemId:string}) => {
      if ((await this.options.store.getBusinessSystem(machine.businessSystemId))?.status !== "active") return;
      return (await this.development.get(machine.id))?.state.approval?.scope.postgres;
    }};
  }

  private async lock() {
    const previous = this.tail;
    let release!: () => void;
    this.tail = new Promise<void>(resolve => { release = resolve; });
    await previous;
    if (this.closing) { release(); throw new FactoryError("MACHINE_STOPPED","Machine 网关已停止"); }
    return release;
  }

  private routeConfig(id: string, route?: MachineGatewayRoute) {
    const routes = new Map(this.routes);
    if (route) routes.set(id, route); else routes.delete(id);
    return { sharedPort:this.sharedPort, routes:[...routes.values()] };
  }

  private async instance(record:MachineDevelopmentRecord,apply:boolean) {
    const id=record.machineId;
    if (apply) {
      this.restoreRetries.delete(id);
      await this.drainPrior(record);
      if (record.state.webIntent?.desired === "stopped") {
        const lifecycle = record.state.runtimeLifecycle;
        if (lifecycle?.kind === "web") {
          if (["ready", "degraded", "blocked", "starting"].includes(lifecycle.status)) {
            await this.development.transitionRuntimeLifecycle(id, "stop").catch(() => undefined);
          }
          const current = (await this.development.get(id))?.state.runtimeLifecycle;
          if (current?.kind === "web" && current.status === "stopping") {
            await this.development.transitionRuntimeLifecycle(id, "stopped").catch(() => undefined);
          }
        }
      } else if (record.state.webIntent?.desired === "running") await this.reconcile();
    }
    const latest=await this.development.get(id);
    if (!latest?.state.active || !latest.state.approval) throw new FactoryError("MACHINE_UNAVAILABLE","Machine 已停用");
    const {active,webIntent}=latest.state;
    const desired=webIntent?.desired??"running";
    const running=this.running.get(id);
    const ready=running && running.intent===webIntent?.generation && running.key===keyFor(active)
      && this.routes.get(id)?.upstreamPort===running.instance.upstreamPort && await running.instance.alive();
    const draining=[...this.cleanups.values()].includes(id);
    const observed=this.unresolved.has(id) || this.staleCleanup ? "reconciling" :
      desired==="stopped" ? (running || draining || this.preparations.has(id) ? "stopping" : "stopped") :
      ready ? "ready" : draining ? "stopping" : this.restoreRetries.has(id) ? "failed" : "starting";
    const generation=webIntent?.generation??active.id;
    const instanceId=running?.instance.instanceId;
    return {machineId:id,releaseId:active.id,generation,desired,observed,
      ...(active.configurationTaskRef && {configurationTaskRef:active.configurationTaskRef}),
      ...(instanceId && {instanceId,instanceRef:machineInstanceRef(id,active.id,instanceId,generation),provider:running.instance.provider}),
      policy:active.lifecycle?.revision,requestId:webIntent?.requestId,runtimeError:this.problems.get(id)};
  }

  private async drainPrior(record:MachineDevelopmentRecord) {
    const id=record.machineId;
    const release=await this.lock();
    let draining:Promise<void>|undefined;
    try {
      const latest=await this.development.get(id);
      if (!latest?.state.approval || latest.state.active?.id!==record.state.active?.id ||
        latest.state.webIntent?.generation!==record.state.webIntent?.generation) return;
      const old=this.running.get(id);
      if (!old || old.intent===latest.state.webIntent?.generation && latest.state.webIntent?.desired!=="stopped") return;
      // Keep the approved route reserved, but withdraw the upstream before
      // closing the process. An explicit restart cannot overlap generations.
      const route=this.routes.get(id);
      if (route) this.reserveRecoveryRoute(latest,latest.state.approval.scope,route.port);
      this.running.delete(id);
      draining=this.retire(id,old.instance);
    } finally { release(); }
    await draining;
  }

  private async prepare(id: string, scope: MachineScope, candidate?: MachinePublishCandidate,current?:()=>Promise<boolean>) {
    if (this.closing || this.preparations.has(id)) throw new FactoryError("MACHINE_DEVELOPMENT_CONFLICT","Machine 正在切换版本");
    let finished!: () => void;
    this.preparations.set(id,new Promise<void>(resolve => { finished = resolve; }));
    let unlock: (() => void) | undefined;
    const release = () => { unlock?.(); this.preparations.delete(id); finished(); };
    const old = this.running.get(id);
    let created: WebInstance | undefined;
    let lifecycle: MachineDevelopmentRecord["state"]["runtimeLifecycle"];
    try {
      await Promise.all([...this.cleanups].filter(([, machineId]) => machineId === id).map(([done]) => done));
      const record = await this.development.get(id);
      if (!record) throw new FactoryError("MACHINE_UNAVAILABLE", "Machine 已停用");
      if (candidate && record.state.webIntent?.desired==="stopped") throw new FactoryError("MACHINE_STOPPED","实例已人工停止");
      lifecycle = record.state.runtimeLifecycle;
      const key = candidate && keyFor(candidate);
      const reuse = old && key === old.key && await old.instance.alive();
      if (old && key === old.key && !reuse) await old.instance.close();
      if (candidate && !reuse) {
        if (lifecycle?.kind === "web") {
          if (lifecycle.status === "retired") throw new FactoryError("MACHINE_CONFIGURATION_INVALID", "Machine 运行生命周期已退役");
          if (["ready", "degraded", "blocked"].includes(lifecycle.status)) {
            await this.development.transitionRuntimeLifecycle(id, "stop");
            await this.development.transitionRuntimeLifecycle(id, "stopped");
          } else if (lifecycle.status === "starting") {
            await this.development.transitionRuntimeLifecycle(id, "degrade", { reason: "重新启动前清理未完成的运行代次" });
          } else if (lifecycle.status === "stopping") {
            await this.development.transitionRuntimeLifecycle(id, "stopped");
          }
          const current = (await this.development.get(id))?.state.runtimeLifecycle;
          if (current && current.status !== "starting") await this.development.transitionRuntimeLifecycle(id, "start");
        }
        created = await this.start(candidate,async()=>!this.closing && this.running.get(id)===old && (!current || await current()));
        if (lifecycle?.kind === "web") {
          await this.development.transitionRuntimeLifecycle(id, "ready", {
            configurationRef: runtimeConfigurationRef(candidate),
          });
        }
        this.unresolved.delete(id);
      }
      const instance = created ?? (reuse ? old.instance : undefined);
      unlock = await this.lock();
      if (this.running.get(id) !== old) throw new FactoryError("MACHINE_DEVELOPMENT_CONFLICT","Machine 运行状态已变更");
      const tokenDigest = (await this.options.store.getPlatformRecord(tokenKey(id)))?.value.digest;
      const route: MachineGatewayRoute = {machineId:id, name:record.name, ...scope, upstreamPort:instance?.upstreamPort,
        authorizeUpstream:instance?.authorizeUpstream,
        tokenDigest:typeof tokenDigest === "string" ? tokenDigest : undefined };
      const prepared = this.prepareListeners(this.routeConfig(id, route));
      let complete = false;
      const discard = async () => {
        if (complete) return;
        complete = true;
        prepared.discard();
        try {
          if (created && lifecycle?.kind === "web") {
            await this.development.transitionRuntimeLifecycle(id, "stop").catch(() => undefined);
            await this.development.transitionRuntimeLifecycle(id, "stopped").catch(() => undefined);
          }
          await created?.close();
        } finally { release(); }
      };
      return {imageDigest:instance?.imageDigest ?? "", discard, activate:() => {
        if (complete) return;
        complete = true;
        prepared.activate();
        this.routes.set(id, route);
        if (instance && key) this.running.set(id, {key,instance,intent:current?undefined:record.state.webIntent?.generation});
        else this.running.delete(id);
        this.problems.delete(id);
        void this.postgres.retain(id,scope.postgres).catch(() => this.problems.set(id,"旧数据库绑定清理失败"));
        if (old && old.instance !== instance) this.retire(id,old.instance);
        release();
      }};
    } catch (error) {
      try {
        if (created && lifecycle?.kind === "web") {
          await this.development.transitionRuntimeLifecycle(id, "degrade", { reason: error instanceof Error ? error.message : "Machine 启动失败" }).catch(() => undefined);
        }
        await created?.close();
      } finally { release(); }
      if (error instanceof FactoryError && error.code==="INSTANCE_UNCONFIRMED") this.nextCleanup = 0;
      this.problems.set(id, error instanceof FactoryError ? error.message : "Machine 端口、路径或运行时不可用");
      throw error;
    }
  }

  private retire(id: string, instance: WebInstance) {
    const cleanup = instance.close().catch(() => {
      this.unresolved.set(id,instance.instanceId?[instance.instanceId]:[]);
      this.nextCleanup = 0;
    })
      .finally(() => this.cleanups.delete(cleanup));
    this.cleanups.set(cleanup,id);
    return cleanup;
  }

  private prepareListeners(config: Parameters<MachineWebGateway["prepare"]>[0]) {
    try { return this.gateway.prepare(config); }
    catch (error) {
      throw new FactoryError("MACHINE_GATEWAY_CONFLICT",error instanceof Error ? error.message : "应用网关绑定失败");
    }
  }

  private async remove(id: string) {
    const lifecycle = (await this.development.get(id))?.state.runtimeLifecycle;
    if (lifecycle?.kind === "web" && lifecycle.status !== "retired") {
      await this.development.transitionRuntimeLifecycle(id, "retire", { reason: "Machine 发布或授权已撤销" }).catch(() => undefined);
    }
    const disconnected = this.postgres.revoke(id);
    const release = await this.lock();
    try {
      this.gateway.replace(this.routeConfig(id));
      this.routes.delete(id);
      this.problems.delete(id);
      const old = this.running.get(id);
      this.running.delete(id);
      if (old) this.retire(id,old.instance);
    } finally { release(); }
    await disconnected;
  }

  private nextRetry(previous?: Retry): Retry {
    const delay = previous ? Math.min(previous.delay * 2, 60) : 5;
    return { at: this.options.store.clock.monotonic() + delay, delay };
  }

  private recoverSharedPort() {
    const port = this.configuredSharedPort;
    if (port === this.sharedPort || (this.sharedRetry?.at ?? 0) > this.options.store.clock.monotonic()) return;
    try {
      this.prepareListeners({ sharedPort: port, routes: [...this.routes.values()] }).activate();
      this.sharedPort = port;
      this.sharedPortError = undefined;
      this.sharedRetry = undefined;
    } catch (error) {
      const detail = error instanceof Error ? error.message : "应用网关绑定失败";
      this.sharedPortError = `无法监听共享应用端口 ${port}。${detail}`;
      this.sharedRetry = this.nextRetry(this.sharedRetry);
    }
  }

  private reserveRecoveryRoute(record: MachineDevelopmentRecord, scope: MachineScope, port?: number) {
    const route: MachineGatewayRoute = {
      ...scope, machineId: record.machineId, name: record.name, port,
      tokenDigest: this.routes.get(record.machineId)?.tokenDigest,
    };
    this.prepareListeners(this.routeConfig(record.machineId, route)).activate();
    this.routes.set(record.machineId, route);
  }

  // Background recovery also covers unpublished candidates and revoked routes.
  // A slow engine must not hold the gateway lock or block unrelated Machines.
  private checkRetired() {
    const {root,provider,store} = this.options;
    if (this.closing || this.staleCleanup || this.nextCleanup>store.clock.monotonic()) return;
    this.nextCleanup = store.clock.monotonic()+cleanupDecision.seconds;
    this.staleCleanup = reapWebInstances(root,provider).then(async remaining=>{
      if (this.closing) return;
      this.unresolved.clear();
      if (!remaining.size) return;
      const tasks = [];
      for (const [id,generations] of remaining) {
        this.unresolved.set(id,generations);
        const record = await this.development.get(id);
        if (!record) continue;
        const {businessSystemId,projectId} = record;
        tasks.push({
          key:JSON.stringify(["web-stop",businessSystemId,id,generations.sort()]),
          body:"Web Machine 的旧实例尚未确认停止。请核对原执行主机的进程退出记录或容器及转发资源。确认前请勿重新启动、删除工作目录或重放业务操作。",
          metadata:{source:"system",signal_kind:"machine_runtime_fault",business_system_id:businessSystemId,
            ...(projectId && {project_id:projectId}),machineId:id,generations,policy:cleanupPolicy.revision,
            owner:cleanupDecision.owner,action:cleanupDecision.action,next_check_seconds:cleanupDecision.seconds,
            references:[{kind:"machine",id}]},
        });
      }
      if (tasks.length && !this.closing) await store.enqueueSupervisionTasks("machine-runtime",tasks);
    }).catch(()=>{this.nextCleanup = store.clock.monotonic()+5;}).finally(()=>{this.staleCleanup=undefined;});
  }

  async attach(port: number) {
    this.checkRetired();
    const unlock = await this.lock();
    try {
      this.managementPort = port;
      this.gateway.setManagementPort(port);
      const configured = (await this.options.store.getPlatformRecord(settingsKey))?.value.sharedPort;
      if (machinePort(configured)) this.configuredSharedPort = configured;
      for (const record of await this.development.list()) {
        if (!record.state.approval || this.routes.has(record.machineId)) continue;
        try { this.reserveRecoveryRoute(record, record.state.active?.scope ?? record.state.approval.scope); }
        catch (error) { this.problems.set(record.machineId, error instanceof FactoryError ? error.message : "Machine 路由恢复失败"); }
      }
      this.recoverSharedPort();
    } finally { unlock(); }
    void this.reconcile().catch(() => {});
  }

  reconcile(): Promise<void> {
    if (!this.managementPort || this.closing) return Promise.resolve();
    this.checkRetired();
    return this.recovery ??= this.superviseLifecycles().then(() => this.recover()).finally(() => { this.recovery = undefined; });
  }

  /**
   * Durable watchdog for every Machine capability lifecycle.  Runtime hooks
   * record transitions, while this control-plane pass guarantees that a
   * missed wake or deadline creates an accountable Foreman task instead of
   * leaving a record indefinitely unattended.  The store's idempotent
   * supervision enqueue collapses repeated ticks to one inbox.
   */
  async superviseLifecycles(now = this.options.store.timestamp()): Promise<void> {
    if (this.closing) return;
    const tasks: { key: string; body: string; metadata: Record<string, unknown> }[] = [];
    for (const record of await this.development.list()) {
      const task = record.state.configurationTask;
      if (task && lifecycleNeedsSupervision(task, now)) {
        const ref = configurationTaskRef(task);
        tasks.push({
          key: `configuration:${record.machineId}:${ref}:${task.epoch}`,
          body: `Machine 配置生命周期已到期或错过检查点。请由负责的 ${task.accountableOwner.role} ${task.accountableOwner.actor} 处理，确认前不要继续配置或发布。`,
          metadata: { source: "machine-lifecycle", kind: "configuration", machineId: record.machineId,
            business_system_id: record.businessSystemId, ...(record.projectId && { project_id: record.projectId }),
            taskRef: ref, epoch: task.epoch, accountableOwner: task.accountableOwner,
            nextWakeAt: task.nextWakeAt, totalDeadline: task.totalDeadline },
        });
      }
      const runtime = record.state.runtimeLifecycle;
      if (runtime && lifecycleNeedsSupervision(runtime, now)) {
        const ref = machineRuntimeLifecycleRef(runtime);
        tasks.push({
          key: `runtime:${record.machineId}:${ref}:${runtime.generation}`,
          body: `Machine 运行生命周期已到期或错过检查点。请由负责的 ${runtime.accountableOwner.role} ${runtime.accountableOwner.actor} 处理，确认前不要恢复写入或重启。`,
          metadata: { source: "machine-lifecycle", kind: "runtime", machineId: record.machineId,
            business_system_id: record.businessSystemId, ...(record.projectId && { project_id: record.projectId }),
            runtimeRef: ref, generation: runtime.generation, accountableOwner: runtime.accountableOwner,
            nextWakeAt: runtime.nextWakeAt, totalDeadline: runtime.totalDeadline },
        });
      }
    }
    if (tasks.length) await this.options.store.enqueueSupervisionTasks("machine-runtime", tasks);
  }

  private async recover() {
    const unlock = await this.lock();
    try { this.recoverSharedPort(); } finally { unlock(); }
    const records = await this.development.list();
    const approved = new Set(records.filter(record => record.state.approval).map(record => record.machineId));
    for (const id of [...this.routes.keys()]) {
      if (approved.has(id)) continue;
      this.restoreRetries.delete(id);
      await this.remove(id);
    }
    for (const record of records) {
      if (this.closing || !record.state.approval) continue;
      const id = record.machineId;
      if (this.preparations.has(id)) continue;
      const desired=record.state.webIntent;
      if (this.running.has(id) && (desired?.desired==="stopped" || this.running.get(id)?.intent!==desired?.generation)) {
        await this.drainPrior(record);
      }
      if (desired?.desired==="stopped") {
        this.restoreRetries.delete(id);
        continue;
      }
      const active = record.state.active;
      const scope = active?.scope ?? record.state.approval.scope;
      const existing = this.running.get(id);
      const alive = existing && await existing.instance.alive();
      const route = this.routes.get(id);
      const liveRelease = active && alive && existing.key === keyFor(active) && route?.upstreamPort;
      const approvedDraft = !active && route && route.port === scope.port;
      if (liveRelease || approvedDraft) {
        this.restoreRetries.delete(id);
        continue;
      }
      const retry = this.restoreRetries.get(id);
      try {
        if (!alive) {
          const hasDeadUpstream = Boolean(route?.upstreamPort);
          const needsPort = !route || route.port !== scope.port;
          if (hasDeadUpstream || needsPort && (!retry || retry.at <= this.options.store.clock.monotonic())) {
            const unlock = await this.lock();
            try {
              const latest = await this.development.get(id);
              if (this.routes.get(id) !== route || this.preparations.has(id) || latest?.state.approval?.id !== record.state.approval.id ||
                  latest?.state.active?.id !== active?.id) continue;
              if (hasDeadUpstream || !route) this.reserveRecoveryRoute(record, scope, route?.port);
              if (needsPort) this.reserveRecoveryRoute(record, scope, scope.port);
            } finally { unlock(); }
          }
        }
        if (retry && retry.at > this.options.store.clock.monotonic()) continue;
        const candidate = active && { ...active, expectedImageDigest:active.imageDigest };
        const prepared = await this.prepare(id, scope, candidate);
        try {
          const latest = await this.development.get(id);
          if (latest?.state.approval?.id === record.state.approval.id && latest?.state.active?.id === active?.id &&
              latest?.state.webIntent?.generation===desired?.generation) prepared.activate();
        } finally {
          await prepared.discard();
        }
        this.restoreRetries.delete(id);
      } catch (error) {
        if (this.closing) return;
        this.problems.set(id, error instanceof FactoryError ? error.message : "Machine 路由恢复失败");
        this.restoreRetries.set(id, this.nextRetry(retry));
      }
    }
  }

  async configure(port: unknown, ownsClaim?: () => boolean | Promise<boolean>) {
    if (port !== null && !machinePort(port)) throw new FactoryError("MACHINE_PORT_INVALID", "共享端口应在 1 至 65535 之间");
    const release = await this.lock();
    try {
      if (ownsClaim && !await ownsClaim()) throw new FactoryError("FOREMAN_CLAIM_LOST", "厂长轮次已结束");
      const sharedPort = port ?? undefined;
      const prepared = this.prepareListeners({sharedPort,routes:[...this.routes.values()]});
      try { await this.options.store.setPlatformRecord(settingsKey,{sharedPort:port}); } catch (e) { prepared.discard(); throw e; }
      prepared.activate();
      this.sharedPort = sharedPort;
      this.configuredSharedPort = sharedPort;
      this.sharedPortError = undefined;
      this.sharedRetry = undefined;
    } finally { release(); }
  }

  async rotateToken(id: string) {
    if (!await this.development.get(id)) throw new FactoryError("MACHINE_UNAVAILABLE","找不到 Machine");
    const token = vaultRandomBytes(32).toString("base64url");
    const digest = createHash("sha256").update(token).digest("hex");
    const release = await this.lock();
    try {
      const old = this.routes.get(id);
      const route = old && {...old, tokenDigest:digest};
      const prepared = route && this.gateway.prepare(this.routeConfig(id,route));
      try { await this.options.store.setPlatformRecord(tokenKey(id),{digest}); } catch (e) { prepared?.discard(); throw e; }
      prepared?.activate();
      if (route) this.routes.set(id,route);
      return {token};
    } finally { release(); }
  }

  async settings(origin: string | undefined, visible: (id:string) => boolean, projectId?: string) {
    const env = this.options.env ?? process.env;
    const localOrigin = origin ?? ("http://127.0.0.1" + (this.managementPort ? ":" + this.managementPort : ""));
    const result = (record: MachineDevelopmentRecord) => {
      const route = this.routes.get(record.machineId);
      const mappingAddresses = { path: [] as string[], port: [] as string[] };
      if (route) {
        const management = new URL(env.MAO_MACHINE_MANAGEMENT_ORIGIN ?? localOrigin);
        const shared = new URL(env.MAO_MACHINE_APPS_ORIGIN ?? localOrigin);
        if (!env.MAO_MACHINE_APPS_ORIGIN && this.sharedPort) shared.port = String(this.sharedPort);
        if (route.path) {
          const prefix = route.path.replace(/\/$/,"") + "/";
          if (route.onManagementPort) mappingAddresses.path.push(new URL(prefix,management).href);
          if (this.sharedPort && route.onSharedPort !== false) mappingAddresses.path.push(new URL(prefix,shared).href);
        }
        if (route.port) { shared.port = String(route.port); mappingAddresses.port.push(new URL("/",shared).href); }
      }
      const pending = this.unresolved.get(record.machineId);
      return {...record,addresses:[...mappingAddresses.path, ...mappingAddresses.port], mappingAddresses,
        serving:Boolean(route?.upstreamPort) && this.running.has(record.machineId),
        runtimeError:pending ? "旧实例尚未确认停止，需厂长核对" : this.problems.get(record.machineId),
        ...(pending && {retirement:{state:"reconciling",generations:pending,owner:cleanupDecision.owner}})};
    };
    return {sharedPort:this.configuredSharedPort ?? null, sharedPortError:this.sharedPortError,
      items:(await this.development.list()).filter(r => visible(r.businessSystemId) && (!projectId || r.projectId === projectId)).map(result)};
  }

  close(): Promise<void> {
    return this.closed ??= this.shutdown();
  }

  private async shutdown() {
    this.closing = true;
    this.gateway.close();
    await Promise.allSettled([this.recovery, this.staleCleanup, this.tail,...this.preparations.values()]);
    this.gateway.close();
    await Promise.allSettled([...this.cleanups.keys(),...[...this.running.values()].map(item => item.instance.close())]);
    this.running.clear();
  }
}
