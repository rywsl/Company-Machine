import type { AuthoredMachineCaller, AuthoredMachineTool } from "./authored-machine";
import { canonicalBytes, digestBytes } from "./legacy/foundation";
import type { BusinessUnit, UnitRun } from "./models";
import { sameMachineProducerProof, type MachineProducerProof } from "./machine-provenance";

const digest = (value: unknown) => digestBytes(canonicalBytes(JSON.parse(JSON.stringify(value ?? null))));

export function callBinding(machine: BusinessUnit, caller: AuthoredMachineCaller, sourceRef: string, tool?: string,
  revisionId?: string, ownershipDigest?: string, database?: { mode: string; resourceId: string }) {
  return {
    machineId: machine.id, sourceSystemId: machine.businessSystemId, sourceProjectId: machine.projectId,
    sourceRef, tool: tool ?? null, revisionId: revisionId ?? null, ownershipDigest: ownershipDigest ?? null,
    definition: digest(machine.metadata.authoredMachine),
    operatorId: caller.unitId, unitRunId: caller.unitRunId, runId: caller.runId,
    systemId: caller.businessSystemId, projectId: caller.projectId ?? null,
    contract: digest([caller.productionContract ?? null, caller.unitInputs ?? []]),
    database: database ? digest([database.resourceId, database.mode]) : null,
  };
}

export function bindingDifference(saved: unknown, expected: ReturnType<typeof callBinding>) {
  if (!saved || typeof saved !== "object") return "missing-binding";
  return Object.keys(expected).find(key => (saved as Record<string, unknown>)[key] !== expected[key as keyof typeof expected]);
}

export function sharedOutputScope(tool?: AuthoredMachineTool) {
  if (tool?.productKinds?.length && tool.productKinds.every(kind => kind.trim())) return "caller-project";
  if (tool?.effects?.some(effect => !["read", "query", "none"].includes(effect))) return "declaration-required";
  return "output-only";
}

export const callRegistration = `
  SELECT u.production_contract, c.output, p.id AS caller_project,
    CASE WHEN EXISTS (SELECT 1 FROM business_resource_grants g WHERE g.unit_id=u.unit_id
        AND g.kind='machine' AND g.resource_id=? AND g.revoked_at IS NULL) THEN 1 ELSE 0 END AS granted
  FROM unit_runs u JOIN business_runs r ON r.id=u.run_id
  JOIN business_units b ON b.id=u.unit_id AND b.business_system_id=r.business_system_id
  JOIN business_systems s ON s.id=b.business_system_id AND s.status='active'
  LEFT JOIN projects p ON p.id=b.project_id AND p.business_system_id=s.id
  LEFT JOIN authored_machine_calls c ON c.id=?
  WHERE u.id=? AND u.attempt=? AND u.status='running' AND r.status IN ('running','queued','failed') AND b.status<>'archived'`;

export type RegistrationRow = { production_contract: string | null; output: string | null; caller_project: string | null; granted: number };
export type RegisteredCall = { proof: MachineProducerProof; projectId: string; shared: boolean;
  saved?: { registered?: string[]; [key: string]: unknown } };

export function verifyRegistration(row: RegistrationRow | null | undefined, machine: BusinessUnit, unit: UnitRun,
  systemId: string, proof: MachineProducerProof, products: readonly Record<string, unknown>[]): RegisteredCall {
  if (!row || !machine.projectId) throw new Error("MACHINE_OUTPUT_CONTEXT_INVALID");
  const shared = machine.businessSystemId !== systemId;
  // Legacy local producers are accepted on their own attempt only. They cannot authorize reuse.
  if (!row.output && !shared) return { proof, projectId: machine.projectId, shared };
  const saved = row.output && JSON.parse(row.output);
  if (!saved?.binding || saved.__maoMachineResult !== true || saved.binding.revisionId || !proof.operator
    || !Number.isSafeInteger(saved.attempt) || saved.attempt < 1 || saved.attempt > unit.attempt
    || digest(saved.products) !== digest(products) || !machine.machineRef) throw new Error("MACHINE_OUTPUT_RECEIPT_INVALID");
  const expected = callBinding(machine, { unitId: proof.operator, runId: unit.runId, unitRunId: unit.id, businessSystemId: systemId,
    projectId: row.caller_project ?? undefined, productionContract: row.production_contract, unitInputs: unit.inputs },
    machine.machineRef, saved.binding.tool, proof.revisionId, proof.ownershipDigest);
  const difference = bindingDifference(saved.binding, { ...expected, database: saved.binding.database });
  if (difference) throw new Error("MACHINE_OUTPUT_BINDING_CHANGED:" + difference);
  const definition = machine.metadata.authoredMachine as { access?: string; tools?: AuthoredMachineTool[] };
  if (shared) {
    const tool = definition.tools?.find(item => item.name === saved.binding.tool);
    if (!row.caller_project || machine.status !== "ready" || (definition.access !== "factory" && !Number(row.granted))
      || sharedOutputScope(tool) !== "caller-project" || products.some(item => !tool?.productKinds?.includes(String(item.kind)))) {
      throw new Error("MACHINE_SHARED_OUTPUT_UNAUTHORIZED");
    }
  }
  return { saved, shared, projectId: shared ? row.caller_project! : machine.projectId,
    proof: { ...proof, attempt: saved.attempt, sourceRef: machine.machineRef, sourceSystemId: machine.businessSystemId,
      ...(saved.binding.tool && { tool: saved.binding.tool }) } };
}

export const originalReceipt = "SELECT producer FROM unit_machine_products WHERE unit_run_id=? AND attempt=? AND artifact_id=? AND reused=0";
export function confirmExisting(receipt: { producer: string } | null | undefined, proof: MachineProducerProof, key: string, expected?: string) {
  if (!receipt || !sameMachineProducerProof(JSON.parse(receipt.producer), proof) || expected && key !== expected)
    throw new Error("MACHINE_OUTPUT_IDENTITY_CONFLICT");
}

export const sharedFileGrant = `SELECT a.id,a.ref FROM artifacts a JOIN artifact_file_grants f ON f.artifact_id=a.id
  WHERE a.project_id=? AND f.digest=? AND f.size=?`;
export function permittedInputFile(rows: { id: string; ref: string }[], inputs: string[]) {
  return rows.some(({ id, ref }) => inputs.includes(ref) || inputs.includes("artifact://" + id) || inputs.includes("material://" + id));
}
