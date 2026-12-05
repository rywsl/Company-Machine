import { authoredMachineForCaller, type AuthoredMachineRuntime } from "./authored-machine";
import { hasBusinessResourceGrant } from "./business-resource-grants";
import type { AsyncBusinessStore } from "./async-db";
import type { SqliteStore } from "./db";
import { FactoryError } from "./legacy/errors";
import type { BusinessUnit, UnitRun } from "./models";

/** Capabilities of a single claimed Operator attempt. The guest supplies only the target and input. */
export function operatorMachines(
  runtime: AuthoredMachineRuntime | undefined, store: SqliteStore | AsyncBusinessStore, unit: BusinessUnit,
  attempt: UnitRun, ownerToken: string, active: () => boolean | Promise<boolean>,
  log: (event: string, data: Record<string, unknown>) => unknown,
) {
  if (!runtime) return;
  const caller = { unitId: unit.id, unitRunId: attempt.id, runId: attempt.runId, businessSystemId: unit.businessSystemId, projectId: unit.projectId };
  return async (op: string, args: Record<string, unknown>, envelopeId: string) => {
    if (!await active()) throw new FactoryError("AUTHORED_MACHINE_CALL_ENDED", "Operator 工位已结束或已重新启动");
    if (op === "machine.list") {
      const after = args.after ?? "";
      if (typeof after !== "string" || after.length > 192) throw new FactoryError("CTL_REQUEST_INVALID", "Machine 列表游标无效");
      const db = store.db;
      const field = (type: "authoredMachine" | "browserMachine", key: "access" | "accountId") => db.dialect === "postgres"
        ? `u.metadata::jsonb -> '${type}' ->> '${key}'`
        : db.dialect === "mysql" ? `JSON_UNQUOTE(JSON_EXTRACT(u.metadata,'$.${type}.${key}'))` : `json_extract(u.metadata,'$.${type}.${key}')`;
      const grant = `EXISTS (SELECT 1 FROM business_resource_grants g WHERE g.kind='machine' AND g.unit_id=? AND g.resource_id=u.id AND g.revoked_at IS NULL)`;
      const ids = await db.query<{ id: string }>(`SELECT u.id FROM business_units u JOIN business_systems s ON s.id=u.business_system_id
        WHERE s.status='active' AND u.kind='machine' AND u.status='ready' AND u.id>?
        AND u.machine_ref LIKE 'cas://sha256:%' AND (${field("authoredMachine", "access")}='factory' OR u.business_system_id=? OR ${grant})
        ORDER BY u.id LIMIT 51`).all(after, caller.businessSystemId, caller.unitId);
      const rows = await Promise.all(ids.slice(0, 50).map(({ id }) => store.getBusinessUnit(id)));
      const items = rows.flatMap((machine) => {
        if (!machine) return [];
        const definition = authoredMachineForCaller(machine, caller.businessSystemId, true);
        return definition ? [{ id: machine.id, name: machine.name, systemId: machine.businessSystemId, access: definition.access, usage: definition.usage }] : [];
      });
      return { items, nextCursor: ids.length > 50 ? ids[49].id : null };
    }
    const { machineId, input } = args;
    const requestId = args.requestId ?? envelopeId;
    if (op !== "machine.call" || typeof machineId !== "string" || machineId.length > 192 || typeof requestId !== "string" || !/^[\w.:-]{1,128}$/.test(requestId)) {
      throw new FactoryError("CTL_REQUEST_INVALID", "Machine 调用需要 machineId 和有效的请求标识");
    }
    const machine = await store.getBusinessUnit(machineId);
    const grant = () => hasBusinessResourceGrant(store.db, caller.unitId, "machine", machineId);
    const normallyAllowed = machine && authoredMachineForCaller(machine, caller.businessSystemId);
    const accessGranted = Boolean(machine && !normallyAllowed && await grant());
    const allowed = normallyAllowed || machine && op === "machine.call" && authoredMachineForCaller(machine, caller.businessSystemId, accessGranted);
    const system = allowed && machine ? await store.getBusinessSystem(machine.businessSystemId) : undefined;
    const project = system?.status === "active" && machine?.projectId ? await store.getProject(machine.projectId) : undefined;
    if (op !== "machine.call" || !machine || !project) throw new FactoryError("AUTHORED_MACHINE_UNAVAILABLE", "当前 Operator 无法调用此 Machine");
    if (!project.sources.length && "listProjectSources" in store) project.sources = await store.listProjectSources(project.id);
    const detail = { ...caller, machineId, callId: envelopeId, name: machine.name };
    await log("operator.machine.call.started", detail);
    try {
      const output = await runtime.invoke({ machine, project, caller: { ...caller, ownerToken }, requestId, input, accessGranted,
        active: accessGranted ? async () => await active() && await grant() : active });
      await log("operator.machine.call.finished", detail);
      return { output };
    } catch (error) {
      await log("operator.machine.call.finished", { ...detail, status: "failed", error: error instanceof FactoryError ? error.code : "AUTHORED_MACHINE_FAILED" });
      throw error;
    }
  };
}
