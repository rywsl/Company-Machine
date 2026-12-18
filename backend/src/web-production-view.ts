import { authoredMachineDefinition } from "./authored-machine";
import { browserMachineDefinition } from "./browser-machine";
import type { BusinessUnit } from "./models";
import { sanitizePortableValue } from "./portable-sanitizer";
import { resolveArchitecturePorts, type ArchitectureValidation, type BusinessArchitecture, type ProductionPort } from "./production-architecture";
import { buildInClause } from "./sql";
import type { AsyncStateDatabase, StateDatabase } from "./state-database";

function portView(port: ProductionPort) {
  const schema = port.schema as { title?: unknown } | undefined;
  return { id: port.portId, label: typeof schema?.title === "string" ? schema.title : port.portId,
    kind: port.artifactKind ?? port.materialKind, required: port.required !== false };
}

/** Web only. Keep the execution graph, publication snapshots and portable packages unchanged. */
export async function webProductionView(db: StateDatabase | AsyncStateDatabase, architecture: BusinessArchitecture,
  visibleUnits: BusinessUnit[], validation: ArchitectureValidation) {
  const units = visibleUnits.filter(unit => unit.businessSystemId === architecture.systemId);
  const byId = new Map(units.map(unit => [unit.id, unit]));
  const visible = buildInClause([...byId.keys()]);
  const [grants, skills, inactive] = await Promise.all([
    db.query<{ unit_id: string; binding_name: string; kind: string; resource_id: string }>(`
      SELECT unit_id,binding_name,kind,resource_id FROM business_resource_grants
      WHERE revoked_at IS NULL AND unit_id IN (${visible.sql}) ORDER BY unit_id,binding_name`).all(...visible.params),
    db.query<{ unit_id: string; skill_key: string; version_id: string }>(`
      SELECT h.unit_id,h.skill_key,h.version_id FROM operator_skill_heads h
      JOIN operator_skill_versions v ON v.id=h.version_id AND v.unit_id=h.unit_id AND v.skill_key=h.skill_key
      WHERE v.business_system_id=? AND h.unit_id IN (${visible.sql}) ORDER BY h.unit_id,h.skill_key`)
      .all(architecture.systemId, ...visible.params),
    db.query<{ unit_id: string; skill_key: string; version_id: string; created_at: string }>(`
      SELECT unit_id,skill_key,version_id,created_at FROM (
        SELECT v.unit_id,v.skill_key,v.id AS version_id,v.created_at,
          ROW_NUMBER() OVER (PARTITION BY v.unit_id ORDER BY v.created_at DESC,v.id DESC) AS position_in_unit
        FROM operator_skill_versions v LEFT JOIN operator_skill_heads h ON h.unit_id=v.unit_id AND h.skill_key=v.skill_key
        WHERE v.business_system_id=? AND v.unit_id IN (${visible.sql}) AND (h.version_id IS NULL OR h.version_id<>v.id)
      ) earlier WHERE position_in_unit<=10 ORDER BY unit_id,created_at DESC,version_id DESC`)
      .all(architecture.systemId, ...visible.params),
  ]);
  const resources = (id: string) => grants.filter(g => g.unit_id === id).map(g => ({
    name: g.binding_name, kind: g.kind,
    ...(g.kind === "machine" && byId.get(g.resource_id)?.kind === "machine" && { machineId: g.resource_id }),
  }));
  const { outputs } = resolveArchitecturePorts(architecture);
  const stations = architecture.units.map((station, index) => {
    const operator = byId.get(station.primaryOperatorId);
    const readiness = validation.machineReadiness[index];
    return {
      id: station.unitId, operatorId: station.primaryOperatorId, operatorName: operator?.name,
      operatorStatus: operator?.status, machineId: station.primaryMachineId, purpose: station.purpose,
      design: station.design, agentOnlyReason: station.automation?.agentOnlyReason,
      ready: readiness.ready, problem: !readiness.ready ? readiness.message : undefined,
      inputs: station.inputs.map(portView),
      outputs: outputs.filter(item => item.unit === station).map(({ port, required, systemPorts }) => ({
        ...portView(port), required, phaseKey: port.phaseKey,
        acceptance: [port, ...systemPorts].flatMap(p => p.acceptance == null ? [] : [p.acceptance]),
      })),
      skills: skills.filter(skill => skill.unit_id === station.primaryOperatorId)
        .map(skill => ({ name: skill.skill_key, version: skill.version_id })),
      inactiveSkills: inactive.filter(skill => skill.unit_id === station.primaryOperatorId)
        .map(skill => ({ name: skill.skill_key, version: skill.version_id, createdAt: skill.created_at })),
      resources: resources(station.primaryOperatorId),
    };
  });
  const machines = units.filter(unit => unit.kind === "machine" && (unit.status !== "archived"
    || stations.some(station => station.machineId === unit.id))).map(unit => {
    const authored = authoredMachineDefinition(unit);
    const browser = browserMachineDefinition(unit);
    return {
      id: unit.id, name: unit.name, status: unit.status, resources: resources(unit.id),
      kind: browser ? "browser" : authored ? "authored" : "other",
      usage: authored?.usage ?? browser?.usage, version: authored?.sourceRef,
      tools: authored?.tools?.map(tool => tool.name) ?? [],
    };
  });
  return sanitizePortableValue({ revisionId: architecture.revisionId, stations, machines }, []);
}
