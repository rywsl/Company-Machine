import { expect, test } from "bun:test";
import { join } from "node:path";
import { existsSync, readFileSync, unlinkSync } from "node:fs";
import type { A2AClient } from "../src/a2a-client";
import { foremanMailboxOperation, foremanMailboxRunSystems, openForemanMailbox, type ForemanMailboxMutation } from "../src/foreman-mailbox";
import { privateA2ATool } from "../src/foreman-trace-detail";
import { request } from "../src/legacy/factoryctl";
import { operatorAcpPermission } from "../src/operator-acp-permission";
import { operatorMachines } from "../src/operator-machines";
import { openOperatorMailbox, platformContractTarget, writePlatformContract } from "../src/platform-contract";
import { prompts } from "../src/prompt-library";
import { locales } from "../../shared/locales";

const send = { peer: "partner", messageId: "q1", text: "private question" };
const review = { peer: send.peer, verdict: "positive", reason: "private assessment" };
const reply = { peer: send.peer, taskId: "task", contextId: "ctx", state: "TASK_STATE_COMPLETED", text: "private answer" };
const unexpected = async (): Promise<never> => { throw new Error("unexpected routing"); };

test("describes A2A messages and evidence based reviews in active mailbox prompts", () => {
  for (const locale of locales) {
    const guidance = prompts.render("shared.a2a", locale);
    for (const key of ["a2a.list", "a2a.send", "a2a.get", "a2a.review", "latestReview", "messageId", "contextId", "taskId"]) {
      expect(guidance).toContain(key);
    }
  }
  for (const role of ["operator", "foreman"] as const) {
    const mode = role === "operator" ? "production" : "execute";
    expect(prompts.select(role, { mode, mailbox: true })).toContain("shared.a2a");
    expect(prompts.select(role, { mode, mailbox: false })).not.toContain("shared.a2a");
  }
  for (const mode of ["plan", "result"]) expect(prompts.select("foreman", { mode, mailbox: true })).not.toContain("shared.a2a");
});

function recordingClient() {
  const calls: unknown[] = [];
  const client: A2AClient = {
    async call(actor, op, args, active) {
      calls.push({ actor, op, args, active: await active() });
      if (args.peer === "denied") throw Error("A2A_PEER_DENIED");
      if (args.peer === "broken") throw Error("private server error");
      if (op === "a2a.list") return { items: [{ peer: send.peer, latestReview: review }] };
      if (op === "a2a.review") return { recorded: true };
      return reply;
    },
  };
  return { client, calls };
}

const ask = (ctl: string, op: string, args: Record<string, unknown> = {}) =>
  request(op, args, { ctl, timeoutMs: 3000, pollIntervalMs: 10 });

async function sendFromGuest(root: string, role: "operator" | "foreman") {
  const contract = writePlatformContract(join(root, "contract"), role, "en-US");
  const path = join(contract, role === "operator" ? "machine.mjs" : "foreman-mailbox.mjs");
  const env = role === "operator" ? { MAO_OPERATOR_MAILBOX: root } : { MAO_FOREMAN_MAILBOX: root };
  const child = Bun.spawn([process.execPath, path, "a2a.send", JSON.stringify(send)], {
    env: { ...process.env, ...env }, stdout: "pipe", stderr: "pipe",
  });
  const [status, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  expect({ status, err }).toEqual({ status: 0, err: "" });
  return JSON.parse(out);
}

test("binds outgoing A2A calls to the active Operator attempt without exposing an inbound operation", async () => {
  const { client, calls } = recordingClient();
  const events: unknown[] = [];
  let active = true;
  const times = { createdAt: "2026-01-01", updatedAt: "2026-01-01" };
  const actor = { role: "operator", unitId: "unit", unitRunId: "attempt", attempt: 2 };
  const mailbox = openOperatorMailbox(undefined, operatorMachines(undefined, {} as never,
    { ...times, id: actor.unitId, kind: "operator", businessSystemId: "factory", name: "station", status: "running", metadata: {} },
    { ...times, id: actor.unitRunId, unitId: actor.unitId, runId: "run", attempt: actor.attempt, status: "running", inputs: [], outputs: [] },
    "claim", () => active, (type, data) => events.push({ type, data }), undefined, undefined, undefined, undefined, client));
  try {
    expect(await sendFromGuest(mailbox.root, "operator")).toEqual(reply);
    const get = { peer: send.peer, taskId: reply.taskId };
    expect(await ask(mailbox.root, "a2a.get", get)).toMatchObject({ ok: true, result: reply });
    expect(await ask(mailbox.root, "a2a.review", review)).toMatchObject({ ok: true, result: { recorded: true } });
    expect(await ask(mailbox.root, "a2a.list")).toMatchObject({ result: { items: [{ latestReview: review }] } });
    expect(await ask(mailbox.root, "a2a.receive", send)).toMatchObject({ ok: false, error: { code: "OPERATOR_MAILBOX_INVALID" } });
    active = false;
    for (const op of ["a2a.list", "a2a.send", "a2a.get", "a2a.review"]) {
      expect(await ask(mailbox.root, op)).toMatchObject({ ok: false, error: { code: "AUTHORED_MACHINE_CALL_ENDED" } });
    }
    expect(calls).toEqual([
      { actor, op: "a2a.send", args: send, active: true }, { actor, op: "a2a.get", args: get, active: true },
      { actor, op: "a2a.review", args: review, active: true }, { actor, op: "a2a.list", args: {}, active: true },
    ]);
    expect(events).toMatchObject([{ type: "operator.a2a.send.started", data: { runId: "run", unitId: "unit" } },
      { type: "operator.a2a.send.finished", data: { unitRunId: "attempt", attempt: 2 } }]);
    expect(JSON.stringify(events)).not.toContain("private");
  } finally { await mailbox.stop(); mailbox.remove(); }
});

test("binds Foreman A2A calls to the claimed conversation and fences restricted turns", { timeout: 15_000 }, async () => {
  const { client, calls } = recordingClient();
  let active = true, writable = true;
  const events: unknown[] = [];
  const actor = { role: "foreman", profileId: "profile", sessionId: "session" };
  const scope = { inboxId: "turn", systems: new Set<string>(), projectSystem: () => undefined,
    graphOwner: { sessionId: actor.sessionId, claimToken: "private claim" }, foremanProfileId: actor.profileId,
    canWrite: () => writable, ownsClaim: () => active, a2a: client, onOperation: (event: unknown) => { events.push(event); } };
  const mailbox = openForemanMailbox(scope, unexpected);
  try {
    expect(await sendFromGuest(mailbox.root, "foreman")).toMatchObject({ ok: true, result: reply });
    expect(await ask(mailbox.root, "a2a.review", review)).toMatchObject({ ok: true, result: { recorded: true } });
    expect(calls).toEqual([{ actor, op: "a2a.send", args: send, active: true }, { actor, op: "a2a.review", args: review, active: true }]);
    expect(await ask(mailbox.root, "a2a.get", { peer: "denied" })).toMatchObject({ ok: false, error: { code: "A2A_PEER_DENIED" } });
    expect(await ask(mailbox.root, "a2a.get", { peer: "broken" })).toMatchObject({
      ok: false, error: { code: "A2A_REQUEST_FAILED", message: "A2A_REQUEST_FAILED" },
    });
    writable = false;
    const catalog = await ask(mailbox.root, "management.capabilities", { prefix: "a2a" });
    expect(catalog.result).toMatchObject({ items: [
      { op: "a2a.list", available: true }, { op: "a2a.send", available: false },
      { op: "a2a.get", available: true }, { op: "a2a.review", available: false },
    ] });
    for (const op of ["a2a.send", "a2a.review"]) {
      expect(await ask(mailbox.root, op)).toMatchObject({ ok: false, error: { code: "FOREMAN_PLAN_READ_ONLY" } });
    }
    active = false;
    expect(await ask(mailbox.root, "a2a.list")).toMatchObject({ ok: false, error: { code: "FOREMAN_CLAIM_LOST" } });
    expect(JSON.stringify(events)).not.toContain("private");
  } finally { await mailbox.stop(); mailbox.remove(); }
  writable = active = true;
  for (const restrictions of [{ readOnly: true }, { arbitration: unexpected }, { ownsClaim: undefined }, { a2a: undefined }]) {
    const box = openForemanMailbox({ ...scope, ...restrictions }, unexpected);
    try {
      for (const op of ["a2a.list", "a2a.send", "a2a.get", "a2a.review"]) {
        expect(await ask(box.root, op)).toMatchObject({ ok: false });
      }
    } finally { await box.stop(); box.remove(); }
  }
  expect(calls).toHaveLength(4);
});

test("limits container A2A permission to the fixed mailbox client and suppresses split tool traces", async () => {
  const permit = operatorAcpPermission({ task: "", contract: "", model: "", cwd: "/workspace",
    operatorPermissionActive: () => true, operatorMailbox: "/factory/operator", platformContractRoot: platformContractTarget,
    containerImage: "station@sha256:" + "3".repeat(64) });
  const client = platformContractTarget + "/machine.mjs";
  const command = ["bun", client, "a2a.send", JSON.stringify(send)];
  const askCommand = async (id: string, command: string[]) => (await permit({
    sessionId: "s", toolCall: { toolCallId: id, kind: "execute", rawInput: { command } },
    options: [{ kind: "allow_once", optionId: "yes" }, { kind: "reject_once", optionId: "no" }],
  }, "s")).optionId;
  expect(await askCommand("1", command)).toBe("yes");
  expect(await askCommand("2", ["bun", client, "a2a.review", JSON.stringify(review)])).toBe("yes");
  expect(await askCommand("3", ["bun", "/workspace/machine.mjs", "a2a.send", "{}"])).toBe("no");
  expect(await askCommand("4", [...command, "extra"])).toBe("no");
  expect(await askCommand("5", ["bun", client, "a2a.send", "not JSON"])).toBe("no");
  const privateTool = privateA2ATool();
  expect(privateTool({ type: "tool.started", metadata: { update: { toolCallId: "id", rawInput: { command } } } })).toBe(true);
  expect(privateTool({ type: "raw", metadata: { update: { toolCallId: "id", _meta: { terminal_output_delta: { data: reply.text } } } } })).toBe(true);
  expect(privateTool({ type: "tool.finished", metadata: { toolCallId: "id", output: reply } })).toBe(true);
  expect(privateTool({ type: "tool.finished", metadata: { toolCallId: "other", output: "ordinary" } })).toBe(false);
});

test("requires a current positive peer review before one scoped external run and checks revocation before replay", { timeout: 20_000 }, async () => {
  let active = true, recorded = true, revokeDuringWrite = false;
  const receipts: string[] = [], requests: unknown[] = [], reviews: unknown[] = [];
  const run = { systemId: "factory", parameters: { topic: "private case" } };
  const fetchBusiness = async (request: Request) => {
    if (request.method === "GET") return Response.json({ internal: "private" });
    requests.push({ op: foremanMailboxOperation(request), systems: [...foremanMailboxRunSystems(request) ?? []],
      path: new URL(request.url).pathname, body: await request.json() });
    return Response.json({ id: "run", status: "queued", metadata: "private details" });
  };
  const mutate: ForemanMailboxMutation = async (key, apply) => {
    receipts.push(key.id);
    if (revokeDuringWrite) active = false;
    return apply({ fetchBusiness });
  };
  const a2a: A2AClient = { async call(_, op, args, current) {
    reviews.push({ op, args, active: await current() });
    return { recorded };
  } };
  const scope = { inboxId: "turn", externalPeer: send.peer, externalActive: async () => active, a2a, mutate,
    systems: new Set(["factory"]), projectSystem: () => undefined, foremanProfileId: "foreman",
    graphOwner: { sessionId: "a2a-conversation", claimToken: "claim" }, canWrite: () => true, ownsClaim: () => true };
  const box = openForemanMailbox(scope, fetchBusiness);
  const call = (op: string, args: Record<string, unknown> = {}) => ask(box.root, op, args);
  const denied = { ok: false, error: { code: "A2A_FOREMAN_SCOPE" } };
  const unverified = { ok: false, error: { code: "A2A_REVIEW_REQUIRED" } };
  try {
    const catalog = (await call("management.capabilities")).result as { items: Array<{ op: string }> };
    expect(catalog.items.map(x => x.op).sort()).toEqual([
      "a2a.review", "business.run", "business.run.parameters", "management.capabilities", "management.help",
    ]);
    expect(JSON.stringify(catalog)).not.toContain("verificationFor");
    expect(await call("management.help", { op: "business.run" })).toMatchObject({
      result: { items: [{ op: "business.run", available: false, parameters: { required: ["systemId"], optional: ["parameters"] } }] },
    });
    expect(await call("management.help", { op: "platform.harness.configure" })).toMatchObject(denied);
    expect(await call("business.run.parameters", { systemId: run.systemId })).toMatchObject({ ok: true, result: { parameters: [] } });
    expect(await call("business.run", run)).toMatchObject(unverified);
    expect(await call("a2a.review", { ...review, peer: "other" })).toMatchObject(denied);
    expect(await call("a2a.review", { ...review, actor: "other" })).toMatchObject(denied);
    const forbidden = ["a2a.list", "a2a.send", "a2a.get", "business.run.retry", "business.run.show", "business.run.rebuild",
      "business.bind", "business.credential.delegate", "maintenance.rollback", "operator.signal", "research.fetch", "business.units"];
    const rejected = await Promise.all(forbidden.map(op => call(op, { ...send, ...run })));
    for (const response of rejected) expect(response).toMatchObject(denied);
    expect(reviews).toHaveLength(0);
    recorded = false;
    expect(await call("a2a.review", review)).toMatchObject({ ok: false, error: { code: "A2A_REVIEW_FAILED" } });
    expect(await call("business.run", run)).toMatchObject(unverified);
    recorded = true;
    for (const verdict of ["caution", "negative"]) {
      expect(await call("a2a.review", review)).toMatchObject({ ok: true });
      expect(await call("a2a.review", { ...review, verdict })).toMatchObject({ ok: true });
      expect(await call("business.run", run)).toMatchObject(unverified);
    }
    expect(await call("a2a.review", review)).toMatchObject({ ok: true });
    expect(await call("management.help", { op: "business.run" })).toMatchObject({ result: { items: [{ available: true }] } });
    for (const extra of [{ systemId: "other" }, { inputs: [] }, { mode: "start" }, { verificationFor: {} }, { approved: true }]) {
      expect(await call("business.run", { ...run, ...extra })).toMatchObject(denied);
    }
    expect(receipts).toHaveLength(0);
    revokeDuringWrite = true;
    expect(await call("business.run", run)).toMatchObject(denied);
    expect(requests).toHaveLength(0);
    revokeDuringWrite = false;
    active = true;
    const first = await call("business.run", run);
    expect(first).toMatchObject({ ok: true, result: { id: "run", status: "queued" } });
    expect(JSON.stringify(first)).not.toContain("private");
    expect(await call("business.run", run)).toMatchObject(denied);
    const replay = async () => {
      const path = join(box.root, "responses", first.id + ".json");
      unlinkSync(path);
      await box.flush();
      if (!existsSync(path)) await box.flush();
      return JSON.parse(readFileSync(path, "utf8"));
    };
    expect(await replay()).toEqual(first);
    active = false;
    expect(await replay()).toMatchObject(denied);
    expect(await call("management.capabilities")).toMatchObject(denied);
    expect(await call("a2a.review", review)).toMatchObject(denied);
    expect(receipts).toEqual(["a2a-run", "a2a-run"]);
    expect(requests).toEqual([{ op: "business.run", path: "/api/v1/business-systems/factory/runs", systems: ["factory"],
      body: { trigger: "foreman", parameters: run.parameters, idempotency_key: "foreman:turn:a2a-run" } }]);
    expect(box.operationCount).toBe(1);
  } finally { await box.stop(); box.remove(); }
  active = true;
  const next = openForemanMailbox({ ...scope, inboxId: "another" }, fetchBusiness);
  try { expect(await ask(next.root, "business.run", run)).toMatchObject(unverified); }
  finally { await next.stop(); next.remove(); }
});

test("external Foreman fails closed on missing authorization and never assumes a business system", async () => {
  const { client, calls } = recordingClient();
  const scope = { inboxId: "external", foremanProfileId: "foreman", externalPeer: send.peer, a2a: client,
    systems: new Set<string>(), projectSystem: () => undefined, canWrite: () => true, ownsClaim: () => true };
  for (const externalActive of [undefined, unexpected, async () => false, async () => true]) {
    const box = openForemanMailbox({ ...scope, externalActive }, unexpected);
    try {
      const response = await ask(box.root, "a2a.review", review);
      expect(await ask(box.root, "business.run", { systemId: "arbitrary" })).toMatchObject({ ok: false, error: { code: "A2A_FOREMAN_SCOPE" } });
      if (response.ok) expect(await ask(box.root, "management.help", { op: "business.run" })).toMatchObject({
        result: { items: [{ available: false }] },
      });
    } finally { await box.stop(); box.remove(); }
  }
  expect(calls).toHaveLength(1);
});
