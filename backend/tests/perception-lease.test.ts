import { expect, test } from "bun:test";
import { FakeClock } from "../src/legacy/foundation";
import {
  PerceptionLeaseError,
  PerceptionLeaseManager,
  type PerceptionLeaseGrant,
  type PerceptionLeaseScope,
  type PerceptionPermissions,
} from "../src/perception-lease";

const scope: PerceptionLeaseScope = {
  businessId: "business", projectId: "project", agentId: "agent", taskId: "task",
  runId: "run", attemptId: "attempt-1", surfaceId: "surface", sourceGeneration: "generation-1",
  isolationDomain: "private-domain",
};
const fullPermissions: PerceptionPermissions = {
  observe: true, pixels: true, continuous: true, annotate: true,
  experience: true, input: true, execute: true, persist: true,
};
const baseBudget = {
  maxNewTokensPerDecision: 10,
  maxVisualTokensPerMinute: 20,
  maxImagesPerDecision: 1,
  maxImagesPerMinute: 2,
  maxCaptureRate: 1,
  maxInferenceRate: 1,
  maxGpuMemoryBytes: 1024,
  maxRetainedEvidenceBytes: 2048,
  maxLeaseDurationMs: 10_000,
  maxTaskCost: 1,
};
function fixture(config: { permissions?: PerceptionPermissions; budget?: typeof baseBudget; durationMs?: number } = {}) {
  const clock = new FakeClock();
  let permissions = config.permissions ?? fullPermissions;
  let budget = config.budget ?? baseBudget;
  const authorize = async (): Promise<PerceptionLeaseGrant> => ({
    permissions, budget, sharingPolicy: "private",
    sourceGeneration: scope.sourceGeneration, isolationDomain: scope.isolationDomain,
  });
  const manager = new PerceptionLeaseManager({ authorize, clock });
  return {
    clock,
    manager,
    setPermissions(value: PerceptionPermissions) { permissions = value; },
    setBudget(value: typeof baseBudget) { budget = value; },
    async start() {
      return manager.start({ scope, mode: "on_demand", purpose: "inspect current state", focus: ["workspace"], durationMs: config.durationMs ?? 5000 });
    },
  };
}
function permissionSet(patch: Partial<PerceptionPermissions>): PerceptionPermissions {
  return { ...fullPermissions, ...patch };
}

test("perception lease expires on the injected clock", async () => {
  const f = fixture({ durationMs: 1000 });
  const lease = await f.start();
  expect(f.manager.assert(lease.leaseId, scope, "observe")).toBe(true);
  f.clock.advance(1.001);
  expect(f.manager.status(lease.leaseId)?.status).toBe("expired");
  expect(() => f.manager.assert(lease.leaseId, scope, "observe")).toThrow(PerceptionLeaseError);
});

test("lease is bound to task attempt and source generation", async () => {
  const f = fixture();
  const lease = await f.start();
  expect(() => f.manager.assert(lease.leaseId, { ...scope, taskId: "other-task" }, "observe")).toThrow(PerceptionLeaseError);
  expect(() => f.manager.assert(lease.leaseId, { ...scope, attemptId: "attempt-2" }, "observe")).toThrow(PerceptionLeaseError);
  expect(() => f.manager.assert(lease.leaseId, { ...scope, sourceGeneration: "generation-2" }, "observe")).toThrow(PerceptionLeaseError);
});

test("host revocation and independent permissions are enforced", async () => {
  const f = fixture({ permissions: permissionSet({ pixels: false, input: false, execute: false, persist: false }) });
  const lease = await f.start();
  expect(f.manager.assert(lease.leaseId, scope, "observe")).toBe(true);
  expect(() => f.manager.assert(lease.leaseId, scope, "pixels")).toThrow(PerceptionLeaseError);
  expect(() => f.manager.assert(lease.leaseId, scope, "input")).toThrow(PerceptionLeaseError);
  expect(f.manager.revoke(scope)).toBe(1);
  expect(f.manager.status(lease.leaseId)?.status).toBe("revoked");
});

test("renewal rechecks authorization without restoring withdrawn permissions or increasing budget", async () => {
  const f = fixture();
  const lease = await f.start();
  f.setPermissions(permissionSet({ pixels: false, input: false }));
  f.setBudget({ ...baseBudget, maxNewTokensPerDecision: 3, maxTaskCost: 0.25, maxLeaseDurationMs: 20_000 });
  const renewed = await f.manager.renew(lease.leaseId, 2000);
  expect(renewed.permissions.pixels).toBe(false);
  expect(renewed.permissions.input).toBe(false);
  expect(renewed.budget.maxNewTokensPerDecision).toBe(3);
  expect(renewed.budget.maxTaskCost).toBe(0.25);
  expect(renewed.expiresAt).toBeLessThanOrEqual(lease.createdAt + baseBudget.maxLeaseDurationMs);
});

test("budget rejects atomically at decision, rolling, resource, and task limits", async () => {
  const f = fixture();
  const lease = await f.start();
  f.manager.beginDecision(lease.leaseId);
  expect(f.manager.charge(lease.leaseId, { newTokens: 7, images: 1, visualTokens: 10, captureRate: 60, inferenceRate: 60, gpuMemoryBytes: 800, retainedEvidenceBytes: 1000, taskCost: 0.7 })).toBe(true);
  expect(f.manager.charge(lease.leaseId, { newTokens: 4 })).toBe(false);
  expect(f.manager.charge(lease.leaseId, { images: 2 })).toBe(false);
  expect(f.manager.charge(lease.leaseId, { visualTokens: 11 })).toBe(false);
  expect(f.manager.charge(lease.leaseId, { captureRate: 1 })).toBe(false);
  expect(f.manager.charge(lease.leaseId, { gpuMemoryBytes: 1025 })).toBe(false);
  expect(f.manager.charge(lease.leaseId, { taskCost: 0.31 })).toBe(false);
  expect(f.manager.charge(lease.leaseId, { taskCost: 0.3 })).toBe(true);
});

test("budget preflight validates a decision without consuming its allowance", async () => {
  const f = fixture();
  const lease = await f.manager.start({ scope, mode: "continuous", purpose: "watch", focus: [] });
  f.manager.beginDecision(lease.leaseId, "turn");
  expect(f.manager.canCharge(lease.leaseId, { newTokens: 8 }, "turn")).toBe(true);
  expect(f.manager.canCharge(lease.leaseId, { newTokens: 8 }, "turn")).toBe(true);
  expect(f.manager.canCharge(lease.leaseId, { newTokens: 8 }, "old")).toBe(false);
  expect(f.manager.charge(lease.leaseId, { newTokens: 8 }, "turn")).toBe(true);
  expect(f.manager.canCharge(lease.leaseId, { newTokens: 3 }, "turn")).toBe(false);
  expect(f.manager.charge(lease.leaseId, { newTokens: 2 }, "turn")).toBe(true);
  f.manager.pause(lease.leaseId);
  expect(f.manager.canCharge(lease.leaseId, { newTokens: 0 }, "turn")).toBe(false);
  f.manager.close();
});

test("budget remains charged across intent updates and renewal", async () => {
  const f = fixture();
  const lease = await f.start();
  f.manager.beginDecision(lease.leaseId);
  expect(f.manager.charge(lease.leaseId, { newTokens: 8, taskCost: 0.6 })).toBe(true);
  await f.manager.update(lease.leaseId, { purpose: "continue inspection" });
  expect(f.manager.charge(lease.leaseId, { newTokens: 3 })).toBe(false);
  expect(f.manager.charge(lease.leaseId, { taskCost: 0.5 })).toBe(false);
});

test("trusted decision IDs reset only decision limits and reject stale asynchronous charges", async () => {
  const f = fixture();
  const lease = await f.start();
  expect(f.manager.charge(lease.leaseId, { newTokens: 8, images: 1, taskCost: 0.6 })).toBe(true);
  f.manager.beginDecision(lease.leaseId, "turn-1");
  expect(f.manager.charge(lease.leaseId, { newTokens: 8, images: 1 }, "turn-1")).toBe(true);
  f.manager.beginDecision(lease.leaseId, "turn-1");
  expect(f.manager.charge(lease.leaseId, { newTokens: 3 }, "turn-1")).toBe(false);
  expect(f.manager.charge(lease.leaseId, { newTokens: 1 }, "stale-turn")).toBe(false);
  f.manager.beginDecision(lease.leaseId, "turn-2");
  expect(f.manager.charge(lease.leaseId, { newTokens: 10 }, "turn-2")).toBe(true);
  expect(f.manager.charge(lease.leaseId, { images: 1, taskCost: 0.5 }, "turn-2")).toBe(false);
});

test("paused lease requires host reauthorization to resume", async () => {
  const f = fixture();
  const lease = await f.start();
  f.manager.pause(lease.leaseId);
  f.setPermissions(permissionSet({ observe: false }));
  await expect(f.manager.resume(lease.leaseId)).rejects.toThrow(PerceptionLeaseError);
});

test("revocation during asynchronous renewal cannot reactivate a lease", async () => {
  const clock = new FakeClock();
  let waiting: ((grant: PerceptionLeaseGrant) => void) | undefined;
  let calls = 0;
  const grant: PerceptionLeaseGrant = {
    permissions: fullPermissions, budget: baseBudget, sharingPolicy: "private",
    sourceGeneration: scope.sourceGeneration, isolationDomain: scope.isolationDomain,
  };
  const manager = new PerceptionLeaseManager({
    clock,
    authorize: async () => {
      calls++;
      if (calls === 1) return grant;
      return new Promise<PerceptionLeaseGrant>((resolve) => { waiting = resolve; });
    },
  });
  const lease = await manager.start({ scope, mode: "on_demand", purpose: "race", focus: [], durationMs: 1000 });
  const renewal = manager.renew(lease.leaseId);
  manager.revoke(scope);
  waiting!(grant);
  await expect(renewal).rejects.toThrow(PerceptionLeaseError);
  expect(manager.status(lease.leaseId)?.status).toBe("revoked");
});
