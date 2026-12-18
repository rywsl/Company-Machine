import { operatorFeedback } from "./prompt-feedback";
import { canonicalBytes, digestBytes } from "./legacy/foundation";
import { isMachineProducerProof, sameMachineProducerProof, type MachineProducerProof } from "./machine-provenance";
import type { Artifact, BusinessUnit, UnitRun } from "./models";
import { operatorFaultContract } from "./operator-faults";
import { operatorOutputGate } from "./operator-output-gate";
import { BusinessRunContractError, BusinessRunParameterError } from "./business-run-parameters";
import { resolveArchitecturePorts } from "./production-architecture";
import { primaryMachineReadiness } from "./production-machine";
import { checkQualityNumbers, productionQuality, qualityDecision, reviewerBinding, type QualityPolicy, type QualityDecision, type Reviewer } from "./production-quality";
import { productReviewCallId, productReviewFilesDigest } from "./authored-machine";
import type { BusinessArchitecture, ProductionPort, ProductionUnitContract } from "./production-architecture";
import { insertIgnore, type SqlDialect } from "./sql";

// A public Artifact (even one containing a producer field) is not a control-plane receipt.
export const productionDeliverySchema = `
  CREATE TABLE IF NOT EXISTS unit_machine_products (
    unit_run_id VARCHAR(191) NOT NULL, attempt INTEGER NOT NULL, artifact_id VARCHAR(191) NOT NULL,
    producer TEXT NOT NULL, port_id VARCHAR(191), reused INTEGER NOT NULL,
    PRIMARY KEY(unit_run_id,attempt,artifact_id)
  );
  CREATE INDEX IF NOT EXISTS unit_machine_product_artifact ON unit_machine_products(artifact_id,reused);
`;

export function productReceiptInsert(dialect: SqlDialect = "sqlite") {
  return insertIgnore(dialect, "unit_machine_products", ["unit_run_id", "attempt", "artifact_id", "producer", "port_id", "reused"],
    ["unit_run_id", "attempt", "artifact_id"]);
}

export function productReceiptValues(unitRunId: string, attempt: number, artifactId: string, proof: MachineProducerProof,
  portId?: string | null, reused = false) {
  if (proof.unitRunId !== unitRunId || (reused ? proof.attempt >= attempt : proof.attempt !== attempt)) throw new Error("MACHINE_OUTPUT_CONTEXT_INVALID");
  return [unitRunId, attempt, artifactId, JSON.stringify(proof), portId ?? null, reused ? 1 : 0] as const;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

export function productPortId(product: Record<string, unknown>) {
  const portId = product.portId ?? product.port_id ?? record(product.metadata)?.portId;
  if (portId === undefined) return;
  if (typeof portId !== "string" || !portId.trim() || portId.length > 191) throw new Error("MACHINE_PRODUCT_PORT_INVALID");
  return portId;
}

type DeliveryPort = ProductionPort & {
  required: boolean;
  requiredFiles: string[];
  review: boolean;
  quality?: QualityPolicy;
  systemAcceptance?: unknown[];
};

type Intake = { portId: string; refs: string[] };
type Link = { operatorId: string; sourcePortId: string; targetPortId: string };
export type FrozenProduction = Pick<ProductionUnitContract, "unitId" | "stageKey" | "purpose" | "name" | "primaryMachineId" | "primaryOperatorId" | "inputs" | "automation" | "design"> & {
  revisionId: string;
  outputs: DeliveryPort[];
  incoming: Link[];
  external: Intake[];
  digest: string;
};

function deliveryPort(port: ProductionPort, required: boolean, external: ProductionPort[], unit: ProductionUnitContract,
  reviewers: ReadonlyMap<string, BusinessUnit>) {
  const contracts = [port, ...external];
  const rules = contracts.map(p => record(p.acceptance));
  const requiredFiles = [...new Set(rules.flatMap(r => {
    const files = r?.requiredFiles ?? r?.required_files;
    return Array.isArray(files) ? files.filter((f): f is string => typeof f === "string") : [];
  }))];
  const { errors, policy } = productionQuality(contracts, unit.primaryMachineId);
  if (errors.length) throw new BusinessRunContractError(errors.join("，"));
  if (policy?.reviewer) {
    const binding = reviewerBinding(policy.reviewer, reviewers.get(policy.reviewer.machineId), unit.systemId);
    if (!binding) throw new BusinessRunContractError("请厂长核对独立质检 Machine 和工具配置");
    policy.reviewer = binding;
  }
  return { ...port, required, requiredFiles, review: !!policy, ...(policy && { quality: policy }),
    ...(external.length ? { systemAcceptance: external.map(p => p.acceptance) } : {}) };
}

export function freezeProduction(architecture: BusinessArchitecture | undefined,
  inputs: readonly { ref: string; record?: Pick<Artifact, "kind"> }[], reviewers: ReadonlyMap<string, BusinessUnit> = new Map()) {
  const result = new Map<string, FrozenProduction>();
  if (!architecture) return result;
  const { roots, outputs: exposed, errors } = resolveArchitecturePorts(architecture);
  if (errors.length) throw new BusinessRunContractError(errors.join("; "));
  const externalPorts = roots.map(entry => ({ ...entry, refs: [] as string[] }));
  const named = new Map(externalPorts.flatMap(entry => entry.systemPorts
    .filter(port => port.inputMode !== "material").map(port => [port.portId, entry] as const)));
  const ordinary = [];
  for (const input of inputs) {
    const index = input.ref.indexOf("=");
    const target = index > 0 ? named.get(input.ref.slice(0, index)) : undefined;
    if (target) {
      if (input.ref.slice(index + 1).trim()) target.refs.push(input.ref);
    } else if (input.record) ordinary.push({ ref: input.ref, kind: input.record.kind });
  }
  // Resolve ordinary materials after all named arguments, independent of input order.
  // Do not add kind-matched values to a port that already has an explicit value.
  const unbound = externalPorts.filter(entry => !entry.refs.length);
  for (const { ref, kind } of ordinary) {
    const matches = unbound.filter(entry => entry.port.materialKind === kind);
    if (matches.length > 1) throw new BusinessRunParameterError("同类物料对应多个输入端口，请指定输入参数 " + kind);
    matches[0]?.refs.push(ref);
  }
  const byId = new Map(architecture.units.map(u => [u.unitId, u]));
  for (const unit of architecture.units) {
    const incoming = architecture.conversions.filter(c => c.targetUnitId === unit.unitId).map(c => ({
      operatorId: byId.get(c.sourceUnitId)!.primaryOperatorId, sourcePortId: c.sourcePortId, targetPortId: c.targetPortId,
    }));
    const external = externalPorts.filter(entry => entry.unit === unit).map(({ port, refs }) => ({ portId: port.portId, refs }));
    const outputs = exposed.filter(entry => entry.unit === unit).map(({ port, required, systemPorts }) =>
      deliveryPort(port, required, systemPorts, unit, reviewers));
    const { unitId, stageKey, name, purpose, primaryMachineId, primaryOperatorId } = unit;
    const digest = digestBytes(canonicalBytes(JSON.parse(JSON.stringify({ unitId, primaryMachineId, outputs }))));
    // Execution intent is frozen with the run. The digest still identifies only the delivery contract.
    result.set(primaryOperatorId, { unitId, stageKey, name, purpose, primaryMachineId, primaryOperatorId, inputs: unit.inputs,
      ...(unit.automation && { automation: { ...unit.automation } }),
      ...(unit.design && { design: { ...unit.design } }),
      outputs, incoming, external, digest, revisionId: architecture.revisionId });
  }
  return result;
}

export function requireProductionMachines(systemId: string, contracts: Iterable<FrozenProduction>, machines: ReadonlyMap<string, BusinessUnit>) {
  for (const contract of contracts) {
    const state = primaryMachineReadiness(systemId, contract, machines.get(contract.primaryMachineId));
    if (!state.ready) throw new BusinessRunContractError(state.message);
  }
}

export const selectFrozen = "SELECT production_contract FROM unit_runs WHERE id=?";
export type FrozenRow = { production_contract?: string | null };
export function frozenProduction(row?: FrozenRow | null): FrozenProduction | undefined {
  if (row?.production_contract) return JSON.parse(row.production_contract);
}

/** A separate design fingerprint keeps editorial changes out of the delivery identity.
 * Never project run inputs, secrets, program source or arbitrary contract metadata here. */
export function frozenUnitDesign(contract: FrozenProduction | undefined) {
  if (!contract) return;
  const { revisionId, unitId, name, purpose, primaryOperatorId, primaryMachineId, automation, design } = contract;
  const summary = {
    unitId, name, purpose, primaryOperatorId, primaryMachineId, automation, design,
    inputs: contract.inputs.map(({ portId, materialKind, required }) => ({ portId, materialKind, required: required !== false })),
    outputs: contract.outputs.map(({ portId, artifactKind, required, requiredFiles, review }) =>
      ({ portId, artifactKind, required, requiredFiles, review })),
  };
  return { ...summary, revisionId, designDigest: digestBytes(canonicalBytes(JSON.parse(JSON.stringify([summary, contract.digest])))) };
}

export const selectProducts = `
  SELECT a.*, link.producer AS receipt_producer, link.port_id, link.reused,
    verdict.call_id AS review_id, decision.digest AS review_digest, decision.output AS review_output,
    f.position AS file_position, f.digest AS file_digest, f.size AS file_size
  FROM unit_machine_products link JOIN artifacts a ON a.id=link.artifact_id
  JOIN projects p ON p.id=a.project_id JOIN unit_runs u ON u.id=link.unit_run_id
  JOIN business_runs r ON r.id=u.run_id AND r.business_system_id=p.business_system_id
  LEFT JOIN artifact_file_grants f ON f.artifact_id=a.id
  LEFT JOIN unit_product_reviews verdict ON verdict.unit_run_id=link.unit_run_id AND verdict.attempt=link.attempt
    AND verdict.artifact_id=link.artifact_id AND (f.position IS NULL OR f.position=0)
  LEFT JOIN authored_machine_calls decision ON decision.id=verdict.call_id
  WHERE link.unit_run_id=? AND link.attempt=?
  ORDER BY a.created_at,a.id,f.position`;

type FileGrant = { file_position: number | null; file_digest: string | null; file_size: number | null };
export type ProductRow = FileGrant & {
  id: string; kind: string; project_id: string; metadata: string; ref: string; created_at: string;
  port_id: string | null; reused: number; receipt_producer: string;
  review_id: string | null; review_digest: string | null; review_output: string | null;
};
type AcceptedProduct = {
  portId?: string; ref: string; kind: string; producer: MachineProducerProof; reused: boolean;
  checks?: ReturnType<typeof checkQualityNumbers>; review?: QualityDecision; artifactDigest?: string;
};
export type ReviewRequest = {
  reviewer: Reviewer; input: { runId: string; unitRunId: string; attempt: number; portId: string;
    contractDigest: string; acceptance: unknown[]; artifact: Artifact };
  decision?: QualityDecision;
};
export type ProductionReceipt = {
  attempt: number;
  accepted: AcceptedProduct[];
  contractDigest?: string;
  outputContract?: string;
  error?: string;
};

// A caller selecting an earlier artifact manually must meet the same delivery gate as an edge.
// A null result denotes an ordinary material or an undeclared, legacy production graph.
export const selectArtifactGate = `(SELECT CASE WHEN owner.status='completed' THEN COALESCE(owner.production_receipt,'') ELSE '' END
  FROM unit_machine_products original JOIN unit_runs owner ON owner.id=original.unit_run_id
  WHERE original.artifact_id=artifact.id AND original.reused=0 AND owner.production_contract IS NOT NULL LIMIT 1) AS delivery_gate`;
type GatedArtifact = Pick<ProductRow, "id" | "kind" | "project_id" | "ref" | "metadata"> & { delivery_gate?: string | null };
function artifactDigest(row: GatedArtifact) {
  return digestBytes(canonicalBytes([row.id, row.project_id, row.kind, row.ref, JSON.parse(row.metadata)]));
}

export function deliveryAvailable(row: GatedArtifact) {
  if (row.delivery_gate == null) return true;
  if (!row.delivery_gate) return false;
  const receipt: ProductionReceipt = JSON.parse(row.delivery_gate);
  const product = receipt.accepted.find(p => p.ref === "material://" + row.id || p.ref === "artifact://" + row.id);
  return !receipt.error && !!product && (!product.artifactDigest || product.artifactDigest === artifactDigest(row));
}

function filesValid(artifact: Artifact, grants: FileGrant[], paths: string[]) {
  const files = artifact.files ?? [];
  if (!Array.isArray(files) || files.length !== grants.filter(g => g.file_position != null).length) return false;
  if (paths.some(path => files.filter(f => f?.path === path).length !== 1)) return false;
  return files.every((f, i) => f && /^sha256:[a-f0-9]{64}$/.test(f.digest ?? "") && f.ref === "cas://" + f.digest
    && Number.isSafeInteger(f.size) && f.size! >= 0 && Number(grants[i]?.file_position) === i
    && grants[i]?.file_digest === f.digest && Number(grants[i]?.file_size) === f.size);
}

function verifiedProduct(run: UnitRun, unit: BusinessUnit, proof: MachineProducerProof, reused: boolean) {
  return proof.runId === run.runId && proof.unitRunId === run.id
    && (reused ? proof.attempt < run.attempt : proof.attempt === run.attempt)
    && (unit.kind === "operator" ? proof.operator === unit.id : proof.machine === unit.id && !proof.operator);
}

// Sync rows store record_type alongside the metadata. Async rows wrap the metadata in the full record.
// Use one projection for review, task inspection and the completion transaction.
function productArtifact(row: ProductRow): Artifact {
  const stored = JSON.parse(row.metadata);
  const flat = Object.hasOwn(stored, "record_type");
  const metadata = flat ? stored : record(stored.metadata) ?? stored;
  return { ...stored, id: row.id, kind: row.kind, projectId: row.project_id, ref: row.ref, createdAt: row.created_at,
    recordType: flat ? stored.record_type : stored.recordType ?? "material", metadata };
}

function verifyReview(row: ProductRow, request: ReviewRequest, unit: BusinessUnit, contract: FrozenProduction, inputs: string[]) {
  const { reviewer, input } = request;
  const { machineId, sourceRef, tool, definition, projectId } = reviewer;
  if (!row.review_output || !sourceRef || !definition || !projectId || machineId === contract.primaryMachineId) return;
  const digest = digestBytes(canonicalBytes(input));
  const id = productReviewCallId(machineId, sourceRef, tool, input.unitRunId, input.attempt, row.id, digest);
  if (id !== row.review_id || row.review_digest !== digest) return;
  let saved;
  try { saved = JSON.parse(row.review_output); } catch { return; }
  const binding = saved?.binding;
  if (saved?.__maoMachineResult !== true || saved.trial || saved.attempt !== input.attempt
    || saved.review?.artifactId !== row.id || saved.review.attempt !== input.attempt
    || saved.reviewFilesDigest !== productReviewFilesDigest(input.artifact.files)
    || !Array.isArray(saved.products) || saved.products.length || !binding || binding.revisionId !== null
    || binding.machineId !== machineId || binding.sourceRef !== sourceRef || binding.definition !== definition
    || binding.tool !== (tool ?? null) || binding.sourceProjectId !== projectId || binding.sourceSystemId !== unit.businessSystemId
    || binding.unitRunId !== input.unitRunId || binding.runId !== input.runId || binding.operatorId !== unit.id
    || binding.systemId !== unit.businessSystemId || binding.projectId !== (unit.projectId ?? null)
    || binding.contract !== digestBytes(canonicalBytes([JSON.stringify(contract), inputs]))) return;
  return qualityDecision(machineId, sourceRef, id, digest, saved.output);
}

/** Only inputs and products linked to this attempt can satisfy a frozen port. */
export function evaluateDelivery(run: UnitRun, unit: BusinessUnit, contract: FrozenProduction | undefined,
  rows: ProductRow[], preview = false, collect?: (request: ReviewRequest) => void): ProductionReceipt {
  const accepted: AcceptedProduct[] = [];
  const rejected: string[] = [];
  const byId = new Map<string, ProductRow[]>();
  for (const row of rows) {
    const group = byId.get(row.id) ?? [];
    group.push(row);
    byId.set(row.id, group);
  }
  let legacyGate: ReturnType<typeof operatorOutputGate>;
  if (!contract && unit.kind === "operator") {
    try { legacyGate = operatorOutputGate(unit.metadata.output_gate); } catch { return { attempt: run.attempt, accepted }; }
  }
  const submitted = new Set(run.outputs);
  for (const group of byId.values()) {
    const row = group[0], artifact = productArtifact(row);
    const ref = (artifact.recordType ?? "material") + "://" + artifact.id;
    if (!preview && !submitted.has(ref) && !submitted.has(artifact.ref)) continue;
    const proof = JSON.parse(row.receipt_producer) as unknown;
    const reused = Boolean(Number(row.reused));
    if (!isMachineProducerProof(proof) || !sameMachineProducerProof(artifact.producer, proof) || !verifiedProduct(run, unit, proof, reused)
      || !["produced", "validated", "sealed", "archived"].includes(artifact.status ?? "produced")) {
      rejected.push(ref + ":invalid-producer-or-status");
      continue;
    }
    let port: DeliveryPort | undefined;
    if (contract) {
      const matches = contract.outputs.filter(p => p.artifactKind === artifact.kind && (row.port_id == null || row.port_id === p.portId));
      if (matches.length !== 1) {
        rejected.push(ref + (matches.length > 1 ? ":ambiguous-port" : ":unexpected-kind-or-port"));
        continue;
      }
      port = matches[0];
      if (proof.machine !== contract.primaryMachineId) { rejected.push(ref + ":wrong-machine"); continue; }
      if (!Array.isArray(artifact.inputs) || !Array.isArray(artifact.lineage)
        || run.inputs.some(input => !artifact.inputs!.includes(input) || !artifact.lineage!.includes(input))) {
        rejected.push(ref + ":missing-lineage"); continue;
      }
    } else if (legacyGate && artifact.kind !== legacyGate.kind) continue;
    if (!filesValid(artifact, group, port?.requiredFiles ?? legacyGate?.required_files ?? [])) {
      rejected.push(ref + ":invalid-files"); continue;
    }
    const product: AcceptedProduct = { ...(port && { portId: port.portId }), ref, kind: artifact.kind, producer: proof, reused };
    if (contract && port?.review) {
      product.artifactDigest = artifactDigest(row);
      const acceptance = [port.acceptance, ...(port.systemAcceptance ?? [])];
      // Older snapshots carry the rules without a compiled policy. Never use today's reviewer for a past run.
      const legacy = !port.quality && productionQuality(acceptance.map(value => ({ ...port, acceptance: value })), contract.primaryMachineId);
      const policy = port.quality ?? (legacy && !legacy.errors.length && legacy.policy);
      if (!policy || policy.reviewer && !policy.reviewer.sourceRef) {
        rejected.push(ref + ":quality-contract-republish-required"); continue;
      }
      const evidence = record(artifact.metadata?.evidence);
      if (policy.checked && (artifact.status !== "validated" || evidence?.check !== "ok")) {
        rejected.push(ref + ":machine-validation-required"); continue;
      }
      if (policy.checks.length) {
        product.checks = checkQualityNumbers(policy.checks, evidence);
        const failed = product.checks.find(rule => !rule.passed);
        if (failed) { rejected.push(ref + ":quality-number-failed:" + failed.path + failed.op + failed.value); continue; }
      }
      if (policy.reviewer) {
        const request: ReviewRequest = { reviewer: policy.reviewer, input: { runId: run.runId, unitRunId: run.id, attempt: run.attempt,
          portId: port.portId, contractDigest: contract.digest, acceptance, artifact } };
        request.decision = verifyReview(row, request, unit, contract, run.inputs);
        if (!row.review_id || request.decision) collect?.(request);
        if (!request.decision?.passed) {
          rejected.push(ref + (!row.review_id ? ":independent-review-required" : request.decision
            ? ":independent-review-rejected" : ":independent-review-invalid"));
          continue;
        }
        product.review = request.decision;
      }
    }
    accepted.push(product);
  }
  const missing = contract?.outputs.filter(port => port.required && !accepted.some(p => p.portId === port.portId)) ?? [];
  const receipt: ProductionReceipt = { attempt: run.attempt, accepted, contractDigest: contract?.digest };
  const required = contract?.outputs.filter(p => p.required) ?? [];
  if (missing.length || (contract && rejected.length && !accepted.length)) {
    receipt.error = "operator-output-gate-missing: " + JSON.stringify({
      missing: missing.map(({ portId, artifactKind, requiredFiles }) => ({ portId, artifactKind, requiredFiles })),
      received: preview ? accepted.map(p => p.ref) : run.outputs, rejected,
      nextStep: rejected.some(r => r.includes(":independent-review-") || r.includes(":quality-"))
        ? operatorFeedback("review-rejected")
        : operatorFeedback("receipts-missing"),
    });
  } else if (accepted.some(p => !p.reused) && required.every(port => accepted.some(p => p.portId === port.portId && !p.reused))) {
    receipt.outputContract = contract?.digest ?? (unit.kind === "machine" ? "machine" : operatorFaultContract(unit));
  }
  return receipt;
}

export const selectSources = "SELECT unit_id,status,attempt,production_receipt FROM unit_runs WHERE run_id=?";
export type SourceRow = { unit_id: string; status: string; attempt: number; production_receipt: string | null };

export function externalInputs(contract: FrozenProduction) {
  const missing = contract.external.filter(binding => !binding.refs.length
    && contract.inputs.some(port => port.portId === binding.portId && port.required !== false));
  if (missing.length) throw new BusinessRunParameterError("缺少必填输入 " + missing.map(binding => binding.portId).join(", "));
  return [...new Set(contract.external.flatMap(binding => binding.refs))];
}

/** Dispatch cannot take caller-provided references as evidence of predecessor completion. */
export function productionInputs(contract: FrozenProduction, sources: SourceRow[]) {
  const bindings = [...contract.external];
  for (const edge of contract.incoming) {
    const row = sources.find(s => s.unit_id === edge.operatorId);
    if (!row?.production_receipt || row.status !== "completed") return;
    const receipt: ProductionReceipt = JSON.parse(row.production_receipt);
    if (receipt.attempt !== Number(row.attempt) || receipt.error) return;
    const expected = contract.inputs.find(port => port.portId === edge.targetPortId);
    if (!expected?.materialKind) return;
    const refs = receipt.accepted.filter(p => p.portId === edge.sourcePortId && p.kind === expected.materialKind).map(p => p.ref);
    bindings.push({ portId: edge.targetPortId, refs });
  }
  if (contract.inputs.some(port => port.required !== false && !bindings.some(b => b.portId === port.portId && b.refs.length))) return;
  return { bindings, inputs: [...new Set(bindings.flatMap(b => b.refs))] };
}
