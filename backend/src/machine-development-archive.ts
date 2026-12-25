import {
  machineIdentifier, machineObject, parseMachineManifest, parseMachineScope,
  type MachineDevelopmentState,
} from "./machine-development-types";
import type { AsyncStateDatabase } from "./state-database";
import { webLifecycle } from "./machine-web-policy";

const ref = /^cas:\/\/sha256:[0-9a-f]{64}$/;
const digest = /^sha256:[0-9a-f]{64}$/;
const commit = /^[0-9a-f]{40}$/;
type SourceUnit = { id: string; projectId?: string };
type PortableMachine = {
  machineId: string;
  gitBundleRef: string;
  restored?: NonNullable<MachineDevelopmentState["restored"]>;
};

export function validateMachineDevelopmentArchive(value: unknown, units: readonly SourceUnit[]): PortableMachine[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > units.length) throw new Error("invalid Machine development archive");
  const remaining = new Map(units.map(unit => [unit.id, unit]));
  return value.map(item => {
    const entry = machineObject(item);
    const gitBundleRef = entry?.gitBundleRef;
    const machineId = entry?.machineId;
    const unit = typeof machineId === "string" ? remaining.get(machineId) : undefined;
    if (!entry || !unit || typeof gitBundleRef !== "string" || !ref.test(gitBundleRef)) throw new Error("invalid Machine development archive entry");
    remaining.delete(unit.id);
    if (entry.restored === undefined) return { machineId: unit.id, gitBundleRef };
    const release = machineObject(entry.restored);
    if (!release || !machineIdentifier(release.id) || release.machineId !== unit.id || release.projectId !== unit.projectId
      || !machineIdentifier(release.businessSystemId) || typeof release.commit !== "string" || !commit.test(release.commit)
      || typeof release.imageDigest !== "string" || !digest.test(release.imageDigest) || typeof release.sourceRef !== "string" || !ref.test(release.sourceRef)) {
      throw new Error("invalid Machine development archive release");
    }
    const scope = parseMachineScope(release.scope);
    const runtime = parseMachineManifest(release.runtime);
    if (scope.publishers.length) throw new Error("Machine development archive contains publisher grants");
    return { machineId: unit.id, gitBundleRef, restored: { machineId: unit.id, id: release.id, businessSystemId: release.businessSystemId,
      projectId: unit.projectId, commit: release.commit, sourceRef: release.sourceRef, imageDigest: release.imageDigest,
      scope, runtime, ...(release.lifecycle!==undefined && {lifecycle:webLifecycle(runtime,release.lifecycle,true).lifecycle}) } };
  });
}

export async function restoreMachineDevelopmentArchive(db: AsyncStateDatabase, systemId: string, archive: readonly PortableMachine[],
  machines: ReadonlyMap<string, string>, projects: ReadonlyMap<string, string>) {
  for (const { machineId: old, gitBundleRef, restored } of archive) {
    const machineId = machines.get(old);
    if (!machineId) throw new Error("Machine development archive refers outside the installation");
    const state: MachineDevelopmentState = { decisions: [], editors: [], releases: [], gitBundleRef,
      restored: restored && { ...restored, machineId, businessSystemId: systemId,
        projectId: restored.projectId ? projects.get(restored.projectId) : undefined } };
    await db.query("INSERT INTO machine_development(machine_id,business_system_id,revision,state) VALUES (?,?,1,?)")
      .run(machineId, systemId, JSON.stringify(state));
  }
}
