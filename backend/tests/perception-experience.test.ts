import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ExecutionAuthority, type VerifiedExecutionScope } from "../src/execution-authority";
import { DesktopExecution } from "../src/desktop-execution";
import {
  ExecutionExperienceRegistry,
  FileExecutionExperienceStore,
  type ExecutionExperienceHost,
  type ExperienceScript,
} from "../src/execution-experience";
import { PerceptionExperience } from "../src/perception-experience";

const scope: VerifiedExecutionScope = {
  businessSystemId: "business", projectId: "project", unitId: "agent", runId: "run-1",
  unitRunId: "attempt-1", surfaceId: "editor", kind: "desktop", attempt: 1,
};
const reference = { experienceId: "editor-save", version: 1 };
const script: ExperienceScript = {
  application: { id: "editor", version: "2.1", layout: "main" },
  intent: "save-document",
  dependencies: ["save-command-v1"],
  preconditions: ["document-open"],
  targetLocators: ["save-button"],
  steps: [{ action: "click", target: "save-button" }],
  expectedEffects: ["file-saved"],
  failureConditions: ["write-conflict"],
  recovery: "handoff",
};
const basis = {
  decisionId: "decision-2", taskRevision: 4, authorityEpoch: 7, surfaceGeneration: "source-2",
  topologyRevision: 10, objectDependencies: [{ objectId: "r1", objectRevision: 3 }],
  regionDependencies: [], eventCursor: 12, createdAt: 100,
};
const planScope = { scopeId: "scope-2", agentId: "agent", taskId: "task-2", surfaceId: "editor", leaseId: "lease-2" };

function fixture(directory: string) {
  const state = { actor: "author", target: "r1", acceptedReceipts: new Set(["receipt-1"]) };
  const registryHost: ExecutionExperienceHost = {
    authorize: async (_scope, operation) => operation === "review" || operation === "verify" || operation === "reuse"
      ? state.actor : state.actor,
    inspect: async (_scope, entry) => ({
      application: { ...entry.application }, safeToPersist: true, dependenciesCurrent: true,
      takeoverAndRecovery: true, preconditionsMet: true,
      runs: entry.evidenceRefs.map((evidenceRef) => ({ runId: `run-${evidenceRef}`, evidenceRef, success: evidenceRef !== "failed" })),
      targets: [{ locator: "save-button", target: state.target }],
    }),
  };
  const registry = new ExecutionExperienceRegistry(new FileExecutionExperienceStore(directory), registryHost);
  const service = new PerceptionExperience(registry, {
    successfulCheckpoint: async (_scope, proof) => {
      if (!proof || typeof proof !== "object" || !("receiptDigest" in proof) || typeof proof.receiptDigest !== "string" ||
          !state.acceptedReceipts.has(proof.receiptDigest)) return undefined;
      return { businessVerified: true, ref: reference, script, evidenceRef: proof.receiptDigest };
    },
  });
  return { state, service };
}

test("trusted successful checkpoints become reviewed and reverified advisory V62 plans", async () => {
  const directory = mkdtempSync(join(tmpdir(), "mao-perception-experience-"));
  try {
    const { state, service } = fixture(directory);
    expect(await service.checkpoint(scope, { receiptDigest: "not-verified" })).toBeUndefined();
    expect((await service.checkpoint(scope, { receiptDigest: "receipt-1" }))?.status).toBe("candidate");
    state.actor = "reviewer";
    expect((await service.review(scope, reference)).status).toBe("reviewed");
    state.acceptedReceipts.add("receipt-2");
    state.acceptedReceipts.add("receipt-3");
    await service.verify(scope, reference, "receipt-2");
    const verified = await service.verify(scope, reference, "receipt-3");
    expect(verified.successfulRuns).toBe(3);

    const nextScope = { ...scope, runId: "run-2", unitRunId: "attempt-2", attempt: 2 };
    const suggestion = await service.rebind(nextScope, reference, { scope: planScope, basis });
    expect(suggestion?.experience.canAct).toBe(false);
    expect(suggestion?.planSuggestion.canAct).toBe(false);
    expect(suggestion?.planSuggestion.plan).toMatchObject({
      basis, scope: planScope, maxSteps: 1, deferredPolicy: { maxDeferredSteps: 0, maxDeferredDurationMs: 0, maxVerificationDistance: 0 },
      steps: [{ kind: "click", target: "r1", risk: "high", verify: { mode: "checkpoint", conditions: [{ kind: "business_receipt_verified", target: "file-saved" }] } }],
    });

    const fresh = await service.rebind(nextScope, reference, { scope: planScope, basis });
    expect(fresh!.planSuggestion.plan.steps[0].actionId).not.toBe(suggestion!.planSuggestion.plan.steps[0].actionId);
    expect(fresh!.planSuggestion.plan.preconditions).toEqual([{ kind: "state_equals", target: "document-open", value: true }]);
    expect(fresh!.planSuggestion.plan.invalidationConditions).toEqual([{ kind: "state_equals", target: "write-conflict", value: true }]);
    let approvals = 0;
    const grant = { taskRevision: basis.taskRevision, authorityEpoch: basis.authorityEpoch, sourceGeneration: basis.surfaceGeneration, controlDomain: "desktop-input" };
    const authority = new ExecutionAuthority({ approve: async () => { approvals++; return true; } });
    const execution = new DesktopExecution({
      scope: nextScope,
      grant,
      authority,
      session: {
        capabilities: { maxSteps: 1, maxDurationMs: 30_000, maxIssuedObservations: 1,
          supportedActions: ["click"], supportedEvidence: ["captured_after_dispatch", "source_confirmed", "effect_observed", "business_verified"],
          supportsCheckpoint: true, supportsAsync: false, supportsRecovery: false },
        execute: async () => ({ status: "completed" }),
      } as never,
      active: async () => true,
      waitForObservation: async () => {},
      control: (signal, active) => ({ leaseId: planScope.leaseId, taskRevision: grant.taskRevision, authorityEpoch: grant.authorityEpoch, signal, active, eventCursor: basis.eventCursor }) as never,
    });
    execution.publish(planScope, basis);
    expect(await execution.run(suggestion!.planSuggestion.plan, false, false)).toMatchObject({ status: "completed" });
    expect(approvals).toBe(1);
    expect(Object.keys(suggestion!.planSuggestion)).toEqual(["canAct", "experienceId", "version", "plan"]);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test("fresh V62 binding must include every re-resolved input target", async () => {
  const directory = mkdtempSync(join(tmpdir(), "mao-perception-experience-"));
  try {
    const { state, service } = fixture(directory);
    await service.checkpoint(scope, { receiptDigest: "receipt-1" });
    state.actor = "reviewer";
    await service.review(scope, reference);
    state.acceptedReceipts.add("receipt-2");
    await service.verify(scope, reference, "receipt-2");
    state.target = "r99";
    const nextScope = { ...scope, runId: "run-2", unitRunId: "attempt-2", attempt: 2 };
    expect(await service.rebind(nextScope, reference, { scope: planScope, basis })).toBeUndefined();
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
