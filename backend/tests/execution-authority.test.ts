import { expect, test } from "bun:test";
import { ExecutionAuthority, type VerifiedExecutionScope } from "../src/execution-authority";

const scope: VerifiedExecutionScope = {
  businessSystemId: "system", projectId: "project", unitId: "unit", runId: "run",
  unitRunId: "work", attempt: 1, kind: "desktop", surfaceId: "view",
};
const grant = { taskRevision: 2, authorityEpoch: 7, sourceGeneration: "surface-2", controlDomain: "physical" };
const request = () => ({
  basis: { taskRevision: 2, authorityEpoch: 7, surfaceGeneration: "surface-2" },
  steps: [{ click: "ref-1" }],
});
const live = async () => true;

test("execution approval freezes the exact plan and binds the attempt, channel and purpose", async () => {
  const approved: unknown[] = [];
  const approve = async (_: VerifiedExecutionScope, plan: unknown) => { approved.push(plan); return true; };
  const authority = new ExecutionAuthority({ approve, approveRecovery: approve });
  const plan = request();
  const pending = authority.reserve(scope, plan, grant, live);
  plan.steps[0].click = "different";
  const initial = await pending;
  expect(initial.plan).toBe(approved[0]);
  expect(initial.plan).toEqual(request());
  expect(Object.isFrozen((initial.plan as typeof plan).steps[0])).toBe(true);
  initial.release();
  const second = await authority.reserve({ ...scope, attempt: 2 }, request(), grant, live);
  expect(second.digest).not.toEqual(initial.digest);
  initial.release();
  expect(await second.active()).toBe(true);
  second.release();
  const recovery = await authority.reserveRecovery(scope, request(), grant, live);
  expect(recovery.digest).not.toEqual(initial.digest);
  expect("plan" in recovery).toBe(false);
  recovery.release();
  const noRecovery = new ExecutionAuthority({ approve });
  await expect(noRecovery.reserveRecovery(scope, request(), grant, live)).rejects.toThrow();
});

test("takeover fences pending approvals and stale input epochs across surface aliases", async () => {
  let resume!: (ok: boolean) => void;
  let ready!: () => void;
  const started = new Promise<void>((resolve) => { ready = resolve; });
  const approval = new Promise<boolean>((resolve) => { resume = resolve; });
  const authority = new ExecutionAuthority({ approve: async () => { ready(); return approval; } });
  const initial = authority.reserve(scope, request(), grant, live);
  await started;
  await expect(authority.reserve({ ...scope, surfaceId: "alias" }, request(), grant, live)).rejects.toThrow();
  authority.takeover(grant.controlDomain);
  // No response from the approver is needed to stop the reservation.
  await expect(initial).rejects.toThrow();
  resume(true);
  await expect(authority.reserve(scope, request(), grant, live)).rejects.toThrow();
  const next = request();
  next.basis.authorityEpoch++;
  const second = await authority.reserve(scope, next, { ...grant, authorityEpoch: 8 }, live);
  authority.interrupt({ ...scope, attempt: 2 });
  expect(await second.active()).toBe(true);
  authority.interrupt(scope);
  expect(second.signal.aborted).toBe(true);
  expect(await second.active()).toBe(false);
  second.release();
});

test("execution rejects changed basis, failed reauthorization and lost ownership without resurrection", async () => {
  let approved = 0;
  const authority = new ExecutionAuthority({ approve: async () => ++approved > 1 });
  for (const drift of [{ taskRevision: 9 }, { surfaceGeneration: "old" }, { authorityEpoch: 3 }]) {
    const plan = request();
    Object.assign(plan.basis, drift);
    await expect(authority.reserve(scope, plan, grant, live)).rejects.toThrow();
  }
  expect(approved).toBe(0);
  await expect(authority.reserve(scope, request(), grant, live)).rejects.toThrow();
  let checks = 0;
  await expect(authority.reserve(scope, request(), grant, async () => ++checks < 2)).rejects.toThrow();
  let allowed = true;
  const ticket = await authority.reserve(scope, request(), grant, async () => allowed);
  allowed = false;
  expect(await ticket.active()).toBe(false);
  allowed = true;
  expect(await ticket.active()).toBe(false);
  ticket.release();
});
