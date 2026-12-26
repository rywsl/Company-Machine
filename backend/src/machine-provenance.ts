import type { Artifact } from "./models";

/**
 * Provenance written by the control plane when a Machine creates a business
 * record. Older records may have a partial producer object and remain
 * readable, so validation is intentionally separate from the Artifact type.
 */
export type MachineProducerProof = {
  machine: string;
  operator?: string;
  harness?: string;
  runId: string;
  unitRunId: string;
  attempt: number;
  callId: string;
  revisionId?: string;
  ownershipDigest?: string;
  /** Stable reference to the Machine configuration task that produced this release. */
  configurationTaskRef?: string;
  sourceSystemId?: string;
  sourceRef?: string;
  tool?: string;
};

const identifier = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,191}$/.test(value);

export function isMachineProducerProof(value: unknown): value is MachineProducerProof {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proof = value as Record<string, unknown>;
  return identifier(proof.machine)
    && identifier(proof.runId)
    && identifier(proof.unitRunId)
    && identifier(proof.callId)
    && Number.isSafeInteger(proof.attempt)
    && (proof.attempt as number) >= 1
    && (proof.operator === undefined || identifier(proof.operator))
    && (proof.tool === undefined || identifier(proof.tool))
    && (proof.sourceSystemId === undefined || identifier(proof.sourceSystemId))
    && (proof.sourceRef === undefined || /^cas:\/\/sha256:[0-9a-f]{64}$/.test(String(proof.sourceRef)))
    && (proof.harness === undefined || identifier(proof.harness))
    && (proof.revisionId === undefined || identifier(proof.revisionId))
    && (proof.ownershipDigest === undefined || /^sha256:[0-9a-f]{64}$/.test(String(proof.ownershipDigest)))
    && (proof.configurationTaskRef === undefined || /^sha256:[0-9a-f]{64}$/.test(String(proof.configurationTaskRef)));
}

export function machineProducerProof(value: Artifact["producer"] | undefined): MachineProducerProof | undefined {
  return isMachineProducerProof(value) ? value : undefined;
}

export function requireMachineProducer(value: unknown): MachineProducerProof {
  if (!isMachineProducerProof(value)) throw new Error("MACHINE_PRODUCER_REQUIRED");
  return value;
}

export function sameMachineProducerProof(left: unknown, right: MachineProducerProof): boolean {
  if (!isMachineProducerProof(left)) return false;
  const candidate = left as MachineProducerProof;
  return candidate.machine === right.machine
    && candidate.runId === right.runId
    && candidate.unitRunId === right.unitRunId
    && candidate.attempt === right.attempt
    && candidate.callId === right.callId
    && candidate.operator === right.operator
    && candidate.sourceSystemId === right.sourceSystemId && candidate.sourceRef === right.sourceRef && candidate.tool === right.tool
    && candidate.revisionId === right.revisionId
    && candidate.ownershipDigest === right.ownershipDigest
    && candidate.configurationTaskRef === right.configurationTaskRef;
}

