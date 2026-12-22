import type { VerifiedExecutionScope } from "./execution-authority";
import {
  ExecutionExperienceRegistry,
  type BoundExecutionExperience,
  type ExecutionExperienceRef,
  type ExperienceScript,
} from "./execution-experience";
import { suggestV62ExperiencePlan, type V62ExperiencePlanSuggestion, type V62PlanBinding } from "./v62-plan";

/**
 * Metadata derived inside a trusted host after checking the MCU checkpoint
 * receipt against the current attempt and independently verified business
 * result. Guest-provided plan JSON is not accepted as this metadata.
 */
export type SuccessfulCheckpointExperience = Readonly<{
  businessVerified: true;
  ref: ExecutionExperienceRef;
  script: ExperienceScript;
  evidenceRef: string;
}>;

export interface PerceptionExperienceHost {
  successfulCheckpoint(
    scope: VerifiedExecutionScope,
    proof: unknown,
  ): Promise<SuccessfulCheckpointExperience | undefined>;
}

export type PerceptionExperienceBinding = Readonly<{
  scope: V62PlanBinding["scope"];
  basis: V62PlanBinding["basis"];
  deadlineMs?: number;
}>;
export type PerceptionExperienceRebind = Readonly<{
  experience: BoundExecutionExperience;
  planSuggestion: V62ExperiencePlanSuggestion;
}>;

/** Trusted experience lifecycle around the reviewable Registry. */
export class PerceptionExperience {
  constructor(
    private readonly registry: ExecutionExperienceRegistry,
    private readonly host: PerceptionExperienceHost,
  ) {}

  /** Called only after the trusted MCU input.checkpoint callback succeeds. */
  async checkpoint(scope: VerifiedExecutionScope, proof: unknown) {
    const candidate = await this.host.successfulCheckpoint(scope, proof);
    if (!candidate || candidate.businessVerified !== true) return undefined;
    try {
      return await this.registry.propose(scope, candidate.ref, candidate.script, candidate.evidenceRef);
    } catch {
      // Experience capture is advisory and cannot turn a completed task into
      // an execution failure or silently skip the normal permission gates.
      return undefined;
    }
  }

  review(scope: VerifiedExecutionScope, ref: ExecutionExperienceRef) {
    return this.registry.review(scope, ref);
  }

  /** Each call must carry a fresh host evidence reference from an independent run. */
  verify(scope: VerifiedExecutionScope, ref: ExecutionExperienceRef, evidenceRef: string) {
    return this.registry.record(scope, ref, evidenceRef);
  }

  async rebind(
    scope: VerifiedExecutionScope,
    ref: ExecutionExperienceRef,
    binding: PerceptionExperienceBinding,
  ): Promise<PerceptionExperienceRebind | undefined> {
    const experience = await this.registry.rebind(scope, ref);
    if (!experience) return undefined;
    const planSuggestion = suggestV62ExperiencePlan(experience, binding);
    return planSuggestion ? Object.freeze({ experience, planSuggestion }) : undefined;
  }
}
