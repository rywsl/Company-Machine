import type { AsyncBusinessStore } from "./async-db";
import { authoredMachineDefinition } from "./authored-machine";
import { AuthoredProjectSourceError, readAuthoredProjectSourceArchive, validateFileNames } from "./authored-project-source";
import { isDeveloperOperator } from "./operator-binding";
import type { SqliteStore } from "./db";
import { FactoryError } from "./legacy/errors";
import { canonicalBytes, digestBytes, randomUuid } from "./legacy/foundation";
import {
  machineFailure, machineIdentifier, machineOwnershipDigest, machinePathOwner, parseMachineManifest, parseMachineScope,
  type MachineActor, type MachineCodeChangeRequest, type MachineDecision, type MachineDevelopmentState, type MachinePublishCandidate,
  type MachinePublishPrepared, type MachineRelease, type MachineRequest, type MachineWorkspace,
} from "./machine-development-types";
import { MachineGit } from "./machine-git";
import { webLifecycle } from "./machine-web-policy";
import {
  configurationTaskRef,
  createConfigurationTask,
  createMachineRuntimeLifecycle,
  lifecycleReadyForProduction,
  machineRuntimeLifecycleRef,
  transitionConfigurationTask,
  transitionMachineRuntimeLifecycle,
  type MachineCapabilityKind,
  type MachineRuntimeLifecycleEvent,
  type ConfigurationTaskEvent,
  type LifecycleOwner,
} from "./machine-lifecycle-contract";
import type { CommandLedger } from "./management-command";
import type { AsyncStateDatabase } from "./state-database";
import { readResourceTree, resourceTreeIndex, writeResourceTree } from "./resource-tree";
import type { BusinessUnit } from "./models";
import type { BlobProvider } from "./providers";

export * from "./machine-development-types";

type Store = SqliteStore | AsyncBusinessStore;
type Row = { machine_id: string; business_system_id: string; revision: number; state: string };
export type MachineDevelopmentRecord = { machineId: string; businessSystemId: string; projectId?: string; name: string; state: MachineDevelopmentState };

const readOperations = new Set(["machine.dev.list", "machine.dev.status", "machine.dev.history", "machine.dev.diff",
  "machine.instance.inspect",
  "machine.lifecycle.inspect",
  "machine.runtime.inspect",
  "machine.policy.validate","machine.policy.simulate","machine.policy.diff","machine.policy.explain"]);
const optionsRead = [...readOperations, "machine.dev.checkout"];
const optionsWrite = ["machine.dev.create", "machine.dev.invite", "machine.dev.commit", "machine.dev.branch", "machine.dev.request", "machine.dev.decide", "machine.dev.publish", "machine.dev.rollback",
  "machine.lifecycle.create", "machine.lifecycle.transition",
  "machine.runtime.create", "machine.runtime.transition",
  "machine.policy.draft","machine.policy.publish","machine.policy.rollback",
  "machine.instance.stop","machine.instance.start","machine.instance.restart"];
export const machineDevelopmentOperations = new Set([...optionsRead, ...optionsWrite]);
export const isMachineDevelopmentRead = (op: string) => readOperations.has(op);

export class MachineDevelopment {
  constructor(private readonly options: {
    root: string;
    authority?:()=>Promise<CommandLedger>;
    blob: Pick<BlobProvider, "get" | "head" | "put">;
    store: Store;
    publish?: (candidate: MachinePublishCandidate,current:()=>Promise<boolean>) => Promise<MachinePublishPrepared>;
    prepareApproval?: (record: MachineDevelopmentRecord, audit: MachineDecision) => Promise<{ activate(): void; discard(): Promise<void> }>;
    onChange?: (machineId: string) => void | Promise<void>;
    instance?: (record:MachineDevelopmentRecord,apply:boolean)=>Promise<unknown>;
    notifyForeman?: (record: MachineDevelopmentRecord, request: MachineRequest, actor: MachineActor) => void | Promise<void>;
  }) {}

  private get store() { return this.options.store; }

  private row(id: string) { return this.store.db.query<Row>("SELECT * FROM machine_development WHERE machine_id=?").get(id); }

  private decode(row: Row, unit: BusinessUnit): MachineDevelopmentRecord {
    return { machineId: unit.id, businessSystemId: unit.businessSystemId, projectId: unit.projectId,
      name: unit.name, state: JSON.parse(row.state) as MachineDevelopmentState };
  }

  async get(machineId: string): Promise<MachineDevelopmentRecord | undefined> {
    const row = await this.row(machineId);
    const unit = row && await this.store.getBusinessUnit(machineId);
    if (row && unit?.kind === "machine" && unit.status !== "archived") return this.decode(row, unit);
  }

  /** Apply a supervisor-owned runtime transition for a concrete adapter.
   * The accountable owner remains the lifecycle owner, while the write is
   * fenced by the Machine revision and the management ledger. */
  async transitionRuntimeLifecycle(machineId: string, type: MachineRuntimeLifecycleEvent["type"], details: {
    configurationRef?: string; releaseId?: string; incidentId?: string; reason?: string;
  } = {}): Promise<import("./machine-lifecycle-contract").MachineRuntimeLifecycle | undefined> {
    const row = await this.row(machineId);
    const unit = row && await this.store.getBusinessUnit(machineId);
    if (!row || !unit || unit.kind !== "machine" || unit.status === "archived") return;
    const state = JSON.parse(row.state) as MachineDevelopmentState;
    const runtime = state.runtimeLifecycle;
    if (!runtime) return;
    const event = {
      type,
      actor: { ...runtime.accountableOwner },
      expectedGeneration: runtime.generation,
      ...(details.configurationRef && { configurationRef: details.configurationRef }),
      ...(details.releaseId && { releaseId: details.releaseId }),
      ...(details.incidentId && { incidentId: details.incidentId }),
      ...(details.reason && { reason: details.reason }),
    } as MachineRuntimeLifecycleEvent;
    const next = transitionMachineRuntimeLifecycle(runtime, event);
    state.runtimeLifecycle = next;
    const ledgerActor: MachineActor = { role: "foreman", id: "machine-supervisor", businessSystemId: unit.businessSystemId, projectId: unit.projectId };
    const changes = await this.commitState(machineId, row.revision, state, ledgerActor, async db => {
      const result = await db.query(`UPDATE machine_development SET state=?,revision=revision+1 WHERE machine_id=? AND revision=?
        AND EXISTS (SELECT 1 FROM business_units u JOIN business_systems s ON s.id=u.business_system_id
          WHERE u.id=? AND u.kind='machine' AND u.status<>'archived' AND s.status='active')`)
        .run(JSON.stringify(state), machineId, row.revision, machineId);
      return result.changes ?? 0;
    });
    if (!changes) machineFailure("MACHINE_DEVELOPMENT_CONFLICT", "Machine 运行生命周期已发生变化，请读取最新状态后重试");
    return next;
  }

  /**
   * Acquire the shared runtime contract for a one-shot local authored Machine.
   *
   * Older Machines may not have a runtime record yet. The first local call
   * performs an explicit migration to a `local` lifecycle record, so the
   * compatibility path is observable and fenced instead of silently bypassing
   * the Machine supervisor.
   */
  async acquireLocalRuntime(machineId: string, sourceRef: string, releaseId?: string): Promise<{
    generation: number;
    stop: () => Promise<void>;
  }> {
    const unit = await this.store.getBusinessUnit(machineId);
    if (!unit || unit.kind !== "machine" || unit.status === "archived") {
      machineFailure("MACHINE_RUNTIME_LIFECYCLE_REQUIRED", "本机 Machine 未登记生命周期记录");
    }
    const supervisor: MachineActor = { role: "foreman", id: "machine-supervisor", businessSystemId: unit.businessSystemId, projectId: unit.projectId };
    let record = await this.get(machineId);
    if (!record) {
      // Legacy authored Machines may predate the machine_development row. Make
      // that compatibility path explicit by creating the durable development
      // record first. A Machine without a trusted authored definition cannot
      // be migrated and must remain fenced.
      if (!authoredMachineDefinition(unit)) {
        machineFailure("MACHINE_RUNTIME_LIFECYCLE_REQUIRED", "本机 Machine 缺少可信 authoredMachineDefinition");
      }
      await this.execute("machine.dev.create", {
        systemId: unit.businessSystemId,
        machineId,
        name: unit.name,
      }, supervisor);
      record = await this.get(machineId);
    }
    if (!record) machineFailure("MACHINE_RUNTIME_LIFECYCLE_REQUIRED", "本机 Machine 生命周期迁移失败");
    const configurationRef = record.state.configurationTask && record.state.configurationTask.status !== "retired"
      ? configurationTaskRef(record.state.configurationTask)
      : localRuntimeConfigurationRef(sourceRef);
    const now = this.store.timestamp();
    const totalDeadline = new Date(Date.parse(now) + 24 * 60 * 60 * 1000).toISOString();
    let current = (await this.get(machineId))?.state.runtimeLifecycle;
    if (current && current.kind !== "local" && !["inside", "application_mcp"].includes(current.kind) && current.status !== "retired") {
      machineFailure("MACHINE_RUNTIME_LIFECYCLE_REQUIRED", "本机 Machine 已绑定其他运行能力生命周期");
    }
    // A task may expose an authored local entrypoint and Inside/application MCP
    // at the same time.  Those adapters share the already-ready Machine
    // generation.  The local call receives a non-owning lease so it cannot
    // stop the capability runtime when its one-shot invocation returns.
    if (current && ["inside", "application_mcp"].includes(current.kind) && current.status !== "retired") {
      if (current.status !== "ready") machineFailure("MACHINE_RUNTIME_LIFECYCLE_REQUIRED", "本机 Machine 的共享能力运行时尚未就绪");
      const generation = current.generation;
      return { generation, stop: async () => undefined };
    }
    if (current && current.status !== "retired" && (current.configurationRef !== configurationRef || current.releaseId !== releaseId)) {
      await this.transitionRuntimeLifecycle(machineId, "retire", { reason: "local_source_changed" });
      current = (await this.get(machineId))?.state.runtimeLifecycle;
    }
    if (!current || current.status === "retired") {
      const runtimeId = `local-${digestBytes(canonicalBytes(["mao.machine-local-runtime/1", machineId, configurationRef])).slice(7, 39)}`;
      await this.execute("machine.runtime.create", {
        systemId: unit.businessSystemId,
        machineId,
        runtimeId,
        kind: "local",
        context: `business:${unit.businessSystemId}`,
        totalDeadline,
        configurationRef,
        ...(releaseId && { releaseId }),
      }, supervisor);
    }
    current = (await this.get(machineId))?.state.runtimeLifecycle;
    if (!current || current.kind !== "local") machineFailure("MACHINE_RUNTIME_LIFECYCLE_REQUIRED", "本机 Machine 生命周期迁移失败");
    if (current.status === "ready" || current.status === "degraded" || current.status === "blocked") {
      await this.transitionRuntimeLifecycle(machineId, "stop");
      current = (await this.get(machineId))?.state.runtimeLifecycle;
    } else if (current.status === "starting") {
      await this.transitionRuntimeLifecycle(machineId, "degrade", { reason: "local_runtime_recovered" });
      await this.transitionRuntimeLifecycle(machineId, "stop");
      current = (await this.get(machineId))?.state.runtimeLifecycle;
    }
    if (current?.status === "stopping") {
      await this.transitionRuntimeLifecycle(machineId, "stopped");
      current = (await this.get(machineId))?.state.runtimeLifecycle;
    }
    if (current?.status === "declared" || current?.status === "stopped") {
      await this.transitionRuntimeLifecycle(machineId, "start");
    }
    current = (await this.get(machineId))?.state.runtimeLifecycle;
    if (!current || current.kind !== "local" || current.status !== "starting") {
      machineFailure("MACHINE_RUNTIME_LIFECYCLE_REQUIRED", "本机 Machine 无法进入启动状态");
    }
    await this.transitionRuntimeLifecycle(machineId, "ready", { configurationRef, releaseId });
    const generation = ((await this.get(machineId))?.state.runtimeLifecycle?.generation ?? current.generation);
    let released = false;
    return {
      generation,
      stop: async () => {
        if (released) return;
        released = true;
        const latest = (await this.get(machineId))?.state.runtimeLifecycle;
        if (!latest || latest.kind !== "local" || latest.generation !== generation) return;
        if (["ready", "degraded", "blocked", "starting"].includes(latest.status)) {
          if (latest.status === "starting") await this.transitionRuntimeLifecycle(machineId, "degrade", { reason: "local_runtime_released" });
          await this.transitionRuntimeLifecycle(machineId, "stop");
        }
        const stopped = (await this.get(machineId))?.state.runtimeLifecycle;
        if (stopped?.kind === "local" && stopped.generation === generation && stopped.status === "stopping") {
          await this.transitionRuntimeLifecycle(machineId, "stopped");
        }
      },
    };
  }

  /** Acquire the durable lifecycle for a non-Web Machine capability.  Inside
   * and application adapters must not silently run when the Machine has no
   * lifecycle row or when another capability owns the active generation. */
  async acquireCapabilityRuntime(machineId: string, kind: MachineCapabilityKind, releaseId?: string, configurationRefOverride?: string): Promise<{
    generation: number;
    configurationRef: string;
    ready: () => Promise<void>;
    stop: () => Promise<void>;
  }> {
    if (kind === "local" || kind === "web" || kind === "desktop") {
      machineFailure("MACHINE_RUNTIME_LIFECYCLE_REQUIRED", "该能力必须使用专用 Machine 运行时入口");
    }
    const unit = await this.store.getBusinessUnit(machineId);
    if (!unit || unit.kind !== "machine" || unit.status === "archived") {
      machineFailure("MACHINE_RUNTIME_LIFECYCLE_REQUIRED", "Machine 未登记生命周期记录");
    }
    const supervisor: MachineActor = { role: "foreman", id: "machine-supervisor", businessSystemId: unit.businessSystemId, projectId: unit.projectId };
    let record = await this.get(machineId);
    if (!record) {
      if (!authoredMachineDefinition(unit)) machineFailure("MACHINE_RUNTIME_LIFECYCLE_REQUIRED", "Machine 缺少可信 authoredMachineDefinition");
      await this.execute("machine.dev.create", { systemId: unit.businessSystemId, machineId, name: unit.name }, supervisor);
      record = await this.get(machineId);
    }
    if (!record) machineFailure("MACHINE_RUNTIME_LIFECYCLE_REQUIRED", "Machine 生命周期迁移失败");
    const configurationRef = configurationRefOverride ?? (record.state.configurationTask && record.state.configurationTask.status !== "retired"
      ? configurationTaskRef(record.state.configurationTask)
      : capabilityRuntimeConfigurationRef(machineId, kind));
    let current = (await this.get(machineId))?.state.runtimeLifecycle;
    if (current && current.kind !== kind && current.status !== "retired") {
      machineFailure("MACHINE_RUNTIME_LIFECYCLE_REQUIRED", `Machine 已绑定 ${current.kind} 运行能力生命周期`);
    }
    if (current && current.status !== "retired" && (current.configurationRef !== configurationRef || current.releaseId !== releaseId)) {
      await this.transitionRuntimeLifecycle(machineId, "retire", { reason: `${kind}_source_changed` });
      current = (await this.get(machineId))?.state.runtimeLifecycle;
    }
    if (!current || current.status === "retired") {
      const runtimeId = `${kind}-${digestBytes(canonicalBytes(["mao.machine-capability-runtime/1", machineId, kind, configurationRef])).slice(7, 39)}`;
      await this.execute("machine.runtime.create", {
        systemId: unit.businessSystemId, machineId, runtimeId, kind,
        context: `business:${unit.businessSystemId}`, totalDeadline: new Date(Date.parse(this.store.timestamp()) + 24 * 60 * 60 * 1000).toISOString(),
        configurationRef, ...(releaseId && { releaseId }),
      }, supervisor);
    }
    current = (await this.get(machineId))?.state.runtimeLifecycle;
    if (!current || current.kind !== kind) machineFailure("MACHINE_RUNTIME_LIFECYCLE_REQUIRED", "Machine 能力生命周期迁移失败");
    if (["ready", "degraded", "blocked"].includes(current.status)) {
      await this.transitionRuntimeLifecycle(machineId, "stop");
      current = (await this.get(machineId))?.state.runtimeLifecycle;
    } else if (current.status === "starting") {
      await this.transitionRuntimeLifecycle(machineId, "degrade", { reason: `${kind}_runtime_recovered` });
      await this.transitionRuntimeLifecycle(machineId, "stop");
      current = (await this.get(machineId))?.state.runtimeLifecycle;
    }
    if (current?.status === "stopping") {
      await this.transitionRuntimeLifecycle(machineId, "stopped");
      current = (await this.get(machineId))?.state.runtimeLifecycle;
    }
    if (current?.status === "declared" || current?.status === "stopped") await this.transitionRuntimeLifecycle(machineId, "start");
    current = (await this.get(machineId))?.state.runtimeLifecycle;
    if (!current || current.kind !== kind || current.status !== "starting") machineFailure("MACHINE_RUNTIME_LIFECYCLE_REQUIRED", "Machine 能力无法进入启动状态");
    const generation = current.generation;
    let ready = false, released = false;
    return {
      generation, configurationRef,
      ready: async () => {
        if (released || ready) return;
        const latest = (await this.get(machineId))?.state.runtimeLifecycle;
        if (!latest || latest.kind !== kind || latest.generation !== generation || latest.status !== "starting") {
          machineFailure("MACHINE_DEVELOPMENT_CONFLICT", "Machine 能力启动代次已失效");
        }
        await this.transitionRuntimeLifecycle(machineId, "ready", { configurationRef, releaseId });
        ready = true;
      },
      stop: async () => {
        if (released) return;
        released = true;
        const latest = (await this.get(machineId))?.state.runtimeLifecycle;
        if (!latest || latest.kind !== kind || latest.generation !== generation) return;
        if (["ready", "degraded", "blocked", "starting"].includes(latest.status)) {
          if (latest.status === "starting") await this.transitionRuntimeLifecycle(machineId, "degrade", { reason: `${kind}_runtime_released` });
          await this.transitionRuntimeLifecycle(machineId, "stop");
        }
        const stopped = (await this.get(machineId))?.state.runtimeLifecycle;
        if (stopped?.kind === kind && stopped.generation === generation && stopped.status === "stopping") {
          await this.transitionRuntimeLifecycle(machineId, "stopped");
        }
      },
    };
  }

  async list(systemId?: string) {
    const sql = `SELECT m.* FROM machine_development m JOIN business_units u ON u.id=m.machine_id
      JOIN business_systems s ON s.id=m.business_system_id
      WHERE s.status='active' AND u.status<>'archived'${systemId ? " AND m.business_system_id=?" : ""} ORDER BY m.machine_id`;
    const rows = await this.store.db.query<Row>(sql).all(...(systemId ? [systemId] : []));
    const records = await Promise.all(rows.map(async row => ({ row, unit: await this.store.getBusinessUnit(row.machine_id) })));
    return records.flatMap(({ row, unit }) => unit?.kind === "machine" ? [this.decode(row, unit)] : []);
  }

  private async checkActor(actor: MachineActor, systemId: string, projectId?: string) {
    if (!machineIdentifier(actor.id) || actor.businessSystemId && actor.businessSystemId !== systemId
      || actor.projectId && actor.projectId !== projectId || actor.active && !await actor.active()) {
      machineFailure("MACHINE_DEVELOPMENT_FORBIDDEN", "当前身份无法访问该 Machine 的开发操作");
    }
    if ((await this.store.getBusinessSystem(systemId))?.status !== "active") {
      machineFailure("MACHINE_DEVELOPMENT_UNAVAILABLE", "当前业务系统不可用");
    }
  }

  private async checkOperator(id: string, systemId: string, projectId?: string) {
    const unit = await this.store.getBusinessUnit(id);
    if (!unit || !isDeveloperOperator(unit) || unit.status === "archived" || unit.businessSystemId !== systemId
      || unit.projectId && unit.projectId !== projectId) machineFailure("MACHINE_DEVELOPMENT_FORBIDDEN", "Operator 不在当前 Machine 的业务范围内");
  }

  private async guard() {
    const ledger=await this.options.authority?.();
    if (ledger && !(await ledger.status()).writer) machineFailure("MANAGEMENT_FENCED","管理写入已冻结");
    return ledger;
  }

  private async commitState(machineId:string, expectedRevision:number, state:MachineDevelopmentState, actor:MachineActor,
    mutate:(db:Store["db"]|AsyncStateDatabase)=>Promise<number>) {
    const ledger=await this.guard();
    if(!ledger)return mutate(this.store.db);
    const requestId=randomUuid();
    const receipt=await ledger.run({scope:"machine:"+digestBytes(new TextEncoder().encode(machineId)),actor:actor.id,requestId,operation:"machine.development",
      input:{machineId,expectedRevision,stateDigest:digestBytes(new TextEncoder().encode(JSON.stringify(state)))}},async({db})=>{
        const changes=await mutate(db);
        return {result:{changes},evidence:{machineId,expectedRevision,role:actor.role}};
      });
    return receipt.result.changes;
  }

  private async update(machineId: string, row: Row, state: MachineDevelopmentState, actor: MachineActor, projectId?: string) {
    await this.checkActor(actor, row.business_system_id, projectId);
    const changes = await this.commitState(machineId,row.revision,state,actor,async db=>{
      const statement = db.query(`UPDATE machine_development SET state=?,revision=revision+1 WHERE machine_id=? AND revision=?
        AND EXISTS (SELECT 1 FROM business_units u JOIN business_systems s ON s.id=u.business_system_id
          WHERE u.id=? AND u.kind='machine' AND u.status<>'archived' AND s.status='active')`);
      const result = await statement.run(JSON.stringify(state), machineId, row.revision, machineId);
      return result.changes??0;
    });
    if (!changes) machineFailure("MACHINE_DEVELOPMENT_CONFLICT", "Machine 配置已发生变化，请读取最新状态后重试");
  }

  private async create(args: Record<string, unknown>, actor: MachineActor, systemId: string) {
    const existingId = args.machineId;
    const existing = machineIdentifier(existingId) ? await this.store.getBusinessUnit(existingId) : undefined;
    if (existingId !== undefined && (!existing || existing.kind !== "machine" || existing.status === "archived" || Object.hasOwn(existing.metadata, "browserMachine")
      || existing.businessSystemId !== systemId || !authoredMachineDefinition(existing))) {
      machineFailure("MACHINE_DEVELOPMENT_UNAVAILABLE", "现有 Machine 需要有已发布的自编源码");
    }
    const projectId = existing ? existing.projectId : args.projectId ?? actor.projectId;
    if (projectId !== undefined && (!machineIdentifier(projectId) || (await this.store.getProject(projectId))?.businessSystemId !== systemId)) {
      machineFailure("MACHINE_DEVELOPMENT_UNAVAILABLE", "Machine 项目不在当前业务范围内");
    }
    await this.checkActor(actor, systemId, projectId);
    if (actor.role === "operator") {
      await this.checkOperator(actor.id, systemId, projectId);
      if (existing) machineFailure("MACHINE_DEVELOPMENT_FORBIDDEN", "已有自编 Machine 由厂长初始化 Git 仓库后方可分配开发权限");
    }
    const name = existing?.name ?? detail(args.name, 160, "需要填写 Machine 名称");
    if (existing && await this.row(existing.id)) return this.get(existing.id);
    const machineId = existing?.id ?? `machine-${randomUuid()}`;
    const git = new MachineGit(this.options.root, machineId, this.options.blob, false);
    const state: MachineDevelopmentState = { editors: actor.role === "operator" ? [actor.id] : [], releases: [], decisions: [] };
    await git.openVersions(state,true);
    const definition = existing && authoredMachineDefinition(existing);
    if (definition && !await git.head()) {
      const imported = await git.commitArchive(definition.sourceRef, "main", null, "Import authored Machine source", actor.id);
      state.authoredBaseline = { sourceRef: definition.sourceRef, root: imported.rootTreeDigest };
    }
    await git.seal(state);
    await this.checkActor(actor, systemId, projectId);
    if (!existing) await this.store.createBusinessUnit({ id: machineId, businessSystemId: systemId, projectId, kind: "machine",
      name, status: "ready", metadata: { webMachine: true } });
    const command = this.store.db.dialect === "mysql" ? "INSERT IGNORE INTO" : "INSERT INTO";
    const conflict = this.store.db.dialect === "mysql" ? "" : " ON CONFLICT(machine_id) DO NOTHING";
    const inserted = await this.commitState(machineId,0,state,actor,async db=>(await db.query(`${command} machine_development(machine_id,business_system_id,revision,state) VALUES (?,?,1,?)${conflict}`)
      .run(machineId, systemId, JSON.stringify(state))).changes??0);
    if (inserted) await git.project(async()=>Number((await this.row(machineId))?.revision)===1);
    return this.get(machineId);
  }

  private async saveVersions(git: MachineGit, record: MachineDevelopmentRecord, row: Row, actor: MachineActor) {
    await git.seal(record.state);
    await this.update(record.machineId, row, record.state, actor, record.projectId);
    await git.project(async()=>Number((await this.row(record.machineId))?.revision)===Number(row.revision)+1);
  }

  /** Import legacy bare repositories during maintenance without changing their Git IDs. */
  async migrateVersions(machineId: string, actor: MachineActor) {
    this.requireForeman(actor);
    const row = await this.row(machineId);
    const unit = row && await this.store.getBusinessUnit(machineId);
    if (!row || !unit || unit.kind !== "machine") machineFailure("MACHINE_DEVELOPMENT_UNAVAILABLE", "Machine 不存在");
    await this.checkActor(actor, unit.businessSystemId, unit.projectId);
    const record = this.decode(row, unit);
    const git = new MachineGit(this.options.root, machineId, this.options.blob, false);
    await git.openVersions(record.state);
    if (record.state.versions) {
      await this.guard();
      await git.rebuildProjection(async()=>Number((await this.row(machineId))?.revision)===Number(row.revision));
      return record;
    }
    for (const release of [...record.state.releases, record.state.restored, ...record.state.privateRevisions ?? []]) {
      if (release) await git.resolve(release.commit);
    }
    await this.saveVersions(git, record, row, actor);
    return record;
  }

  async execute(op: string, args: Record<string, unknown>, actor: MachineActor, workspace?: MachineWorkspace): Promise<unknown> {
    if (!machineDevelopmentOperations.has(op)) machineFailure("MACHINE_DEVELOPMENT_INVALID", "Machine 开发操作无效");
    if(optionsWrite.includes(op))await this.guard();
    const systemId = args.systemId ?? actor.businessSystemId;
    if (!machineIdentifier(systemId)) machineFailure("MACHINE_DEVELOPMENT_INVALID", "需要指定业务系统");
    if (actor.role === "viewer" && !["machine.dev.list", "machine.dev.status", "machine.lifecycle.inspect"].includes(op)) {
      machineFailure("MACHINE_DEVELOPMENT_FORBIDDEN", "当前身份不能操作 Git 或上线审批");
    }
    if (op === "machine.dev.create") return this.create(args, actor, systemId);
    if (op === "machine.dev.list") {
      await this.checkActor(actor, systemId, actor.projectId);
      return { items: (await this.list(systemId)).filter(record => (!actor.projectId || record.projectId === actor.projectId)
        && (actor.role !== "operator" || canDevelop(actor, record.state))) };
    }
    const machineId = args.machineId;
    if (!machineIdentifier(machineId)) machineFailure("MACHINE_DEVELOPMENT_INVALID", "需要指定 Machine ID");
    const unit = await this.store.getBusinessUnit(machineId);
    const row = await this.row(machineId);
    if (!row || unit?.kind !== "machine" || unit.status === "archived" || unit.businessSystemId !== systemId) {
      machineFailure("MACHINE_DEVELOPMENT_UNAVAILABLE", "目标 Machine 不在当前业务范围内");
    }
    await this.checkActor(actor, systemId, unit.projectId);
    const record = this.decode(row, unit);
    const state = record.state;
    if (actor.role === "operator") {
      await this.checkOperator(actor.id, systemId, unit.projectId);
      if (!canDevelop(actor, state)) machineFailure("MACHINE_DEVELOPMENT_FORBIDDEN", "该 Machine 尚未授予当前 Operator 开发权限");
    }
    if (op === "machine.dev.status") return record;
    if (op === "machine.lifecycle.inspect") {
      const task = state.configurationTask;
      return { machineId,
        task: task && { ...task, ref: configurationTaskRef(task) },
        history: (state.configurationHistory ?? []).map(item => ({ ...item, ref: configurationTaskRef(item) })),
      };
    }
    if (op === "machine.runtime.inspect") {
      const runtime = state.runtimeLifecycle;
      return { machineId,
        runtime: runtime && { ...runtime, ref: machineRuntimeLifecycleRef(runtime) },
        history: (state.runtimeLifecycleHistory ?? []).map(item => ({ ...item, ref: machineRuntimeLifecycleRef(item) })),
      };
    }
    if (op === "machine.runtime.create") {
      if (state.runtimeLifecycle && state.runtimeLifecycle.status !== "retired") {
        machineFailure("MACHINE_CONFIGURATION_CONFLICT", "当前 Machine 已有未退役的运行生命周期");
      }
      if (state.runtimeLifecycle) state.runtimeLifecycleHistory = [...(state.runtimeLifecycleHistory ?? []), state.runtimeLifecycle].slice(-64);
      const kind = args.kind;
      if (!["web", "desktop", "inside", "application_mcp", "native_app", "local"].includes(kind as string)) {
        machineFailure("MACHINE_CONFIGURATION_INVALID", "运行能力类型无效");
      }
      const activeConfigurationTask = state.configurationTask && state.configurationTask.status !== "retired"
        ? state.configurationTask : undefined;
      const configurationRef = args.configurationRef === undefined
        ? activeConfigurationTask && configurationTaskRef(activeConfigurationTask)
        : detail(args.configurationRef, 192, "配置引用无效");
      if (activeConfigurationTask && configurationRef !== configurationTaskRef(activeConfigurationTask)) {
        machineFailure("MACHINE_CONFIGURATION_CONFLICT", "运行生命周期必须绑定当前配置任务");
      }
      const runtime = createMachineRuntimeLifecycle({
        id: detail(args.runtimeId ?? args.id, 192, "需要运行生命周期编号"), machineId, kind: kind as MachineCapabilityKind,
        owner: lifecycleContext(actor, args.context, machineId), now: this.store.timestamp(),
        totalDeadline: detail(args.totalDeadline, 64, "需要运行生命周期截止时间"),
        configurationRef,
        releaseId: args.releaseId === undefined ? undefined : detail(args.releaseId, 192, "发布编号无效"),
      });
      state.runtimeLifecycle = runtime;
      await this.update(machineId, row, state, actor, unit.projectId);
      return { machineId, runtime: { ...runtime, ref: machineRuntimeLifecycleRef(runtime) } };
    }
    if (op === "machine.runtime.transition") {
      const runtime = state.runtimeLifecycle;
      if (!runtime) machineFailure("MACHINE_CONFIGURATION_UNAVAILABLE", "当前 Machine 没有运行生命周期");
      const type = args.type;
      if (!["start", "ready", "degrade", "block", "stop", "stopped", "retire", "handoff"].includes(type as string)) {
        machineFailure("MACHINE_CONFIGURATION_INVALID", "运行生命周期事件无效");
      }
      const event: MachineRuntimeLifecycleEvent = {
        type: type as MachineRuntimeLifecycleEvent["type"], actor: lifecycleContext(actor, runtime.accountableOwner.context, machineId),
        expectedGeneration: Number(args.expectedGeneration), ...(args.at !== undefined && { at: detail(args.at, 64, "事件时间无效") }),
        ...(type === "ready" && { configurationRef: detail(args.configurationRef, 192, "配置引用无效") }),
        ...(type === "ready" && args.releaseId !== undefined && { releaseId: detail(args.releaseId, 192, "发布编号无效") }),
        ...(type === "degrade" && { reason: detail(args.reason, 1500, "需要降级原因") }),
        ...(type === "block" && { incidentId: detail(args.incidentId, 192, "需要故障编号"), reason: detail(args.reason, 1500, "需要阻塞原因") }),
        ...(type === "handoff" && { target: lifecycleContext({ role: "foreman", id: detail(args.targetActor, 192, "需要接手 Foreman 编号") }, args.targetContext ?? `business:${systemId}`, machineId), reason: detail(args.reason, 1500, "需要交接原因") }),
      } as MachineRuntimeLifecycleEvent;
      if (event.type === "ready" && runtime.configurationRef && event.configurationRef !== runtime.configurationRef) {
        machineFailure("MACHINE_CONFIGURATION_CONFLICT", "运行就绪引用必须匹配运行生命周期配置引用");
      }
      const next = transitionMachineRuntimeLifecycle(runtime, event);
      state.runtimeLifecycle = next;
      await this.update(machineId, row, state, actor, unit.projectId);
      return { machineId, runtime: { ...next, ref: machineRuntimeLifecycleRef(next) } };
    }
    if (op === "machine.lifecycle.create") {
      if (state.configurationTask && state.configurationTask.status !== "retired") {
        machineFailure("MACHINE_CONFIGURATION_CONFLICT", "当前 Machine 已有未结束的配置任务");
      }
      if (state.configurationTask) {
        state.configurationHistory = [...(state.configurationHistory ?? []), state.configurationTask].slice(-64);
      }
      const taskId = detail(args.taskId ?? args.id, 192, "需要配置任务编号");
      const context = lifecycleContext(actor, args.context, machineId);
      const task = createConfigurationTask({
        id: taskId,
        machineId,
        mode: args.mode === undefined ? undefined : args.mode as "default" | "custom",
        owner: context,
        now: this.store.timestamp(),
        claimBy: detail(args.claimBy, 64, "需要领取截止时间"),
        progressBy: detail(args.progressBy, 64, "需要进展截止时间"),
        totalDeadline: detail(args.totalDeadline, 64, "需要总截止时间"),
        incidentId: args.incidentId === undefined ? undefined : detail(args.incidentId, 192, "故障编号无效"),
        evidence: args.evidence as Record<string, unknown>[] | undefined,
      });
      state.configurationTask = task;
      await this.update(machineId, row, state, actor, unit.projectId);
      return { machineId, task: { ...task, ref: configurationTaskRef(task) } };
    }
    if (op === "machine.lifecycle.transition") {
      const task = state.configurationTask;
      if (!task) machineFailure("MACHINE_CONFIGURATION_UNAVAILABLE", "当前 Machine 没有配置任务");
      const type = args.type;
      if (!["start", "begin_testing", "approve", "publish", "fail", "reconfigure", "retire", "handoff"].includes(type as string)) {
        machineFailure("MACHINE_CONFIGURATION_INVALID", "配置任务事件无效");
      }
      const event: ConfigurationTaskEvent = {
        type: type as ConfigurationTaskEvent["type"],
        actor: lifecycleContext(actor, task.accountableOwner.context, machineId),
        ...(args.at !== undefined && { at: detail(args.at, 64, "事件时间无效") }),
        ...(type === "approve" && { revision: detail(args.revision, 192, "需要配置修订编号") }),
        ...(type === "publish" && { releaseId: detail(args.releaseId, 192, "需要发布编号") }),
        ...(type === "fail" && { reason: detail(args.reason, 1500, "需要失败原因") }),
        ...(type === "reconfigure" && { reason: detail(args.reason, 1500, "需要重新配置原因") }),
        ...(type === "retire" && args.reason !== undefined && { reason: detail(args.reason, 1500, "需要退役原因") }),
        ...(type === "handoff" && {
          target: lifecycleContext({ role: "foreman", id: detail(args.targetActor, 192, "需要接手 Foreman 编号") },
            args.targetContext ?? `business:${systemId}`, machineId),
          reason: detail(args.reason, 1500, "需要交接原因"),
        }),
      } as ConfigurationTaskEvent;
      if (event.type === "handoff" && event.target.context !== `business:${systemId}`
        && !event.target.context.startsWith(`business:${systemId}:`)) {
        machineFailure("MACHINE_CONFIGURATION_FORBIDDEN", "配置任务只能交给同一业务的 Foreman");
      }
      const next = transitionConfigurationTask(task, event);
      state.configurationTask = next;
      await this.update(machineId, row, state, actor, unit.projectId);
      return { machineId, task: { ...next, ref: configurationTaskRef(next) } };
    }
    if (op.startsWith("machine.instance.")) {
      this.requireForeman(actor);
      if (!this.options.instance || !state.approval || !state.active)
        machineFailure("MACHINE_RUNTIME_UNAVAILABLE","需要已批准且已发布的 Web Machine");
      if (op==="machine.instance.inspect") return this.options.instance(record,false);
      const command=op.slice("machine.instance.".length);
      const {requestId,expectedGeneration}=args;
      if (!machineIdentifier(requestId) || !machineIdentifier(expectedGeneration) ||
          (command!=="stop" && command!=="start" && command!=="restart"))
        machineFailure("MACHINE_DEVELOPMENT_INVALID","需要请求编号和核对过的实例代次");
      const prior=state.webIntent;
      if (prior?.requestId===requestId) {
        if (prior.command!==command || prior.previous!==expectedGeneration)
          machineFailure("MACHINE_DEVELOPMENT_CONFLICT","该请求编号已用于其他实例操作");
        return this.options.instance(record,false);
      }
      if (expectedGeneration!==(prior?.generation??state.active.id))
        machineFailure("MACHINE_DEVELOPMENT_CONFLICT","实例已变更，请重新读取当前代次");
      const desired=command==="stop"?"stopped":"running";
      if (command!=="restart" && (prior?.desired??"running")===desired) return this.options.instance(record,false);
      state.webIntent={command,requestId,desired,previous:expectedGeneration,generation:randomUuid(),
        author:actor.id,requestedAt:this.store.timestamp()};
      await this.update(machineId,row,state,actor,unit.projectId);
      return this.options.instance(record,true);
    }
    if (op === "machine.dev.invite") {
      this.requireForeman(actor);
      const id = args.operatorId;
      if (!machineIdentifier(id)) machineFailure("MACHINE_DEVELOPMENT_INVALID", "需要指定 Operator ID");
      await this.checkOperator(id, systemId, unit.projectId);
      state.editors = [...new Set([...state.editors, id])];
      await this.update(machineId, row, state, actor, unit.projectId);
      return record;
    }
    if (op === "machine.dev.request") {
      if (state.pending && actor.role === "operator" && state.pending.requestedBy !== actor.id) {
        machineFailure("MACHINE_DEVELOPMENT_CONFLICT", "已有其他开发者提交的上线申请");
      }
      const scope = parseMachineScope(args.scope);
      for (const id of scope.publishers) await this.checkOperator(id, systemId, unit.projectId);
      const request = { id: `mr-${randomUuid()}`, scope, requestedBy: actor.id, requestedAt: this.store.timestamp(),
        reason: detail(args.reason, 1500, "需要填写上线申请原因") };
      state.pending = request;
      await this.update(machineId, row, state, actor, unit.projectId);
      if (actor.role === "operator") await this.options.notifyForeman?.(record, request, actor);
      return record;
    }
    if (op === "machine.dev.decide") return this.decide(record, row, args, actor);
    if (op.startsWith("machine.policy.")) this.requireForeman(actor);
    const git = new MachineGit(this.options.root, machineId, this.options.blob, false);
    await git.openVersions(state);
    if (op.startsWith("machine.policy.")) return this.policy(git,record,row,op,args,actor);
    if (op === "machine.dev.publish" || op === "machine.dev.rollback") return this.release(git, record, row, op, args, actor);
    const branch = args.branch ?? "main";
    if (op === "machine.dev.branch") {
      if (actor.role === "operator" && (branch === "main" || String(branch).startsWith("operator-"))) {
        machineFailure("MACHINE_DEVELOPMENT_FORBIDDEN", "不能替换共享分支或其他开发者的草稿");
      }
      const result = await git.branch(branch, args.from ?? "main");
      await this.saveVersions(git, record, row, actor);
      return result;
    }
    if (op === "machine.dev.history") {
      const ref = args.ref;
      return { branches: await git.listBranches(), commits: ref ? await git.history(ref, 50) : await git.head() ? await git.history("main", 50) : [] };
    }
    if (op === "machine.dev.diff") return git.diff(args.from, args.to);
    if (!workspace) machineFailure("MACHINE_GIT_WORKSPACE", "该操作需要当前 Agent 的工作区");
    if (op === "machine.dev.checkout") return git.checkout(args.ref ?? branch, workspace, args.workspaceDir, pathList(args.paths));
    try {
      const workspaceDir = detail(args.workspaceDir, 4096, "需要工作区目录");
      const message = detail(args.message, 1000, "需要提交说明", true);
      const expectedHead = args.expectedHead === null || args.expectedHead === undefined ? null : await git.resolve(args.expectedHead);
      let commitBranch = typeof branch === "string" ? branch : "main";
      let sharedBase = expectedHead;
      if (actor.role === "operator") {
        const shared = await git.head("main");
        const own = "operator-" + digestBytes(new TextEncoder().encode(actor.id)).slice(7, 39);
        if (commitBranch === "main") commitBranch = own;
        if (commitBranch.startsWith("operator-") && commitBranch !== own) {
          machineFailure("MACHINE_DEVELOPMENT_FORBIDDEN", "不能修改其他开发者的草稿");
        }
        const existingDraft = await git.head(commitBranch);
        const prior = state.draftBases?.["refs/heads/" + commitBranch];
        sharedBase = prior && prior.head === existingDraft && existingDraft !== shared ? prior.sharedBase : existingDraft ?? shared;
        // A fresh draft always starts at the authoritative head. A stale parent is retained as a conflict candidate.
        if (!existingDraft && shared) await git.branch(commitBranch, shared);
      }
      const committed = await git.commit(workspace, workspaceDir, commitBranch, expectedHead,
        message, actor.id, async () => {
          const current = await this.get(machineId);
          if (!current || !canDevelop(actor, current.state)) machineFailure("MACHINE_DEVELOPMENT_FORBIDDEN", "开发授权已失效");
          await this.checkActor(actor, systemId, unit.projectId);
        }, pathList(args.deletedPaths),pathList(args.changedPaths));
      const save = async () => {
        try { await this.saveVersions(git, record, row, actor); }
        catch (error) {
          if (!(error instanceof FactoryError) || error.code !== "MACHINE_DEVELOPMENT_CONFLICT") throw error;
          // A parallel SQL writer won. Preserve only the candidate on top of the new object index.
          for (let retry = 0; retry < 8; retry++) {
            const latest = await this.row(machineId);
            if (!latest) throw error;
            const other = this.decode(latest, unit);
            if (!canDevelop(actor, other.state)) machineFailure("MACHINE_DEVELOPMENT_FORBIDDEN", "开发授权已失效");
            if (actor.role === "operator") await this.checkOperator(actor.id, systemId, unit.projectId);
            const head = await git.retainDraft(other.state, committed.commit, commitBranch);
            try {
              await this.update(machineId, latest, other.state, actor, unit.projectId);
              return { ...committed, status: "conflict", head };
            } catch (cause) {
              if (!(cause instanceof FactoryError) || cause.code !== "MACHINE_DEVELOPMENT_CONFLICT") throw cause;
            }
          }
          throw error;
        }
      };
      if (committed.status !== "committed") return (await save()) ?? committed;
      const { changedPaths, rootTreeDigest } = committed;
      const sourceRef = "cas://" + rootTreeDigest;
      const files = await resourceTreeIndex(this.options.blob, rootTreeDigest);
      const runtime = await this.treeManifest(rootTreeDigest, files);
      const ownershipDigest = machineOwnershipDigest(runtime);
      if (actor.role !== "operator") return (await save()) ?? { ...committed, private: false, changedPaths, ownershipDigest };
      (state.draftBases ??= {})["refs/heads/" + commitBranch] = { head: committed.commit, sharedBase };
      const publishedSourceRef = authoredMachineDefinition(unit)?.sourceRef;
      let ownership = state.active?.runtime ?? runtime;
      if (publishedSourceRef && state.authoredBaseline?.sourceRef !== publishedSourceRef) {
        const bytes = await this.options.blob.get(publishedSourceRef.slice("cas://".length));
        if ("cas://" + digestBytes(bytes) !== publishedSourceRef) machineFailure("MACHINE_REVISION_STALE", "请核对已发布源码并重新检出");
        const published = await readAuthoredProjectSourceArchive(bytes);
        state.authoredBaseline = { sourceRef: publishedSourceRef, root: await writeResourceTree(this.options.blob, published) };
      }
      const baseline = publishedSourceRef ? state.authoredBaseline!.root : sharedBase && await git.sourceTree(sharedBase);
      const published = baseline ? await resourceTreeIndex(this.options.blob, baseline) : new Map();
      if (baseline) ownership = await this.treeManifest(baseline, published);
      const changedFromBaseline = [...new Set([...published.keys(), ...files.keys()])].filter(path =>
        published.get(path)?.digest !== files.get(path)?.digest || published.get(path)?.executable !== files.get(path)?.executable);
      const publishedOwnershipDigest = machineOwnershipDigest(ownership);
      const restricted = changedFromBaseline.filter(path => machinePathOwner(ownership, path, actor.id) !== "operator"
        || machinePathOwner(runtime, path, actor.id) !== "operator");
      if (publishedOwnershipDigest !== ownershipDigest) restricted.push("machine.web.json");
      const createdAt = this.store.timestamp();
      if (restricted.length) {
        const request: MachineCodeChangeRequest = {
          id: `mcr-${randomUuid()}`, requestedBy: actor.id, requestedAt: createdAt, baseCommit: sharedBase,
          targetCommit: committed.commit, changedPaths: [...new Set([...changedPaths,...changedFromBaseline,...restricted])], ownershipDigest, reason: message, status: "pending",
        };
        state.codeChangeRequests = [...(state.codeChangeRequests ?? []), request];
        const conflict = await save();
        if (conflict) return conflict;
        await this.options.notifyForeman?.(record, {
          id: request.id, scope: state.approval?.scope ?? { onManagementPort: false, access: "machine", publishers: [] },
          requestedBy: actor.id, requestedAt: createdAt, reason: `Machine 代码变更申请: ${message}`,
        }, actor);
        return { ...committed, private: false, draft: true, changedPaths, ownershipDigest, changeRequest: request };
      }
      const privateRevision = { id: `mrev-${randomUuid()}`, commit: committed.commit, sourceRef, tree: true, publishedSourceRef,
        publishedReleaseId: state.active?.id ?? null, publishedOwnershipDigest, owner: actor.id, ownershipDigest, createdAt };
      state.privateRevisions = [...(state.privateRevisions ?? []), privateRevision].slice(-128);
      return (await save()) ?? { ...committed, private: true, revisionId: privateRevision.id, changedPaths, ownershipDigest };
    } catch (error) {
      if (error instanceof AuthoredProjectSourceError) machineFailure("MACHINE_GIT_WORKSPACE", error.message);
      throw error;
    }
  }

  private async treeManifest(root: string, files: { has(key: string): boolean }) {
    const raw = files.has("machine.web.json") ? (await readResourceTree(this.options.blob, root, ["machine.web.json"])).get("machine.web.json") : undefined;
    return parseManifest(files, raw);
  }

  private requireForeman(actor: MachineActor) {
    if (actor.role !== "foreman") machineFailure("MACHINE_DEVELOPMENT_FORBIDDEN", "上线授权由该业务的厂长审批");
  }

  private async decide(record: MachineDevelopmentRecord, row: Row, args: Record<string, unknown>, actor: MachineActor) {
    this.requireForeman(actor);
    const state = record.state;
    const decision = args.decision;
    const codeRequestId = args.codeRequestId;
    if (codeRequestId !== undefined) {
      if (typeof codeRequestId !== "string" || (decision !== "approve" && decision !== "reject")) {
        machineFailure("MACHINE_DEVELOPMENT_INVALID", "代码变更审批参数无效");
      }
      const request = state.codeChangeRequests?.find((item) => item.id === codeRequestId && item.status === "pending");
      if (!request) machineFailure("MACHINE_DEVELOPMENT_CONFLICT", "代码变更申请已变化，请读取最新状态");
      const decisionReason = detail(args.reason, 1500, "需要填写审批理由");
      const git = new MachineGit(this.options.root, record.machineId, this.options.blob, false);
      if (decision === "approve") {
        await git.openVersions(state);
        const current = await git.head("main");
        if (current !== request.baseCommit) machineFailure("MACHINE_DEVELOPMENT_CONFLICT", "共享分支已发生变化，请重新提交代码变更申请");
        await git.fastForward("main", request.targetCommit, current);
      }
      const decidedAt = this.store.timestamp();
      state.codeChangeRequests = (state.codeChangeRequests ?? []).map((item) => item.id === codeRequestId
        ? { ...item, status: decision === "approve" ? "approved" : "rejected", decidedBy: actor.id, decidedAt, decisionReason } : item);
      if (decision === "approve") await this.saveVersions(git, record, row, actor);
      else await this.update(record.machineId, row, state, actor, record.projectId);
      return record;
    }
    if (decision !== "approve" && decision !== "reject" && decision !== "revoke") {
      machineFailure("MACHINE_DEVELOPMENT_INVALID", "上线审批决定无效");
    }
    const pending = state.pending;
    const approved = state.approval;
    const targeted = args.requestId === (decision === "revoke" ? approved?.id : pending?.id);
    const request = decision === "revoke" ? approved : pending;
    if (!request || !targeted) machineFailure("MACHINE_DEVELOPMENT_CONFLICT", "上线审批对象已变化，请读取最新申请");
    const audit: MachineDecision = { id: request.id, scope: request.scope, requestedBy: request.requestedBy, requestedAt: request.requestedAt,
      requestReason: decision === "revoke" ? approved!.requestReason : pending!.reason, decidedBy: actor.id, decidedAt: this.store.timestamp(),
      decision, reason: detail(args.reason, 1500, "需要填写审批理由") };
    let prepared: Awaited<ReturnType<NonNullable<typeof this.options.prepareApproval>>> | undefined;
    if (decision === "approve" && this.options.prepareApproval) {
      try { prepared = await this.options.prepareApproval(record, audit); }
      catch (error) {
        state.error = { code: error instanceof FactoryError ? error.code : "MACHINE_RUNTIME_UNAVAILABLE",
          message: error instanceof FactoryError ? error.message : "Machine 入口或运行配置无法应用" };
        await this.update(record.machineId, row, state, actor, record.projectId).catch(() => undefined);
        throw error;
      }
      if (state.active) {
        const current = { ...state.active, scope: audit.scope, approvalId: audit.id };
        state.active = current;
        state.releases = state.releases.map(release => release.id === current.id ? current : release);
      }
    }
    state.decisions.push(audit);
    state.decision = audit;
    if (decision !== "revoke") state.pending = undefined;
    if (decision === "approve") state.approval = audit;
    state.error = undefined;
    if (decision === "revoke") {
      state.approval = undefined;
      state.active = undefined;
      delete state.webIntent;
      delete state.policyDraft;
    }
    try { await this.update(record.machineId, row, state, actor, record.projectId); }
    catch (error) { await prepared?.discard(); throw error; }
    prepared?.activate();
    if (decision === "revoke") await this.options.onChange?.(record.machineId);
    return record;
  }

  private async policy(git:MachineGit,record:MachineDevelopmentRecord,row:Row,op:string,args:Record<string,unknown>,actor:MachineActor) {
    const {state,machineId}=record;
    const draft=state.policyDraft;
    if (op==="machine.policy.publish") {
      if (!draft || args.revision!==draft.lifecycle.revision || args.commit!==draft.commit ||
        draft.approvalId!==state.approval?.id || draft.releaseId!==state.active?.id) {
        machineFailure("MACHINE_DEVELOPMENT_CONFLICT","策略草案、授权或生效版本已改变，请重新核对");
      }
      return this.release(git,record,row,"machine.dev.publish",{commit:draft.commit,lifecycle:draft.lifecycle},actor);
    }
    if (op==="machine.policy.rollback") return this.release(git,record,row,"machine.dev.rollback",args,actor);
    const active=state.active;
    if (op==="machine.policy.explain") {
      const release=args.releaseId===undefined ? active : state.releases.find(item=>item.id===args.releaseId);
      if (!release) machineFailure("MACHINE_DEVELOPMENT_INVALID","找不到已发布的策略");
      return {machineId,releaseId:release.id,commit:release.commit,...webLifecycle(release.runtime,release.lifecycle,true).preview(args.frame)};
    }
    const commit=await git.resolve(args.commit??draft?.commit??"main");
    const runtime=manifestFor(await git.readFiles(commit));
    if (op==="machine.policy.draft" && (!args.commit || args.lifecycle===undefined))
      machineFailure("MACHINE_POLICY_INVALID","请指定草案的代码版本和生命周期");
    const prior=active ?? (state.restored?.commit===commit ? state.restored : undefined);
    const input=args.lifecycle!==undefined ? args.lifecycle : draft && draft.commit===commit ? draft.lifecycle :
      prior?.lifecycle?.mode==="custom" ? prior.lifecycle : undefined;
    if (op==="machine.policy.simulate" && args.frame===undefined) machineFailure("MACHINE_POLICY_INVALID","预演需要阶段与结果");
    const policy=webLifecycle(runtime,input);
    const preview={machineId,commit,...policy.preview(args.frame)};
    if (op==="machine.policy.diff") {
      const current=active && webLifecycle(active.runtime,active.lifecycle,true).preview();
      return {current,proposed:preview,changed:current?.lifecycle.revision!==preview.lifecycle.revision};
    }
    if (op==="machine.policy.draft") {
      state.policyDraft={commit,lifecycle:policy.lifecycle,approvalId:state.approval?.id,releaseId:active?.id,
        author:actor.id,createdAt:this.store.timestamp()};
      await this.update(machineId,row,state,actor,record.projectId);
    }
    return preview;
  }

  private async release(git: MachineGit, record: MachineDevelopmentRecord, row: Row, op: string, args: Record<string, unknown>, actor: MachineActor) {
    const { machineId, businessSystemId, projectId, state } = record;
    const approval = state.approval;
    if (actor.role !== "foreman" || !approval) {
      machineFailure("MACHINE_PUBLISH_APPROVAL", "需要厂长批准对外入口、资源访问和发布者");
    }
    if (!this.options.publish) machineFailure("MACHINE_RUNTIME_UNAVAILABLE", "Machine Web 运行时不可用");
    if (state.configurationTask && !lifecycleReadyForProduction(state.configurationTask)) {
      machineFailure("MACHINE_CONFIGURATION_REQUIRED", "Machine 配置任务尚未完成验收，不能发布");
    }
    if (state.configurationTask && state.configurationTask.machineId !== machineId) {
      machineFailure("MACHINE_CONFIGURATION_INVALID", "配置任务未绑定当前 Machine");
    }
    if (state.webIntent?.desired==="stopped") machineFailure("MACHINE_STOPPED","实例已人工停止，请明确启动后再发布");
    const previous = op === "machine.dev.rollback" ? state.releases.find(item => item.id === args.releaseId) : undefined;
    if (op === "machine.dev.rollback" && !previous) machineFailure("MACHINE_DEVELOPMENT_INVALID", "找不到可回滚的 Machine 版本");
    if (args.scope !== undefined && JSON.stringify(parseMachineScope(args.scope)) !== JSON.stringify(approval.scope)) {
      machineFailure("MACHINE_PUBLISH_APPROVAL", "该入口或资源权限需要重新提交厂长审批");
    }
    const commit = await git.resolve(previous?.commit ?? args.commit ?? "main");
    if (!previous) {
      const requests=(state.codeChangeRequests??[]).filter(request=>request.targetCommit===commit);
      const reviewed=requests.some(request=>request.status==="approved");
      if(requests.length && !reviewed)machineFailure("MACHINE_CODE_APPROVAL","需要厂长先批准该代码变更");
      const main=await git.head();
      const shared=main && await git.hasAncestor(commit,main);
      const privateSource=state.privateRevisions?.find(revision=>revision.commit===commit);
      const permittedPrivate=privateSource && canDevelop({id:privateSource.owner,role:"operator"},state)
        && privateSource.ownershipDigest===privateSource.publishedOwnershipDigest
        && (!state.active || privateSource.ownershipDigest===machineOwnershipDigest(state.active.runtime));
      if(!shared && !permittedPrivate && state.restored?.commit!==commit && !state.releases.some(item=>item.commit===commit)) {
        machineFailure("MACHINE_CODE_APPROVAL","请选择已进入共享历史或已核准的源码");
      }
    }
    const { sourceRef, files } = await git.snapshot(commit);
    const runtime = manifestFor(files);
    const postgres = approval.scope.postgres;
    const priorSchema = postgres && ([...state.releases].reverse().find(release => release.scope.postgres?.resourceId === postgres.resourceId)?.runtime.databaseSchema
      ?? (state.restored?.scope.postgres?.resourceId === postgres.resourceId ? state.restored.runtime.databaseSchema : undefined));
    assertDatabaseCompatibility(priorSchema, runtime.databaseSchema);
    const restored = state.restored;
    if (previous && args.lifecycle!==undefined) machineFailure("MACHINE_POLICY_INVALID","回滚只能使用原发布策略");
    const inherited=previous ?? state.active ?? (restored?.commit===commit ? restored : undefined);
    const pinned=previous!==undefined || args.lifecycle===undefined && inherited?.lifecycle?.mode==="custom";
    const {lifecycle}=webLifecycle(runtime,pinned?inherited?.lifecycle:args.lifecycle,pinned);
    const candidate = { machineId, businessSystemId, projectId, commit, sourceRef, scope: approval.scope, runtime, lifecycle,
      ...(state.configurationTask && { configurationTaskRef: configurationTaskRef(state.configurationTask) }),
      expectedImageDigest: previous?.imageDigest ?? (restored && restored.commit === commit ? restored.imageDigest : undefined) };
    if (op === "machine.dev.publish" && state.configurationTask?.revision !== undefined
      && state.configurationTask.revision !== commit) {
      machineFailure("MACHINE_CONFIGURATION_CONFLICT", "配置任务批准的修订与待发布提交不一致");
    }
    const releaseId = op === "machine.dev.publish" && state.configurationTask?.releaseId
      ? state.configurationTask.releaseId : `release-${randomUuid()}`;
    if (state.releases.some(item => item.id === releaseId)) {
      machineFailure("MACHINE_CONFIGURATION_CONFLICT", "配置任务绑定的发布编号已经存在");
    }
    let prepared: MachinePublishPrepared;
    await this.guard();
    try {
      prepared = await this.options.publish(candidate,async()=>{
        if (actor.active && !await actor.active()) return false;
        await this.guard();
        const current = await this.row(machineId);
        if (!current) return false;
        if (Number(current.revision) === Number(row.revision)) return true;
        // The Web supervisor persists start/ready transitions in the same
        // Machine row while the release is being prepared. Those transitions
        // are fenced independently by runtime generation and must not make an
        // otherwise unchanged publish appear stale.
        if (!state.runtimeLifecycle) return false;
        const stripRuntime = (value: string) => {
          const parsed = JSON.parse(value) as MachineDevelopmentState;
          const { runtimeLifecycle: _runtimeLifecycle, runtimeLifecycleHistory: _runtimeLifecycleHistory, ...rest } = parsed;
          return JSON.stringify(rest);
        };
        return stripRuntime(current.state) === stripRuntime(JSON.stringify(state));
      });
    }
    catch (error) {
      state.error = { code: error instanceof FactoryError ? error.code : "MACHINE_RUNTIME_UNAVAILABLE",
        message: error instanceof FactoryError ? error.message : "Machine 构建或启动失败" };
      await this.update(machineId, row, state, actor, projectId).catch(() => undefined);
      throw error;
    }
    const imageDigest = prepared.imageDigest;
    const release = { machineId, businessSystemId, projectId, commit, sourceRef, scope: approval.scope, runtime, lifecycle, imageDigest,
      ...(candidate.configurationTaskRef && { configurationTaskRef: candidate.configurationTaskRef }),
      id: releaseId, approvalId: approval.id, publishedBy: actor.id, publishedAt: this.store.timestamp() };
    try {
      if (!/^sha256:[0-9a-f]{64}$/.test(imageDigest) || candidate.expectedImageDigest && candidate.expectedImageDigest !== imageDigest) {
        machineFailure("MACHINE_IMAGE_MISMATCH", "候选镜像与期望摘要不符");
      }
      state.active = release;
      delete state.policyDraft;
      delete state.webIntent;
      state.releases.push(release);
      state.error = undefined;
      const latest = await this.get(machineId);
      const latestRow = await this.row(machineId);
      if (latest?.state.runtimeLifecycle) {
        state.runtimeLifecycle = latest.state.runtimeLifecycle;
        state.runtimeLifecycleHistory = latest.state.runtimeLifecycleHistory;
      }
      record.state = state;
      await this.saveVersions(git, record, latestRow ?? row, actor);
    } catch (error) {
      await prepared.discard();
      throw error;
    }
    prepared.activate();
    return record;
  }

  async archive(machineId: string, knownSecrets: readonly string[] = []) {
    const record = await this.get(machineId);
    if (!record) return;
    const git = new MachineGit(this.options.root, machineId, this.options.blob, false);
    await git.openVersions(record.state);
    const published=[...record.state.releases,record.state.active,record.state.restored].flatMap(release=>release?[release.commit]:[]);
    const gitBundleRef = await git.bundle(knownSecrets,published);
    const active = record.state.active ?? record.state.restored;
    const restored = active && { id: active.id, machineId, businessSystemId: active.businessSystemId,
      projectId: active.projectId, scope: { ...active.scope, publishers: [] }, runtime: active.runtime,
      ...(active.lifecycle && {lifecycle:active.lifecycle}),
      commit: active.commit, sourceRef: active.sourceRef, imageDigest: active.imageDigest };
    return gitBundleRef ? { gitBundleRef, restored } : undefined;
  }
}

function canDevelop(actor: MachineActor, state: MachineDevelopmentState) {
  return actor.role !== "operator" || state.editors.includes(actor.id) || state.approval?.scope.publishers.includes(actor.id) === true;
}

function lifecycleContext(actor: Pick<MachineActor, "role" | "id">, value: unknown, machineId: string): LifecycleOwner {
  if (actor.role !== "operator" && actor.role !== "foreman" || !machineIdentifier(actor.id)) {
    machineFailure("MACHINE_CONFIGURATION_FORBIDDEN", "当前身份不能负责配置任务");
  }
  const context = value === undefined ? `machine:${machineId}` : detail(value, 192, "配置上下文无效");
  if (!machineIdentifier(context)) machineFailure("MACHINE_CONFIGURATION_INVALID", "配置上下文无效");
  return { role: actor.role, actor: actor.id, context };
}

function localRuntimeConfigurationRef(sourceRef: string): string {
  const raw = sourceRef.startsWith("cas://") ? sourceRef.slice(6) : sourceRef;
  return /^sha256:[0-9a-f]{64}$/.test(raw)
    ? raw
    : digestBytes(canonicalBytes(["mao.machine-local-configuration/1", sourceRef]));
}

function capabilityRuntimeConfigurationRef(machineId: string, kind: MachineCapabilityKind): string {
  return digestBytes(canonicalBytes(["mao.machine-capability-configuration/1", machineId, kind]));
}

function detail(value: unknown, max: number, error: string, multiline = false) {
  if (typeof value !== "string" || !value.trim() || value.length > max || (multiline ? /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/ : /[\x00-\x1f\x7f]/).test(value)) {
    machineFailure("MACHINE_DEVELOPMENT_INVALID", error);
  }
  return value.trim();
}

function pathList(value: unknown): string[] | undefined {
  if (value === undefined) return;
  if (!Array.isArray(value) || !value.every(path => typeof path === "string")) machineFailure("MACHINE_GIT_WORKSPACE", "请指定文件路径数组");
  try { for (const path of value) validateFileNames([path]); }
  catch { machineFailure("MACHINE_GIT_WORKSPACE", "文件路径无效"); }
  return value;
}

export function manifestFor(files: ReadonlyMap<string, Uint8Array>) {
  return parseManifest(files, files.get("machine.web.json"));
}

export function parseManifest(files: { has(key: string): boolean }, raw?: Uint8Array) {
  let value: unknown = { internalPort: 3000, entrypoint: "main.ts", ...(files.has("Containerfile") && { containerfile: "Containerfile", entrypoint: undefined }) };
  if (raw) {
    try { value = JSON.parse(new TextDecoder().decode(raw)); }
    catch { machineFailure("MACHINE_MANIFEST_INVALID", "machine.web.json 需要有效的 JSON"); }
  }
  const runtime = parseMachineManifest(value);
  if (runtime.containerfile && !files.has(runtime.containerfile) || runtime.entrypoint && !files.has(runtime.entrypoint)) {
    machineFailure("MACHINE_MANIFEST_INVALID", "Git 提交缺少配置使用的 Containerfile 或 Bun 入口");
  }
  return runtime;
}

export function assertDatabaseCompatibility(previous: ReturnType<typeof parseMachineManifest>["databaseSchema"], next: typeof previous) {
  if (previous && (!next || previous.version !== next.version && (!previous.reads.includes(next.version) || !next.reads.includes(previous.version)))) {
    machineFailure("MACHINE_DATABASE_SCHEMA_INCOMPATIBLE", "新旧 Machine 版本需要声明可读对方的数据库版本后才能切换");
  }
}
