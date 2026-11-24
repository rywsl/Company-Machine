import type { Artifact, UnitRun } from "./models";
import { canonicalBytes, digestBytes } from "./legacy/foundation";

export type BusinessGraphEdge = { source: string; target: string };
export type BusinessGraphSample = {
  id: string;
  edges?: BusinessGraphEdge[];
  units: Array<Pick<UnitRun, "unitId" | "status" | "inputs" | "outputs">>;
};
export type BusinessGraphInputChange = { runId: string; unitId: string; inputDigests: string[] };
type ShadowIssue = BusinessGraphInputChange & { reason: "material_inputs_changed" | "expected_input_change_not_observed" };
export type BusinessGraphShadowReport = {
  state: "passed" | "failed" | "not_performed";
  mode: "material_replay";
  sampleRunIds: string[];
  replayedUnits: number;
  uncoveredUnitIds: string[];
  omittedSampleUnitIds?: string[];
  issues: ShadowIssue[];
  acceptedInputChanges?: BusinessGraphInputChange[];
  reason?: "no_completed_runs" | "no_material_samples" | "incomplete_coverage" | "accepted_input_changes" | "omitted_sample_units";
};

export const businessGraphSampleLimit = 5;
export const businessGraphSampleRows = `SELECT id FROM business_runs
  WHERE business_system_id=? AND status='completed' ORDER BY created_at DESC,id DESC LIMIT ?`;

export function readBusinessGraphInputChanges(value: unknown): BusinessGraphInputChange[] | undefined {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 500) return undefined;
  const result: BusinessGraphInputChange[] = [];
  const seen = new Set<string>();
  for (const change of value) {
    if (!change || typeof change.runId !== "string" || !change.runId || typeof change.unitId !== "string" || !change.unitId
      || !Array.isArray(change.inputDigests) || change.inputDigests.length > 2048
      || change.inputDigests.some((item: unknown) => typeof item !== "string" || !/^sha256:[a-f0-9]{64}$/.test(item))) return undefined;
    const key = JSON.stringify([change.runId, change.unitId]);
    if (seen.has(key)) return undefined;
    seen.add(key);
    result.push({ runId: change.runId, unitId: change.unitId, inputDigests: change.inputDigests });
  }
  return result;
}

export function businessGraphSampleRefs(samples: readonly BusinessGraphSample[]): string[] {
  return [...new Set(samples.flatMap(({ units }) => units.flatMap(({ inputs, outputs }) => [...inputs, ...outputs])))];
}

export function businessGraphMaterialIdentity(record: Artifact | undefined, grants: ReadonlyArray<{ position: number; digest: string; size: number }>): string | undefined {
  if (record?.status !== "sealed") return undefined;
  const files = record.files ?? [];
  if (files.length !== grants.length || files.some((file, index) => {
    const grant = grants.find(({ position }) => position === index);
    return !grant || file.ref !== "cas://" + grant.digest || !/^sha256:[a-f0-9]{64}$/.test(grant.digest)
      || !Number.isSafeInteger(grant.size) || grant.size < 0 || (file.digest !== undefined && file.digest !== grant.digest);
  })) return undefined;
  return digestBytes(canonicalBytes({
    id: record.id, kind: record.kind, recordType: record.recordType ?? "material",
    files: [...grants].sort((left, right) => left.position - right.position),
  }));
}

export function businessGraphIncoming(edges: readonly BusinessGraphEdge[]): Map<string, string[]> {
  const result = new Map<string, string[]>();
  for (const { source, target } of edges) {
    const sources = result.get(target) ?? [];
    sources.push(source);
    result.set(target, sources);
  }
  return result;
}

export function mergeBusinessGraphInputs(base: readonly string[], upstream: readonly string[]): string[] {
  return [...new Set([...base, ...upstream])];
}

export function runBusinessGraphShadow(
  graph: Record<string, unknown>,
  samples: readonly BusinessGraphSample[],
  materials: ReadonlyMap<string, string>,
  expectedChanges: readonly BusinessGraphInputChange[] = [],
): BusinessGraphShadowReport {
  const nodes = (graph.nodes as Array<{ id: string }>).map(({ id }) => id);
  const candidateUnits = new Set(nodes);
  const incoming = businessGraphIncoming(graph.edges as BusinessGraphEdge[]);
  const issues: ShadowIssue[] = [];
  const acceptedInputChanges: BusinessGraphInputChange[] = [];
  const sampleRunIds: string[] = [];
  const covered = new Set<string>();
  const omittedSampleUnits = new Set<string>();
  let replayedUnits = 0;
  const normalize = (refs: readonly string[]) => [...new Set(refs.map((ref) => materials.get(ref) ?? ""))];
  const same = (left: readonly string[], right: readonly string[]) => left.length === right.length && left.every((ref, index) => ref === right[index]);
  const expected = new Map(expectedChanges.map((change) => [JSON.stringify([change.runId, change.unitId]), change]));

  for (const sample of samples) {
    if (!sample.edges || !sample.units.length || sample.units.some(({ status }) => status !== "completed")) continue;
    const baseline = businessGraphIncoming(sample.edges);
    const history = new Map(sample.units.map((unit) => [unit.unitId, unit]));
    const roots = sample.units.filter(({ unitId }) => !baseline.get(unitId)?.some((source) => history.has(source)));
    if (!roots.length) continue;
    const baseInputs = normalize(roots[0].inputs);
    if (baseInputs.includes("") || roots.some(({ inputs }) => !same(normalize(inputs), baseInputs))) continue;
    for (const unit of sample.units) {
      if (!candidateUnits.has(unit.unitId) && unit.outputs.some((ref) => materials.has(ref))) omittedSampleUnits.add(unit.unitId);
    }

    const replayed = new Map<string, string[]>();
    const pending = new Set(nodes);
    let advanced = true;
    while (pending.size && advanced) {
      advanced = false;
      for (const unitId of pending) {
        const upstream = incoming.get(unitId) ?? [];
        if (upstream.some((id) => !replayed.has(id))) continue;
        const witness = history.get(unitId);
        if (!witness) continue;
        const priorInputs = normalize(witness.inputs);
        const outputs = normalize(witness.outputs);
        if (priorInputs.includes("") || outputs.includes("")) continue;
        const originalUpstream = normalize((baseline.get(unitId) ?? []).flatMap((id) => history.get(id)?.outputs ?? []));
        const originalInputs = mergeBusinessGraphInputs(baseInputs, originalUpstream);
        if (!same(originalInputs, priorInputs)) continue;
        const actual = mergeBusinessGraphInputs(baseInputs, upstream.flatMap((id) => replayed.get(id) ?? []));
        pending.delete(unitId);
        advanced = true;
        if (!same(actual, priorInputs)) {
          const key = JSON.stringify([sample.id, unitId]);
          const declaration = expected.get(key);
          if (declaration && same(actual, declaration.inputDigests)) {
            acceptedInputChanges.push(declaration);
            expected.delete(key);
          } else {
            issues.push({ runId: sample.id, unitId, inputDigests: actual, reason: "material_inputs_changed" });
          }
          continue;
        }
        replayed.set(unitId, outputs);
        if (actual.length || outputs.length) {
          replayedUnits++;
          covered.add(unitId);
        }
      }
    }
    if ([...replayed.values()].some((output) => output.length) || (replayed.size && baseInputs.length)
      || issues.some(({ runId }) => runId === sample.id) || acceptedInputChanges.some(({ runId }) => runId === sample.id)) sampleRunIds.push(sample.id);
  }

  for (const declaration of expected.values()) issues.push({ ...declaration, reason: "expected_input_change_not_observed" });
  const uncoveredUnitIds = nodes.filter((id) => !covered.has(id));
  const reason = acceptedInputChanges.length ? "accepted_input_changes"
    : !samples.length ? "no_completed_runs" : !replayedUnits ? "no_material_samples"
      : omittedSampleUnits.size ? "omitted_sample_units" : uncoveredUnitIds.length ? "incomplete_coverage" : undefined;
  return {
    state: issues.length ? "failed" : reason ? "not_performed" : "passed",
    mode: "material_replay", sampleRunIds, replayedUnits, uncoveredUnitIds, issues, ...(reason ? { reason } : {}),
    ...(acceptedInputChanges.length ? { acceptedInputChanges } : {}),
    ...(omittedSampleUnits.size ? { omittedSampleUnitIds: [...omittedSampleUnits].sort() } : {}),
  };
}
