import type { BusinessUnit } from "./models";
import { parseBusinessArchitecture, resolveArchitecturePorts } from "./production-architecture";
import { productionQuality, reviewerBinding } from "./production-quality";

type Json = Record<string, unknown>;
const record = (value: unknown): Json | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Json : undefined;
const rows = (values: unknown): Json[] => Array.isArray(values) ? values.filter(item => record(item)) : [];

/** Resolve references within this archive member before any buyer IDs are allocated. */
export function validatePortableReviewers(document: Json) {
  const system = record(document.system);
  const metadata = record(system?.metadata);
  const raw = record(metadata?.productionArchitecture ?? metadata?.production_architecture);
  if (!raw) return;
  const hasQuality = (port: Json) => {
    const result = productionQuality([{ portId: "", acceptance: port.acceptance }], "");
    return Boolean(result.policy || result.errors.length);
  };
  if (![...rows(raw.systemOutputs), ...rows(raw.units).flatMap(unit => rows(unit.outputs))].some(hasQuality)) return;
  const systemId = system?.id;
  if (typeof systemId !== "string") throw new Error("invalid portable reviewer system");
  const architecture = parseBusinessArchitecture(raw, systemId, { allowLegacy: true });
  if (!architecture) throw new Error("invalid portable reviewer architecture");
  const projects = new Set(rows(document.projects).map(project => project.id));
  const machines = new Map<string, BusinessUnit>();
  for (const unit of rows(document.units)) {
    if (unit.kind !== "machine" || typeof unit.id !== "string" || !projects.has(unit.projectId)) continue;
    if (unit.businessSystemId !== undefined && unit.businessSystemId !== systemId) continue;
    machines.set(unit.id, { ...unit, businessSystemId: systemId, metadata: record(unit.metadata) ?? {} } as BusinessUnit);
  }
  const { outputs } = resolveArchitecturePorts(architecture);
  const bound = new Set(outputs.flatMap(entry => entry.systemPorts));
  if (architecture.systemOutputs.some(port => !bound.has(port) && hasQuality(port))) {
    throw new Error("invalid portable reviewer output");
  }
  for (const { unit, port, systemPorts } of outputs) {
    const { policy, errors } = productionQuality([port, ...systemPorts], unit.primaryMachineId);
    const reviewer = policy?.reviewer;
    if (errors.length || reviewer && !reviewerBinding(reviewer, machines.get(reviewer.machineId), systemId)) {
      throw new Error("invalid portable reviewer binding: use an independent Machine from the same business system");
    }
  }
}
