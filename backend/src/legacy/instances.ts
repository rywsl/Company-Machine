import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import type { ContainerProvider, Sandbox, SandboxSpec } from "../../runtime/podman";
import { compileResidentPolicy } from "../machine-lifecycle";
import { insertIgnore } from "../sql";
import { FactoryError } from "./errors";
import { installFactoryctl, type Context } from "./context";
import type { Job } from "./jobs";
import type { Snapshot } from "./snapshot";
import { canonicalBytes, digestBytes, randomUuid, utcIso, type Clock, type IdSource } from "./foundation";
import { authoritySchema, headColumns, instanceQuery, residentWrite, staleInstance } from "./instance-authority";
import { CtlServer, type CtlResponse } from "./factoryctl";
import { unavailableServiceOperator } from "./service-gateway";

export type InstanceMode = "once" | "pooled" | "resident";

export type InstanceConfig = {
  mode: InstanceMode;
  policy?: ReturnType<typeof compileResidentPolicy>;
  poolSize: number;
  reset: string[];
  command: string[];
  health: string[];
  healthTimeoutMs: number;
  resetTimeoutMs: number;
  restartMax: number;
  emitPerMin: number;
  backoffBaseMs: number;
  backoffMaxMs: number;
  healthEveryMs: number;
  idleTtlMs: number;
};

export type InstanceRecord = {
  id: string;
  station: string;
  mode: "pooled" | "resident";
  revision?: number;
  desired?: "running" | "stopped";
  state: "starting" | "reconciling" | "stopping" | "ready" | "busy" | "failed" | "crashed" | "stopped";
  jobsServed: number;
  job?: string;
  failures: number;
  digest?: string;
  sandbox?: string;
  nextRestartAt?: string;
  idleSince?: string;
  startedAt?: string;
  updatedAt?: string;
  error?: { code: string; message: string; check?: HealthFailure };
};

export type InstanceLease = {
  record: InstanceRecord;
  jobId: string;
  sandbox: Sandbox;
  inDir: string;
  outDir: string;
  ctlDir: string;
  workspace: string;
  stageIn(attemptRoot: string): void;
  stageOut(attemptRoot: string): void;
};

type HealthFailure = { stage: string; reason: "main_exited" | "revision_changed" | "timeout" | "exit"; exitCode?: number | null };
type ManagedInstance = {
  healthFailure?: HealthFailure;
  record: InstanceRecord;
  config: InstanceConfig;
  root: string;
  sandbox: Sandbox;
};

export type PersistedInstance = {
  id: string; station: string; mode: "pooled" | "resident"; digest: string; state: InstanceRecord["state"];
  sandbox: string; job?: string | null; jobs_served: number; failures: number; next_restart_at?: string | null;
  revision?: number | null; desired?: "running" | "stopped" | null;
  idle_since?: string | null; started_at: string; updated_at: string; error?: string | null;
};

type InstanceEvent = [string, Record<string, unknown>];
export type InstanceStorage = {
  root: string;
  clock: Clock;
  ids: IdSource;
  list(): Promise<PersistedInstance[]>;
  save(record: InstanceRecord, event?: InstanceEvent): Promise<void>;
  emitCount(station: string, since: string): Promise<number>;
  recordEmit(job: Job, data: { station: string; instanceId?: string; port: string; trigger: Record<string, unknown>; by: string }): Promise<void>;
};
type InstanceAdopter = {
  snapshot: Snapshot;
  adopt(station: string, directory: string, options: { labels?: Record<string, string>; by: string; trigger: Record<string, unknown> }): Promise<Job>;
};

function invalid(reason: string, detail: Record<string, unknown> = {}): never {
  throw new FactoryError("INSTANCE_INVALID", "机器实例配置不合法", { reason, ...detail });
}

function argv(value: unknown, field: string, required: boolean): string[] {
  if (value === undefined && !required) return [];
  if (Array.isArray(value) && value.length > 0 && value.every((item) => typeof item === "string" && item.length > 0)) return [...value];
  if (typeof value === "string" && value.trim() && !/["']/.test(value)) return value.trim().split(/\s+/);
  return invalid("argv", { field });
}

function positive(value: unknown, fallback: number, field: string): number {
  const seconds = value === undefined ? fallback : value;
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) return invalid(field);
  const ms = Math.ceil(seconds * 1000);
  // Timers outside the signed 32-bit range can fire immediately.
  if (!Number.isSafeInteger(ms) || (field.endsWith("timeout_s") && ms > 2_147_483_647)) return invalid(field);
  return ms;
}

function boundedInteger(value: unknown, fallback: number, field: string): number {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || (value as number) < 1) return invalid(field);
  return value as number;
}

export function instanceConfig(machine: Record<string, any>): InstanceConfig {
  const runtime = machine.runtime && typeof machine.runtime === "object" ? machine.runtime : {};
  const rawMode = runtime.instance ?? "once";
  const mode = rawMode === "per_job" ? "once" : rawMode;
  if (mode !== "once" && mode !== "pooled" && mode !== "resident") return invalid("instance");
  if (runtime.lifecycle !== undefined && mode !== "resident") return invalid("lifecycle");
  const reset = argv(runtime.reset, "reset", mode === "pooled");
  if (mode === "resident" && runtime.reset !== undefined) return invalid("reset-resident");
  if (mode !== "pooled" && runtime.pool_size !== undefined) return invalid("pool_size");
  if (mode !== "resident" && (runtime.restart !== undefined || runtime.emit_per_min !== undefined)) return invalid("resident-only");
  const restart = runtime.restart === undefined ? {} : runtime.restart;
  if (typeof restart !== "object" || restart === null || Array.isArray(restart)) return invalid("restart");
  const poolSize = mode === "pooled" ? runtime.pool_size ?? 1 : 1;
  if (!Number.isSafeInteger(poolSize) || poolSize < 1) return invalid("pool_size");
  const health = runtime.health && typeof runtime.health === "object" ? runtime.health : {};
  const healthRun = health.run === undefined ? [] : argv(health.run, "health.run", true);
  return {
    ...(mode === "resident" && {policy:compileResidentPolicy(runtime.lifecycle,health.probes)}),
    mode, poolSize, reset, command: argv(runtime.command, "command", false), health: healthRun,
    healthTimeoutMs: positive(health.timeout_s, 30, "health.timeout_s"),
    resetTimeoutMs: positive(runtime.reset_timeout_s, 120, "reset_timeout_s"),
    restartMax: mode === "resident" ? boundedInteger(restart.max, 5, "restart.max") : 0,
    emitPerMin: mode === "resident" ? boundedInteger(runtime.emit_per_min, 60, "emit_per_min") : 0,
    backoffBaseMs: positive(runtime.backoff_base_s, 5, "backoff_base_s"),
    backoffMaxMs: positive(runtime.backoff_max_s, 600, "backoff_max_s"),
    healthEveryMs: positive(health.every_s, 30, "health.every_s"),
    idleTtlMs: positive(runtime.idle_ttl_s, 600, "idle_ttl_s"),
  };
}

function clearDirectory(path: string): void {
  rmSync(path, { recursive: true, force: true });
  mkdirSync(path, { recursive: true });
}

function copyDirectory(source: string, target: string): void {
  if (!existsSync(source)) return;
  mkdirSync(target, { recursive: true });
  cpSync(source, target, { recursive: true, force: true, verbatimSymlinks: true });
}

export class Instances {
  private readonly active = new Map<string, ManagedInstance>();
  private readonly ctlServers = new Map<string, CtlServer>();
  private readonly base: string;
  private recovered?: Promise<void>;
  private readonly locks = new Map<string, Promise<unknown>>();

  constructor(private readonly context: Context | InstanceStorage, private readonly snapshot: Snapshot, private readonly provider: ContainerProvider, private readonly runnerFor?: () => InstanceAdopter) {
    this.base = join(context.root, "instances");
    mkdirSync(this.base, { recursive: true });
    if ("db" in context) this.ensureSchema(context);
  }

  private maintenance(): { healthEveryMs: number; idleTtlMs: number; backoffBaseMs: number; backoffMaxMs: number } {
    const defaults = { healthEveryMs: 30_000, idleTtlMs: 600_000, backoffBaseMs: 5_000, backoffMaxMs: 600_000 };
    const path = join(this.context.root, "factory.json");
    if (!existsSync(path)) return defaults;
    try {
      const value = JSON.parse(readFileSync(path, "utf8")) as any;
      const section = value?.instances;
      if (!section || typeof section !== "object") return defaults;
      const read = (key: string, fallback: number) => typeof section[key] === "number" && Number.isFinite(section[key]) && section[key] > 0 ? Math.ceil(section[key] * 1000) : fallback;
      return { healthEveryMs: read("health_every_s", defaults.healthEveryMs), idleTtlMs: read("idle_ttl_s", defaults.idleTtlMs), backoffBaseMs: read("backoff_base_s", defaults.backoffBaseMs), backoffMaxMs: read("backoff_max_s", defaults.backoffMaxMs) };
    } catch { return defaults; }
  }

  private async machineForStation(snapshot: Snapshot, station: string): Promise<{ machine: Record<string, any>; config: InstanceConfig } | undefined> {
    const stationDoc = snapshot.docs[station];
    const machineRef = stationDoc?.spec?.machine;
    if (typeof machineRef !== "string") return undefined;
    const machineKey = snapshot.key("Machine", machineRef);
    const machineDoc = snapshot.docs[machineKey];
    if (!machineDoc?.spec) return undefined;
    try { return { machine: machineDoc.spec, config: instanceConfig(machineDoc.spec) }; } catch (error) {
      if (machineDoc.spec.runtime?.instance === "resident") {
        const id = `${station}:invalid`;
        if (!this.active.has(id)) {
          const managed = { record: { id, station, mode: "resident", state: "failed", jobsServed: 0, failures: 1, error: { code: error instanceof FactoryError ? error.code : "INSTANCE_INVALID", message: error instanceof Error ? error.message : String(error) } }, config: { mode: "resident", poolSize: 1, reset: [], command: [], health: [], healthTimeoutMs: 30_000, resetTimeoutMs: 120_000, restartMax: 0, emitPerMin: 60, backoffBaseMs: 5_000, backoffMaxMs: 600_000, healthEveryMs: 30_000, idleTtlMs: 600_000 }, root: "", sandbox: { name: id, exec: async () => ({ exitCode: 1, timedOut: false, durationMs: 0 }), close: async () => {} } } as ManagedInstance;
          this.active.set(id, managed);
          await this.save(managed, ["instance.failed", { instance: null, station, code: managed.record.error?.code ?? "INSTANCE_INVALID", reason: managed.record.error?.message ?? "invalid" }]);
        }
      }
      return undefined;
    }
  }

  private desiredStations(snapshot: Snapshot): string[] {
    return snapshot.keys("Station").filter((station) => (snapshot.docs[station]?.metadata?.lifecycle ?? "active") === "active");
  }

  private async instanceSpec(record: InstanceRecord, machine: Record<string, any>, config: InstanceConfig): Promise<SandboxSpec> {
    const { id, station } = record;
    const root = join(this.base, id);
    const runtime = machine.runtime ?? {};
    const name = record.sandbox!;
    const state = join(this.base, "state", digestBytes(canonicalBytes([station])).slice(7));
    const factoryctl = await installFactoryctl(this.context.root);
    return {
      name, image: typeof runtime.image === "string" ? runtime.image : "local", command: config.command,
      ...(this.provider.name === "local" && name.startsWith("mao-local-")
        ? { localLaunch: { directory: join(root, "supervisor"), generation: name } } : {}),
      mounts: [
        { source: join(root, "job", "in"), target: "/factory/in", readonly: true },
        { source: join(root, "job", "out"), target: "/factory/out", readonly: false },
        { source: join(root, "job", "ctl"), target: "/factory/ctl", readonly: false },
        { source: join(root, "main"), target: "/factory/instance", readonly: false },
        { source: state, target: "/factory/state", readonly: false },
        { source: join(root, "workspace"), target: "/workspace", readonly: false },
        { source: factoryctl, target: "/opt/factory/bin/factoryctl", readonly: true },
      ],
      env: { FACTORY_INSTANCE: id, FACTORY_STATION: station, FACTORY_INSTANCE_CTL: "/factory/instance/ctl", FACTORY_STATE: "/factory/state" },
    };
  }

  private async healthy(managed: ManagedInstance, runProbe: boolean) {
    const { sandbox, config, root, record } = managed;
    managed.healthFailure = undefined;
    const fail = (check: HealthFailure) => { managed.healthFailure = check; return false; };
    if (sandbox.alive ? !await sandbox.alive() : record.mode === "resident") return fail({ stage:"attached", reason:"main_exited" });
    if (!runProbe) return true;
    const current = async () => !config.policy || (await this.rows()).some(row => row.id === record.id &&
      row.desired === "running" && Number(row.revision) === record.revision && ["starting","ready","busy","reconciling"].includes(row.state));
    const probe = async (name:string,command:string[],timeoutMs:number) => {
      const result = await sandbox.exec(command, {timeoutMs, stdout:join(root,"logs",name+".stdout"),
        stderr:join(root,"logs",name+".stderr")});
      return !result.timedOut && result.exitCode === 0 || fail({ stage:name,
        reason:result.timedOut ? "timeout" : "exit", exitCode:result.exitCode });
    };
    if (config.policy) {
      const step = await config.policy.run(probe,current);
      if (step.action!=="probe" || !await current()) return fail(managed.healthFailure ?? { stage:"probe", reason:"revision_changed" });
    }
    const passed = (!config.health.length || await probe("health",config.health,config.healthTimeoutMs))
      && (!sandbox.alive || await sandbox.alive() || fail({ stage:"admit", reason:"main_exited" }))
      && (await current() || fail({ stage:"admit", reason:"revision_changed" }));
    return config.policy ? config.policy.outcome("probe",passed?"ok":"failed").action === "admit" : passed;
  }

  private async hold(record: InstanceRecord, error: unknown) {
    record.state = "reconciling";
    record.nextRestartAt = undefined;
    record.error = { code: error instanceof FactoryError ? error.code : "INSTANCE_UNCONFIRMED", message: "实例归属或清理结果仍需核实" };
    await this.stopControl(record.id);
    const decision = compileResidentPolicy(undefined).disposition(record.desired ?? "running","unknown",false);
    await this.saveRecord(record, ["instance.reconciling", { instance: record.id, station: record.station, code: record.error.code,
      disposition:decision.action, owner:decision.owner, deadlineSeconds:decision.seconds }]);
  }

  private async failed(managed: ManagedInstance, code: string) {
    const { record, config } = managed;
    record.state = "stopping";
    await this.save(managed, ["instance.stopping", { instance: record.id, station: record.station, reason: code }]);
    await this.stopControl(record.id);
    try { await managed.sandbox.close(); }
    catch (error) { return this.hold(record, error); }
    record.failures++;
    record.error = { code, message: "实例启动或健康检查失败", ...(managed.healthFailure && {check:managed.healthFailure}) };
    const decision = config.policy!.disposition(record.desired ?? "running","absent",record.failures>=config.restartMax);
    record.state = decision.action === "backoff" ? "failed" : decision.action === "retire" ? "stopped" : "crashed";
    const delay = Math.min(config.backoffBaseMs * 2 ** Math.min(30, record.failures - 1), config.backoffMaxMs);
    record.nextRestartAt = record.state !== "failed" ? undefined : new Date(this.context.clock.now().getTime() + delay).toISOString();
    await this.save(managed, ["instance." + record.state, { instance: record.id, station: record.station, code, failures: record.failures,
      policy:config.policy!.revision, owner:decision.owner, deadlineSeconds:decision.seconds,
      check:managed.healthFailure ?? null, receipt: managed.sandbox.stopReceipt?.() ?? null }]);
  }

  private async startResident(station: string, machine: Record<string, any>, config: InstanceConfig, digest: string, previous?: InstanceRecord) {
    const id = "inst-" + randomUuid();
    const root = join(this.base, id);
    const record: InstanceRecord = { id, station, mode: "resident", state: "starting", jobsServed: 0,
      failures: previous?.digest === digest ? previous.failures : 0, revision: previous?.revision, desired: "running",
      startedAt: this.now(), digest, sandbox: "mao-" + this.provider.name + "-" + randomUuid() };
    const spec = await this.instanceSpec(record, machine, config);
    await this.saveRecord(record, ["instance.starting", { instance: id, station, sandbox: record.sandbox, policy:config.policy!.revision }]);
    let sandbox: Sandbox;
    try {
      for (const mount of spec.mounts) if (!mount.readonly || mount.target === "/factory/in") mkdirSync(mount.source, { recursive: true });
      for (const path of ["main/ctl", "main/out", "logs"]) mkdirSync(join(root, path), { recursive: true });
      sandbox = await this.provider.open(spec);
    } catch (error) {
      // A failed launch can have started a real process before losing its reply.
      await this.hold(record, error);
      return false;
    }
    const managed = { record, config, root, sandbox };
    this.active.set(id, managed);
    try {
      if (!await this.healthy(managed, true)) throw new FactoryError("INSTANCE_UNHEALTHY", "实例健康检查失败");
    } catch (error) {
      await this.failed(managed, error instanceof FactoryError ? error.code : "INSTANCE_START_FAILED");
      return false;
    }
    record.state = "ready";
    record.idleSince = this.now();
    await this.save(managed, ["instance.started", { instance: id, station, mode: "resident" }]);
    this.startControl(managed);
    return true;
  }

  private serial<T>(station: string, task: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(station);
    const current = (previous?.catch(() => {}) ?? Promise.resolve()).then(task);
    this.locks.set(station, current);
    return current.finally(() => { if (this.locks.get(station) === current) this.locks.delete(station); });
  }

  async reconcile(snapshot: Snapshot = this.snapshot): Promise<{ started: string[]; stopped: string[]; failed: string[] }> {
    await this.recover();
    const result = { started: [] as string[], stopped: [] as string[], failed: [] as string[] };
    const now = this.context.clock.now().getTime();
    const maintenance = this.maintenance();
    const desired = new Set<string>();
    for (const station of this.desiredStations(snapshot)) {
      const found = await this.machineForStation(snapshot, station);
      if (!found || found.config.mode !== "resident") continue;
      if (unavailableServiceOperator(snapshot, station, snapshot.spec(station), found.machine.form)) continue;
      desired.add(station);
      const { machine, config } = found;
      const digest = JSON.stringify({ station, machine, command: config.command, policy:config.policy?.revision });
      try {
        await this.serial(station, async () => {
          const rows = (await this.rows()).filter(row => row.station === station && row.mode === "resident");
          const row = rows.find(r => r.revision != null) ?? rows.find(r => r.state !== "stopped");
          let previous = row && this.recordFromRow(row);
          for (const local of this.active.values()) {
            if (local.record.station === station && local.record.mode === "resident" &&
              (local.record.id !== row?.id || local.record.revision !== previous?.revision || row.state === "stopped")) {
              await this.stopControl(local.record.id);
              this.active.delete(local.record.id);
            }
          }
          if (row && row.state !== "stopped" && !this.active.has(row.id)) {
            await this.restore(row);
            return;
          }
          if (previous?.desired === "stopped") return;
          const resident = row && this.active.get(row.id);
          if (resident) {
            const { record } = resident;
            if (record.state === "reconciling" || record.state === "stopping") {
              result.failed.push(station);
              return;
            }
            const replaced = record.digest !== digest && !record.job;
            const retry = record.state === "failed" && record.nextRestartAt && Date.parse(record.nextRestartAt) <= now;
            if (replaced || retry) {
              previous = await this.retire(resident, replaced ? "replaced" : "restarted");
              result.stopped.push(record.id);
            } else {
              if (record.state !== "ready" && record.state !== "busy") return;
              const last = Date.parse(record.idleSince ?? record.startedAt!);
              let healthy: boolean;
              try { healthy = await this.healthy(resident, !record.job && now - last >= config.healthEveryMs); }
              catch (error) {
                await this.hold(record, error);
                result.failed.push(station);
                return;
              }
              if (!healthy) {
                await this.failed(resident, "INSTANCE_DIED");
                result.failed.push(station);
              } else if (!record.job && record.failures && now - Date.parse(record.startedAt!) >= config.backoffMaxMs) {
                record.failures = 0;
                await this.save(resident);
              }
              return;
            }
          }
          if (await this.startResident(station, machine, config, digest, previous)) result.started.push(station);
          else result.failed.push(station);
        });
      } catch (error) {
        if (!(error instanceof FactoryError && error.code === "INSTANCE_STALE")) throw error;
      }
    }
    for (const resident of [...this.active.values()]) {
      const { record } = resident;
      if (record.state === "reconciling" || record.state === "stopping" || record.job) continue;
      if (record.mode === "resident" && !desired.has(record.station)) {
        await this.stop(record.id, "removed");
        result.stopped.push(record.id);
      }
      if (record.mode === "pooled" && record.state === "ready" && record.idleSince &&
        now - Date.parse(record.idleSince) >= Math.min(maintenance.idleTtlMs, resident.config.idleTtlMs)) {
        await this.stop(record.id, "idle");
        result.stopped.push(record.id);
      }
    }
    return result;
  }

  async recover(): Promise<void> {
    this.recovered ??= this.recoverPersisted().catch((error) => { this.recovered = undefined; throw error; });
    return this.recovered;
  }

  private async recoverPersisted(): Promise<void> {
    for (const row of await this.rows()) {
      if (row.state === "stopped" || this.active.has(row.id)) continue;
      try { await this.restore(row); }
      catch (error) {
        if (!(error instanceof FactoryError && error.code === "INSTANCE_STALE")) throw error;
      }
    }
  }

  private async restore(row: PersistedInstance) {
    const record = this.recordFromRow(row);
    const found = await this.machineForStation(this.snapshot, row.station);
    const root = join(this.base, row.id);
    if (!found || found.config.mode !== row.mode || !this.provider.attach
      || !/^inst-[a-zA-Z0-9-]+$/.test(row.id) || !row.sandbox.startsWith("mao-" + this.provider.name + "-")) {
      if (row.state !== "reconciling") await this.hold(record, undefined);
      return;
    }
    const { machine, config } = found;
    const expected = JSON.stringify({station:row.station,machine,command:config.command,policy:config.policy?.revision});
    const unversioned = row.digest === JSON.stringify({station:row.station,machine,command:config.command}) && !machine.runtime?.lifecycle;
    if (row.mode === "resident" && !unversioned && row.digest !== expected) {
      // Never run probes from a new revision against an old process. The
      // original launch specification is also required to drain it safely.
      try {
        const frozen = JSON.parse(row.digest);
        if (frozen.station !== row.station || !frozen.machine || !Array.isArray(frozen.command)) throw staleInstance(row.station);
        const oldConfig = instanceConfig(frozen.machine);
        const prior = await this.provider.attach(await this.instanceSpec(record, frozen.machine, oldConfig));
        if (record.job) return this.hold(record, undefined);
        await this.retire({record,config:oldConfig,root,sandbox:prior},"replaced");
      } catch (error) {
        if (record.state !== "reconciling") await this.hold(record,error);
      }
      return;
    }
    if (row.state === "failed" || row.state === "crashed") {
      // Only new, fenced failure rows follow a confirmed close. A retry
      // needs no connection to an already removed container.
      if (row.revision == null) return this.hold(record, undefined);
      const closed = { name: row.sandbox, alive: () => false, close: async () => {},
        exec: async () => { throw new FactoryError("SANDBOX_CLOSED", "实例已关闭"); } };
      this.active.set(row.id, { record, config, root, sandbox: closed });
      return;
    }
    const spec = await this.instanceSpec(record, machine, config);
    let sandbox: Sandbox;
    try { sandbox = await this.provider.attach(spec); }
    catch (error) {
      if (row.state !== "reconciling") await this.hold(record, error);
      return;
    }
    const managed = { record, config, root, sandbox };
    this.active.set(record.id, managed);
    if (record.mode === "pooled" || record.state === "stopping" || record.desired === "stopped") {
      await this.retire(managed, "recovered");
      return;
    }
    if (record.job || record.state === "busy") {
      // Another controller may still hold this lease. Never clear it on a read.
      return;
    }
    let healthy: boolean;
    try { healthy = await this.healthy(managed, true); }
    catch (error) {
      if (record.state !== "reconciling") await this.hold(record, error);
      this.active.delete(record.id);
      return;
    }
    if (!healthy) return this.failed(managed, "INSTANCE_DIED");
    if (record.state !== "ready" || unversioned) {
      record.digest = expected;
      record.state = "ready";
      record.error = undefined;
      record.idleSince = this.now();
      await this.save(managed, ["instance.recovered", { instance: record.id, station: record.station }]);
    }
    this.startControl(managed);
  }

  async restart(ref: string): Promise<InstanceRecord> {
    await this.recover();
    const row = (await this.rows()).find(item => (item.id === ref || item.station === ref)
      && (item.mode === "pooled" ? item.state !== "stopped" : item.revision != null));
    if (!row) throw new FactoryError("INSTANCE_NOT_FOUND", "找不到实例", { ref });
    return this.serial(row.station, async () => {
      const managed = this.active.get(row.id);
      if (row.job || managed?.record.job) throw new FactoryError("INSTANCE_BUSY", "实例正在执行任务", { ref });
      if (!managed && row.state !== "stopped") throw new FactoryError("INSTANCE_UNCONFIRMED", "旧实例尚未确认停止", { ref });
      const record = managed ? await this.retire(managed, "restarted") : this.recordFromRow(row);
      if (record.mode !== "resident") return record;
      record.desired = "running";
      record.failures = 0;
      record.nextRestartAt = undefined;
      record.error = undefined;
      await this.saveRecord(record, ["instance.restart_requested", { instance: record.id, station: record.station }]);
      return record;
    });
  }

  private startControl(managed: ManagedInstance): void {
    if (managed.record.mode !== "resident" || this.ctlServers.has(managed.record.id)) return;
    const server = new CtlServer(join(managed.root, "main", "ctl"), {
      handle: async (request): Promise<CtlResponse> => {
        if (request.op !== "emit") return { id: request.id, ok: false, result: null, error: { code: "CTL_OP_INVALID", message: "常驻实例只允许 emit" } };
        if (!this.runnerFor) return { id: request.id, ok: false, result: null, error: { code: "EMIT_INVALID", message: "实例没有绑定活动 Runner" } };
        const args = request.args;
        if (typeof args.port !== "string" || typeof args.dir !== "string" || (args.labels !== undefined && (typeof args.labels !== "object" || args.labels === null || Array.isArray(args.labels)))) {
          return { id: request.id, ok: false, result: null, error: { code: "CTL_REQUEST_INVALID", message: "emit 参数不合法" } };
        }
        const source = args.dir === "/factory/instance" ? join(managed.root, "main")
          : args.dir.startsWith("/factory/instance/") ? join(managed.root, "main", args.dir.slice("/factory/instance/".length)) : args.dir;
        try {
          const result = await this.emit(this.runnerFor(), { station: managed.record.station, port: args.port, source, instanceId: managed.record.id, labels: args.labels as Record<string, string> });
          return { id: request.id, ok: true, result, error: null };
        } catch (error) {
          const failure = error instanceof FactoryError ? error : new FactoryError("EMIT_INVALID", "实例产出处理失败");
          return { id: request.id, ok: false, result: null, error: { code: failure.code, message: failure.message, detail: failure.detail } };
        }
      },
    });
    server.start();
    this.ctlServers.set(managed.record.id, server);
  }

  private async stopControl(id: string): Promise<void> {
    const server = this.ctlServers.get(id);
    if (!server) return;
    this.ctlServers.delete(id);
    await server.stop();
  }

  private ensureSchema(context: Context): void {
    context.db.exec(`
      ${authoritySchema};
      CREATE TABLE IF NOT EXISTS instances (
        id TEXT PRIMARY KEY, station TEXT NOT NULL,
        mode TEXT NOT NULL CHECK (mode IN ('pooled','resident')),
        digest TEXT NOT NULL, state TEXT NOT NULL,
        sandbox TEXT NOT NULL, job TEXT, jobs_served INTEGER NOT NULL DEFAULT 0,
        failures INTEGER NOT NULL DEFAULT 0, next_restart_at TEXT, idle_since TEXT,
        started_at TEXT NOT NULL, updated_at TEXT NOT NULL, error TEXT
      );
      CREATE INDEX IF NOT EXISTS instances_station ON instances(station, state);
      CREATE TABLE IF NOT EXISTS emits (
        id TEXT PRIMARY KEY, instance TEXT, station TEXT NOT NULL, port TEXT NOT NULL,
        bean TEXT NOT NULL, trigger TEXT NOT NULL, at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS emits_station_at ON emits(station, at);
      CREATE TABLE IF NOT EXISTS business_events (
        seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, type TEXT NOT NULL,
        data TEXT NOT NULL, created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS business_sequences (name TEXT PRIMARY KEY, value INTEGER NOT NULL);
    `);
    context.db.query(insertIgnore(context.db.dialect ?? "sqlite", "business_sequences", ["name", "value"], ["name"], ["?", "?"]))
      .run("business_events", 0);
  }

  private now(): string { return this.context.clock.now().toISOString(); }

  private persist(context: Context, record: InstanceRecord): void {
    const updatedAt = this.now();
    record.updatedAt = updatedAt;
    const error = record.error ? JSON.stringify(record.error) : null;
    context.db.query(`
      INSERT INTO instances (id,station,mode,digest,state,sandbox,job,jobs_served,failures,next_restart_at,idle_since,started_at,updated_at,error)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET station=excluded.station, mode=excluded.mode, digest=excluded.digest,
        state=excluded.state, sandbox=excluded.sandbox, job=excluded.job, jobs_served=excluded.jobs_served,
        failures=excluded.failures, next_restart_at=excluded.next_restart_at, idle_since=excluded.idle_since,
        started_at=excluded.started_at, updated_at=excluded.updated_at, error=excluded.error
    `).run(record.id, record.station, record.mode, record.digest ?? "", record.state, record.sandbox ?? `mao-inst-${record.id}`,
      record.job ?? null, record.jobsServed, record.failures, record.nextRestartAt ?? null, record.idleSince ?? null,
      record.startedAt ?? updatedAt, updatedAt, error);
  }

  private event(context: Context, type: string, data: Record<string, unknown>): void {
    const db = context.db;
    db.query("UPDATE business_sequences SET value=value+1 WHERE name=?").run("business_events");
    const seq = Number(db.query<{ value: number }>("SELECT value FROM business_sequences WHERE name=?").get("business_events")?.value ?? 1);
    db.query("INSERT INTO business_events (seq,id,type,data,created_at) VALUES (?,?,?,?,?)")
      .run(seq, context.ids.new("evt"), type, JSON.stringify(data), this.now());
  }

  private save(instance: ManagedInstance, event?: InstanceEvent): Promise<void> {
    return this.saveRecord(instance.record, event);
  }

  private async saveRecord(record: InstanceRecord, event?: InstanceEvent): Promise<void> {
    const context = this.context;
    record.updatedAt = this.now();
    if ("db" in context) {
      const write = residentWrite(record, insertIgnore(context.db.dialect ?? "sqlite", "instance_heads", headColumns, ["station"]));
      context.db.transaction(() => {
        if (write && context.db.query(write.sql).run(...write.args).changes !== 1) throw staleInstance(record.station);
        this.persist(context, record);
        if (event) this.event(context, event[0], event[1]);
      })();
      if (write) record.revision = write.revision;
    } else {
      await context.save(record, event);
    }
  }

  private rows(): PersistedInstance[] | Promise<PersistedInstance[]> {
    const context = this.context;
    return "db" in context
      ? context.db.query<PersistedInstance>(instanceQuery).all()
      : context.list();
  }

  private recordFromRow(row: PersistedInstance): InstanceRecord {
    let error: InstanceRecord["error"];
    try { error = row.error ? JSON.parse(row.error) : undefined; } catch { error = { code: "INSTANCE_RECORD_INVALID", message: "实例状态记录无法解析" }; }
    return {
      id: row.id, station: row.station, mode: row.mode, state: row.state, jobsServed: Number(row.jobs_served),
      revision: row.revision == null ? undefined : Number(row.revision), desired: row.desired ?? undefined,
      failures: Number(row.failures), digest: row.digest, sandbox: row.sandbox, job: row.job ?? undefined,
      nextRestartAt: row.next_restart_at ?? undefined, idleSince: row.idle_since ?? undefined,
      startedAt: row.started_at, updatedAt: row.updated_at, error,
    };
  }

  list(station?: string, options: { includeStopped?: boolean } = {}): InstanceRecord[] {
    const rows = this.rows();
    if (rows instanceof Promise) throw new TypeError("use listAsync with async instance storage");
    return this.projectRecords(rows, station, options.includeStopped);
  }

  async listAsync(station?: string, options: { includeStopped?: boolean } = {}): Promise<InstanceRecord[]> {
    return this.projectRecords(await this.rows(), station, options.includeStopped);
  }

  private projectRecords(rows: PersistedInstance[], station?: string, includeStopped = false): InstanceRecord[] {
    const records = new Map(rows.map((row) => [row.id, this.recordFromRow(row)]));
    for (const managed of this.active.values()) {
      if (!records.has(managed.record.id)) records.set(managed.record.id, structuredClone(managed.record));
    }
    return [...records.values()]
      .filter((record) => (station === undefined || record.station === station) && (includeStopped || record.state !== "stopped"))
      .sort((left, right) => left.id.localeCompare(right.id));
  }

  ready(station: string): boolean {
    return [...this.active.values()].some((instance) => instance.record.station === station && instance.record.state === "ready");
  }

  async emit(runner: InstanceAdopter, input: { station: string; port: string; source: string; instanceId?: string; labels?: Record<string, string>; trigger?: Record<string, unknown>; by?: string }): Promise<{ job: Job; beans: string[] }> {
    const station = runner.snapshot.key("Station", input.station);
    const stationSpec = runner.snapshot.spec(station);
    if (stationSpec.role !== "source") throw new FactoryError("EMIT_INVALID", "只有 source 工位可以接收实例产出", { reason: "role", station });
    const declaration = stationSpec.outputs?.[input.port];
    if (!declaration || typeof declaration.type !== "string" || declaration.type.startsWith("list<")) {
      throw new FactoryError("EMIT_INVALID", "产出端口不存在或不支持列表", { reason: "port", port: input.port });
    }
    if (!existsSync(input.source) || !lstatSync(input.source).isDirectory()) {
      throw new FactoryError("EMIT_INVALID", "实例产出目录不存在", { reason: "dir", path: input.source });
    }
    const managed = input.instanceId ? this.active.get(input.instanceId) : undefined;
    if (input.instanceId && (!managed || managed.record.station !== station || !["ready", "busy"].includes(managed.record.state))) {
      throw new FactoryError("EMIT_INVALID", "实例不存在或不属于该工位", { reason: "instance", instance: input.instanceId, station });
    }
    if (managed) {
      if (managed.record.mode === "resident" && !(await this.rows()).some(row => row.id === managed.record.id
        && row.revision != null && Number(row.revision) === managed.record.revision && row.desired === "running"
        && ["ready", "busy"].includes(row.state))) throw staleInstance(station);
      const instanceRoot = join(this.base, managed.record.id, "main", "out");
      const source = this.resolveUnder(input.source, instanceRoot);
      if (!source) throw new FactoryError("EMIT_INVALID", "实例产出目录必须位于实例输出目录下", { reason: "dir" });
      const since = new Date(this.context.clock.now().getTime() - 60_000).toISOString();
      const context = this.context;
      const count = "db" in context
        ? Number(context.db.query<{ count: number }>("SELECT COUNT(*) AS count FROM emits WHERE station=? AND at>=?").get(station, since)?.count ?? 0)
        : await context.emitCount(station, since);
      const config = instanceConfig(runner.snapshot.spec(runner.snapshot.key("Machine", stationSpec.machine)));
      if (count >= config.emitPerMin) throw new FactoryError("EMIT_RATE_LIMITED", "实例产出速率超过限制", { station, limit: config.emitPerMin });
    }
    const names = readdirSync(input.source);
    for (const name of names) {
      const path = join(input.source, name);
      const info = lstatSync(path);
      if (info.isSymbolicLink()) throw new FactoryError("EMIT_INVALID", "产出目录不能包含符号链接", { reason: "dir" });
    }
    const staging = join(this.context.root, "tmp", `emit-${this.context.ids.new("emit")}`);
    const portDir = join(staging, input.port);
    mkdirSync(portDir, { recursive: true });
    try {
      for (const name of names) cpSync(join(input.source, name), join(portDir, name), { recursive: true, force: true, verbatimSymlinks: true });
      const by = input.by ?? (input.instanceId ? `instance:${input.instanceId}` : (input.trigger?.on as string | undefined) ?? "emit");
      const trigger = input.trigger ?? { on: "emit", instance: input.instanceId ?? null };
      const job = await runner.adopt(station, staging, { labels: input.labels, by, trigger });
      if (job.state !== "SEALED") throw new FactoryError("EMIT_INVALID", "实例产出未封存", { reason: "gate", job: job.id });
      const beans = Object.values(job.outputs).flat();
      const at = this.now();
      const context = this.context;
      if ("db" in context) {
        context.db.transaction(() => {
          for (const bean of beans) context.db.query("INSERT INTO emits(id,instance,station,port,bean,trigger,at) VALUES (?,?,?,?,?,?,?)").run(context.ids.new("emit"), input.instanceId ?? null, station, input.port, bean, JSON.stringify(trigger), at);
          this.event(context, "job.adopted", { job: job.id, station, by });
          for (const bean of beans) this.event(context, "instance.emit", { instance: input.instanceId ?? null, station, port: input.port, bean, job: job.id });
        })();
      } else await context.recordEmit(job, { station, instanceId: input.instanceId, port: input.port, trigger, by });
      return { job, beans };
    } finally {
      rmSync(staging, { recursive: true, force: true });
    }
  }

  private resolveUnder(path: string, root: string): string | undefined {
    const resolved = resolve(path);
    const base = resolve(root);
    return resolved === base || resolved.startsWith(`${base}${sep}`) ? resolved : undefined;
  }


  async acquire(job: Job, station: string, machine: Record<string, any>, spec: SandboxSpec): Promise<InstanceLease> {
    await this.recover();
    return this.serial(station, () => this.acquireInstance(job, station, machine, spec));
  }

  private async acquireInstance(job: Job, station: string, machine: Record<string, any>, spec: SandboxSpec): Promise<InstanceLease> {
    const config = instanceConfig(machine);
    if (config.mode === "once") throw new FactoryError("INSTANCE_INVALID", "once 机器不应申请实例租借", { reason: "once", station });
    // Job-specific mounts and environment values contain attempt identifiers
    // and must not prevent a pooled lease from reusing the same instance.
    // The machine declaration and command define the reusable instance
    // configuration and are stable across jobs.
    const digest = JSON.stringify({ station, machine, command: config.command, policy:config.policy?.revision });
    const candidates = [...this.active.values()].filter((instance) => instance.record.station === station && instance.record.mode === config.mode && instance.record.state === "ready");
    let managed = candidates.find((instance) => instance.record.digest === digest);
    const occupied = [...this.active.values()].filter((instance) => instance.record.station === station && instance.record.mode === config.mode && instance.record.state !== "stopped");
    if (!managed && config.mode === "pooled" && occupied.length >= config.poolSize) {
      throw new FactoryError("INSTANCE_BUSY", "没有可用的 pooled 实例", { station });
    }
    if (!managed && config.mode === "resident") {
      throw new FactoryError("INSTANCE_NOT_READY", "resident 实例尚未就绪", { station });
    }
    if (!managed) {
      const id = this.context.ids.new("inst");
      const root = join(this.base, id);
      const inDir = join(root, "job", "in");
      const outDir = join(root, "job", "out");
      const ctlDir = join(root, "job", "ctl");
      const workspace = join(root, "workspace");
      for (const path of [inDir, outDir, ctlDir, workspace, join(root, "logs")]) mkdirSync(path, { recursive: true });
      const mounts = spec.mounts.map((mount) => {
        const source = mount.target === "/factory/in" ? inDir
          : mount.target === "/factory/out" ? outDir
            : mount.target === "/factory/ctl" ? ctlDir
              : mount.target === "/workspace" ? workspace : mount.source;
        return { ...mount, source };
      });
      const instanceSpec: SandboxSpec = {
        ...spec, name: `mao-inst-${id}`, command: config.command.length ? config.command : spec.command,
        env: { ...(spec.env ?? {}), FACTORY_INSTANCE: id, FACTORY_STATION: station }, mounts,
      };
      let sandbox: Sandbox | undefined;
      try {
        sandbox = await this.provider.open(instanceSpec);
        if (config.health.length) {
          const health = await sandbox.exec(config.health, {
            timeoutMs: config.healthTimeoutMs,
            stdout: join(root, "logs", "health.stdout"),
            stderr: join(root, "logs", "health.stderr"),
          });
          if (health.timedOut || health.exitCode !== 0) {
            throw new FactoryError("INSTANCE_UNHEALTHY", "实例健康检查失败", { instance: id, exit_code: health.exitCode });
          }
        }
        const startedAt = this.now();
        managed = { config, root, sandbox, record: { id, station, mode: config.mode, state: "ready", jobsServed: 0, failures: 0, digest, sandbox: `mao-inst-${id}`, startedAt, updatedAt: startedAt } };
        this.active.set(id, managed);
        await this.save(managed, ["instance.started", { instance: id, station, mode: config.mode }]);
      } catch (error) {
        this.active.delete(id);
        await sandbox?.close();
        rmSync(root, { recursive: true, force: true });
        throw error;
      }
    }
    if (managed.sandbox.alive && !await managed.sandbox.alive()) {
      throw new FactoryError("INSTANCE_NOT_READY", "实例进程已经退出", { station });
    }
    managed.record.state = "busy";
    managed.record.job = job.id;
    await this.save(managed, ["instance.leased", { instance: managed.record.id, job: job.id }]);
    const root = managed.root;
    const lease: InstanceLease = {
      record: structuredClone(managed.record),
      jobId: job.id,
      sandbox: managed.sandbox,
      inDir: join(root, "job", "in"), outDir: join(root, "job", "out"), ctlDir: join(root, "job", "ctl"), workspace: join(root, "workspace"),
      stageIn: (attemptRoot) => {
        for (const name of ["in", "out", "ctl"]) clearDirectory(join(root, "job", name));
        clearDirectory(join(root, "workspace"));
        copyDirectory(join(attemptRoot, "in"), join(root, "job", "in"));
        copyDirectory(join(attemptRoot, "ctl"), join(root, "job", "ctl"));
        copyDirectory(join(attemptRoot, "workspace"), join(root, "workspace"));
      },
      stageOut: (attemptRoot) => {
        clearDirectory(join(attemptRoot, "out"));
        clearDirectory(join(attemptRoot, "ctl"));
        clearDirectory(join(attemptRoot, "workspace"));
        copyDirectory(join(root, "job", "out"), join(attemptRoot, "out"));
        copyDirectory(join(root, "job", "ctl"), join(attemptRoot, "ctl"));
        copyDirectory(join(root, "workspace"), join(attemptRoot, "workspace"));
      },
    };
    return lease;
  }

  async release(lease: InstanceLease, destroy = false): Promise<void> {
    return this.serial(lease.record.station, () => this.releaseLease(lease, destroy));
  }

  private async releaseLease(lease: InstanceLease, destroy: boolean) {
    const managed = this.active.get(lease.record.id);
    if (!managed) return;
    if (managed.record.job !== lease.jobId || managed.record.state !== "busy" || managed.record.revision !== lease.record.revision) return;
    if (managed.record.mode === "resident" && !(await this.rows()).some(row => row.id === managed.record.id &&
      row.job === lease.jobId && Number(row.revision) === lease.record.revision && row.state === "busy")) throw staleInstance(managed.record.station);
    managed.record.jobsServed += 1;
    const jobId = managed.record.job;
    managed.record.job = undefined;
    clearDirectory(join(managed.root, "job", "in"));
    clearDirectory(join(managed.root, "job", "out"));
    clearDirectory(join(managed.root, "job", "ctl"));
    if (destroy) {
      await this.retire(managed, "timeout");
      return;
    }
    let code = "SERVICE_FAILED";
    try {
      if (managed.config.mode === "pooled") {
        const logs = join(managed.root, "logs", `reset-${managed.record.jobsServed}.stdout`);
        const result = await managed.sandbox.exec(managed.config.reset, { timeoutMs: managed.config.resetTimeoutMs, stdout: logs, stderr: logs + ".err" });
        if (result.timedOut || result.exitCode !== 0) throw new Error("instance reset failed");
      }
      code = "INSTANCE_UNHEALTHY";
      if (!await this.healthy(managed, true)) throw new Error("instance health check failed");
    } catch {
      if (managed.record.mode === "resident") await this.failed(managed, code);
      else {
        managed.record.failures++;
        managed.record.state = "failed";
        managed.record.error = { code, message: "池化实例重置或健康检查失败" };
        await this.save(managed, ["instance.failed", { instance: managed.record.id, station: managed.record.station, code, reason: "reset" }]);
        await this.retire(managed, "reset");
      }
      return;
    }
    managed.record.state = "ready";
    managed.record.idleSince = this.now();
    managed.record.error = undefined;
    await this.save(managed, ["instance.released", { instance: managed.record.id, job: jobId, reset: managed.config.mode === "pooled" }]);
  }

  async stop(ref: string, reason: "idle" | "replaced" | "removed" | "manual" | "reset" | "timeout" | "recovered" | "restarted" = "manual"): Promise<InstanceRecord | undefined> {
    await this.recover();
    const row = (await this.rows()).find(entry => (entry.id === ref || entry.station === ref) && entry.state !== "stopped");
    if (!row) return undefined;
    return this.serial(row.station, async () => {
      const managed = this.active.get(row.id);
      if (managed) return this.retire(managed, reason);
      const record = this.recordFromRow(row);
      if (reason === "manual") record.desired = "stopped";
      await this.hold(record, undefined);
      return record;
    });
  }

  private async retire(managed: ManagedInstance, reason: string): Promise<InstanceRecord> {
    const { record } = managed;
    if (reason === "manual") record.desired = "stopped";
    record.state = "stopping";
    record.nextRestartAt = undefined;
    await this.save(managed, ["instance.stopping", { instance: record.id, station: record.station, reason }]);
    try {
      await this.stopControl(record.id);
      await managed.sandbox.close();
    } catch (error) {
      await this.hold(record, error);
      throw error;
    }
    const receipt = managed.sandbox.stopReceipt?.() ?? null;
    record.state = "stopped";
    record.job = undefined;
    record.error = undefined;
    await this.save(managed, ["instance.stopped", { instance: record.id, station: record.station, reason, receipt }]);
    this.active.delete(record.id);
    return structuredClone(record);
  }

  async close(): Promise<void> {
    const results = await Promise.allSettled([...this.active.values()].map(async managed => {
      if (managed.record.mode === "pooled") await this.retire(managed, "shutdown");
      else await this.stopControl(managed.record.id);
      this.active.delete(managed.record.id);
    }));
    this.recovered = undefined;
    for (const result of results) if (result.status === "rejected") throw result.reason;
  }
}
