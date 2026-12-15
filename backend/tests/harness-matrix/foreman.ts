import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { AsyncForemanCoordinator } from "../../src/async-coordinators";
import { createAsyncApp } from "../../src/async-server";
import type { AsyncBusinessStore } from "../../src/async-db";
import type { OfficialHarnessName } from "../../src/harness";
import { mailbox, replay, type ReplayContext, type Rpc } from "./replay";

const image = "local/matrix@sha256:" + "a".repeat(64);
const proposal = "# Archive a report\n\n1. Hide the completed system.";

async function until<T>(check: () => Promise<T | undefined>): Promise<T> {
  const deadline = performance.now() + 10_000;
  while (performance.now() < deadline) {
    const result = await check();
    if (result !== undefined) return result;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error("Foreman did not reach the expected state");
}

function approvalRequest(runtime: OfficialHarnessName) {
  const content = [{ type: "content", content: { type: "text", text: proposal } }];
  switch (runtime) {
    case "codex": return { tool: { kind: "switch_mode", toolCallId: "plan-review:matrix", rawInput: { plan: proposal } },
      accept: "implement_plan", reject: "revise_plan" };
    case "claude-code": return { tool: { title: "Approve Plan", kind: "switch_mode", content },
      accept: "exit-plan-default", reject: "reject" };
    case "kimi-code": return { tool: { title: "ExitPlanMode", content }, accept: "plan_approve", reject: "plan_revise" };
    case "qwen-code": return { tool: { title: "Approve plan", _meta: { toolName: "exit_plan_mode" }, content },
      accept: "restore_previous", reject: "cancel" };
    case "zcode": return { tool: { title: "Exit plan mode", rawInput: { plan: proposal } }, accept: "approve", reject: "reject" };
  }
}

function planning(runtime: OfficialHarnessName, scenario: string) {
  const review = approvalRequest(runtime);
  let systemId = "";
  let approvals = 0;
  const config = (currentValue: string) => [
    { id: "model", category: "model", currentValue: "fixture", options: [{ value: "fixture" }] },
    { id: "collaboration_mode", category: "collaboration_mode", currentValue, options: [{ value: "default" }, { value: "plan" }] },
  ];
  return {
    async respond(rpc: Rpc, ctx: ReplayContext) {
      if (!review) return;
      if (rpc.method === "session/new") {
        ctx.reply({ sessionId: ctx.sessionId, configOptions: config("default") });
      } else if (rpc.method === "session/set_config_option") {
        assert.equal(rpc.params.configId, "collaboration_mode");
        assert.equal(rpc.params.value, "plan");
        ctx.reply({ configOptions: config("plan") });
      } else if (rpc.method === "session/prompt") {
        await assert.rejects(mailbox(ctx.options.foremanMailbox!, "business.system.update", { systemId, hidden: true }), /FOREMAN_PLAN_READ_ONLY/);
        ctx.send({ method: "session/update", params: { sessionId: ctx.sessionId,
          update: { sessionUpdate: "plan_update", plan: { type: "markdown", planId: "matrix", content: proposal } } } });
        if (scenario === "plan") {
          ctx.text("<proposed_plan>\n" + proposal + "\n</proposed_plan>");
          ctx.finish();
        } else {
          ctx.send({ id: 991, method: "session/request_permission", params: { sessionId: ctx.sessionId,
            toolCall: { toolCallId: "review", ...review.tool },
            options: [{ optionId: review.accept, kind: "allow_once" }, { optionId: review.reject, kind: "reject_once" }] } });
        }
      } else if (rpc.id === 991) {
        assert.equal(rpc.result.outcome.optionId, review.accept);
        approvals++;
        await mailbox(ctx.options.foremanMailbox!, "business.system.update", { systemId, hidden: true });
        ctx.text("Archived.");
        ctx.finish();
      } else return;
      return true;
    },
    async verify(store: AsyncBusinessStore, start: () => Promise<void>, sim: ReturnType<typeof replay>) {
      systemId = (await store.createBusinessSystem({ name: "Plan target" })).id;
      await store.setForemanPlanMode(true);
      const { envelope: { id } } = await store.enqueueForemanTalk({
        body: "Plan a visibility change", metadata: { business_system_id: systemId },
      }, undefined, true);
      await start();
      const plan = await until(async () => {
        const current = await store.getForemanPlan(id);
        const turn = await store.getForemanMessage(id);
        if (turn?.status === "failed" || turn?.status === "done" || current?.nativeReview) return { current, turn };
      });
      assert.equal((await store.getBusinessSystem(systemId))?.metadata.hidden, undefined);
      assert.equal(approvals, 0);
      if (!review) {
        // No native control advertised. This verifies refusal, never a successful approval.
        assert.equal(plan.turn?.status, "failed");
        assert.match(plan.turn?.businessReason ?? "", /未提供 ACP 原生计划模式/);
        assert.equal(sim.calls.some(call => call.method === "session/prompt"), false);
        if (scenario === "approval") assert.equal((await store.executeForemanPlan(id, 1)).code, 404);
        return;
      }
      assert(plan.current);
      assert.equal(plan.current.body, proposal);
      assert.equal(plan.current.status, "ready");
      assert.equal(plan.current.nativeReview, scenario === "approval");
      assert.equal((await store.executeForemanPlan(id, plan.current.version + 1)).code, 409);
      if (scenario === "plan") {
        assert.equal(plan.turn?.status, "done");
        assert.equal(await store.getForemanPlanMode(), true);
        return;
      }
      const approve = () => store.executeForemanPlan(id, plan.current!.version);
      assert.deepEqual((await Promise.all([approve(), approve()])).map(r => r.code), [200, 200]);
      await waitDone(store, id);
      assert.equal(approvals, 1);
      assert.equal(sim.calls.filter(call => call.method === "session/prompt").length, 1);
      assert.equal((await store.getBusinessSystem(systemId))?.metadata.hidden, true);
      assert.equal((await store.getForemanPlan(id))?.executionInboxId, id);
      assert.equal(await store.getForemanPlanMode(), false);
    },
  };
}

async function waitDone(store: AsyncBusinessStore, id: string) {
  const result = await until(async () => {
    const turn = await store.getForemanMessage(id);
    return turn?.status === "done" || turn?.status === "failed" ? turn : undefined;
  });
  assert.equal(result.status, "done", result.businessReason);
  return result;
}

export async function runForeman(runtime: OfficialHarnessName, scenario: string): Promise<void> {
  const root = mkdtempSync(join(process.env.FACTORY_ROOT!, "foreman-"));
  const plan = scenario === "plan" || scenario === "approval" ? planning(runtime, scenario) : undefined;
  const prompts: string[] = [];
  let systemId = "", runId = "", unitRunId = "", createdId = "";
  let operatorTurns = 0;
  let resumed = false;
  const sim = replay(runtime, async (rpc, ctx) => {
    if (plan) return plan.respond(rpc, ctx);
    if (rpc.method !== "session/prompt") return;
    const message = rpc.params.prompt[0].text;
    const channel = ctx.options.foremanMailbox;
    if (!channel) {
      assert(scenario === "operator-request" || scenario === "production");
      operatorTurns++;
      if (scenario === "operator-request" && operatorTurns === 1) {
        ctx.send({ method: "mao.operator_signal", params: { sessionId: ctx.sessionId,
          kind: "permission_request", severity: "blocking", summary: "Writable root", permission_request: { readOnly: false } } });
      } else {
        if (scenario === "operator-request") {
          assert.match(message, /Scope too broad/);
          assert.match(message, /Only request cache access/);
        }
        ctx.text("Operator complete.");
      }
      ctx.finish();
      return true;
    }
    prompts.push(message);
    switch (scenario) {
      case "conversation":
        ctx.text(prompts.length === 1 ? "First receipt." : "Second receipt.");
        break;
      case "recovery":
        if (prompts.length === 1) { ctx.finish("refusal"); return true; }
        ctx.text("Recovered once.");
        break;
      case "research": {
        const args = { query: "offline report" };
        const result = await mailbox(channel, "research.search", args);
        assert.deepEqual(await mailbox(channel, "research.search", args), result);
        ctx.text(result.title);
        break;
      }
      case "system": {
        const project = await mailbox(channel, "project.register", { name: "Offline system", requirements: "Prepare reports" });
        createdId = project.projectId;
        systemId = project.systemId;
        await mailbox(channel, "business.system.update", { systemId, hidden: true });
        ctx.text("System registered.");
        break;
      }
      case "workstation": {
        const unit = await mailbox(channel, "business.operator.create", {
          systemId, name: "Report developer", requirements: "Check format", harness: runtime, model: "fixture",
        });
        createdId = unit.unitId;
        ctx.text("Workstation created.");
        break;
      }
      case "configure": {
        const profileId = "operator:" + runtime;
        const saved = await mailbox(channel, "platform.harness.configure", { role: "operator", runtime, model: "fixture", executionMode: "native_host" });
        assert.deepEqual(saved.faultInboxIds, []);
        const binding = await mailbox(channel, "business.bind", { systemId, unitId: "reporter", harness: runtime, profileId });
        assert.equal(binding.operatorBinding.profileId, profileId);
        const preview = await mailbox(channel, "platform.settings.preview", { acp: { enabled: { [runtime]: false } } });
        assert.equal(preview.affectedUnits.length, 1);
        assert.equal(preview.affectedUnits[0].unitId, "reporter");
        assert.equal(preview.affectedUnits[0].current.reason, "operator-adapter-disabled");
        ctx.text("Profile bound.");
        break;
      }
      case "production":
        runId = (await mailbox(channel, "business.run", { systemId })).id;
        ctx.text("Run dispatched.");
        break;
      case "operator-request": {
        const run = await mailbox(channel, "business.run.show", { systemId, runId, unitRunId });
        const signalId = run.units[0].wait.actions[0].signalId;
        assert(signalId);
        const args = { systemId, runId, unitRunId, signalId, decision: "revise",
          reason: "Scope too broad.", nextStep: "Only request cache access." };
        await assert.rejects(mailbox(channel, "business.permission.respond", { ...args, signalId: "unrelated" }), /FOREMAN_OPERATION_INVALID/);
        const reply = await mailbox(channel, "business.permission.respond", args);
        assert.equal(reply.unitRunId, unitRunId);
        resumed = reply.resumed;
        ctx.text("Permission returned.");
        break;
      }
      default: assert.fail("unknown Foreman scenario " + scenario);
    }
    ctx.finish();
    return true;
  });
  const app = createAsyncApp({
    root, cwd: root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" },
    acpSpawn: sim.acpSpawn, ensureRuntime: async () => {}, readSecret: async () => assert.fail("unexpected credential lookup"),
  });
  try {
    const store = await app.store;
    // Injecting acpSpawn bypasses launch discovery, but the database still uses
    // the configured adapter set when checking newly bound workstations.
    const enabled = await app.fetch(new Request("http://localhost/api/v1/platform/settings", {
      method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify({ acp: { enabled: { [runtime]: true } } }),
    }));
    assert.equal(enabled.status, 200);
    await store.saveHarnessProfile({ role: "foreman", runtime, model: "fixture", execution_mode: "native_host" });
    if (plan) return await plan.verify(store, () => app.recoverQueuedWork(), sim);
    if (scenario === "research") {
      const { envelope } = await store.enqueueForemanTalk({ body: "Find the report" });
      const calls: string[] = [];
      const coordinator = new AsyncForemanCoordinator({
        store, cwd: root, acpSpawn: sim.acpSpawn, foremanFetch: async () => assert.fail("unexpected business request"),
        research: { async execute(op, args, context) {
          calls.push(op);
          assert.equal(context.inboxId, envelope.id);
          assert.equal(args.query, "offline report");
          return { title: "Local research receipt" };
        } },
      });
      try {
        await coordinator.dispatch(envelope.id);
        await waitDone(store, envelope.id);
        assert.deepEqual(calls, ["research.search"]);
        assert.equal((await store.listTalkMessages()).at(-1)?.body, "Local research receipt");
      } finally { await coordinator.close(); }
      return;
    }
    if (["workstation", "configure", "production", "operator-request"].includes(scenario)) {
      systemId = (await store.createBusinessSystem({ name: "Offline reports" })).id;
      if (scenario !== "workstation") {
        const project = await store.createProject({ name: "Reports", businessSystemId: systemId });
        await store.createBusinessUnit({ id: "reporter", businessSystemId: systemId, projectId: project.id, kind: "operator",
          name: "Reporter", status: "ready", metadata: {}, harnessRuntime: runtime });
        if (scenario !== "configure") await store.saveHarnessProfile({ role: "operator", runtime, model: "fixture", image,
          execution_mode: "trusted_container", network: "none" });
      }
    }
    if (scenario === "operator-request") {
      runId = (await store.createBusinessRun({ businessSystemId: systemId, dispatch: true })).id;
      unitRunId = (await store.listUnitRuns(runId))[0].id;
      await app.recoverQueuedWork();
    } else {
      const submit = async (body: string) => {
        const { envelope } = await store.enqueueForemanTalk({ body, metadata: systemId ? { business_system_id: systemId } : {} });
        await app.recoverQueuedWork();
        return envelope.id;
      };
      const id = await submit("Foreman task " + scenario);
      if (scenario === "recovery") {
        const failed = await until(async () => {
          const result = await store.getForemanMessage(id);
          return result?.status === "failed" ? result : undefined;
        });
        assert.match(failed.businessReason ?? "", /refusal/);
        assert.equal(prompts.length, 1);
        assert.equal((await store.retryForemanMessage(id))?.id, id);
        await app.recoverQueuedWork();
      }
      await waitDone(store, id);
      switch (scenario) {
        case "conversation":
          await waitDone(store, await submit("Follow-up"));
          assert.equal(prompts.length, 2);
          assert.match(prompts[1], /First receipt/);
          assert.match(prompts[1], /Follow-up/);
          assert.deepEqual((await store.listTalkMessages()).filter(m => m.role === "foreman").map(m => m.body),
            ["First receipt.", "Second receipt."]);
          assert.equal(sim.calls.some(call => call.method === "session/load"), runtime !== "qwen-code");
          break;
        case "recovery":
          assert.equal(prompts.length, 2);
          assert.equal(await store.retryForemanMessage(id), undefined);
          assert.equal((await store.listTalkMessages()).filter(m => m.body === "Recovered once.").length, 1);
          break;
        case "system":
          assert(systemId && createdId);
          assert.equal((await store.getProject(createdId))?.businessSystemId, systemId);
          assert.equal((await store.getBusinessSystem(systemId))?.metadata.hidden, true);
          break;
        case "workstation": {
          const unit = await store.getBusinessUnit(createdId);
          assert.equal(unit?.metadata.operator_role, "developer");
          assert.equal(unit?.metadata.requirements, "Check format");
          assert.equal(unit?.harnessRuntime, runtime);
          break;
        }
        case "configure": {
          assert.equal(sim.launches.length, 1);
          assert.deepEqual(await store.listForemanInbox(), []);
          const operator = (await store.listHarnessProfiles()).find(p => p.role === "operator");
          assert.equal(operator?.model, "fixture");
          assert.equal(operator?.runtime, runtime);
          assert.equal((await store.getBusinessUnit("reporter"))?.profileId, "operator:" + runtime);
          break;
        }
      }
    }
    if (scenario === "production" || scenario === "operator-request") {
      assert(runId);
      await until(async () => (await store.getBusinessRun(runId))?.status === "completed" ? true : undefined);
      assert.equal((await store.listBusinessRuns(systemId)).length, 1);
      const [unit] = await store.listUnitRuns(runId);
      assert.equal(unit.unitId, "reporter");
      assert.equal(unit.status, "completed");
      if (scenario === "production") assert.equal(operatorTurns, 1);
      else {
        // Dispatch can finish the Operator before the original mailbox response is consumed.
        const requests = (await store.listOperatorSignals(systemId)).filter(signal =>
          signal.kind === "permission_request" && signal.runId === runId && signal.unitRunId === unitRunId);
        assert.equal(requests.length, 1);
        const inbox = requests[0].foremanInboxId;
        assert(typeof inbox === "string");
        await waitDone(store, inbox);
        assert.equal(unit.id, unitRunId);
        assert.equal(resumed, true);
        assert.equal(operatorTurns, 2);
      }
    }
  } finally {
    await app.shutdown();
    sim.check();
  }
}
