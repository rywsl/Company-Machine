import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import type { ContainerProvider, Sandbox, SandboxSpec } from "../../runtime/podman";
import { insertIgnore } from "../sql";
import { FactoryError } from "./errors";
import { installFactoryctl, type Context } from "./context";
import type { Job } from "./jobs";
import type { Snapshot } from "./snapshot";
import { utcIso, type Clock, type IdSource } from "./foundation";
import { CtlServer, type CtlResponse } from "./factoryctl";
import { unavailableServiceOperator } from "./service-gateway";

export type InstanceMode = "once" | "pooled" | "resident";

export type InstanceConfig = {
  mode: InstanceMode;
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
  state: "starting" | "ready" | "busy" | "failed" | "crashed" | "stopped";
  jobsServed: number;
  job?: string;
  failures: number;
  digest?: string;
  sandbox?: string;
  nextRestartAt?: string;
  idleSince?: string;
  startedAt?: string;
  updatedAt?: string;
  error?: { code: string; message: string };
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

type ManagedInstance = {
  record: InstanceRecord;
  config: InstanceConfig;
  root: string;
  sandbox: Sandbox;
};

export type PersistedInstance = {
  id: string; station: string; mode: "pooled" | "resident"; digest: string; state: InstanceRecord["state"];
  sandbox: string; job?: string | null; jobs_served: number; failures: number; next_restart_at?: string | null;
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
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return invalid(field);
  return Math.ceil(value * 1000);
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
      return { healthEveryMs: read("health_every_s", defaults.healthEveryMs / 1000), idleTtlMs: read("idle_ttl_s", defaults.idleTtlMs / 1000), backoffBaseMs: read("backoff_base_s", defaults.backoffBaseMs / 1000), backoffMaxMs: read("backoff_max_s", defaults.backoffMaxMs / 1000) };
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

  private async startResident(station: string, machine: Record<string, any>, config: InstanceConfig, digest: string): Promise<ManagedInstance> {
    const id = this.context.ids.new("inst");
    const root = join(this.base, id);
    for (const path of [join(root, "job", "in"), join(root, "job", "out"), join(root, "job", "ctl"), join(root, "workspace"), join(root, "main", "ctl"), join(root, "main", "out"), join(root, "logs"), join(root, "state")]) mkdirSync(path, { recursive: true });
    const runtime = machine.runtime ?? {};
    const image = typeof runtime.image === "string" ? runtime.image : "local";
    const factoryctl = await installFactoryctl(this.context.root);
    const spec: SandboxSpec = {
      name: `mao-inst-${id}`, image, command: config.command,
      mounts: [
        { source: join(root, "job", "in"), target: "/factory/in", readonly: true },
        { source: join(root, "job", "out"), target: "/factory/out", readonly: false },
        { source: join(root, "job", "ctl"), target: "/factory/ctl", readonly: false },
        { source: join(root, "main"), target: "/factory/instance", readonly: false },
        { source: join(root, "state"), target: "/factory/state", readonly: false },
        { source: join(root, "workspace"), target: "/workspace", readonly: false },
        { source: factoryctl, target: "/opt/factory/bin/factoryctl", readonly: true },
      ],
      env: { FACTORY_INSTANCE: id, FACTORY_STATION: station, FACTORY_INSTANCE_CTL: "/factory/instance/ctl", FACTORY_STATE: "/factory/state" },
    };
    let sandbox: Sandbox | undefined;
    try {
      sandbox = await this.provider.open(spec);
      if (config.health.length) {
        const health = await sandbox.exec(config.health, { timeoutMs: config.healthTimeoutMs, stdout: join(root, "logs", "health.stdout"), stderr: join(root, "logs", "health.stderr") });
        if (health.timedOut || health.exitCode !== 0) throw new FactoryError("INSTANCE_UNHEALTHY", "实例健康检查失败", { instance: id, exit_code: health.exitCode });
      }
      const now = utcIso(this.context.clock.now());
      const record: InstanceRecord = { id, station, mode: "resident", state: "ready", jobsServed: 0, failures: 0, startedAt: now, idleSince: now, digest, sandbox: sandbox.name };
      const managed = { record, config, root, sandbox };
      this.active.set(id, managed);
      this.startControl(managed);
      await this.save(managed, ["instance.started", { instance: id, station, mode: "resident" }]);
      return managed;
    } catch (error) {
      this.active.delete(id);
      await this.stopControl(id);
      await sandbox?.close().catch(() => {});
      await this.provider.removeVolume?.(id).catch(() => false);
      rmSync(root, { recursive: true, force: true });
      throw error;
    }
  }

  private async recordResidentFailure(station: string, config: InstanceConfig, digest: string, error: unknown): Promise<void> {
    const now = this.now();
    const code = error instanceof FactoryError ? error.code : "INSTANCE_START_FAILED";
    const message = error instanceof Error ? error.message : String(error);
    const id = `${station}:failure-${this.context.ids.new("inst")}`;
    const managed: ManagedInstance = {
      record: { id, station, mode: "resident", state: "failed", jobsServed: 0, failures: 1, digest, nextRestartAt: new Date(Date.parse(now) + config.backoffBaseMs).toISOString(), startedAt: now, updatedAt: now, error: { code, message } },
      config, root: "", sandbox: { name: id, alive: () => false, exec: async () => ({ exitCode: 1, timedOut: false, durationMs: 0 }), close: async () => {} },
    };
    this.active.set(id, managed);
    await this.save(managed, ["instance.failed", { instance: id, station, code, reason: message }]);
  }

  async reconcile(snapshot: Snapshot = this.snapshot): Promise<{ started: string[]; stopped: string[]; failed: string[] }> {
    await this.recover();
    const result = { started: [] as string[], stopped: [] as string[], failed: [] as string[] };
    const now = this.context.clock.now();
    const maintenance = this.maintenance();
    const desired = new Set<string>();
    for (const station of this.desiredStations(snapshot)) {
      const found = await this.machineForStation(snapshot, station);
      if (!found || found.config.mode !== "resident") continue;
      if (unavailableServiceOperator(snapshot, station, snapshot.spec(station), found.machine.form)) continue;
      desired.add(station);
      const { machine, config } = found;
      const digest = JSON.stringify({ station, machine, command: config.command });
      const resident = [...this.active.values()].find((instance) => instance.record.station === station && instance.record.mode === "resident" && instance.record.state !== "stopped");
      if (!resident) {
        try { await this.startResident(station, machine, config, digest); result.started.push(station); } catch (error) { await this.recordResidentFailure(station, config, digest, error); result.failed.push(station); }
        continue;
      }
      const currentDigest = resident.record.digest;
      if (currentDigest && currentDigest !== digest && !resident.record.job) {
        await this.stop(resident.record.id, "replaced");
        result.stopped.push(resident.record.id);
        try { await this.startResident(station, machine, config, digest); result.started.push(station); } catch (error) { await this.recordResidentFailure(station, config, digest, error); result.failed.push(station); }
        continue;
      }
      const age = now.getTime() - Date.parse(resident.record.startedAt ?? now.toISOString());
      const last = Date.parse(resident.record.idleSince ?? resident.record.startedAt ?? now.toISOString());
      if (resident.record.state === "failed" && Date.parse(resident.record.nextRestartAt ?? now.toISOString()) <= now.getTime()) {
        await this.stop(resident.record.id, "restarted");
        try { await this.startResident(station, machine, config, digest); result.started.push(station); } catch (error) { await this.recordResidentFailure(station, config, digest, error); result.failed.push(station); }
        continue;
      }
      if (resident.record.state === "ready" || resident.record.state === "busy") {
        let healthy = true;
        if (resident.sandbox.alive) healthy = await Promise.resolve(resident.sandbox.alive()).catch(() => false);
        if (healthy && config.health.length && (!resident.record.idleSince || now.getTime() - last >= Math.max(config.healthEveryMs, maintenance.healthEveryMs))) {
          const check = await resident.sandbox.exec(config.health, { timeoutMs: config.healthTimeoutMs, stdout: join(resident.root, "logs", "health.stdout"), stderr: join(resident.root, "logs", "health.stderr") });
          healthy = !check.timedOut && check.exitCode === 0;
        }
        if (!healthy) {
          resident.record.state = "failed";
          resident.record.failures += 1;
          resident.record.error = { code: "INSTANCE_DIED", message: "实例主进程已退出或健康检查失败" };
          resident.record.nextRestartAt = new Date(now.getTime() + Math.min(maintenance.backoffBaseMs * 2 ** Math.max(0, resident.record.failures - 1), maintenance.backoffMaxMs)).toISOString();
          if (resident.record.failures >= config.restartMax) {
            resident.record.state = "crashed";
            resident.record.nextRestartAt = undefined;
            await this.save(resident, ["instance.crashed", { instance: resident.record.id, station, failures: resident.record.failures }]);
          } else {
            await this.save(resident, ["instance.failed", { instance: resident.record.id, station, code: resident.record.error.code, reason: resident.record.error.message }]);
          }
          await this.stopControl(resident.record.id);
          await resident.sandbox.close();
          result.failed.push(station);
          continue;
        }
        if (age >= maintenance.backoffMaxMs) resident.record.failures = 0;
      }
    }
    for (const resident of [...this.active.values()]) {
      if (resident.record.mode === "resident" && !desired.has(resident.record.station) && !resident.record.job) {
        await this.stop(resident.record.id, "removed");
        result.stopped.push(resident.record.id);
      }
      if (resident.record.mode === "pooled" && resident.record.state === "ready" && resident.record.idleSince && now.getTime() - Date.parse(resident.record.idleSince) >= maintenance.idleTtlMs) {
        await this.stop(resident.record.id, "idle");
        result.stopped.push(resident.record.id);
      }
    }
    return result;
  }

  async recover(): Promise<void> {
    this.recovered ??= this.recoverPersisted().catch((error) => { this.recovered = undefined; throw error; });
    return this.recovered;
  }

  private async recoverPersisted(): Promise<void> {
    await this.hydratePersisted();
    for (const managed of [...this.active.values()]) {
      if (managed.record.state === "stopped") continue;
      if (managed.record.mode === "pooled") { await this.stop(managed.record.id, "recovered"); continue; }
      if (managed.record.job) managed.record.job = undefined;
      const alive = managed.sandbox.alive ? await Promise.resolve(managed.sandbox.alive()).catch(() => false) : true;
      if (!alive) {
        managed.record.state = "failed";
        managed.record.failures += 1;
        managed.record.error = { code: "INSTANCE_DIED", message: "实例恢复时主进程不可用" };
        managed.record.nextRestartAt = utcIso(this.context.clock.now());
        await this.save(managed, ["instance.failed", { instance: managed.record.id, station: managed.record.station, code: "INSTANCE_DIED", reason: "recover" }]);
      } else {
        managed.record.state = "ready";
        managed.record.idleSince = utcIso(this.context.clock.now());
        await this.save(managed, ["instance.released", { instance: managed.record.id, job: null, reset: false }]);
      }
    }
  }

  private async hydratePersisted(): Promise<void> {
    const rows = (await this.rows()).filter((row) => row.state !== "stopped");
    for (const row of rows) {
      if (this.active.has(row.id)) continue;
      const found = await this.machineForStation(this.snapshot, row.station);
      if (!found || found.config.mode !== row.mode) {
        await this.persistRecovered(row, "stopped", { code: "INSTANCE_LOST", message: "实例配置已不存在" });
        continue;
      }
      const root = join(this.base, row.id);
      for (const path of [join(root, "job", "in"), join(root, "job", "out"), join(root, "job", "ctl"), join(root, "workspace"), join(root, "main", "ctl"), join(root, "main", "out"), join(root, "logs"), join(root, "state")]) mkdirSync(path, { recursive: true });
      if (row.mode === "pooled") {
        await this.persistRecovered(row, "stopped", { code: "INSTANCE_RECOVERED", message: "pooled 实例在进程恢复时销毁" });
        continue;
      }
      const runtime = found.machine.runtime ?? {};
      const factoryctl = await installFactoryctl(this.context.root);
      const spec: SandboxSpec = {
        name: row.sandbox || `mao-inst-${row.id}`, image: typeof runtime.image === "string" ? runtime.image : "local", command: found.config.command,
        mounts: [
          { source: join(root, "job", "in"), target: "/factory/in", readonly: true },
          { source: join(root, "job", "out"), target: "/factory/out", readonly: false },
          { source: join(root, "job", "ctl"), target: "/factory/ctl", readonly: false },
          { source: join(root, "main"), target: "/factory/instance", readonly: false },
          { source: join(root, "state"), target: "/factory/state", readonly: false },
          { source: join(root, "workspace"), target: "/workspace", readonly: false },
          { source: factoryctl, target: "/opt/factory/bin/factoryctl", readonly: true },
        ],
        env: { FACTORY_INSTANCE: row.id, FACTORY_STATION: row.station, FACTORY_INSTANCE_CTL: "/factory/instance/ctl", FACTORY_STATE: "/factory/state" },
      };
      try {
        const sandbox = found.config.mode === "resident" && this.provider.attach ? await this.provider.attach(spec) : await this.provider.open(spec);
        const record: InstanceRecord = {
          id: row.id, station: row.station, mode: row.mode, state: row.state, jobsServed: row.jobs_served,
          failures: row.failures, digest: row.digest, sandbox: row.sandbox, job: row.job ?? undefined,
          nextRestartAt: row.next_restart_at ?? undefined, idleSince: row.idle_since ?? undefined,
          startedAt: row.started_at, updatedAt: row.updated_at, error: row.error ? JSON.parse(row.error) : undefined,
        };
        const managed = { record, config: found.config, root, sandbox };
        this.active.set(row.id, managed);
        this.startControl(managed);
      } catch {
        await this.persistRecovered(row, "failed", { code: "INSTANCE_LOST", message: "实例恢复时无法连接" });
      }
    }
  }

  async restart(ref: string): Promise<InstanceRecord> {
    let managed = this.active.get(ref) ?? [...this.active.values()].find((instance) => instance.record.station === ref);
    if (!managed) {
      const row = (await this.rows()).find((item) => item.state === "stopped" && (item.id === ref || item.station === ref));
      if (row && row.mode === "resident") {
        const found = await this.machineForStation(this.snapshot, row.station);
        if (found) {
          const root = join(this.base, row.id);
          for (const path of [join(root, "job", "in"), join(root, "job", "out"), join(root, "job", "ctl"), join(root, "workspace"), join(root, "main", "ctl"), join(root, "main", "out"), join(root, "state"), join(root, "logs")]) mkdirSync(path, { recursive: true });
          managed = {
            config: found.config, root,
            sandbox: { name: row.sandbox, alive: () => false, exec: async () => ({ exitCode: 1, timedOut: false, durationMs: 0 }), close: async () => {} },
            record: { id: row.id, station: row.station, mode: row.mode, state: "failed", jobsServed: row.jobs_served, failures: row.failures, digest: row.digest, sandbox: row.sandbox, startedAt: row.started_at, updatedAt: row.updated_at, error: undefined },
          };
          this.active.set(row.id, managed);
        }
      }
    }
    if (!managed) throw new FactoryError("INSTANCE_NOT_FOUND", "找不到实例", { ref });
    managed.record.failures = 0;
    managed.record.error = undefined;
    managed.record.nextRestartAt = utcIso(this.context.clock.now());
    if (managed.record.job) throw new FactoryError("INSTANCE_BUSY", "实例正在执行任务", { ref });
    if (managed.record.mode === "pooled") {
      await this.stop(managed.record.id, "restarted");
      return structuredClone(managed.record);
    }
    managed.record.state = "failed";
    await this.stopControl(managed.record.id);
    await managed.sandbox.close();
    await this.save(managed, ["instance.failed", { instance: managed.record.id, station: managed.record.station, code: "INSTANCE_RESTART_REQUESTED", reason: "restarted" }]);
    return structuredClone(managed.record);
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

  private async persistRecovered(row: PersistedInstance, state: "stopped" | "failed", error: NonNullable<InstanceRecord["error"]>): Promise<void> {
    const record = { ...this.recordFromRow(row), state, job: undefined, error };
    if (state === "failed") record.failures += 1;
    await this.saveRecord(record, [state === "stopped" ? "instance.stopped" : "instance.failed", {
      instance: row.id, station: row.station, code: error.code, reason: "recovered",
    }]);
  }

  private save(instance: ManagedInstance, event?: InstanceEvent): Promise<void> {
    return this.saveRecord(instance.record, event);
  }

  private async saveRecord(record: InstanceRecord, event?: InstanceEvent): Promise<void> {
    const context = this.context;
    record.updatedAt = this.now();
    if ("db" in context) {
      context.db.transaction(() => {
        this.persist(context, record);
        if (event) this.event(context, event[0], event[1]);
      })();
    } else {
      await context.save(record, event);
    }
  }

  private rows(): PersistedInstance[] | Promise<PersistedInstance[]> {
    const context = this.context;
    return "db" in context
      ? context.db.query<PersistedInstance>("SELECT id,station,mode,digest,state,sandbox,job,jobs_served,failures,next_restart_at,idle_since,started_at,updated_at,error FROM instances ORDER BY id").all()
      : context.list();
  }

  private recordFromRow(row: PersistedInstance): InstanceRecord {
    let error: InstanceRecord["error"];
    try { error = row.error ? JSON.parse(row.error) : undefined; } catch { error = { code: "INSTANCE_RECORD_INVALID", message: "实例状态记录无法解析" }; }
    return {
      id: row.id, station: row.station, mode: row.mode, state: row.state, jobsServed: Number(row.jobs_served),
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
    for (const managed of this.active.values()) records.set(managed.record.id, structuredClone(managed.record));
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
    if (input.instanceId && (!managed || managed.record.station !== station || managed.record.state === "stopped")) {
      throw new FactoryError("EMIT_INVALID", "实例不存在或不属于该工位", { reason: "instance", instance: input.instanceId, station });
    }
    if (managed) {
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
    let total = 0;
    for (const name of names) {
      const path = join(input.source, name);
      const info = lstatSync(path);
      if (info.isSymbolicLink()) throw new FactoryError("EMIT_INVALID", "产出目录不能包含符号链接", { reason: "dir" });
      total += info.isFile() ? info.size : this.directorySize(path);
      if (total > 64 * 1024 * 1024) throw new FactoryError("EMIT_INVALID", "产出目录超过大小限制", { reason: "dir" });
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

  private directorySize(path: string): number {
    const info = lstatSync(path);
    if (info.isSymbolicLink()) throw new FactoryError("EMIT_INVALID", "产出目录不能包含符号链接", { reason: "dir" });
    if (info.isFile()) return info.size;
    if (!info.isDirectory()) return 0;
    return readdirSync(path).reduce((size, name) => size + this.directorySize(join(path, name)), 0);
  }

  async acquire(job: Job, station: string, machine: Record<string, any>, spec: SandboxSpec): Promise<InstanceLease> {
    await this.recover();
    const previous = this.locks.get(station);
    const current = (previous?.catch(() => {}) ?? Promise.resolve())
      .then(() => this.acquireInstance(job, station, machine, spec));
    this.locks.set(station, current);
    try { return await current; }
    finally { if (this.locks.get(station) === current) this.locks.delete(station); }
  }

  private async acquireInstance(job: Job, station: string, machine: Record<string, any>, spec: SandboxSpec): Promise<InstanceLease> {
    const config = instanceConfig(machine);
    if (config.mode === "once") throw new FactoryError("INSTANCE_INVALID", "once 机器不应申请实例租借", { reason: "once", station });
    // Job-specific mounts and environment values contain attempt identifiers
    // and must not prevent a pooled lease from reusing the same instance.
    // The machine declaration and command define the reusable instance
    // configuration and are stable across jobs.
    const digest = JSON.stringify({ station, machine, command: config.command });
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
      try {
        const sandbox = await this.provider.open(instanceSpec);
        if (config.health.length) {
          const health = await sandbox.exec(config.health, {
            timeoutMs: config.healthTimeoutMs,
            stdout: join(root, "logs", "health.stdout"),
            stderr: join(root, "logs", "health.stderr"),
          });
          if (health.timedOut || health.exitCode !== 0) {
            await sandbox.close();
            throw new FactoryError("INSTANCE_UNHEALTHY", "实例健康检查失败", { instance: id, exit_code: health.exitCode });
          }
        }
        const startedAt = this.now();
        managed = { config, root, sandbox, record: { id, station, mode: config.mode, state: "ready", jobsServed: 0, failures: 0, digest, sandbox: `mao-inst-${id}`, startedAt, updatedAt: startedAt } };
        this.active.set(id, managed);
        await this.save(managed, ["instance.started", { instance: id, station, mode: config.mode }]);
      } catch (error) {
        rmSync(root, { recursive: true, force: true });
        throw error;
      }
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
    const managed = this.active.get(lease.record.id);
    if (!managed) return;
    if (managed.record.job !== lease.jobId) return;
    managed.record.jobsServed += 1;
    const jobId = managed.record.job;
    managed.record.job = undefined;
    clearDirectory(join(managed.root, "job", "in"));
    clearDirectory(join(managed.root, "job", "out"));
    clearDirectory(join(managed.root, "job", "ctl"));
    if (destroy) {
      managed.record.state = "stopped";
      await this.save(managed, ["instance.stopped", { instance: managed.record.id, station: managed.record.station, reason: "timeout" }]);
      await this.stopControl(managed.record.id);
      await managed.sandbox.close();
      this.active.delete(managed.record.id);
      return;
    }
    if (managed.config.mode === "pooled" && managed.config.reset.length) {
      const logs = join(managed.root, "logs", `reset-${managed.record.jobsServed}.stdout`);
      const result = await managed.sandbox.exec(managed.config.reset, { timeoutMs: managed.config.resetTimeoutMs, stdout: logs, stderr: `${logs}.err` });
      if (result.timedOut || result.exitCode !== 0) {
        managed.record.state = "failed";
        managed.record.failures += 1;
        managed.record.error = { code: "SERVICE_FAILED", message: "instance reset failed" };
        await this.save(managed, ["instance.failed", { instance: managed.record.id, station: managed.record.station, code: "SERVICE_FAILED", reason: "reset" }]);
        await this.stopControl(managed.record.id);
        await managed.sandbox.close();
        this.active.delete(managed.record.id);
        return;
      }
    }
    if (managed.config.health.length) {
      const health = await managed.sandbox.exec(managed.config.health, { timeoutMs: managed.config.healthTimeoutMs, stdout: join(managed.root, "logs", "health.stdout"), stderr: join(managed.root, "logs", "health.stderr") });
      if (health.timedOut || health.exitCode !== 0) {
        managed.record.state = "failed";
        managed.record.failures += 1;
        managed.record.error = { code: "INSTANCE_UNHEALTHY", message: "instance health check failed" };
        await this.save(managed, ["instance.failed", { instance: managed.record.id, station: managed.record.station, code: "INSTANCE_UNHEALTHY", reason: "health" }]);
        await this.stopControl(managed.record.id);
        await managed.sandbox.close();
        this.active.delete(managed.record.id);
        return;
      }
    }
    managed.record.state = "ready";
    managed.record.idleSince = this.now();
    managed.record.error = undefined;
    await this.save(managed, ["instance.released", { instance: managed.record.id, job: jobId, reset: managed.config.mode === "pooled" }]);
  }

  async stop(ref: string, reason: "idle" | "replaced" | "removed" | "manual" | "reset" | "timeout" | "recovered" | "restarted" = "manual"): Promise<InstanceRecord | undefined> {
    const managed = this.active.get(ref) ?? [...this.active.values()].find((instance) => instance.record.station === ref);
    if (!managed) return undefined;
    managed.record.state = "stopped";
    await this.save(managed, ["instance.stopped", { instance: managed.record.id, station: managed.record.station, reason }]);
    await this.stopControl(managed.record.id);
    await managed.sandbox.close();
    this.active.delete(managed.record.id);
    return structuredClone(managed.record);
  }

  async close(): Promise<void> {
    const all = [...this.active.values()];
    this.active.clear();
    for (const managed of all) {
      await this.stopControl(managed.record.id);
      await managed.sandbox.close();
    }
  }
}
