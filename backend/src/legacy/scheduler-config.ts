import { FactoryError } from "./errors";
import { nonnegative, parseAdmission, parsePools, resources, type AdmissionConfig, type Pools, type Resources } from "./scheduler-protections";
import type { Snapshot } from "./snapshot";

export interface SchedulerConfig extends AdmissionConfig {
  pools?: Pools;
  wip?: Array<{ station: string; max: number }>;
  run_cap?: number | null;
  cron?: boolean;
}

export interface Demand extends Resources { pool: string; }

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function parseSchedulerConfig(value: unknown): SchedulerConfig {
  const invalid = (reason: string): never => {
    throw new FactoryError("SCHEDULER_CONFIG_INVALID", "调度器配置不合法", { reason });
  };
  if (!object(value)) return invalid("配置必须为对象");
  const result: SchedulerConfig = {};
  if (value.pools !== undefined) result.pools = parsePools(value.pools, "pools");
  if (value.wip !== undefined) {
    if (!Array.isArray(value.wip)) return invalid("wip 必须为列表");
    result.wip = value.wip.map((item) => {
      if (!object(item) || typeof item.station !== "string" || !item.station || !nonnegative(item.max, true)) {
        return invalid("wip 条目需要 station 和非负整数 max");
      }
      return { station: item.station, max: item.max };
    });
  }
  if (value.run_cap !== undefined) {
    if (value.run_cap !== null && !nonnegative(value.run_cap, true)) return invalid("run_cap");
    result.run_cap = value.run_cap;
  }
  if (value.cron !== undefined) {
    if (typeof value.cron !== "boolean") return invalid("cron");
    result.cron = value.cron;
  }
  return { ...result, ...parseAdmission(value, result.pools) };
}

export function stationDemand(station: string, snapshot: Snapshot): Resources & { pool?: string } {
  const stationSpec = snapshot.spec(station);
  const machine = snapshot.spec(snapshot.key("Machine", stationSpec.machine));
  const policy = snapshot.spec(snapshot.key("Policy", stationSpec.policy));
  const declaration = { ...machine.runtime?.resources, ...policy.resources };
  const invalid = (key: string) => new FactoryError("SCHEDULER_RESOURCE_INVALID", "工位资源格式不合法", { station, key });
  const cpu = declaration.cpus ?? 0;
  if (!nonnegative(cpu)) throw invalid("cpus");
  const ram = declaration.memory;
  const match = typeof ram === "string" ? /^(\d+)(Mi|Gi)$/.exec(ram) : null;
  if (ram !== undefined && ram !== 0 && !match) throw invalid("memory");
  const memoryMb = match ? Number(match[1]) * (match[2] === "Gi" ? 1024 : 1) : 0;
  if (!nonnegative(memoryMb, true)) throw invalid("memory");
  const gpuValue = declaration.gpu ?? "none";
  const gpu = typeof gpuValue === "string" ? gpuValue === "none" || gpuValue === "" ? 0 : 1 : gpuValue;
  if (!nonnegative(gpu, true)) throw invalid("gpu");
  return { cpu, memoryMb, gpu, pool: typeof policy.resources?.pool === "string" ? policy.resources.pool : undefined };
}

export function assignSchedulerPool(config: SchedulerConfig, station: string, need: Resources & { pool?: string }, line?: string): Demand {
  const matched = config.compartments?.find((compartment) => need.pool
    ? compartment.name === need.pool : compartment.match.line === line);
  if (need.pool && need.pool !== "*" && !matched) {
    throw new FactoryError("SCHEDULER_CAPACITY_UNSET", "调度隔舱未配置", { station, pool: need.pool });
  }
  const demand = { ...need, pool: matched?.name ?? "*" };
  for (const [field, resource] of resources) {
    if (demand[field] > 0 && (config.pools?.[resource] === undefined || (matched && matched.pools[resource] === undefined))) {
      throw new FactoryError("SCHEDULER_CAPACITY_UNSET", "调度资源容量未配置", { station, resource, pool: demand.pool });
    }
  }
  return demand;
}
